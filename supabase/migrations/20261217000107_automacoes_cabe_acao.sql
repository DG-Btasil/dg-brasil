-- 107 · Automações: o "cabe ação?" automático ganha interruptor (desligado)
--
-- Por quê (17/12/2026)
--   A 106 decide sozinha pelo dano material. Antes de ligar de vez, o escritório
--   quer conferir os números: o advogado testa nos primeiros casos e, conferido,
--   liga o interruptor. Decisão do dono do sistema com a dona do escritório.
--
-- Como fica
--   · process_task_settings.viability_auto (padrão: DESLIGADO). Desligado, a
--     revisão da análise fica em Revisões como antes;
--   · a conta fica pronta para o advogado (get_case_viability_suggestion): o
--     painel "cabe ação?" do caso mostra o dano material de cada ação, a
--     sugestão (cabe / não cabe) e já preenche o texto; o advogado confere e
--     confirma pela decisão de sempre (decide_case_viability, 088);
--   · DG Brasil → Automações (get_automation_settings / save_automation_settings):
--     só ADMIN liga ou desliga; ao ligar, os casos que já esperam com o dano
--     material calculado são decididos na hora. Fica na auditoria.
--
-- 001–106 não são alteradas (a função da 106 é redefinida aqui com o interruptor).
-- Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. interruptor ═════════════════════════════

alter table public.process_task_settings
  add column if not exists viability_auto boolean not null default false,
  add column if not exists viability_auto_changed_by uuid references public.profiles (id) on delete restrict,
  add column if not exists viability_auto_changed_at timestamptz;
create index if not exists process_task_settings_viability_auto_changed_by_idx
  on public.process_task_settings (viability_auto_changed_by);
comment on column public.process_task_settings.viability_auto is
  '"Cabe ação?" automático pelo dano material (106). Desligado: a conta fica pronta e o advogado confirma.';

-- ═════════════════════════════ 2. a conta, para a decisão e para a tela ═══

