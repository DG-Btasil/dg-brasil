-- 087 · Decisão do advogado (sentença, liminar, gratuidade…) e tarefas gerais
--
-- Por quê (09/12/2026)
--   A advogada: "tem coisa que, quando dá sentença, não tem como a gente
--   decidir o que tem que ser feito". Até aqui o sistema não sabia que a
--   publicação era uma sentença: o DJEN manda o tipo do ato (tipoDocumento:
--   "Sentença", "Decisão", "Despacho"…), mas ele não era guardado. E o prazo da
--   sentença virava tarefa e ia SOZINHO ao orquestrador (061), que escolhia um
--   caminho (recurso, embargos, cumprimento) que só o advogado pode escolher.
--
-- Decisões da advogada (09/12/2026)
--   · Param a automação: sentença, acórdão, liminar/tutela, gratuidade de
--     justiça, extinção, incompetência, decisão que manda emendar e perícia.
--   · Despacho simples segue sozinho. Nenhuma sentença segue sozinha.
--   · Avisar o advogado do processo E a dona do escritório (ADMIN).
--   · O prazo da Diana (agente de prazos) continua indo para a agenda.
--
-- O que muda
--   1. judicial_publications ganha:
--        document_type   o tipo do ato como veio do DJEN ("Sentença"…);
--        act_kind        o tipo normalizado: SENTENCE, JUDGMENT (acórdão),
--                        DECISION, ORDER (despacho), CLERICAL (ato
--                        ordinatório), EDICT, OTHER; sem o tipo do DJEN, o
--                        texto decide só a sentença ("julgo procedente"…) e o
--                        acórdão ("acordam");
--        decision_topics os assuntos que pedem decisão humana, achados no tipo
--                        e no texto: SENTENCE, JUDGMENT, INJUNCTION, LEGAL_AID,
--                        DISMISSAL, JURISDICTION, AMENDMENT, EXPERT;
--        decision_resolved_* quem resolveu a decisão e quando.
--      Calculados por gatilho (private.publication_classify). Ato ordinatório e
--      edital não são decisão: o texto deles não é lido para isso.
--   2. judicial_settings.decision_topics: quais assuntos param a automação
--      (padrão: todos). O ADMIN muda em Integrações (save_decision_topics).
--   3. Publicação que pede decisão (assunto da lista, não cancelada):
--        · aviso URGENTE ao advogado do processo (responsável do processo e
--          advogado do caso) e aos ADMIN, ao chegar;
--        · a tarefa automática do prazo (061) NASCE ABERTA, com o título
--          "Decidir: …" e o motivo "DECISÃO DO ADVOGADO" — não vai ao
--          orquestrador até alguém escrever o caminho e enviar.
--      A decisão fica resolvida quando uma tarefa ligada à publicação sai de
--      ABERTA (enviada, concluída ou cancelada) ou quando alguém registra
--      "resolvido, sem tarefa" (resolve_publication_decision).
--   4. Tarefas gerais (aba Tarefas em Publicações): process_tasks ganha
--      source_publication_id (a publicação de onde a tarefa saiu). A tarefa
--      automática do prazo também aponta a publicação. list_process_tasks_all
--      lista as tarefas de todos os processos, com filtros e rótulos;
--      create_process_task aceita a publicação de origem.
--   5. Tela de publicações: o JSON da publicação traz o tipo, os assuntos, se
--      pede decisão e as tarefas ligadas; a lista ganha o filtro "decision".
--
-- Só equipe interna: nada disso aparece para o parceiro (as tabelas e as
-- funções da tela já são internas). 001–086 não são alteradas (043, 047, 061
-- e 062 ganham colunas por ALTER; as funções delas que mudam são redefinidas
-- aqui a partir da última versão).

-- ═════════════════════════════ 1. colunas ═════════════════════════════════

alter table public.judicial_publications
  add column if not exists document_type text check (document_type is null or length(document_type) <= 100),
  add column if not exists act_kind text check (act_kind is null or act_kind in ('SENTENCE', 'JUDGMENT', 'DECISION', 'ORDER', 'CLERICAL', 'EDICT', 'OTHER')),
  add column if not exists decision_topics text[] not null default '{}',
  add column if not exists decision_resolved_at timestamptz,
  add column if not exists decision_resolved_by uuid references public.profiles (id) on delete restrict,
  add column if not exists decision_note text check (decision_note is null or length(decision_note) <= 2000);

comment on column public.judicial_publications.document_type is 'Tipo do ato como veio do DJEN (tipoDocumento: "Sentença", "Decisão", "Despacho"…). 087.';
comment on column public.judicial_publications.act_kind is 'Tipo do ato normalizado (087): SENTENCE, JUDGMENT (acórdão), DECISION, ORDER (despacho), CLERICAL (ato ordinatório), EDICT, OTHER. Vazio = não deu para saber.';
comment on column public.judicial_publications.decision_topics is 'Assuntos que pedem decisão do advogado (087): SENTENCE, JUDGMENT, INJUNCTION, LEGAL_AID, DISMISSAL, JURISDICTION, AMENDMENT, EXPERT.';

alter table public.judicial_settings
  add column if not exists decision_topics text[] not null
    default array['SENTENCE', 'JUDGMENT', 'INJUNCTION', 'LEGAL_AID', 'DISMISSAL', 'JURISDICTION', 'AMENDMENT', 'EXPERT'];

alter table public.judicial_settings drop constraint if exists judicial_settings_decision_topics_check;
alter table public.judicial_settings add constraint judicial_settings_decision_topics_check
  check (decision_topics <@ array['SENTENCE', 'JUDGMENT', 'INJUNCTION', 'LEGAL_AID', 'DISMISSAL', 'JURISDICTION', 'AMENDMENT', 'EXPERT']);

comment on column public.judicial_settings.decision_topics is 'Assuntos que param a automação e pedem decisão do advogado (087). Padrão: todos.';

alter table public.process_tasks
  add column if not exists source_publication_id uuid references public.judicial_publications (id) on delete restrict;

comment on column public.process_tasks.source_publication_id is 'Publicação de onde a tarefa saiu (087): criada a partir dela na tela ou pelo prazo da Diana.';

create index if not exists process_tasks_source_publication_idx on public.process_tasks (source_publication_id) where source_publication_id is not null;
create index if not exists process_tasks_status_due_idx on public.process_tasks (status, due_at);

