-- 101 · Propostas do "CASO NOVO" superadas pela análise entregue
--
-- Por quê (14/12/2026)
--   Quando um caso de parceiro volta à análise por outro caminho (reenvio da
--   098/099, alguém clicou em "Iniciar análise", o orquestrador de novo), as
--   propostas que o orquestrador deixou no "CASO NOVO" ficam em Revisões sem
--   sentido ("pedir identidade", "recusada por Direito Civil"...) e a fila
--   incha. O Miguel pediu que elas saiam sozinhas.
--
-- O que faz
--   1. Quando o RESULTADO de uma análise chega (legal_analysis_results), as
--      propostas AINDA PENDENTES do trabalho "CASO NOVO" do mesmo caso saem da
--      fila: revisão e proposta ficam REJEITADAS, com o motivo na auditoria
--      (REVIEW_SUPERSEDED). Nenhuma decisão é registrada em nome de pessoa
--      (review_decisions fica intacta) e ninguém recebe aviso de "revisão
--      rejeitada". O trabalho do orquestrador que não tiver mais nada pendente
--      é concluído.
--   2. Fica de fora, e continua esperando o advogado:
--      · o "CASO NOVO" que PEDIU esta análise (o fluxo normal da 081: o
--        alerta que acompanha a decisão do orquestrador continua valendo);
--      · trabalho do orquestrador que não é "CASO NOVO" (tarefa de processo,
--        prazos, análise aprovada);
--      · trabalho ainda na fila ou rodando, ou mais novo que a análise;
--      · análises e documentos (só propostas saem).
--   3. Uma passada agora, para os casos que já têm análise entregue.
--
-- 001–100 não são alteradas. Rodar de novo não muda nada.

-- ═════════════════════════════ 1. arquivar as superadas ═══════════════════

