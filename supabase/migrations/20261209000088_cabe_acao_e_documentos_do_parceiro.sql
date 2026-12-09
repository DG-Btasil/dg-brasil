-- 088 · "Cabe ação?" e a volta ao parceiro com a lista de documentos
--
-- Por quê (09/12/2026)
--   O parceiro manda primeiro só o nome, o CPF e o HISCON. O escritório analisa
--   (Clara) e o advogado decide se cabe ação. Até aqui:
--     · aprovar a análise chamava NA HORA o orquestrador, que punha o Lucas e a
--       Alice para trabalhar antes de o parceiro mandar os documentos;
--     · "não cabe" não tinha botão: rejeitar a análise em Revisões quer dizer
--       "a análise saiu errada"; era preciso ir ao caso e rejeitá-lo;
--     · pedir os documentos era uma pendência solta, escrita à mão, e a resposta
--       do parceiro não chamava ninguém.
--
-- Decisões (advogada, 09/12/2026)
--   · Documentos que o parceiro manda quando cabe: identificação, comprovante
--     de residência, comprovante de renda ou extrato de pagamento, procuração,
--     contrato de honorários e declaração de hipossuficiência (dá para pedir
--     outros). O parceiro colhe tudo, inclusive as assinaturas: o escritório não
--     fala com o cliente. A forma de pagamento vem do parceiro.
--   · O advogado escolhe quais ações seguem. Prazo do parceiro: 48 horas.
--   · Motivo de não caber: "Não tem viabilidade".
--
-- O que muda (só para caso que veio de parceiro)
--   1. Análise aprovada NÃO chama mais o orquestrador: avisa o advogado do caso
--      (e os ADMIN, sem advogado) para decidir se cabe ação.
--   2. decide_case_viability (ADMIN ou advogado), opcionalmente aprovando a
--      revisão da análise na mesma transação:
--        · NÃO CABE: o caso é rejeitado com o motivo que o parceiro vê
--          ("Não tem viabilidade." + complemento);
--        · CABE: o caso é ACEITO (com o advogado de quem decidiu, se não houver)
--          e nasce UMA pendência ao parceiro, "Documentos para a ação", com a
--          lista de documentos e os dados do cliente que faltam, prazo de 48 h.
--          As ações escolhidas ficam no caso (viability_actions).
--   3. O parceiro, na pendência: anexa um arquivo para cada item
--      (attach_partner_request_item), completa os dados do cliente que faltam
--      (partner_complete_client: só preenche o que está vazio, nunca
--      sobrescreve) e clica em "Enviar ao escritório"
--      (submit_partner_documents), que só passa com tudo completo.
--   4. Enviado: o caso volta ao orquestrador como "ANÁLISE APROVADA" (o roteiro
--      do computador do escritório já reconhece esse começo), com a decisão do
--      advogado (ações que seguem) e os documentos recebidos. Procuração,
--      contrato e declaração assinados vieram: o recado diz para não gerar o
--      kit do Lucas, só a inicial. Sem orquestrador ligado, roda a lista fixa
--      da 056. Uma vez por pendência.
--   5. Na lista de documentos, a mensagem do parceiro não marca a pendência
--      como respondida (private.answer_partner_request, 026): só o envio.
--   6. Lembrete: pendência de documentos vencida avisa o parceiro e o advogado
--      do caso, uma vez (private.notify_partner_documents_overdue, de hora em
--      hora).
--   Caso do próprio escritório (sem parceiro) segue como antes (081).
--
-- 001–087 não são alteradas (legal_cases e partner_requests ganham colunas
-- por ALTER; private.analysis_sequence_enqueue é redefinida a partir da 081).

-- ═════════════════════════════ 1. colunas e tabela ════════════════════════

alter table public.legal_cases
  add column if not exists viability text check (viability is null or viability in ('VIABLE', 'NOT_VIABLE')),
  add column if not exists viability_actions text check (viability_actions is null or length(viability_actions) <= 4000),
  add column if not exists viability_decided_at timestamptz,
  add column if not exists viability_decided_by uuid references public.profiles (id) on delete restrict;

comment on column public.legal_cases.viability is 'Decisão do advogado depois da análise (088): VIABLE (cabe ação) ou NOT_VIABLE.';
comment on column public.legal_cases.viability_actions is 'Ações que seguem, escolhidas pelo advogado ao decidir que cabe ação (088). Vai ao orquestrador.';

alter table public.partner_requests
  add column if not exists purpose text check (purpose is null or purpose in ('CASE_DOCUMENTS')),
  add column if not exists checklist jsonb check (checklist is null or jsonb_typeof(checklist) = 'object'),
  add column if not exists overdue_notified_at timestamptz;

comment on column public.partner_requests.purpose is 'CASE_DOCUMENTS: a lista de documentos que o parceiro manda depois que o advogado decide que cabe ação (088).';
comment on column public.partner_requests.checklist is '{"documents":[{"key","label"}], "client_fields":["nationality",…]} (088).';

-- Uma lista de documentos em aberto por caso.
create unique index if not exists partner_requests_one_open_documents_idx
  on public.partner_requests (legal_case_id) where purpose = 'CASE_DOCUMENTS' and status in ('OPEN', 'ANSWERED');

