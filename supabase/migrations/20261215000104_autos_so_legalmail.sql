-- 104 · Autos só pelo Legalmail, e só quando alguém pede.
--
-- Por quê (15/12/2026)
--   O MNI recusou o login de advogado no eproc do TJSP e do TJRJ. A Resolução
--   TJSP 963/2025 (art. 22) prevê essa integração para órgãos públicos. O Miguel
--   decidiu tirar o MNI inteiro e não baixar nada sozinho: o Legalmail é pago.
--
-- Como fica
--   · A busca só nasce do botão "Baixar processo" (ADMIN ou advogado).
--     Processo cadastrado, prazo do DJEN e tarefa devolvida não disparam nada.
--   · O clique também segura as tarefas DESTE processo que estavam paradas só
--     por falta de autos: elas seguem sozinhas quando eles chegam.
--   · A tarefa do prazo volta à regra da 087 (aberta, pedindo os autos), e os
--     autos já baixados contam.
--   · process_autos_files, "autos não são documento do caso", envio do arquivo e
--     senha cifrada continuam como na 103.
--
-- O conector 1.5.0 continua funcionando (só não recebe mais busca do MNI).
-- 001–103 não são alteradas. Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. o que sai ═══════════════════════════════

drop trigger if exists legal_processes_autos_insert on public.legal_processes;
drop trigger if exists legal_processes_autos_cnj on public.legal_processes;
drop function if exists private.legal_processes_autos();
drop function if exists private.autos_catch_up();
drop function if exists private.autos_hold_task(uuid, uuid);
drop function if exists private.autos_since(uuid);
drop function if exists private.autos_request(uuid, boolean, timestamptz, boolean);
drop function if exists private.autos_fallback(uuid, text, text);
drop function if exists private.autos_mni_covers(text);
drop function if exists private.cnj_segment(text);

-- Buscas do MNI que ninguém concluiu deixam de existir. As do Legalmail ficam.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'process_autos' and column_name = 'mode') then
    execute $q$delete from public.process_autos where mode = 'MNI' and fetched_at is null$q$;
    execute $q$update public.process_autos set status = 'DONE', error_code = null, error_message = null
                where mode = 'MNI' and status <> 'DONE'$q$;
  end if;
end
$$;
alter table public.process_autos drop column if exists mode, drop column if exists needed;
alter table public.autos_connections drop column if exists segments;
create index if not exists process_autos_next_idx on public.process_autos (next_attempt_at) where status in ('PENDING', 'RUNNING');
drop index if exists public.process_autos_queue_idx;
comment on table public.process_autos is 'Busca dos autos de cada processo pelo Legalmail, pedida por uma pessoa (103, 104).';

delete from public.autos_credentials where target <> 'LEGALMAIL';
alter table public.autos_credentials drop constraint if exists autos_credentials_target_check;
alter table public.autos_credentials add constraint autos_credentials_target_check check (target = 'LEGALMAIL');

-- Um interruptor só: "Legalmail ligado" (enabled).
update public.autos_settings set enabled = enabled and legalmail_enabled, legalmail_enabled = true
 where not legalmail_enabled;

-- Tarefa que esperava uma busca que não existe mais volta a pedir os autos.
update public.process_tasks t
   set autos_wait = false, last_error = 'Anexe os autos do processo e envie a tarefa.'
 where t.autos_wait and not exists (select 1 from public.process_autos a where a.legal_process_id = t.legal_process_id);

-- ═════════════════════════════ 2. tarefas ═════════════════════════════════

