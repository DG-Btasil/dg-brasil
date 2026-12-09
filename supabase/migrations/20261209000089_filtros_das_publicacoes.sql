-- 089 · Filtros da caixa de publicações (decisão do advogado)
--
-- Por quê (09/12/2026)
--   Com a aba "Decisão do advogado" (087) no ar, a equipe precisa organizar o
--   que espera decisão: de qual parceiro é, o que é (sentença, liminar…), de
--   qual advogado, o que vence primeiro, e ver o que já foi decidido.
--
-- O que muda
--   1. list_judicial_publications ganha filtros (valem em todas as abas):
--        origin      "OWN" = caso do escritório (sem parceiro); ou o id do
--                    parceiro (o caso tem o parceiro como origem ou como
--                    parceiro do caso — a mesma regra da lista de casos);
--        topic       um assunto de decisão (SENTENCE, INJUNCTION…);
--        responsible o advogado responsável (do processo ou, sem ele, do caso);
--        due         NEXT_7_DAYS = prazo da publicação aberto e vencendo em até
--                    7 dias (inclui vencidos); NONE = sem prazo lançado;
--        court       o tribunal (sigla, ex.: TJRJ);
--        search      cliente, caso, processo, vara ou número CNJ (sem acento);
--      e, na aba de decisão, decision_state: PENDING (padrão), RESOLVED ou ALL.
--      Na aba de decisão, a ordem é o prazo mais próximo primeiro.
--   2. O JSON da publicação traz a origem e o parceiro do caso.
--   3. publication_decision_origins: quantas decisões pendentes há por origem
--      (escritório ou cada parceiro), para a faixa de contadores da aba.
--   4. list_publication_courts: os tribunais que têm publicação (opções do filtro).
--   5. Tarefas (list_process_tasks_all, 087): filtro "origin" (a mesma regra) e
--      o parceiro do caso em cada tarefa.
--
-- Só leitura, só a equipe interna (as funções conferem). 001–088 não são
-- alteradas: as funções da 087 são redefinidas a partir dela.

-- O parceiro de um caso: o parceiro do caso ou, sem ele, a origem quando ela é
-- um parceiro. Nulo = caso do escritório.
create or replace function private.case_partner_key(p_origin uuid, p_partner uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_partner,
    (select o.id from public.organizations o where o.id = p_origin and o.type = 'PARTNER'))
$$;

-- ═════════════════════════════ 1. o JSON da publicação ════════════════════

-- Igual à 087, com a origem e o parceiro do caso.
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
    'origin_organization_id', c.origin_organization_id, 'partner_organization_id', c.partner_organization_id,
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


-- ═════════════════════════════ 2. a lista ═════════════════════════════════

-- Igual à 087, com os filtros novos e a ordem da aba de decisão.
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
  v_state    text := coalesce(nullif(p_filter ->> 'decision_state', ''), 'PENDING');
  v_origin   text := nullif(p_filter ->> 'origin', '');
  v_org      uuid;
  v_topic    text := nullif(p_filter ->> 'topic', '');
  v_resp     uuid := nullif(p_filter ->> 'responsible', '')::uuid;
  v_due      text := nullif(p_filter ->> 'due', '');
  v_court    text := upper(nullif(btrim(coalesce(p_filter ->> 'court', '')), ''));
  v_q        text := private.review_fold(p_filter ->> 'search');
  v_digits   text := regexp_replace(coalesce(p_filter ->> 'search', ''), '\D', '', 'g');
  v_topics   text[] := coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}');
  v_uid      uuid := auth.uid();
  v_limit    timestamptz := ((now() at time zone 'America/Sao_Paulo')::date + 8)::timestamp at time zone 'America/Sao_Paulo';
