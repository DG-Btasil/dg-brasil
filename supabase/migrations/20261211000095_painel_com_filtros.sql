-- ════════════════════════════════════════════════════════════════════════
-- 095 · Painel do Financeiro com filtros (período e parceiro)
--
-- A dona pediu o painel "como no Power BI": filtro de ano, mês e parceiro no
-- topo da visão geral, e TODOS os indicadores e gráficos mudam juntos. A 094
-- (sem parâmetros) dá lugar a esta, com os mesmos campos e mais:
--
--   Período (p_from..p_to, opcional):
--     • processos do período: pela data de distribuição; sem ela, pela data
--       de cadastro (fuso de São Paulo). Valem para valor total das ações,
--       previsto e falta receber (o que falta dos processos daquele período);
--     • recebido no período: lançamentos confirmados pela data do lançamento
--       (regime de caixa), de qualquer processo;
--     • recebido por mês: os 12 meses do ano do filtro (sem filtro, os
--       últimos 12 meses).
--   Parceiro (p_partner ou p_without_partner, opcional): vale para tudo,
--   menos as linhas "por parceiro", que continuam com todos os parceiros
--   (a tela destaca o escolhido, como um filtro cruzado).
--   Situação atual (acerto, aguardando, contestados): só o filtro de
--   parceiro; período não se aplica a saldo.
--
-- Também devolve as opções dos filtros: anos com dados e a lista de parceiros.
-- Só o ADMIN do escritório.
-- ════════════════════════════════════════════════════════════════════════

drop function if exists public.fee_dashboard();