-- Como na 047: a tarefa devolvida fica aberta com o motivo, sem busca sozinha.
create or replace function private.process_tasks_follow_run()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.process_tasks;
begin
  select * into v_task from public.process_tasks t
   where t.agent_run_id = new.id and t.status not in ('DONE', 'CANCELLED')
   for update;
  if v_task.id is null then
    return null;
  end if;
  if new.status = 'RUNNING' then
    update public.process_tasks set status = 'IN_PROGRESS' where id = v_task.id;
  elsif new.status = 'QUEUED' then
    -- Computador parou de responder: a execução volta para a fila.
    update public.process_tasks set status = 'QUEUED' where id = v_task.id;
  elsif new.status in ('WAITING_HUMAN', 'COMPLETED') then
    update public.process_tasks set status = 'IN_REVIEW' where id = v_task.id and status <> 'IN_REVIEW';
    if v_task.status <> 'IN_REVIEW' then
      perform private.process_task_event(v_task, 'Tarefa entregue pelo agente: ' || v_task.title,
        'Aguardando a revisão da equipe (Revisões) e o check de concluída.', 'AGENT');
    end if;
  elsif new.status in ('FAILED', 'CANCELLED') then
    update public.process_tasks
       set status = 'OPEN',
           last_error = left(coalesce(case when new.status = 'CANCELLED' then 'Execução interrompida.' end,
                                      new.error_message, 'O agente não concluiu a tarefa.'), 1000)
     where id = v_task.id;
  end if;
  return null;
end
$$;

-- Igual à 087, com uma diferença: autos já baixados (ou anexados) do processo
-- também valem como "tem com o que trabalhar".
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
  if not private.case_has_own_document(v_d.legal_case_id) and not private.autos_ready(v_proc.id, '-infinity') then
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

-- ═════════════════════════════ 3. o pedido ════════════════════════════════