begin
  if not private.is_internal_user() then
    raise exception 'Somente a equipe do escritório' using errcode = '42501';
  end if;
  if v_status is not null and v_status not in ('PENDING', 'WITH_AGENT', 'DONE', 'OPEN') then
    raise exception 'Filtro inválido' using errcode = '22023';
  end if;
  if v_state not in ('PENDING', 'RESOLVED', 'ALL')
     or (v_due is not null and v_due not in ('NEXT_7_DAYS', 'NONE'))
     or (v_topic is not null and v_topic not in ('SENTENCE', 'JUDGMENT', 'INJUNCTION', 'LEGAL_AID', 'DISMISSAL', 'JURISDICTION', 'AMENDMENT', 'EXPERT'))
     or (v_origin is not null and v_origin <> 'OWN' and v_origin !~ '^[0-9a-fA-F-]{36}$') then
    raise exception 'Filtro inválido' using errcode = '22023';
  end if;
  if v_origin is not null and v_origin <> 'OWN' then
    v_org := v_origin::uuid;
  end if;
  return (
    with f as (
      select p.id, p.available_on, p.captured_at, d.due_at
      from public.judicial_publications p
      join public.legal_processes lp on lp.id = p.legal_process_id and lp.deleted_at is null
      join public.legal_cases c on c.id = lp.legal_case_id
      left join public.deadlines d on d.id = p.deadline_id
      where (v_decision or v_status is null or (v_status = 'OPEN' and p.triage_status <> 'DONE') or p.triage_status = v_status)
        and (v_process is null or p.legal_process_id = v_process)
        and (not v_mine or coalesce(lp.responsible_user_id, c.assigned_lawyer_id) = v_uid)
        and (not v_decision or (p.cancelled_at is null and p.decision_topics && v_topics
             and (v_state = 'ALL' or (v_state = 'PENDING') = (p.decision_resolved_at is null))))
        and (v_origin is null
             or (v_origin = 'OWN' and private.case_partner_key(c.origin_organization_id, c.partner_organization_id) is null)
             or (v_org is not null and (c.origin_organization_id = v_org or c.partner_organization_id = v_org)))
        and (v_topic is null or v_topic = any (p.decision_topics))
        and (v_court is null or upper(p.court) = v_court)
        and (v_resp is null or coalesce(lp.responsible_user_id, c.assigned_lawyer_id) = v_resp)
        and (v_due is null
             or (v_due = 'NONE' and p.deadline_id is null)
             or (v_due = 'NEXT_7_DAYS' and d.status = 'OPEN' and d.due_at < v_limit))
        and (v_q = ''
             or position(v_q in private.review_fold(concat_ws(' ', lp.title, c.title, p.organ,
                   (select i.full_name from public.individual_client_details i where i.client_id = c.client_id),
                   (select co.legal_name from public.company_client_details co where co.client_id = c.client_id)))) > 0
             or (length(v_digits) >= 5 and p.cnj_number like '%' || v_digits || '%'))
    ), o as (
      select f.id, row_number() over (
        order by case when v_decision then f.due_at end asc nulls last, f.available_on desc, f.captured_at desc, f.id) as rn
      from f
    )
    select jsonb_build_object(
      'total', (select count(*) from f),
      'items', coalesce((select jsonb_agg(private.judicial_publication_json(x, false) order by o.rn)
                         from o join public.judicial_publications x on x.id = o.id
                         where o.rn > (v_page - 1) * v_size and o.rn <= v_page * v_size), '[]'::jsonb)));
end
$$;

-- ═════════════════════════════ 3. contadores e opções ═════════════════════

-- Decisões pendentes por origem: [{origin: "OWN" | id do parceiro, total}],
-- o escritório primeiro e depois os parceiros com mais pendências.
create or replace function private.publication_decision_origins()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_topics text[] := coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}');
begin
  if not private.is_internal_user() then
    raise exception 'Somente a equipe do escritório' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('origin', coalesce(x.k::text, 'OWN'), 'total', x.n) order by (x.k is not null), x.n desc, x.k)
    from (
      select private.case_partner_key(c.origin_organization_id, c.partner_organization_id) k, count(*) n
      from public.judicial_publications p
      join public.legal_processes lp on lp.id = p.legal_process_id and lp.deleted_at is null
      join public.legal_cases c on c.id = lp.legal_case_id
      where p.cancelled_at is null and p.decision_resolved_at is null and p.decision_topics && v_topics
      group by 1
    ) x), '[]'::jsonb);
end
$$;