create or replace function public.fee_dashboard(
  p_from            date    default null,
  p_to              date    default null,
  p_partner         uuid    default null,
  p_without_partner boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today    date := (now() at time zone 'America/Sao_Paulo')::date;
  v_wo       boolean := coalesce(p_without_partner, false) and p_partner is null;
  v_start    date;
  v_totals   jsonb;
  v_received jsonb;
  v_partners jsonb;
  v_types    jsonb;
  v_monthly  jsonb;
  v_now      jsonb;
  v_options  jsonb;
begin
  if auth.uid() is null or not private.is_admin() then
    raise exception 'Somente administradores do escritório veem o painel do financeiro' using errcode = '42501';
  end if;
  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'Período inválido: o início é depois do fim' using errcode = '22023';
  end if;

  -- 1. Processos do período e do parceiro: valor das ações, previsto, falta receber.
  with procs as (
    select o.*, coalesce(p.distribution_date, (p.created_at at time zone 'America/Sao_Paulo')::date) as ref_date
    from public.process_finance_overview o
    join public.legal_processes p on p.id = o.legal_process_id
  ), sel as (
    select * from procs
    where (p_from is null or ref_date >= p_from) and (p_to is null or ref_date <= p_to)
      and (p_partner is null or partner_organization_id = p_partner)
      and (not v_wo or partner_organization_id is null)
  )
  select jsonb_build_object(
    'process_count',          count(*),
    'case_value_count',       count(case_value),
    'case_value_total',       coalesce(sum(case_value), 0)::numeric(14,2),
    'contractual_expected',   coalesce(sum(fee_amount), 0)::numeric(14,2),
    'succumbency_expected',   coalesce(sum(contracted - coalesce(fee_amount, 0)), 0)::numeric(14,2),
    'expected_total',         coalesce(sum(contracted), 0)::numeric(14,2),
    'expected_owner',         coalesce(sum(round(contracted * owner_percentage / 100, 2)), 0)::numeric(14,2),
    'expected_partner',       coalesce(sum(round(contracted * partner_percentage / 100, 2)), 0)::numeric(14,2),
    'open_total',             coalesce(sum(open_balance), 0)::numeric(14,2),
    'processes_with_entries', count(*) filter (where agreement_count > 0))
    into v_totals
  from sel;

  -- 2. Recebido no período (caixa), com a parte de cada lado pela divisão do processo.
  with rec as (
    select e.fee_type, e.amount, e.in_split, e.side, e.occurred_on, e.partner_organization_id, fp.owner_percentage, fp.partner_percentage
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    cross join lateral private.fee_process(e.legal_process_id) fp
    where e.kind = 'ENTRY' and e.status = 'CONFIRMED'
      and (p_from is null or e.occurred_on >= p_from) and (p_to is null or e.occurred_on <= p_to)
      and (p_partner is null or e.partner_organization_id = p_partner)
      and (not v_wo or e.partner_organization_id is null)
  )
  select jsonb_build_object(
    'received_total',   coalesce(sum(amount), 0)::numeric(14,2),
    'received_partner', coalesce(sum(case when in_split then round(amount * partner_percentage / 100, 2)
                                          when side = 'PARTNER' then amount else 0 end), 0)::numeric(14,2),
    'received_owner',   coalesce(sum(case when in_split then amount - round(amount * partner_percentage / 100, 2)
                                          when side = 'OWNER' then amount else 0 end), 0)::numeric(14,2),
    'received_contractual', coalesce(sum(amount) filter (where fee_type = 'CONTRACTUAL'), 0)::numeric(14,2),
    'received_succumbency', coalesce(sum(amount) filter (where fee_type = 'SUCCUMBENCY'), 0)::numeric(14,2),
    'received_other',       coalesce(sum(amount) filter (where fee_type = 'OTHER'), 0)::numeric(14,2))
    into v_received
  from rec;

  v_types := jsonb_build_array(
    jsonb_build_object('fee_type', 'CONTRACTUAL', 'expected', v_totals -> 'contractual_expected', 'received', v_received -> 'received_contractual'),
    jsonb_build_object('fee_type', 'SUCCUMBENCY', 'expected', v_totals -> 'succumbency_expected', 'received', v_received -> 'received_succumbency'),
    jsonb_build_object('fee_type', 'OTHER', 'expected', 0, 'received', v_received -> 'received_other'));

  -- 3. Por parceiro (só o período; todos os parceiros, para a tela destacar o escolhido).
  with procs as (
    select o.*, coalesce(p.distribution_date, (p.created_at at time zone 'America/Sao_Paulo')::date) as ref_date
    from public.process_finance_overview o
    join public.legal_processes p on p.id = o.legal_process_id
  ), pp as (
    select partner_organization_id,
           count(*)                                    as process_count,
           coalesce(sum(case_value), 0)::numeric(14,2) as case_value_total,
           coalesce(sum(contracted), 0)::numeric(14,2) as expected_total
    from procs
    where (p_from is null or ref_date >= p_from) and (p_to is null or ref_date <= p_to)
    group by partner_organization_id
  ), pr as (
    select e.partner_organization_id, sum(e.amount)::numeric(14,2) as received_total
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    where e.kind = 'ENTRY' and e.status = 'CONFIRMED'
      and (p_from is null or e.occurred_on >= p_from) and (p_to is null or e.occurred_on <= p_to)
    group by e.partner_organization_id
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.case_value_total desc, x.name nulls last), '[]'::jsonb)
    into v_partners
  from (
    -- Processos e recebido de cada parceiro, juntos (o NULL, "sem parceiro", agrupa numa linha só).
    select u.partner_organization_id,
           org.name,
           sum(u.process_count)::int               as process_count,
           sum(u.case_value_total)::numeric(14,2)  as case_value_total,
           sum(u.expected_total)::numeric(14,2)    as expected_total,
           sum(u.received_total)::numeric(14,2)    as received_total
    from (
      select partner_organization_id, process_count, case_value_total, expected_total, 0::numeric as received_total from pp
      union all
      select partner_organization_id, 0, 0, 0, received_total from pr
    ) u
    left join public.organizations org on org.id = u.partner_organization_id
    group by u.partner_organization_id, org.name
  ) x;

  -- 4. Recebido por mês: o ano do filtro (de janeiro a dezembro) ou os últimos 12 meses.
  v_start := case when p_from is not null then date_trunc('year', p_from::timestamp)::date
                  else (date_trunc('month', v_today::timestamp) - interval '11 months')::date end;
  select coalesce(jsonb_agg(jsonb_build_object(
           'month',       to_char(m.month, 'YYYY-MM'),
           'contractual', coalesce(s.contractual, 0)::numeric(14,2),
           'succumbency', coalesce(s.succumbency, 0)::numeric(14,2),
           'other',       coalesce(s.other, 0)::numeric(14,2)) order by m.month), '[]'::jsonb)
    into v_monthly
  from generate_series(v_start::timestamp, v_start::timestamp + interval '11 months', interval '1 month') as m(month)
  left join lateral (
    select sum(e.amount) filter (where e.fee_type = 'CONTRACTUAL') as contractual,
           sum(e.amount) filter (where e.fee_type = 'SUCCUMBENCY') as succumbency,
           sum(e.amount) filter (where e.fee_type = 'OTHER')       as other
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    where e.kind = 'ENTRY' and e.status = 'CONFIRMED'
      and (p_partner is null or e.partner_organization_id = p_partner)
      and (not v_wo or e.partner_organization_id is null)
      and e.occurred_on >= m.month::date and e.occurred_on < (m.month + interval '1 month')::date
  ) s on true;

  -- 5. Situação atual (só o parceiro): acerto, aguardando e contestados.
  select jsonb_build_object(
    'i_owe',          coalesce(sum(greatest(b, 0)), 0)::numeric(14,2),
    'owed_to_me',     coalesce(sum(greatest(-b, 0)), 0)::numeric(14,2),
    'processes_open', count(*) filter (where b <> 0))
    into v_now
  from (
    select (private.fee_totals(pr.id, fp.owner_percentage) ->> 'balance')::numeric as b
    from (select distinct e.legal_process_id as id
          from public.process_fee_entries e
          where e.partner_organization_id is not null
            and (p_partner is null or e.partner_organization_id = p_partner)
            and not v_wo) pr
    cross join lateral private.fee_process(pr.id) fp
    where fp.legal_process_id is not null
  ) t;

  select v_now || jsonb_build_object(
    'awaiting_me',    count(*) filter (where e.status = 'PENDING' and e.side <> 'OWNER'),
    'awaiting_other', count(*) filter (where e.status = 'PENDING' and e.side = 'OWNER'),
    'contested',      count(*) filter (where e.status = 'CONTESTED'))
    into v_now
  from public.process_fee_entries e
  join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
  where (p_partner is null or e.partner_organization_id = p_partner)
    and (not v_wo or e.partner_organization_id is null);

  -- 6. Opções dos filtros: anos com processo ou lançamento (e o atual) e os parceiros.
  select jsonb_build_object(
    'years', (select coalesce(jsonb_agg(y order by y desc), '[]'::jsonb) from (
                select extract(year from coalesce(p.distribution_date, (p.created_at at time zone 'America/Sao_Paulo')::date))::int as y
                from public.legal_processes p where p.deleted_at is null
                union
                select extract(year from e.occurred_on)::int from public.process_fee_entries e
                union
                select extract(year from v_today)::int) ys),
    'partners', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name), '[]'::jsonb) from (
                   select distinct o.partner_organization_id as id, org.name
                   from public.process_finance_overview o
                   join public.organizations org on org.id = o.partner_organization_id) x),
    'has_without_partner', exists (select 1 from public.process_finance_overview o where o.partner_organization_id is null))
    into v_options;

  return v_totals || v_received || v_now
      || jsonb_build_object('by_partner', v_partners, 'by_type', v_types, 'monthly', v_monthly, 'options', v_options);
end
$$;

comment on function public.fee_dashboard(date, date, uuid, boolean) is
  'Painel do Financeiro (095) com filtros de período e parceiro: valor das ações, previsto e falta receber pelos processos do período; recebido pela data do lançamento; por parceiro, por tipo e por mês; situação atual. Só ADMIN do escritório.';

revoke all on function public.fee_dashboard(date, date, uuid, boolean) from public, anon;
grant execute on function public.fee_dashboard(date, date, uuid, boolean) to authenticated;
