-- 112 · O advogado padrão do parceiro passa a ser o responsável do caso
--
-- Por quê (20/12/2026)
--   A 097 criou o advogado padrão de cada parceiro, mas só o usou por trás: o
--   pedido ao orquestrador (081), o "cabe ação?" automático (106/110) e a
--   reentrega (098/099) caem nele quando o caso não tem advogado. O caso em si
--   continuava sem responsável, e a lista de Casos mostrava "Não definido" para
--   um caso que, na prática, era daquele advogado.
--
-- Decisão do usuário (20/12/2026): o advogado padrão É o responsável do caso
-- enquanto ninguém for posto no lugar, e aparece como tal em todo o sistema.
--
--   1. Caso de parceiro que sai do rascunho sem advogado (o parceiro envia, ou
--      a equipe cadastra sem escolher) ganha o advogado padrão do parceiro como
--      responsável, logo depois de gravado. Tirar o advogado de um caso aberto
--      faz o padrão voltar. Rascunho não ganha: as regras de acesso (016) só
--      deixam o parceiro criar e editar caso sem advogado.
--   2. Ao escolher o advogado padrão (save_partner_default_lawyer), os casos
--      abertos daquele parceiro que estão sem responsável passam a ser dele.
--      Nesse lote, o advogado recebe UM aviso com a quantidade, e não um
--      "Caso atribuído a você" por caso. Trocar o padrão depois não mexe nos
--      casos que já têm responsável.
--   3. Os casos abertos que já existem sem responsável recebem o padrão do
--      parceiro deles agora, com o mesmo aviso único.
--
-- Caso aberto = fora de DRAFT, REJECTED, CLOSED e ARCHIVED, e não excluído.
-- Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. caso novo ═══════════════════════════════

-- Depois de gravado (AFTER): a política de inserção do parceiro exige o caso
-- sem advogado, então o padrão entra por um update à parte, que dispara os
-- gatilhos de sempre (aviso "Caso atribuído a você", fila do orquestrador).
create or replace function private.legal_cases_default_lawyer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lawyer uuid := private.case_partner_default_lawyer(new.id);
begin
  if v_lawyer is null or not private.can_request_case_intake(v_lawyer) then
    return null;
  end if;
  update public.legal_cases
     set assigned_lawyer_id = v_lawyer
   where id = new.id and assigned_lawyer_id is null;
  return null;
exception when others then
  raise warning 'Caso % ficou sem o advogado padrão: %', new.id, sqlerrm;
  return null;
end
$$;

drop trigger if exists legal_cases_default_lawyer on public.legal_cases;
create trigger legal_cases_default_lawyer
  after insert or update of status, assigned_lawyer_id, partner_organization_id, origin_organization_id, deleted_at
  on public.legal_cases
  for each row
  when (new.assigned_lawyer_id is null and new.deleted_at is null
        and new.status not in ('DRAFT', 'REJECTED', 'CLOSED', 'ARCHIVED'))
  execute function private.legal_cases_default_lawyer();

-- ═════════════════════════════ 2. aviso em lote ═══════════════════════════

-- 037 com uma condição a mais: com dg.silent_case_assignment ligado (lote do
-- advogado padrão), a atribuição não gera um aviso por caso.
create or replace function private.notify_legal_cases()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  u uuid;
  v_from_partner boolean;