-- Arquivos anexados a cada item da lista (sem mensagem: anexar não avisa ninguém).
create table if not exists public.partner_request_items (
  id                 uuid primary key default gen_random_uuid(),
  partner_request_id uuid not null references public.partner_requests (id) on delete restrict,
  item_key           text not null check (item_key ~ '^[A-Z0-9_]{1,40}$'),
  document_id        uuid not null references public.documents (id) on delete restrict,
  created_by         uuid references public.profiles (id) on delete restrict,
  created_at         timestamptz not null default now(),
  unique (partner_request_id, item_key, document_id)
);

create index if not exists partner_request_items_request_idx on public.partner_request_items (partner_request_id, item_key);

comment on table public.partner_request_items is
  'Arquivos que o parceiro anexou a cada item da lista "Documentos para a ação" (088). Grava-se só por attach_partner_request_item.';

alter table public.partner_request_items enable row level security;
-- Lê quem lê a pendência (equipe interna; o parceiro, as do próprio escritório).
drop policy if exists partner_request_items_select on public.partner_request_items;
create policy partner_request_items_select on public.partner_request_items for select to authenticated
  using (exists (select 1 from public.partner_requests q where q.id = partner_request_id));
revoke all on public.partner_request_items from public, anon, authenticated;
grant select on public.partner_request_items to authenticated;

-- ═════════════════════════════ 2. o que falta do cliente ══════════════════