create or replace function private.supersede_case_intake_proposals(p_result_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res  record;
  v_rv   record;
  v_runs uuid[] := '{}';
  v_run  uuid;
  v_keep text := coalesce(current_setting('dg.agent_run_id', true), '');
  v_n    integer := 0;
begin
  select x.id, x.legal_case_id, x.legal_analysis_id, x.agent_run_id,
         r.created_at as run_created_at, r.idempotency_key as run_key, a.analysis_template_id
    into v_res
  from public.legal_analysis_results x
  join public.agent_runs r on r.id = x.agent_run_id
  join public.legal_analyses a on a.id = x.legal_analysis_id
  where x.id = p_result_id;
  if v_res.id is null then
    return 0;
  end if;

  for v_rv in
    select rv.id, rv.agent_proposal_id, o.id as run_id
    from public.agent_runs o
    join public.agent_proposals p on p.agent_run_id = o.id and p.status = 'PENDING'
    join public.reviews rv on rv.agent_proposal_id = p.id and rv.status in ('PENDING', 'REOPENED')
    where o.legal_case_id = v_res.legal_case_id
      and o.idempotency_key = md5('caso-novo:' || v_res.legal_case_id::text)::uuid
      and o.id <> v_res.agent_run_id
      and o.status in ('WAITING_HUMAN', 'COMPLETED', 'FAILED', 'CANCELLED')
      and o.created_at < v_res.run_created_at
      -- O "CASO NOVO" que pediu esta análise (porta da análise, 081) fica.
      and v_res.run_key is distinct from
          md5('orquestrador-analise:' || o.id::text || ':' || v_res.analysis_template_id::text)::uuid
    order by rv.created_at, rv.id
    for update of rv
  loop
    perform set_config('dg.review_superseded', v_rv.id::text, true);
    perform set_config('dg.review_decision_review_id', v_rv.id::text, true);
    update public.reviews set status = 'REJECTED', decided_at = now() where id = v_rv.id;
    perform set_config('dg.review_decision_review_id', '', true);
    perform set_config('dg.review_superseded', '', true);
    update public.agent_proposals set status = 'REJECTED' where id = v_rv.agent_proposal_id and status = 'PENDING';
    perform private.record_audit_event('REVIEW_SUPERSEDED', 'reviews', v_rv.id, jsonb_build_object(
      'reason', 'O caso recebeu análise nova: a proposta do CASO NOVO ficou superada.',
      'legal_case_id', v_res.legal_case_id,
      'analysis_id', v_res.legal_analysis_id,
      'agent_run_id', v_res.agent_run_id,
      'superseded_run_id', v_rv.run_id));
    if not v_rv.run_id = any (v_runs) then
      v_runs := v_runs || v_rv.run_id;
    end if;
    v_n := v_n + 1;
  end loop;

  -- O trabalho do orquestrador sem mais nada pendente é concluído. A função
  -- da 039 declara a execução na transação: depois, volta a de quem chamou.
  foreach v_run in array v_runs loop
    perform private.worker_close_run_if_decided(v_run);
  end loop;
  perform set_config('dg.agent_run_id', v_keep, true);
  return v_n;
end
$$;

create or replace function private.legal_analysis_results_supersede()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.supersede_case_intake_proposals(new.id);
  return null;
exception when others then
  -- A entrega da análise nunca falha por causa da limpeza da fila.
  raise warning 'Propostas superadas do caso % não saíram da fila: %', new.legal_case_id, sqlerrm;
  return null;
end
$$;

drop trigger if exists legal_analysis_results_supersede on public.legal_analysis_results;
create trigger legal_analysis_results_supersede
  after insert on public.legal_analysis_results
  for each row execute function private.legal_analysis_results_supersede();

-- ═════════════════════════════ 2. sem aviso de "revisão rejeitada" ════════
-- Igual à 067, mais a exceção: revisão arquivada por superada não avisa ninguém.

create or replace function private.notify_reviews()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject text;
  v_owner   uuid;
  v_agent   text;
begin
  v_subject := coalesce(
    (select 'Análise: ' || t.name from public.legal_analyses a join public.analysis_templates t on t.id = a.analysis_template_id where a.id = new.legal_analysis_id),
    (select 'Documento: ' || d.title || ' (v' || v.version_number || ')' from public.document_versions v join public.documents d on d.id = v.document_id where v.id = new.document_version_id),
    'Proposta do agente');

  -- Atribuída (na criação ou depois).
  if new.assigned_reviewer_id is not null
     and (tg_op = 'INSERT' or new.assigned_reviewer_id is distinct from old.assigned_reviewer_id)
     and new.status in ('PENDING', 'REOPENED') then
    if tg_op = 'INSERT' and new.agent_run_id is not null and new.priority <> 'URGENT' then
      select a.name into v_agent
      from public.agent_runs r join public.agents a on a.id = r.agent_id where r.id = new.agent_run_id;
      perform private.notify(new.assigned_reviewer_id, 'REVIEW_ASSIGNED', 'Revisões atribuídas a você',
                             coalesce(v_agent, 'Agente') || ': novo trabalho para revisar', 'INFO',
                             'review-assigned-run:' || new.agent_run_id || ':' || new.assigned_reviewer_id,
                             new.legal_case_id, new.legal_process_id, null, 'review', new.id);
    else
      perform private.notify(new.assigned_reviewer_id, 'REVIEW_ASSIGNED', 'Revisão atribuída a você', v_subject,
                             case when new.priority = 'URGENT' then 'URGENT' else 'INFO' end,
                             'review-assigned:' || new.id || ':' || new.assigned_reviewer_id, new.legal_case_id, new.legal_process_id, null, 'review', new.id);
    end if;
  end if;

  -- Decidida: avisa quem pediu o material revisado (menos a superada, 101).
  if tg_op = 'UPDATE' and new.status is distinct from old.status and new.status in ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED')
     and coalesce(current_setting('dg.review_superseded', true), '') <> new.id::text then
    v_owner := coalesce(
      (select a.started_by from public.legal_analyses a where a.id = new.legal_analysis_id),
      (select v.created_by from public.document_versions v where v.id = new.document_version_id),
      (select r.requested_by from public.agent_proposals p join public.agent_runs r on r.id = p.agent_run_id where p.id = new.agent_proposal_id));
    perform private.notify(v_owner, 'REVIEW_DECIDED',
                           case new.status when 'APPROVED' then 'Revisão aprovada' when 'REJECTED' then 'Revisão rejeitada' else 'Alterações pedidas na revisão' end,
                           v_subject, case when new.status = 'APPROVED' then 'INFO' else 'WARNING' end,
                           'review-decided:' || new.id || ':' || new.status || ':' || coalesce(new.decided_at::text, ''),
                           new.legal_case_id, new.legal_process_id, null, 'review', new.id);
  end if;
  return null;
end
$$;

-- ═════════════════════════════ 3. passada única ═══════════════════════════
-- Casos que já têm análise entregue: vale o resultado mais recente de cada um.

do $$
declare
  r   record;
  v_n integer := 0;
begin
  for r in
    select distinct on (x.legal_case_id) x.id
    from public.legal_analysis_results x
    order by x.legal_case_id, x.created_at desc, x.id
  loop
    v_n := v_n + private.supersede_case_intake_proposals(r.id);
  end loop;
  if v_n > 0 then
    raise notice '101: % proposta(s) do CASO NOVO saíram da fila (superadas pela análise)', v_n;
  end if;
end
$$;

-- ═════════════════════════════ 4. permissões ══════════════════════════════

revoke all on function private.supersede_case_intake_proposals(uuid) from public, anon, authenticated, service_role;
revoke all on function private.legal_analysis_results_supersede() from public, anon, authenticated, service_role;
revoke all on function private.notify_reviews() from public, anon, authenticated, service_role;