-- Botão "Baixar processo": sempre busca de novo. Já em andamento, não recomeça.
create or replace function public.request_process_autos(p_legal_process_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.autos_require('{ADMIN,LAWYER}');
  if not coalesce((public.get_process_autos(p_legal_process_id) ->> 'available')::boolean, false) then
    raise exception 'O Legalmail não está ligado. Cadastre o token em DG Brasil → Integrações' using errcode = '22023';
  end if;

  insert into public.process_autos as a (legal_process_id, requested_by)
  values (p_legal_process_id, auth.uid())
  on conflict (legal_process_id) do update
    set status = 'PENDING', requested_by = excluded.requested_by, requested_at = now(), attempts = 0, next_attempt_at = now(),
        last_pieces = null, legalmail_started_at = null, error_code = null, error_message = null, updated_at = now()
    where a.status in ('DONE', 'FAILED');

  -- As tarefas paradas só por falta dos autos esperam por esta busca.
  update public.process_tasks t
     set autos_wait = true, autos_actor = auth.uid(),
         last_error = 'Buscando os autos do processo: a tarefa segue sozinha quando eles chegarem.'
   where t.legal_process_id = p_legal_process_id and t.status = 'OPEN' and (t.due_at is null or t.due_at > now())
     and (t.autos_wait or t.last_error = 'Anexe os autos do processo e envie a tarefa.'
          or t.last_error ~* 'AUTOS (N[ÃA]O BAIXADOS|INCOMPLETOS)');

  perform private.record_audit_event('PROCESS_AUTOS_REQUESTED', 'legal_processes', p_legal_process_id, '{}');
  return public.get_process_autos(p_legal_process_id);
end
$$;

-- ═════════════════════════════ 4. portas do computador ════════════════════

-- "mode" é fixo: o conector 1.5.0 ainda o lê.
create or replace function private.autos_fetch_json(p_legal_process_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'process_id', a.legal_process_id, 'cnj', p.cnj_number, 'mode', 'LEGALMAIL', 'last_pieces', a.last_pieces,
    'limit', s.legalmail_limit, 'certificate_id', s.legalmail_certificate_id)
  from public.process_autos a
  join public.legal_processes p on p.id = a.legal_process_id
  cross join public.autos_settings s
  where a.legal_process_id = p_legal_process_id
$$;

-- Uma chamada por minuto: o computador diz se tem o token, confirma o que
-- gravou, recebe token novo e, se pedir, uma busca para fazer.
--   p_state: { public_key, legalmail: bool, received: [uuid], info: {…para a tela…} }
create or replace function private.executor_autos_sync(p_token_hash text, p_state jsonb, p_claim boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec  public.executors := private.executor_require(p_token_hash, 'jobs.claim');
  v_s     public.autos_settings;
  v_lm    boolean := coalesce((p_state ->> 'legalmail')::boolean, false);
  v_id    uuid;
  v_fetch jsonb;
  r       record;
begin
  if jsonb_typeof(p_state) is distinct from 'object' or length(p_state::text) > 30000 then
    raise exception 'Situação dos autos inválida' using errcode = '22023';
  end if;
  select * into v_s from public.autos_settings where id;

  insert into public.autos_connections (executor_id, public_key, legalmail, state, reported_at)
  values (v_exec.id, p_state ->> 'public_key', v_lm, coalesce(p_state -> 'info', '{}'), now())
  on conflict (executor_id) do update
    set public_key = excluded.public_key, legalmail = excluded.legalmail, state = excluded.state, reported_at = now();
  if jsonb_array_length(coalesce(p_state -> 'received', '[]')) > 0 then
    update public.autos_credentials
       set ciphertext = null, received_at = now()
     where executor_id = v_exec.id and received_at is null
       and id in (select x::uuid from jsonb_array_elements_text(p_state -> 'received') x);
  end if;

  -- Computador que sumiu no meio: 5 minutos sem batimento devolvem a busca. Duas
  -- quedas seguidas param: é pago, e repetir poderia pagar de novo a cada vez.
  for r in
    select a.legal_process_id, a.error_code from public.process_autos a
    where a.status = 'RUNNING' and a.heartbeat_at < now() - interval '5 minutes'
    for update skip locked
  loop
    if r.error_code = 'INTERROMPIDO' then
      perform private.autos_fail(r.legal_process_id, 'INTERROMPIDO', 'O computador parou duas vezes no meio do download.');
    else
      update public.process_autos
         set status = 'PENDING', next_attempt_at = now(), error_code = 'INTERROMPIDO',
             error_message = 'O computador parou no meio do download.', updated_at = now()
       where legal_process_id = r.legal_process_id;
    end if;
  end loop;
  -- Desligado ou sem token enquanto a busca esperava: avisa, em vez de esperar para sempre.
  if not private.autos_legalmail_ready() then
    for r in select a.legal_process_id from public.process_autos a where a.status = 'PENDING' for update skip locked loop
      perform private.autos_fail(r.legal_process_id, 'SEM_LEGALMAIL', 'O Legalmail foi desligado ou o token dele não vale mais (DG Brasil → Integrações).');
    end loop;
  end if;

  if coalesce(p_claim, false) and v_lm and v_s.enabled and private.worker_ai_enabled() then
    select a.legal_process_id into v_id
    from public.process_autos a
    join public.legal_processes p on p.id = a.legal_process_id and p.deleted_at is null and p.cnj_number is not null
    where a.status = 'PENDING' and a.next_attempt_at <= now()
    order by a.next_attempt_at
    limit 1
    for update of a skip locked;
    if v_id is not null then
      update public.process_autos
         set status = 'RUNNING', executor_id = v_exec.id, started_at = now(), heartbeat_at = now(),
             attempts = attempts + 1, updated_at = now(), legalmail_started_at = coalesce(legalmail_started_at, now())
       where legal_process_id = v_id;
      v_fetch := private.autos_fetch_json(v_id);
    end if;
  end if;

  return jsonb_build_object(
    'enabled', v_s.enabled,
    'certificate_id', v_s.legalmail_certificate_id,
    'credentials', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'target', c.target, 'ciphertext', c.ciphertext) order by c.created_at)
                             from public.autos_credentials c where c.executor_id = v_exec.id and c.received_at is null), '[]'::jsonb),
    'fetch', v_fetch);
end
$$;

