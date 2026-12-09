-- 090 · Decisão do advogado: o que já estava tratado e a ordem da aba
--
-- Por quê (09/12/2026, no primeiro uso da aba "Decisão do advogado")
--   1. As publicações capturadas ANTES da 087 já tinham o prazo tratado (pela
--      equipe ou pela Diana), mas a decisão não existia: todas entraram como
--      "pendentes" (254 só de um parceiro), misturadas com as novas.
--   2. A ordem "prazo mais próximo primeiro" punha as já tratadas (com prazo)
--      em cima e as que ninguém tratou ainda (sem prazo) no fim.
--   3. Publicação antiga vem sem o tipo do DJEN: um ATO ORDINATÓRIO que citava
--      "extinção" no teor virava "decisão do advogado".
--
-- O que muda
--   1. Uma vez: publicação disponibilizada antes de 09/12/2026, com o prazo
--      tratado e sem nenhuma tarefa ligada a ela, fica com a decisão registrada
--      ("Tratada antes da aba de decisão do advogado"), em nome de quem tratou.
--      As de hoje em diante seguem a regra da 087.
--   2. Na aba de decisão, as que ainda estão "a tratar" vêm primeiro; depois,
--      o prazo mais próximo; depois, as mais recentes.
--   3. Sem o tipo do DJEN, teor com "ATO ORDINATÓRIO" é ato ordinatório (não
--      pede decisão). As publicações já gravadas são reclassificadas.
--
-- 001–089 não são alteradas: as funções da 087/089 são redefinidas a partir
-- da última versão.

-- ═════════════════════════════ 1. tipo do ato sem o DJEN ══════════════════

-- Igual à 087, com o ato ordinatório pelo teor.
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
  -- Ato ordinatório (o servidor só intima, não decide): pelo cabeçalho do teor (090).
  if c ~ '\mato ordinatorio\M' then
    return 'CLERICAL';
  end if;
  if c ~ '\macordam\M' then
    return 'JUDGMENT';
  end if;
  return null;
end
$$;


-- As publicações já gravadas sem o tipo do DJEN: reclassificadas.
update public.judicial_publications set document_type = document_type where document_type is null;

-- ═════════════════════════════ 2. o que já estava tratado ═════════════════

update public.judicial_publications p
   set decision_resolved_at = coalesce(p.triaged_at, now()),
       decision_resolved_by = p.triaged_by,
       decision_note = 'Tratada antes da aba de decisão do advogado (09/12/2026): o prazo já tinha sido tratado.'
 where p.decision_resolved_at is null
   and p.triage_status = 'DONE'
   and p.available_on < date '2026-12-09'
   and cardinality(p.decision_topics) > 0
   and not exists (select 1 from public.process_tasks t where t.source_publication_id = p.id);

-- ═════════════════════════════ 3. a ordem da aba ══════════════════════════

-- Igual à 089, com "a tratar" primeiro na aba de decisão.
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
      select p.id, p.available_on, p.captured_at, d.due_at, p.triage_status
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
        order by case when v_decision then (f.triage_status = 'DONE') end asc,
                 case when v_decision then f.due_at end asc nulls last,
                 f.available_on desc, f.captured_at desc, f.id) as rn
      from f
    )
    select jsonb_build_object(
      'total', (select count(*) from f),
      'items', coalesce((select jsonb_agg(private.judicial_publication_json(x, false) order by o.rn)
                         from o join public.judicial_publications x on x.id = o.id
                         where o.rn > (v_page - 1) * v_size and o.rn <= v_page * v_size), '[]'::jsonb)));
end
$$;


revoke all on function private.publication_act_kind(text, text) from public, anon, authenticated, service_role;
revoke all on function private.list_judicial_publications(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.list_judicial_publications(jsonb) to authenticated;
