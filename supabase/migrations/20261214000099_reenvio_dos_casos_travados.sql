-- 099 · Reenvio dos casos de parceiro travados (correção da 098, parte 5)
--
-- Por quê (14/12/2026)
--   A 098 mudou a área dos casos (28 na produção), mas não reenviou nenhum à
--   Análise Bancária: ela só pegava o trabalho do orquestrador ENCERRADO
--   (COMPLETED, FAILED, CANCELLED). Na produção, os 27 trabalhos estão em
--   WAITING_HUMAN: a Vigia deixou propostas em Revisões e "concluir_trabalho"
--   põe o trabalho esperando a decisão humana.
--
--   Agora o reenvio também pega WAITING_HUMAN. O resto é igual à 098: caso de
--   parceiro, não excluído, fora de rascunho/recusado/encerrado/arquivado, sem
--   análise e com documento próprio; vai à Análise Bancária em nome de quem
--   pediu o orquestrador (ou do advogado do caso, ou do advogado padrão do
--   parceiro), uma vez só por caso (mesma chave da 098). As propostas da Vigia
--   continuam em Revisões, para o advogado rejeitar.
--
-- 001–098 não são alteradas. Rodar de novo não duplica.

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
      and o.status in ('WAITING_HUMAN', 'COMPLETED', 'FAILED', 'CANCELLED')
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
      'Análise do HISCON do caso de parceiro (reenvio da 098/099: a análise tinha sido recusada porque o caso estava em outra área). ' ||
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
