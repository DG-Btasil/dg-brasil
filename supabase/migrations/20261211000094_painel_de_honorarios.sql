-- ════════════════════════════════════════════════════════════════════════
-- 094 · Painel do Financeiro (visão geral do escritório)
--
-- A visão geral junta os indicadores antigos que valiam (valor total das
-- ações, honorários previstos, recebido, falta receber) com os lançamentos de
-- honorários da 093. Tudo somado aqui, numa chamada só, a partir da mesma
-- view por processo (process_finance_overview, 093):
--   • totais do escritório (valor da causa, previsto contratual + sucumbência
--     e a divisão escritório × parceiros, recebido e falta receber);
--   • por parceiro (inclui "sem parceiro"): o filtro do card "Valor total das
--     ações" e o gráfico por parceiro saem daqui, sem outra ida ao banco;
--   • previsto × recebido por tipo de honorário;
--   • recebido por mês (12 meses, fuso de São Paulo), separado por tipo.
-- Só o ADMIN do escritório. Despesas ficam fora (a dona pediu).
-- ════════════════════════════════════════════════════════════════════════

create or replace function public.fee_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today    date := (now() at time zone 'America/Sao_Paulo')::date;
  v_totals   jsonb;
  v_partners jsonb;
  v_types    jsonb;
  v_monthly  jsonb;
begin
  if auth.uid() is null or not private.is_admin() then
    raise exception 'Somente administradores do escritório veem o painel do financeiro' using errcode = '42501';
  end if;

  -- O previsto de cada processo já vem da view: contratual (fee_amount) e
  -- contratual + 10% de sucumbência (contracted). As duas partes seguem a
  -- divisão da parceria.
  select jsonb_build_object(
    'process_count',        count(*),
    'case_value_count',     count(o.case_value),
    'case_value_total',     coalesce(sum(o.case_value), 0)::numeric(14,2),
    'contractual_expected', coalesce(sum(o.fee_amount), 0)::numeric(14,2),
    'succumbency_expected', coalesce(sum(o.contracted - coalesce(o.fee_amount, 0)), 0)::numeric(14,2),
    'expected_total',       coalesce(sum(o.contracted), 0)::numeric(14,2),
    'expected_owner',       coalesce(sum(round(o.contracted * o.owner_percentage / 100, 2)), 0)::numeric(14,2),
    'expected_partner',     coalesce(sum(round(o.contracted * o.partner_percentage / 100, 2)), 0)::numeric(14,2),
    'received_total',       coalesce(sum(o.received), 0)::numeric(14,2),
    'received_owner',       coalesce(sum(o.received_owner_share), 0)::numeric(14,2),
    'received_partner',     coalesce(sum(o.received_partner_share), 0)::numeric(14,2),
    'open_total',           coalesce(sum(o.open_balance), 0)::numeric(14,2),
    'processes_with_entries', count(*) filter (where o.agreement_count > 0))
    into v_totals
  from public.process_finance_overview o;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.case_value_total desc, x.name nulls last), '[]'::jsonb)
    into v_partners
  from (
    select o.partner_organization_id,
           org.name,
           count(*)                                    as process_count,
           coalesce(sum(o.case_value), 0)::numeric(14,2) as case_value_total,
           coalesce(sum(o.contracted), 0)::numeric(14,2) as expected_total,
           coalesce(sum(o.received), 0)::numeric(14,2)   as received_total
    from public.process_finance_overview o
    left join public.organizations org on org.id = o.partner_organization_id
    group by o.partner_organization_id, org.name
  ) x;

  with r as (
    select e.fee_type, sum(e.amount) as amount
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    where e.kind = 'ENTRY' and e.status = 'CONFIRMED'
    group by e.fee_type
  )
  select jsonb_build_array(
    jsonb_build_object('fee_type', 'CONTRACTUAL', 'expected', v_totals -> 'contractual_expected',
                       'received', coalesce((select amount from r where fee_type = 'CONTRACTUAL'), 0)::numeric(14,2)),
    jsonb_build_object('fee_type', 'SUCCUMBENCY', 'expected', v_totals -> 'succumbency_expected',
                       'received', coalesce((select amount from r where fee_type = 'SUCCUMBENCY'), 0)::numeric(14,2)),
    jsonb_build_object('fee_type', 'OTHER', 'expected', 0,
                       'received', coalesce((select amount from r where fee_type = 'OTHER'), 0)::numeric(14,2)))
    into v_types;

  select coalesce(jsonb_agg(jsonb_build_object(
           'month',       to_char(m.month, 'YYYY-MM'),
           'contractual', coalesce(s.contractual, 0)::numeric(14,2),
           'succumbency', coalesce(s.succumbency, 0)::numeric(14,2),
           'other',       coalesce(s.other, 0)::numeric(14,2)) order by m.month), '[]'::jsonb)
    into v_monthly
  from generate_series(date_trunc('month', v_today::timestamp) - interval '11 months', date_trunc('month', v_today::timestamp), interval '1 month') as m(month)
  left join lateral (
    select sum(e.amount) filter (where e.fee_type = 'CONTRACTUAL') as contractual,
           sum(e.amount) filter (where e.fee_type = 'SUCCUMBENCY') as succumbency,
           sum(e.amount) filter (where e.fee_type = 'OTHER')       as other
    from public.process_fee_entries e
    join public.legal_processes p on p.id = e.legal_process_id and p.deleted_at is null
    where e.kind = 'ENTRY' and e.status = 'CONFIRMED'
      and e.occurred_on >= m.month::date and e.occurred_on < (m.month + interval '1 month')::date
  ) s on true;

  return v_totals || jsonb_build_object('by_partner', v_partners, 'by_type', v_types, 'monthly', v_monthly);
end
$$;

comment on function public.fee_dashboard() is
  'Painel do Financeiro (094): valor total das ações, honorários previstos e recebidos (escritório × parceiros), por parceiro, por tipo e por mês. Só ADMIN do escritório.';

revoke all on function public.fee_dashboard() from public, anon;
grant execute on function public.fee_dashboard() to authenticated;
