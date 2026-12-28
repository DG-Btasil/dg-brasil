-- 113 · Tarefa fecha com o prazo, responsável do prazo e avisos agrupados no sino
--
-- Por quê (21/12/2026)
--   Diagnóstico da produção (só contagens):
--   · 189 das 391 tarefas abertas eram de prazo já concluído ou cancelado: o
--     prazo fechava e a tarefa que nasceu dele (061/087) ficava aberta, com
--     "Anexe os autos" e vencimento passado, poluindo Publicações > Tarefas.
--   · 173 dos 210 prazos abertos apareciam "Sem responsável", embora o caso
--     tivesse advogado (e o aviso do prazo já fosse para ele, 063).
--   · ~2.980 avisos de publicação em 30 dias para 6 pessoas (85% não lidos),
--     mais prazos vencidos, revisões e execuções: o sino virou ruído.
--
-- Decisão do usuário (21/12/2026): fazer os três.
--
--   1. Prazo que sai de ABERTO (concluído, cancelado ou perdido) encerra as
--      tarefas ABERTAS que nasceram dele: concluído → tarefa concluída por
--      quem concluiu o prazo; cancelado ou perdido (ou sem quem concluiu) →
--      tarefa cancelada, com o motivo. Tarefa já enviada aos agentes não é
--      tocada. Reabrir o prazo não reabre a tarefa. As que já estão assim
--      são encerradas agora.
--   2. deadline_agenda ganha effective_responsible_id: o responsável do prazo
--      ou, sem ele, o advogado do caso (o mesmo de deadline_recipient, que
--      recebe os avisos). A tela mostra e filtra por ele.
--   3. Avisos agrupados: dos tipos que chegam em quantidade (publicação, prazo
--      novo, perto de vencer e vencido, revisão atribuída e decidida, atenção
--      de execução), a partir do segundo do mesmo tipo no dia, para a mesma
--      pessoa, o sino mostra UM aviso-resumo ("12 publicações novas", do dia)
--      com o mais recente. Os avisos de cada item continuam gravados (é por
--      eles que o sistema não repete aviso), só ficam fora da lista
--      (notifications.grouped_into, filtrado na RLS). Ler o resumo lê os itens.
--      Os de hoje e dos dias anteriores são agrupados agora.
--
-- 001–112 não são alteradas. Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. tarefa fecha com o prazo ════════════════

