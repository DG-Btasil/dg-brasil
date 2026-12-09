-- 086 · Revisões em massa: filtro por agente e "selecionar tudo" da fila
--
-- Por quê
--   O agente de prazos gera centenas de propostas de prazo por rodada (300,
--   500). Decidir em conjunto só dentro de um grupo (067), 50 de cada vez, não
--   dá conta. A equipe precisa filtrar a fila por agente e marcar TUDO o que o
--   filtro mostra.
--
-- O que muda
--   1. review_queue_rows aceita o filtro `agent_id`: só os itens das execuções
--      daquele agente (item enviado por pessoa não tem agente e sai).
--   2. list_review_queue_ids: os ids de TUDO o que passa nos filtros (até
--      1000), na ordem da fila, mais o total. É o "selecionar tudo".
--   3. list_review_agents: os agentes que têm itens na fila com os filtros
--      atuais (menos o próprio filtro de agente), com quantos itens cada um.
--      Alimenta a lista de opções do filtro.
--
-- O que NÃO muda
--   Decidir continua sendo só por decide_review, item a item, na sessão de
--   quem clicou, com a auditoria de cada um (o laço é o da 067, no servidor).
--   As funções novas só leem; quem não é ADMIN nem advogado não lê.

-- ═════════════════════════════ 1. filtro por agente ═══════════════════════

-- Igual à 067, com o filtro `agent_id` a mais.
--   statuses, priorities  listas de texto
--   assignee              id do responsável;  unassigned  true = sem responsável
--   legal_case_id, legal_process_id, target_kind, due_before
--   group_run             itens de uma execução
--   group_case            itens SEM execução de um caso
--   agent_id              itens das execuções de um agente (086)
--   search                texto livre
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
    and (private.review_fold(p_filters ->> 'search') = ''
         or position(private.review_fold(p_filters ->> 'search')
                     in private.review_search_text(r.legal_case_id, r.document_version_id, r.legal_analysis_id,
                                                   r.agent_proposal_id, r.agent_run_id)) > 0)
$$;

-- ═════════════════════════════ 2. selecionar tudo ═════════════════════════

-- Os ids de tudo o que passa nos filtros, na ordem da fila (por criação; mais
-- antigos primeiro ou mais recentes primeiro; desempate por id), até 1000.
-- `total` conta todos: se passar de 1000, a tela avisa que pegou só o começo.
create or replace function private.list_review_queue_ids(
  p_filters   jsonb,
  p_ascending boolean,
  p_limit     integer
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
  v_limit   integer := least(greatest(coalesce(p_limit, 1000), 1), 1000);
  v_out     jsonb;
begin
  if not private.has_internal_role('ADMIN', 'LAWYER') then
    raise exception 'Revisões são visíveis só a ADMIN e LAWYER' using errcode = '42501';
  end if;
  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'Filtros inválidos' using errcode = '22023';
  end if;

  with f as (
    select r.id, r.created_at from private.review_queue_rows(v_filters) r
  ),
  o as (
    select f.id,
           row_number() over (order by case when v_asc then f.created_at end asc,
                                       case when not v_asc then f.created_at end desc,
                                       f.id) as rn
    from f
  )
  select jsonb_build_object(
           'total', (select count(*) from f),
           'ids', coalesce((select jsonb_agg(p.id order by p.rn)
                            from (select o.id, o.rn from o order by o.rn limit v_limit) p), '[]'::jsonb))
    into v_out;
  return v_out;
end
$$;

-- ═════════════════════════════ 3. agentes da fila ═════════════════════════

-- Os agentes com itens na fila, com os filtros atuais MENOS o de agente (as
-- opções não somem quando um agente está escolhido). Só nome e contagem.
create or replace function private.list_review_agents(p_filters jsonb)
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

  select coalesce(jsonb_agg(jsonb_build_object('agent_id', x.agent_id, 'name', x.name, 'total', x.total)
                            order by x.name, x.agent_id), '[]'::jsonb)
    into v_out
  from (
    select a.id as agent_id, a.name, count(*) as total
    from private.review_queue_rows(v_filters - 'agent_id') r
    join public.agent_runs ar on ar.id = r.agent_run_id
    join public.agents a on a.id = ar.agent_id
    group by a.id, a.name
  ) x;
  return v_out;
end
$$;

create or replace function public.list_review_queue_ids(
  p_filters jsonb default '{}', p_ascending boolean default true, p_limit integer default 1000
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.list_review_queue_ids(p_filters, p_ascending, p_limit) $$;

create or replace function public.list_review_agents(p_filters jsonb default '{}')
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select private.list_review_agents(p_filters) $$;

-- ═════════════════════════════ 4. permissões ══════════════════════════════

-- Bloco interno: ninguém executa direto (o create or replace mantém, mas fica explícito).
revoke all on function private.review_queue_rows(jsonb) from public, anon, authenticated, service_role;
-- Tela: pública (invoker) → privada (definer); a privada confere o papel.
revoke all on function private.list_review_queue_ids(jsonb, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function private.list_review_agents(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.list_review_queue_ids(jsonb, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.list_review_agents(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.list_review_queue_ids(jsonb, boolean, integer) to authenticated;
grant execute on function private.list_review_agents(jsonb) to authenticated;
grant execute on function public.list_review_queue_ids(jsonb, boolean, integer) to authenticated;
grant execute on function public.list_review_agents(jsonb) to authenticated;
