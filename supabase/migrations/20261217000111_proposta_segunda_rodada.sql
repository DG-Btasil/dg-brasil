-- 111 · Proposta "Gerar a 2ª rodada" (NEXT_ROUND)
--
-- Por quê (17/12/2026)
--   A Alice gera sozinha a 1ª rodada de iniciais (G, H, D, B, E, F, A). A 2ª
--   rodada (C e Caixa) só sai com "PODE GERAR" escrito pelo advogado. Até aqui
--   isso virava um aviso em Revisões e o advogado tinha de pedir de novo à mão.
--   Pedido do dono do sistema: depois da 1ª rodada, a Alice pergunta, por
--   proposta, se pode gerar a 2ª; aprovada, ela gera.
--
-- O que muda
--   · agent_proposals.proposal_type ganha NEXT_ROUND (data: actions = a lista
--     das ações, note = observação). Conta como Proposta (muda algo), não Aviso;
--   · o computador do escritório pode propor (executor_create_proposal), só em
--     trabalho de caso e com 1 a 30 ações;
--   · aprovada em Revisões, o aplicador de sempre (maintenance_tick, a cada
--     minuto) pede um trabalho novo ao MESMO agente, no mesmo caso, em nome de
--     quem aprovou, com "SEGUNDA RODADA ... PODE GERAR as ações abaixo, e só
--     elas" e o pedido da 1ª rodada. Rejeitada, nada acontece.
--   O contrato continua: o agente propõe, o humano confirma, só a confirmação
--   aplica. O trabalho novo entrega minutas, que também passam por Revisões.
--
-- 001–110 não são alteradas (as funções da 059 e da 063 são redefinidas aqui,
-- iguais, com o tipo novo). Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. o tipo ══════════════════════════════════

alter table public.agent_proposals drop constraint if exists agent_proposals_proposal_type_check;
alter table public.agent_proposals add constraint agent_proposals_proposal_type_check check (proposal_type in (
  'CREATE_DEADLINE', 'REQUEST_DOCUMENT', 'UPDATE_CASE', 'CREATE_PROCESS', 'UPDATE_SKILL', 'UPDATE_AGENT', 'NEXT_ROUND', 'OTHER'));

-- ═════════════════════════════ 2. o computador propõe ═════════════════════

-- Igual à 059, aceitando NEXT_ROUND.
create or replace function private.executor_create_proposal(
  p_token_hash text, p_agent_run_id uuid, p_lease_hash text, p_proposal_type text, p_payload jsonb,
  p_idempotency_key text, p_priority text default 'NORMAL', p_legal_process_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_by  text := private.executor_lease(p_token_hash, p_agent_run_id, p_lease_hash, 'proposals.create', true);
  v_out record;
begin
  if p_proposal_type not in ('CREATE_DEADLINE', 'REQUEST_DOCUMENT', 'UPDATE_CASE', 'CREATE_PROCESS', 'NEXT_ROUND', 'OTHER') then
    raise exception 'Tipo de proposta não permitido ao computador: %', p_proposal_type using errcode = '22023';
  end if;
  -- 2ª rodada (111): só num trabalho de caso, com a lista de ações.
  if p_proposal_type = 'NEXT_ROUND' then
    if not exists (select 1 from public.agent_runs r where r.id = p_agent_run_id and r.legal_case_id is not null) then
      raise exception 'NEXT_ROUND só pode ser proposto num trabalho ligado a um caso' using errcode = '23514';
    end if;
    if jsonb_typeof(p_payload -> 'data' -> 'actions') is distinct from 'array'
       or jsonb_array_length(p_payload -> 'data' -> 'actions') not between 1 and 30 then
      raise exception 'NEXT_ROUND precisa de data.actions com 1 a 30 ações' using errcode = '22023';
    end if;
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or pg_column_size(p_payload) > 65536 then
    raise exception 'Proposta precisa ser um objeto de até 64 KB' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_payload ->> 'summary', '')), '') is null then
    raise exception 'Proposta precisa de um resumo (summary)' using errcode = '22023';
  end if;
  if p_priority not in ('LOW', 'NORMAL', 'HIGH', 'URGENT') then
    raise exception 'Prioridade inválida' using errcode = '22023';
  end if;
  select * into v_out from private.worker_create_proposal(p_agent_run_id, v_by, p_proposal_type, p_payload,
                                                          p_idempotency_key, p_priority, p_legal_process_id);
  if v_out.created then
    insert into public.agent_run_events (agent_run_id, kind, message, executor_id)
    select p_agent_run_id, 'OUTPUT', 'Proposta: ' || left(p_payload ->> 'summary', 180), r.executor_id
    from public.agent_runs r where r.id = p_agent_run_id;
  end if;
  return jsonb_build_object(
    'proposal_id', v_out.proposal_id, 'created', v_out.created,
    'applied', coalesce((select ap.status = 'APPLIED' from public.agent_proposals ap where ap.id = v_out.proposal_id), false));
end
$$;


-- ═════════════════════════════ 3. aprovada, o agente gera ═════════════════

