-- 102 · Documentos informativos: o que é só para consulta sai de Revisões
--
-- Por quê (14/12/2026)
--   Cada análise da Clara deixava em Revisões, além da análise (a decisão que
--   importa: "cabe ação?"), três documentos para aprovar ou rejeitar: o roteiro,
--   o teto normativo e a ficha de revisão. Não há o que aprovar neles: são o
--   material de apoio da análise. O Miguel pediu que Revisões mostre só o que
--   decide o caminho do caso, e que esse material fique no caso, como
--   informativo, para o escritório.
--   No mesmo dia o escritório decidiu que o teto normativo só vale quando não
--   cabe nenhuma tese de fraude (as duas se contradizem). Os tetos que já
--   estavam esperando em caso com tese de fraude são rejeitados.
--
-- O que faz
--   1. documents.is_informative: documento interno, só para consulta. Nasce
--      sem revisão, não entra em Revisões e não é aprovado nem rejeitado. Como
--      toda minuta de agente, só vai ao parceiro depois de aprovada, então o
--      informativo fica sempre interno.
--   2. É informativo o que o agente entrega:
--      · num trabalho de ANÁLISE (a decisão é a da análise);
--      · ou com nome de material de apoio: FICHA_REVISAO_*, ROTEIRO_CONSIGNADO_*
--        e TETO_NORMATIVO_*.
--      Minuta de peça (inicial, réplica, recurso, kit) continua indo para
--      Revisões como sempre.
--   3. A situação da versão (document_version_approvals) ganha INFORMATIVE.
--   4. executor_finalize_output devolve "informative", para o conector dizer
--      ao agente se o arquivo foi para Revisões ou ficou só no caso.
--   5. Passada única nos que já estão pendentes:
--      · TETO_NORMATIVO em caso cuja análise tem bloco de fraude: revisão
--        REJEITADA, sem decisão em nome de pessoa e sem aviso, com o motivo na
--        auditoria (REVIEW_TETO_EXCLUDED);
--      · o resto (roteiro, ficha, teto sem fraude): sai de Revisões (a revisão
--        pendente, que ninguém decidiu, é apagada) e o documento vira
--        informativo, com DOCUMENT_MADE_INFORMATIVE na auditoria. O aviso de
--        "revisões atribuídas" que apontava para ela passa a apontar para o
--        item que sobrou do mesmo trabalho, ou é marcado como lido.
--      · o trabalho que não tiver mais nada pendente é concluído.
--
-- 001–101 não são alteradas. Rodar de novo não muda nada.

-- ═════════════════════════════ 1. a marca ═════════════════════════════════

alter table public.documents
  add column if not exists is_informative boolean not null default false;
comment on column public.documents.is_informative is
  'Documento só para consulta (102): sem revisão, fora de Revisões, nunca aprovado nem rejeitado.';

-- ═════════════════════════════ 2. o que é informativo ═════════════════════

create or replace function private.agent_output_is_informative(p_agent_run_id uuid, p_filename text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.legal_analyses a where a.agent_run_id = p_agent_run_id)
      or coalesce(p_filename, '') ~* '^(FICHA_REVISAO|ROTEIRO_CONSIGNADO|TETO_NORMATIVO)'
$$;

