-- 093 · Lançamentos de honorários no processo
--
-- Por quê (11/12/2026)
--   Lançar o que um processo recebeu era difícil (contrato → parcelas →
--   recebimento → repasse) e ninguém usava: a produção tem 0 contratos, 0
--   recebimentos e 0 repasses. E o caminho do dinheiro muda com o juiz: às vezes
--   o alvará sai para cada advogado, às vezes tudo para um escritório, às vezes
--   o contratual para um e a sucumbência para outro. Também não havia como
--   saber quando o processo estava realmente encerrado.
--
-- Decisões (Miguel, 11/12/2026)
--   · O processo ganha um EXTRATO de honorários. Cada lançamento é:
--       ENTRADA  dinheiro que chegou de fora (Contratual, Sucumbência ou Outro);
--                quem lança é quem recebeu (escritório ou parceiro);
--       REPASSE  dinheiro que um lado mandou ao outro; quem lança é quem mandou.
--   · Comprovante opcional (recomendado): um documento do processo, categoria
--     "Comprovante de honorários", compartilhado com o parceiro.
--   · A outra parte confirma ou contesta (com motivo). Processo sem parceria:
--     não há repasse nem confirmação.
--   · Dos dois lados, só o administrador (ADMIN do escritório, PARTNER_ADMIN do
--     parceiro do processo) lança e confirma.
--   · O sistema calcula o ACERTO: soma as entradas que entram na divisão,
--     aplica a divisão da parceria do caso (50/50, 60/40...) e compara com o
--     que cada lado tem. "Outro" entra na divisão por padrão (dá para tirar).
--   · Valores esperados são só sugestão: contratual = % do processo (padrão
--     30%) sobre o valor final (acordo ou condenação) ou, sem ele, o valor da
--     causa; sucumbência = sempre 10% do mesmo valor.
--   · Só o escritório principal muda a divisão (vale para o caso inteiro).
--   · Finalizar: só o ADMIN do escritório, só com o documento "Confirmação de
--     arquivamento" no processo; bloqueia com lançamento aguardando
--     confirmação ou contestado; avisa (e pede confirmação) se o acerto não
--     está zerado, se há entrada sem nenhum repasse, ou se falta contratual ou
--     sucumbência. O processo vai para RECEIVED. Reabrir: ADMIN, com motivo.
--
-- O que muda
--   1. Categorias de documento FEE_RECEIPT e ARCHIVE_CONFIRMATION.
--   2. legal_process_internal_details: valor final e a finalização. O % do
--      contratual é o fee_percentage que já existia (045), padrão 30.
--   3. Tabela process_fee_entries (só leitura direta; escrita pelas funções).
--   4. Funções: get_process_fees, save_process_fee_terms, set_process_fee_split,
--      create/update/decide/cancel_process_fee_entry, finalize_process_fees,
--      reopen_process_fees, list_process_fee_entries, fee_summary.
--   5. Avisos (categoria FINANCE) para a outra parte.
--   6. process_finance_overview (064) passa a somar os lançamentos.
--
-- 001–092 não são alteradas (as funções e a view citadas são redefinidas).

-- ═════════════════════════════ 1. categorias ═════════════════════════════

insert into public.document_categories (code, label, sort_order)
values
  ('FEE_RECEIPT',          'Comprovante de honorários',   105),
  ('ARCHIVE_CONFIRMATION', 'Confirmação de arquivamento', 115)
on conflict (code) do nothing;

-- ═════════════════════════════ 2. dados do processo ══════════════════════

alter table public.legal_process_internal_details
  add column if not exists final_value public.money_amount,
  add column if not exists fees_finalized_at timestamptz,
  add column if not exists fees_finalized_by uuid references public.profiles (id) on delete restrict,
  add column if not exists fees_status_before_finalize text;

comment on column public.legal_process_internal_details.final_value is
  'Valor final do processo (acordo ou condenação). Base dos honorários esperados; sem ele, vale o valor da causa (093).';
comment on column public.legal_process_internal_details.fees_finalized_at is
  'Honorários do processo finalizados (093): o processo foi para RECEIVED com a confirmação de arquivamento.';

-- ═════════════════════════════ 3. extrato ════════════════════════════════

create table public.process_fee_entries (
  id                      uuid primary key default gen_random_uuid(),
  sequence                bigint generated always as identity unique,
  legal_process_id        uuid not null,
  legal_case_id           uuid not null,
  -- Parceiro do processo quando o lançamento nasceu (null = sem parceria).
  partner_organization_id uuid references public.organizations (id) on delete restrict,
  kind                    text not null check (kind in ('ENTRY', 'TRANSFER')),
  fee_type                text check (fee_type in ('CONTRACTUAL', 'SUCCUMBENCY', 'OTHER')),
  in_split                boolean not null default true,
  -- ENTRY: quem recebeu. TRANSFER: quem mandou (o outro lado recebeu).
  side                    text not null check (side in ('OWNER', 'PARTNER')),
  amount                  numeric(14,2) not null check (amount > 0 and amount <= 999999999999),
  occurred_on             date not null,
  notes                   text check (notes is null or length(notes) <= 2000),
  proof_document_id       uuid references public.documents (id) on delete restrict,
  status                  text not null default 'PENDING' check (status in ('PENDING', 'CONFIRMED', 'CONTESTED', 'CANCELLED')),
  decided_by              uuid references public.profiles (id) on delete restrict,
  decided_at              timestamptz,
  contest_reason          text check (contest_reason is null or length(contest_reason) <= 2000),
  cancelled_by            uuid references public.profiles (id) on delete restrict,
  cancelled_at            timestamptz,
  cancellation_reason     text check (cancellation_reason is null or length(cancellation_reason) <= 2000),
  idempotency_key         uuid,
  created_by              uuid references public.profiles (id) on delete restrict,
  created_at              timestamptz not null default now(),
  updated_by              uuid references public.profiles (id) on delete restrict,
  updated_at              timestamptz not null default now(),
  constraint process_fee_entries_process_fkey
    foreign key (legal_process_id, legal_case_id)
    references public.legal_processes (id, legal_case_id) on delete restrict,
  constraint process_fee_entries_kind_shape check (
    (kind = 'ENTRY' and fee_type is not null and (in_split or fee_type = 'OTHER'))
    or (kind = 'TRANSFER' and fee_type is null and in_split and partner_organization_id is not null)),
  constraint process_fee_entries_partner_side check (partner_organization_id is not null or side = 'OWNER'),
  constraint process_fee_entries_contest_reason check (status <> 'CONTESTED' or nullif(btrim(contest_reason), '') is not null),
  constraint process_fee_entries_cancel_consistent check (
    (status = 'CANCELLED') = (cancelled_at is not null)
    and (cancelled_at is null or nullif(btrim(cancellation_reason), '') is not null))
);

comment on table public.process_fee_entries is
  'Extrato de honorários do processo (093): entradas (Contratual, Sucumbência, Outro) e repasses entre escritório e parceiro, com comprovante e confirmação da outra parte. Escrita só pelas funções; nunca apagado (cancelar exige motivo).';

create index process_fee_entries_process_idx on public.process_fee_entries (legal_process_id, occurred_on desc);
create index process_fee_entries_partner_idx on public.process_fee_entries (partner_organization_id, occurred_on desc);
create index process_fee_entries_case_idx on public.process_fee_entries (legal_case_id);
create index process_fee_entries_proof_idx on public.process_fee_entries (proof_document_id) where proof_document_id is not null;
create index process_fee_entries_status_idx on public.process_fee_entries (status) where status in ('PENDING', 'CONTESTED');
create unique index process_fee_entries_idempotency
  on public.process_fee_entries (created_by, idempotency_key) where idempotency_key is not null;

