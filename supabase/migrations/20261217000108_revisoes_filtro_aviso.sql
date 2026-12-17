-- 108 · Revisões: filtro "Aviso"
--
-- Por quê (17/12/2026)
--   Cerca de 80% de Revisões são AVISOS dos agentes: a proposta OTHER
--   ("Conferir", "Decidir", "Completar"...), que, aprovada ou rejeitada, não
--   muda nada no sistema. Misturados às propostas que mudam alguma coisa
--   (prazo, cadastro, documento), escondem o que importa.
--
-- Como fica
--   · aviso = revisão de proposta do tipo OTHER (private.review_is_notice);
--   · review_queue_rows aceita o filtro `notice`: ONLY (só avisos) ou EXCLUDE
--     (só o que muda alguma coisa). Sem o filtro, tudo, como antes. Vale para a
--     fila, os grupos, a seleção e os contadores dos filtros (todos leem daqui).
--
-- 001–107 não são alteradas (a função da 100 é redefinida aqui com o filtro).
-- Rodar de novo não quebra nem duplica.

create or replace function private.review_is_notice(p_agent_proposal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_agent_proposal_id is not null
     and exists (select 1 from public.agent_proposals p where p.id = p_agent_proposal_id and p.proposal_type = 'OTHER')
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

revoke all on function private.review_is_notice(uuid) from public, anon, authenticated, service_role;
revoke all on function private.review_queue_rows(jsonb) from public, anon, authenticated, service_role;
