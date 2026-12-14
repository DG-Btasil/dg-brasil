-- 098 · Só Direito Bancário, e o caso de parceiro começa só com o HISCON
--
-- Por quê (14/12/2026)
--   A Vigia processou os 26 casos de parceiro que a 097 mandou à fila e nenhum
--   virou análise:
--     · os casos estavam em "Direito Civil" (o cadastro perguntava a área e
--       oferecia oito); executor_start_case_analysis (081) só abre a análise do
--       modelo ativo DA ÁREA DO CASO, e a Análise Bancária (Clara) é de Direito
--       Bancário: "O agente clara-hiscon-dg não faz a análise de nenhum modelo
--       ativo da área deste caso";
--     · o orquestrador, em OBSERVAÇÕES, pedia identidade e comprovante de
--       residência logo no caso novo, antes de alguém decidir se cabe ação.
--
-- Decisão do usuário (14/12/2026): o escritório só faz Direito Bancário. Tirar
-- a escolha de área do cadastro e deixar sempre Direito Bancário. O parceiro
-- manda primeiro só o HISCON; o agente lê e diz se cabe; o advogado decide em
-- Revisões; só então o parceiro recebe a lista do resto dos documentos (088).
--
--   1. Áreas: só BANKING fica ativa. As outras continuam no catálogo
--      (desativadas), para nada que aponta para elas quebrar.
--   2. Casos: todo caso (não excluído) de outra área passa para Direito
--      Bancário. O tipo do caso passa para o tipo bancário de mesmo código, se
--      houver; senão fica vazio. Cada mudança fica na atividade do caso
--      (CASE_AREA_MOVED, com a área anterior).
--   3. Análise Bancária: identidade e comprovante de residência deixam de ser
--      OBRIGATÓRIOS (continuam na lista, como recomendados). O HISCON basta
--      para começar; o resto vem do parceiro depois do "cabe ação?" (088).
--   4. CASO NOVO (081): o pedido ao orquestrador diz, para caso de parceiro,
--      que o primeiro passo é só a análise do extrato e que não se pede outro
--      documento agora.
--   5. Os casos de parceiro que já passaram pelo orquestrador e ficaram sem
--      análise (os da rodada de 14/12) vão direto para a Análise Bancária,
--      em nome de quem pediu o trabalho do orquestrador (ou do advogado do
--      caso, ou do advogado padrão do parceiro, 097), uma vez só por caso.
--
-- 001–097 não são alteradas (private.case_intake_request é redefinida a partir
-- da 081). Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. áreas ═══════════════════════════════════

update public.legal_areas set active = true  where code = 'BANKING' and not active;
update public.legal_areas set active = false where code <> 'BANKING' and active;

-- ═════════════════════════════ 2. casos de outra área ═════════════════════

do $$
declare
  v_banking uuid := (select a.id from public.legal_areas a where a.code = 'BANKING');
  r         record;
begin
  if v_banking is null then
    return;
  end if;
  for r in
    select c.id, c.legal_area_id, a.code as area_code, c.case_type_id, t.code as type_code,
           (select bt.id from public.case_types bt where bt.legal_area_id = v_banking and bt.code = t.code) as banking_type
    from public.legal_cases c
    join public.legal_areas a on a.id = c.legal_area_id
    left join public.case_types t on t.id = c.case_type_id
    where c.legal_area_id <> v_banking and c.deleted_at is null
  loop
    update public.legal_cases
       set legal_area_id = v_banking, case_type_id = r.banking_type
     where id = r.id;
    perform private.record_audit_event('CASE_AREA_MOVED', 'legal_cases', r.id,
      jsonb_build_object('from_area', r.area_code, 'to_area', 'BANKING',
                         'from_case_type', r.type_code, 'case_type_kept', r.banking_type is not null,
                         'reason', 'O escritório só atua em Direito Bancário (098).'));
  end loop;
end
$$;

-- ═════════════════════════════ 3. só o HISCON é obrigatório ═══════════════

update public.analysis_template_requirements q
   set required = false
  from public.analysis_templates t
  join public.legal_areas a on a.id = t.legal_area_id and a.code = 'BANKING'
 where q.analysis_template_id = t.id
   and t.name = 'Análise Bancária'
   and q.document_category in ('IDENTIFICATION', 'ADDRESS_PROOF')
   and q.required;

-- ═════════════════════════════ 4. o pedido do CASO NOVO ═══════════════════

