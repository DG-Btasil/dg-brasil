-- 085 · Valor da causa pela petição inicial no Google Drive do DG Brasil.
--
-- Pedido da dona do escritório (01/12/2026): "a petição inicial está no Google
-- Drive, na pasta do cliente (o Drive na nuvem do DG Brasil). Acessa por lá,
-- abre a petição inicial e pega o valor da causa, para os processos que já
-- existem." Antes (084), sem o DJEN, só o agente no computador do escritório
-- lia a petição inicial.
--
-- Agora a conferência (084) tem três fontes, nesta ordem:
--   1. DJEN, pelo número do processo (quando há CNJ);
--   2. a PETIÇÃO INICIAL na pasta do cliente no Google Drive, lida pelo
--      próprio servidor (PDF com texto, Word .docx ou Google Docs), só dentro
--      da pasta DG BRASIL, sem gravar nada no Drive;
--   3. o agente da 083 (se escolhido), quando nem o DJEN nem o Drive informam.
--
--   · Origem nova do valor: case_value_source = 'DRIVE' ("lido da petição
--     inicial no Google Drive"), com o nome do arquivo e o trecho.
--   · O servidor recebe, por processo da fila, só o necessário para achar a
--     petição: a pasta ligada ao cliente, o réu, o título, o nome do cliente
--     (para tirar das palavras de busca) e quantos processos o cliente tem
--     (com mais de um, só vale a petição que cita o réu deste).
--   · Processo SEM número CNJ também é conferido (só pelo Drive), se o cliente
--     tem pasta ligada.
--   · Rodada automática (case_value_settings.auto_lookup, ligada por padrão):
--     processo sem valor entra sozinho na fila (até 50 por rodada), mesmo SEM
--     agente escolhido: DJEN e Drive bastam. O agente continua sendo o último
--     recurso.
--   · A porta do servidor passa a ser case_value_check_apply (com o motivo
--     quando nada é encontrado); case_value_check_djen (084) sai.
--
-- 001–084 não são alteradas (a origem ganha 'DRIVE' trocando a regra de
-- conferência da coluna; funções da 083/084 redefinidas).

-- ═════════════════════════════ 1. origem 'DRIVE' ══════════════════════════

alter table public.legal_processes drop constraint if exists legal_processes_case_value_source_check;
alter table public.legal_processes add constraint legal_processes_case_value_source_check
  check (case_value_source in ('MANUAL', 'DJEN', 'AGENT', 'DRIVE'));

comment on column public.legal_processes.case_value_source is
  'De onde veio o valor da causa: MANUAL (digitado/importado), DJEN (publicação), DRIVE (petição inicial no Google Drive, 085) ou AGENT (petição inicial lida pelo agente).';

-- Pasta do Drive ligada ao cliente do processo (a ligação ativa).
create or replace function private.case_value_drive_folder(p_process_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select l.external_folder_id
  from public.legal_processes lp
  join public.legal_cases c on c.id = lp.legal_case_id
  join public.external_folder_links l on l.client_id = c.client_id
  where lp.id = p_process_id and l.provider = 'GOOGLE_DRIVE' and l.unlinked_at is null
  order by l.linked_at desc
  limit 1
$$;

-- O que o servidor precisa para conferir UM processo.
create or replace function private.case_value_check_target(p_process_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'legal_process_id', lp.id,
    'cnj', lp.cnj_number,
    'drive_folder_id', private.case_value_drive_folder(lp.id),
    'adverse_party', left(lp.adverse_party_summary, 300),
    'title', left(coalesce(nullif(btrim(lp.title), ''), c.title), 300),
    'client_name', left(coalesce((select i.full_name from public.individual_client_details i where i.client_id = c.client_id),
                                 (select co.legal_name from public.company_client_details co where co.client_id = c.client_id)), 200),
    'siblings', (select count(*) from public.legal_processes o join public.legal_cases oc on oc.id = o.legal_case_id
                 where oc.client_id = c.client_id and o.deleted_at is null and oc.deleted_at is null))
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = p_process_id and lp.deleted_at is null and c.deleted_at is null
$$;

-- Fila: só processos que dá para conferir (com CNJ ou com pasta no Drive).
create or replace function private.case_value_check_due(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(private.case_value_check_target(x.id) order by x.ord, x.id), '[]'::jsonb)
  from (
    select lp.id, coalesce(lp.case_value_checked_at, '-infinity'::timestamptz) as ord
    from public.legal_processes lp
    where lp.case_value_check = 'PENDING' and lp.deleted_at is null
    order by 2, lp.id
    limit least(greatest(coalesce(p_limit, 20), 1), 200)
  ) x
$$;

-- ═════════════════════════════ 2. resultado (DJEN ou Drive) ═══════════════

-- p_found {source: DJEN|DRIVE, amount, excerpt, available_on? (DJEN), file_name? (DRIVE)};
-- null = nenhuma das duas informa (p_note diz o que foi procurado): agente ou NOT_FOUND;
-- p_error = falha passageira (o processo continua na fila).
create or replace function private.case_value_check_apply(p_process_id uuid, p_found jsonb, p_error text default null, p_note text default null)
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
  v_src    text := coalesce(p_found ->> 'source', 'DJEN');
  v_note   text;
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
           case_value_check_note = left('Falha passageira (' || p_error || '); a conferência tenta de novo.', 600)
     where id = v_proc.id;
    perform set_config('dg.case_value_auto', '', true);
    return jsonb_build_object('result', 'PENDING');
  end if;

  if p_found is null or jsonb_typeof(p_found -> 'amount') is distinct from 'number' then
    v_agent := exists (select 1 from public.case_value_settings s where s.id and s.agent_id is not null);
    v_note := coalesce(nullif(btrim(p_note), ''), 'O DJEN e a pasta do Drive não informam o valor.');
    update public.legal_processes
       set case_value_check = case when v_agent then 'AGENT' else 'NOT_FOUND' end,
           case_value_checked_at = case when v_agent then null else now() end,
           case_value_check_note = left(v_note || case when v_agent then ' O agente vai ler a petição inicial.'
                                                       else '' end, 600)
     where id = v_proc.id;
    perform set_config('dg.case_value_auto', '', true);
    return jsonb_build_object('result', case when v_agent then 'AGENT' else 'NOT_FOUND' end, 'note', v_note);
  end if;

  if v_src not in ('DJEN', 'DRIVE') then
    raise exception 'Origem do valor inválida' using errcode = '22023';
  end if;
  v_amount := round((p_found ->> 'amount')::numeric, 2);
  if v_amount <= 0 or v_amount >= 1000000000000 then
    raise exception 'Valor da causa fora do intervalo aceito' using errcode = '22023';
  end if;
  v_out := private.case_value_check_outcome(v_proc.case_value, v_amount);
  v_note := case v_src
    when 'DJEN' then 'Publicação do DJEN de '
                     || coalesce(to_char((p_found ->> 'available_on')::date, 'DD/MM/YYYY'), 'data não informada')
                     || case when v_out = 'CONFIRMED' then ' confirma o valor' else '' end
    else 'Petição inicial no Google Drive ("' || left(coalesce(p_found ->> 'file_name', 'arquivo'), 150) || '")'
         || case when v_out = 'CONFIRMED' then ' confirma o valor' else '' end
  end || ': "' || left(coalesce(p_found ->> 'excerpt', ''), 200) || '"';
  update public.legal_processes
     set case_value = v_amount,
         case_value_source = v_src,
         case_value_note = left(v_note, 600),
         case_value_set_at = now(),
         case_value_lookup = null, case_value_lookup_run_id = null, case_value_publication_id = null,
         case_value_check = v_out,
         case_value_previous = case when v_out = 'CORRECTED' then v_proc.case_value end,
         case_value_check_note = null,
         case_value_checked_at = now()
   where id = v_proc.id;
  perform set_config('dg.case_value_auto', '', true);
  return jsonb_build_object('result', v_out, 'source', v_src, 'case_value', v_amount,
                            'previous', case when v_out = 'CORRECTED' then v_proc.case_value end);
end
$$;

drop function if exists private.case_value_check_djen(uuid, jsonb, text);

-- ═════════════════════════════ 3. pedir a conferência ═════════════════════

-- Botão da ficha: com CNJ (DJEN e Drive) ou, sem CNJ, com pasta no Drive.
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
  select lp.id, lp.cnj_number, lp.case_value_lookup, private.case_value_drive_folder(lp.id) as folder into v_proc
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = p_process_id and lp.deleted_at is null and c.deleted_at is null;
  if v_proc.id is null then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if v_proc.cnj_number is null and v_proc.folder is null then
    raise exception 'Sem número CNJ e sem pasta do cliente no Drive: não há onde conferir o valor da causa' using errcode = '55000';
  end if;
  if v_proc.case_value_lookup = 'SEARCHING' then
    raise exception 'O agente já está lendo a petição inicial deste processo' using errcode = '55000';
  end if;
  perform set_config('dg.case_value_auto', 'on', true);
  update public.legal_processes
     set case_value_check = 'PENDING', case_value_check_note = null, case_value_checked_at = null, case_value_previous = null
   where id = v_proc.id;
  perform set_config('dg.case_value_auto', '', true);
  return jsonb_build_object('legal_process_id', v_proc.id);
end
$$;

-- "Conferir todas as causas": também os sem CNJ que têm pasta no Drive.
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
     and lp.status not in ('CLOSED', 'ARCHIVED')
     and (lp.cnj_number is not null or private.case_value_drive_folder(lp.id) is not null)
     and (lp.case_value_check is null or lp.case_value_check = 'NOT_FOUND')
     and lp.case_value_lookup is distinct from 'SEARCHING';
  get diagnostics v_n = row_count;
  perform set_config('dg.case_value_auto', '', true);
  return jsonb_build_object('queued', v_n);
end
$$;

-- ═════════════════════════════ 4. rodada ══════════════════════════════════

-- A cada 10 min (pg_cron da 083):
--   · rodada automática ligada: processos SEM valor, ainda não conferidos, com
--     CNJ ou pasta no Drive, entram na fila (até 50 por vez, os mais novos);
--   · fila com processos: chama /api/cron/case-value-check (pg_net);
--   · agente (se escolhido): os que nem DJEN nem Drive resolveram, no máximo
--     3 trabalhos abertos.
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
  select * into v_s from public.case_value_settings where id;

  if v_s.auto_lookup then
    perform set_config('dg.case_value_auto', 'on', true);
    update public.legal_processes lp
       set case_value_check = 'PENDING', case_value_check_note = null
     where lp.id in (
       select p.id from public.legal_processes p join public.legal_cases c on c.id = p.legal_case_id
       where p.case_value is null and p.case_value_check is null and p.case_value_lookup is null
         and p.deleted_at is null and c.deleted_at is null and p.status not in ('CLOSED', 'ARCHIVED')
         and (p.cnj_number is not null or private.case_value_drive_folder(p.id) is not null)
       order by p.created_at desc
       limit 50);
    perform set_config('dg.case_value_auto', '', true);
  end if;

  if exists (select 1 from public.legal_processes lp where lp.case_value_check = 'PENDING' and lp.deleted_at is null)
     and to_regnamespace('net') is not null and to_regclass('vault.decrypted_secrets') is not null then
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_url using 'dg_app_url';
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_secret using 'dg_cron_secret';
    if nullif(btrim(coalesce(v_url, '')), '') is not null and nullif(btrim(coalesce(v_secret, '')), '') is not null then
      execute 'select net.http_get(url := $1, headers := $2, timeout_milliseconds := 60000)'
        using rtrim(v_url, '/') || '/api/cron/case-value-check', jsonb_build_object('Authorization', 'Bearer ' || v_secret);
    end if;
  end if;

  if v_s.agent_id is null then
    perform set_config('dg.case_value_auto', 'on', true);
    update public.legal_processes
       set case_value_check = 'NOT_FOUND', case_value_checked_at = now(),
           case_value_check_note = 'O DJEN e a pasta do Drive não informam o valor, e nenhum agente lê a petição inicial (DG Brasil → Integrações).'
     where case_value_check = 'AGENT' and case_value_lookup is distinct from 'SEARCHING';
    perform set_config('dg.case_value_auto', '', true);
    return 0;
  end if;
  select count(*) into v_open
  from public.legal_processes lp join public.agent_runs ar on ar.id = lp.case_value_lookup_run_id
  where lp.case_value_lookup = 'SEARCHING' and ar.status in ('QUEUED', 'RUNNING', 'WAITING_HUMAN');
  for r in
    select lp.id
    from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
    where lp.deleted_at is null and c.deleted_at is null
      and lp.case_value_check = 'AGENT' and lp.case_value_lookup is distinct from 'SEARCHING'
    order by lp.created_at desc
    limit greatest(3 - v_open, 0)
  loop
    if private.case_value_request_lookup(r.id) is not null then
      v_n := v_n + 1;
    else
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

-- ═════════════════════════════ 5. permissões ══════════════════════════════

revoke all on function private.case_value_drive_folder(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_value_kick() from public, anon, authenticated, service_role;
revoke all on function private.request_case_value_check(uuid) from public, anon, authenticated, service_role;
revoke all on function private.request_case_value_check_all() from public, anon, authenticated, service_role;
grant execute on function private.request_case_value_check(uuid) to authenticated;
grant execute on function private.request_case_value_check_all() to authenticated;
-- Portas do servidor: só o dg_worker.
revoke all on function private.case_value_check_target(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_value_check_due(integer) from public, anon, authenticated, service_role;
revoke all on function private.case_value_check_apply(uuid, jsonb, text, text) from public, anon, authenticated, service_role;
grant execute on function private.case_value_check_target(uuid) to dg_worker;
grant execute on function private.case_value_check_due(integer) to dg_worker;
grant execute on function private.case_value_check_apply(uuid, jsonb, text, text) to dg_worker;