create or replace function private.close_tasks_of_deadline(p_deadline_id uuid, p_by uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_d    public.deadlines;
  v_t    public.process_tasks;
  v_name text;
  v_n    integer := 0;
begin
  select * into v_d from public.deadlines d where d.id = p_deadline_id;
  if v_d.id is null or v_d.status = 'OPEN' then
    return 0;
  end if;
  v_name := '"' || left(v_d.title, 150) || '"';
  for v_t in
    select * from public.process_tasks t
    where t.source_deadline_id = p_deadline_id and t.status = 'OPEN'
    for update
  loop
    if v_d.status = 'COMPLETED' and p_by is not null then
      update public.process_tasks
         set status = 'DONE', completed_at = now(), completed_by = p_by,
             completion_note = 'Concluída junto com o prazo ' || v_name || '.'
       where id = v_t.id
      returning * into v_t;
      perform private.process_task_event(v_t, 'Tarefa concluída: ' || v_t.title, v_t.completion_note);
    else
      update public.process_tasks
         set status = 'CANCELLED', cancelled_at = now(),
             cancel_reason = left(case v_d.status
               when 'COMPLETED' then 'O prazo ' || v_name || ' foi concluído.'
               when 'CANCELLED' then 'O prazo ' || v_name || ' foi cancelado' || coalesce(': ' || nullif(btrim(v_d.status_reason), ''), '') || '.'
               else 'O prazo ' || v_name || ' foi marcado como perdido' || coalesce(': ' || nullif(btrim(v_d.status_reason), ''), '') || '.'
             end, 1000)
       where id = v_t.id
      returning * into v_t;
      perform private.process_task_event(v_t, 'Tarefa cancelada: ' || v_t.title, v_t.cancel_reason);
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$$;

create or replace function private.deadlines_close_tasks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.close_tasks_of_deadline(new.id, coalesce(auth.uid(), new.status_changed_by));
  return null;
exception when others then
  -- Fechar o prazo nunca falha por causa da tarefa.
  raise warning 'Tarefas do prazo % não foram encerradas: %', new.id, sqlerrm;
  return null;
end
$$;

drop trigger if exists deadlines_close_tasks on public.deadlines;
create trigger deadlines_close_tasks
  after update of status on public.deadlines
  for each row
  when (old.status = 'OPEN' and new.status <> 'OPEN')
  execute function private.deadlines_close_tasks();

-- As que já estão assim.
do $$
declare
  r record;
begin
  for r in
    select distinct d.id, d.status_changed_by
    from public.process_tasks t
    join public.deadlines d on d.id = t.source_deadline_id
    where t.status = 'OPEN' and d.status <> 'OPEN'
  loop
    perform private.close_tasks_of_deadline(r.id, r.status_changed_by);
  end loop;
end
$$;

-- ═════════════════════════════ 2. responsável do prazo ═══════════════════

-- 063 com uma coluna a mais, no fim: o responsável efetivo.
create or replace view public.deadline_agenda
with (security_invoker = true)
as
select
  d.id,
  d.legal_case_id,
  d.legal_process_id,
  d.title,
  d.deadline_type,
  d.description,
  d.due_at,
  (d.due_at at time zone 'America/Sao_Paulo')::date as due_date_local,
  d.priority,
  d.status,
  case when d.status = 'OPEN' and d.due_at < now() then 'OVERDUE' else d.status end as effective_status,
  d.responsible_user_id,
  d.source,
  d.created_at,
  d.updated_at,
  d.completed_at,
  d.status_reason,
  d.status_changed_at,
  d.status_changed_by,
  d.checked_at,
  d.checked_by,
  (d.source = 'AGENT' and d.checked_at is null) as agent_unchecked,
  d.hearing_mode,
  d.hearing_location,
  d.hearing_link,
  (c.deleted_at is not null or p.deleted_at is not null) as scope_deleted,
  c.title as case_title,
  c.client_id,
  coalesce(i.full_name, co.legal_name) as client_name,
  p.title as process_title,
  p.cnj_number::text as process_cnj,
  p.court as process_court,
  coalesce(d.responsible_user_id, c.assigned_lawyer_id) as effective_responsible_id
from public.deadlines d
join public.legal_cases c on c.id = d.legal_case_id
left join public.legal_processes p on p.id = d.legal_process_id
left join public.individual_client_details i on i.client_id = c.client_id
left join public.company_client_details co on co.client_id = c.client_id;

comment on view public.deadline_agenda is
  'Agenda de prazos (063): prazo + situação efetiva + cliente, caso e processo; effective_responsible_id (113) = responsável do prazo ou o advogado do caso. Só equipe interna (RLS de deadlines).';

revoke all on public.deadline_agenda from public, anon;
grant select on public.deadline_agenda to authenticated, service_role;

-- ═════════════════════════════ 3. avisos agrupados ═══════════════════════

alter table public.notifications
  add column if not exists grouped_into uuid references public.notifications (id) on delete set null;

comment on column public.notifications.grouped_into is
  'Aviso-resumo (113) em que este aviso foi agrupado: fica gravado (o sistema não repete aviso por ele), mas não aparece na lista.';

create index if not exists notifications_user_type_created_idx
  on public.notifications (user_id, type, created_at);
create index if not exists notifications_grouped_into_idx
  on public.notifications (grouped_into) where grouped_into is not null;

alter table public.notifications drop constraint if exists notifications_related_type_check;
alter table public.notifications
  add constraint notifications_related_type_check
    check (related_type is null or related_type in ('review', 'analysis', 'deadline', 'document', 'transfer', 'agent_run', 'publication', 'digest'));

-- Os tipos que chegam em quantidade e o título do resumo de cada um.
create or replace function private.notification_digest_title(p_type text, p_n integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_n || ' ' || case p_type
    when 'PUBLICATION_RECEIVED' then 'publicações novas'
    when 'DEADLINE_CREATED'     then 'prazos novos'
    when 'DEADLINE_DUE_SOON'    then 'lembretes de prazo perto de vencer'
    when 'DEADLINE_OVERDUE'     then 'avisos de prazo vencido em aberto'
    when 'REVIEW_ASSIGNED'      then 'revisões novas para você'
    when 'REVIEW_DECIDED'       then 'revisões decididas'
    when 'AGENT_RUN_ATTENTION'  then 'avisos dos agentes'
  end
$$;

create or replace function private.notification_is_grouped(p_type text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_type in ('PUBLICATION_RECEIVED', 'DEADLINE_CREATED', 'DEADLINE_DUE_SOON', 'DEADLINE_OVERDUE',
                    'REVIEW_ASSIGNED', 'REVIEW_DECIDED', 'AGENT_RUN_ATTENTION')
$$;

-- Junta os avisos de um tipo, de uma pessoa, num dia (horário de Brasília):
-- com dois ou mais, cria ou atualiza o resumo e esconde os itens nele.
create or replace function private.notification_digest(p_user uuid, p_type text, p_day date)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n      integer;
  v_unread boolean;
  v_rank   integer;
  v_last   record;
  v_id     uuid;
begin
  if not private.notification_is_grouped(p_type) then
    return null;
  end if;
  select count(*),
         bool_or(n.read_at is null),
         max(case n.severity when 'CRITICAL' then 4 when 'URGENT' then 3 when 'WARNING' then 2 else 1 end)
    into v_n, v_unread, v_rank
  from public.notifications n
  where n.user_id = p_user and n.type = p_type and n.related_type is distinct from 'digest'
    and (n.created_at at time zone 'America/Sao_Paulo')::date = p_day;
  if v_n < 2 then
    return null;
  end if;
  select n.title, n.created_at into v_last
  from public.notifications n
  where n.user_id = p_user and n.type = p_type and n.related_type is distinct from 'digest'
    and (n.created_at at time zone 'America/Sao_Paulo')::date = p_day
  order by n.created_at desc, n.id desc
  limit 1;

  insert into public.notifications (user_id, type, title, message, severity, event_key, related_type, created_at, read_at)
  values (p_user, p_type, private.notification_digest_title(p_type, v_n),
          left('Mais recente: ' || v_last.title, 1000),
          case v_rank when 4 then 'CRITICAL' when 3 then 'URGENT' when 2 then 'WARNING' else 'INFO' end,
          'resumo:' || p_type || ':' || p_day, 'digest', v_last.created_at,
          case when v_unread then null else now() end)
  on conflict (user_id, event_key) where event_key is not null do update
    set title = excluded.title, message = excluded.message, severity = excluded.severity,
        created_at = excluded.created_at, read_at = excluded.read_at
  returning id into v_id;

  update public.notifications n
     set grouped_into = v_id
   where n.user_id = p_user and n.type = p_type and n.related_type is distinct from 'digest'
     and n.grouped_into is distinct from v_id
     and (n.created_at at time zone 'America/Sao_Paulo')::date = p_day;
  return v_id;
end
$$;

-- 063 com o agrupamento no fim: o aviso do item é gravado como sempre (e a
-- repetição continua barrada pelo event_key dele); se for de um tipo
-- agrupado, o resumo do dia é refeito.
create or replace function private.notify(
  p_user         uuid,
  p_type         text,
  p_title        text,
  p_message      text,
  p_severity     text,
  p_event_key    text,
  p_case         uuid default null,
  p_process      uuid default null,
  p_request      uuid default null,
  p_related_type text default null,
  p_related_id   uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := coalesce(auth.uid(), nullif(current_setting('dg.actor_user_id', true), '')::uuid);
  v_org   record;
  v_cat   text := private.notification_category(p_type);
  v_id    uuid;
begin
  if p_user is null or p_user = v_actor then
    return false;
  end if;
  -- Destinatário ativo (vínculo, organização e perfil).
  select m.organization_id, o.type into v_org
  from public.organization_memberships m
  join public.organizations o on o.id = m.organization_id
  join public.profiles p on p.id = m.user_id
  where m.user_id = p_user and m.status = 'ACTIVE' and o.status = 'ACTIVE' and o.deleted_at is null and p.active
  limit 1;
  if not found then
    return false;
  end if;
  -- Parceiro: só caso do próprio escritório.
  if v_org.type = 'PARTNER' and p_case is not null and not exists (
    select 1 from public.legal_cases c where c.id = p_case and c.partner_organization_id = v_org.organization_id and c.deleted_at is null
  ) then
    return false;
  end if;
  -- Preferência da categoria (segurança e prazos não se desligam).
  if v_cat not in ('SECURITY', 'DEADLINES') and exists (
    select 1 from public.user_notification_preferences pr
    where pr.user_id = p_user and pr.notification_type = v_cat and not pr.in_app
  ) then
    return false;
  end if;

  insert into public.notifications
    (user_id, type, title, message, severity, legal_case_id, legal_process_id, partner_request_id, event_key, related_type, related_id)
  values
    (p_user, p_type, left(p_title, 200), left(p_message, 1000), coalesce(p_severity, 'INFO'), p_case, p_process, p_request,
     p_event_key, p_related_type, p_related_id)
  on conflict (user_id, event_key) where event_key is not null do nothing
  returning id into v_id;
  if v_id is null then
    return false;
  end if;

  if private.notification_is_grouped(p_type) then
    begin
      perform private.notification_digest(p_user, p_type, (now() at time zone 'America/Sao_Paulo')::date);
    exception when others then
      -- O aviso do item já foi gravado; o resumo é só arrumação.
      raise warning 'Resumo dos avisos % não foi refeito: %', p_type, sqlerrm;
    end;
  end if;
  return true;
end
$$;

-- Ler o resumo lê os itens dele.
create or replace function private.notifications_digest_read()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications n
     set read_at = new.read_at
   where n.grouped_into = new.id and n.read_at is null;
  return null;
end
$$;

drop trigger if exists notifications_digest_read on public.notifications;
create trigger notifications_digest_read
  after update of read_at on public.notifications
  for each row
  when (new.related_type = 'digest' and new.read_at is not null and old.read_at is null)
  execute function private.notifications_digest_read();

-- A lista (sino, página e contador) não mostra os itens agrupados.
drop policy if exists notifications_select_own on public.notifications;
drop policy if exists notifications_update_own on public.notifications;
create policy notifications_select_own on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and (select private.session_is_mfa_verified()) and grouped_into is null);
create policy notifications_update_own on public.notifications for update to authenticated
  using (user_id = (select auth.uid()) and (select private.session_is_mfa_verified()) and grouped_into is null)
  with check (user_id = (select auth.uid()) and (select private.session_is_mfa_verified()));

-- Os avisos que já existem: cada pessoa, tipo e dia com dois ou mais.
do $$
declare
  r record;
begin
  for r in
    select n.user_id, n.type, (n.created_at at time zone 'America/Sao_Paulo')::date as dia
    from public.notifications n
    where private.notification_is_grouped(n.type) and n.related_type is distinct from 'digest'
    group by 1, 2, 3
    having count(*) >= 2
  loop
    perform private.notification_digest(r.user_id, r.type, r.dia);
  end loop;
end
$$;

-- ═════════════════════════════ 4. permissões ══════════════════════════════

revoke all on function private.close_tasks_of_deadline(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.deadlines_close_tasks() from public, anon, authenticated, service_role;
revoke all on function private.notification_digest_title(text, integer) from public, anon, authenticated, service_role;
revoke all on function private.notification_is_grouped(text) from public, anon, authenticated, service_role;
revoke all on function private.notification_digest(uuid, text, date) from public, anon, authenticated, service_role;
revoke all on function private.notify(uuid, text, text, text, text, text, uuid, uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function private.notifications_digest_read() from public, anon, authenticated, service_role;