-- Igual à 081, com um parágrafo a mais para caso de parceiro.
create or replace function private.case_intake_request(p_legal_case_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select left(concat_ws(E'\n\n',
    'CASO NOVO (DG Brasil)',
    'O caso acabou de receber documento e ainda não tem análise. Decida qual agente do kit começa (análise do extrato, inicial, kit do cliente) ou se não cabe processo agora, e por quê.',
    case when c.partner_organization_id is not null then
      'CASO DE PARCEIRO: o parceiro manda primeiro SÓ o HISCON (ou o HISCREN). O primeiro passo é a análise do extrato (ANÁLISE: clara-hiscon-dg), que vai para Revisões; o advogado decide se cabe ação e, cabendo, o DG Brasil pede ao parceiro o resto dos documentos. NÃO peça identidade, comprovante de residência nem outro documento agora. O tipo cadastrado pode estar errado (ex.: o HISCON marcado como identidade): decida pelo conteúdo do arquivo e pelo nome dele.'
    end,
    'Caso: ' || c.title
      || E'\n' || 'Área: ' || coalesce(a.name, 'não informada')
      || E'\n' || 'Origem: ' || coalesce(o.name, 'não informada')
      || E'\n' || 'Situação: ' || c.status,
    case when nullif(btrim(coalesce(c.summary, '')), '') is not null
         then 'Resumo do caso:' || E'\n' || left(btrim(c.summary), 3000) end,
    'Documentos do caso:' || E'\n' || coalesce((
      select string_agg('- ' || d.title || ' (' || d.category::text
                          || coalesce(', ' || nullif(v.original_filename, ''), '') || ')', E'\n' order by d.created_at)
      from public.case_documents cd
      join public.documents d on d.id = cd.document_id and d.deleted_at is null and d.status = 'ACTIVE'
      left join lateral (select dv.original_filename from public.document_versions dv
                          where dv.document_id = d.id order by dv.version_number desc limit 1) v on true
      where cd.legal_case_id = c.id), '- (nenhum)'),
    'Ao terminar: o que for produzido vai para revisão humana; nada é protocolado nem enviado sem aprovação.'
  ), 20000)
  from public.legal_cases c
  left join public.legal_areas a on a.id = c.legal_area_id
  left join public.organizations o on o.id = c.origin_organization_id
  where c.id = p_legal_case_id
$$;

-- ═════════════════════════════ 5. os casos que travaram ═══════════════════

do $$
declare
  v_template record;
  r          record;
  v_actor    uuid;
  v_key      uuid;
  v_new      uuid;
  v_id       uuid;
begin
  select t.id, t.name, t.primary_agent_id into v_template
  from public.analysis_templates t
  join public.legal_areas a on a.id = t.legal_area_id and a.code = 'BANKING'
  join public.agents ag on ag.id = t.primary_agent_id and ag.status = 'ACTIVE' and ag.deleted_at is null
  where t.active and t.name = 'Análise Bancária'
  limit 1;
  if v_template.id is null then
    return;
  end if;

  for r in
    select c.id, c.assigned_lawyer_id, o.requested_by
    from public.legal_cases c
    join public.agent_runs o on o.idempotency_key = md5('caso-novo:' || c.id::text)::uuid
    where c.deleted_at is null
      and c.partner_organization_id is not null
      and c.status not in ('DRAFT', 'REJECTED', 'CLOSED', 'ARCHIVED')
      and o.status in ('COMPLETED', 'FAILED', 'CANCELLED')
      and not exists (select 1 from public.legal_analyses a where a.legal_case_id = c.id)
      and private.case_has_own_document(c.id)
    order by c.created_at
  loop
    v_key := md5('098-analise-do-hiscon:' || r.id::text)::uuid;
    continue when exists (select 1 from public.agent_runs x where x.idempotency_key = v_key);

    select u into v_actor
    from unnest(array[r.requested_by, r.assigned_lawyer_id, private.case_partner_default_lawyer(r.id)]) with ordinality t(u, n)
    where u is not null and private.can_request_case_intake(u)
    order by n limit 1;
    continue when v_actor is null;

    v_new := private.request_agent_run(v_template.primary_agent_id, r.id, null,
      'Análise do HISCON do caso de parceiro (reenvio da 098: a análise tinha sido recusada porque o caso estava em outra área). ' ||
      'Analisar o extrato que está nos documentos do caso, cobrindo todos os benefícios que ele mostrar. ' ||
      'O tipo cadastrado do documento pode estar errado (o HISCON foi marcado como identidade): confira pelo conteúdo.',
      jsonb_build_object('reenvio_098', 'true'), 'EXECUTE', v_actor);
    update public.agent_runs set idempotency_key = v_key where id = v_new;
    v_id := gen_random_uuid();
    insert into public.legal_analyses
      (id, legal_case_id, analysis_template_id, status, field_values, agent_run_id, started_by, started_at)
    values (v_id, r.id, v_template.id, 'QUEUED', '{}', v_new, v_actor, now());
    perform private.record_audit_event('CASE_ANALYSIS_RESENT', 'legal_cases', r.id,
      jsonb_build_object('analysis_id', v_id, 'agent_run_id', v_new, 'template', v_template.name, 'requested_by', v_actor));
  end loop;
end
$$;