-- Igual à 103, sem o ramo do MNI.
create or replace function private.executor_autos_finish(p_token_hash text, p_legal_process_id uuid, p_result jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a     public.process_autos;
  v_p     record;
  v_n     integer;
  v_title text;
  v_doc   uuid;
  v_code  text := left(coalesce(p_result ->> 'code', 'INDISPONIVEL'), 60);
  v_msg   text := left(coalesce(nullif(btrim(p_result ->> 'message'), ''), 'Motivo não informado.'), 500);
  f       record;
begin
  v_a := private.autos_running(p_token_hash, p_legal_process_id);
  select p.legal_case_id, p.cnj_number, c.client_id into v_p
  from public.legal_processes p join public.legal_cases c on c.id = p.legal_case_id where p.id = p_legal_process_id;

  if not coalesce((p_result ->> 'ok')::boolean, false) then
    if v_a.legalmail_started_at > now() - interval '24 hours'
       and (v_code = 'AGUARDE' or coalesce((p_result ->> 'retry')::boolean, false)) then
      -- O Legalmail trabalha em segundo plano: o conector volta em 10 minutos.
      update public.process_autos
         set status = 'PENDING', next_attempt_at = now() + interval '10 minutes',
             last_pieces = case when v_code = 'AGUARDE' then coalesce((p_result ->> 'pieces')::integer, -1) else last_pieces end,
             error_code = v_code, error_message = v_msg, updated_at = now()
       where legal_process_id = p_legal_process_id;
    else
      perform private.autos_fail(p_legal_process_id, v_code, v_msg);
    end if;
    return jsonb_build_object('status', (select a.status from public.process_autos a where a.legal_process_id = p_legal_process_id));
  end if;

  v_n := jsonb_array_length(coalesce(p_result -> 'files', '[]'));
  if v_n not between 1 and 40 then
    raise exception 'Nenhum arquivo dos autos' using errcode = '22023';
  end if;
  for f in select x.value as j, x.ordinality::integer as part
           from jsonb_array_elements(p_result -> 'files') with ordinality x order by x.ordinality loop
    v_doc := (f.j ->> 'document_id')::uuid;
    if f.j ->> 'storage_object_name' is distinct from private.legal_document_object_name(
         v_p.client_id, v_doc, (f.j ->> 'document_version_id')::uuid, f.j ->> 'filename') then
      raise exception 'Caminho do arquivo não corresponde a este processo' using errcode = '42501';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'legal-documents' and o.name = f.j ->> 'storage_object_name') then
      raise exception 'Arquivo ainda não chegou ao Storage' using errcode = 'P0002';
    end if;
    if coalesce(f.j ->> 'checksum_sha256', '') !~ '^[0-9a-f]{64}$' then
      raise exception 'Checksum SHA-256 obrigatório' using errcode = '22023';
    end if;
    v_title := 'Autos do processo ' || private.format_cnj(v_p.cnj_number)
      || case when v_n > 1 then format(' (parte %s de %s)', f.part, v_n) else '' end;
    if not exists (select 1 from public.documents d where d.id = v_doc) then
      insert into public.documents (id, client_id, category, title, description, visibility, is_informative)
      values (v_doc, v_p.client_id, 'OTHER', v_title, 'Baixados pelo DG Brasil. Só para consulta.', 'INTERNAL', true);
      -- Antes do vínculo com o caso: é o que impede os autos de disparar "CASO NOVO".
      insert into public.process_autos_files (document_id, legal_process_id, part) values (v_doc, p_legal_process_id, f.part)
      on conflict (legal_process_id, part) do update set document_id = excluded.document_id;
      insert into public.case_documents (legal_case_id, document_id, purpose) values (v_p.legal_case_id, v_doc, 'COURT_RECORDS');
      insert into public.process_documents (legal_process_id, document_id, purpose) values (p_legal_process_id, v_doc, 'COURT_RECORDS');
    elsif exists (select 1 from public.process_autos_files pf
                  where pf.document_id = v_doc and pf.legal_process_id = p_legal_process_id and pf.part = f.part) then
      update public.documents set title = v_title where id = v_doc;
    else
      raise exception 'O documento não é dos autos deste processo' using errcode = '42501';
    end if;
    insert into public.document_versions (id, document_id, storage_object_name, original_filename, mime_type, file_size, checksum_sha256, source)
    values ((f.j ->> 'document_version_id')::uuid, v_doc, f.j ->> 'storage_object_name', f.j ->> 'filename',
            'application/pdf', (f.j ->> 'size')::bigint, f.j ->> 'checksum_sha256', 'EXTERNAL');
  end loop;
  -- Autos que encolheram (menos partes): as que sobraram saem do caso.
  update public.documents set deleted_at = now()
   where deleted_at is null and id in (select pf.document_id from public.process_autos_files pf
                                       where pf.legal_process_id = p_legal_process_id and pf.part > v_n);
  delete from public.process_autos_files where legal_process_id = p_legal_process_id and part > v_n;

  update public.process_autos
     set status = 'DONE', error_code = null, error_message = null, fetched_at = now(), updated_at = now(),
         content_until = coalesce(nullif(p_result ->> 'content_until', '')::timestamptz, v_a.started_at),
         source = left(p_result ->> 'source', 60), pieces = (p_result ->> 'pieces')::integer,
         pages = (p_result ->> 'pages')::integer, cost = coalesce((p_result ->> 'cost')::numeric, 0)
   where legal_process_id = p_legal_process_id;
  insert into public.process_events (legal_process_id, event_type, title, description, occurred_at, source, important, raw_data)
  values (p_legal_process_id, 'AUTOS', 'Autos baixados',
          format('%s peça(s), %s página(s), por %s.', p_result ->> 'pieces', p_result ->> 'pages', left(p_result ->> 'source', 60)),
          now(), 'AGENT', false, jsonb_build_object('source', left(p_result ->> 'source', 60), 'cost', p_result -> 'cost'));
  perform private.autos_release_tasks(p_legal_process_id, true);
  return jsonb_build_object('status', 'DONE');