-- ═════════════════════════════ 2. classificar ═════════════════════════════

-- Tipo normalizado: pelo tipo do DJEN; sem ele, só sentença e acórdão pelo texto.
create or replace function private.publication_act_kind(p_document_type text, p_content text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  t text := private.review_fold(p_document_type);
  c text;
begin
  if t <> '' then
    return case
      when t like '%sentenc%' then 'SENTENCE'
      when t like '%acordao%' or t like '%acordão%' then 'JUDGMENT'
      when t like '%decis%' then 'DECISION'
      when t like '%despacho%' then 'ORDER'
      when t like '%ato ordinat%' then 'CLERICAL'
      when t like '%edital%' then 'EDICT'
      else 'OTHER'
    end;
  end if;
  c := private.review_fold(left(coalesce(p_content, ''), 60000));
  if c ~ '(julgo|julgar) (parcialmente )?(im)?procedente|julgo extint|resolvo o merito|ante o exposto,? julgo' then
    return 'SENTENCE';
  end if;
  if c ~ '\macordam\M' then
    return 'JUDGMENT';
  end if;
  return null;
end
$$;

-- Assuntos que pedem decisão. Sentença e acórdão pelo tipo; os outros pelo
-- texto (sem acento e minúsculo). Ato ordinatório e edital não são decisão.
create or replace function private.publication_decision_topics(p_act_kind text, p_content text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  c   text;
  out text[] := '{}';
begin
  if p_act_kind = 'SENTENCE' then out := out || 'SENTENCE'::text; end if;
  if p_act_kind = 'JUDGMENT' then out := out || 'JUDGMENT'::text; end if;
  if p_act_kind in ('CLERICAL', 'EDICT') then
    return out;
  end if;
  c := private.review_fold(left(coalesce(p_content, ''), 60000));
  if c ~ 'tutela (de urgencia|antecipad|provisoria|de evidencia|cautelar)|\mliminar' then out := out || 'INJUNCTION'::text; end if;
  if c ~ 'gratuidade|justica gratuita|assistencia judiciaria' then out := out || 'LEGAL_AID'::text; end if;
  if c ~ '\mextin(cao|to|ta|guo)' then out := out || 'DISMISSAL'::text; end if;
  if c ~ '\mincompeten' then out := out || 'JURISDICTION'::text; end if;
  if c ~ '\memend(a|ar|e|em|ando)\M' then out := out || 'AMENDMENT'::text; end if;
  if c ~ '\mperic|\mperito' then out := out || 'EXPERT'::text; end if;
  return out;
end
$$;

create or replace function private.publication_classify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.act_kind := private.publication_act_kind(new.document_type, new.content);
  new.decision_topics := private.publication_decision_topics(new.act_kind, new.content);
  return new;
end
$$;

drop trigger if exists judicial_publications_classify on public.judicial_publications;
create trigger judicial_publications_classify
  before insert or update of document_type, content on public.judicial_publications
  for each row execute function private.publication_classify();

-- A publicação pede decisão do advogado agora? (assunto da lista em vigor, não cancelada)
create or replace function private.publication_needs_decision(p public.judicial_publications)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p.cancelled_at is null
     and p.decision_topics && coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}')
$$;

-- Os assuntos em palavras, na ordem da lista ("Sentença, Gratuidade de justiça").
create or replace function private.decision_topics_label(p_topics text[])
returns text
language sql
immutable
set search_path = ''
as $$
  select string_agg(l, ', ' order by o)
  from unnest(array['SENTENCE', 'JUDGMENT', 'INJUNCTION', 'LEGAL_AID', 'DISMISSAL', 'JURISDICTION', 'AMENDMENT', 'EXPERT'],
              array['Sentença', 'Acórdão', 'Liminar ou tutela', 'Gratuidade de justiça', 'Extinção', 'Incompetência', 'Emenda', 'Perícia'])
         with ordinality t(k, l, o)
  where k = any (coalesce(p_topics, '{}'))
$$;

-- As publicações que já estão no banco: o texto decide (o tipo do DJEN não foi guardado).
update public.judicial_publications set document_type = document_type;

-- ═════════════════════════════ 3. aviso ao chegar ═════════════════════════

-- Publicação nova que pede decisão: aviso urgente ao advogado do processo e
-- aos ADMIN. Uma vez por pessoa e publicação (event_key).
create or replace function private.publication_decision_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proc record;
  v_to   uuid;
begin
  if not private.publication_needs_decision(new) then
    return null;
  end if;
  select lp.id, lp.title, lp.legal_case_id, lp.responsible_user_id, c.assigned_lawyer_id into v_proc
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = new.legal_process_id;
  for v_to in
    select distinct u from (
      select unnest(array[v_proc.responsible_user_id, v_proc.assigned_lawyer_id]) u
      union all
      select * from private.active_admin_ids()
    ) x where u is not null
  loop
    perform private.notify(v_to, 'PUBLICATION_RECEIVED',
      'Decisão do advogado: ' || private.decision_topics_label(new.decision_topics) || ' — '
        || coalesce(nullif(btrim(v_proc.title), ''), private.format_cnj(new.cnj_number)),
      'Publicação de ' || to_char(new.available_on, 'DD/MM/YYYY')
        || ' pede decisão: o sistema não segue sozinho. Abra em Publicações, decida o caminho e crie a tarefa para os agentes.',
      'URGENT', 'pubdec:' || new.id, v_proc.legal_case_id, v_proc.id, null, 'publication', new.id);
  end loop;
  return null;
exception when others then
  -- O aviso nunca derruba a captura.
  raise warning 'Aviso de decisão da publicação % falhou: %', new.id, sqlerrm;
  return null;
end
$$;

drop trigger if exists judicial_publications_decision_notify on public.judicial_publications;
create trigger judicial_publications_decision_notify
  after insert on public.judicial_publications
  for each row execute function private.publication_decision_notify();

-- ═════════════════════════════ 4. captura do DJEN ═════════════════════════

-- Igual à 043, com o tipo do ato (document_type) gravado.
-- p_items (normalizados no servidor): [{external_id, cnj, court, organ,
-- communication_type, document_type, class_name, available_on, content, link,
-- hash, cancelled, cancel_reason}]. Só entra publicação de processo cadastrado.
create or replace function private.judicial_ingest_djen(
  p_run_id uuid, p_oab_number text, p_oab_state text, p_from date, p_to date,
  p_ok boolean, p_error text, p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_oab       text := private.normalize_oab(p_oab_number);
  v_uf        text := upper(p_oab_state);
  v_tag       text;
  v_err       text := left(coalesce(nullif(btrim(p_error), ''), 'Falha sem detalhe'), 500);
  i           jsonb;
  v_proc      record;
  v_pub       uuid;
  v_event     uuid;
  v_new       integer := 0;
  v_dup       integer := 0;
  v_matched   integer := 0;
  v_found     integer := 0;
  v_outside   integer := 0;
  v_new_ids   uuid[] := '{}';
  v_to        uuid;
  v_old       record;
  v_cancel    boolean;
  d           date;
begin
  if v_oab is null or v_uf !~ '^[A-Z]{2}$' or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 31 then
    raise exception 'Parâmetros inválidos' using errcode = '22023';
  end if;
  v_tag := v_uf || ' ' || v_oab;

  if not coalesce(p_ok, false) then
    for d in select g::date from generate_series(p_from, p_to, interval '1 day') g loop
      insert into public.judicial_capture_days (oab_number, oab_state, day, last_error_at, last_error)
      values (v_oab, v_uf::public.uf_code, d, now(), v_err)
      on conflict (oab_number, oab_state, day) do update set last_error_at = now(), last_error = v_err;
    end loop;
    insert into public.judicial_monitor_status (judicial_monitor_id, last_attempt_at, last_error, updated_at)
    select m.id, now(), v_err, now() from public.judicial_monitors m where m.oab_number = v_oab and m.oab_state = v_uf and m.active
    on conflict (judicial_monitor_id) do update set last_attempt_at = now(), last_error = v_err, updated_at = now();
    return jsonb_build_object('ok', false);
  end if;

  for i in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) limit 5000 loop
    v_found := v_found + 1;
    if coalesce(i ->> 'cnj', '') !~ '^[0-9]{20}$' or nullif(i ->> 'external_id', '') is null or i ->> 'available_on' is null then
      continue;
    end if;
    select lp.id, lp.legal_case_id, lp.title into v_proc
    from public.legal_processes lp where lp.cnj_number = i ->> 'cnj' and lp.deleted_at is null;
    if v_proc.id is null then
      -- Processo que não está no DG Brasil: só conta; nada é gravado.
      v_outside := v_outside + 1;
      continue;
    end if;
    v_matched := v_matched + 1;
    v_cancel := coalesce((i ->> 'cancelled')::boolean, false);

    -- Já capturada (por esta ou por outra OAB): anota quem a trouxe e, se o
    -- tribunal cancelou depois, registra o cancelamento e avisa. O tipo do ato
    -- entra se ainda não estava (publicação capturada antes da 087).
    select p.id, p.cancelled_at into v_old from public.judicial_publications p
    where p.provider = 'DJEN' and p.external_id = i ->> 'external_id' for update;
    if v_old.id is not null then
      update public.judicial_publications
         set found_by = case when v_tag = any (found_by) then found_by else found_by || v_tag end,
             djen_hash = coalesce(djen_hash, nullif(i ->> 'hash', '')),
             document_type = coalesce(document_type, left(nullif(btrim(i ->> 'document_type'), ''), 100)),
             cancelled_at = case when v_cancel and cancelled_at is null then now() else cancelled_at end,
             cancel_reason = case when v_cancel and cancelled_at is null then left(nullif(btrim(i ->> 'cancel_reason'), ''), 2000) else cancel_reason end
       where id = v_old.id;
      if v_cancel and v_old.cancelled_at is null then
        for v_to in select * from private.judicial_recipients(v_proc.id) loop
          perform private.notify(v_to, 'PUBLICATION_CANCELLED',
            'Publicação cancelada: ' || coalesce(nullif(btrim(v_proc.title), ''), private.format_cnj(i ->> 'cnj')),
            'O tribunal cancelou a publicação de ' || to_char((i ->> 'available_on')::date, 'DD/MM/YYYY')
              || '. Confira se o prazo criado a partir dela ainda vale.',
            'URGENT', 'pubc:' || v_old.id, v_proc.legal_case_id, v_proc.id, null, 'publication', v_old.id);
        end loop;
      end if;
      v_dup := v_dup + 1;
      continue;
    end if;

    insert into public.process_events
      (legal_process_id, external_provider, external_id, event_type, title, description, occurred_at, source, important, raw_data)
    values
      (v_proc.id, 'DJEN', i ->> 'external_id', 'PUBLICATION',
       left('Publicação' || coalesce(' — ' || nullif(btrim(coalesce(i ->> 'document_type', i ->> 'communication_type')), ''), '') || coalesce(' — ' || nullif(btrim(i ->> 'organ'), ''), ''), 300),
       left(coalesce(nullif(btrim(i ->> 'content'), ''), 'Publicação sem texto.'), 4000),
       ((i ->> 'available_on')::date + time '12:00') at time zone 'America/Sao_Paulo',
       'JUDICIAL_INTEGRATION', true,
       jsonb_build_object('court', i ->> 'court', 'link', i ->> 'link', 'run_id', p_run_id))
    on conflict (external_provider, external_id) where external_provider is not null and external_id is not null do nothing
    returning id into v_event;

    insert into public.judicial_publications
      (external_id, legal_process_id, cnj_number, court, organ, communication_type, document_type, class_name, available_on,
       content, link, djen_hash, cancelled_at, cancel_reason, found_by, process_event_id)
    values
      (i ->> 'external_id', v_proc.id, i ->> 'cnj', left(nullif(btrim(i ->> 'court'), ''), 40),
       left(nullif(btrim(i ->> 'organ'), ''), 300), left(nullif(btrim(i ->> 'communication_type'), ''), 100),
       left(nullif(btrim(i ->> 'document_type'), ''), 100),
       left(nullif(btrim(i ->> 'class_name'), ''), 300), (i ->> 'available_on')::date,
       left(coalesce(nullif(btrim(i ->> 'content'), ''), 'Publicação sem texto.'), 200000),
       left(nullif(btrim(i ->> 'link'), ''), 1000), nullif(i ->> 'hash', ''),
       case when v_cancel then now() end, case when v_cancel then left(nullif(btrim(i ->> 'cancel_reason'), ''), 2000) end,
       array[v_tag], v_event)
    returning id into v_pub;
    v_new := v_new + 1;
    -- Já cancelada ao chegar: fica registrada, sem acionar o agente.
    if not v_cancel then
      v_new_ids := v_new_ids || v_pub;
    end if;

    for v_to in select * from private.judicial_recipients(v_proc.id) loop
      perform private.notify(v_to, 'PUBLICATION_RECEIVED',
        'Publicação: ' || coalesce(nullif(btrim(v_proc.title), ''), private.format_cnj(i ->> 'cnj')),
        coalesce(nullif(btrim(i ->> 'document_type'), ''), nullif(btrim(i ->> 'communication_type'), ''), 'Publicação') || ' disponibilizada em '
          || to_char((i ->> 'available_on')::date, 'DD/MM/YYYY') || coalesce(' — ' || nullif(btrim(i ->> 'organ'), ''), '') || '.',
        'WARNING', 'pub:' || v_pub, v_proc.legal_case_id, v_proc.id, null, 'publication', v_pub);
    end loop;
    v_pub := null;
    v_event := null;
  end loop;

  -- Agente depois dos avisos (ele fixa o ator da transação).
  foreach v_pub in array v_new_ids loop
    perform private.judicial_request_deadline_proposal(v_pub);
  end loop;

  -- Prova de diligência: o período inteiro foi consultado com sucesso.
  for d in select g::date from generate_series(p_from, p_to, interval '1 day') g loop
    insert into public.judicial_capture_days (oab_number, oab_state, day, first_ok_at, last_ok_at, found)
    values (v_oab, v_uf::public.uf_code, d, now(), now(),
            (select count(*) from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x where (x ->> 'available_on')::date = d))
    on conflict (oab_number, oab_state, day) do update
      set first_ok_at = coalesce(judicial_capture_days.first_ok_at, now()), last_ok_at = now(), found = excluded.found;
  end loop;

  insert into public.judicial_monitor_status
    (judicial_monitor_id, last_attempt_at, last_success_at, last_error, last_found, last_matched, updated_at)
  select m.id, now(), now(), null, v_found, v_matched, now()
  from public.judicial_monitors m where m.oab_number = v_oab and m.oab_state = v_uf and m.active
  on conflict (judicial_monitor_id) do update
    set last_attempt_at = now(), last_success_at = now(), last_error = null, last_found = excluded.last_found,
        last_matched = excluded.last_matched, updated_at = now();

  return jsonb_build_object('ok', true, 'found', v_found, 'matched', v_matched, 'new', v_new, 'duplicates', v_dup,
                            'unmatched', v_outside);
end
$$;

-- ═════════════════════════════ 5. tarefa do prazo (061) ═══════════════════

-- Igual à 061, com duas diferenças: (a) a tarefa aponta a publicação
-- (source_publication_id); (b) publicação que pede decisão do advogado deixa a
-- tarefa ABERTA, com o título "Decidir: …" e o motivo na frente dos outros.
create or replace function private.deadline_task_create(p_proposal_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ap      record;
  v_s       public.judicial_settings;
  v_pub     public.judicial_publications;
  v_d       public.deadlines;
  v_proc    record;
  v_task    public.process_tasks;
  v_title   text;
  v_when    text;
  v_cnj     text;
  v_head    text;
  v_desc    text;
  v_room    integer;
  v_why     text[] := '{}';
  v_agent   uuid;
  v_actor   uuid;
  v_session uuid := auth.uid();
  v_run     uuid;
  v_err     text;
  v_decide  boolean;
  v_prefix  text;
begin
  select ap.id, ap.agent_run_id, ap.proposal_type, ap.status, ap.applied_entity_type, ap.applied_entity_id
    into v_ap
  from public.agent_proposals ap where ap.id = p_proposal_id;
  if v_ap.id is null or v_ap.proposal_type <> 'CREATE_DEADLINE' or v_ap.status <> 'APPLIED'
     or v_ap.applied_entity_type is distinct from 'deadlines' or v_ap.applied_entity_id is null then
    return null;
  end if;

  select * into v_s from public.judicial_settings where id;
  if not coalesce(v_s.deadline_auto_task, false) then
    return null;
  end if;

  -- Trabalho de publicação = o trabalho para o qual a publicação aponta (059).
  -- Não importa em que ponto da triagem ela está.
  select * into v_pub from public.judicial_publications p
   where p.agent_run_id = v_ap.agent_run_id
   order by p.captured_at, p.id
   limit 1;
  if v_pub.id is null then
    return null;
  end if;

  select * into v_d from public.deadlines d where d.id = v_ap.applied_entity_id;
  if v_d.id is null or exists (select 1 from public.process_tasks t where t.source_deadline_id = v_d.id) then
    return null;
  end if;

  -- A tarefa é do processo do prazo (sem processo no prazo, o da publicação).
  select lp.id, lp.legal_case_id, lp.cnj_number, lp.responsible_user_id, c.assigned_lawyer_id into v_proc
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = coalesce(v_d.legal_process_id, v_pub.legal_process_id)
    and lp.legal_case_id = v_d.legal_case_id and lp.deleted_at is null and c.deleted_at is null;
  if v_proc.id is null then
    raise exception 'o prazo não está em um processo ativo do caso';
  end if;

  v_decide := private.publication_needs_decision(v_pub);
  v_prefix := case when v_decide then 'Decidir: ' else 'Preparar: ' end;
  v_title := btrim(regexp_replace(v_d.title, '\s+', ' ', 'g'));
  v_when  := to_char(v_d.due_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY');
  v_cnj   := coalesce(v_proc.cnj_number, v_pub.cnj_number);

  -- O que fazer. O teor da publicação NÃO vem para cá: está no arquivo do
  -- processo, na pasta do cliente (058). A análise do agente de prazos vem por
  -- último e é cortada se o texto passar do limite da tarefa (10 mil).
  v_head := concat_ws(E'\n\n',
    'Tarefa criada sozinha pelo DG Brasil: este prazo nasceu de uma publicação do DJEN e foi lançado na agenda pelo agente de prazos.',
    case when v_decide then
      'DECISÃO DO ADVOGADO: a publicação é ' || lower(private.decision_topics_label(v_pub.decision_topics))
        || '. O caminho (recorrer, embargar, cumprir, não fazer nada…) é decisão do advogado: está escrito na observação de envio.' end,
    'Prazo: ' || v_title || E'\n' || 'Vencimento: ' || v_when || ' (horário de Brasília)',
    'Publicação do DJEN: disponibilizada em ' || to_char(v_pub.available_on, 'DD/MM/YYYY')
      || E'\n' || 'Tipo: ' || coalesce(nullif(left(btrim(regexp_replace(coalesce(v_pub.document_type, v_pub.communication_type, ''), '\s+', ' ', 'g')), 100), ''), 'não informado')
      || E'\n' || 'Órgão: ' || coalesce(nullif(left(btrim(regexp_replace(concat_ws(' — ', v_pub.court, v_pub.organ), '\s+', ' ', 'g')), 300), ''), 'não informado'),
    'O que fazer: redigir a peça indicada abaixo para este prazo, com os autos e os documentos do caso. O arquivo '
      || case when v_cnj ~ '^[0-9]{20}$' then 'PROCESSO_' || private.format_cnj(v_cnj) || '.txt'
              else 'PROCESSO_<número do processo>.txt' end
      || ' da pasta do cliente traz a publicação inteira. Se a peça indicada não couber, dizer por quê na entrega.',
    'Análise do agente de prazos (descrição do prazo):');
  v_desc := coalesce(nullif(btrim(v_d.description), ''), '(o prazo veio sem descrição)');
  v_room := 10000 - length(v_head) - 1;
  if length(v_desc) > v_room then
    v_desc := left(v_desc, v_room - 11) || ' […cortado]';
  end if;

  -- Mandar ao orquestrador ou deixar aberta? Todos os motivos ficam na tarefa:
  -- quem resolver um já sabe do outro antes de clicar em "Enviar aos agentes".
  if v_decide then
    v_why := v_why || ('DECISÃO DO ADVOGADO (' || private.decision_topics_label(v_pub.decision_topics)
      || '): escreva o caminho escolhido na observação e envie a tarefa.')::text;
  end if;
  if lower(regexp_replace(coalesce(v_d.description, ''), '\s+', '', 'g')) like 'conferir:%' then
    v_why := v_why || 'Prazo marcado para conferir: confira e envie a tarefa.'::text;
  end if;
  if v_d.due_at <= now() then
    v_why := v_why || 'O vencimento do prazo já passou: confira e, se ainda couber, envie a tarefa.'::text;
  end if;
  if not private.case_has_own_document(v_d.legal_case_id) then
    v_why := v_why || 'Anexe os autos do processo e envie a tarefa.'::text;
  end if;
  v_agent := private.process_task_orchestrator();
  if v_agent is null then
    v_why := v_why || 'Orquestrador não configurado.'::text;
  end if;
  -- Em nome de quem o trabalho é pedido (private.request_agent_run, 018, exige
  -- ADMIN ou advogado ativo). Com uma pessoa logada na transação, é ela; sem
  -- sessão (computador do escritório, manutenção), a ordem da 043/059.
  if v_session is not null then
    if private.user_internal_role(v_session) in ('ADMIN', 'LAWYER') then
      v_actor := v_session;
    end if;
  else
    select u into v_actor
    from unnest(array[v_d.responsible_user_id, v_proc.responsible_user_id, v_proc.assigned_lawyer_id,
                      (select r.requested_by from public.agent_runs r where r.id = v_ap.agent_run_id)]) with ordinality t(u, o)
    where u is not null and private.is_active_internal_user(u) and private.user_internal_role(u) in ('ADMIN', 'LAWYER')
    order by o limit 1;
  end if;
  if v_actor is null then
    v_why := v_why || 'Nenhum advogado ativo no processo para pedir o trabalho ao orquestrador: envie a tarefa.'::text;
  end if;

  insert into public.process_tasks
    (legal_process_id, legal_case_id, title, instructions, priority, due_at, source_deadline_id, source_publication_id, last_error)
  values
    (v_proc.id, v_proc.legal_case_id,
     case when length(v_prefix || v_title) > 200 then left(v_prefix || v_title, 199) || '…' else v_prefix || v_title end,
     v_head || E'\n' || v_desc, case when v_decide then 'URGENT' else v_d.priority end, v_d.due_at, v_d.id, v_pub.id,
     left(nullif(array_to_string(v_why, ' '), ''), 1000))
  on conflict (source_deadline_id) where source_deadline_id is not null do nothing
  returning * into v_task;
  if v_task.id is null then
    return null;
  end if;

  if cardinality(v_why) = 0 then
    -- Mesma mecânica de private.process_task_enqueue (047), com o ator certo.
    -- Se falhar, só o envio é desfeito: a tarefa fica aberta com o motivo.
    begin
      v_run := private.request_agent_run(v_agent, v_task.legal_case_id, v_task.legal_process_id,
        private.process_task_request(v_task, null),
        jsonb_build_object('process_task_id', v_task.id), 'PROCESS_TASK', v_actor);
      update public.process_tasks
         set status = 'QUEUED', agent_run_id = v_run, attempts = attempts + 1, last_error = null
       where id = v_task.id;
    exception when others then
      get stacked diagnostics v_err = message_text;
      update public.process_tasks
         set last_error = left('Não foi possível enviar ao orquestrador (' || v_err || '). Envie a tarefa.', 1000)
       where id = v_task.id;
    end;
  end if;

  select * into v_task from public.process_tasks t where t.id = v_task.id;
  perform private.process_task_event(v_task, 'Tarefa criada pelo agente de prazos: ' || v_task.title,
    'Criada sozinha a partir do prazo "' || v_title || '" (vence ' || v_when || '). '
      || case when v_task.status = 'QUEUED' then 'Enviada ao orquestrador.'
              else 'Ficou aberta: ' || coalesce(v_task.last_error, 'envie a tarefa.') end,
    'AGENT');
  return v_task.id;
end
$$;

-- ═════════════════════════════ 6. resolver a decisão ══════════════════════

-- Tarefa ligada à publicação que sai de ABERTA (enviada, concluída ou
-- cancelada) resolve a decisão da publicação (a primeira vez).
create or replace function private.process_tasks_resolve_decision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.judicial_publications p
     set decision_resolved_at = now(),
         decision_resolved_by = coalesce(auth.uid(), new.completed_by, new.created_by),
         decision_note = left('Tarefa "' || new.title || '" ' ||
           case new.status when 'CANCELLED' then 'cancelada: ' || coalesce(new.cancel_reason, '')
                           when 'DONE' then 'concluída.'
                           else 'enviada aos agentes.' end, 2000)
   where p.id = new.source_publication_id and p.decision_resolved_at is null;
  return null;
end
$$;

drop trigger if exists process_tasks_resolve_decision on public.process_tasks;
create trigger process_tasks_resolve_decision
  after insert or update of status on public.process_tasks
  for each row
  when (new.source_publication_id is not null and new.status <> 'OPEN')
  execute function private.process_tasks_resolve_decision();

-- "Resolvido, sem tarefa": o advogado decidiu e não há o que pedir aos agentes
-- (ex.: só acompanhar). Fica registrado quem, quando e por quê.
create or replace function public.resolve_publication_decision(p_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p public.judicial_publications;
begin
  perform private.judicial_require_internal(false);
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'Escreva o que foi decidido' using errcode = '22023';
  end if;
  select * into v_p from public.judicial_publications where id = p_id for update;
  if v_p.id is null then
    raise exception 'Publicação não encontrada' using errcode = 'P0002';
  end if;
  if v_p.decision_resolved_at is not null then
    raise exception 'A decisão desta publicação já foi registrada' using errcode = '55000';
  end if;
  update public.judicial_publications
     set decision_resolved_at = now(), decision_resolved_by = auth.uid(), decision_note = left(btrim(p_note), 2000)
   where id = p_id;
  perform private.record_audit_event('JUDICIAL_PUBLICATION_DECISION_RESOLVED', 'judicial_publications', p_id,
    jsonb_build_object('legal_process_id', v_p.legal_process_id));
  return jsonb_build_object('id', p_id);
end
$$;

-- ═════════════════════════════ 7. configuração ════════════════════════════

create or replace function public.get_decision_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_internal_user() then
    raise exception 'Somente a equipe do escritório' using errcode = '42501';
  end if;
  return jsonb_build_object('decision_topics',
    to_jsonb(coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}')));
end
$$;

create or replace function public.save_decision_topics(p_topics text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.judicial_require_internal(true);
  if p_topics is null or not (p_topics <@ array['SENTENCE', 'JUDGMENT', 'INJUNCTION', 'LEGAL_AID', 'DISMISSAL', 'JURISDICTION', 'AMENDMENT', 'EXPERT']) then
    raise exception 'Assunto de decisão inválido' using errcode = '22023';
  end if;
  update public.judicial_settings
     set decision_topics = (select coalesce(array_agg(distinct t order by t), '{}') from unnest(p_topics) t),
         updated_by = auth.uid(), updated_at = now()
   where id;
  perform private.record_audit_event('JUDICIAL_SETTINGS_UPDATED', 'judicial_settings', null,
    jsonb_build_object('fields', jsonb_build_array('decision_topics')));
  return jsonb_build_object('ok', true);
end
$$;

-- ═════════════════════════════ 8. telas: publicações ══════════════════════

-- Igual à 062, com o tipo do ato, os assuntos, se pede decisão, a decisão
-- registrada e as tarefas ligadas à publicação.
create or replace function private.judicial_publication_json(p public.judicial_publications, p_full boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'external_id', p.external_id, 'legal_process_id', p.legal_process_id, 'cnj_number', p.cnj_number,
    'process_title', lp.title, 'legal_case_id', lp.legal_case_id, 'case_title', c.title,
    'client_name', coalesce((select i.full_name from public.individual_client_details i where i.client_id = c.client_id),
                            (select co.legal_name from public.company_client_details co where co.client_id = c.client_id)),
    'responsible_user_id', coalesce(lp.responsible_user_id, c.assigned_lawyer_id),
    'court', p.court, 'organ', p.organ, 'communication_type', p.communication_type, 'class_name', p.class_name,
    'document_type', p.document_type, 'act_kind', p.act_kind, 'decision_topics', to_jsonb(p.decision_topics),
    'decision_needed', private.publication_needs_decision(p),
    'decision_resolved_at', p.decision_resolved_at, 'decision_resolved_by', p.decision_resolved_by, 'decision_note', p.decision_note,
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'status', t.status) order by t.created_at)
                       from public.process_tasks t where t.source_publication_id = p.id), '[]'::jsonb),
    'available_on', p.available_on, 'found_by', to_jsonb(p.found_by),
    'excerpt', left(regexp_replace(p.content, '\s+', ' ', 'g'), 280),
    'content', case when p_full then p.content end,
    'link', p.link,
    'certificate_url', case when p.djen_hash is not null then 'https://comunicaapi.pje.jus.br/api/v1/comunicacao/' || p.djen_hash || '/certidao' end,
    'cancelled_at', p.cancelled_at, 'cancel_reason', p.cancel_reason,
    'triage_status', p.triage_status, 'triage_outcome', p.triage_outcome, 'triage_notes', p.triage_notes,
    'triaged_by', p.triaged_by, 'triaged_at', p.triaged_at, 'deadline_id', p.deadline_id,
    'deadline', case when p.deadline_id is not null then
      (select jsonb_build_object('id', d.id, 'title', d.title, 'due_at', d.due_at,
                                 'due_on', to_char(d.due_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'), 'status', d.status)
       from public.deadlines d where d.id = p.deadline_id) end,
    'agent_run_id', p.agent_run_id, 'agent_error', p.agent_error,
    'agent_run_status', (select r.status from public.agent_runs r where r.id = p.agent_run_id),
    'agent_requested_at', (select r.created_at from public.agent_runs r where r.id = p.agent_run_id),
    -- Só revisão que ainda pode ser decidida: "alterações solicitadas" numa
    -- proposta de agente é fim de linha (não se reabre, 009).
    'pending_review_id', (select rv.id from public.agent_proposals ap join public.reviews rv on rv.agent_proposal_id = ap.id
                          where ap.agent_run_id = p.agent_run_id
                            and rv.status in ('PENDING', 'REOPENED') order by rv.created_at desc limit 1),
    'captured_at', p.captured_at)
  from public.legal_processes lp
  join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = p.legal_process_id
$$;

-- Igual à 043, com o filtro "decision": true = só as que pedem decisão e
-- ainda não foram resolvidas (independe da triagem do prazo).
create or replace function private.list_judicial_publications(p_filter jsonb default '{}')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status   text := nullif(p_filter ->> 'status', '');
  v_process  uuid := nullif(p_filter ->> 'legal_process_id', '')::uuid;
  v_page     integer := greatest(coalesce((p_filter ->> 'page')::integer, 1), 1);
  v_size     integer := least(greatest(coalesce((p_filter ->> 'page_size')::integer, 25), 1), 50);
  v_mine     boolean := coalesce((p_filter ->> 'mine')::boolean, false);
  v_decision boolean := coalesce((p_filter ->> 'decision')::boolean, false);
  v_topics   text[] := coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}');
  v_uid      uuid := auth.uid();
begin
  if not private.is_internal_user() then
    raise exception 'Somente a equipe do escritório' using errcode = '42501';
  end if;
  if v_status is not null and v_status not in ('PENDING', 'WITH_AGENT', 'DONE', 'OPEN') then
    raise exception 'Filtro inválido' using errcode = '22023';
  end if;
  return (
    with f as (
      select p.id, p.available_on, p.captured_at from public.judicial_publications p
      join public.legal_processes lp on lp.id = p.legal_process_id and lp.deleted_at is null
      join public.legal_cases c on c.id = lp.legal_case_id
      where (v_decision or v_status is null or (v_status = 'OPEN' and p.triage_status <> 'DONE') or p.triage_status = v_status)
        and (v_process is null or p.legal_process_id = v_process)
        and (not v_mine or coalesce(lp.responsible_user_id, c.assigned_lawyer_id) = v_uid)
        and (not v_decision or (p.cancelled_at is null and p.decision_resolved_at is null and p.decision_topics && v_topics))
    ), pagina as (
      select f.id from f order by f.available_on desc, f.captured_at desc
      limit v_size offset (v_page - 1) * v_size
    )
    select jsonb_build_object(
      'total', (select count(*) from f),
      'items', coalesce((select jsonb_agg(private.judicial_publication_json(x, false) order by x.available_on desc, x.captured_at desc)
                         from public.judicial_publications x where x.id in (select id from pagina)), '[]'::jsonb)));
end
$$;

-- Quantas publicações esperam decisão do advogado (o contador da tela).
create or replace function public.count_publication_decisions(p_mine boolean default false)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select ((private.list_judicial_publications(jsonb_build_object('decision', true, 'mine', coalesce(p_mine, false), 'page_size', 1))) ->> 'total')::integer
$$;

-- ═════════════════════════════ 9. tarefas gerais ══════════════════════════

-- Igual à 047, com a publicação de origem (opcional). A publicação tem de ser
-- do mesmo processo. Assinatura nova: a antiga sai.
drop function if exists public.create_process_task(uuid, text, text, uuid, timestamptz, text, boolean);
create or replace function public.create_process_task(
  p_legal_process_id      uuid,
  p_title                 text,
  p_instructions          text,
  p_agent_id              uuid default null,
  p_due_at                timestamptz default null,
  p_priority              text default 'NORMAL',
  p_send                  boolean default true,
  p_source_publication_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case uuid;
  v_task public.process_tasks;
  v_run  uuid;
begin
  if not private.has_internal_role('ADMIN', 'LAWYER') then
    raise exception 'Somente ADMIN ou advogado cria tarefa para os agentes' using errcode = '42501';
  end if;
  select p.legal_case_id into v_case from public.legal_processes p where p.id = p_legal_process_id and p.deleted_at is null;
  if v_case is null then
    raise exception 'Processo não encontrado' using errcode = '42501';
  end if;
  if p_agent_id is not null and not exists (
    select 1 from public.agents a where a.id = p_agent_id and a.status = 'ACTIVE' and a.deleted_at is null
  ) then
    raise exception 'Agente inexistente ou inativo' using errcode = '23514';
  end if;
  if p_source_publication_id is not null and not exists (
    select 1 from public.judicial_publications jp where jp.id = p_source_publication_id and jp.legal_process_id = p_legal_process_id
  ) then
    raise exception 'A publicação não é deste processo' using errcode = '23514';
  end if;

  insert into public.process_tasks (legal_process_id, legal_case_id, title, instructions, agent_id, due_at, priority, created_by, source_publication_id)
  values (p_legal_process_id, v_case, btrim(p_title), btrim(p_instructions), p_agent_id, p_due_at,
          coalesce(nullif(p_priority, ''), 'NORMAL'), auth.uid(), p_source_publication_id)
  returning * into v_task;

  perform private.process_task_event(v_task, 'Tarefa para os agentes: ' || v_task.title, v_task.instructions);
  if coalesce(p_send, true) then
    v_run := private.process_task_enqueue(v_task.id);
  end if;
  return jsonb_build_object('task_id', v_task.id, 'agent_run_id', v_run,
    'status', (select t.status from public.process_tasks t where t.id = v_task.id));
end
$$;

-- Tarefas de todos os processos (aba Tarefas em Publicações), com rótulos.
--   status        lista de situações (vazio = todas); "OPEN_ALL" = tudo que não terminou
--   agent_id      agente escolhido na tarefa
--   legal_process_id
--   mine          do advogado logado (responsável do processo ou advogado do caso) ou criadas por ele
--   decision      só as que esperam decisão do advogado (saíram de publicação que pede decisão e estão abertas)
--   search        título da tarefa, título do processo, número CNJ, caso ou cliente
-- Ordem: abertas com prazo mais próximo primeiro; depois as mais recentes.
create or replace function private.list_process_tasks_all(p_filters jsonb, p_limit integer, p_offset integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_f      jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit  integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_q      text := private.review_fold(v_f ->> 'search');
  v_digits text := regexp_replace(coalesce(v_f ->> 'search', ''), '\D', '', 'g');
  v_uid    uuid := auth.uid();
  v_topics text[] := coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}');
begin
  if not private.is_internal_user() then
    raise exception 'Somente a equipe do escritório' using errcode = '42501';
  end if;
  if jsonb_typeof(v_f) <> 'object' then
    raise exception 'Filtros inválidos' using errcode = '22023';
  end if;
  return (
    with f as (
      select t.*, lp.title as process_title, lp.cnj_number, c.title as case_title,
             coalesce(i.full_name, co.legal_name) as client_name,
             coalesce(lp.responsible_user_id, c.assigned_lawyer_id) as responsible_id
      from public.process_tasks t
      join public.legal_processes lp on lp.id = t.legal_process_id and lp.deleted_at is null
      join public.legal_cases c on c.id = t.legal_case_id and c.deleted_at is null
      left join public.individual_client_details i on i.client_id = c.client_id
      left join public.company_client_details co on co.client_id = c.client_id
      left join public.judicial_publications jp on jp.id = t.source_publication_id
      where (jsonb_typeof(v_f -> 'status') is distinct from 'array'
             or t.status in (select jsonb_array_elements_text(v_f -> 'status'))
             or ('OPEN_ALL' in (select jsonb_array_elements_text(v_f -> 'status')) and t.status not in ('DONE', 'CANCELLED')))
        and (nullif(v_f ->> 'agent_id', '') is null or t.agent_id = (v_f ->> 'agent_id')::uuid)
        and (nullif(v_f ->> 'legal_process_id', '') is null or t.legal_process_id = (v_f ->> 'legal_process_id')::uuid)
        and (coalesce((v_f ->> 'mine')::boolean, false) = false
             or coalesce(lp.responsible_user_id, c.assigned_lawyer_id) = v_uid or t.created_by = v_uid)
        and (coalesce((v_f ->> 'decision')::boolean, false) = false
             or (t.status = 'OPEN' and jp.id is not null and jp.cancelled_at is null and jp.decision_topics && v_topics))
        and (v_q = ''
             or position(v_q in private.review_fold(concat_ws(' ', t.title, lp.title, c.title, i.full_name, co.legal_name))) > 0
             or (length(v_digits) >= 5 and lp.cnj_number like '%' || v_digits || '%'))
    ), o as (
      select f.*, row_number() over (
        order by (f.status in ('DONE', 'CANCELLED')), f.due_at asc nulls last, f.created_at desc, f.id) as rn
      from f
    )
    select jsonb_build_object(
      'total', (select count(*) from f),
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'id', o.id, 'title', o.title, 'instructions', o.instructions, 'status', o.status, 'priority', o.priority,
          'due_at', o.due_at, 'attempts', o.attempts, 'last_error', o.last_error,
          'agent_id', o.agent_id, 'agent_name', (select a.name from public.agents a where a.id = o.agent_id),
          'agent_run_id', o.agent_run_id,
          'legal_process_id', o.legal_process_id, 'legal_case_id', o.legal_case_id,
          'process_title', o.process_title, 'cnj_number', o.cnj_number, 'case_title', o.case_title, 'client_name', o.client_name,
          'responsible_user_id', o.responsible_id,
          'source_deadline_id', o.source_deadline_id, 'source_publication_id', o.source_publication_id,
          'decision_topics', (select to_jsonb(jp.decision_topics) from public.judicial_publications jp where jp.id = o.source_publication_id),
          'created_by', o.created_by, 'created_at', o.created_at, 'updated_at', o.updated_at,
          'completed_at', o.completed_at, 'completion_note', o.completion_note,
          'cancelled_at', o.cancelled_at, 'cancel_reason', o.cancel_reason) order by o.rn)
        from o where o.rn > v_offset and o.rn <= v_offset + v_limit), '[]'::jsonb)));