-- Igual à 063, com o ramo NEXT_ROUND.
create or replace function private.apply_proposal_effect(
  p_type             text,
  p_data             jsonb,
  p_legal_case_id    uuid,
  p_legal_process_id uuid
)
returns table (entity_type text, entity_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id      uuid;
  v_target  uuid;
  v_status  text;
  v_process uuid;
  v_src     record;
  v_prop    uuid;
  v_by      uuid;
  v_text    text;
begin
  if p_type in ('CREATE_DEADLINE', 'REQUEST_DOCUMENT', 'UPDATE_CASE', 'CREATE_PROCESS') and p_legal_case_id is null then
    raise exception 'proposta sem caso';
  end if;

  case p_type
  when 'CREATE_DEADLINE' then
    if nullif(btrim(p_data ->> 'title'), '') is null or p_data ->> 'due_at' is null then
      raise exception 'CREATE_DEADLINE exige title e due_at';
    end if;
    v_process := coalesce((p_data ->> 'legal_process_id')::uuid, p_legal_process_id);
    if not exists (select 1 from public.legal_cases c where c.id = p_legal_case_id and c.deleted_at is null) then
      raise exception 'O caso deste prazo foi excluído: o prazo não foi criado';
    end if;
    if v_process is not null and not exists (
         select 1 from public.legal_processes lp
         where lp.id = v_process and lp.legal_case_id = p_legal_case_id and lp.deleted_at is null) then
      raise exception 'O processo deste prazo foi excluído ou não é deste caso: o prazo não foi criado';
    end if;
    insert into public.deadlines
      (legal_case_id, legal_process_id, title, deadline_type, description, due_at, priority, responsible_user_id, source)
    values
      (p_legal_case_id, v_process,
       p_data ->> 'title',
       case when p_data ->> 'deadline_type' in ('MANIFESTATION', 'REPLY', 'APPEAL', 'HEARING', 'DOCUMENT_DELIVERY', 'FILING', 'INTERNAL')
            then p_data ->> 'deadline_type' else 'INTERNAL' end,
       p_data ->> 'description', private.proposal_due_at(p_data ->> 'due_at'),
       coalesce(p_data ->> 'priority', 'NORMAL'), (p_data ->> 'responsible_user_id')::uuid, 'AGENT')
    returning id into v_id;
    return query select 'deadlines'::text, v_id;

  when 'REQUEST_DOCUMENT' then
    insert into public.case_document_requirements
      (legal_case_id, requirement_label, category, required, status, requested_at)
    values
      (p_legal_case_id, p_data ->> 'label', p_data ->> 'category',
       coalesce((p_data ->> 'required')::boolean, true), 'REQUESTED', now())
    returning id into v_id;
    -- Caso de parceiro: o pedido chega ao parceiro como solicitação.
    if nullif(btrim(p_data ->> 'message_to_partner'), '') is not null then
      insert into public.partner_requests
        (partner_organization_id, legal_case_id, type, title, description, due_at)
      select c.partner_organization_id, c.id, 'DOCUMENT', p_data ->> 'label', p_data ->> 'message_to_partner',
             (p_data ->> 'due_at')::timestamptz
      from public.legal_cases c
      where c.id = p_legal_case_id and c.partner_organization_id is not null;
    end if;
    return query select 'case_document_requirements'::text, v_id;

  when 'UPDATE_CASE' then
    if p_data ? 'status' and p_data ->> 'status' not in
       ('WAITING_DOCUMENTS', 'READY_FOR_ANALYSIS', 'ANALYZING', 'WAITING_REVIEW') then
      raise exception 'Agente não põe o caso em %', p_data ->> 'status';
    end if;
    update public.legal_cases
       set title = coalesce(p_data ->> 'title', title),
           summary = coalesce(p_data ->> 'summary', summary),
           status = coalesce(p_data ->> 'status', status)
     where id = p_legal_case_id
       and status in ('DRAFT', 'SUBMITTED', 'WAITING_DOCUMENTS', 'READY_FOR_ANALYSIS', 'ANALYZING', 'WAITING_REVIEW')
    returning id into v_id;
    if v_id is null then
      raise exception 'O caso já foi decidido: agente não altera caso aceito, rejeitado ou encerrado';
    end if;
    return query select 'legal_cases'::text, v_id;

  when 'CREATE_PROCESS' then
    insert into public.legal_processes
      (legal_case_id, cnj_number, technical_origin, court, court_unit, district, state,
       legal_class, subject, client_side, adverse_party_summary, case_value, status)
    values
      (p_legal_case_id, p_data ->> 'cnj_number', 'AGENT', p_data ->> 'court', p_data ->> 'court_unit',
       p_data ->> 'district', p_data ->> 'state', p_data ->> 'legal_class', p_data ->> 'subject',
       p_data ->> 'client_side', p_data ->> 'adverse_party_summary', (p_data ->> 'case_value')::numeric, 'PREPARING')
    returning id into v_id;
    return query select 'legal_processes'::text, v_id;

  when 'UPDATE_SKILL' then
    select s.id into v_target from public.skills s where s.slug = p_data ->> 'skill_slug' and s.deleted_at is null;
    if v_target is null then
      raise exception 'skill % não existe', p_data ->> 'skill_slug';
    end if;
    insert into public.skill_versions (skill_id, instructions, configuration)
    values (v_target, p_data ->> 'instructions', coalesce(p_data -> 'configuration', '{}'::jsonb))
    returning id into v_id;
    update public.skills set current_version_id = v_id where id = v_target;
    return query select 'skills'::text, v_target;

  when 'UPDATE_AGENT' then
    select a.id into v_target from public.agents a where a.slug = p_data ->> 'agent_slug' and a.deleted_at is null;
    if v_target is null then
      raise exception 'agente % não existe', p_data ->> 'agent_slug';
    end if;
    if jsonb_typeof(coalesce(p_data -> 'configuration', '{}'::jsonb)) <> 'object' then
      raise exception 'configuration precisa ser objeto';
    end if;
    insert into public.agent_versions (agent_id, instructions, configuration)
    values (v_target, p_data ->> 'instructions', coalesce(p_data -> 'configuration', '{}'::jsonb))
    returning id into v_id;
    update public.agents set current_version_id = v_id where id = v_target;
    return query select 'agents'::text, v_target;

  when 'NEXT_ROUND' then
    -- 2ª rodada (111): o mesmo agente, no mesmo caso, com "PODE GERAR" só para
    -- as ações aprovadas. O trabalho de origem é o da proposta (o aplicador
    -- marca dg.agent_run_id); sai em nome de quem aprovou.
    select r.id, r.agent_id, r.legal_case_id, r.legal_process_id, r.requested_by into v_src
      from public.agent_runs r
     where r.id = nullif(current_setting('dg.agent_run_id', true), '')::uuid;
    if v_src.id is null or v_src.legal_case_id is distinct from p_legal_case_id then
      raise exception 'NEXT_ROUND sem o trabalho de origem';
    end if;
    if jsonb_typeof(p_data -> 'actions') is distinct from 'array' or jsonb_array_length(p_data -> 'actions') = 0 then
      raise exception 'NEXT_ROUND exige a lista de ações (actions)';
    end if;
    select p.id into v_prop from public.agent_proposals p
     where p.agent_run_id = v_src.id and p.proposal_type = 'NEXT_ROUND' and p.status = 'APPROVED' and p.payload -> 'data' = p_data
     order by p.created_at limit 1;
    select rd.decided_by into v_by
      from public.reviews rv join public.review_decisions rd on rd.review_id = rv.id and rd.decision = 'APPROVE'
     where rv.agent_proposal_id = v_prop
     order by rd.created_at desc limit 1;
    if v_by is null or not private.is_active_internal_user(v_by) or private.user_internal_role(v_by) not in ('ADMIN', 'LAWYER') then
      v_by := coalesce(
        (select c.assigned_lawyer_id from public.legal_cases c
          where c.id = p_legal_case_id and private.is_active_internal_user(c.assigned_lawyer_id)
            and private.user_internal_role(c.assigned_lawyer_id) in ('ADMIN', 'LAWYER')),
        v_src.requested_by);
    end if;
    v_text := left(concat_ws(E'\n\n',
      'SEGUNDA RODADA (DG Brasil): um advogado aprovou em Revisões gerar a 2ª rodada deste caso. PODE GERAR as ações abaixo, e só elas:',
      (select string_agg('- ' || left(btrim(x), 300), E'\n') from jsonb_array_elements_text(p_data -> 'actions') x),
      case when nullif(btrim(coalesce(p_data ->> 'note', '')), '') is not null
           then 'Observação do agente na proposta:' || E'\n' || left(btrim(p_data ->> 'note'), 2000) end,
      'As minutas da 1ª rodada já estão na pasta do cliente: não as refaça. Siga as regras de sempre (uma ação por banco, teto por ação, ficha de revisão).',
      (select 'Pedido do trabalho da 1ª rodada:' || E'\n' || left(i.request_text, 8000)
         from public.agent_run_inputs i where i.agent_run_id = v_src.id)
    ), 20000);
    v_id := private.request_agent_run_as(v_by, v_src.agent_id, p_legal_case_id, v_text,
      jsonb_build_object('segunda_rodada', 'true', 'agent_proposal_id', v_prop::text, 'origem_run_id', v_src.id::text), 'EXECUTE');
    update public.agent_runs set idempotency_key = md5('segunda-rodada:' || coalesce(v_prop, v_src.id)::text)::uuid where id = v_id;
    return query select 'agent_runs'::text, v_id;

  when 'OTHER' then
    -- Sem efeito automático: aprovado, vira providência da equipe.
    return;

  else
    raise exception 'Tipo de proposta sem aplicador: %', p_type;
  end case;
end
$$;


-- As duas funções mantêm as permissões que já tinham (040/059 e 018/063):
-- create or replace não mexe nelas.