create trigger process_fee_entries_set_updated_at
  before update on public.process_fee_entries
  for each row execute function private.set_updated_at();

alter table public.process_fee_entries enable row level security;

-- Leitura: ADMIN do escritório (tudo) e PARTNER_ADMIN (só do próprio escritório).
create policy process_fee_entries_select on public.process_fee_entries for select to authenticated
  using ((select private.is_admin())
         or ((select private.is_partner_admin())
             and partner_organization_id = (select private.current_partner_organization_id())));

revoke all on public.process_fee_entries from public, anon, authenticated;
grant select on public.process_fee_entries to authenticated, service_role;

-- ═════════════════════════════ 4. apoio ══════════════════════════════════

-- R$ 1.234,56 (para os avisos).
create or replace function private.brl(p numeric)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'R$ ' || translate(to_char(coalesce(p, 0), 'FM999,999,999,990.00'), ',.', '.,')
$$;

-- O processo para os honorários: valores, parceiro e divisão, finalização.
-- Divisão: acordo de parceria ativo do caso → divisão guardada no caso (050) → 50/50.
create or replace function private.fee_process(p_process uuid)
returns table (
  legal_process_id        uuid,
  legal_case_id           uuid,
  status                  text,
  title                   text,
  case_value              numeric,
  final_value             numeric,
  base_value              numeric,
  contractual_percentage  numeric,
  contractual_amount      numeric,
  partner_organization_id uuid,
  partner_percentage      numeric,
  owner_percentage        numeric,
  finalized_at            timestamptz,
  finalized_by            uuid,
  status_before_finalize  text
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.legal_case_id, p.status,
         coalesce(nullif(btrim(p.title), ''), c.title),
         p.case_value, d.final_value, coalesce(d.final_value, p.case_value),
         coalesce(d.fee_percentage, 30)::numeric, d.fee_amount,
         x.org,
         case when x.org is null then 0 else coalesce(cpa.partner_percentage, c.partner_split_partner_percentage, 50) end::numeric,
         case when x.org is null then 100 else coalesce(cpa.owner_percentage, c.partner_split_owner_percentage, 50) end::numeric,
         d.fees_finalized_at, d.fees_finalized_by, d.fees_status_before_finalize
  from public.legal_processes p
  join public.legal_cases c on c.id = p.legal_case_id
  left join public.legal_process_internal_details d on d.legal_process_id = p.id
  left join public.case_partnership_agreements cpa on cpa.legal_case_id = c.id and cpa.cancelled_at is null
  cross join lateral (select coalesce(cpa.partner_organization_id, c.partner_organization_id) as org) x
  where p.id = p_process and p.deleted_at is null and c.deleted_at is null
$$;

-- De que lado está quem chama: OWNER (ADMIN do escritório), PARTNER (PARTNER_ADMIN
-- do parceiro do processo) ou null (não lança nem vê).
create or replace function private.fee_actor_side(p_partner_org uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when auth.uid() is null then null
    when private.is_admin() then 'OWNER'
    when p_partner_org is not null and private.is_partner_admin()
         and private.current_partner_organization_id() = p_partner_org then 'PARTNER'
  end
$$;

-- Somas do extrato e o acerto. Entram PENDING e CONFIRMED (contestado e
-- cancelado ficam fora); com p_confirmed_only, só CONFIRMED.
-- balance > 0: o escritório deve ao parceiro; < 0: o parceiro deve ao escritório.
create or replace function private.fee_totals(p_process uuid, p_owner_pct numeric, p_confirmed_only boolean default false)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with s as (
    select
      coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.fee_type = 'CONTRACTUAL'), 0) as contractual,
      coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.fee_type = 'SUCCUMBENCY'), 0) as succumbency,
      coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.fee_type = 'OTHER'), 0)       as other,
      coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.in_split), 0)                  as split_total,
      coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.in_split and e.side = 'OWNER'), 0)   as owner_received,
      coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.in_split and e.side = 'PARTNER'), 0) as partner_received,
      coalesce(sum(e.amount) filter (where e.kind = 'TRANSFER' and e.side = 'OWNER'), 0)   as owner_sent,
      coalesce(sum(e.amount) filter (where e.kind = 'TRANSFER' and e.side = 'PARTNER'), 0) as partner_sent,
      count(*) filter (where e.kind = 'TRANSFER') as transfers
    from public.process_fee_entries e
    where e.legal_process_id = p_process
      and (e.status = 'CONFIRMED' or (not p_confirmed_only and e.status = 'PENDING'))
  )
  select jsonb_build_object(
    'contractual',      s.contractual::numeric(14,2),
    'succumbency',      s.succumbency::numeric(14,2),
    'other',            s.other::numeric(14,2),
    'received',         (s.contractual + s.succumbency + s.other)::numeric(14,2),
    'split_total',      s.split_total::numeric(14,2),
    'owner_due',        d.owner_due::numeric(14,2),
    'partner_due',      (s.split_total - d.owner_due)::numeric(14,2),
    'owner_holds',      (s.owner_received - s.owner_sent + s.partner_sent)::numeric(14,2),
    'partner_holds',    (s.partner_received - s.partner_sent + s.owner_sent)::numeric(14,2),
    'owner_sent',       s.owner_sent::numeric(14,2),
    'partner_sent',     s.partner_sent::numeric(14,2),
    'transfers',        s.transfers,
    'balance',          (s.owner_received - s.owner_sent + s.partner_sent - d.owner_due)::numeric(14,2))
  from s
  cross join lateral (select round(s.split_total * coalesce(p_owner_pct, 100) / 100, 2) as owner_due) d
$$;