-- Os tribunais que têm publicação de processo cadastrado: [{court, total}].
create or replace function private.list_publication_courts()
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
  return coalesce((
    select jsonb_agg(jsonb_build_object('court', x.court, 'total', x.n) order by x.court)
    from (
      select upper(p.court) court, count(*) n
      from public.judicial_publications p
      join public.legal_processes lp on lp.id = p.legal_process_id and lp.deleted_at is null
      where nullif(btrim(coalesce(p.court, '')), '') is not null
      group by 1
    ) x), '[]'::jsonb);
end
$$;

create or replace function public.publication_decision_origins()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.publication_decision_origins() $$;

create or replace function public.list_publication_courts()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.list_publication_courts() $$;

-- ═════════════════════════════ 4. tarefas ═════════════════════════════════

-- Igual à 087, com o filtro "origin" ("OWN" ou id do parceiro, a mesma regra
-- das publicações) e o parceiro do caso em cada tarefa.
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
  v_origin text := nullif(v_f ->> 'origin', '');
  v_org    uuid;
  v_topics text[] := coalesce((select s.decision_topics from public.judicial_settings s where s.id), '{}');
begin
  if not private.is_internal_user() then
    raise exception 'Somente a equipe do escritório' using errcode = '42501';
  end if;
  if jsonb_typeof(v_f) <> 'object' then
    raise exception 'Filtros inválidos' using errcode = '22023';
  end if;
  if v_origin is not null and v_origin <> 'OWN' then
    if v_origin !~ '^[0-9a-fA-F-]{36}$' then
      raise exception 'Filtros inválidos' using errcode = '22023';
    end if;
    v_org := v_origin::uuid;
  end if;
  return (
    with f as (
      select t.*, lp.title as process_title, lp.cnj_number, c.title as case_title,
             coalesce(i.full_name, co.legal_name) as client_name,
             coalesce(lp.responsible_user_id, c.assigned_lawyer_id) as responsible_id,
             private.case_partner_key(c.origin_organization_id, c.partner_organization_id) as partner_key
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
        and (v_origin is null
             or (v_origin = 'OWN' and private.case_partner_key(c.origin_organization_id, c.partner_organization_id) is null)
             or (v_org is not null and (c.origin_organization_id = v_org or c.partner_organization_id = v_org)))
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
          'responsible_user_id', o.responsible_id, 'partner_organization_id', o.partner_key,
          'source_deadline_id', o.source_deadline_id, 'source_publication_id', o.source_publication_id,
          'decision_topics', (select to_jsonb(jp.decision_topics) from public.judicial_publications jp where jp.id = o.source_publication_id),
          'created_by', o.created_by, 'created_at', o.created_at, 'updated_at', o.updated_at,
          'completed_at', o.completed_at, 'completion_note', o.completion_note,
          'cancelled_at', o.cancelled_at, 'cancel_reason', o.cancel_reason) order by o.rn)
        from o where o.rn > v_offset and o.rn <= v_offset + v_limit), '[]'::jsonb)));
end
$$;


-- ═════════════════════════════ 5. permissões ══════════════════════════════

revoke all on function private.judicial_publication_json(public.judicial_publications, boolean) from public, anon, authenticated, service_role;
revoke all on function private.list_judicial_publications(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.list_judicial_publications(jsonb) to authenticated;
revoke all on function private.case_partner_key(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.publication_decision_origins() from public, anon, authenticated, service_role;
revoke all on function private.list_publication_courts() from public, anon, authenticated, service_role;
revoke all on function public.publication_decision_origins() from public, anon, authenticated, service_role;
revoke all on function public.list_publication_courts() from public, anon, authenticated, service_role;
grant execute on function private.publication_decision_origins() to authenticated;
grant execute on function private.list_publication_courts() to authenticated;
grant execute on function public.publication_decision_origins() to authenticated;
grant execute on function public.list_publication_courts() to authenticated;
revoke all on function private.list_process_tasks_all(jsonb, integer, integer) from public, anon, authenticated, service_role;
grant execute on function private.list_process_tasks_all(jsonb, integer, integer) to authenticated;
