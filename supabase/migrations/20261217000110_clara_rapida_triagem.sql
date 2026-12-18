-- 110 · Clara rápida: a triagem do HISCON decide o "cabe ação?"
--
-- Por quê (17/12/2026)
--   A 106/107 decidiam o "cabe ação?" pela conta do dano material da Clara
--   completa (piso de R$ 500 por ação). O escritório tirou essa regra e voltou
--   ao fluxo que usa fora do DG Brasil:
--     1. o parceiro manda o HISCON;
--     2. a Clara rápida (agente clara-rapida-dg) faz a triagem: basta UMA tese
--        para caber ação (ordem D, Caixa, E, A, B, C, G/H, F; para na primeira);
--     3. cabendo, o parceiro recebe a lista de documentos (088);
--     4. com os documentos, a Clara completa (clara-hiscon-dg) faz a análise
--        inteira (o roteiro);
--     5. aprovada essa análise, o orquestrador chama o Lucas (kit) e a Alice,
--        que decide pelas regras dela quais processos entram.
--   Caso do escritório também passa pela Clara rápida (o orquestrador pede).
--   Decisão do dono do sistema com a dona do escritório.
--
-- O que muda
--   · cadastra o agente clara-rapida-dg e o modelo "Triagem do HISCON (Clara
--     rápida)" na área bancária (o orquestrador pede a triagem pelo bloco
--     ANÁLISE, como já pede a Clara completa);
--   · o conector entrega a triagem junto da análise (result.triagem, 1.8.0);
--   · "cabe ação?" automático (interruptor da 107, continua DESLIGADO): só
--     decide sozinho o CABE (tese achada com extrato válido). Sem tese ou com
--     extrato inválido, fica para o advogado, que vê a triagem pronta;
--   · a conta do dano material deixa de decidir (as funções da 106/107 ficam,
--     sem uso pela decisão);
--   · caso de parceiro: aprovar a análise COMPLETA depois dos documentos chama
--     o orquestrador (antes, só o envio dos documentos chamava);
--   · os textos para o orquestrador dizem se foi a triagem ou a completa.
--
-- 001–109 não são alteradas (funções da 081, 088 e 107 redefinidas aqui).
-- Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. agente e modelo ══════════════════════════

do $$
declare
  v_id      uuid;
  v_version uuid;
  v_tpl     uuid;
begin
  select a.id into v_id from public.agents a where a.slug = 'clara-rapida-dg';
  if v_id is null then
    v_id := gen_random_uuid();
    insert into public.agents (id, slug, name, description, purpose, status)
    values (v_id, 'clara-rapida-dg', 'Clara rápida · Triagem do HISCON',
            'Triagem do extrato HISCON: diz se cabe ação pela primeira tese que couber (ordem D, Caixa, E, A, B, C, G/H, F) e grava o resultado em TRIAGEM_HISCON_*.json.',
            'Primeiro passo da esteira bancária: dizer se cabe ação antes de pedir os documentos.',
            'DRAFT');
    insert into public.agent_versions (agent_id, instructions, configuration)
    values (v_id, concat_ws(E'\n',
              'Como entregar no DG Brasil:',
              '- Trabalhe na pasta do cliente que a sessão informar. Nome do cliente: DADOS DO CADASTRO.txt.',
              '- Leia o HISCON e diga se cabe ação pela primeira tese que couber. Não faça a análise completa, não calcule dano e não escreva peça.',
              '- Grave só TRIAGEM_HISCON_<NOME>_<AAAA-MM-DD>.json na pasta do cliente. O DG Brasil decide o "cabe ação?" com ele.',
              '- Não pergunte e não espere resposta. Nunca escreva ao cliente: tudo passa por um advogado, em Revisões.'),
            jsonb_build_object('local_agent', 'clara-rapida-dg'))
    returning id into v_version;
    update public.agents set current_version_id = v_version, status = 'ACTIVE' where id = v_id;
  end if;

  insert into public.analysis_templates (legal_area_id, name, description, primary_agent_id)
  select a.id, 'Triagem do HISCON (Clara rápida)',
         'Diz se cabe ação pelo extrato HISCON (basta uma tese). Cabendo, o parceiro recebe a lista de documentos; depois vem a Análise Bancária completa.',
         v_id
    from public.legal_areas a where a.code = 'BANKING'
  on conflict (legal_area_id, name) do nothing;

  select t.id into v_tpl from public.analysis_templates t
    join public.legal_areas a on a.id = t.legal_area_id and a.code = 'BANKING'
   where t.name = 'Triagem do HISCON (Clara rápida)';
  update public.analysis_templates set primary_agent_id = v_id where id = v_tpl and primary_agent_id is null;
  insert into public.analysis_template_requirements (analysis_template_id, document_category, label, required, sort_order)
  values (v_tpl, 'BENEFIT_STATEMENT', 'Extrato de empréstimos (HISCON)', true, 10)
  on conflict (analysis_template_id, document_category, label) do nothing;
