-- 100 · Revisões: filtro por parceiro
--
-- Por quê (14/12/2026)
--   Uma rodada da Vigia com os casos de um parceiro encheu Revisões (85 itens).
--   A equipe quer ver e decidir de uma vez só os itens dos casos de UM
--   parceiro, como já faz por agente (086).
--
-- O que muda
--   1. review_queue_rows aceita o filtro `partner_id`: só os itens de casos
--      daquele parceiro. O parceiro do caso é o partner_organization_id; sem
--      ele, a origem (como na 097). Item sem caso e caso do próprio escritório
--      saem quando o filtro está ligado.
--   2. list_review_partners: os parceiros com itens na fila, com os filtros
--      atuais MENOS o de parceiro, e quantos itens cada um tem. Alimenta a
--      lista de opções do filtro.
--
-- O que NÃO muda
--   Decidir continua sendo só por decide_review, item a item, com auditoria.
--   As funções só leem; quem não é ADMIN nem advogado não lê.
--   001–099 não são alteradas (review_queue_rows é redefinida a partir da 086).

-- ═════════════════════════════ 1. filtro por parceiro ═════════════════════

-- O parceiro de um caso: partner_organization_id; sem ele, a origem, se não for o escritório.
create or replace function private.case_partner_org(p_legal_case_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select o.id
  from public.legal_cases c
  join public.organizations o on o.id = coalesce(c.partner_organization_id, c.origin_organization_id)
  where c.id = p_legal_case_id and o.type <> 'OWNER'
$$;

-- Igual à 086, com o filtro `partner_id` a mais.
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

-- ═════════════════════════════ 2. parceiros da fila ═══════════════════════

create or replace function private.list_review_partners(p_filters jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_out     jsonb;
begin
  if not private.has_internal_role('ADMIN', 'LAWYER') then
    raise exception 'Revisões são visíveis só a ADMIN e LAWYER' using errcode = '42501';
  end if;
  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'Filtros inválidos' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('partner_id', x.partner_id, 'name', x.name, 'total', x.total)
                            order by x.name, x.partner_id), '[]'::jsonb)
    into v_out
  from (
    select o.id as partner_id, o.name, count(*) as total
    from private.review_queue_rows(v_filters - 'partner_id') r
    join public.organizations o on o.id = private.case_partner_org(r.legal_case_id)
    where r.legal_case_id is not null
    group by o.id, o.name
  ) x;
  return v_out;
end
$$;

create or replace function public.list_review_partners(p_filters jsonb default '{}')
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.list_review_partners(p_filters) $$;

-- ═════════════════════════════ 3. permissões ══════════════════════════════

revoke all on function private.case_partner_org(uuid) from public, anon, authenticated, service_role;
revoke all on function private.review_queue_rows(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.list_review_partners(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.list_review_partners(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.list_review_partners(jsonb) to authenticated;
grant execute on function public.list_review_partners(jsonb) to authenticated;
