-- ════════════════════════════════════════════════════════════════════════
-- 096 · Aba "Lançamentos" do Financeiro
--
-- A dona pediu, no Financeiro, uma aba para lançar sem abrir o processo:
-- escolher o processo, lançar e ver o histórico com filtros. Vale para o
-- escritório (ADMIN) e para o parceiro (PARTNER_ADMIN, só os processos dele).
--
--   • search_fee_processes(q): busca de processos onde quem chama pode lançar
--     (ADMIN: todos; PARTNER_ADMIN: os do próprio escritório). Diz se o
--     processo tem parceria e se está finalizado.
--   • list_process_fee_entries: mesmos filtros da 093 e mais parceiro
--     (partner_id / without_partner, só para o escritório) e lado (side:
--     quem recebeu ou enviou). Devolve também os totais do recorte (entradas
--     e repasses, sem os cancelados) e a lista de parceiros para o filtro.
-- ════════════════════════════════════════════════════════════════════════

create or replace function public.search_fee_processes(p_query text default null, p_limit integer default 10)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner  boolean := auth.uid() is not null and private.is_admin();
  v_org    uuid := case when auth.uid() is not null and private.is_partner_admin() then private.current_partner_organization_id() end;
  v_q      text := nullif(btrim(coalesce(p_query, '')), '');
  v_digits text;
  v_limit  integer := least(greatest(coalesce(p_limit, 10), 1), 30);
  v_items  jsonb;
begin
  if not v_owner and v_org is null then
    raise exception 'Somente administradores lançam honorários' using errcode = '42501';
  end if;
  v_digits := nullif(regexp_replace(coalesce(v_q, ''), '\D', '', 'g'), '');

  select coalesce(jsonb_agg(to_jsonb(x) order by x.title), '[]'::jsonb)
    into v_items
  from (
    select p.id,
           coalesce(nullif(btrim(p.title), ''), c.title)       as title,
           coalesce(icd.full_name, ccd.legal_name)              as client_name,
           p.cnj_number,
           org.name                                             as partner_name,
           x.org is not null                                    as has_partnership,
           d.fees_finalized_at is not null                      as finalized
    from public.legal_processes p
    join public.legal_cases c on c.id = p.legal_case_id and c.deleted_at is null
    left join public.case_partnership_agreements cpa on cpa.legal_case_id = c.id and cpa.cancelled_at is null
    cross join lateral (select coalesce(cpa.partner_organization_id, c.partner_organization_id) as org) x
    left join public.organizations org on org.id = x.org
    left join public.individual_client_details icd on icd.client_id = c.client_id
    left join public.company_client_details ccd on ccd.client_id = c.client_id
    left join public.legal_process_internal_details d on d.legal_process_id = p.id
    where p.deleted_at is null
      and (v_owner or x.org = v_org)
      and (v_q is null
           or coalesce(icd.full_name, ccd.legal_name, '') ilike '%' || v_q || '%'
           or coalesce(p.title, '') ilike '%' || v_q || '%'
           or c.title ilike '%' || v_q || '%'
           or (v_digits is not null and length(v_digits) >= 4 and p.cnj_number like '%' || v_digits || '%'))
    order by coalesce(nullif(btrim(p.title), ''), c.title)
    limit v_limit
  ) x;

  return v_items;
end
$$;

comment on function public.search_fee_processes(text, integer) is
  'Busca de processos para lançar honorários (096): ADMIN vê todos; PARTNER_ADMIN, os do próprio escritório.';

revoke all on function public.search_fee_processes(text, integer) from public, anon;
grant execute on function public.search_fee_processes(text, integer) to authenticated;