-- Avisa os administradores de um lado (o próprio autor nunca recebe: private.notify).
create or replace function private.fee_notify(
  p_side text, p_partner_org uuid, p_type text, p_title text, p_message text,
  p_severity text, p_key text, p_case uuid, p_process uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if p_side is null then
    return;
  end if;
  for v_user in
    select m.user_id
    from public.organization_memberships m
    join public.organizations o on o.id = m.organization_id
    where m.status = 'ACTIVE'
      and ((p_side = 'OWNER' and o.type = 'OWNER' and m.role = 'ADMIN')
        or (p_side = 'PARTNER' and o.id = p_partner_org and m.role = 'PARTNER_ADMIN'))
  loop
    perform private.notify(v_user, p_type, p_title, p_message, p_severity, p_key, p_case, p_process);
  end loop;
end
$$;

-- Comprovante: documento do MESMO processo, acessível a quem lança e, havendo
-- parceria, compartilhado com o parceiro (senão a outra parte não o abre).
create or replace function private.fee_check_proof(p_document uuid, p_process uuid, p_partner_org uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_document is null then
    return;
  end if;
  if not private.can_access_document(p_document) or not exists (
    select 1
    from public.process_documents pd
    join public.documents d on d.id = pd.document_id
    where pd.document_id = p_document and pd.legal_process_id = p_process and d.deleted_at is null
  ) then
    raise exception 'Comprovante não encontrado neste processo' using errcode = '23514';
  end if;
  if p_partner_org is not null and exists (
    select 1 from public.documents d where d.id = p_document and d.visibility <> 'PARTNER_VISIBLE'
  ) then
    raise exception 'O comprovante precisa estar compartilhado com o parceiro' using errcode = '23514';
  end if;
end
$$;

-- Lê e confere os campos de um lançamento vindos da tela.
create or replace function private.fee_entry_values(
  p_data jsonb,
  out kind text, out fee_type text, out in_split boolean, out amount numeric,
  out occurred_on date, out notes text, out proof uuid)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  kind := upper(coalesce(p_data ->> 'kind', ''));
  if kind not in ('ENTRY', 'TRANSFER') then
    raise exception 'Escolha entre entrada e repasse' using errcode = '22023';
  end if;
  if kind = 'ENTRY' then
    fee_type := upper(coalesce(p_data ->> 'fee_type', ''));
    if fee_type not in ('CONTRACTUAL', 'SUCCUMBENCY', 'OTHER') then
      raise exception 'Escolha o tipo de honorário' using errcode = '22023';
    end if;
    in_split := case when fee_type = 'OTHER' then coalesce((p_data ->> 'in_split')::boolean, true) else true end;
  else
    fee_type := null;
    in_split := true;
  end if;
  amount := round(nullif(p_data ->> 'amount', '')::numeric, 2);
  if amount is null or amount <= 0 then
    raise exception 'Informe um valor maior que zero' using errcode = '22023';
  end if;
  if amount > 999999999999 then
    raise exception 'Valor alto demais' using errcode = '22023';
  end if;
  occurred_on := nullif(p_data ->> 'occurred_on', '')::date;
  if occurred_on is null then
    raise exception 'Informe a data' using errcode = '22023';
  end if;
  if occurred_on > v_today then
    raise exception 'A data não pode estar no futuro' using errcode = '22023';
  end if;
  notes := nullif(btrim(coalesce(p_data ->> 'notes', '')), '');
  if length(notes) > 2000 then
    raise exception 'Observação longa demais (até 2.000 caracteres)' using errcode = '22023';
  end if;
  proof := nullif(p_data ->> 'proof_document_id', '')::uuid;
end
$$;

-- Rótulo curto para os avisos.
create or replace function private.fee_entry_label(p_kind text, p_fee_type text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind = 'TRANSFER' then 'Repasse'
    when p_fee_type = 'CONTRACTUAL' then 'Honorário contratual'
    when p_fee_type = 'SUCCUMBENCY' then 'Honorário de sucumbência'
    else 'Outro recebimento'
  end
$$;

create or replace function private.fee_other_side(p_side text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_side when 'OWNER' then 'PARTNER' when 'PARTNER' then 'OWNER' end
$$;

-- ═════════════════════════════ 5. leitura do processo ════════════════════

create or replace function public.get_process_fees(p_process_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v       record;
  v_side  text;
  v_part  jsonb;
  v_arch  jsonb;
  v_items jsonb;
begin
  select * into v from private.fee_process(p_process_id);
  v_side := case when v.legal_process_id is null then null else private.fee_actor_side(v.partner_organization_id) end;
  if v_side is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;

  if v.partner_organization_id is not null then
    select jsonb_build_object('partner_organization_id', o.id, 'partner_name', o.name,
             'partner_percentage', v.partner_percentage, 'owner_percentage', v.owner_percentage)
      into v_part
    from public.organizations o where o.id = v.partner_organization_id;
  end if;

  select jsonb_build_object('document_id', d.id, 'title', d.title, 'created_at', d.created_at)
    into v_arch
  from public.process_documents pd
  join public.documents d on d.id = pd.document_id
  where pd.legal_process_id = p_process_id and d.category = 'ARCHIVE_CONFIRMATION' and d.deleted_at is null
    and (v_side = 'OWNER' or d.visibility = 'PARTNER_VISIBLE')
    and exists (select 1 from public.document_versions dv where dv.document_id = d.id)
  order by d.created_at desc
  limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'kind', e.kind, 'fee_type', e.fee_type, 'in_split', e.in_split, 'side', e.side,
           'amount', e.amount, 'occurred_on', e.occurred_on, 'notes', e.notes, 'status', e.status,
           'proof_document_id', e.proof_document_id, 'proof_title', pdoc.title,
           'created_by_name', cb.full_name, 'created_at', e.created_at,
           'decided_by_name', db.full_name, 'decided_at', e.decided_at, 'contest_reason', e.contest_reason,
           'cancelled_by_name', xb.full_name, 'cancelled_at', e.cancelled_at, 'cancellation_reason', e.cancellation_reason)
         order by e.occurred_on desc, e.sequence desc), '[]'::jsonb)
    into v_items
  from public.process_fee_entries e
  left join public.documents pdoc on pdoc.id = e.proof_document_id and pdoc.deleted_at is null
  left join public.profiles cb on cb.id = e.created_by
  left join public.profiles db on db.id = e.decided_by
  left join public.profiles xb on xb.id = e.cancelled_by
  where e.legal_process_id = p_process_id;

  return jsonb_build_object(
    'process_id', v.legal_process_id,
    'legal_case_id', v.legal_case_id,
    'status', v.status,
    'viewer_side', v_side,
    'partnership', v_part,
    'terms', jsonb_build_object(
      'case_value', v.case_value,
      'final_value', v.final_value,
      'base_value', v.base_value,
      'contractual_percentage', v.contractual_percentage,
      'succumbency_percentage', 10,
      'contractual_expected', case when v.contractual_amount is not null then v.contractual_amount
                                   when v.base_value is not null then round(v.base_value * v.contractual_percentage / 100, 2) end,
      'succumbency_expected', case when v.base_value is not null then round(v.base_value * 10 / 100, 2) end),
    'totals', private.fee_totals(p_process_id, v.owner_percentage)
      || jsonb_build_object(
           'pending', (select count(*) from public.process_fee_entries e where e.legal_process_id = p_process_id and e.status = 'PENDING'),
           'contested', (select count(*) from public.process_fee_entries e where e.legal_process_id = p_process_id and e.status = 'CONTESTED')),
    'entries', v_items,
    'archive_confirmation', v_arch,
    'finalized', case when v.finalized_at is null then null else jsonb_build_object(
      'at', v.finalized_at, 'by_name', (select full_name from public.profiles where id = v.finalized_by)) end);
end
$$;

-- ═════════════════════════════ 6. valores e divisão ══════════════════════

-- Valor final e % do contratual (ADMIN do escritório). Nulo = sem valor final /
-- percentual padrão (30%).
create or replace function public.save_process_fee_terms(p_process_id uuid, p_final_value numeric, p_contractual_percentage numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v record;
begin
  if auth.uid() is null or not private.is_admin() then
    raise exception 'Somente o administrador do escritório altera os valores do processo' using errcode = '42501';
  end if;
  select * into v from private.fee_process(p_process_id);
  if v.legal_process_id is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if v.finalized_at is not null then
    raise exception 'Processo finalizado: reabra para alterar' using errcode = '23514';
  end if;
  if p_final_value is not null and (p_final_value < 0 or p_final_value > 999999999999) then
    raise exception 'Valor final inválido' using errcode = '22023';
  end if;
  if p_contractual_percentage is not null and (p_contractual_percentage < 0 or p_contractual_percentage > 100) then
    raise exception 'O percentual vai de 0 a 100' using errcode = '22023';
  end if;
  insert into public.legal_process_internal_details (legal_process_id, final_value, fee_percentage)
  values (p_process_id, round(p_final_value, 2), round(p_contractual_percentage, 2))
  on conflict (legal_process_id) do update
    set final_value = excluded.final_value, fee_percentage = excluded.fee_percentage;
  perform private.record_audit_event('PROCESS_FEE_TERMS_UPDATED', 'legal_processes', p_process_id,
    jsonb_build_object('final_value', p_final_value, 'contractual_percentage', p_contractual_percentage));
end
$$;

-- Divisão da parceria (só o escritório principal). Vale para o CASO inteiro:
-- cancela o acordo ativo e cria outro (o snapshot é imutável, 011).
create or replace function public.set_process_fee_split(p_process_id uuid, p_partner_percentage numeric, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v        record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_pct    numeric := round(p_partner_percentage, 2);
begin
  if auth.uid() is null or not private.is_admin() then
    raise exception 'Somente o escritório principal altera a divisão' using errcode = '42501';
  end if;
  select * into v from private.fee_process(p_process_id);
  if v.legal_process_id is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if v.partner_organization_id is null then
    raise exception 'Processo sem parceria: não há divisão' using errcode = '23514';
  end if;
  if v.finalized_at is not null then
    raise exception 'Processo finalizado: reabra para alterar' using errcode = '23514';
  end if;
  if v_pct is null or v_pct < 0 or v_pct > 100 then
    raise exception 'A parte do parceiro vai de 0 a 100%%' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'Diga o motivo da mudança na divisão' using errcode = '22023';
  end if;
  if v_pct = v.partner_percentage then
    return;
  end if;
  update public.case_partnership_agreements
     set cancelled_at = now(), cancellation_reason = left('Divisão alterada no financeiro do processo: ' || v_reason, 2000)
   where legal_case_id = v.legal_case_id and cancelled_at is null;
  insert into public.case_partnership_agreements (legal_case_id, partner_organization_id, partner_percentage, owner_percentage)
  values (v.legal_case_id, v.partner_organization_id, v_pct, 100 - v_pct);
  perform private.record_audit_event('PROCESS_FEE_SPLIT_CHANGED', 'legal_processes', p_process_id,
    jsonb_build_object('legal_case_id', v.legal_case_id, 'from', v.partner_percentage, 'to', v_pct, 'reason', v_reason));
  perform private.fee_notify('PARTNER', v.partner_organization_id, 'FEE_SPLIT_CHANGED',
    'Divisão alterada: ' || v.title,
    'O escritório mudou a divisão para ' || v_pct::text || '% do parceiro. Motivo: ' || v_reason,
    'INFO', 'fee-split:' || v.legal_case_id || ':' || extract(epoch from now())::text, v.legal_case_id, p_process_id);
end
$$;

-- ═════════════════════════════ 7. lançamentos ════════════════════════════

create or replace function public.create_process_fee_entry(p_process_id uuid, p_data jsonb, p_idempotency_key uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v      record;
  v_side text;
  v_val  record;
  v_id   uuid;
begin
  select * into v from private.fee_process(p_process_id);
  v_side := case when v.legal_process_id is null then null else private.fee_actor_side(v.partner_organization_id) end;
  if v_side is null then
    raise exception 'Somente o administrador do escritório ou do parceiro do processo lança honorários' using errcode = '42501';
  end if;
  if p_idempotency_key is not null then
    select e.id into v_id from public.process_fee_entries e where e.created_by = auth.uid() and e.idempotency_key = p_idempotency_key;
    if v_id is not null then
      return v_id;
    end if;
  end if;
  if v.finalized_at is not null then
    raise exception 'Processo finalizado: reabra para lançar' using errcode = '23514';
  end if;
  select * into v_val from private.fee_entry_values(p_data);
  if v_val.kind = 'TRANSFER' and v.partner_organization_id is null then
    raise exception 'Processo sem parceria não tem repasse' using errcode = '23514';
  end if;
  perform private.fee_check_proof(v_val.proof, p_process_id, v.partner_organization_id);

  insert into public.process_fee_entries
    (legal_process_id, legal_case_id, partner_organization_id, kind, fee_type, in_split, side, amount, occurred_on,
     notes, proof_document_id, status, idempotency_key, created_by, updated_by)
  values
    (p_process_id, v.legal_case_id, v.partner_organization_id, v_val.kind, v_val.fee_type, v_val.in_split, v_side,
     v_val.amount, v_val.occurred_on, v_val.notes, v_val.proof,
     case when v.partner_organization_id is null then 'CONFIRMED' else 'PENDING' end,
     p_idempotency_key, auth.uid(), auth.uid())
  returning id into v_id;

  perform private.record_audit_event('PROCESS_FEE_ENTRY_CREATED', 'process_fee_entries', v_id,
    jsonb_build_object('legal_process_id', p_process_id, 'kind', v_val.kind, 'fee_type', v_val.fee_type,
                       'side', v_side, 'amount', v_val.amount));
  if v.partner_organization_id is not null then
    perform private.fee_notify(private.fee_other_side(v_side), v.partner_organization_id, 'FEE_ENTRY_PENDING',
      'Confirme: ' || private.fee_entry_label(v_val.kind, v_val.fee_type) || ' de ' || private.brl(v_val.amount),
      case when v_side = 'OWNER' then 'O escritório' else 'O parceiro' end
        || case when v_val.kind = 'TRANSFER' then ' registrou um repasse para você' else ' registrou um recebimento' end
        || ' no processo "' || v.title || '". Confira e confirme ou conteste.',
      'WARNING', 'fee-entry:' || v_id, v.legal_case_id, p_process_id);
  end if;
  return v_id;
end
$$;

-- Corrige um lançamento ainda não confirmado (só o lado que lançou). Volta a
-- aguardar a confirmação da outra parte.
create or replace function public.update_process_fee_entry(p_entry_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e    public.process_fee_entries%rowtype;
  v      record;
  v_side text;
  v_val  record;
begin
  select * into v_e from public.process_fee_entries where id = p_entry_id for update;
  if not found then
    raise exception 'Lançamento não encontrado' using errcode = 'P0002';
  end if;
  select * into v from private.fee_process(v_e.legal_process_id);
  v_side := case when v.legal_process_id is null then null else private.fee_actor_side(v_e.partner_organization_id) end;
  if v_side is null then
    raise exception 'Lançamento não encontrado' using errcode = 'P0002';
  end if;
  if v_side <> v_e.side then
    raise exception 'Só quem lançou corrige o lançamento' using errcode = '42501';
  end if;
  if v.finalized_at is not null then
    raise exception 'Processo finalizado: reabra para alterar' using errcode = '23514';
  end if;
  if v_e.status not in ('PENDING', 'CONTESTED') then
    raise exception 'Lançamento confirmado ou cancelado não muda: cancele e lance de novo' using errcode = '23514';
  end if;
  select * into v_val from private.fee_entry_values(p_data);
  if v_val.kind <> v_e.kind then
    raise exception 'Entrada continua entrada e repasse continua repasse' using errcode = '22023';
  end if;
  perform private.fee_check_proof(v_val.proof, v_e.legal_process_id, v_e.partner_organization_id);

  update public.process_fee_entries
     set fee_type = v_val.fee_type, in_split = v_val.in_split, amount = v_val.amount, occurred_on = v_val.occurred_on,
         notes = v_val.notes, proof_document_id = v_val.proof,
         status = case when v_e.partner_organization_id is null then 'CONFIRMED' else 'PENDING' end,
         contest_reason = null, decided_by = null, decided_at = null, updated_by = auth.uid()
   where id = p_entry_id;

  perform private.record_audit_event('PROCESS_FEE_ENTRY_UPDATED', 'process_fee_entries', p_entry_id,
    jsonb_build_object('legal_process_id', v_e.legal_process_id, 'amount', v_val.amount, 'previous_status', v_e.status));
  if v_e.partner_organization_id is not null then
    perform private.fee_notify(private.fee_other_side(v_side), v_e.partner_organization_id, 'FEE_ENTRY_PENDING',
      'Confirme (corrigido): ' || private.fee_entry_label(v_e.kind, v_val.fee_type) || ' de ' || private.brl(v_val.amount),
      'O lançamento no processo "' || v.title || '" foi corrigido. Confira e confirme ou conteste.',
      'WARNING', 'fee-entry:' || p_entry_id || ':' || extract(epoch from now())::text, v_e.legal_case_id, v_e.legal_process_id);
  end if;
end
$$;

-- A outra parte confirma ou contesta (com motivo).
create or replace function public.decide_process_fee_entry(p_entry_id uuid, p_confirm boolean, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e      public.process_fee_entries%rowtype;
  v        record;
  v_side   text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_e from public.process_fee_entries where id = p_entry_id for update;
  if not found then
    raise exception 'Lançamento não encontrado' using errcode = 'P0002';
  end if;
  select * into v from private.fee_process(v_e.legal_process_id);
  v_side := case when v.legal_process_id is null then null else private.fee_actor_side(v_e.partner_organization_id) end;
  if v_side is null then
    raise exception 'Lançamento não encontrado' using errcode = 'P0002';
  end if;
  if v_side = v_e.side then
    raise exception 'Quem confirma é a outra parte' using errcode = '42501';
  end if;
  if v_e.status <> 'PENDING' then
    raise exception 'Este lançamento não está aguardando confirmação' using errcode = '23514';
  end if;
  if not coalesce(p_confirm, false) and v_reason is null then
    raise exception 'Diga o motivo da contestação' using errcode = '22023';
  end if;
  if length(v_reason) > 2000 then
    raise exception 'Motivo longo demais (até 2.000 caracteres)' using errcode = '22023';
  end if;

  update public.process_fee_entries
     set status = case when p_confirm then 'CONFIRMED' else 'CONTESTED' end,
         decided_by = auth.uid(), decided_at = now(),
         contest_reason = case when p_confirm then null else v_reason end
   where id = p_entry_id;

  perform private.record_audit_event(case when p_confirm then 'PROCESS_FEE_ENTRY_CONFIRMED' else 'PROCESS_FEE_ENTRY_CONTESTED' end,
    'process_fee_entries', p_entry_id, jsonb_build_object('legal_process_id', v_e.legal_process_id, 'reason', v_reason));
  perform private.fee_notify(v_e.side, v_e.partner_organization_id,
    case when p_confirm then 'FEE_ENTRY_CONFIRMED' else 'FEE_ENTRY_CONTESTED' end,
    case when p_confirm then 'Confirmado: ' else 'Contestado: ' end
      || private.fee_entry_label(v_e.kind, v_e.fee_type) || ' de ' || private.brl(v_e.amount),
    case when p_confirm then 'A outra parte confirmou o lançamento no processo "' || v.title || '".'
         else 'A outra parte contestou o lançamento no processo "' || v.title || '". Motivo: ' || v_reason || '. Corrija ou cancele.' end,
    case when p_confirm then 'INFO' else 'WARNING' end,
    'fee-decided:' || p_entry_id || ':' || extract(epoch from now())::text, v_e.legal_case_id, v_e.legal_process_id);
end
$$;

-- Cancela (com motivo): quem lançou ou o ADMIN do escritório. Fica no extrato, riscado.
create or replace function public.cancel_process_fee_entry(p_entry_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e      public.process_fee_entries%rowtype;
  v        record;
  v_side   text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_e from public.process_fee_entries where id = p_entry_id for update;
  if not found then
    raise exception 'Lançamento não encontrado' using errcode = 'P0002';
  end if;
  select * into v from private.fee_process(v_e.legal_process_id);
  v_side := case when v.legal_process_id is null then null else private.fee_actor_side(v_e.partner_organization_id) end;
  if v_side is null then
    raise exception 'Lançamento não encontrado' using errcode = 'P0002';
  end if;
  if v_side <> v_e.side and v_side <> 'OWNER' then
    raise exception 'Só quem lançou cancela o lançamento' using errcode = '42501';
  end if;
  if v.finalized_at is not null then
    raise exception 'Processo finalizado: reabra para alterar' using errcode = '23514';
  end if;
  if v_e.status = 'CANCELLED' then
    raise exception 'Lançamento já cancelado' using errcode = '23514';
  end if;
  if v_reason is null then
    raise exception 'Diga o motivo do cancelamento' using errcode = '22023';
  end if;
  if length(v_reason) > 2000 then
    raise exception 'Motivo longo demais (até 2.000 caracteres)' using errcode = '22023';
  end if;

  update public.process_fee_entries
     set status = 'CANCELLED', cancelled_by = auth.uid(), cancelled_at = now(), cancellation_reason = v_reason
   where id = p_entry_id;

  perform private.record_audit_event('PROCESS_FEE_ENTRY_CANCELLED', 'process_fee_entries', p_entry_id,
    jsonb_build_object('legal_process_id', v_e.legal_process_id, 'previous_status', v_e.status, 'reason', v_reason));
  if v_e.partner_organization_id is not null then
    perform private.fee_notify(private.fee_other_side(v_side), v_e.partner_organization_id, 'FEE_ENTRY_CANCELLED',
      'Cancelado: ' || private.fee_entry_label(v_e.kind, v_e.fee_type) || ' de ' || private.brl(v_e.amount),
      'Um lançamento do processo "' || v.title || '" foi cancelado. Motivo: ' || v_reason,
      'INFO', 'fee-cancel:' || p_entry_id, v_e.legal_case_id, v_e.legal_process_id);
  end if;
end
$$;

-- ═════════════════════════════ 8. finalizar e reabrir ════════════════════

-- Só o ADMIN do escritório. Exige a confirmação de arquivamento; bloqueia com
-- lançamento aguardando ou contestado; devolve os avisos sem finalizar enquanto
-- p_confirm_warnings não vier true.
create or replace function public.finalize_process_fees(p_process_id uuid, p_confirm_warnings boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v        record;
  v_t      jsonb;
  v_c      jsonb;
  v_warn   text[] := '{}';
  v_bal    numeric;
begin
  if auth.uid() is null or not private.is_admin() then
    raise exception 'Somente o administrador do escritório finaliza o processo' using errcode = '42501';
  end if;
  select * into v from private.fee_process(p_process_id);
  if v.legal_process_id is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if v.finalized_at is not null then
    raise exception 'Processo já finalizado' using errcode = '23514';
  end if;
  if not exists (
    select 1
    from public.process_documents pd
    join public.documents d on d.id = pd.document_id
    where pd.legal_process_id = p_process_id and d.category = 'ARCHIVE_CONFIRMATION' and d.deleted_at is null
      and exists (select 1 from public.document_versions dv where dv.document_id = d.id)
  ) then
    raise exception 'Anexe a confirmação de arquivamento nos documentos do processo antes de finalizar' using errcode = '23514';
  end if;
  if exists (select 1 from public.process_fee_entries e where e.legal_process_id = p_process_id and e.status in ('PENDING', 'CONTESTED')) then
    raise exception 'Há lançamentos aguardando confirmação ou contestados: resolva antes de finalizar' using errcode = '23514';
  end if;

  v_t := private.fee_totals(p_process_id, v.owner_percentage, true);
  v_bal := (v_t ->> 'balance')::numeric;
  if v.partner_organization_id is not null and v_bal > 0 then
    v_warn := v_warn || ('O acerto não está zerado: o escritório ainda deve ' || private.brl(v_bal) || ' ao parceiro.');
  elsif v.partner_organization_id is not null and v_bal < 0 then
    v_warn := v_warn || ('O acerto não está zerado: o parceiro ainda deve ' || private.brl(-v_bal) || ' ao escritório.');
  end if;
  if v.partner_organization_id is not null and (v_t ->> 'split_total')::numeric > 0 and (v_t ->> 'transfers')::int = 0 then
    v_warn := v_warn || 'Há entradas e nenhum repasse lançado. Se cada lado recebeu direto a sua parte, está certo.'::text;
  end if;
  if (v_t ->> 'contractual')::numeric = 0 then
    v_warn := v_warn || 'Nenhum honorário contratual lançado.'::text;
  end if;
  if (v_t ->> 'succumbency')::numeric = 0 then
    v_warn := v_warn || 'Nenhum honorário de sucumbência lançado.'::text;
  end if;

  if cardinality(v_warn) > 0 and not coalesce(p_confirm_warnings, false) then
    return jsonb_build_object('finalized', false, 'warnings', to_jsonb(v_warn));
  end if;

  insert into public.legal_process_internal_details (legal_process_id, fees_finalized_at, fees_finalized_by, fees_status_before_finalize)
  values (p_process_id, now(), auth.uid(), v.status)
  on conflict (legal_process_id) do update
    set fees_finalized_at = excluded.fees_finalized_at, fees_finalized_by = excluded.fees_finalized_by,
        fees_status_before_finalize = excluded.fees_status_before_finalize;
  update public.legal_processes set status = 'RECEIVED' where id = p_process_id and status <> 'RECEIVED';

  perform private.record_audit_event('PROCESS_FEES_FINALIZED', 'legal_processes', p_process_id,
    jsonb_build_object('from_status', v.status, 'warnings', to_jsonb(v_warn), 'totals', v_t));
  if v.partner_organization_id is not null then
    perform private.fee_notify('PARTNER', v.partner_organization_id, 'PROCESS_FEES_FINALIZED',
      'Processo finalizado: ' || v.title,
      'O escritório finalizou o processo: arquivado e honorários acertados.',
      'INFO', 'fee-finalized:' || p_process_id || ':' || extract(epoch from now())::text, v.legal_case_id, p_process_id);
  end if;
  return jsonb_build_object('finalized', true, 'warnings', to_jsonb(v_warn));
end
$$;

-- Reabre (ADMIN do escritório, com motivo): o processo volta ao status de antes.
create or replace function public.reopen_process_fees(p_process_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v        record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if auth.uid() is null or not private.is_admin() then
    raise exception 'Somente o administrador do escritório reabre o processo' using errcode = '42501';
  end if;
  select * into v from private.fee_process(p_process_id);
  if v.legal_process_id is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if v.finalized_at is null then
    raise exception 'O processo não está finalizado' using errcode = '23514';
  end if;
  if v_reason is null then
    raise exception 'Diga o motivo da reabertura' using errcode = '22023';
  end if;
  update public.legal_process_internal_details
     set fees_finalized_at = null, fees_finalized_by = null, fees_status_before_finalize = null
   where legal_process_id = p_process_id;
  update public.legal_processes
     set status = coalesce(nullif(v.status_before_finalize, 'RECEIVED'), 'ACTIVE')
   where id = p_process_id and status = 'RECEIVED';
  perform private.record_audit_event('PROCESS_FEES_REOPENED', 'legal_processes', p_process_id,
    jsonb_build_object('reason', v_reason, 'to_status', coalesce(nullif(v.status_before_finalize, 'RECEIVED'), 'ACTIVE')));
end
$$;

-- ═════════════════════════════ 9. Financeiro geral ═══════════════════════

-- Lista do extrato (ADMIN: tudo; PARTNER_ADMIN: só do próprio escritório).
-- Filtros (todos opcionais): status, awaiting_me, kind, fee_type, process_id,
-- from, to (data do lançamento), search (cliente, título ou CNJ).
create or replace function public.list_process_fee_entries(p_filters jsonb default '{}', p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner   boolean := auth.uid() is not null and private.is_admin();
  v_org     uuid := case when auth.uid() is not null and private.is_partner_admin() then private.current_partner_organization_id() end;
  v_me      text;
  f         jsonb := coalesce(p_filters, '{}');
  v_status  text := nullif(f ->> 'status', '');
  v_await   boolean := coalesce((f ->> 'awaiting_me')::boolean, false);
  v_kind    text := nullif(f ->> 'kind', '');
  v_type    text := nullif(f ->> 'fee_type', '');
  v_proc    uuid := nullif(f ->> 'process_id', '')::uuid;
  v_from    date := nullif(f ->> 'from', '')::date;
  v_to      date := nullif(f ->> 'to', '')::date;
  v_search  text := nullif(btrim(coalesce(f ->> 'search', '')), '');
  v_digits  text;
  v_limit   integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset  integer := greatest(coalesce(p_offset, 0), 0);
  v_total   integer;
  v_items   jsonb;
begin
  if not v_owner and v_org is null then
    raise exception 'Somente administradores veem os honorários' using errcode = '42501';
  end if;
  v_me := case when v_owner then 'OWNER' else 'PARTNER' end;
  v_digits := nullif(regexp_replace(coalesce(v_search, ''), '\D', '', 'g'), '');

  with base as (
    select e.*, p.cnj_number, coalesce(nullif(btrim(p.title), ''), c.title) as process_title,
           coalesce(icd.full_name, ccd.legal_name) as client_name, o.name as partner_name
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    join public.legal_cases c on c.id = e.legal_case_id and c.deleted_at is null
    left join public.individual_client_details icd on icd.client_id = c.client_id
    left join public.company_client_details ccd on ccd.client_id = c.client_id
    left join public.organizations o on o.id = e.partner_organization_id
    where (v_owner or e.partner_organization_id = v_org)
      and (v_status is null or e.status = v_status)
      and (not v_await or (e.status = 'PENDING' and e.side <> v_me))
      and (v_kind is null or e.kind = v_kind)
      and (v_type is null or e.fee_type = v_type)
      and (v_proc is null or e.legal_process_id = v_proc)
      and (v_from is null or e.occurred_on >= v_from)
      and (v_to is null or e.occurred_on <= v_to)
      and (v_search is null
           or coalesce(icd.full_name, ccd.legal_name, '') ilike '%' || v_search || '%'
           or coalesce(p.title, c.title, '') ilike '%' || v_search || '%'
           or (v_digits is not null and length(v_digits) >= 4 and p.cnj_number like '%' || v_digits || '%'))
  ), page as (
    select * from base order by occurred_on desc, sequence desc limit v_limit offset v_offset
  )
  select (select count(*) from base),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', pg.id, 'process_id', pg.legal_process_id, 'legal_case_id', pg.legal_case_id,
           'cnj_number', pg.cnj_number, 'process_title', pg.process_title, 'client_name', pg.client_name,
           'partner_name', pg.partner_name, 'kind', pg.kind, 'fee_type', pg.fee_type, 'in_split', pg.in_split,
           'side', pg.side, 'amount', pg.amount, 'occurred_on', pg.occurred_on, 'notes', pg.notes, 'status', pg.status,
           'proof_document_id', pg.proof_document_id, 'proof_title', pdoc.title,
           'created_by_name', cb.full_name, 'created_at', pg.created_at,
           'decided_by_name', db.full_name, 'decided_at', pg.decided_at, 'contest_reason', pg.contest_reason,
           'cancelled_at', pg.cancelled_at, 'cancellation_reason', pg.cancellation_reason)
           order by pg.occurred_on desc, pg.sequence desc), '[]'::jsonb)
    into v_total, v_items
  from page pg
  left join public.documents pdoc on pdoc.id = pg.proof_document_id and pdoc.deleted_at is null
  left join public.profiles cb on cb.id = pg.created_by
  left join public.profiles db on db.id = pg.decided_by;

  return jsonb_build_object('total', coalesce(v_total, 0), 'items', v_items, 'viewer_side', v_me);
end
$$;

-- Indicadores (mesmo escopo da lista). Recebido = entradas CONFIRMADAS no
-- período; "minha parte" usa a divisão atual de cada processo; o acerto conta
-- aguardando + confirmado, de todo o período.
create or replace function public.fee_summary(p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner   boolean := auth.uid() is not null and private.is_admin();
  v_org     uuid := case when auth.uid() is not null and private.is_partner_admin() then private.current_partner_organization_id() end;
  v_me      text;
  v_today   date := (now() at time zone 'America/Sao_Paulo')::date;
  v_res     jsonb;
  v_bal     jsonb;
  v_monthly jsonb;
begin
  if not v_owner and v_org is null then
    raise exception 'Somente administradores veem os honorários' using errcode = '42501';
  end if;
  v_me := case when v_owner then 'OWNER' else 'PARTNER' end;

  with e as (
    select e.*, fp.owner_percentage, fp.partner_percentage
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    cross join lateral private.fee_process(e.legal_process_id) fp
    where (v_owner or e.partner_organization_id = v_org)
  )
  select jsonb_build_object(
    'received',    coalesce(sum(amount) filter (where r), 0)::numeric(14,2),
    'contractual', coalesce(sum(amount) filter (where r and fee_type = 'CONTRACTUAL'), 0)::numeric(14,2),
    'succumbency', coalesce(sum(amount) filter (where r and fee_type = 'SUCCUMBENCY'), 0)::numeric(14,2),
    'other',       coalesce(sum(amount) filter (where r and fee_type = 'OTHER'), 0)::numeric(14,2),
    'my_share',    coalesce(sum(case
                     when not r then 0
                     when in_split then round(amount * (case when v_me = 'OWNER' then owner_percentage else partner_percentage end) / 100, 2)
                     when side = v_me then amount else 0 end), 0)::numeric(14,2),
    'awaiting_me',    count(*) filter (where status = 'PENDING' and side <> v_me),
    'awaiting_other', count(*) filter (where status = 'PENDING' and side = v_me),
    'contested',      count(*) filter (where status = 'CONTESTED'),
    'entries',        count(*) filter (where status <> 'CANCELLED'))
    into v_res
  from (
    select e.*, (e.kind = 'ENTRY' and e.status = 'CONFIRMED'
                 and (p_from is null or e.occurred_on >= p_from) and (p_to is null or e.occurred_on <= p_to)) as r
    from e
  ) x;

  -- Acerto por processo: quanto eu devo e quanto me devem.
  select jsonb_build_object(
    'i_owe',      coalesce(sum(case when v_me = 'OWNER' then greatest(b, 0) else greatest(-b, 0) end), 0)::numeric(14,2),
    'owed_to_me', coalesce(sum(case when v_me = 'OWNER' then greatest(-b, 0) else greatest(b, 0) end), 0)::numeric(14,2),
    'processes_open', count(*) filter (where b <> 0))
    into v_bal
  from (
    select (private.fee_totals(pr.id, fp.owner_percentage) ->> 'balance')::numeric as b
    from (select distinct e.legal_process_id as id from public.process_fee_entries e
          where (v_owner or e.partner_organization_id = v_org) and e.partner_organization_id is not null) pr
    cross join lateral private.fee_process(pr.id) fp
    where fp.legal_process_id is not null
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m.month, 'YYYY-MM'), 'amount', coalesce(s.amount, 0)::numeric(14,2)) order by m.month), '[]'::jsonb)
    into v_monthly
  from generate_series(date_trunc('month', v_today::timestamp) - interval '11 months', date_trunc('month', v_today::timestamp), interval '1 month') as m(month)
  left join lateral (
    select sum(e.amount) as amount
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    where (v_owner or e.partner_organization_id = v_org)
      and e.kind = 'ENTRY' and e.status = 'CONFIRMED'
      and e.occurred_on >= m.month::date and e.occurred_on < (m.month + interval '1 month')::date
  ) s on true;

  return v_res || v_bal || jsonb_build_object('viewer_side', v_me, 'monthly', v_monthly);
end
$$;

-- ═════════════════════════════ 10. avisos ════════════════════════════════

-- 043 + os avisos de honorários (093) na categoria FINANCE.
create or replace function private.notification_category(p_type text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_type in ('CASE_SUBMITTED', 'CASE_ASSIGNED', 'CASE_ACCEPTED', 'CASE_REJECTED', 'CASE_UPDATE',
                    'CASE_DOCUMENTS_PENDING', 'CASE_READY_FOR_ANALYSIS', 'CASE_WAITING_REVIEW', 'CASE_LAWYER_REQUIRED') then 'CASES'
    when p_type in ('DEADLINE', 'DEADLINE_CREATED', 'DEADLINE_ASSIGNED', 'DEADLINE_DUE_SOON', 'DEADLINE_OVERDUE', 'TASK_OVERDUE') then 'DEADLINES'
    when p_type in ('DOCUMENT_MISSING', 'DOCUMENT_REQUESTED', 'DOCUMENT_RECEIVED') then 'DOCUMENTS'
    when p_type in ('REVIEW_WAITING', 'REVIEW_ASSIGNED', 'REVIEW_DECIDED') then 'REVIEWS'
    when p_type in ('PARTNER_REQUEST_CREATED', 'PARTNER_REQUEST_REPLY') then 'PARTNER_REQUESTS'
    when p_type in ('ANALYSIS_SENT', 'ANALYSIS_COMPLETED', 'ANALYSIS_FAILED', 'ANALYSIS_READY_FOR_REVIEW',
                    'AGENT_INTERVENTION', 'AGENT_RUN_ATTENTION') then 'ANALYSES'
    when p_type in ('PARTNER_TRANSFER_REGISTERED', 'PARTNER_TRANSFER_PAID',
                    'FEE_ENTRY_PENDING', 'FEE_ENTRY_CONFIRMED', 'FEE_ENTRY_CONTESTED', 'FEE_ENTRY_CANCELLED',
                    'FEE_SPLIT_CHANGED', 'PROCESS_FEES_FINALIZED') then 'FINANCE'
    when p_type in ('MFA_RESET', 'ROLE_CHANGED', 'SECURITY_NOTICE') then 'SECURITY'
    when p_type in ('PUBLICATION_RECEIVED', 'PUBLICATION_CANCELLED', 'PROCESS_MOVEMENT', 'JUDICIAL_SYNC_FAILED') then 'JUDICIAL'
    else 'OTHER'
  end
$$;

-- ═════════════════════════════ 11. visão por processo ════════════════════
-- Mesmas colunas da 064, na mesma ordem; o dinheiro passa a vir do extrato:
--   fee_amount / fee_percentage  contratual esperado (fee_amount ou % sobre o valor final/da causa) e o % (padrão 30)
--   fee_*_share                  divisão do contratual esperado
--   contracted                   esperado: contratual + sucumbência (10%)
--   received                     entradas confirmadas
--   open_balance                 esperado − recebido (mínimo 0)
--   overdue                      o que o escritório ainda deve repassar ao parceiro (acerto)
--   agreement_count              lançamentos não cancelados
--   received_*_share             divisão das entradas confirmadas
create or replace view public.process_finance_overview
with (security_invoker = true)
as
select
  p.id                                   as legal_process_id,
  p.legal_case_id,
  c.client_id,
  coalesce(icd.full_name, ccd.legal_name) as client_name,
  p.cnj_number,
  coalesce(nullif(btrim(p.title), ''), c.title) as display_title,
  c.title                                as case_title,
  p.status,
  p.phase,
  p.created_at,
  p.case_value,
  x.contractual::public.money_amount as fee_amount,
  coalesce(d.fee_percentage, 30)::public.percentage as fee_percentage,
  cpa.partner_organization_id,
  coalesce(cpa.partner_percentage, 0)::numeric(5,2) as partner_percentage,
  coalesce(cpa.owner_percentage, 100)::numeric(5,2) as owner_percentage,
  round(coalesce(x.contractual, 0) * coalesce(cpa.owner_percentage, 100) / 100, 2)::numeric(14,2) as fee_owner_share,
  round(coalesce(x.contractual, 0) * coalesce(cpa.partner_percentage, 0) / 100, 2)::numeric(14,2)  as fee_partner_share,
  coalesce(x.expected, 0)::numeric(14,2)       as contracted,
  coalesce(fe.received, 0)::numeric(14,2)      as received,
  greatest(coalesce(x.expected, 0) - coalesce(fe.received, 0), 0)::numeric(14,2) as open_balance,
  greatest(coalesce(fe.owner_owes, 0), 0)::numeric(14,2) as overdue,
  coalesce(fe.entries, 0)::int                 as agreement_count,
  round(coalesce(fe.split_received, 0) * coalesce(cpa.partner_percentage, 0) / 100, 2)::numeric(14,2) as received_partner_share,
  (coalesce(fe.received, 0) - round(coalesce(fe.split_received, 0) * coalesce(cpa.partner_percentage, 0) / 100, 2))::numeric(14,2) as received_owner_share,
  coalesce(ex.total, 0)::numeric(14,2)         as expenses_total,
  coalesce(ex.paid, 0)::numeric(14,2)          as expenses_paid,
  coalesce(ex.open, 0)::numeric(14,2)          as expenses_open,
  coalesce(ex.reimbursable, 0)::numeric(14,2)  as expenses_reimbursable,
  coalesce(ex.count, 0)::int                   as expense_count,
  (coalesce(fe.received, 0) - round(coalesce(fe.split_received, 0) * coalesce(cpa.partner_percentage, 0) / 100, 2) - coalesce(ex.paid, 0))::numeric(14,2) as net_result
from public.legal_processes p
join public.legal_cases c on c.id = p.legal_case_id
left join public.individual_client_details icd on icd.client_id = c.client_id
left join public.company_client_details ccd on ccd.client_id = c.client_id
left join public.legal_process_internal_details d on d.legal_process_id = p.id
left join public.case_partnership_agreements cpa on cpa.legal_case_id = p.legal_case_id and cpa.cancelled_at is null
-- Esperado só para o ADMIN (security_invoker: para os demais, dinheiro vazio,
-- como antes; o valor da causa é visível a quem vê o processo).
cross join lateral (select (select private.is_admin()) as admin, coalesce(d.final_value, p.case_value) as base) b
cross join lateral (
  select case when not b.admin then null
              else coalesce(d.fee_amount, round(b.base * coalesce(d.fee_percentage, 30) / 100, 2)) end as contractual,
         case when not b.admin or (b.base is null and d.fee_amount is null) then null
              else coalesce(d.fee_amount, round(b.base * coalesce(d.fee_percentage, 30) / 100, 2))
                   + coalesce(round(b.base * 10 / 100, 2), 0) end as expected
) x
left join lateral (
  select sum(e.amount) filter (where e.kind = 'ENTRY' and e.status = 'CONFIRMED')                as received,
         sum(e.amount) filter (where e.kind = 'ENTRY' and e.status = 'CONFIRMED' and e.in_split) as split_received,
         count(*) filter (where e.status <> 'CANCELLED')                                         as entries,
         -- Acerto (aguardando + confirmado): o que o escritório tem − a parte dele.
         sum(case when e.status not in ('PENDING', 'CONFIRMED') then 0
                  when e.kind = 'ENTRY' and e.in_split and e.side = 'OWNER' then e.amount
                  when e.kind = 'TRANSFER' and e.side = 'OWNER' then -e.amount
                  when e.kind = 'TRANSFER' and e.side = 'PARTNER' then e.amount
                  else 0 end)
           - round(coalesce(sum(e.amount) filter (where e.kind = 'ENTRY' and e.in_split and e.status in ('PENDING', 'CONFIRMED')), 0)
                   * coalesce(cpa.owner_percentage, 100) / 100, 2)                               as owner_owes
  from public.process_fee_entries e
  where e.legal_process_id = p.id
) fe on true
left join lateral (
  select sum(e.amount) filter (where e.cancelled_at is null)                              as total,
         sum(e.amount) filter (where e.cancelled_at is null and e.paid_on is not null)    as paid,
         sum(e.amount) filter (where e.cancelled_at is null and e.paid_on is null)        as open,
         sum(e.amount) filter (where e.cancelled_at is null and e.reimbursable)           as reimbursable,
         count(*) filter (where e.cancelled_at is null)                                    as count
  from public.process_expenses e
  where e.legal_process_id = p.id
) ex on true
where p.deleted_at is null;

comment on view public.process_finance_overview is
  'Financeiro por processo (093): valor da causa, honorários esperados (contratual + 10% de sucumbência), recebido (lançamentos confirmados), falta receber, a repassar ao parceiro, despesas e resultado. Só leitura; ADMIN.';

-- ═════════════════════════════ grants ════════════════════════════════════

revoke all on function private.brl(numeric) from public, anon, authenticated;
revoke all on function private.fee_process(uuid) from public, anon, authenticated;
revoke all on function private.fee_actor_side(uuid) from public, anon, authenticated;
revoke all on function private.fee_totals(uuid, numeric, boolean) from public, anon, authenticated;
revoke all on function private.fee_notify(text, uuid, text, text, text, text, text, uuid, uuid) from public, anon, authenticated;
revoke all on function private.fee_check_proof(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function private.fee_entry_values(jsonb) from public, anon, authenticated;
revoke all on function private.fee_entry_label(text, text) from public, anon, authenticated;
revoke all on function private.fee_other_side(text) from public, anon, authenticated;

revoke all on function public.get_process_fees(uuid) from public, anon;
grant execute on function public.get_process_fees(uuid) to authenticated;
revoke all on function public.save_process_fee_terms(uuid, numeric, numeric) from public, anon;
grant execute on function public.save_process_fee_terms(uuid, numeric, numeric) to authenticated;
revoke all on function public.set_process_fee_split(uuid, numeric, text) from public, anon;
grant execute on function public.set_process_fee_split(uuid, numeric, text) to authenticated;
revoke all on function public.create_process_fee_entry(uuid, jsonb, uuid) from public, anon;
grant execute on function public.create_process_fee_entry(uuid, jsonb, uuid) to authenticated;
revoke all on function public.update_process_fee_entry(uuid, jsonb) from public, anon;
grant execute on function public.update_process_fee_entry(uuid, jsonb) to authenticated;
revoke all on function public.decide_process_fee_entry(uuid, boolean, text) from public, anon;
grant execute on function public.decide_process_fee_entry(uuid, boolean, text) to authenticated;
revoke all on function public.cancel_process_fee_entry(uuid, text) from public, anon;
grant execute on function public.cancel_process_fee_entry(uuid, text) to authenticated;
revoke all on function public.finalize_process_fees(uuid, boolean) from public, anon;
grant execute on function public.finalize_process_fees(uuid, boolean) to authenticated;
revoke all on function public.reopen_process_fees(uuid, text) from public, anon;
grant execute on function public.reopen_process_fees(uuid, text) to authenticated;
revoke all on function public.list_process_fee_entries(jsonb, integer, integer) from public, anon;
grant execute on function public.list_process_fee_entries(jsonb, integer, integer) to authenticated;
revoke all on function public.fee_summary(date, date) from public, anon;
grant execute on function public.fee_summary(date, date) to authenticated;