-- Separa as ações pelo piso: {viable, floor, pass, fail, actions_text, internal_note}.
create or replace function private.viability_plan(p_acoes jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_floor numeric := private.viability_floor();
  v_pass  jsonb;
  v_fail  jsonb;
begin
  select coalesce(jsonb_agg(a order by n) filter (where (a ->> 'dano')::numeric >= v_floor), '[]'),
         coalesce(jsonb_agg(a order by n) filter (where (a ->> 'dano')::numeric < v_floor), '[]')
    into v_pass, v_fail
    from jsonb_array_elements(coalesce(p_acoes, '[]')) with ordinality t(a, n);
  return jsonb_build_object(
    'viable', jsonb_array_length(v_pass) > 0,
    'floor', v_floor,
    'pass', v_pass,
    'fail', v_fail,
    'actions_text', case when jsonb_array_length(v_pass) > 0 then concat_ws(E'\n',
      'Pela conta do dano material (regra do escritório de 17/12/2026: segue a ação com ' || private.brl(v_floor) || ' ou mais).',
      'Seguem: ' || private.viability_actions_text(v_pass) || '.',
      case when jsonb_array_length(v_fail) > 0
           then 'Ficam de fora (abaixo de ' || private.brl(v_floor) || '): ' || private.viability_actions_text(v_fail) || '.' end) end,
    'internal_note', left('Pela conta do dano material (regra do escritório de 17/12/2026): '
      || case when jsonb_array_length(v_pass) > 0 then '' else 'nenhuma ação chega a ' || private.brl(v_floor) || '. ' end
      || coalesce(nullif(private.viability_actions_text(p_acoes), ''), 'O roteiro não tem ação.'), 2000));
end
$$;

-- A conta da última análise do caso, para o advogado conferir e confirmar.
create or replace function private.get_case_viability_suggestion(p_legal_case_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_res   record;
  v_acoes jsonb;
begin
  perform private.judicial_require_internal(false);
  select x.id, x.result, x.created_at into v_res
    from public.legal_analysis_results x
    join public.legal_cases c on c.id = x.legal_case_id and c.deleted_at is null
   where x.legal_case_id = p_legal_case_id
   order by x.created_at desc
   limit 1;
  if v_res.id is null then
    return jsonb_build_object('available', false, 'reason', 'NO_ANALYSIS');
  end if;
  v_acoes := private.viability_from_result(v_res.result);
  if v_acoes is null then
    return jsonb_build_object('available', false, 'reason', case when v_res.result ? 'viabilidade' then 'FORMAT' else 'NO_DATA' end,
                              'result_id', v_res.id);
  end if;
  return private.viability_plan(v_acoes) || jsonb_build_object(
    'available', true, 'result_id', v_res.id, 'delivered_at', v_res.created_at, 'actions', v_acoes,
    'automatic', coalesce((select s.viability_auto from public.process_task_settings s where s.id), false));
end
$$;

create or replace function public.get_case_viability_suggestion(p_legal_case_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_case_viability_suggestion(p_legal_case_id) $$;

-- ═════════════════════════════ 3. a decisão automática (106 + interruptor) ═

create or replace function private.auto_case_viability(p_review_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rev     record;
  v_case    public.legal_cases;
  v_res     record;
  v_acoes   jsonb;
  v_pass    jsonb;
  v_fail    jsonb;
  v_viable  boolean;
  v_lawyer  uuid;
  v_floor   numeric := private.viability_floor();
  v_text    text;
  v_missing text[];
  v_request uuid;
  v_why     text;
begin
  select r.id, r.status, r.legal_case_id, r.legal_analysis_result_id into v_rev
    from public.reviews r where r.id = p_review_id for update;
  if v_rev.id is null or v_rev.legal_analysis_result_id is null or v_rev.status not in ('PENDING', 'REOPENED') then
    return 'SKIP_REVIEW';
  end if;
  select * into v_case from public.legal_cases c where c.id = v_rev.legal_case_id and c.deleted_at is null for update;
  if v_case.id is null or v_case.partner_organization_id is null then
    return 'SKIP_NOT_PARTNER';
  end if;
  if v_case.viability is not null then
    return 'SKIP_DECIDED';
  end if;
  -- Interruptor (107): desligado, a conta só aparece pronta para o advogado confirmar.
  if not coalesce((select s.viability_auto from public.process_task_settings s where s.id), false) then
    return 'SKIP_DISABLED';
  end if;

  select x.id, x.result, x.agent_run_id into v_res
    from public.legal_analysis_results x where x.id = v_rev.legal_analysis_result_id;
  v_acoes := private.viability_from_result(v_res.result);
  if v_acoes is null then
    if v_res.result ? 'viabilidade' then
      perform private.record_audit_event('CASE_VIABILITY_AUTO_SKIPPED', 'legal_cases', v_case.id,
        jsonb_build_object('review_id', v_rev.id, 'reason', 'FORMAT'));
    end if;
    return 'SKIP_NO_DATA';
  end if;

  select coalesce(jsonb_agg(a order by n) filter (where (a ->> 'dano')::numeric >= v_floor), '[]'),
         coalesce(jsonb_agg(a order by n) filter (where (a ->> 'dano')::numeric < v_floor), '[]')
    into v_pass, v_fail
    from jsonb_array_elements(v_acoes) with ordinality t(a, n);
  v_viable := jsonb_array_length(v_pass) > 0;

  if v_case.status in ('DRAFT', 'IN_PROGRESS')
     or not private.case_status_transition_allowed(v_case.status, case when v_viable then 'ACCEPTED' else 'REJECTED' end) then
    v_why := 'STATUS';
  elsif exists (select 1 from public.partner_requests q
                where q.legal_case_id = v_case.id and q.purpose = 'CASE_DOCUMENTS' and q.status in ('OPEN', 'ANSWERED')) then
    v_why := 'DOCUMENTS_OPEN';
  end if;
  if v_why is null and v_viable then
    -- Quem segue com o caso: sem advogado, o envio dos documentos não chegaria ao orquestrador (088).
    v_lawyer := coalesce(
      case when private.can_request_case_intake(v_case.assigned_lawyer_id) then v_case.assigned_lawyer_id end,
      (select l from private.case_partner_default_lawyer(v_case.id) l where private.can_request_case_intake(l)),
      (select r.requested_by from public.agent_runs r
        where r.id = v_res.agent_run_id and private.can_request_case_intake(r.requested_by)));
    if v_lawyer is null then
      v_why := 'NO_LAWYER';
    end if;
  end if;
  if v_why is not null then
    perform private.record_audit_event('CASE_VIABILITY_AUTO_SKIPPED', 'legal_cases', v_case.id,
      jsonb_build_object('review_id', v_rev.id, 'reason', v_why, 'viable', v_viable));
    return 'SKIP_' || v_why;
  end if;

  -- 1. A revisão da análise é aprovada sem pessoa. Sem aviso de "cabe ação?"
  --    (088), sem aviso de "revisão aprovada" (101) e sem o de "revisão
  --    atribuída" que acabou de sair para ela.
  perform set_config('dg.viability_deciding', v_case.id::text, true);
  perform set_config('dg.review_superseded', v_rev.id::text, true);
  perform set_config('dg.review_decision_review_id', v_rev.id::text, true);
  update public.reviews
     set status = 'APPROVED', decided_at = now(), decided_automatically = true
   where id = v_rev.id;
  perform set_config('dg.review_decision_review_id', '', true);
  perform set_config('dg.review_superseded', '', true);
  perform set_config('dg.viability_deciding', '', true);
  delete from public.notifications n
   where n.type = 'REVIEW_ASSIGNED' and n.related_type = 'review' and n.related_id = v_rev.id and n.read_at is null;

  -- 2. A decisão, como a manual da 088, sem quem decidiu.
  if not v_viable then
    update public.legal_cases
       set status = 'REJECTED', rejection_reason_public = 'Não tem viabilidade.',
           viability = 'NOT_VIABLE', viability_decided_at = now(), viability_decided_by = null, viability_auto = true
     where id = v_case.id;
    insert into public.legal_case_internal_details (legal_case_id, rejection_reason_internal)
    values (v_case.id, left('Decisão automática pelo dano material (regra do escritório de 17/12/2026): nenhuma ação chega a '
      || private.brl(v_floor) || '. ' || coalesce(nullif(private.viability_actions_text(v_acoes), ''), 'O roteiro não tem ação.'), 2000))
    on conflict (legal_case_id) do update set rejection_reason_internal = excluded.rejection_reason_internal;
  else
    v_text := concat_ws(E'\n',
      'Decisão automática pelo dano material (regra do escritório de 17/12/2026: segue a ação com ' || private.brl(v_floor) || ' ou mais).',
      'Seguem: ' || private.viability_actions_text(v_pass) || '.',
      case when jsonb_array_length(v_fail) > 0
           then 'Ficam de fora (abaixo de ' || private.brl(v_floor) || '): ' || private.viability_actions_text(v_fail) || '.' end,
      'Valem as regras de sempre da Alice: C e Caixa só na 2ª rodada, com ordem do advogado; ação acima de R$ 100.000,00 depende do advogado.');
    v_missing := private.client_missing_fields(v_case.client_id);
    update public.legal_cases
       set status = 'ACCEPTED',
           assigned_lawyer_id = coalesce(assigned_lawyer_id, v_lawyer),
           viability = 'VIABLE', viability_actions = left(v_text, 4000),
           viability_decided_at = now(), viability_decided_by = null, viability_auto = true
     where id = v_case.id;
    insert into public.partner_requests
      (partner_organization_id, legal_case_id, type, purpose, title, description, due_at, checklist)
    values
      (v_case.partner_organization_id, v_case.id, 'DOCUMENT', 'CASE_DOCUMENTS', 'Documentos para a ação',
       'Cabe ação para este cliente. Envie os documentos da lista e complete os dados do cliente que faltam, em até 48 horas.',
       now() + interval '48 hours',
       jsonb_build_object('documents', private.default_partner_documents(), 'client_fields', to_jsonb(v_missing)))
    returning id into v_request;
  end if;

  perform private.record_audit_event('CASE_VIABILITY_DECIDED', 'legal_cases', v_case.id,
    jsonb_build_object('viable', v_viable, 'automatic', true, 'floor', v_floor, 'review_id', v_rev.id,
                       'actions', jsonb_array_length(v_acoes), 'actions_passing', jsonb_array_length(v_pass),
                       'partner_request_id', v_request, 'lawyer_id', v_lawyer));
  return case when v_viable then 'VIABLE' else 'NOT_VIABLE' end;
end
$$;

-- ═════════════════════════════ 4. DG Brasil → Automações ══════════════════

create or replace function private.get_automation_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s public.process_task_settings;
begin
  perform private.judicial_require_internal(false);
  select * into v_s from public.process_task_settings where id;
  return jsonb_build_object(
    'viability_auto', coalesce(v_s.viability_auto, false),
    'viability_floor', private.viability_floor(),
    'viability_auto_changed_by', v_s.viability_auto_changed_by,
    'viability_auto_changed_at', v_s.viability_auto_changed_at,
    'can_manage', private.is_admin(),
    'viability', (
      select jsonb_build_object(
        'auto_viable', count(*) filter (where e.action = 'CASE_VIABILITY_DECIDED' and e.metadata ->> 'automatic' = 'true' and e.metadata ->> 'viable' = 'true'),
        'auto_not_viable', count(*) filter (where e.action = 'CASE_VIABILITY_DECIDED' and e.metadata ->> 'automatic' = 'true' and e.metadata ->> 'viable' = 'false'),
        'manual', count(*) filter (where e.action = 'CASE_VIABILITY_DECIDED' and coalesce(e.metadata ->> 'automatic', 'false') <> 'true'),
        'skipped', count(*) filter (where e.action = 'CASE_VIABILITY_AUTO_SKIPPED'))
      from public.audit_events e
      where e.action in ('CASE_VIABILITY_DECIDED', 'CASE_VIABILITY_AUTO_SKIPPED') and e.created_at > now() - interval '30 days'),
    'waiting', (
      select count(*) from public.reviews r
        join public.legal_cases c on c.id = r.legal_case_id
        join public.legal_analysis_results x on x.id = r.legal_analysis_result_id
       where r.status in ('PENDING', 'REOPENED') and c.partner_organization_id is not null
         and c.viability is null and c.deleted_at is null and private.viability_from_result(x.result) is not null));
end
$$;

create or replace function public.get_automation_settings()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_automation_settings() $$;

-- Só ADMIN. Ao ligar, os casos que já esperam com o dano material são decididos na hora.
create or replace function private.save_automation_settings(p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_on      boolean := (p_settings ->> 'viability_auto')::boolean;
  v_before  boolean;
  v_rev     uuid;
  v_out     text;
  v_decided integer := 0;
begin
  if not private.is_admin() then
    raise exception 'Somente ADMIN liga ou desliga as automações' using errcode = '42501';
  end if;
  if v_on is null then
    return jsonb_build_object('ok', true, 'decided', 0);
  end if;
  select s.viability_auto into v_before from public.process_task_settings s where s.id for update;
  if v_before is not distinct from v_on then
    return jsonb_build_object('ok', true, 'decided', 0);
  end if;
  update public.process_task_settings
     set viability_auto = v_on, viability_auto_changed_by = auth.uid(), viability_auto_changed_at = now()
   where id;
  perform private.record_audit_event('AUTOMATION_VIABILITY_TOGGLED', 'process_task_settings', null,
    jsonb_build_object('enabled', v_on));
  if v_on then
    for v_rev in
      select r.id from public.reviews r
        join public.legal_cases c on c.id = r.legal_case_id
        join public.legal_analysis_results x on x.id = r.legal_analysis_result_id
       where r.status in ('PENDING', 'REOPENED') and c.partner_organization_id is not null
         and c.viability is null and c.deleted_at is null and x.result ? 'viabilidade'
       order by r.created_at
    loop
      begin
        v_out := private.auto_case_viability(v_rev);
        if v_out in ('VIABLE', 'NOT_VIABLE') then v_decided := v_decided + 1; end if;
      exception when others then
        perform private.record_audit_event('CASE_VIABILITY_AUTO_SKIPPED', 'reviews', v_rev,
          jsonb_build_object('review_id', v_rev, 'reason', 'ERROR', 'error', left(sqlerrm, 500)));
      end;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'decided', v_decided);
end
$$;

create or replace function public.save_automation_settings(p_settings jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.save_automation_settings(p_settings) $$;

-- ═════════════════════════════ 5. permissões ══════════════════════════════

revoke all on function private.viability_plan(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.auto_case_viability(uuid) from public, anon, authenticated, service_role;
revoke all on function private.get_case_viability_suggestion(uuid) from public, anon, authenticated, service_role;
revoke all on function public.get_case_viability_suggestion(uuid) from public, anon, authenticated, service_role;
revoke all on function private.get_automation_settings() from public, anon, authenticated, service_role;
revoke all on function public.get_automation_settings() from public, anon, authenticated, service_role;
revoke all on function private.save_automation_settings(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.save_automation_settings(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.get_case_viability_suggestion(uuid) to authenticated;
grant execute on function public.get_case_viability_suggestion(uuid) to authenticated;
grant execute on function private.get_automation_settings() to authenticated;
grant execute on function public.get_automation_settings() to authenticated;
grant execute on function private.save_automation_settings(jsonb) to authenticated;
grant execute on function public.save_automation_settings(jsonb) to authenticated;