-- Lista com os filtros novos e os totais do recorte (mesma assinatura da 093).
create or replace function public.list_process_fee_entries(p_filters jsonb default '{}', p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner    boolean := auth.uid() is not null and private.is_admin();
  v_org      uuid := case when auth.uid() is not null and private.is_partner_admin() then private.current_partner_organization_id() end;
  v_me       text;
  f          jsonb := coalesce(p_filters, '{}');
  v_status   text := nullif(f ->> 'status', '');
  v_await    boolean := coalesce((f ->> 'awaiting_me')::boolean, false);
  v_kind     text := nullif(f ->> 'kind', '');
  v_type     text := nullif(f ->> 'fee_type', '');
  v_proc     uuid := nullif(f ->> 'process_id', '')::uuid;
  v_from     date := nullif(f ->> 'from', '')::date;
  v_to       date := nullif(f ->> 'to', '')::date;
  v_search   text := nullif(btrim(coalesce(f ->> 'search', '')), '');
  v_side     text := nullif(f ->> 'side', '');
  v_partner  uuid := nullif(f ->> 'partner_id', '')::uuid;
  v_wo       boolean := coalesce((f ->> 'without_partner')::boolean, false);
  v_digits   text;
  v_limit    integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset   integer := greatest(coalesce(p_offset, 0), 0);
  v_total    integer;
  v_sums     jsonb;
  v_items    jsonb;
  v_partners jsonb := '[]'::jsonb;
begin
  if not v_owner and v_org is null then
    raise exception 'Somente administradores veem os honorários' using errcode = '42501';
  end if;
  if v_side is not null and v_side not in ('OWNER', 'PARTNER') then
    raise exception 'Lado inválido' using errcode = '22023';
  end if;
  v_me := case when v_owner then 'OWNER' else 'PARTNER' end;
  -- O parceiro já só vê os dele: os filtros de parceiro valem para o escritório.
  if not v_owner then
    v_partner := null;
    v_wo := false;
  end if;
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
      and (v_side is null or e.side = v_side)
      and (v_partner is null or e.partner_organization_id = v_partner)
      and (not v_wo or e.partner_organization_id is null)
      and (v_search is null
           or coalesce(icd.full_name, ccd.legal_name, '') ilike '%' || v_search || '%'
           or coalesce(p.title, c.title, '') ilike '%' || v_search || '%'
           or (v_digits is not null and length(v_digits) >= 4 and p.cnj_number like '%' || v_digits || '%'))
  ), page as (
    select * from base order by occurred_on desc, sequence desc limit v_limit offset v_offset
  )
  select (select count(*) from base),
         (select jsonb_build_object(
            'entries_total',   coalesce(sum(amount) filter (where kind = 'ENTRY' and status <> 'CANCELLED'), 0)::numeric(14,2),
            'confirmed_total', coalesce(sum(amount) filter (where kind = 'ENTRY' and status = 'CONFIRMED'), 0)::numeric(14,2),
            'transfers_total', coalesce(sum(amount) filter (where kind = 'TRANSFER' and status <> 'CANCELLED'), 0)::numeric(14,2))
          from base),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', pg.id, 'process_id', pg.legal_process_id, 'legal_case_id', pg.legal_case_id,
           'cnj_number', pg.cnj_number, 'process_title', pg.process_title, 'client_name', pg.client_name,
           'partner_name', pg.partner_name, 'kind', pg.kind, 'fee_type', pg.fee_type, 'in_split', pg.in_split,
           'side', pg.side, 'amount', pg.amount, 'occurred_on', pg.occurred_on, 'notes', pg.notes, 'status', pg.status,
           'proof_document_id', pg.proof_document_id, 'proof_title', pdoc.title,
           'created_by_name', cb.full_name, 'created_at', pg.created_at,
           'decided_by_name', db.full_name, 'decided_at', pg.decided_at, 'contest_reason', pg.contest_reason,
           'cancelled_at', pg.cancelled_at, 'cancellation_reason', pg.cancellation_reason)
           order by pg.occurred_on desc, pg.sequence desc) filter (where pg.id is not null), '[]'::jsonb)
    into v_total, v_sums, v_items
  from (select 1) one
  left join page pg on true
  left join public.documents pdoc on pdoc.id = pg.proof_document_id and pdoc.deleted_at is null
  left join public.profiles cb on cb.id = pg.created_by
  left join public.profiles db on db.id = pg.decided_by;

  -- Parceiros que já têm lançamento (opções do filtro do escritório).
  if v_owner then
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name), '[]'::jsonb)
      into v_partners
    from (select distinct e.partner_organization_id as id, o.name
          from public.process_fee_entries e
          join public.organizations o on o.id = e.partner_organization_id) x;
  end if;

  return jsonb_build_object('total', coalesce(v_total, 0), 'items', v_items, 'viewer_side', v_me,
                            'sums', v_sums, 'partners', v_partners);
end
$$;