end
$$;

-- A revisão é da triagem (o modelo cujo agente é a Clara rápida)?
create or replace function private.review_is_triage(p_review_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.reviews r
      join public.legal_analyses a on a.id = r.legal_analysis_id
      join public.analysis_templates t on t.id = a.analysis_template_id
      join public.agents g on g.id = t.primary_agent_id
     where r.id = p_review_id and g.slug = 'clara-rapida-dg')
$$;

-- ═════════════════════════════ 2. a triagem ════════════════════════════════

-- result.triagem (o conector anexa o TRIAGEM_HISCON_*.json); fora do formato, null.
create or replace function private.triage_from_result(p_result jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_t jsonb := p_result -> 'triagem';
  v_a jsonb;
begin
  if v_t is null or jsonb_typeof(v_t) <> 'object'
     or v_t ->> 'versao' is distinct from '1'
     or jsonb_typeof(v_t -> 'extrato_valido') is distinct from 'boolean'
     or jsonb_typeof(v_t -> 'acoes') is distinct from 'array'
     or jsonb_array_length(v_t -> 'acoes') > 1 then
    return null;
  end if;
  v_a := v_t -> 'acoes' -> 0;
  if v_a is not null and (jsonb_typeof(v_a) <> 'object' or nullif(btrim(coalesce(v_a ->> 'bloco', '')), '') is null) then
    return null;
  end if;
  return v_t;
end
$$;

-- A triagem em texto: {valid, viable, thesis, actions_text, internal_note}.
create or replace function private.triage_plan(p_triage jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_valid  boolean := coalesce((p_triage ->> 'extrato_valido')::boolean, false);
  v_a      jsonb := p_triage -> 'acoes' -> 0;
  v_thesis text;
begin
  if v_a is not null then
    v_thesis := left(concat_ws(' · ', 'Bloco ' || btrim(v_a ->> 'bloco'), nullif(btrim(coalesce(v_a ->> 'banco', '')), ''),
      nullif(btrim(coalesce(v_a ->> 'ano', '')), ''),
      case when jsonb_array_length(coalesce(v_a -> 'contratos', '[]')) > 0 then 'contrato(s) ' || (
        select string_agg(c, ', ') from jsonb_array_elements_text(v_a -> 'contratos') c) end,
      nullif(btrim(coalesce(v_a ->> 'observacao', '')), '')), 1000);
  end if;
  return jsonb_build_object(
    'valid', v_valid,
    'viable', v_valid and v_a is not null,
    'thesis', v_thesis,
    'actions_text', case when v_valid and v_a is not null then concat_ws(E'\n',
      'Triagem da Clara rápida (regra do escritório de 17/12/2026: basta uma tese para caber ação).',
      'Tese achada: ' || v_thesis || '.',
      'As ações que seguem saem da análise completa (Clara), feita com os documentos do parceiro, pelas regras da Alice.') end,
    'internal_note', case
      when not v_valid then 'Triagem da Clara rápida: extrato inválido (' || coalesce(p_triage ->> 'motivo_invalido', 'sem motivo') || ').'
      when v_a is null then 'Triagem da Clara rápida: nenhuma tese coube (' || coalesce(p_triage ->> 'contratos_lidos', '?') || ' contrato(s) lido(s)'
        || case when coalesce((p_triage ->> 'tem_encerrados_ou_excluidos')::boolean, true) then '' else '; o extrato não mostra encerrados nem excluídos: pedir o completo' end
        || ').' end);
end
$$;

-- A triagem mais recente do caso, para o advogado conferir e confirmar.
create or replace function private.get_case_viability_suggestion(p_legal_case_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_res record;
  v_t   jsonb;
begin
  perform private.judicial_require_internal(false);
  select x.id, x.result, x.created_at into v_res
    from public.legal_analysis_results x
    join public.legal_cases c on c.id = x.legal_case_id and c.deleted_at is null
   where x.legal_case_id = p_legal_case_id and x.result ? 'triagem'
   order by x.created_at desc
   limit 1;
  if v_res.id is null then
    return jsonb_build_object('available', false, 'reason', case when exists (
      select 1 from public.legal_analysis_results x where x.legal_case_id = p_legal_case_id) then 'NO_DATA' else 'NO_ANALYSIS' end);
  end if;
  v_t := private.triage_from_result(v_res.result);
  if v_t is null then
    return jsonb_build_object('available', false, 'reason', 'FORMAT', 'result_id', v_res.id);
  end if;
  return private.triage_plan(v_t) || jsonb_build_object(
    'available', true, 'result_id', v_res.id, 'delivered_at', v_res.created_at,
    'invalid_reason', v_t -> 'motivo_invalido',
    'has_closed_contracts', v_t -> 'tem_encerrados_ou_excluidos',
    'alerts', coalesce(v_t -> 'alertas', '[]'),
    'automatic', coalesce((select s.viability_auto from public.process_task_settings s where s.id), false));
end
$$;

create or replace function public.get_case_viability_suggestion(p_legal_case_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_case_viability_suggestion(p_legal_case_id) $$;

-- ═════════════════════════════ 3. a decisão automática ═════════════════════

-- Como a da 107, pela triagem: só o CABE é decidido sem pessoa.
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
  v_t       jsonb;
  v_plan    jsonb;
  v_lawyer  uuid;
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
  if not coalesce((select s.viability_auto from public.process_task_settings s where s.id), false) then
    return 'SKIP_DISABLED';
  end if;

  select x.id, x.result, x.agent_run_id into v_res
    from public.legal_analysis_results x where x.id = v_rev.legal_analysis_result_id;
  v_t := private.triage_from_result(v_res.result);
  if v_t is null then
    if v_res.result ? 'triagem' then
      perform private.record_audit_event('CASE_VIABILITY_AUTO_SKIPPED', 'legal_cases', v_case.id,
        jsonb_build_object('review_id', v_rev.id, 'reason', 'FORMAT'));
    end if;
    return 'SKIP_NO_DATA';
  end if;
  v_plan := private.triage_plan(v_t);

  -- Sem tese ou extrato inválido: o advogado decide (a triagem fica pronta para ele).
  if not (v_plan ->> 'valid')::boolean then
    v_why := 'INVALID';
  elsif not (v_plan ->> 'viable')::boolean then
    v_why := 'NOT_VIABLE';
  elsif v_case.status in ('DRAFT', 'IN_PROGRESS') or not private.case_status_transition_allowed(v_case.status, 'ACCEPTED') then
    v_why := 'STATUS';
  elsif exists (select 1 from public.partner_requests q
                where q.legal_case_id = v_case.id and q.purpose = 'CASE_DOCUMENTS' and q.status in ('OPEN', 'ANSWERED')) then
    v_why := 'DOCUMENTS_OPEN';
  else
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
      jsonb_build_object('review_id', v_rev.id, 'reason', v_why, 'viable', (v_plan ->> 'viable')::boolean, 'rule', 'TRIAGE'));
    return 'SKIP_' || v_why;
  end if;

  -- 1. A revisão da triagem é aprovada sem pessoa (como na 107).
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

  -- 2. CABE, como a decisão manual da 088, sem quem decidiu.
  v_missing := private.client_missing_fields(v_case.client_id);
  update public.legal_cases
     set status = 'ACCEPTED',
         assigned_lawyer_id = coalesce(assigned_lawyer_id, v_lawyer),
         viability = 'VIABLE', viability_actions = left(v_plan ->> 'actions_text', 4000),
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

  perform private.record_audit_event('CASE_VIABILITY_DECIDED', 'legal_cases', v_case.id,
    jsonb_build_object('viable', true, 'automatic', true, 'rule', 'TRIAGE', 'review_id', v_rev.id,
                       'thesis', v_plan ->> 'thesis', 'partner_request_id', v_request, 'lawyer_id', v_lawyer));
  return 'VIABLE';
end
$$;

-- ═════════════════════════════ 4. DG Brasil → Automações ═══════════════════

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
    -- Triagens com tese esperando decisão: ligar decide estas na hora.
    'waiting', (
      select count(*) from public.reviews r
        join public.legal_cases c on c.id = r.legal_case_id
        join public.legal_analysis_results x on x.id = r.legal_analysis_result_id
       where r.status in ('PENDING', 'REOPENED') and c.partner_organization_id is not null
         and c.viability is null and c.deleted_at is null and x.result ? 'triagem'
         and coalesce((private.triage_plan(private.triage_from_result(x.result)) ->> 'viable')::boolean, false)));
end
$$;

create or replace function public.get_automation_settings()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_automation_settings() $$;

-- Só ADMIN. Ao ligar, as triagens com tese que já esperam são decididas na hora.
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
         and c.viability is null and c.deleted_at is null and x.result ? 'triagem'
       order by r.created_at
    loop
      begin
        v_out := private.auto_case_viability(v_rev);
        if v_out = 'VIABLE' then v_decided := v_decided + 1; end if;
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

-- ═════════════════════════════ 5. o que vai para o orquestrador ════════════

-- Igual à 081, dizendo se foi a triagem (próximo passo: a análise completa) ou a completa.
create or replace function private.analysis_approved_request(p_review_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select left(concat_ws(E'\n\n',
    'ANÁLISE APROVADA (DG Brasil)',
    case when private.review_is_triage(r.id)
      then 'Um advogado aprovou em Revisões a análise "' || t.name || '" deste caso (a triagem do HISCON, não a análise completa). '
        || 'Com tese achada, o próximo passo é a análise completa (clara-hiscon-dg); sem tese ou com extrato inválido, não cabe processo agora. Não chame a Alice nem o Lucas a partir da triagem.'
      else 'Um advogado aprovou em Revisões a análise "' || t.name || '" deste caso. Decida os próximos agentes do kit (kit do cliente, iniciais, revisional, produto agregado) ou se não cabe processo, e por quê. A análise completa (roteiro) está na pasta do cliente.' end,
    'Caso: ' || c.title,
    'Resumo da análise aprovada:' || E'\n' || left(coalesce(nullif(btrim(res.summary), ''), '(sem resumo)'), 6000),
    (select 'Recado do advogado na aprovação:' || E'\n' || left(btrim(d.notes), 2000)
       from public.review_decisions d
      where d.review_id = r.id and d.decision = 'APPROVE' and nullif(btrim(coalesce(d.notes, '')), '') is not null
      order by d.created_at desc limit 1),
    'Decisão que só o advogado toma (como a segunda rodada de ações, "PODE GERAR") vale só se estiver escrita neste recado.',
    'Ao terminar: o que for produzido vai para revisão humana; nada é protocolado nem enviado sem aprovação.'
  ), 20000)
  from public.reviews r
  join public.legal_analyses a on a.id = r.legal_analysis_id
  join public.analysis_templates t on t.id = a.analysis_template_id
  join public.legal_cases c on c.id = r.legal_case_id
  left join public.legal_analysis_results res on res.id = r.legal_analysis_result_id
  where r.id = p_review_id
$$;

-- O que o parceiro mandou (088), em texto: decisão, kit do Lucas e a lista de arquivos.
create or replace function private.partner_documents_note(p_request_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select concat_ws(E'\n\n',
    'Recado do advogado (decisão de que cabe ação):' || E'\n'
      || 'Ações que seguem: ' || coalesce(c.viability_actions, '(não informado)') || E'\n'
      || case when not exists (
                select 1 from jsonb_array_elements(coalesce(q.checklist -> 'documents', '[]')) x
                where x ->> 'key' in ('POWER_OF_ATTORNEY', 'FEE_CONTRACT', 'HARDSHIP_DECLARATION'))
              then 'Gerar o kit do cliente (lucas-procuracao-dg): o parceiro colhe as assinaturas. Forma de pagamento do contrato: a do parceiro (30% no final).'
              else 'NÃO gerar o kit do cliente (Lucas): o parceiro já enviou procuração, contrato de honorários e declaração de hipossuficiência assinados. Só a inicial.' end,
    'Documentos recebidos do parceiro:' || E'\n' || coalesce((
      select string_agg('- ' || (x ->> 'label') || ': ' || coalesce((
               select string_agg(d.title, '; ' order by i.created_at)
               from public.partner_request_items i join public.documents d on d.id = i.document_id and d.deleted_at is null
               where i.partner_request_id = q.id and i.item_key = x ->> 'key'), '(sem arquivo)'), E'\n')
      from jsonb_array_elements(coalesce(q.checklist -> 'documents', '[]')) x), '(nenhum)'))
  from public.partner_requests q
  join public.legal_cases c on c.id = q.legal_case_id
  where q.id = p_request_id
$$;

-- ═════════════════════════════ 6. análise aprovada ════════════════════════

-- Igual à 088, com um caminho novo: caso de parceiro já decidido (CABE), com
-- os documentos enviados, e a análise aprovada é a COMPLETA (não a triagem):
-- chama o orquestrador, que segue para o kit e as iniciais.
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
  v_docs  uuid;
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
    if v_case.viability = 'VIABLE' and not private.review_is_triage(v_rev.id) then
      select q.id into v_docs from public.partner_requests q
       where q.legal_case_id = v_case.id and q.purpose = 'CASE_DOCUMENTS' and q.status in ('ANSWERED', 'RESOLVED')
       order by q.answered_at desc nulls last, q.created_at desc
       limit 1;
    end if;
    if v_docs is null then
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
      left(concat_ws(E'\n\n', private.analysis_approved_request(p_review_id),
        case when v_docs is not null then
          'DOCUMENTOS DO PARCEIRO JÁ RECEBIDOS: o advogado decidiu que cabe ação, o parceiro enviou os documentos e a análise completa foi aprovada. Agora é o kit (se o recado pedir) e a petição inicial, pelas ações do roteiro.' end,
        case when v_docs is not null then private.partner_documents_note(v_docs) end), 20000),
      jsonb_build_object('analise_aprovada', 'true',
                         'review_id', v_rev.id::text,
                         'legal_analysis_result_id', v_rev.legal_analysis_result_id::text)
        || case when v_docs is not null then jsonb_build_object('documentos_do_parceiro', 'true', 'partner_request_id', v_docs::text) else '{}' end,
      'EXECUTE', v_actor);
    update public.agent_runs set idempotency_key = v_key where id = v_run;
    perform private.record_audit_event('AUTO_SEQUENCE_QUEUED', 'legal_cases', v_rev.legal_case_id,
      jsonb_build_object('review_id', v_rev.id, 'legal_analysis_result_id', v_rev.legal_analysis_result_id,
                         'agent_id', v_agent, 'agent_run_id', v_run, 'orchestrator', true, 'partner_request_id', v_docs));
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

-- ═════════════════════════════ 7. documentos do parceiro ═══════════════════

-- Igual à 088. Muda o texto: se o que o advogado aprovou foi a triagem, agora é
-- a análise completa (clara-hiscon-dg), não a petição inicial.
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
  v_triage  boolean;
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
  v_triage := v_review is not null and private.review_is_triage(v_review);

  if v_review is not null and v_case.assigned_lawyer_id is not null
     and not exists (select 1 from public.agent_runs r where r.idempotency_key = v_key) then
    if v_agent is null then
      v_queued := case when v_triage then 0 else private.analysis_sequence_fixed(v_review) end;
    else
      v_text := left(concat_ws(E'\n\n',
        private.analysis_approved_request(v_review),
        case when v_triage
          then 'DOCUMENTOS DO PARCEIRO RECEBIDOS: a triagem achou tese, o advogado decidiu que cabe ação e o parceiro enviou os documentos e os dados do cliente pedidos. '
            || 'Agora é a ANÁLISE COMPLETA do HISCON (ANÁLISE: clara-hiscon-dg), com os documentos. O kit e a petição inicial vêm depois que um advogado aprovar essa análise.'
          else 'DOCUMENTOS DO PARCEIRO RECEBIDOS: o advogado decidiu que cabe ação e o parceiro enviou os documentos e os dados do cliente pedidos. Agora é a petição inicial.' end,
        private.partner_documents_note(v_q.id)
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
        v_queued := case when v_triage then 0 else private.analysis_sequence_fixed(v_review) end;
      end;
    end if;
  end if;

  perform private.record_audit_event('PARTNER_DOCUMENTS_SUBMITTED', 'partner_requests', v_q.id,
    jsonb_build_object('legal_case_id', v_case.id, 'agent_run_id', v_run, 'queued', v_queued, 'triage', v_triage));
  return jsonb_build_object('partner_request_id', v_q.id, 'agent_run_id', v_run, 'queued', v_queued);
end
$$;

-- ═════════════════════════════ 8. permissões ══════════════════════════════

revoke all on function private.review_is_triage(uuid) from public, anon, authenticated, service_role;
revoke all on function private.triage_from_result(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.triage_plan(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.partner_documents_note(uuid) from public, anon, authenticated, service_role;
revoke all on function private.auto_case_viability(uuid) from public, anon, authenticated, service_role;
revoke all on function private.analysis_approved_request(uuid) from public, anon, authenticated, service_role;
revoke all on function private.analysis_sequence_enqueue(uuid) from public, anon, authenticated, service_role;
revoke all on function private.get_case_viability_suggestion(uuid) from public, anon, authenticated, service_role;
revoke all on function public.get_case_viability_suggestion(uuid) from public, anon, authenticated, service_role;
revoke all on function private.get_automation_settings() from public, anon, authenticated, service_role;
revoke all on function public.get_automation_settings() from public, anon, authenticated, service_role;
revoke all on function private.save_automation_settings(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.save_automation_settings(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.submit_partner_documents(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.get_case_viability_suggestion(uuid) to authenticated;
grant execute on function public.get_case_viability_suggestion(uuid) to authenticated;
grant execute on function private.get_automation_settings() to authenticated;
grant execute on function public.get_automation_settings() to authenticated;
grant execute on function private.save_automation_settings(jsonb) to authenticated;
grant execute on function public.save_automation_settings(jsonb) to authenticated;
grant execute on function public.submit_partner_documents(uuid, text) to authenticated;
