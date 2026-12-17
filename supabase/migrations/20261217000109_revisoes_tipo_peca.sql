-- 109 · Revisões: tipo "Peça" e contagens por tipo no grupo
--
-- Por quê (17/12/2026)
--   A fila tem quatro tipos desde a 108 (análise, documento, proposta, aviso).
--   As minutas que vão ao processo (réplica, provas, recurso...) ficavam
--   misturadas com os demais documentos (kit do cliente, análises em arquivo).
--   Peça judicial vira um tipo próprio, e o cabeçalho do grupo conta cada tipo.
--
-- Como fica
--   · peça = revisão de versão de documento da categoria PETITION
--     (private.review_is_piece);
--   · review_queue_rows aceita o filtro `piece`: ONLY (só peças) ou EXCLUDE
--     (documentos que não são peça). Sem o filtro, tudo, como antes;
--   · list_review_groups devolve também `notices` (avisos) e `pieces` (peças),
--     contidos em `proposals` e `documents`, que continuam iguais.
--
-- 001–108 não são alteradas. Rodar de novo não quebra nem duplica.

create or replace function private.review_is_piece(p_document_version_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_document_version_id is not null
     and exists (select 1 from public.document_versions v join public.documents d on d.id = v.document_id
                 where v.id = p_document_version_id and d.category = 'PETITION')
$$;

create or replace function private.review_queue_rows(p_filters jsonb)
returns setof public.reviews
language sql
stable
security definer
set search_path = ''
as $$
  select r.*
  from public.reviews r
  where (jsonb_typeof(p_filters -> 'statuses') is distinct from 'array'
         or r.status in (select jsonb_array_elements_text(p_filters -> 'statuses')))
    and (jsonb_typeof(p_filters -> 'priorities') is distinct from 'array'
         or r.priority in (select jsonb_array_elements_text(p_filters -> 'priorities')))
    and (nullif(p_filters ->> 'assignee', '') is null
         or r.assigned_reviewer_id = (p_filters ->> 'assignee')::uuid)
    and (coalesce(p_filters ->> 'unassigned', 'false') <> 'true' or r.assigned_reviewer_id is null)
    and (nullif(p_filters ->> 'legal_case_id', '') is null
         or r.legal_case_id = (p_filters ->> 'legal_case_id')::uuid)
    and (nullif(p_filters ->> 'legal_process_id', '') is null
         or r.legal_process_id = (p_filters ->> 'legal_process_id')::uuid)
    and (case coalesce(p_filters ->> 'target_kind', '')
           when 'DOCUMENT_VERSION' then r.document_version_id is not null
           when 'ANALYSIS'         then r.legal_analysis_id is not null
           when 'AGENT_PROPOSAL'   then r.agent_proposal_id is not null
           else true
         end)
    and (case coalesce(p_filters ->> 'notice', '')
           when 'ONLY'    then private.review_is_notice(r.agent_proposal_id)
           when 'EXCLUDE' then not private.review_is_notice(r.agent_proposal_id)
           else true
         end)
    and (case coalesce(p_filters ->> 'piece', '')
           when 'ONLY'    then private.review_is_piece(r.document_version_id)
           when 'EXCLUDE' then not private.review_is_piece(r.document_version_id)
           else true
         end)
    and (nullif(p_filters ->> 'due_before', '') is null
         or r.due_at < (p_filters ->> 'due_before')::timestamptz)
    and (nullif(p_filters ->> 'group_run', '') is null
         or r.agent_run_id = (p_filters ->> 'group_run')::uuid)
    and (nullif(p_filters ->> 'group_case', '') is null
         or (r.agent_run_id is null and r.legal_case_id = (p_filters ->> 'group_case')::uuid))
    and (nullif(p_filters ->> 'agent_id', '') is null
         or exists (select 1 from public.agent_runs ar
                    where ar.id = r.agent_run_id and ar.agent_id = (p_filters ->> 'agent_id')::uuid))
    and (nullif(p_filters ->> 'partner_id', '') is null
         or (r.legal_case_id is not null
             and private.case_partner_org(r.legal_case_id) = (p_filters ->> 'partner_id')::uuid))
    and (private.review_fold(p_filters ->> 'search') = ''
         or position(private.review_fold(p_filters ->> 'search')
                     in private.review_search_text(r.legal_case_id, r.document_version_id, r.legal_analysis_id,
                                                   r.agent_proposal_id, r.agent_run_id)) > 0)
$$;

create or replace function private.list_review_groups(
  p_filters   jsonb,
  p_ascending boolean,
  p_limit     integer,
  p_offset    integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_asc     boolean := coalesce(p_ascending, true);
  v_limit   integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_offset  integer := greatest(coalesce(p_offset, 0), 0);
  v_out     jsonb;
begin
  if not private.has_internal_role('ADMIN', 'LAWYER') then
    raise exception 'Revisões são visíveis só a ADMIN e LAWYER' using errcode = '42501';
  end if;
  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'Filtros inválidos' using errcode = '22023';
  end if;

  with f as (
    select * from private.review_queue_rows(v_filters)
  ),
  g as (
    select f.agent_run_id as run_id,
           case when f.agent_run_id is null then f.legal_case_id end as case_key,
           (array_agg(f.legal_case_id) filter (where f.legal_case_id is not null))[1] as case_id,
           count(*) as total,
           count(f.document_version_id) as documents,
           count(f.legal_analysis_id) as analyses,
           count(f.agent_proposal_id) as proposals,
           count(*) filter (where private.review_is_notice(f.agent_proposal_id)) as notices,
           count(*) filter (where private.review_is_piece(f.document_version_id)) as pieces,
           count(*) filter (where f.status in ('PENDING', 'REOPENED')) as open_items,
           count(*) filter (where f.assigned_reviewer_id is null) as unassigned,
           max(case f.priority when 'URGENT' then 4 when 'HIGH' then 3 when 'NORMAL' then 2 else 1 end) as top,
           min(f.created_at) as first_at,
           max(f.created_at) as last_at,
           array_agg(distinct f.assigned_reviewer_id) filter (where f.assigned_reviewer_id is not null) as reviewers
    from f
    group by 1, 2
  ),
  o as (
    select g.*,
           row_number() over (order by case when v_asc then g.first_at end asc,
                                       case when not v_asc then g.last_at end desc,
                                       g.run_id, g.case_key) as rn
    from g
  ),
  p as (
    select * from o order by o.rn limit v_limit offset v_offset
  )
  select jsonb_build_object(
           'total', (select count(*) from g),
           'total_items', (select coalesce(sum(g.total), 0) from g),
           'groups', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'key', case when p.run_id is not null then 'run:' || p.run_id else 'case:' || p.case_key end,
                      'agent_run_id', p.run_id,
                      'legal_case_id', p.case_id,
                      'agent_name', (select a.name from public.agent_runs r join public.agents a on a.id = r.agent_id
                                     where r.id = p.run_id),
                      'case_title', c.title,
                      'client_name', coalesce(i.full_name, co.legal_name),
                      'total', p.total,
                      'documents', p.documents,
                      'analyses', p.analyses,
                      'proposals', p.proposals,
                      'notices', p.notices,
                      'pieces', p.pieces,
                      'open', p.open_items,
                      'unassigned', p.unassigned,
                      'top_priority', case p.top when 4 then 'URGENT' when 3 then 'HIGH' when 2 then 'NORMAL' else 'LOW' end,
                      'first_created_at', p.first_at,
                      'last_created_at', p.last_at,
                      'reviewer_ids', coalesce(to_jsonb(p.reviewers), '[]'::jsonb)) order by p.rn)
             from p
             left join public.legal_cases c on c.id = p.case_id
             left join public.individual_client_details i on i.client_id = c.client_id
             left join public.company_client_details co on co.client_id = c.client_id), '[]'::jsonb))
    into v_out;
  return v_out;
end
$$;

revoke all on function private.review_is_piece(uuid) from public, anon, authenticated, service_role;
revoke all on function private.review_queue_rows(jsonb) from public, anon, authenticated, service_role;
-- list_review_groups: create or replace mantém as permissões da 067 (a tela chama a privada pela pública).
