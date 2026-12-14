-- 097 · Advogado padrão de cada parceiro
--
-- Por quê (14/12/2026)
--   Caso novo vai ao orquestrador (081) em nome de alguém da equipe: quem
--   anexou (se for ADMIN ou advogado), o advogado do caso ou quem criou o caso.
--   Caso enviado por PARCEIRO não tem nenhum dos três: o advogado só é definido
--   no "cabe ação?" (088), que vem DEPOIS da análise. Resultado na produção:
--   casos de parceiro parados em "aguardando análise", com um aviso só, no sino
--   dos ADMIN ("Caso novo sem advogado"), e nenhum trabalho na fila.
--
-- Decisão do usuário (14/12/2026): um advogado padrão POR PARCEIRO, escolhido
-- nas configurações do parceiro (Parceiros); tudo o que aquele parceiro enviar
-- sai em nome desse advogado. Os casos que já estão parados vão para a fila.
--
--   1. partner_office_settings.default_lawyer_id: o advogado padrão do parceiro
--      (ADMIN ou LAWYER ativo do escritório). Gravado por
--      save_partner_default_lawyer (só ADMIN). Vazio: como antes (o caso sem
--      advogado não vai e os ADMIN são avisados).
--   2. private.case_intake_enqueue (081) ganha o advogado padrão do parceiro do
--      caso como ÚLTIMA opção, depois de quem está logado, do advogado do caso
--      e de quem criou o caso. O advogado do caso NÃO muda: continua sendo
--      definido no "cabe ação?".
--   3. Os casos parados (com registro CASE_INTAKE_SKIPPED, ainda sem análise e
--      sem trabalho do orquestrador) vão para a fila:
--        · os daquele parceiro, quando o ADMIN salva o advogado padrão dele
--          (save_partner_default_lawyer devolve quantos foram);
--        · o próprio caso, quando alguém define o advogado dele.
--      Na fila, o pedido sai em nome do advogado do caso ou do advogado padrão,
--      não de quem salvou. Só entram casos que pararam por falta de advogado:
--      caso antigo ou importado, sem esse registro, não é tocado.
--
-- 001–096 não são alteradas (partner_office_settings ganha uma coluna por
-- ALTER; private.case_intake_enqueue é redefinida a partir da 081). Rodar de
-- novo não quebra nem duplica.

-- ═════════════════════════════ 1. configuração ════════════════════════════

alter table public.partner_office_settings
  add column if not exists default_lawyer_id uuid references public.profiles (id) on delete set null;

comment on column public.partner_office_settings.default_lawyer_id is
  'Advogado padrão do parceiro (097): caso dele sem advogado vai ao orquestrador em nome deste advogado. Vazio: o caso não vai e os ADMIN são avisados.';