end
$$;

create or replace function public.list_process_tasks_all(p_filters jsonb default '{}', p_limit integer default 25, p_offset integer default 0)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.list_process_tasks_all(p_filters, p_limit, p_offset) $$;

-- ═════════════════════════════ 10. permissões ═════════════════════════════

-- Blocos internos e gatilhos: ninguém chama direto.
revoke all on function private.publication_act_kind(text, text) from public, anon, authenticated, service_role;
revoke all on function private.publication_decision_topics(text, text) from public, anon, authenticated, service_role;
revoke all on function private.publication_classify() from public, anon, authenticated, service_role;
revoke all on function private.publication_needs_decision(public.judicial_publications) from public, anon, authenticated, service_role;
revoke all on function private.decision_topics_label(text[]) from public, anon, authenticated, service_role;
revoke all on function private.publication_decision_notify() from public, anon, authenticated, service_role;
revoke all on function private.process_tasks_resolve_decision() from public, anon, authenticated, service_role;
revoke all on function private.deadline_task_create(uuid) from public, anon, authenticated, service_role;
-- O worker chama a captura (como na 043).
revoke all on function private.judicial_ingest_djen(uuid, text, text, date, date, boolean, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function private.judicial_ingest_djen(uuid, text, text, date, date, boolean, text, jsonb) to dg_worker;
-- Tela: a privada confere o papel.
revoke all on function private.judicial_publication_json(public.judicial_publications, boolean) from public, anon, authenticated, service_role;
revoke all on function private.list_judicial_publications(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.list_judicial_publications(jsonb) to authenticated;
revoke all on function private.list_process_tasks_all(jsonb, integer, integer) from public, anon, authenticated, service_role;
grant execute on function private.list_process_tasks_all(jsonb, integer, integer) to authenticated;
revoke all on function public.list_process_tasks_all(jsonb, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.list_process_tasks_all(jsonb, integer, integer) to authenticated;
revoke all on function public.count_publication_decisions(boolean) from public, anon, authenticated, service_role;
grant execute on function public.count_publication_decisions(boolean) to authenticated;
revoke all on function public.resolve_publication_decision(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_publication_decision(uuid, text) to authenticated;
revoke all on function public.get_decision_settings() from public, anon, authenticated, service_role;
grant execute on function public.get_decision_settings() to authenticated;
revoke all on function public.save_decision_topics(text[]) from public, anon, authenticated, service_role;
grant execute on function public.save_decision_topics(text[]) to authenticated;
revoke all on function public.create_process_task(uuid, text, text, uuid, timestamptz, text, boolean, uuid) from public, anon;
grant execute on function public.create_process_task(uuid, text, text, uuid, timestamptz, text, boolean, uuid) to authenticated;
