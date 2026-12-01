-- 084 · Conferir o valor da causa: botão no processo, "conferir todas" no
--       Financeiro e a bolinha da origem do valor.
--
-- Pedido da dona do escritório (01/12/2026): "o valor da causa total está muito
-- alto; os processos vieram de uma importação e tenho medo de os valores
-- estarem errados. Quero conferir todos sem ver um por um. Conferido pelo DJEN
-- fica com o corretinho; digitado fica com a outra marca." Decisões dela no
-- mesmo dia: confere no DJEN e, se o DJEN não informar, na petição inicial
-- (agente); valor diferente CORRIGE e guarda o antigo para ela revisar.
--
--   1. Resultado da conferência (colunas novas em legal_processes):
--      case_value_check PENDING (na fila do DJEN) → AGENT (o DJEN não informa:
--      vai para o agente) → CONFIRMED (igual), CORRECTED (era outro: o antigo
--      fica em case_value_previous), FILLED (não havia valor) ou NOT_FOUND
--      (nem DJEN nem petição inicial; o motivo em case_value_check_note).
--      case_value_checked_at: quando terminou. Quem digita o valor à mão limpa
--      a conferência (o valor novo não foi conferido).
--   2. DJEN: a consulta é pelo NÚMERO do processo (todas as comunicações dele,
--      não só as capturadas desde o cadastro), feita pelo servidor:
--        · botão "Conferir valor da causa" (ficha do processo, ADMIN ou
--          advogado): request_case_value_check marca, o servidor consulta o
--          DJEN na hora e grava pela porta case_value_check_djen (dg_worker);
--        · "Conferir todas as causas" (Financeiro, ADMIN):
--          request_case_value_check_all põe na fila os processos com CNJ, não
--          arquivados nem encerrados, ainda não conferidos. A rodada do valor
--          da causa (pg_cron, 10 min) chama /api/cron/case-value-check pelo
--          pg_net quando há fila (o DJEN aceita 20 consultas por minuto).
--      Vale a comunicação mais recente que traz o valor.
--   3. Petição inicial: o processo que o DJEN não resolveu vai para o agente da
--      083 (no máximo 3 trabalhos abertos, mesmo com a rodada automática
--      desligada). A resposta do agente também diz CONFIRMED/CORRECTED/FILLED
--      ou NOT_FOUND.
--   4. Captura do DJEN (gatilho da 083): publicação com o MESMO valor confirma
--      (origem DJEN, "confirma o valor"); publicação mais antiga que a edição
--      feita à mão não passa por cima dela. Uma vez, ao aplicar, as publicações
--      já capturadas conferem os valores que estão nos processos: só confirmam
--      (valor diferente não é trocado nesta passada).
--   5. Resumo para o Financeiro: get_case_value_check_summary (contagens, soma
--      antes/depois e a lista dos corrigidos).
--
-- 001–083 não são alteradas (legal_processes ganha colunas por ALTER; funções
-- da 083 são redefinidas com as mesmas assinaturas).

-- ═════════════════════════════ 1. resultado da conferência ════════════════

alter table public.legal_processes
  add column if not exists case_value_check text
    check (case_value_check in ('PENDING', 'AGENT', 'CONFIRMED', 'CORRECTED', 'FILLED', 'NOT_FOUND')),
  add column if not exists case_value_check_note text
    check (case_value_check_note is null or length(case_value_check_note) <= 600),
  add column if not exists case_value_checked_at timestamptz,
  add column if not exists case_value_previous numeric(14,2);

comment on column public.legal_processes.case_value_check is
  'Conferência do valor da causa (084): PENDING, AGENT, CONFIRMED, CORRECTED (antigo em case_value_previous), FILLED ou NOT_FOUND.';

create index if not exists legal_processes_case_value_check_idx
  on public.legal_processes (case_value_check, case_value_checked_at)
  where case_value_check in ('PENDING', 'AGENT') and deleted_at is null;

