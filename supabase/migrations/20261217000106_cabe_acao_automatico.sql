-- 106 · "Cabe ação?" automático pelo dano material
--
-- Por quê (17/12/2026)
--   Decisão da dona do escritório: no caso de parceiro, depois da análise do
--   HISCON (Clara), o "cabe ação?" (088) é só uma conta. O escritório firmou a
--   métrica: a ação com dano material de R$ 500,00 ou mais segue; o caso sem
--   nenhuma ação assim não tem viabilidade. Não precisa de revisão humana. A
--   regra é a mesma da petição inicial (piso de R$ 500,00 por ação da Alice).
--   É a terceira exceção ao "só a confirmação aplica" (README, "O contrato que
--   não se quebra"), registrada lá.
--
-- De onde vem o número
--   A Clara calcula o dano material de cada ação pelo mapa_consignado.py (o
--   mesmo cálculo da Alice: restituição dos últimos 5 anos, simples até
--   29/03/2021 e dobro depois) e grava DANO_MATERIAL_*.json na pasta do
--   cliente. O conector lê o arquivo e o anexa ao resultado da análise
--   (result.viabilidade). Nenhum agente escreve esses números à mão: o
--   conector descarta o que vier no analise.json.
--
-- O que faz (só caso de PARCEIRO, ainda sem decisão de viabilidade)
--   Quando a revisão do resultado da análise nasce e o resultado traz o
--   dano material no formato certo:
--     · a revisão da análise é aprovada sem pessoa (reviews.decided_automatically;
--       nenhuma decisão é registrada em nome de alguém) e a análise conclui;
--     · alguma ação com R$ 500,00 ou mais: CABE. O caso é aceito com o advogado
--       do caso, ou o advogado padrão do parceiro (097), ou quem pediu a análise;
--       as ações que seguem ficam em viability_actions; nasce a lista de
--       documentos ao parceiro (48 h), igual à decisão manual da 088;
--     · nenhuma: NÃO CABE. O caso é recusado com "Não tem viabilidade." (o que
--       o parceiro vê); o detalhe com os valores fica na nota interna.
--   legal_cases.viability_auto marca a decisão automática (decided_by vazio).
--
-- Fica com o advogado, como antes (aviso "cabe ação?" da 088)
--   · resultado sem o dano material ou fora do formato (conector antigo,
--     extrato ilegível, titular divergente);
--   · cabe ação mas não há advogado para seguir com o caso;
--   · não cabe e o caso já foi aceito (ACCEPTED não volta a REJECTED);
--   · caso em andamento, encerrado, recusado ou arquivado; lista de documentos
--     já aberta.
--
-- 001–105 não são alteradas (legal_cases e reviews ganham colunas por ALTER).
-- Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. colunas ═════════════════════════════════

alter table public.legal_cases
  add column if not exists viability_auto boolean not null default false;
comment on column public.legal_cases.viability_auto is
  'A decisão "cabe ação?" foi automática, pelo piso de dano material por ação (106). viability_decided_by fica vazio.';

alter table public.reviews
  add column if not exists decided_automatically boolean not null default false;
comment on column public.reviews.decided_automatically is
  'Aprovada sem pessoa, pela regra do dano material (106): não há decisão registrada em nome de alguém.';

-- ═════════════════════════════ 2. a regra ═════════════════════════════════

-- O piso por ação (decisão de 17/12/2026; o mesmo da Alice).
create or replace function private.viability_floor()
returns numeric
language sql
immutable
set search_path = ''
as $$
  select 500.00::numeric
$$;

-- As ações do bloco "viabilidade" do resultado, normalizadas:
-- [{nb, acao, bloco, banco, dano}]. Fora do formato: null (a decisão fica com
-- o advogado). O número do arquivo manda; "abaixo_piso" do arquivo é ignorado.
create or replace function private.viability_from_result(p_result jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v   jsonb := p_result -> 'viabilidade';
  b   jsonb;
  a   jsonb;
  v_out jsonb := '[]';
begin
  if v is null or jsonb_typeof(v) <> 'object' or (v ->> 'versao') is distinct from '1'
     or jsonb_typeof(v -> 'beneficios') is distinct from 'array'
     or jsonb_array_length(v -> 'beneficios') not between 1 and 10 then
    return null;
  end if;
  for b in select * from jsonb_array_elements(v -> 'beneficios') loop
    if jsonb_typeof(b) <> 'object' or jsonb_typeof(b -> 'acoes') is distinct from 'array'
       or jsonb_array_length(b -> 'acoes') > 200 then
      return null;
    end if;
    for a in select * from jsonb_array_elements(b -> 'acoes') loop
      if jsonb_typeof(a) <> 'object' or jsonb_typeof(a -> 'dano_material') is distinct from 'number'
         or (a ->> 'dano_material')::numeric < 0 or (a ->> 'dano_material')::numeric > 1000000000
         or nullif(btrim(coalesce(a ->> 'acao', '')), '') is null then
        return null;
      end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'nb', nullif(btrim(coalesce(b ->> 'nb', '')), ''),
        'acao', left(btrim(a ->> 'acao'), 40),
        'bloco', left(btrim(coalesce(a ->> 'bloco', '')), 20),
        'banco', left(btrim(coalesce(a ->> 'banco', '')), 200),
        'dano', round((a ->> 'dano_material')::numeric, 2)));
    end loop;
  end loop;
  return v_out;