-- Igual à 018, mais: o informativo nasce marcado e sem revisão.
create or replace function private.worker_deliver_document(
  p_agent_run_id        uuid,
  p_worker              text,
  p_document_id         uuid,
  p_create_document     boolean,
  p_document_version_id uuid,
  p_category            text,
  p_title               text,
  p_description         text,
  p_storage_object_name text,
  p_original_filename   text,
  p_mime_type           text,
  p_file_size           bigint,
  p_checksum_sha256     text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope  record;
  v_number integer;
  v_info   boolean := private.agent_output_is_informative(p_agent_run_id, p_original_filename);
begin
  select * into v_scope from private.worker_scope(p_agent_run_id, p_worker);
  if v_scope.legal_case_id is null then
    raise exception 'Minuta só numa execução ligada a um caso' using errcode = '23514';
  end if;

  if p_create_document then
    insert into public.documents (id, client_id, category, title, description, visibility, is_informative)
    values (p_document_id, v_scope.client_id, p_category, p_title, p_description, 'INTERNAL', v_info);
    insert into public.case_documents (legal_case_id, document_id, purpose)
    values (v_scope.legal_case_id, p_document_id, 'AGENT_DRAFT');
  elsif not exists (
    select 1 from public.case_documents cd join public.documents d on d.id = cd.document_id
    where cd.document_id = p_document_id and cd.legal_case_id = v_scope.legal_case_id and d.deleted_at is null
  ) then
    raise exception 'documento_id não é documento deste caso' using errcode = '23514';
  else
    -- Versão nova de documento que já existe: vale a marca do documento.
    select d.is_informative into v_info from public.documents d where d.id = p_document_id;
  end if;

  insert into public.document_versions
    (id, document_id, storage_object_name, original_filename, mime_type, file_size, checksum_sha256, source)
  values
    (p_document_version_id, p_document_id, p_storage_object_name, p_original_filename, p_mime_type,
     p_file_size, p_checksum_sha256, 'AGENT')
  returning version_number into v_number;

  if not v_info then
    insert into public.reviews (legal_case_id, legal_process_id, document_version_id)
    values (v_scope.legal_case_id, v_scope.legal_process_id, p_document_version_id);
  end if;

  update public.agent_runs
     set metadata = jsonb_set(metadata, '{documents}',
                              coalesce(metadata -> 'documents', '[]'::jsonb) || to_jsonb(p_document_version_id::text))
   where id = p_agent_run_id;
  return v_number;
end
$$;

-- ═════════════════════════════ 3. a situação da versão ════════════════════
-- Igual à 009, mais INFORMATIVE (decisão que exista continua valendo antes).

create or replace view public.document_version_approvals
with (security_invoker = true)
as
select
  v.id as document_version_id,
  v.document_id,
  v.version_number,
  case
    when exists (select 1 from public.reviews r
                 where r.document_version_id = v.id and r.status = 'APPROVED') then 'APPROVED'
    when exists (select 1 from public.reviews r
                 where r.document_version_id = v.id and r.status = 'REJECTED') then 'REJECTED'
    when exists (select 1 from public.documents d
                 where d.id = v.document_id and d.is_informative) then 'INFORMATIVE'
    when exists (select 1 from public.document_versions newer
                 where newer.document_id = v.document_id
                   and newer.version_number > v.version_number) then 'SUPERSEDED'
    else 'PENDING'
  end as approval_status
from public.document_versions v;
comment on view public.document_version_approvals is
  'Situação de aprovação derivada por versão. Aprovação nunca é herdada pela versão seguinte. INFORMATIVE (102): documento só para consulta, sem revisão.';

-- ═════════════════════════════ 4. o conector sabe para onde foi ═══════════
-- Igual à 040, mais "informative" na resposta.

create or replace function private.executor_finalize_output(
  p_token_hash text, p_agent_run_id uuid, p_lease_hash text,
  p_document_id uuid, p_document_version_id uuid, p_storage_object_name text, p_filename text,
  p_mime_type text, p_size bigint, p_checksum_sha256 text, p_title text, p_category text, p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_by     text := private.executor_lease(p_token_hash, p_agent_run_id, p_lease_hash, 'drafts.submit', true);
  v_scope  record;
  v_number integer;
begin
  select * into v_scope from private.worker_scope(p_agent_run_id, v_by);
  select v.version_number into v_number from public.document_versions v
  where v.id = p_document_version_id and v.document_id = p_document_id;
  if v_number is not null then
    return jsonb_build_object('document_id', p_document_id, 'document_version_id', p_document_version_id,
                              'version_number', v_number, 'created', false,
                              'informative', coalesce((select d.is_informative from public.documents d where d.id = p_document_id), false));
  end if;
  if v_scope.client_id is null
     or p_storage_object_name is distinct from
        private.legal_document_object_name(v_scope.client_id, p_document_id, p_document_version_id, p_filename) then
    raise exception 'Caminho do arquivo não corresponde a este trabalho' using errcode = '42501';
  end if;
  if not exists (select 1 from storage.objects o
                 where o.bucket_id = 'legal-documents' and o.name = p_storage_object_name) then
    raise exception 'Arquivo ainda não chegou ao Storage' using errcode = 'P0002';
  end if;
  if p_checksum_sha256 is null or p_checksum_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Checksum SHA-256 obrigatório' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_title, '')), '') is null or length(p_title) > 200 then
    raise exception 'Título da minuta obrigatório (até 200 caracteres)' using errcode = '22023';
  end if;
  v_number := private.worker_deliver_document(p_agent_run_id, v_by, p_document_id, true, p_document_version_id,
    p_category, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), p_storage_object_name,
    p_filename, p_mime_type, p_size, p_checksum_sha256);
  insert into public.agent_run_events (agent_run_id, kind, message, document_version_id, checksum_sha256, executor_id)
  select p_agent_run_id, 'OUTPUT', 'Minuta: ' || left(btrim(p_title), 180), p_document_version_id, p_checksum_sha256,
         r.executor_id
  from public.agent_runs r where r.id = p_agent_run_id;
  return jsonb_build_object('document_id', p_document_id, 'document_version_id', p_document_version_id,
                            'version_number', v_number, 'created', true,
                            'informative', coalesce((select d.is_informative from public.documents d where d.id = p_document_id), false));
end
$$;

-- ═════════════════════════════ 5. passada única ═══════════════════════════

do $$
declare
  r        record;
  v_fraud  boolean;
  v_target uuid;
  v_runs   uuid[] := '{}';
  v_run    uuid;
  v_teto   integer := 0;
  v_info   integer := 0;
begin
  for r in
    select rv.id, rv.agent_run_id as run_id, rv.legal_case_id, dv.document_id, dv.original_filename
    from public.reviews rv
    join public.document_versions dv on dv.id = rv.document_version_id
    where rv.status in ('PENDING', 'REOPENED')
      and dv.source = 'AGENT'
      and private.agent_output_is_informative(rv.agent_run_id, dv.original_filename)
    order by rv.created_at, rv.id
    for update of rv
  loop
    -- Tese de fraude: a análise mais recente do caso tem achado de bloco
    -- (G, H, D, B, E, F, A, C ou Caixa) que não seja inconclusivo nem "não se aplica".
    select exists (
      select 1
      from jsonb_array_elements(coalesce(x.result -> 'findings', '[]'::jsonb)) f
      where coalesce(f ->> 'title', '') ~* '^\s*bloco\s+(a|b|c|d|e|f|g|h|caixa)\M'
        and coalesce(f ->> 'title', '') !~* '(inconclusiv|n[ãa]o se aplica|n[ãa]o aplic|sem a[çc][ãa]o)'
    ) into v_fraud
    from public.legal_analysis_results x
    where x.legal_case_id = r.legal_case_id
    order by x.created_at desc, x.id
    limit 1;

    if coalesce(r.original_filename, '') ~* '^TETO_NORMATIVO' and coalesce(v_fraud, false) then
      perform set_config('dg.review_superseded', r.id::text, true);
      perform set_config('dg.review_decision_review_id', r.id::text, true);
      update public.reviews set status = 'REJECTED', decided_at = now() where id = r.id;
      perform set_config('dg.review_decision_review_id', '', true);
      perform set_config('dg.review_superseded', '', true);
      perform private.record_audit_event('REVIEW_TETO_EXCLUDED', 'reviews', r.id, jsonb_build_object(
        'reason', 'O caso tem tese de fraude: o teto normativo só vale quando não cabe nenhuma (decisão de 14/12/2026).',
        'legal_case_id', r.legal_case_id,
        'agent_run_id', r.run_id,
        'document_id', r.document_id));
      v_teto := v_teto + 1;
    elsif exists (select 1 from public.agent_runs x where x.redo_of_review_id = r.id)
       or exists (select 1 from public.review_decisions d where d.review_id = r.id) then
      -- Ligada a um "refazer" ou com histórico: fica como está.
      continue;
    else
      v_target := (select x.id from public.reviews x
                   where x.agent_run_id = r.run_id and x.id <> r.id and x.status in ('PENDING', 'REOPENED')
                     and not exists (select 1 from public.document_versions dv2
                                     where dv2.id = x.document_version_id
                                       and private.agent_output_is_informative(x.agent_run_id, dv2.original_filename))
                   order by x.created_at, x.id limit 1);
      if v_target is not null then
        update public.notifications set related_id = v_target
         where related_type = 'review' and related_id = r.id;
      else
        update public.notifications set read_at = now()
         where related_type = 'review' and related_id = r.id and read_at is null;
      end if;
      delete from public.reviews where id = r.id;
      perform private.record_audit_event('DOCUMENT_MADE_INFORMATIVE', 'documents', r.document_id, jsonb_build_object(
        'reason', 'Material de apoio da análise: fica no caso, só para consulta, fora de Revisões.',
        'legal_case_id', r.legal_case_id,
        'agent_run_id', r.run_id,
        'removed_review_id', r.id));
      v_info := v_info + 1;
    end if;

    update public.documents set is_informative = true where id = r.document_id and not is_informative;
    if r.run_id is not null and not r.run_id = any (v_runs) then
      v_runs := v_runs || r.run_id;
    end if;
  end loop;

  foreach v_run in array v_runs loop
    perform private.worker_close_run_if_decided(v_run);
  end loop;
  perform set_config('dg.agent_run_id', '', true);

  if v_teto + v_info > 0 then
    raise notice '102: % teto(s) rejeitado(s) por tese de fraude; % documento(s) virou(aram) informativo(s)', v_teto, v_info;
  end if;
end
$$;

-- ═════════════════════════════ 6. permissões ══════════════════════════════

revoke all on function private.agent_output_is_informative(uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.worker_deliver_document(uuid, text, uuid, boolean, uuid, text, text, text, text, text, text, bigint, text)
  from public, anon, authenticated, service_role;
revoke all on function private.executor_finalize_output(text, uuid, text, uuid, uuid, text, text, text, bigint, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function private.executor_finalize_output(text, uuid, text, uuid, uuid, text, text, text, bigint, text, text, text, text) to dg_worker;