-- ADMIN ou advogado ativo do escritório: quem pode pedir trabalho a agente.
create or replace function private.can_request_case_intake(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null
     and private.is_active_internal_user(p_user_id)
     and private.user_internal_role(p_user_id) in ('ADMIN', 'LAWYER')
$$;

-- O advogado padrão do parceiro do caso (o parceiro do caso; sem ele, a origem).
create or replace function private.case_partner_default_lawyer(p_legal_case_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.default_lawyer_id
  from public.legal_cases c
  join public.partner_office_settings s
    on s.organization_id = coalesce(c.partner_organization_id, c.origin_organization_id)
  where c.id = p_legal_case_id
$$;

-- ═════════════════════════════ 2. caso novo ═══════════════════════════════

-- 081 com uma opção a mais no fim: o advogado padrão do parceiro. Com
-- dg.case_intake_retry ligado (os casos parados que voltam à fila), quem está
-- logado não conta: o pedido sai em nome do advogado do caso ou do padrão.
create or replace function private.case_intake_enqueue(p_legal_case_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case    record;
  v_agent   uuid := private.case_orchestrator();
  v_key     uuid := md5('caso-novo:' || p_legal_case_id::text)::uuid;
  v_session uuid := auth.uid();
  v_retry   boolean := coalesce(current_setting('dg.case_intake_retry', true), '') = 'on';
  v_actor   uuid;
  v_run     uuid;
  v_keep    text := coalesce(current_setting('dg.actor_user_id', true), '');
begin
  if v_agent is null or p_legal_case_id is null then
    return null;
  end if;
  select c.id, c.status, c.assigned_lawyer_id, c.created_by into v_case
  from public.legal_cases c
  where c.id = p_legal_case_id and c.deleted_at is null;
  if v_case.id is null or v_case.status in ('DRAFT', 'REJECTED', 'CLOSED', 'ARCHIVED') then
    return null;
  end if;
  if exists (select 1 from public.agent_runs r where r.idempotency_key = v_key)
     or exists (select 1 from public.legal_analyses a where a.legal_case_id = p_legal_case_id)
     or not private.case_has_own_document(p_legal_case_id) then
    return null;
  end if;

  if not v_retry and private.can_request_case_intake(v_session) then
    v_actor := v_session;
  else
    select u into v_actor
    from unnest(array[
      v_case.assigned_lawyer_id,
      v_case.created_by,
      private.case_partner_default_lawyer(p_legal_case_id)
    ]) with ordinality t(u, o)
    where private.can_request_case_intake(u)
    order by o limit 1;
  end if;
  if v_actor is null then
    if not exists (select 1 from public.audit_events e
                    where e.entity_type = 'legal_cases' and e.entity_id = p_legal_case_id and e.action = 'CASE_INTAKE_SKIPPED') then
      perform private.record_audit_event('CASE_INTAKE_SKIPPED', 'legal_cases', p_legal_case_id,
        jsonb_build_object('reason', 'Caso sem advogado: escolha o advogado padrão do parceiro (Parceiros > Configurações) ou defina o advogado do caso.'));
      perform private.notify(u, 'AGENT_RUN_ATTENTION', 'Caso novo sem advogado',
        'Um caso recebeu documento, mas não foi ao orquestrador porque não tem advogado. Escolha o advogado padrão do parceiro em Parceiros > Configurações (os casos parados dele vão para a fila na hora) ou defina o advogado do caso.',
        'WARNING', 'case-intake-no-lawyer:' || p_legal_case_id, p_legal_case_id, null, null, null, null)
      from private.active_admin_ids() u;
    end if;
    return null;
  end if;

  v_run := private.request_agent_run_as(v_actor, v_agent, p_legal_case_id,
    private.case_intake_request(p_legal_case_id),
    jsonb_build_object('caso_novo', 'true'), 'EXECUTE');
  update public.agent_runs set idempotency_key = v_key where id = v_run;
  perform private.record_audit_event('CASE_INTAKE_QUEUED', 'legal_cases', p_legal_case_id,
    jsonb_build_object('agent_run_id', v_run, 'agent_id', v_agent, 'requested_by', v_actor));
  -- O pedido em nome do advogado não muda quem está agindo nesta transação.
  perform set_config('dg.actor_user_id', v_keep, true);
  return v_run;
end
$$;

-- ═════════════════════════════ 3. casos parados ═══════════════════════════

-- Manda de novo à fila os casos que pararam por falta de advogado: de um
-- parceiro, ou um caso só. Devolve quantos foram. Cada caso passa pela barreira
-- da 081 (case_intake_try): um que falhe fica na atividade e não derruba os outros.
create or replace function private.case_intake_retry(p_partner_id uuid, p_legal_case_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id   uuid;
  v_n    integer := 0;
  v_prev text := coalesce(current_setting('dg.case_intake_retry', true), '');
begin
  if p_partner_id is null and p_legal_case_id is null then
    return 0;
  end if;
  perform set_config('dg.case_intake_retry', 'on', true);
  for v_id in
    select c.id
    from public.legal_cases c
    where (p_legal_case_id is null or c.id = p_legal_case_id)
      and (p_partner_id is null or coalesce(c.partner_organization_id, c.origin_organization_id) = p_partner_id)
      and c.deleted_at is null
      and exists (select 1 from public.audit_events e
                   where e.entity_type = 'legal_cases' and e.entity_id = c.id and e.action = 'CASE_INTAKE_SKIPPED')
      and not exists (select 1 from public.agent_runs r where r.idempotency_key = md5('caso-novo:' || c.id::text)::uuid)
      and not exists (select 1 from public.legal_analyses a where a.legal_case_id = c.id)
    order by c.created_at
  loop
    perform private.case_intake_try(v_id);
    if exists (select 1 from public.agent_runs r where r.idempotency_key = md5('caso-novo:' || v_id::text)::uuid) then
      v_n := v_n + 1;
    end if;
  end loop;
  perform set_config('dg.case_intake_retry', v_prev, true);
  return v_n;
end
$$;

-- Escolhe (ou tira, com nulo) o advogado padrão do parceiro. Devolve quantos
-- casos parados daquele parceiro foram para a fila.
create or replace function public.save_partner_default_lawyer(p_partner_id uuid, p_lawyer_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Somente ADMIN escolhe o advogado padrão do parceiro' using errcode = '42501';
  end if;
  if p_partner_id is null or not exists (select 1 from public.partner_office_settings s where s.organization_id = p_partner_id) then
    raise exception 'Parceiro não encontrado' using errcode = 'P0002';
  end if;
  if p_lawyer_id is not null and not private.can_request_case_intake(p_lawyer_id) then
    raise exception 'Escolha um advogado ou administrador ativo do escritório' using errcode = '22023';
  end if;
  update public.partner_office_settings set default_lawyer_id = p_lawyer_id where organization_id = p_partner_id;
  if p_lawyer_id is null then
    return 0;
  end if;
  return private.case_intake_retry(p_partner_id, null);
end
$$;

-- Definir o advogado de um caso parado também o manda à fila.
create or replace function private.legal_cases_lawyer_case_intake()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.case_intake_retry(null, new.id);
  return null;
exception when others then
  raise warning 'Caso % não voltou à fila: %', new.id, sqlerrm;
  return null;
end
$$;

drop trigger if exists legal_cases_lawyer_case_intake on public.legal_cases;
create trigger legal_cases_lawyer_case_intake
  after update of assigned_lawyer_id on public.legal_cases
  for each row
  when (new.assigned_lawyer_id is not null and new.assigned_lawyer_id is distinct from old.assigned_lawyer_id)
  execute function private.legal_cases_lawyer_case_intake();

-- ═════════════════════════════ 4. permissões ══════════════════════════════

revoke all on function public.save_partner_default_lawyer(uuid, uuid) from public, anon;
grant execute on function public.save_partner_default_lawyer(uuid, uuid) to authenticated;
revoke all on function private.can_request_case_intake(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_partner_default_lawyer(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_intake_enqueue(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_intake_retry(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.legal_cases_lawyer_case_intake() from public, anon, authenticated, service_role;