end
$$;

-- "B-1 (Banco X): R$ 1.234,56; ...", com o benefício na frente quando há mais de um.
create or replace function private.viability_actions_text(p_acoes jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select string_agg(
           case when (select count(distinct coalesce(y ->> 'nb', '')) from jsonb_array_elements(p_acoes) y) > 1
                then coalesce(x ->> 'nb', 'benefício') || ' · ' else '' end
           || (x ->> 'acao') || coalesce(' (' || nullif(x ->> 'banco', '') || ')', '') || ': '
           || private.brl((x ->> 'dano')::numeric),
           '; ' order by n)
  from jsonb_array_elements(p_acoes) with ordinality t(x, n)
$$;

-- A decisão automática de UMA revisão de resultado de análise. Devolve o que
-- fez: VIABLE, NOT_VIABLE ou SKIP_<motivo> (nada mudou; fica com o advogado).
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

-- Gatilho: a revisão de um resultado de análise acabou de nascer. Última
-- barreira: nada aqui derruba a entrega da análise.
create or replace function private.reviews_auto_case_viability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_err text;
begin
  begin
    perform private.auto_case_viability(new.id);
  exception when others then
    get stacked diagnostics v_err = message_text;
    begin
      perform private.record_audit_event('CASE_VIABILITY_AUTO_SKIPPED', 'legal_cases', new.legal_case_id,
        jsonb_build_object('review_id', new.id, 'reason', 'ERROR', 'error', left(v_err, 500)));
    exception when others then
      raise warning '"Cabe ação?" automático da revisão % não rodou: %', new.id, v_err;
    end;
  end;
  return null;
end
$$;

-- O nome vem depois de reviews_notify (os gatilhos AFTER rodam em ordem alfabética):
-- o aviso de "revisão atribuída" já saiu quando este roda, e é apagado aqui.
drop trigger if exists reviews_viability_auto on public.reviews;
create trigger reviews_viability_auto
  after insert on public.reviews
  for each row
  when (new.legal_analysis_result_id is not null)
  execute function private.reviews_auto_case_viability();

-- ═════════════════════════════ 3. permissões ══════════════════════════════

revoke all on function private.viability_floor() from public, anon, authenticated, service_role;
revoke all on function private.viability_from_result(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.viability_actions_text(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.auto_case_viability(uuid) from public, anon, authenticated, service_role;
revoke all on function private.reviews_auto_case_viability() from public, anon, authenticated, service_role;