end
$$;

-- ═════════════════════════════ 5. tela ════════════════════════════════════

create or replace function public.get_autos_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean;
begin
  perform private.autos_require('{}');
  v_admin := private.is_admin();
  return jsonb_build_object(
    'can_manage', v_admin,
    'settings', (select jsonb_build_object('enabled', s.enabled, 'legalmail_enabled', s.legalmail_enabled, 'legalmail_limit', s.legalmail_limit,
                                           'legalmail_certificate_id', s.legalmail_certificate_id) from public.autos_settings s where s.id),
    'legalmail_ready', private.autos_legalmail_ready(),
    'counts', (select jsonb_build_object(
                 'queued', count(*) filter (where a.status in ('PENDING', 'RUNNING')),
                 'failed', count(*) filter (where a.status = 'FAILED'),
                 'done_30_days', count(*) filter (where a.fetched_at > now() - interval '30 days')) from public.process_autos a),
    'connections', case when v_admin then coalesce((
      select jsonb_agg(jsonb_build_object(
        'executor_id', e.id, 'name', e.name, 'online', coalesce(e.last_seen_at > now() - interval '3 minutes', false), 'reported_at', c.reported_at,
        'public_key', c.public_key, 'state', c.state,
        'pending', coalesce((select jsonb_agg(k.target) from public.autos_credentials k where k.executor_id = e.id and k.received_at is null), '[]'::jsonb))
        order by c.reported_at desc)
      from public.autos_connections c join public.executors e on e.id = c.executor_id and e.revoked_at is null), '[]'::jsonb) else '[]'::jsonb end,
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object('process_id', x.legal_process_id, 'cnj', x.cnj_number, 'status', x.status, 'source', x.source,
                                          'pieces', x.pieces, 'pages', x.pages, 'cost', x.cost, 'error', x.error_message, 'updated_at', x.updated_at)
                       order by x.updated_at desc)
      from (select a.*, p.cnj_number from public.process_autos a
            join public.legal_processes p on p.id = a.legal_process_id and p.deleted_at is null
            order by a.updated_at desc limit 8) x), '[]'::jsonb));
end
$$;

create or replace function public.get_process_autos(p_legal_process_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.autos_require('{}');
  return (
    select jsonb_build_object(
      'can_request', private.user_internal_role(auth.uid()) in ('ADMIN', 'LAWYER'),
      'available', p.cnj_number is not null and private.autos_legalmail_ready(),
      'limit', s.legalmail_limit,
      'status', a.status, 'source', a.source, 'fetched_at', a.fetched_at, 'content_until', a.content_until,
      'pieces', a.pieces, 'pages', a.pages, 'cost', a.cost, 'error', a.error_message,
      'waiting_tasks', (select count(*) from public.process_tasks t where t.legal_process_id = p.id and t.autos_wait))
    from public.legal_processes p
    cross join public.autos_settings s
    left join public.process_autos a on a.legal_process_id = p.id
    where p.id = p_legal_process_id and p.deleted_at is null);
end
$$;
-- Permissões: "create or replace" mantém as da 103. Nenhuma função nova.