begin
  if new.deleted_at is not null then
    return null;
  end if;
  v_from_partner := exists (select 1 from public.organizations o where o.id = new.created_by_organization_id and o.type = 'PARTNER');

  -- Caso enviado pelo parceiro: advogado responsável; sem responsável, a triagem (ADMIN).
  if new.status = 'SUBMITTED' and v_from_partner
     and (tg_op = 'INSERT' or old.status is distinct from 'SUBMITTED') then
    if new.assigned_lawyer_id is not null then
      perform private.notify(new.assigned_lawyer_id, 'CASE_SUBMITTED', 'Novo caso enviado pelo parceiro', new.title, 'INFO',
                             'case-submitted:' || new.id, new.id);
    else
      for u in select private.active_admin_ids() loop
        perform private.notify(u, 'CASE_SUBMITTED', 'Novo caso enviado pelo parceiro', new.title, 'INFO',
                               'case-submitted:' || new.id, new.id);
      end loop;
    end if;
  end if;

  if tg_op = 'UPDATE' then
    -- Atribuição ao advogado (no lote do advogado padrão, um aviso só, à parte).
    if new.assigned_lawyer_id is not null and new.assigned_lawyer_id is distinct from old.assigned_lawyer_id
       and coalesce(current_setting('dg.silent_case_assignment', true), '') <> 'on' then
      perform private.notify(new.assigned_lawyer_id, 'CASE_ASSIGNED', 'Caso atribuído a você', new.title, 'INFO',
                             'case-assigned:' || new.id || ':' || new.assigned_lawyer_id, new.id);
    end if;
    -- Decisão comunicada ao escritório parceiro que opera o caso.
    if new.partner_organization_id is not null and new.status is distinct from old.status
       and new.status in ('ACCEPTED', 'REJECTED') then
      for u in select private.org_member_ids(new.partner_organization_id) loop
        if new.status = 'ACCEPTED' then
          perform private.notify(u, 'CASE_ACCEPTED', 'Caso aceito', new.title, 'INFO', 'case-accepted:' || new.id, new.id);
        else
          -- Só o motivo PÚBLICO (o interno nunca sai de legal_case_internal_details).
          perform private.notify(u, 'CASE_REJECTED', 'Caso não aceito: ' || new.title, new.rejection_reason_public, 'WARNING',
                                 'case-rejected:' || new.id, new.id);
        end if;
      end loop;
    end if;
  end if;
  return null;
end
$$;

-- Os casos abertos sem responsável de um parceiro passam ao advogado padrão
-- dele. Devolve quantos. Um aviso só ao advogado, com a quantidade.
create or replace function private.assign_partner_default_lawyer(p_partner_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lawyer  uuid;
  v_name    text;
  v_n       integer;
  v_prev    text := coalesce(current_setting('dg.silent_case_assignment', true), '');
begin
  select s.default_lawyer_id, o.name into v_lawyer, v_name
  from public.partner_office_settings s
  join public.organizations o on o.id = s.organization_id
  where s.organization_id = p_partner_id;
  if v_lawyer is null or not private.can_request_case_intake(v_lawyer) then
    return 0;
  end if;

  perform set_config('dg.silent_case_assignment', 'on', true);
  update public.legal_cases c
     set assigned_lawyer_id = v_lawyer
   where coalesce(c.partner_organization_id, c.origin_organization_id) = p_partner_id
     and c.assigned_lawyer_id is null
     and c.deleted_at is null
     and c.status not in ('DRAFT', 'REJECTED', 'CLOSED', 'ARCHIVED');
  get diagnostics v_n = row_count;
  perform set_config('dg.silent_case_assignment', v_prev, true);

  if v_n > 0 then
    perform private.notify(v_lawyer, 'CASE_ASSIGNED',
      case when v_n = 1 then '1 caso atribuído a você' else v_n || ' casos atribuídos a você' end,
      'Você é o advogado padrão de ' || coalesce(v_name, 'um parceiro') || '. '
        || case when v_n = 1 then 'O caso dele que estava sem responsável agora é seu.'
                else 'Os casos dele que estavam sem responsável agora são seus.' end,
      'INFO', 'partner-default-lawyer:' || p_partner_id || ':' || v_lawyer || ':' || md5(clock_timestamp()::text));
  end if;
  return v_n;
end
$$;

-- ═════════════════════════════ 3. advogado padrão ═════════════════════════

-- 097 com o lote no fim: os casos parados vão primeiro para a fila (a contagem
-- devolvida continua sendo essa) e depois os abertos sem responsável passam
-- ao advogado escolhido.
create or replace function public.save_partner_default_lawyer(p_partner_id uuid, p_lawyer_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_queued integer;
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
  v_queued := private.case_intake_retry(p_partner_id, null);
  perform private.assign_partner_default_lawyer(p_partner_id);
  return v_queued;
end
$$;

-- ═════════════════════════════ 4. casos de hoje ═══════════════════════════

do $$
declare
  v_partner uuid;
begin
  for v_partner in
    select s.organization_id from public.partner_office_settings s where s.default_lawyer_id is not null
  loop
    perform private.assign_partner_default_lawyer(v_partner);
  end loop;
end
$$;

-- ═════════════════════════════ 5. permissões ══════════════════════════════

revoke all on function private.legal_cases_default_lawyer() from public, anon, authenticated, service_role;
revoke all on function private.notify_legal_cases() from public, anon, authenticated, service_role;
revoke all on function private.assign_partner_default_lawyer(uuid) from public, anon, authenticated, service_role;
revoke all on function public.save_partner_default_lawyer(uuid, uuid) from public, anon;
grant execute on function public.save_partner_default_lawyer(uuid, uuid) to authenticated;