-- Dados do cliente que faltam para a procuração e a inicial. PF: nacionalidade,
-- estado civil, profissão; PF e PJ: e-mail, telefone e endereço completo.
create or replace function private.client_missing_fields(p_client_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select array_remove(array[
    case when c.kind = 'INDIVIDUAL' and nullif(btrim(coalesce(i.nationality, '')), '') is null then 'nationality' end,
    case when c.kind = 'INDIVIDUAL' and i.marital_status is null then 'marital_status' end,
    case when c.kind = 'INDIVIDUAL' and nullif(btrim(coalesce(i.profession, '')), '') is null then 'profession' end,
    case when not exists (select 1 from public.client_contacts cc where cc.client_id = c.id and cc.type = 'EMAIL' and cc.is_primary) then 'email' end,
    case when not exists (select 1 from public.client_contacts cc where cc.client_id = c.id and cc.type = 'PHONE' and cc.is_primary) then 'phone' end,
    case when not exists (select 1 from public.client_addresses a where a.client_id = c.id and a.is_primary
                            and a.postal_code is not null and nullif(btrim(coalesce(a.street, '')), '') is not null
                            and nullif(btrim(coalesce(a.number, '')), '') is not null and nullif(btrim(coalesce(a.neighborhood, '')), '') is not null
                            and nullif(btrim(coalesce(a.city, '')), '') is not null and a.state is not null) then 'address' end
  ], null)
  from public.clients c
  left join public.individual_client_details i on i.client_id = c.id
  where c.id = p_client_id
$$;

-- Para a tela: o que falta do cliente do caso (equipe interna e parceiro do caso).
create or replace function public.get_case_client_missing(p_legal_case_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_client uuid;
begin
  if not (private.is_internal_user() or (private.is_partner_user() and private.can_access_case(p_legal_case_id))) then
    raise exception 'Caso não encontrado' using errcode = '42501';
  end if;
  select c.client_id into v_client from public.legal_cases c where c.id = p_legal_case_id and c.deleted_at is null;
  if v_client is null then
    raise exception 'Caso não encontrado' using errcode = 'P0002';
  end if;
  return jsonb_build_object('client_id', v_client, 'missing', to_jsonb(private.client_missing_fields(v_client)));
end
$$;

-- ═════════════════════════════ 3. análise aprovada ════════════════════════

-- Igual à 081, com uma regra na frente: caso que veio de PARCEIRO não chama o
-- orquestrador ao aprovar a análise. Ele espera a decisão "cabe ação?" (2) e os
-- documentos do parceiro (4). Aqui só avisa quem decide — menos quando a
-- aprovação é a própria decisão (dg.viability_deciding, na mesma transação).
create or replace function private.analysis_sequence_enqueue(p_review_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rev   record;
  v_agent uuid := private.case_orchestrator();
  v_actor uuid;
  v_key   uuid;
  v_run   uuid;
  v_err   text;
  v_case  record;
  v_to    uuid;
begin
  select r.id, r.legal_case_id, r.legal_process_id, r.legal_analysis_result_id into v_rev
    from public.reviews r
   where r.id = p_review_id and r.status = 'APPROVED' and r.legal_analysis_result_id is not null;
  if v_rev.id is null then
    return 0;
  end if;

  select c.id, c.title, c.partner_organization_id, c.assigned_lawyer_id, c.viability into v_case
    from public.legal_cases c where c.id = v_rev.legal_case_id;
  if v_case.partner_organization_id is not null then
    if coalesce(current_setting('dg.viability_deciding', true), '') <> v_case.id::text and v_case.viability is null then
      for v_to in
        select x from unnest(array[v_case.assigned_lawyer_id]) x where x is not null
        union
        select a from private.active_admin_ids() a where v_case.assigned_lawyer_id is null
      loop
        perform private.notify(v_to, 'CASE_UPDATE', 'Análise aprovada: cabe ação?',
          'Decida no caso "' || v_case.title || '" se cabe ação. Cabendo, o parceiro recebe a lista de documentos; não cabendo, recebe o motivo.',
          'WARNING', 'viability-pending:' || v_rev.id, v_case.id);
      end loop;
    end if;
    perform private.record_audit_event('AUTO_SEQUENCE_WAITING_VIABILITY', 'legal_cases', v_case.id,
      jsonb_build_object('review_id', v_rev.id, 'legal_analysis_result_id', v_rev.legal_analysis_result_id));
    return 0;
  end if;

  if v_agent is null then
    return private.analysis_sequence_fixed(p_review_id);
  end if;

  v_key := md5('analise-aprovada:' || v_rev.legal_analysis_result_id::text)::uuid;
  if exists (select 1 from public.agent_runs r where r.idempotency_key = v_key) then
    return 0;
  end if;
  select d.decided_by into v_actor
    from public.review_decisions d
   where d.review_id = p_review_id and d.decision = 'APPROVE'
   order by d.created_at desc
   limit 1;

  begin
    v_run := private.request_agent_run(v_agent, v_rev.legal_case_id, v_rev.legal_process_id,
      private.analysis_approved_request(p_review_id),
      jsonb_build_object('analise_aprovada', 'true',
                         'review_id', v_rev.id::text,
                         'legal_analysis_result_id', v_rev.legal_analysis_result_id::text),
      'EXECUTE', v_actor);
    update public.agent_runs set idempotency_key = v_key where id = v_run;
    perform private.record_audit_event('AUTO_SEQUENCE_QUEUED', 'legal_cases', v_rev.legal_case_id,
      jsonb_build_object('review_id', v_rev.id, 'legal_analysis_result_id', v_rev.legal_analysis_result_id,
                         'agent_id', v_agent, 'agent_run_id', v_run, 'orchestrator', true));
    return 1;
  exception when others then
    get stacked diagnostics v_err = message_text;
    perform private.record_audit_event('AUTO_SEQUENCE_FAILED', 'legal_cases', v_rev.legal_case_id,
      jsonb_build_object('review_id', v_rev.id, 'legal_analysis_result_id', v_rev.legal_analysis_result_id,
                         'agent_id', v_agent, 'orchestrator', true, 'error', left(v_err, 500)));
    return private.analysis_sequence_fixed(p_review_id);
  end;
end
$$;

-- A última revisão APROVADA de análise do caso (a que o advogado olhou para decidir).
create or replace function private.case_approved_analysis_review(p_legal_case_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.id from public.reviews r
  where r.legal_case_id = p_legal_case_id and r.status = 'APPROVED' and r.legal_analysis_result_id is not null
  order by r.decided_at desc nulls last, r.created_at desc
  limit 1
$$;

-- ═════════════════════════════ 4. cabe ação? ══════════════════════════════

-- Itens padrão da lista (decisão da advogada). A tela pode tirar itens e
-- acrescentar outros (chave OTHER_1, OTHER_2…).
create or replace function private.default_partner_documents()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_array(
    jsonb_build_object('key', 'IDENTITY', 'label', 'Documento de identificação'),
    jsonb_build_object('key', 'RESIDENCE', 'label', 'Comprovante de residência'),
    jsonb_build_object('key', 'INCOME', 'label', 'Comprovante de renda ou extrato de pagamento'),
    jsonb_build_object('key', 'POWER_OF_ATTORNEY', 'label', 'Procuração assinada'),
    jsonb_build_object('key', 'FEE_CONTRACT', 'label', 'Contrato de honorários assinado'),
    jsonb_build_object('key', 'HARDSHIP_DECLARATION', 'label', 'Declaração de hipossuficiência assinada'))
$$;

-- p_data (cabe ação): {actions, documents:[{key,label}], message, internal_note}
-- p_data (não cabe):  {reason, internal_note}
-- p_review_id: revisão da análise ainda em aberto, aprovada aqui mesmo.
create or replace function public.decide_case_viability(
  p_legal_case_id uuid,
  p_viable        boolean,
  p_data          jsonb default '{}',
  p_review_id     uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_case    public.legal_cases;
  v_rev     record;
  v_actions text := nullif(btrim(coalesce(p_data ->> 'actions', '')), '');
  v_reason  text;
  v_docs    jsonb;
  v_missing text[];
  v_request uuid;
  d         jsonb;
  v_keys    text[] := '{}';
begin
  if not private.has_internal_role('ADMIN', 'LAWYER') then
    raise exception 'Somente ADMIN ou advogado decide se cabe ação' using errcode = '42501';
  end if;
  if p_viable is null then
    raise exception 'Diga se cabe ação' using errcode = '22023';
  end if;
  select * into v_case from public.legal_cases c where c.id = p_legal_case_id and c.deleted_at is null for update;
  if v_case.id is null then
    raise exception 'Caso não encontrado' using errcode = 'P0002';
  end if;
  if v_case.partner_organization_id is null then
    raise exception 'Este caso não veio de parceiro: siga pelo caso e pelas Revisões' using errcode = '55000';
  end if;
  if v_case.viability is not null then
    raise exception 'A decisão deste caso já foi registrada' using errcode = '55000';
  end if;
  if v_case.status in ('DRAFT', 'REJECTED', 'CLOSED', 'ARCHIVED') then
    raise exception 'O caso não está em análise' using errcode = '55000';
  end if;

  -- A revisão da análise: aprovada agora (se veio em aberto) ou já aprovada antes.
  if p_review_id is not null then
    select r.id, r.status, r.legal_case_id, r.legal_analysis_result_id into v_rev
      from public.reviews r where r.id = p_review_id for update;
    if v_rev.id is null or v_rev.legal_case_id is distinct from p_legal_case_id or v_rev.legal_analysis_result_id is null then
      raise exception 'A revisão não é da análise deste caso' using errcode = '23514';
    end if;
    if v_rev.status in ('PENDING', 'REOPENED') then
      perform set_config('dg.viability_deciding', p_legal_case_id::text, true);
      perform private.decide_review(p_review_id, 'APPROVE',
        case when p_viable then 'Cabe ação: ' || coalesce(v_actions, '') else 'Análise conferida: não cabe ação.' end);
      perform set_config('dg.viability_deciding', '', true);
    elsif v_rev.status <> 'APPROVED' then
      raise exception 'A revisão desta análise já foi decidida de outro jeito' using errcode = '55000';
    end if;
  elsif private.case_approved_analysis_review(p_legal_case_id) is null then
    raise exception 'Aprove a análise antes de decidir' using errcode = '55000';
  end if;

  if not p_viable then
    v_reason := 'Não tem viabilidade.' || coalesce(' ' || nullif(btrim(coalesce(p_data ->> 'reason', '')), ''), '');
    update public.legal_cases
       set status = 'REJECTED', rejection_reason_public = left(v_reason, 2000),
           viability = 'NOT_VIABLE', viability_decided_at = now(), viability_decided_by = v_uid
     where id = p_legal_case_id;
    insert into public.legal_case_internal_details (legal_case_id, rejection_reason_internal)
    values (p_legal_case_id, left(nullif(btrim(coalesce(p_data ->> 'internal_note', '')), ''), 2000))
    on conflict (legal_case_id) do update set rejection_reason_internal = excluded.rejection_reason_internal;
    perform private.record_audit_event('CASE_VIABILITY_DECIDED', 'legal_cases', p_legal_case_id,
      jsonb_build_object('viable', false));
    return jsonb_build_object('legal_case_id', p_legal_case_id, 'viable', false);
  end if;

  if v_actions is null then
    raise exception 'Diga quais ações vão seguir' using errcode = '22023';
  end if;
  v_docs := coalesce(p_data -> 'documents', private.default_partner_documents());
  if jsonb_typeof(v_docs) <> 'array' or jsonb_array_length(v_docs) > 20 then
    raise exception 'Lista de documentos inválida' using errcode = '22023';
  end if;
  for d in select * from jsonb_array_elements(v_docs) loop
    if coalesce(d ->> 'key', '') !~ '^[A-Z0-9_]{1,40}$' or nullif(btrim(coalesce(d ->> 'label', '')), '') is null
       or length(d ->> 'label') > 200 or (d ->> 'key') = any (v_keys) then
      raise exception 'Item da lista de documentos inválido' using errcode = '22023';
    end if;
    v_keys := v_keys || (d ->> 'key');
  end loop;
  v_missing := private.client_missing_fields(v_case.client_id);
  if jsonb_array_length(v_docs) = 0 and cardinality(v_missing) = 0 then
    raise exception 'Peça pelo menos um documento' using errcode = '22023';
  end if;

  update public.legal_cases
     set status = case when status in ('ACCEPTED', 'IN_PROGRESS') then status else 'ACCEPTED' end,
         assigned_lawyer_id = coalesce(assigned_lawyer_id, v_uid),
         viability = 'VIABLE', viability_actions = left(v_actions, 4000),
         viability_decided_at = now(), viability_decided_by = v_uid
   where id = p_legal_case_id;

  insert into public.partner_requests
    (partner_organization_id, legal_case_id, type, purpose, title, description, due_at, checklist)
  values
    (v_case.partner_organization_id, p_legal_case_id, 'DOCUMENT', 'CASE_DOCUMENTS', 'Documentos para a ação',
     left(concat_ws(E'\n\n',
       'Cabe ação para este cliente. Envie os documentos da lista e complete os dados do cliente que faltam, em até 48 horas.',
       nullif(btrim(coalesce(p_data ->> 'message', '')), '')), 5000),
     now() + interval '48 hours',
     jsonb_build_object('documents', (select coalesce(jsonb_agg(jsonb_build_object('key', x ->> 'key', 'label', btrim(x ->> 'label'))), '[]')
                                        from jsonb_array_elements(v_docs) x),
                        'client_fields', to_jsonb(v_missing)))
  returning id into v_request;

  perform private.record_audit_event('CASE_VIABILITY_DECIDED', 'legal_cases', p_legal_case_id,
    jsonb_build_object('viable', true, 'partner_request_id', v_request, 'documents', jsonb_array_length(v_docs),
                       'client_fields', to_jsonb(v_missing)));
  return jsonb_build_object('legal_case_id', p_legal_case_id, 'viable', true, 'partner_request_id', v_request);
end
$$;

-- ═════════════════════════════ 5. o parceiro responde ═════════════════════

-- A pendência de documentos que a pessoa pode operar (parceiro do caso, ou a
-- equipe interna em nome dele, ex.: recebeu por outro canal).
create or replace function private.documents_request_for_update(p_request_id uuid)
returns public.partner_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q public.partner_requests;
begin
  select * into v_q from public.partner_requests q where q.id = p_request_id for update;
  if v_q.id is null or v_q.purpose is distinct from 'CASE_DOCUMENTS'
     or not (private.has_internal_role('ADMIN', 'LAWYER')
             or (private.is_partner_user() and private.current_organization_id() = v_q.partner_organization_id)) then
    raise exception 'Pendência não encontrada' using errcode = '42501';
  end if;
  if v_q.status <> 'OPEN' then
    raise exception 'Esta pendência já foi enviada ou encerrada' using errcode = '55000';
  end if;
  return v_q;
end
$$;

-- Anexa um documento (já enviado ao caso) a um item da lista.
create or replace function public.attach_partner_request_item(p_request_id uuid, p_item_key text, p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q    public.partner_requests := private.documents_request_for_update(p_request_id);
  v_doc  record;
begin
  if not exists (select 1 from jsonb_array_elements(coalesce(v_q.checklist -> 'documents', '[]')) x where x ->> 'key' = p_item_key) then
    raise exception 'Item da lista não encontrado' using errcode = '22023';
  end if;
  select d.id, d.deleted_at, d.visibility into v_doc
    from public.documents d
    join public.case_documents cd on cd.document_id = d.id and cd.legal_case_id = v_q.legal_case_id
   where d.id = p_document_id;
  if v_doc.id is null or v_doc.deleted_at is not null then
    raise exception 'O documento não é deste caso' using errcode = '23514';
  end if;
  if private.is_partner_user() and v_doc.visibility <> 'PARTNER_VISIBLE' then
    raise exception 'O documento não é deste caso' using errcode = '23514';
  end if;
  insert into public.partner_request_items (partner_request_id, item_key, document_id, created_by)
  values (p_request_id, p_item_key, p_document_id, auth.uid())
  on conflict (partner_request_id, item_key, document_id) do nothing;
  return jsonb_build_object('partner_request_id', p_request_id, 'item_key', p_item_key, 'document_id', p_document_id);
end
$$;

-- Tira um arquivo de um item (anexou errado). O documento continua no caso.
create or replace function public.detach_partner_request_item(p_request_id uuid, p_item_key text, p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q public.partner_requests := private.documents_request_for_update(p_request_id);
begin
  delete from public.partner_request_items i
   where i.partner_request_id = v_q.id and i.item_key = p_item_key and i.document_id = p_document_id;
  return jsonb_build_object('partner_request_id', p_request_id, 'item_key', p_item_key, 'document_id', p_document_id);
end
$$;

-- Completa os dados do cliente que FALTAM (nunca sobrescreve o que já existe).
-- p_data: {nationality, marital_status, profession, email, phone,
--          address:{postal_code, street, number, complement, neighborhood, city, state}}
create or replace function public.partner_complete_client(p_request_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q       public.partner_requests := private.documents_request_for_update(p_request_id);
  v_client  uuid;
  v_missing text[];
  v_contact jsonb := '{}';
  v_save    jsonb := '{}';
  v_a       jsonb := p_data -> 'address';
  v_email   text := lower(nullif(btrim(coalesce(p_data ->> 'email', '')), ''));
  v_phone   text := nullif(regexp_replace(coalesce(p_data ->> 'phone', ''), '\D', '', 'g'), '');
  v_marital text := nullif(btrim(coalesce(p_data ->> 'marital_status', '')), '');
begin
  if jsonb_typeof(coalesce(p_data, '{}')) <> 'object' then
    raise exception 'Dados inválidos' using errcode = '22023';
  end if;
  select c.client_id into v_client from public.legal_cases c where c.id = v_q.legal_case_id;
  v_missing := private.client_missing_fields(v_client);

  if v_marital is not null and v_marital not in ('SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED', 'SEPARATED') then
    raise exception 'Estado civil inválido' using errcode = '22023';
  end if;
  if v_email is not null and (v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 200) then
    raise exception 'E-mail inválido' using errcode = '22023';
  end if;
  if v_phone is not null and v_phone !~ '^[1-9][0-9]{9,10}$' then
    raise exception 'Telefone inválido: informe com DDD' using errcode = '22023';
  end if;
  if 'address' = any (v_missing) and v_a is not null and jsonb_typeof(v_a) = 'object' then
    if regexp_replace(coalesce(v_a ->> 'postal_code', ''), '\D', '', 'g') !~ '^[0-9]{8}$'
       or nullif(btrim(coalesce(v_a ->> 'street', '')), '') is null or nullif(btrim(coalesce(v_a ->> 'number', '')), '') is null
       or nullif(btrim(coalesce(v_a ->> 'neighborhood', '')), '') is null or nullif(btrim(coalesce(v_a ->> 'city', '')), '') is null
       or upper(coalesce(v_a ->> 'state', '')) !~ '^[A-Z]{2}$' then
      raise exception 'Endereço incompleto: CEP, logradouro, número, bairro, município e UF' using errcode = '22023';
    end if;
    v_save := v_save || jsonb_build_object('address', jsonb_build_object(
      'postal_code', regexp_replace(v_a ->> 'postal_code', '\D', '', 'g'), 'street', left(btrim(v_a ->> 'street'), 200),
      'number', left(btrim(v_a ->> 'number'), 20), 'complement', left(nullif(btrim(coalesce(v_a ->> 'complement', '')), ''), 100),
      'neighborhood', left(btrim(v_a ->> 'neighborhood'), 100), 'city', left(btrim(v_a ->> 'city'), 100),
      'state', upper(v_a ->> 'state'), 'country', 'BR'));
  end if;

  update public.individual_client_details i
     set nationality = case when 'nationality' = any (v_missing) then coalesce(left(nullif(btrim(coalesce(p_data ->> 'nationality', '')), ''), 80), i.nationality) else i.nationality end,
         marital_status = case when 'marital_status' = any (v_missing) then coalesce(v_marital, i.marital_status) else i.marital_status end,
         profession = case when 'profession' = any (v_missing) then coalesce(left(nullif(btrim(coalesce(p_data ->> 'profession', '')), ''), 120), i.profession) else i.profession end
   where i.client_id = v_client;

  if 'email' = any (v_missing) and v_email is not null then v_contact := v_contact || jsonb_build_object('email', v_email); end if;
  if 'phone' = any (v_missing) and v_phone is not null then v_contact := v_contact || jsonb_build_object('phone', v_phone); end if;
  if v_contact <> '{}' then v_save := v_save || jsonb_build_object('contact', v_contact); end if;
  if v_save <> '{}' then
    perform private.save_client(v_client, v_save);
  end if;
  return jsonb_build_object('client_id', v_client, 'missing', to_jsonb(private.client_missing_fields(v_client)));
end
$$;

-- O que ainda falta na pendência: itens sem arquivo e dados do cliente pedidos que continuam vazios.
create or replace function private.documents_request_pending(p_request public.partner_requests)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'documents', coalesce((select jsonb_agg(x ->> 'label' order by n)
                           from jsonb_array_elements(coalesce(p_request.checklist -> 'documents', '[]')) with ordinality t(x, n)
                           where not exists (select 1 from public.partner_request_items i
                                             join public.documents d on d.id = i.document_id and d.deleted_at is null
                                             where i.partner_request_id = p_request.id and i.item_key = x ->> 'key')), '[]'),
    'client_fields', coalesce((select jsonb_agg(f)
                               from jsonb_array_elements_text(coalesce(p_request.checklist -> 'client_fields', '[]')) f
                               where f = any (private.client_missing_fields(
                                 (select c.client_id from public.legal_cases c where c.id = p_request.legal_case_id)))), '[]'))
$$;

-- A pendência com a lista, os arquivos de cada item e o que falta (tela do parceiro e da equipe).
create or replace function public.get_documents_request(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q public.partner_requests;
begin
  select * into v_q from public.partner_requests q where q.id = p_request_id;
  if v_q.id is null or v_q.purpose is distinct from 'CASE_DOCUMENTS'
     or not (private.is_internal_user()
             or (private.is_partner_user() and private.current_organization_id() = v_q.partner_organization_id)) then
    raise exception 'Pendência não encontrada' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'id', v_q.id, 'legal_case_id', v_q.legal_case_id, 'status', v_q.status, 'due_at', v_q.due_at,
    'submitted_at', case when v_q.status <> 'OPEN' then v_q.answered_at end,
    'client_kind', (select c2.kind from public.legal_cases c join public.clients c2 on c2.id = c.client_id where c.id = v_q.legal_case_id),
    'client_fields', coalesce(v_q.checklist -> 'client_fields', '[]'),
    'documents', coalesce((select jsonb_agg(jsonb_build_object(
        'key', x ->> 'key', 'label', x ->> 'label',
        'files', coalesce((select jsonb_agg(jsonb_build_object('document_id', d.id, 'title', d.title) order by i.created_at)
                           from public.partner_request_items i join public.documents d on d.id = i.document_id and d.deleted_at is null
                           where i.partner_request_id = v_q.id and i.item_key = x ->> 'key'), '[]')) order by n)
      from jsonb_array_elements(coalesce(v_q.checklist -> 'documents', '[]')) with ordinality t(x, n)), '[]'),
    'pending', private.documents_request_pending(v_q));
end
$$;

-- "Enviar ao escritório": só com tudo completo. Marca a pendência como
-- respondida e manda o caso ao orquestrador (ANÁLISE APROVADA), uma vez.
create or replace function public.submit_partner_documents(p_request_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q       public.partner_requests := private.documents_request_for_update(p_request_id);
  v_pending jsonb := private.documents_request_pending(v_q);
  v_case    public.legal_cases;
  v_review  uuid;
  v_agent   uuid := private.case_orchestrator();
  v_key     uuid := md5('documentos-do-parceiro:' || p_request_id::text)::uuid;
  v_run     uuid;
  v_kit     boolean;
  v_text    text;
  v_err     text;
  v_queued  integer := 0;
begin
  if jsonb_array_length(v_pending -> 'documents') > 0 or jsonb_array_length(v_pending -> 'client_fields') > 0 then
    raise exception 'Ainda falta: %', concat_ws(', ',
      (select string_agg(x, ', ') from jsonb_array_elements_text(v_pending -> 'documents') x),
      case when jsonb_array_length(v_pending -> 'client_fields') > 0 then 'dados do cliente' end)
      using errcode = '55000';
  end if;

  -- O parceiro só muda a situação da pendência (partner_requests_guard, 010).
  update public.partner_requests set status = 'ANSWERED', answered_at = now() where id = v_q.id;
  insert into public.partner_request_messages (partner_request_id, author_id, body)
  values (v_q.id, auth.uid(), left(concat_ws(E'\n\n', 'Documentos enviados ao escritório.', nullif(btrim(coalesce(p_note, '')), '')), 5000));

  select * into v_case from public.legal_cases c where c.id = v_q.legal_case_id;
  v_review := private.case_approved_analysis_review(v_case.id);
  -- Procuração, contrato e declaração vieram assinados (estavam na lista): não gerar o kit do Lucas.
  v_kit := not exists (
    select 1 from jsonb_array_elements(coalesce(v_q.checklist -> 'documents', '[]')) x
    where x ->> 'key' in ('POWER_OF_ATTORNEY', 'FEE_CONTRACT', 'HARDSHIP_DECLARATION'));

  if v_review is not null and v_case.assigned_lawyer_id is not null
     and not exists (select 1 from public.agent_runs r where r.idempotency_key = v_key) then
    if v_agent is null then
      v_queued := private.analysis_sequence_fixed(v_review);
    else
      v_text := left(concat_ws(E'\n\n',
        private.analysis_approved_request(v_review),
        'DOCUMENTOS DO PARCEIRO RECEBIDOS: o advogado decidiu que cabe ação e o parceiro enviou os documentos e os dados do cliente pedidos. Agora é a petição inicial.',
        'Recado do advogado (decisão de que cabe ação):' || E'\n'
          || 'Ações que seguem: ' || coalesce(v_case.viability_actions, '(não informado)') || E'\n'
          || case when v_kit then 'Gerar o kit do cliente (lucas-procuracao-dg): o parceiro colhe as assinaturas. Forma de pagamento do contrato: a do parceiro (30% no final).'
                  else 'NÃO gerar o kit do cliente (Lucas): o parceiro já enviou procuração, contrato de honorários e declaração de hipossuficiência assinados. Só a inicial das ações acima.' end,
        'Documentos recebidos do parceiro:' || E'\n' || coalesce((
          select string_agg('- ' || (x ->> 'label') || ': ' || (
                   select string_agg(d.title, '; ' order by i.created_at)
                   from public.partner_request_items i join public.documents d on d.id = i.document_id and d.deleted_at is null
                   where i.partner_request_id = v_q.id and i.item_key = x ->> 'key'), E'\n')
          from jsonb_array_elements(coalesce(v_q.checklist -> 'documents', '[]')) x), '(nenhum)')
      ), 20000);
      begin
        v_run := private.request_agent_run_as(v_case.assigned_lawyer_id, v_agent, v_case.id, v_text,
          jsonb_build_object('analise_aprovada', 'true', 'documentos_do_parceiro', 'true',
                             'partner_request_id', v_q.id::text, 'review_id', v_review::text), 'EXECUTE');
        update public.agent_runs set idempotency_key = v_key where id = v_run;
        v_queued := 1;
      exception when others then
        get stacked diagnostics v_err = message_text;
        perform private.record_audit_event('AUTO_SEQUENCE_FAILED', 'legal_cases', v_case.id,
          jsonb_build_object('partner_request_id', v_q.id, 'orchestrator', true, 'error', left(v_err, 500)));
        v_queued := private.analysis_sequence_fixed(v_review);
      end;
    end if;
  end if;

  perform private.record_audit_event('PARTNER_DOCUMENTS_SUBMITTED', 'partner_requests', v_q.id,
    jsonb_build_object('legal_case_id', v_case.id, 'agent_run_id', v_run, 'queued', v_queued));
  return jsonb_build_object('partner_request_id', v_q.id, 'agent_run_id', v_run, 'queued', v_queued);
end
$$;

-- Mensagem na pendência (026), com uma exceção: na lista de documentos, a
-- mensagem do parceiro (uma dúvida, "não tenho o comprovante") NÃO marca a
-- pendência como respondida — só "Enviar ao escritório" faz isso, e é ele que
-- manda o caso ao orquestrador.
create or replace function private.answer_partner_request(
  p_request_id  uuid,
  p_message_id  uuid,
  p_body        text,
  p_document_id uuid default null,
  p_reopen      boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status   text;
  v_purpose  text;
  v_partner  boolean := private.is_partner_user();
  v_internal boolean := private.is_internal_user();
begin
  if auth.uid() is null or not (v_partner or v_internal) then
    raise exception 'Sem sessão liberada' using errcode = '42501';
  end if;
  if not private.can_access_partner_request(p_request_id) then
    raise exception 'Solicitação não encontrada' using errcode = '42501';
  end if;
  select r.status, r.purpose into v_status, v_purpose from public.partner_requests r where r.id = p_request_id for update;
  if v_status is null then
    raise exception 'Solicitação não encontrada' using errcode = '42501';
  end if;
  if v_status not in ('OPEN', 'ANSWERED') then
    raise exception 'Solicitação encerrada não recebe mensagem' using errcode = '23514';
  end if;
  if p_document_id is not null and not private.can_access_document(p_document_id) then
    raise exception 'Documento não encontrado' using errcode = '42501';
  end if;
  if exists (select 1 from public.partner_request_messages m where m.id = p_message_id) then
    -- Repetição do mesmo envio (id gerado pelo servidor): já gravada.
    return v_status;
  end if;

  insert into public.partner_request_messages (id, partner_request_id, author_id, body, document_id)
  values (p_message_id, p_request_id, auth.uid(), btrim(p_body), p_document_id);

  if v_partner and v_status = 'OPEN' and v_purpose is distinct from 'CASE_DOCUMENTS' then
    update public.partner_requests set status = 'ANSWERED' where id = p_request_id;
    v_status := 'ANSWERED';
  elsif v_internal and p_reopen and v_status = 'ANSWERED' then
    update public.partner_requests set status = 'OPEN' where id = p_request_id;
    v_status := 'OPEN';
  end if;
  return v_status;
end
$$;

-- ═════════════════════════════ 6. lembrete de 48 horas ════════════════════

-- Pendência de documentos vencida e ainda aberta: avisa o parceiro e o advogado do caso, uma vez.
create or replace function private.notify_partner_documents_overdue()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q  record;
  v_to uuid;
  v_n  integer := 0;
begin
  for v_q in
    select q.id, q.legal_case_id, q.partner_organization_id, c.title, c.assigned_lawyer_id
    from public.partner_requests q join public.legal_cases c on c.id = q.legal_case_id
    where q.purpose = 'CASE_DOCUMENTS' and q.status = 'OPEN' and q.due_at < now() and q.overdue_notified_at is null
    for update of q skip locked
  loop
    for v_to in select private.org_member_ids(v_q.partner_organization_id) loop
      perform private.notify(v_to, 'PARTNER_REQUEST_CREATED', 'Documentos atrasados: ' || v_q.title,
        'O prazo de 48 horas para enviar os documentos venceu. Envie o que falta em Pendências.',
        'URGENT', 'request-overdue:' || v_q.id, v_q.legal_case_id, null, v_q.id);
    end loop;
    if v_q.assigned_lawyer_id is not null then
      perform private.notify(v_q.assigned_lawyer_id, 'PARTNER_REQUEST_REPLY', 'Parceiro atrasado: ' || v_q.title,
        'O parceiro não enviou os documentos em 48 horas.', 'WARNING', 'request-overdue:' || v_q.id, v_q.legal_case_id, null, v_q.id);
    end if;
    update public.partner_requests set overdue_notified_at = now() where id = v_q.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$$;

do $$
begin
  if to_regnamespace('cron') is not null then
    perform cron.schedule('dg-documentos-do-parceiro', '7 * * * *', 'select private.notify_partner_documents_overdue()');
  else
    raise notice 'pg_cron indisponível: agende private.notify_partner_documents_overdue() de hora em hora';
  end if;
end
$$;

-- ═════════════════════════════ 7. permissões ══════════════════════════════

revoke all on function private.client_missing_fields(uuid) from public, anon, authenticated, service_role;
revoke all on function private.analysis_sequence_enqueue(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_approved_analysis_review(uuid) from public, anon, authenticated, service_role;
revoke all on function private.default_partner_documents() from public, anon, authenticated, service_role;
revoke all on function private.documents_request_for_update(uuid) from public, anon, authenticated, service_role;
revoke all on function private.documents_request_pending(public.partner_requests) from public, anon, authenticated, service_role;
revoke all on function private.notify_partner_documents_overdue() from public, anon, authenticated, service_role;
-- A mensagem da pendência continua com as permissões da 026 (create or replace mantém os grants).
revoke all on function public.get_case_client_missing(uuid) from public, anon, authenticated, service_role;
revoke all on function public.decide_case_viability(uuid, boolean, jsonb, uuid) from public, anon, authenticated, service_role;
revoke all on function public.attach_partner_request_item(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.detach_partner_request_item(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_complete_client(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.get_documents_request(uuid) from public, anon, authenticated, service_role;
revoke all on function public.submit_partner_documents(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.get_case_client_missing(uuid) to authenticated;
grant execute on function public.decide_case_viability(uuid, boolean, jsonb, uuid) to authenticated;
grant execute on function public.attach_partner_request_item(uuid, text, uuid) to authenticated;
grant execute on function public.detach_partner_request_item(uuid, text, uuid) to authenticated;
grant execute on function public.partner_complete_client(uuid, jsonb) to authenticated;
grant execute on function public.get_documents_request(uuid) to authenticated;
grant execute on function public.submit_partner_documents(uuid, text) to authenticated;