-- Origem do valor (083) + conferência (084): só as funções do valor da causa
-- gravam; valor mudado à mão vira MANUAL e perde a conferência.
create or replace function private.legal_processes_case_value_origin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('dg.case_value_auto', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' or new.case_value is distinct from old.case_value then
    new.case_value_source := case when new.case_value is null then null else 'MANUAL' end;
    new.case_value_note := null;
    new.case_value_set_at := case when new.case_value is null then null else now() end;
    new.case_value_lookup := null;
    new.case_value_lookup_run_id := null;
    new.case_value_publication_id := null;
    new.case_value_check := null;
    new.case_value_check_note := null;
    new.case_value_checked_at := null;
    new.case_value_previous := null;
  else
    new.case_value_source := old.case_value_source;
    new.case_value_note := old.case_value_note;
    new.case_value_set_at := old.case_value_set_at;
    new.case_value_lookup := old.case_value_lookup;
    new.case_value_lookup_run_id := old.case_value_lookup_run_id;
    new.case_value_publication_id := old.case_value_publication_id;
    new.case_value_check := old.case_value_check;
    new.case_value_check_note := old.case_value_check_note;
    new.case_value_checked_at := old.case_value_checked_at;
    new.case_value_previous := old.case_value_previous;
  end if;
  return new;
end
$$;

-- Resultado de um valor encontrado contra o que estava no processo.
create or replace function private.case_value_check_outcome(p_before numeric, p_found numeric)
returns text
language sql
immutable
set search_path = ''
as $$ select case when p_before is null then 'FILLED' when p_before = p_found then 'CONFIRMED' else 'CORRECTED' end $$;

-- ═════════════════════════════ 2. captura do DJEN ═════════════════════════

create or replace function private.case_value_from_publication(p_publication_id uuid, p_only_empty boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pub    public.judicial_publications;
  v_found  jsonb;
  v_amount numeric;
  v_proc   record;
  v_same   boolean;
begin
  select * into v_pub from public.judicial_publications where id = p_publication_id;
  if v_pub.id is null or v_pub.cancelled_at is not null then
    return false;
  end if;
  v_found := private.case_value_from_text(v_pub.content);
  if v_found is null then
    return false;
  end if;
  v_amount := (v_found ->> 'amount')::numeric;
  select lp.id, lp.case_value, lp.case_value_source, lp.case_value_set_at, cur.available_on as current_on
    into v_proc
  from public.legal_processes lp
  left join public.judicial_publications cur on cur.id = lp.case_value_publication_id
  where lp.id = v_pub.legal_process_id and lp.deleted_at is null
  for update of lp;
  if v_proc.id is null then
    return false;
  end if;
  v_same := coalesce(v_proc.case_value = v_amount, false);
  if v_same and v_proc.case_value_source = 'DJEN' then
    return false;  -- já conferido
  end if;
  if not v_same and (
       (p_only_empty and v_proc.case_value is not null)
       -- Publicação mais antiga não volta o valor para trás: nem o de outra
       -- publicação (083), nem o que alguém digitou depois dela (084).
       or (v_proc.case_value_source = 'DJEN' and v_proc.current_on is not null and v_proc.current_on > v_pub.available_on)
       or (v_proc.case_value_source in ('MANUAL', 'AGENT') and v_proc.case_value_set_at is not null
           and (v_proc.case_value_set_at at time zone 'America/Sao_Paulo')::date > v_pub.available_on)) then
    return false;
  end if;

  perform set_config('dg.case_value_auto', 'on', true);
  update public.legal_processes
     set case_value = v_amount,
         case_value_source = 'DJEN',
         case_value_note = left('Publicação do DJEN de ' || to_char(v_pub.available_on, 'DD/MM/YYYY')
                                || case when v_same then ' confirma o valor' else '' end
                                || ': "' || (v_found ->> 'excerpt') || '"', 600),
         case_value_set_at = now(),
         case_value_lookup = null,
         case_value_lookup_run_id = null,
         case_value_publication_id = v_pub.id,
         case_value_check = private.case_value_check_outcome(v_proc.case_value, v_amount),
         case_value_previous = case when v_same or v_proc.case_value is null then null else v_proc.case_value end,
         case_value_check_note = null,
         case_value_checked_at = now()
   where id = v_proc.id;
  perform set_config('dg.case_value_auto', '', true);
  return true;
end
$$;

revoke all on function private.case_value_from_publication(uuid, boolean) from public, anon, authenticated, service_role;

-- Conferência única das publicações já capturadas: só confirma valor igual
-- (com p_only_empty, valor diferente não é trocado). A mais recente primeiro;
-- processo já confirmado não é relido.
do $$
declare
  r   record;
  v_n integer := 0;
begin
  for r in
    select p.id
    from public.judicial_publications p
    join public.legal_processes lp on lp.id = p.legal_process_id
    where lp.case_value is not null and lp.case_value_source is distinct from 'DJEN'
      and lp.deleted_at is null and p.cancelled_at is null
      and p.content ~* 'valor\s+(?:da|[àÀa]|atribu[íÍiI]do\s+[àÀa])\s+causa'
    order by p.available_on desc, p.id
  loop
    if private.case_value_from_publication(r.id, true) then
      v_n := v_n + 1;
    end if;
  end loop;
  if v_n > 0 then
    raise notice 'Valor da causa: % processo(s) conferido(s) pelas publicações já capturadas', v_n;
  end if;
end
$$;

-- ═════════════════════════════ 3. pedir a conferência ═════════════════════

-- Botão da ficha (ADMIN ou advogado): põe o processo na fila do DJEN e devolve
-- o número CNJ para o servidor consultar na hora. Pode conferir de novo.
create or replace function private.request_case_value_check(p_process_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proc record;
begin
  perform private.judicial_require_internal(false);
  select lp.id, lp.cnj_number, lp.case_value_lookup into v_proc
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = p_process_id and lp.deleted_at is null and c.deleted_at is null;
  if v_proc.id is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if v_proc.cnj_number is null then
    raise exception 'Processo sem número CNJ: cadastre o número para conferir o valor da causa' using errcode = '55000';
  end if;
  if v_proc.case_value_lookup = 'SEARCHING' then
    raise exception 'O agente já está lendo a petição inicial deste processo' using errcode = '55000';
  end if;
  perform set_config('dg.case_value_auto', 'on', true);
  update public.legal_processes
     set case_value_check = 'PENDING', case_value_check_note = null, case_value_checked_at = null, case_value_previous = null
   where id = v_proc.id;
  perform set_config('dg.case_value_auto', '', true);
  return jsonb_build_object('legal_process_id', v_proc.id, 'cnj', v_proc.cnj_number);
end
$$;

create or replace function public.request_case_value_check(p_process_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.request_case_value_check(p_process_id) $$;

-- "Conferir todas as causas" (Financeiro, ADMIN): processos com CNJ, não
-- arquivados nem encerrados, ainda não conferidos e fora de outra conferência.
create or replace function private.request_case_value_check_all()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if not private.is_admin() then
    raise exception 'Somente ADMIN confere todos os valores da causa' using errcode = '42501';
  end if;
  perform set_config('dg.case_value_auto', 'on', true);
  update public.legal_processes lp
     set case_value_check = 'PENDING', case_value_check_note = null, case_value_checked_at = null, case_value_previous = null
    from public.legal_cases c
   where c.id = lp.legal_case_id and c.deleted_at is null and lp.deleted_at is null
     and lp.cnj_number is not null and lp.status not in ('CLOSED', 'ARCHIVED')
     and (lp.case_value_check is null or lp.case_value_check = 'NOT_FOUND')
     and lp.case_value_lookup is distinct from 'SEARCHING';
  get diagnostics v_n = row_count;
  perform set_config('dg.case_value_auto', '', true);
  return jsonb_build_object('queued', v_n);
end
$$;

create or replace function public.request_case_value_check_all()
returns jsonb language sql security invoker set search_path = ''
as $$ select private.request_case_value_check_all() $$;

-- ═════════════════════════════ 4. portas do servidor (dg_worker) ══════════

-- Próximos da fila do DJEN: só id e número (nenhum dado do cliente). Quem já
-- tentou (DJEN falhou) vai para o fim da fila.
create or replace function private.case_value_check_due(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('legal_process_id', x.id, 'cnj', x.cnj_number) order by x.ord, x.id), '[]'::jsonb)
  from (
    select lp.id, lp.cnj_number, coalesce(lp.case_value_checked_at, '-infinity'::timestamptz) as ord
    from public.legal_processes lp
    where lp.case_value_check = 'PENDING' and lp.deleted_at is null and lp.cnj_number is not null
    order by 3, lp.id
    limit least(greatest(coalesce(p_limit, 20), 1), 200)
  ) x
$$;

-- Resultado da consulta ao DJEN de UM processo da fila.
--   p_found {amount, excerpt, available_on}: a comunicação mais recente com valor;
--   null: o DJEN não informa o valor (vai para o agente; sem agente, NOT_FOUND);
--   p_error: o DJEN falhou; o processo continua na fila.
create or replace function private.case_value_check_djen(p_process_id uuid, p_found jsonb, p_error text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proc   record;
  v_amount numeric;
  v_out    text;
  v_agent  boolean;
begin
  select lp.id, lp.case_value, lp.case_value_check into v_proc
  from public.legal_processes lp
  where lp.id = p_process_id and lp.deleted_at is null
  for update;
  if v_proc.id is null or v_proc.case_value_check is distinct from 'PENDING' then
    return jsonb_build_object('result', 'SKIPPED');
  end if;
  perform set_config('dg.case_value_auto', 'on', true);

  if p_error is not null then
    update public.legal_processes
       set case_value_checked_at = now(),
           case_value_check_note = left('O DJEN não respondeu (' || p_error || '); a conferência tenta de novo.', 600)
     where id = v_proc.id;
    perform set_config('dg.case_value_auto', '', true);
    return jsonb_build_object('result', 'PENDING');
  end if;

  if p_found is null or jsonb_typeof(p_found -> 'amount') is distinct from 'number' then
    v_agent := exists (select 1 from public.case_value_settings s where s.id and s.agent_id is not null);
    update public.legal_processes
       set case_value_check = case when v_agent then 'AGENT' else 'NOT_FOUND' end,
           case_value_checked_at = case when v_agent then null else now() end,
           case_value_check_note = case when v_agent then 'O DJEN não informa o valor: o agente vai ler a petição inicial.'
                                        else 'O DJEN não informa o valor, e nenhum agente lê a petição inicial (DG Brasil → Integrações).' end
     where id = v_proc.id;
    perform set_config('dg.case_value_auto', '', true);
    return jsonb_build_object('result', case when v_agent then 'AGENT' else 'NOT_FOUND' end);
  end if;

  v_amount := round((p_found ->> 'amount')::numeric, 2);
  if v_amount <= 0 or v_amount >= 1000000000000 then
    raise exception 'Valor da causa fora do intervalo aceito' using errcode = '22023';
  end if;
  v_out := private.case_value_check_outcome(v_proc.case_value, v_amount);
  update public.legal_processes
     set case_value = v_amount,
         case_value_source = 'DJEN',
         case_value_note = left('Publicação do DJEN de '
                                || coalesce(to_char((p_found ->> 'available_on')::date, 'DD/MM/YYYY'), 'data não informada')
                                || case when v_out = 'CONFIRMED' then ' confirma o valor' else '' end
                                || ': "' || left(coalesce(p_found ->> 'excerpt', ''), 200) || '"', 600),
         case_value_set_at = now(),
         case_value_lookup = null, case_value_lookup_run_id = null, case_value_publication_id = null,
         case_value_check = v_out,
         case_value_previous = case when v_out = 'CORRECTED' then v_proc.case_value end,
         case_value_check_note = null,
         case_value_checked_at = now()
   where id = v_proc.id;
  perform set_config('dg.case_value_auto', '', true);
  return jsonb_build_object('result', v_out, 'case_value', v_amount,
                            'previous', case when v_out = 'CORRECTED' then v_proc.case_value end);
end
$$;

-- ═════════════════════════════ 5. petição inicial (agente) ════════════════

-- Rodada (083 + 084), a cada 10 min:
--   · fila do DJEN com processos: chama /api/cron/case-value-check (pg_net, os
--     mesmos segredos da captura judicial);
--   · trabalhos do agente, no máximo 3 abertos: primeiro os da conferência
--     (mesmo com a rodada automática desligada), depois os processos sem valor
--     (só com a rodada automática ligada).
create or replace function private.case_value_kick()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s      public.case_value_settings;
  v_open   integer;
  v_n      integer := 0;
  v_url    text;
  v_secret text;
  r        record;
begin
  if exists (select 1 from public.legal_processes lp where lp.case_value_check = 'PENDING' and lp.deleted_at is null)
     and to_regnamespace('net') is not null and to_regclass('vault.decrypted_secrets') is not null then
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_url using 'dg_app_url';
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_secret using 'dg_cron_secret';
    if nullif(btrim(coalesce(v_url, '')), '') is not null and nullif(btrim(coalesce(v_secret, '')), '') is not null then
      execute 'select net.http_get(url := $1, headers := $2, timeout_milliseconds := 60000)'
        using rtrim(v_url, '/') || '/api/cron/case-value-check', jsonb_build_object('Authorization', 'Bearer ' || v_secret);
    end if;
  end if;

  select * into v_s from public.case_value_settings where id;
  if v_s.agent_id is null then
    -- Sem agente: a conferência que esperava a petição inicial termina aqui.
    perform set_config('dg.case_value_auto', 'on', true);
    update public.legal_processes
       set case_value_check = 'NOT_FOUND', case_value_checked_at = now(),
           case_value_check_note = 'O DJEN não informa o valor, e nenhum agente lê a petição inicial (DG Brasil → Integrações).'
     where case_value_check = 'AGENT' and case_value_lookup is distinct from 'SEARCHING';
    perform set_config('dg.case_value_auto', '', true);
    return 0;
  end if;
  select count(*) into v_open
  from public.legal_processes lp join public.agent_runs ar on ar.id = lp.case_value_lookup_run_id
  where lp.case_value_lookup = 'SEARCHING' and ar.status in ('QUEUED', 'RUNNING', 'WAITING_HUMAN');
  for r in
    select lp.id, coalesce(lp.case_value_check = 'AGENT', false) as checking
    from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
    where lp.deleted_at is null and c.deleted_at is null and lp.cnj_number is not null
      and lp.case_value_lookup is distinct from 'SEARCHING'
      and (lp.case_value_check = 'AGENT'
           or (v_s.auto_lookup and lp.case_value is null and lp.case_value_lookup is null
               and lp.case_value_check is null and lp.status not in ('CLOSED', 'ARCHIVED')))
    order by coalesce(lp.case_value_check = 'AGENT', false) desc, lp.created_at desc
    limit greatest(3 - v_open, 0)
  loop
    if private.case_value_request_lookup(r.id) is not null then
      v_n := v_n + 1;
    elsif r.checking then
      perform set_config('dg.case_value_auto', 'on', true);
      update public.legal_processes
         set case_value_check = 'NOT_FOUND', case_value_checked_at = now(),
             case_value_check_note = 'O agente não pôde ser acionado para ler a petição inicial.'
       where id = r.id and case_value_check = 'AGENT';
      perform set_config('dg.case_value_auto', '', true);
    end if;
  end loop;
  return v_n;
end
$$;

-- Resposta do agente (083): além do valor, o resultado da conferência.
create or replace function private.case_value_direct_apply(p_proposal_id uuid, p_check jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ap     record;
  v_proc   uuid := (p_check ->> 'legal_process_id')::uuid;
  v_val    numeric := (p_check ->> 'case_value')::numeric;
  v_before numeric;
  v_out    text;
  v_msg    text;
begin
  select ap.id, ap.agent_run_id, ap.status, ap.requires_human_review into v_ap
  from public.agent_proposals ap where ap.id = p_proposal_id for update;
  if v_ap.id is null or v_ap.status <> 'PENDING' or v_ap.requires_human_review then
    raise exception 'Proposta fora da regra do valor da causa' using errcode = '23514';
  end if;
  update public.agent_proposals set status = 'APPROVED' where id = p_proposal_id;

  select lp.case_value into v_before from public.legal_processes lp
  where lp.id = v_proc and lp.case_value_lookup_run_id = v_ap.agent_run_id for update;

  perform set_config('dg.case_value_auto', 'on', true);
  if v_val is not null then
    v_out := private.case_value_check_outcome(v_before, v_val);
    update public.legal_processes
       set case_value = v_val, case_value_source = 'AGENT',
           case_value_note = left('Petição inicial (agente): ' || (p_check ->> 'evidence'), 600),
           case_value_set_at = now(), case_value_lookup = null, case_value_lookup_run_id = null,
           case_value_publication_id = null,
           case_value_check = v_out,
           case_value_previous = case when v_out = 'CORRECTED' then v_before end,
           case_value_check_note = null, case_value_checked_at = now()
     where id = v_proc and case_value_lookup_run_id = v_ap.agent_run_id;
  else
    update public.legal_processes
       set case_value_lookup = case when case_value is null then 'NOT_FOUND' end,
           case_value_lookup_run_id = null,
           case_value_note = case when case_value is null
                                  then left('Não encontrado na petição inicial: ' || (p_check ->> 'evidence'), 600)
                                  else case_value_note end,
           case_value_check = case when case_value_check = 'AGENT' then 'NOT_FOUND' else case_value_check end,
           case_value_check_note = case when case_value_check = 'AGENT'
                                        then left('Não encontrado na petição inicial: ' || (p_check ->> 'evidence'), 600)
                                        else case_value_check_note end,
           case_value_checked_at = case when case_value_check = 'AGENT' then now() else case_value_checked_at end
     where id = v_proc and case_value_lookup_run_id = v_ap.agent_run_id;
  end if;
  if not found then
    raise exception 'O processo não espera mais este trabalho' using errcode = '55000';
  end if;
  perform set_config('dg.case_value_auto', '', true);

  update public.agent_proposals
     set status = 'APPLIED', applied_entity_type = 'legal_processes', applied_entity_id = v_proc
   where id = p_proposal_id;
  perform private.record_audit_event('AGENT_PROPOSAL_EFFECT', 'legal_processes', v_proc,
    jsonb_build_object('agent_proposal_id', p_proposal_id, 'proposal_type', 'UPDATE_CASE',
                       'direct', true, 'case_value', v_val, 'previous', v_before, 'check', v_out));

  v_msg := case when v_val is not null
                then 'Valor da causa lançado direto no processo, sem revisão: R$ ' || private.case_value_brl(v_val)
                     || case v_out when 'CONFIRMED' then ' (confere com o cadastro)'
                                   when 'CORRECTED' then ' (corrigido: era R$ ' || private.case_value_brl(v_before) || ')'
                                   else '' end
                else 'Valor da causa não encontrado: ' || (p_check ->> 'evidence') end;
  insert into public.agent_run_events (agent_run_id, kind, message, executor_id)
  select r.id, 'OUTPUT', left(v_msg, 500), r.executor_id from public.agent_runs r where r.id = v_ap.agent_run_id;
end
$$;

-- Trabalho do agente que termina sem resposta (083): a conferência também
-- termina, como "não encontrado".
create or replace function private.agent_runs_case_value_finished()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_why text;
begin
  if new.status in ('COMPLETED', 'FAILED', 'CANCELLED') and new.status is distinct from old.status then
    v_why := case new.status when 'COMPLETED' then 'O agente terminou sem informar o valor da causa.'
                             when 'FAILED' then 'O trabalho do agente falhou antes de informar o valor da causa.'
                             else 'O trabalho do agente foi cancelado.' end;
    perform set_config('dg.case_value_auto', 'on', true);
    update public.legal_processes
       set case_value_lookup = case when case_value is null then 'NOT_FOUND' end,
           case_value_lookup_run_id = null,
           case_value_note = case when case_value is null then v_why else case_value_note end,
           case_value_check = case when case_value_check = 'AGENT' then 'NOT_FOUND' else case_value_check end,
           case_value_check_note = case when case_value_check = 'AGENT' then v_why else case_value_check_note end,
           case_value_checked_at = case when case_value_check = 'AGENT' then now() else case_value_checked_at end
     where case_value_lookup_run_id = new.id and case_value_lookup = 'SEARCHING';
    perform set_config('dg.case_value_auto', '', true);
  end if;
  return null;
end
$$;

-- ═════════════════════════════ 6. resumo para o Financeiro ════════════════

-- Processos não arquivados nem encerrados: quantos em cada situação da
-- conferência, a soma do valor da causa e os corrigidos (antes e depois).
create or replace function private.get_case_value_check_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  perform private.judicial_require_internal(false);
  with base as (
    select lp.id, coalesce(nullif(btrim(lp.title), ''), c.title) as title, lp.cnj_number, lp.case_value,
           lp.case_value_source, lp.case_value_check, lp.case_value_previous, lp.case_value_checked_at,
           lp.case_value_check_note
    from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
    where lp.deleted_at is null and c.deleted_at is null and lp.status not in ('CLOSED', 'ARCHIVED')
  )
  select jsonb_build_object(
    'can_check_all', private.is_admin(),
    'agent_configured', exists (select 1 from public.case_value_settings s where s.id and s.agent_id is not null),
    'counts', jsonb_build_object(
      'total', count(*),
      'with_value', count(*) filter (where case_value is not null),
      'without_cnj', count(*) filter (where cnj_number is null),
      'not_checked', count(*) filter (where cnj_number is not null and case_value_check is null),
      'pending', count(*) filter (where case_value_check = 'PENDING'),
      'with_agent', count(*) filter (where case_value_check = 'AGENT'),
      'confirmed', count(*) filter (where case_value_check = 'CONFIRMED'),
      'corrected', count(*) filter (where case_value_check = 'CORRECTED'),
      'filled', count(*) filter (where case_value_check = 'FILLED'),
      'not_found', count(*) filter (where case_value_check = 'NOT_FOUND')),
    'total_value', coalesce(sum(case_value), 0),
    'checked_value', coalesce(sum(case_value) filter (where case_value_check in ('CONFIRMED', 'CORRECTED', 'FILLED')), 0),
    'corrected_before', coalesce(sum(case_value_previous) filter (where case_value_check = 'CORRECTED'), 0),
    'corrected_after', coalesce(sum(case_value) filter (where case_value_check = 'CORRECTED'), 0))
  into v_out from base;

  return v_out || jsonb_build_object(
    'corrections', coalesce((
      select jsonb_agg(jsonb_build_object('legal_process_id', b.id, 'title', b.title, 'cnj', b.cnj_number,
                                          'previous', b.case_value_previous, 'case_value', b.case_value,
                                          'source', b.case_value_source, 'checked_at', b.case_value_checked_at)
                       order by abs(b.case_value - b.case_value_previous) desc, b.id)
      from (select lp.id, coalesce(nullif(btrim(lp.title), ''), c.title) as title, lp.cnj_number, lp.case_value_previous,
                   lp.case_value, lp.case_value_source, lp.case_value_checked_at
            from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
            where lp.deleted_at is null and c.deleted_at is null and lp.status not in ('CLOSED', 'ARCHIVED')
              and lp.case_value_check = 'CORRECTED'
            order by abs(lp.case_value - lp.case_value_previous) desc, lp.id limit 100) b), '[]'::jsonb),
    'not_found', coalesce((
      select jsonb_agg(jsonb_build_object('legal_process_id', b.id, 'title', b.title, 'cnj', b.cnj_number,
                                          'case_value', b.case_value, 'note', b.case_value_check_note)
                       order by b.case_value desc nulls last, b.id)
      from (select lp.id, coalesce(nullif(btrim(lp.title), ''), c.title) as title, lp.cnj_number, lp.case_value,
                   lp.case_value_check_note
            from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
            where lp.deleted_at is null and c.deleted_at is null and lp.status not in ('CLOSED', 'ARCHIVED')
              and lp.case_value_check = 'NOT_FOUND'
            order by lp.case_value desc nulls last, lp.id limit 100) b), '[]'::jsonb));
end
$$;

create or replace function public.get_case_value_check_summary()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_case_value_check_summary() $$;

-- ═════════════════════════════ 7. permissões ══════════════════════════════

revoke all on function private.legal_processes_case_value_origin() from public, anon, authenticated, service_role;
revoke all on function private.case_value_check_outcome(numeric, numeric) from public, anon, authenticated, service_role;
revoke all on function private.case_value_kick() from public, anon, authenticated, service_role;
revoke all on function private.case_value_direct_apply(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.agent_runs_case_value_finished() from public, anon, authenticated, service_role;
-- Telas: pública (invoker) → privada (definer); a privada confere o papel.
revoke all on function private.request_case_value_check(uuid) from public, anon, authenticated, service_role;
revoke all on function public.request_case_value_check(uuid) from public, anon, authenticated, service_role;
revoke all on function private.request_case_value_check_all() from public, anon, authenticated, service_role;
revoke all on function public.request_case_value_check_all() from public, anon, authenticated, service_role;
revoke all on function private.get_case_value_check_summary() from public, anon, authenticated, service_role;
revoke all on function public.get_case_value_check_summary() from public, anon, authenticated, service_role;
grant execute on function private.request_case_value_check(uuid) to authenticated;
grant execute on function public.request_case_value_check(uuid) to authenticated;
grant execute on function private.request_case_value_check_all() to authenticated;
grant execute on function public.request_case_value_check_all() to authenticated;
grant execute on function private.get_case_value_check_summary() to authenticated;
grant execute on function public.get_case_value_check_summary() to authenticated;
-- Portas do servidor: só o dg_worker.
revoke all on function private.case_value_check_due(integer) from public, anon, authenticated, service_role;
revoke all on function private.case_value_check_djen(uuid, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function private.case_value_check_due(integer) to dg_worker;
grant execute on function private.case_value_check_djen(uuid, jsonb, text) to dg_worker;
