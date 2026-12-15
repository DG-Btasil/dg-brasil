-- 103 · Autos automáticos: MNI primeiro, Legalmail quando ele não der.
--
-- Por quê (14/12/2026)
--   Sem os autos baixados o redator não trabalha (o orquestrador devolve
--   "AUTOS NÃO BAIXADOS") e baixar à mão é o gargalo do escritório.
--
-- Decisões do Miguel (14 e 15/12/2026)
--   · 1º o MNI (webservice oficial dos tribunais, grátis), sozinho, sem agente.
--   · Quando o MNI não der, o Legalmail (pago, o escritório já tem conta), pela
--     API dele, também sem agente.
--   · Roda no computador que tiver as senhas (hoje, o do Miguel).
--   · Aparece em DG Brasil → Integrações, e as senhas são cadastradas ali.
--
-- Como funciona
--   process_autos       uma linha por processo: a busca dos autos.
--     PENDING            espera o conector (mode diz por onde: MNI ou LEGALMAIL)
--     RUNNING            um computador está baixando (batimento a cada minuto)
--     DONE / FAILED
--   process_autos_files o PDF dos autos no caso (uma parte por arquivo de até 50 MB).
--   autos_connections   o que cada computador sabe fazer (sem senha nenhuma).
--   autos_credentials   senha a caminho do computador: o navegador cifra com a
--                       chave pública DELE. O banco só vê texto cifrado, e o apaga
--                       quando o computador confirma que gravou.
--   process_tasks.autos_wait  tarefa segurada à espera dos autos: sai sozinha
--                       quando eles chegam.
--
-- Quem dispara uma busca
--   · processo cadastrado com número CNJ (só MNI: cadastro nunca gasta crédito);
--   · prazo do DJEN que vira tarefa (061/087), se os autos não chegam até a publicação;
--   · tarefa que o orquestrador devolveu por falta de autos;
--   · o botão "Buscar autos" do processo.
--   Só os três últimos podem chegar ao Legalmail (coluna needed).
--
-- O que NÃO muda
--   · Nenhum computador com senha cadastrada = tudo como antes da 103.
--   · Autos são documento de consulta (informativo, interno): não passam por
--     Revisões e não aprovam nada. A peça feita com eles passa, como sempre.
--   · Autos não contam como "documento do caso" para chamar o orquestrador em
--     CASO NOVO.
--
-- 001–102 não são alteradas. Rodar de novo não quebra nem duplica.

-- ═════════════════════════════ 1. tabelas ═════════════════════════════════

create table if not exists public.autos_settings (
  id                       boolean primary key default true constraint autos_settings_singleton check (id),
  enabled                  boolean not null default true,
  legalmail_enabled        boolean not null default true,
  -- Teto de gasto por processo, em reais.
  legalmail_limit          numeric(6, 2) not null default 5 check (legalmail_limit > 0 and legalmail_limit <= 100),
  legalmail_certificate_id bigint check (legalmail_certificate_id > 0),
  updated_by               uuid references public.profiles (id) on delete restrict,
  updated_at               timestamptz not null default now()
);
comment on table public.autos_settings is 'Linha única: busca automática dos autos (103).';
insert into public.autos_settings (id) values (true) on conflict (id) do nothing;

create table if not exists public.autos_connections (
  executor_id uuid primary key references public.executors (id) on delete cascade,
  public_key  text not null check (length(public_key) between 100 and 2000),
  -- Segmentos do CNJ ("8.19") que este computador tem senha para consultar no MNI.
  segments    text[] not null default '{}',
  legalmail   boolean not null default false,
  -- Situação para a tela (tribunais, saldo, certificados). Nunca senha, chave ou CPF.
  state       jsonb not null default '{}',
  reported_at timestamptz not null default now()
);
comment on table public.autos_connections is 'O que cada computador autorizado consegue baixar (103). Sem credencial.';

create table if not exists public.autos_credentials (
  id          uuid primary key default gen_random_uuid(),
  executor_id uuid not null references public.executors (id) on delete cascade,
  target      text not null check (target ~ '^(MNI:[A-Z0-9]{3,8}:(pje|eproc)|LEGALMAIL)$'),
  ciphertext  text check (length(ciphertext) between 40 and 8000),
  created_by  uuid references public.profiles (id) on delete restrict,
  created_at  timestamptz not null default now(),
  received_at timestamptz,
  constraint autos_credentials_erased check (received_at is null or ciphertext is null)
);
comment on table public.autos_credentials is
  'Credencial a caminho de um computador (103), cifrada no navegador com a chave pública dele. Apagada quando ele confirma.';
create unique index if not exists autos_credentials_one_pending
  on public.autos_credentials (executor_id, target) where received_at is null;

create table if not exists public.process_autos (
  legal_process_id     uuid primary key references public.legal_processes (id) on delete cascade,
  status               text not null default 'PENDING' check (status in ('PENDING', 'RUNNING', 'DONE', 'FAILED')),
  mode                 text not null default 'MNI' check (mode in ('MNI', 'LEGALMAIL')),
  -- Alguém precisa destes autos (tarefa ou pessoa): pode ir ao Legalmail.
  needed               boolean not null default false,
  requested_by         uuid references public.profiles (id) on delete restrict,
  requested_at         timestamptz not null default now(),
  attempts             integer not null default 0,
  next_attempt_at      timestamptz not null default now(),
  executor_id          uuid references public.executors (id) on delete set null,
  started_at           timestamptz,
  heartbeat_at         timestamptz,
  legalmail_started_at timestamptz,
  -- Peças que o Legalmail tinha na última olhada (-1 = pedido aceito, ainda sem
  -- contagem; vazio = ainda não pedimos nada). Só baixa quando o número para de subir.
  last_pieces          integer,
  error_code           text check (length(error_code) <= 60),
  error_message        text check (length(error_message) <= 500),
  -- Os últimos autos que chegaram (continuam valendo se uma busca nova falhar).
  fetched_at           timestamptz,
  content_until        timestamptz,
  source               text check (length(source) <= 60),
  pieces               integer,
  pages                integer,
  cost                 numeric(8, 2),
  updated_at           timestamptz not null default now()
);
comment on table public.process_autos is 'Busca dos autos de cada processo: MNI primeiro, Legalmail quando ele não der (103).';
create index if not exists process_autos_queue_idx on public.process_autos (needed desc, next_attempt_at) where status in ('PENDING', 'RUNNING');
create index if not exists process_autos_recent_idx on public.process_autos (updated_at desc);

create table if not exists public.process_autos_files (
  document_id      uuid primary key references public.documents (id) on delete cascade,
  legal_process_id uuid not null references public.legal_processes (id) on delete cascade,
  part             integer not null check (part between 1 and 40),
  constraint process_autos_files_part_key unique (legal_process_id, part)
);
comment on table public.process_autos_files is 'Documentos do caso que são os autos baixados sozinhos (103).';

-- Tudo fechado: leitura e escrita só pelas funções abaixo.
do $$
declare
  t text;
begin
  foreach t in array array['autos_settings', 'autos_connections', 'autos_credentials', 'process_autos', 'process_autos_files'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end
$$;

alter table public.process_tasks
  add column if not exists autos_wait boolean not null default false,
  add column if not exists autos_actor uuid references public.profiles (id) on delete restrict;
comment on column public.process_tasks.autos_wait is
  'Tarefa aberta só à espera dos autos (103): vai sozinha aos agentes quando eles chegam, em nome de autos_actor.';
create index if not exists process_tasks_autos_wait_idx on public.process_tasks (legal_process_id) where autos_wait;
create index if not exists process_tasks_autos_actor_idx on public.process_tasks (autos_actor) where autos_actor is not null;

-- ═════════════════════════════ 2. perguntas ═══════════════════════════════

create or replace function private.cnj_segment(p_cnj text)
returns text
language sql
immutable
set search_path = ''
as $$ select substr(p_cnj, 14, 1) || '.' || substr(p_cnj, 15, 2) $$;

-- Algum computador não revogado tem senha do MNI para este tribunal?
create or replace function private.autos_mni_covers(p_cnj text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.autos_connections c
    join public.executors e on e.id = c.executor_id and e.revoked_at is null
    where private.cnj_segment(p_cnj) = any (c.segments))
$$;

create or replace function private.autos_legalmail_ready()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.enabled and s.legalmail_enabled from public.autos_settings s where s.id), false)
     and exists (select 1 from public.autos_connections c
                 join public.executors e on e.id = c.executor_id and e.revoked_at is null
                 where c.legalmail)
$$;

-- O caso já tem os autos deste processo indo pelo menos até p_since? Valem os
-- baixados sozinhos e o PDF que a equipe anexou com "autos" no nome.
create or replace function private.autos_ready(p_legal_process_id uuid, p_since timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.process_autos a
    join public.process_autos_files f on f.legal_process_id = a.legal_process_id
    join public.documents d on d.id = f.document_id and d.deleted_at is null and d.status = 'ACTIVE'
    where a.legal_process_id = p_legal_process_id and a.content_until >= p_since)
  or exists (
    select 1 from public.legal_processes p
    join public.case_documents cd on cd.legal_case_id = p.legal_case_id
    join public.documents d on d.id = cd.document_id and d.deleted_at is null and d.status = 'ACTIVE'
    join public.document_versions v on v.document_id = d.id and v.source <> 'AGENT' and v.created_at >= p_since
    where p.id = p_legal_process_id
      and (d.title ~* '\mautos\M' or v.original_filename ~* '(^|[^a-z])autos([^a-z]|$)')
      and not exists (select 1 from public.process_autos_files f where f.document_id = d.id))
$$;

-- Em nome de quem pedir trabalho aos agentes: a pessoa logada ou, sem sessão, o
-- responsável do processo, o advogado do caso, quem pediu a busca e, por fim, a
-- dona do escritório. Só ADMIN ou advogado ativo.
create or replace function private.autos_actor(p_legal_process_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.u
  from public.legal_processes p
  join public.legal_cases c on c.id = p.legal_case_id
  left join public.process_autos a on a.legal_process_id = p.id
  cross join lateral (
    select auth.uid(), 0
    union all select p.responsible_user_id, 1
    union all select c.assigned_lawyer_id, 2
    union all select a.requested_by, 3
    union all select x, 4 from private.active_admin_ids() x) t(u, o)
  where p.id = p_legal_process_id and t.u is not null
    and private.is_active_internal_user(t.u) and private.user_internal_role(t.u) in ('ADMIN', 'LAWYER')
  order by t.o
  limit 1
$$;

-- ═════════════════════════════ 3. a busca anda ════════════════════════════

-- As tarefas seguradas: autos chegaram → vão aos agentes; não chegaram → ficam
-- abertas com o motivo (e ainda saem sozinhas se uma busca posterior der certo).
create or replace function private.autos_release_tasks(p_legal_process_id uuid, p_ok boolean, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.process_tasks;
  v_run  uuid;
  v_err  text;
  v_keep text := coalesce(current_setting('dg.actor_user_id', true), '');
begin
  for v_task in
    select * from public.process_tasks
    where legal_process_id = p_legal_process_id and autos_wait and status = 'OPEN'
    order by due_at nulls last, created_at
    for update
  loop
    if not p_ok then
      update public.process_tasks
         set last_error = left('Não deu para baixar os autos sozinho: ' || coalesce(p_reason, 'motivo não informado.')
                               || ' Anexe os autos do processo e envie a tarefa.', 1000)
       where id = v_task.id;
      continue;
    end if;
    if v_task.due_at <= now() then
      update public.process_tasks
         set autos_wait = false,
             last_error = 'Os autos chegaram, mas o vencimento do prazo já passou: confira e, se ainda couber, envie a tarefa.'
       where id = v_task.id;
      continue;
    end if;
    begin
      v_run := private.request_agent_run(private.process_task_agent(v_task), v_task.legal_case_id, v_task.legal_process_id,
        private.process_task_request(v_task, 'Os autos foram baixados sozinhos pelo DG Brasil e estão nos documentos do caso.'),
        jsonb_build_object('process_task_id', v_task.id), 'PROCESS_TASK',
        coalesce(auth.uid(), v_task.autos_actor, private.autos_actor(p_legal_process_id)));
      update public.process_tasks
         set status = 'QUEUED', agent_run_id = v_run, attempts = attempts + 1, last_error = null
       where id = v_task.id;
      perform private.process_task_event(v_task, 'Autos baixados, tarefa enviada aos agentes: ' || v_task.title,
        'A tarefa esperava os autos e seguiu sozinha.', 'AGENT');
    exception when others then
      get stacked diagnostics v_err = message_text;
      update public.process_tasks
         set autos_wait = false, last_error = left('Os autos chegaram, mas não foi possível enviar a tarefa (' || v_err || '). Envie a tarefa.', 1000)
       where id = v_task.id;
    end;
  end loop;
  perform set_config('dg.actor_user_id', v_keep, true);
end
$$;

-- Fim sem autos: registra o motivo e avisa as tarefas seguradas.
create or replace function private.autos_fail(p_legal_process_id uuid, p_code text, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.process_autos
     set status = 'FAILED', error_code = left(p_code, 60), error_message = left(p_message, 500), updated_at = now()
   where legal_process_id = p_legal_process_id;
  perform private.autos_release_tasks(p_legal_process_id, false, p_message);
end
$$;

-- O MNI não deu. Precisam dos autos e há Legalmail → o conector segue por ele,
-- pela API, na volta seguinte.
create or replace function private.autos_fallback(p_legal_process_id uuid, p_code text, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce((select a.needed from public.process_autos a where a.legal_process_id = p_legal_process_id for update), false)
     or not private.autos_legalmail_ready() then
    perform private.autos_fail(p_legal_process_id, p_code, p_message);
    return;
  end if;
  update public.process_autos
     set status = 'PENDING', mode = 'LEGALMAIL', attempts = 0, next_attempt_at = now(), last_pieces = null, legalmail_started_at = null,
         error_code = left('MNI_' || p_code, 60),
         error_message = left('O MNI não entregou: ' || p_message || ' Seguindo pelo Legalmail.', 500), updated_at = now()
   where legal_process_id = p_legal_process_id;
end
$$;

-- Pede os autos. Devolve true quando vale a pena ESPERAR por eles (a busca está
-- em andamento); false = já estão aí, ou não há como buscar sozinho.
create or replace function private.autos_request(p_legal_process_id uuid, p_needed boolean, p_since timestamptz, p_force boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cnj    text;
  v_covers boolean;
  v_a      public.process_autos;
begin
  select p.cnj_number into v_cnj from public.legal_processes p
   where p.id = p_legal_process_id and p.deleted_at is null and p.cnj_number ~ '^[0-9]{20}$';
  if v_cnj is null or not coalesce((select s.enabled from public.autos_settings s where s.id), false) then
    return false;
  end if;
  v_covers := private.autos_mni_covers(v_cnj);
  if not v_covers and not (p_needed and private.autos_legalmail_ready()) then
    return false;
  end if;
  if not p_force and private.autos_ready(p_legal_process_id, p_since) then
    return false;
  end if;

  insert into public.process_autos as a (legal_process_id, needed, requested_by)
  values (p_legal_process_id, p_needed, auth.uid())
  on conflict (legal_process_id) do update
    set needed = a.needed or excluded.needed,
        requested_by = coalesce(excluded.requested_by, a.requested_by),
        requested_at = now(),
        mode = case when a.status in ('DONE', 'FAILED') then 'MNI' else a.mode end,
        attempts = case when a.status in ('DONE', 'FAILED') then 0 else a.attempts end,
        next_attempt_at = case when a.status in ('DONE', 'FAILED') then now() else a.next_attempt_at end,
        last_pieces = case when a.status in ('DONE', 'FAILED') then null else a.last_pieces end,
        error_code = null, error_message = null, updated_at = now(),
        status = case when a.status in ('DONE', 'FAILED') then 'PENDING' else a.status end
  returning * into v_a;

  if v_a.status = 'PENDING' and v_a.mode = 'MNI' and not v_covers then
    perform private.autos_fallback(p_legal_process_id, 'SEM_MNI', 'O MNI deste tribunal não está ligado no DG Brasil.');
  end if;
  return (select a.status not in ('DONE', 'FAILED') from public.process_autos a where a.legal_process_id = p_legal_process_id);
end
$$;

-- Até quando os autos precisam ir quando a tarefa não diz. No MNI (grátis),
-- autos do dia; no Legalmail (pago), os que houver servem.
create or replace function private.autos_since(p_legal_process_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.autos_mni_covers(p.cnj_number) then now() - interval '1 day' else '-infinity'::timestamptz end
  from public.legal_processes p where p.id = p_legal_process_id
$$;

-- Segura uma tarefa ABERTA até os autos chegarem. False: não há o que esperar.
create or replace function private.autos_hold_task(p_task_id uuid, p_actor uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.process_tasks;
begin
  select * into v_task from public.process_tasks where id = p_task_id and status = 'OPEN' for update;
  if v_task.id is null
     or not private.autos_request(v_task.legal_process_id, true, private.autos_since(v_task.legal_process_id)) then
    return false;
  end if;
  update public.process_tasks
     set autos_wait = true, autos_actor = p_actor,
         last_error = 'Buscando os autos do processo: a tarefa segue sozinha quando eles chegarem.'
   where id = p_task_id;
  return true;
end
$$;

-- Na primeira vez que um computador aparece com senha do MNI: as tarefas que já
-- estavam paradas só por falta de autos entram na busca. Só a chave do Legalmail
-- não dispara isto: seria gastar crédito em todas as paradas de uma vez.
create or replace function private.autos_catch_up()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select t.id, t.created_by from public.process_tasks t
    where t.status = 'OPEN' and not t.autos_wait
      and (t.due_at is null or t.due_at > now())
      and (t.last_error = 'Anexe os autos do processo e envie a tarefa.' or t.last_error ~* 'AUTOS (N[ÃA]O BAIXADOS|INCOMPLETOS)')
    order by t.due_at nulls last
    limit 100
  loop
    if private.autos_hold_task(r.id, r.created_by) then n := n + 1; end if;
  end loop;
  return n;
end
$$;

-- ═════════════════════════════ 4. gatilhos ════════════════════════════════

-- Processo cadastrado (ou que ganhou número): busca só pelo MNI, sem pressa.
create or replace function private.legal_processes_autos()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.cnj_number is not null and new.deleted_at is null and new.status not in ('CLOSED', 'ARCHIVED') then
    perform private.autos_request(new.id, false, '-infinity'::timestamptz);
  end if;
  return null;
exception when others then
  raise warning 'Busca dos autos do processo % não foi criada: %', new.id, sqlerrm;
  return null;
end
$$;
drop trigger if exists legal_processes_autos_insert on public.legal_processes;
create trigger legal_processes_autos_insert
  after insert on public.legal_processes
  for each row execute function private.legal_processes_autos();
drop trigger if exists legal_processes_autos_cnj on public.legal_processes;
create trigger legal_processes_autos_cnj
  after update of cnj_number on public.legal_processes
  for each row when (new.cnj_number is distinct from old.cnj_number)
  execute function private.legal_processes_autos();

-- Tarefa que sai de ABERTA não espera mais os autos.
create or replace function private.process_tasks_autos_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'OPEN' then
    new.autos_wait := false;
  end if;
  return new;
end
$$;
drop trigger if exists process_tasks_autos_guard on public.process_tasks;
create trigger process_tasks_autos_guard
  before update of status on public.process_tasks
  for each row execute function private.process_tasks_autos_guard();

-- Igual à 047, mais: a tarefa devolvida por falta de autos dispara a busca.
create or replace function private.process_tasks_follow_run()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.process_tasks;
begin
  select * into v_task from public.process_tasks t
   where t.agent_run_id = new.id and t.status not in ('DONE', 'CANCELLED')
   for update;
  if v_task.id is null then
    return null;
  end if;
  if new.status = 'RUNNING' then
    update public.process_tasks set status = 'IN_PROGRESS' where id = v_task.id;
  elsif new.status = 'QUEUED' then
    -- Computador parou de responder: a execução volta para a fila.
    update public.process_tasks set status = 'QUEUED' where id = v_task.id;
  elsif new.status in ('WAITING_HUMAN', 'COMPLETED') then
    update public.process_tasks set status = 'IN_REVIEW' where id = v_task.id and status <> 'IN_REVIEW';
    if v_task.status <> 'IN_REVIEW' then
      perform private.process_task_event(v_task, 'Tarefa entregue pelo agente: ' || v_task.title,
        'Aguardando a revisão da equipe (Revisões) e o check de concluída.', 'AGENT');
    end if;
  elsif new.status in ('FAILED', 'CANCELLED') then
    update public.process_tasks
       set status = 'OPEN',
           last_error = left(coalesce(case when new.status = 'CANCELLED' then 'Execução interrompida.' end,
                                      new.error_message, 'O agente não concluiu a tarefa.'), 1000)
     where id = v_task.id;
    if new.status = 'FAILED' and new.error_message ~* 'AUTOS (N[ÃA]O BAIXADOS|INCOMPLETOS)' then
      begin
        perform private.autos_hold_task(v_task.id, new.requested_by);
      exception when others then
        raise warning 'Busca dos autos da tarefa % não foi criada: %', v_task.id, sqlerrm;
      end;
    end if;
  end if;
  return null;
end
$$;

-- ═════════════════════════════ 5. autos não são "documento do caso" ═══════

-- Igual à 061, menos os autos baixados sozinhos.
create or replace function private.case_has_own_document(p_legal_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.case_documents cd
    join public.documents d on d.id = cd.document_id and d.deleted_at is null and d.status = 'ACTIVE'
    where cd.legal_case_id = p_legal_case_id
      and not exists (select 1 from public.process_autos_files f where f.document_id = d.id)
      and (select v.source from public.document_versions v
            where v.document_id = d.id order by v.version_number limit 1) <> 'AGENT')
$$;

-- Iguais à 081, menos os autos: a chegada deles não dispara "CASO NOVO".
create or replace function private.document_versions_case_intake()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.source <> 'AGENT' and not exists (select 1 from public.process_autos_files f where f.document_id = new.document_id) then
    perform private.case_intake_try(cd.legal_case_id)
    from public.case_documents cd where cd.document_id = new.document_id;
  end if;
  return null;
end
$$;

create or replace function private.case_documents_case_intake()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.process_autos_files f where f.document_id = new.document_id) then
    perform private.case_intake_try(new.legal_case_id);
  end if;
  return null;
end
$$;

-- ═════════════════════════════ 6. a tarefa do prazo espera os autos ═══════

-- Igual à 087, com uma diferença: se os autos do caso não chegam até a
-- publicação e há como buscá-los sozinho, a tarefa espera por eles
-- (autos_wait) em vez de ir sem autos ou pedir que alguém os anexe. Os outros
-- motivos de ficar aberta (decisão, conferir, vencido) continuam mandando.
create or replace function private.deadline_task_create(p_proposal_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ap      record;
  v_s       public.judicial_settings;
  v_pub     public.judicial_publications;
  v_d       public.deadlines;
  v_proc    record;
  v_task    public.process_tasks;
  v_title   text;
  v_when    text;
  v_cnj     text;
  v_head    text;
  v_desc    text;
  v_room    integer;
  v_why     text[] := '{}';
  v_agent   uuid;
  v_actor   uuid;
  v_session uuid := auth.uid();
  v_run     uuid;
  v_err     text;
  v_decide  boolean;
  v_prefix  text;
  v_wait    boolean;
begin
  select ap.id, ap.agent_run_id, ap.proposal_type, ap.status, ap.applied_entity_type, ap.applied_entity_id
    into v_ap
  from public.agent_proposals ap where ap.id = p_proposal_id;
  if v_ap.id is null or v_ap.proposal_type <> 'CREATE_DEADLINE' or v_ap.status <> 'APPLIED'
     or v_ap.applied_entity_type is distinct from 'deadlines' or v_ap.applied_entity_id is null then
    return null;
  end if;

  select * into v_s from public.judicial_settings where id;
  if not coalesce(v_s.deadline_auto_task, false) then
    return null;
  end if;

  -- Trabalho de publicação = o trabalho para o qual a publicação aponta (059).
  -- Não importa em que ponto da triagem ela está.
  select * into v_pub from public.judicial_publications p
   where p.agent_run_id = v_ap.agent_run_id
   order by p.captured_at, p.id
   limit 1;
  if v_pub.id is null then
    return null;
  end if;

  select * into v_d from public.deadlines d where d.id = v_ap.applied_entity_id;
  if v_d.id is null or exists (select 1 from public.process_tasks t where t.source_deadline_id = v_d.id) then
    return null;
  end if;

  -- A tarefa é do processo do prazo (sem processo no prazo, o da publicação).
  select lp.id, lp.legal_case_id, lp.cnj_number, lp.responsible_user_id, c.assigned_lawyer_id into v_proc
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = coalesce(v_d.legal_process_id, v_pub.legal_process_id)
    and lp.legal_case_id = v_d.legal_case_id and lp.deleted_at is null and c.deleted_at is null;
  if v_proc.id is null then
    raise exception 'o prazo não está em um processo ativo do caso';
  end if;

  v_decide := private.publication_needs_decision(v_pub);
  v_prefix := case when v_decide then 'Decidir: ' else 'Preparar: ' end;
  v_title := btrim(regexp_replace(v_d.title, '\s+', ' ', 'g'));
  v_when  := to_char(v_d.due_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY');
  v_cnj   := coalesce(v_proc.cnj_number, v_pub.cnj_number);

  -- O que fazer. O teor da publicação NÃO vem para cá: está no arquivo do
  -- processo, na pasta do cliente (058). A análise do agente de prazos vem por
  -- último e é cortada se o texto passar do limite da tarefa (10 mil).
  v_head := concat_ws(E'\n\n',
    'Tarefa criada sozinha pelo DG Brasil: este prazo nasceu de uma publicação do DJEN e foi lançado na agenda pelo agente de prazos.',
    case when v_decide then
      'DECISÃO DO ADVOGADO: a publicação é ' || lower(private.decision_topics_label(v_pub.decision_topics))
        || '. O caminho (recorrer, embargar, cumprir, não fazer nada…) é decisão do advogado: está escrito na observação de envio.' end,
    'Prazo: ' || v_title || E'\n' || 'Vencimento: ' || v_when || ' (horário de Brasília)',
    'Publicação do DJEN: disponibilizada em ' || to_char(v_pub.available_on, 'DD/MM/YYYY')
      || E'\n' || 'Tipo: ' || coalesce(nullif(left(btrim(regexp_replace(coalesce(v_pub.document_type, v_pub.communication_type, ''), '\s+', ' ', 'g')), 100), ''), 'não informado')
      || E'\n' || 'Órgão: ' || coalesce(nullif(left(btrim(regexp_replace(concat_ws(' — ', v_pub.court, v_pub.organ), '\s+', ' ', 'g')), 300), ''), 'não informado'),
    'O que fazer: redigir a peça indicada abaixo para este prazo, com os autos e os documentos do caso. O arquivo '
      || case when v_cnj ~ '^[0-9]{20}$' then 'PROCESSO_' || private.format_cnj(v_cnj) || '.txt'
              else 'PROCESSO_<número do processo>.txt' end
      || ' da pasta do cliente traz a publicação inteira. Se a peça indicada não couber, dizer por quê na entrega.',
    'Análise do agente de prazos (descrição do prazo):');
  v_desc := coalesce(nullif(btrim(v_d.description), ''), '(o prazo veio sem descrição)');
  v_room := 10000 - length(v_head) - 1;
  if length(v_desc) > v_room then
    v_desc := left(v_desc, v_room - 11) || ' […cortado]';
  end if;

  -- Mandar ao orquestrador ou deixar aberta? Todos os motivos ficam na tarefa:
  -- quem resolver um já sabe do outro antes de clicar em "Enviar aos agentes".
  if v_decide then
    v_why := v_why || ('DECISÃO DO ADVOGADO (' || private.decision_topics_label(v_pub.decision_topics)
      || '): escreva o caminho escolhido na observação e envie a tarefa.')::text;
  end if;
  if lower(regexp_replace(coalesce(v_d.description, ''), '\s+', '', 'g')) like 'conferir:%' then
    v_why := v_why || 'Prazo marcado para conferir: confira e envie a tarefa.'::text;
  end if;
  if v_d.due_at <= now() then
    v_why := v_why || 'O vencimento do prazo já passou: confira e, se ainda couber, envie a tarefa.'::text;
  end if;
  -- Os autos têm de chegar até a publicação. Dá para buscar sozinho? Então espera.
  v_wait := private.autos_request(v_proc.id, true, v_pub.available_on::timestamp at time zone 'America/Sao_Paulo');
  if not v_wait and not private.case_has_own_document(v_d.legal_case_id) and not private.autos_ready(v_proc.id, '-infinity') then
    v_why := v_why || 'Anexe os autos do processo e envie a tarefa.'::text;
  end if;
  v_agent := private.process_task_orchestrator();
  if v_agent is null then
    v_why := v_why || 'Orquestrador não configurado.'::text;
  end if;
  -- Em nome de quem o trabalho é pedido (private.request_agent_run, 018, exige
  -- ADMIN ou advogado ativo). Com uma pessoa logada na transação, é ela; sem
  -- sessão (computador do escritório, manutenção), a ordem da 043/059.
  if v_session is not null then
    if private.user_internal_role(v_session) in ('ADMIN', 'LAWYER') then
      v_actor := v_session;
    end if;
  else
    select u into v_actor
    from unnest(array[v_d.responsible_user_id, v_proc.responsible_user_id, v_proc.assigned_lawyer_id,
                      (select r.requested_by from public.agent_runs r where r.id = v_ap.agent_run_id)]) with ordinality t(u, o)
    where u is not null and private.is_active_internal_user(u) and private.user_internal_role(u) in ('ADMIN', 'LAWYER')
    order by o limit 1;
  end if;
  if v_actor is null then
    v_why := v_why || 'Nenhum advogado ativo no processo para pedir o trabalho ao orquestrador: envie a tarefa.'::text;
  end if;

  -- Só espera sozinha a tarefa que não tem outro motivo para ficar aberta.
  v_wait := v_wait and cardinality(v_why) = 0;
  if v_wait then
    v_why := v_why || 'Buscando os autos do processo: a tarefa segue sozinha quando eles chegarem.'::text;
  end if;

  insert into public.process_tasks
    (legal_process_id, legal_case_id, title, instructions, priority, due_at, source_deadline_id, source_publication_id, last_error, autos_wait, autos_actor)
  values
    (v_proc.id, v_proc.legal_case_id,
     case when length(v_prefix || v_title) > 200 then left(v_prefix || v_title, 199) || '…' else v_prefix || v_title end,
     v_head || E'\n' || v_desc, case when v_decide then 'URGENT' else v_d.priority end, v_d.due_at, v_d.id, v_pub.id,
     left(nullif(array_to_string(v_why, ' '), ''), 1000), v_wait, v_actor)
  on conflict (source_deadline_id) where source_deadline_id is not null do nothing
  returning * into v_task;
  if v_task.id is null then
    return null;
  end if;

  if cardinality(v_why) = 0 then
    -- Mesma mecânica de private.process_task_enqueue (047), com o ator certo.
    -- Se falhar, só o envio é desfeito: a tarefa fica aberta com o motivo.
    begin
      v_run := private.request_agent_run(v_agent, v_task.legal_case_id, v_task.legal_process_id,
        private.process_task_request(v_task, null),
        jsonb_build_object('process_task_id', v_task.id), 'PROCESS_TASK', v_actor);
      update public.process_tasks
         set status = 'QUEUED', agent_run_id = v_run, attempts = attempts + 1, last_error = null
       where id = v_task.id;
    exception when others then
      get stacked diagnostics v_err = message_text;
      update public.process_tasks
         set last_error = left('Não foi possível enviar ao orquestrador (' || v_err || '). Envie a tarefa.', 1000)
       where id = v_task.id;
    end;
  end if;

  select * into v_task from public.process_tasks t where t.id = v_task.id;
  perform private.process_task_event(v_task, 'Tarefa criada pelo agente de prazos: ' || v_task.title,
    'Criada sozinha a partir do prazo "' || v_title || '" (vence ' || v_when || '). '
      || case when v_task.status = 'QUEUED' then 'Enviada ao orquestrador.'
              else 'Ficou aberta: ' || coalesce(v_task.last_error, 'envie a tarefa.') end,
    'AGENT');
  return v_task.id;
end
$$;

-- ═════════════════════════════ 7. portas do computador ════════════════════

-- O que o conector precisa saber de uma busca.
create or replace function private.autos_fetch_json(p_legal_process_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'process_id', a.legal_process_id, 'cnj', p.cnj_number, 'mode', a.mode, 'last_pieces', a.last_pieces,
    'limit', s.legalmail_limit, 'certificate_id', s.legalmail_certificate_id)
  from public.process_autos a
  join public.legal_processes p on p.id = a.legal_process_id
  cross join public.autos_settings s
  where a.legal_process_id = p_legal_process_id
$$;

-- Uma chamada por minuto: o computador diz o que consegue fazer, confirma as
-- credenciais que gravou, recebe as novas e, se pedir, uma busca para fazer.
--   p_state: { public_key, segments: ["8.19"], legalmail: bool, received: [uuid], info: {…para a tela…} }
create or replace function private.executor_autos_sync(p_token_hash text, p_state jsonb, p_claim boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec   public.executors := private.executor_require(p_token_hash, 'jobs.claim');
  v_s      public.autos_settings;
  v_before boolean;
  v_segs   text[];
  v_lm     boolean := coalesce((p_state ->> 'legalmail')::boolean, false);
  v_a      public.process_autos;
  v_fetch  jsonb;
  r        record;
begin
  if jsonb_typeof(p_state) is distinct from 'object' or length(p_state::text) > 30000 then
    raise exception 'Situação dos autos inválida' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_segs
  from jsonb_array_elements_text(coalesce(p_state -> 'segments', '[]')) x where x ~ '^[0-9]\.[0-9]{2}$';
  select * into v_s from public.autos_settings where id;

  select exists (select 1 from public.autos_connections c
                 join public.executors e on e.id = c.executor_id and e.revoked_at is null
                 where cardinality(c.segments) > 0) into v_before;
  insert into public.autos_connections (executor_id, public_key, segments, legalmail, state, reported_at)
  values (v_exec.id, p_state ->> 'public_key', v_segs, v_lm, coalesce(p_state -> 'info', '{}'), now())
  on conflict (executor_id) do update
    set public_key = excluded.public_key, segments = excluded.segments, legalmail = excluded.legalmail,
        state = excluded.state, reported_at = now();
  if jsonb_array_length(coalesce(p_state -> 'received', '[]')) > 0 then
    update public.autos_credentials
       set ciphertext = null, received_at = now()
     where executor_id = v_exec.id and received_at is null
       and id in (select x::uuid from jsonb_array_elements_text(p_state -> 'received') x);
  end if;
  if not v_before and cardinality(v_segs) > 0 then
    perform private.autos_catch_up();
  end if;

  -- Computador que sumiu no meio: 5 minutos sem batimento devolvem a busca.
  for r in
    select a.legal_process_id, a.attempts, a.mode, a.error_code from public.process_autos a
    where a.status = 'RUNNING' and a.heartbeat_at < now() - interval '5 minutes'
    for update skip locked
  loop
    if r.mode = 'MNI' and r.attempts >= 5 then
      perform private.autos_fallback(r.legal_process_id, 'INTERROMPIDO', 'O computador parou no meio do download várias vezes.');
    elsif r.mode = 'LEGALMAIL' and r.error_code = 'INTERROMPIDO' then
      -- Duas quedas seguidas num serviço pago: para, em vez de arriscar pagar de novo a cada 5 minutos.
      perform private.autos_fail(r.legal_process_id, 'INTERROMPIDO', 'O computador parou duas vezes no meio do download pelo Legalmail.');
    else
      update public.process_autos
         set status = 'PENDING', next_attempt_at = now(), error_code = 'INTERROMPIDO',
             error_message = 'O computador parou no meio do download.', updated_at = now()
       where legal_process_id = r.legal_process_id;
    end if;
  end loop;
  -- Tribunal que deixou de ter senha enquanto a busca esperava.
  for r in
    select a.legal_process_id from public.process_autos a
    join public.legal_processes p on p.id = a.legal_process_id
    where a.status = 'PENDING' and a.mode = 'MNI' and not private.autos_mni_covers(p.cnj_number)
    for update of a skip locked
  loop
    perform private.autos_fallback(r.legal_process_id, 'SEM_MNI', 'O MNI deste tribunal não está ligado no DG Brasil.');
  end loop;
  -- Legalmail desligado ou sem chave enquanto a busca esperava: avisa, em vez de esperar para sempre.
  if v_s.enabled and not private.autos_legalmail_ready() then
    for r in select a.legal_process_id from public.process_autos a where a.status = 'PENDING' and a.mode = 'LEGALMAIL' for update skip locked loop
      perform private.autos_fail(r.legal_process_id, 'SEM_LEGALMAIL', 'O Legalmail foi desligado ou a chave dele não vale mais (DG Brasil → Integrações).');
    end loop;
  end if;

  if coalesce(p_claim, false) and v_s.enabled and private.worker_ai_enabled() then
    select a.* into v_a
    from public.process_autos a
    join public.legal_processes p on p.id = a.legal_process_id and p.deleted_at is null and p.cnj_number is not null
    where a.status = 'PENDING' and a.next_attempt_at <= now()
      and case a.mode when 'MNI' then private.cnj_segment(p.cnj_number) = any (v_segs)
                      else v_lm and v_s.legalmail_enabled end
    order by a.needed desc, a.next_attempt_at
    limit 1
    for update of a skip locked;
    if v_a.legal_process_id is not null then
      update public.process_autos
         set status = 'RUNNING', executor_id = v_exec.id, started_at = now(), heartbeat_at = now(),
             attempts = attempts + 1, updated_at = now(),
             legalmail_started_at = case when mode = 'LEGALMAIL' then coalesce(legalmail_started_at, now()) end
       where legal_process_id = v_a.legal_process_id;
      v_fetch := private.autos_fetch_json(v_a.legal_process_id);
    end if;
  end if;

  return jsonb_build_object(
    'enabled', v_s.enabled,
    'certificate_id', v_s.legalmail_certificate_id,
    'credentials', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'target', c.target, 'ciphertext', c.ciphertext) order by c.created_at)
                             from public.autos_credentials c where c.executor_id = v_exec.id and c.received_at is null), '[]'::jsonb),
    'fetch', v_fetch);
end
$$;

-- A busca que ESTE computador está fazendo (ou erro), travada.
create or replace function private.autos_running(p_token_hash text, p_legal_process_id uuid)
returns public.process_autos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec public.executors := private.executor_require(p_token_hash, 'jobs.claim');
  v_a    public.process_autos;
begin
  select * into v_a from public.process_autos where legal_process_id = p_legal_process_id for update;
  if v_a.status is distinct from 'RUNNING' or v_a.executor_id is distinct from v_exec.id then
    raise exception 'Esta busca não está mais com este computador' using errcode = '42501';
  end if;
  return v_a;
end
$$;

create or replace function private.executor_autos_heartbeat(p_token_hash text, p_legal_process_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.autos_running(p_token_hash, p_legal_process_id);
  update public.process_autos set heartbeat_at = now() where legal_process_id = p_legal_process_id;
  return jsonb_build_object('ok', true);
end
$$;

-- Reserva os caminhos no Storage. p_files: [{filename, size}], uma por parte.
create or replace function private.executor_autos_prepare(p_token_hash text, p_legal_process_id uuid, p_files jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_client uuid;
  v_out    jsonb := '[]';
  v_doc    uuid;
  v_ver    uuid;
  f        record;
begin
  perform private.autos_running(p_token_hash, p_legal_process_id);
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) not between 1 and 40 then
    raise exception 'Lista de arquivos inválida' using errcode = '22023';
  end if;
  select c.client_id into v_client from public.legal_processes p join public.legal_cases c on c.id = p.legal_case_id
   where p.id = p_legal_process_id;
  for f in select x.value ->> 'filename' as filename, (x.value ->> 'size')::bigint as size, x.ordinality::integer as part
           from jsonb_array_elements(p_files) with ordinality x order by x.ordinality loop
    if coalesce(f.filename, '') !~* '^[^/\\]{1,190}\.pdf$' or coalesce(f.size, 0) not between 1 and 52428800 then
      raise exception 'Arquivo inválido ou maior que 50 MB' using errcode = '22023';
    end if;
    -- Autos novos do mesmo processo = versão nova do mesmo documento.
    v_doc := (select pf.document_id from public.process_autos_files pf
              join public.documents d on d.id = pf.document_id and d.deleted_at is null and d.status = 'ACTIVE'
              where pf.legal_process_id = p_legal_process_id and pf.part = f.part);
    v_doc := coalesce(v_doc, gen_random_uuid());
    v_ver := gen_random_uuid();
    v_out := v_out || jsonb_build_object('document_id', v_doc, 'document_version_id', v_ver,
      'storage_object_name', private.legal_document_object_name(v_client, v_doc, v_ver, f.filename));
  end loop;
  return v_out;
end
$$;

-- Terminou. p_result com sucesso:
--   { ok: true, source, content_until?, pieces, pages, cost, files: [{document_id, document_version_id,
--     storage_object_name, filename, size, checksum_sha256}] }
-- sem sucesso: { ok: false, code, message, retry: bool, pieces? }
create or replace function private.executor_autos_finish(p_token_hash text, p_legal_process_id uuid, p_result jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a     public.process_autos;
  v_p     record;
  v_n     integer;
  v_title text;
  v_doc   uuid;
  v_code  text := left(coalesce(p_result ->> 'code', 'INDISPONIVEL'), 60);
  v_msg   text := left(coalesce(nullif(btrim(p_result ->> 'message'), ''), 'Motivo não informado.'), 500);
  f       record;
begin
  v_a := private.autos_running(p_token_hash, p_legal_process_id);
  select p.legal_case_id, p.cnj_number, c.client_id into v_p
  from public.legal_processes p join public.legal_cases c on c.id = p.legal_case_id where p.id = p_legal_process_id;

  if not coalesce((p_result ->> 'ok')::boolean, false) then
    if v_a.mode = 'LEGALMAIL' and v_a.legalmail_started_at > now() - interval '24 hours'
       and (v_code = 'AGUARDE' or coalesce((p_result ->> 'retry')::boolean, false)) then
      -- O Legalmail trabalha em segundo plano: o conector volta em 10 minutos.
      update public.process_autos
         set status = 'PENDING', next_attempt_at = now() + interval '10 minutes',
             last_pieces = case when v_code = 'AGUARDE' then coalesce((p_result ->> 'pieces')::integer, -1) else last_pieces end,
             error_code = v_code, error_message = v_msg, updated_at = now()
       where legal_process_id = p_legal_process_id;
    elsif v_a.mode = 'MNI' and coalesce((p_result ->> 'retry')::boolean, false) and v_a.attempts < 3 then
      update public.process_autos
         set status = 'PENDING', next_attempt_at = now() + v_a.attempts * interval '10 minutes',
             error_code = v_code, error_message = v_msg, updated_at = now()
       where legal_process_id = p_legal_process_id;
    elsif v_a.mode = 'MNI' then
      perform private.autos_fallback(p_legal_process_id, v_code, v_msg);
    else
      perform private.autos_fail(p_legal_process_id, v_code, v_msg);
    end if;
    return jsonb_build_object('status', (select a.status from public.process_autos a where a.legal_process_id = p_legal_process_id));
  end if;

  v_n := jsonb_array_length(coalesce(p_result -> 'files', '[]'));
  if v_n not between 1 and 40 then
    raise exception 'Nenhum arquivo dos autos' using errcode = '22023';
  end if;
  for f in select x.value as j, x.ordinality::integer as part
           from jsonb_array_elements(p_result -> 'files') with ordinality x order by x.ordinality loop
    v_doc := (f.j ->> 'document_id')::uuid;
    if f.j ->> 'storage_object_name' is distinct from private.legal_document_object_name(
         v_p.client_id, v_doc, (f.j ->> 'document_version_id')::uuid, f.j ->> 'filename') then
      raise exception 'Caminho do arquivo não corresponde a este processo' using errcode = '42501';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'legal-documents' and o.name = f.j ->> 'storage_object_name') then
      raise exception 'Arquivo ainda não chegou ao Storage' using errcode = 'P0002';
    end if;
    if coalesce(f.j ->> 'checksum_sha256', '') !~ '^[0-9a-f]{64}$' then
      raise exception 'Checksum SHA-256 obrigatório' using errcode = '22023';
    end if;
    v_title := 'Autos do processo ' || private.format_cnj(v_p.cnj_number)
      || case when v_n > 1 then format(' (parte %s de %s)', f.part, v_n) else '' end;
    if not exists (select 1 from public.documents d where d.id = v_doc) then
      insert into public.documents (id, client_id, category, title, description, visibility, is_informative)
      values (v_doc, v_p.client_id, 'OTHER', v_title, 'Baixados sozinhos pelo DG Brasil. Só para consulta.', 'INTERNAL', true);
      -- Antes do vínculo com o caso: é o que impede os autos de disparar "CASO NOVO".
      insert into public.process_autos_files (document_id, legal_process_id, part) values (v_doc, p_legal_process_id, f.part)
      on conflict (legal_process_id, part) do update set document_id = excluded.document_id;
      insert into public.case_documents (legal_case_id, document_id, purpose) values (v_p.legal_case_id, v_doc, 'COURT_RECORDS');
      insert into public.process_documents (legal_process_id, document_id, purpose) values (p_legal_process_id, v_doc, 'COURT_RECORDS');
    elsif exists (select 1 from public.process_autos_files pf
                  where pf.document_id = v_doc and pf.legal_process_id = p_legal_process_id and pf.part = f.part) then
      update public.documents set title = v_title where id = v_doc;
    else
      raise exception 'O documento não é dos autos deste processo' using errcode = '42501';
    end if;
    insert into public.document_versions (id, document_id, storage_object_name, original_filename, mime_type, file_size, checksum_sha256, source)
    values ((f.j ->> 'document_version_id')::uuid, v_doc, f.j ->> 'storage_object_name', f.j ->> 'filename',
            'application/pdf', (f.j ->> 'size')::bigint, f.j ->> 'checksum_sha256', 'EXTERNAL');
  end loop;
  -- Autos que encolheram (menos partes): as que sobraram saem do caso.
  update public.documents set deleted_at = now()
   where deleted_at is null and id in (select pf.document_id from public.process_autos_files pf
                                       where pf.legal_process_id = p_legal_process_id and pf.part > v_n);
  delete from public.process_autos_files where legal_process_id = p_legal_process_id and part > v_n;

  update public.process_autos
     set status = 'DONE', needed = false, error_code = null, error_message = null, fetched_at = now(), updated_at = now(),
         content_until = coalesce(nullif(p_result ->> 'content_until', '')::timestamptz, v_a.started_at),
         source = left(p_result ->> 'source', 60), pieces = (p_result ->> 'pieces')::integer,
         pages = (p_result ->> 'pages')::integer, cost = coalesce((p_result ->> 'cost')::numeric, 0)
   where legal_process_id = p_legal_process_id;
  insert into public.process_events (legal_process_id, event_type, title, description, occurred_at, source, important, raw_data)
  values (p_legal_process_id, 'AUTOS', 'Autos baixados',
          format('%s peça(s), %s página(s), por %s.', p_result ->> 'pieces', p_result ->> 'pages', left(p_result ->> 'source', 60)),
          now(), 'AGENT', false, jsonb_build_object('source', left(p_result ->> 'source', 60), 'cost', p_result -> 'cost'));
  perform private.autos_release_tasks(p_legal_process_id, true);
  return jsonb_build_object('status', 'DONE');
end
$$;

-- ═════════════════════════════ 8. tela ════════════════════════════════════

-- Equipe interna; com p_roles, só esses papéis.
create or replace function private.autos_require(p_roles text[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.is_internal_user()
     or (cardinality(p_roles) > 0 and not (private.user_internal_role(auth.uid())::text = any (p_roles))) then
    raise exception 'Sem permissão para os autos automáticos' using errcode = '42501';
  end if;
end
$$;

-- Integrações: configuração, computadores (só ADMIN vê) e as últimas buscas.
create or replace function public.get_autos_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean;
begin
  perform private.autos_require('{}');
  v_admin := private.is_admin();
  return jsonb_build_object(
    'can_manage', v_admin,
    'settings', (select jsonb_build_object('enabled', s.enabled, 'legalmail_enabled', s.legalmail_enabled, 'legalmail_limit', s.legalmail_limit,
                                           'legalmail_certificate_id', s.legalmail_certificate_id) from public.autos_settings s where s.id),
    'mni_courts', (select count(distinct x) from public.autos_connections c
                   join public.executors e on e.id = c.executor_id and e.revoked_at is null
                   cross join unnest(c.segments) x),
    'legalmail_ready', private.autos_legalmail_ready(),
    'counts', (select jsonb_build_object(
                 'queued', count(*) filter (where a.status in ('PENDING', 'RUNNING')),
                 'failed', count(*) filter (where a.status = 'FAILED'),
                 'done_30_days', count(*) filter (where a.fetched_at > now() - interval '30 days')) from public.process_autos a),
    'connections', case when v_admin then coalesce((
      select jsonb_agg(jsonb_build_object(
        'executor_id', e.id, 'name', e.name, 'online', coalesce(e.last_seen_at > now() - interval '3 minutes', false), 'reported_at', c.reported_at,
        'public_key', c.public_key, 'state', c.state,
        'pending', coalesce((select jsonb_agg(k.target) from public.autos_credentials k where k.executor_id = e.id and k.received_at is null), '[]'::jsonb))
        order by c.reported_at desc)
      from public.autos_connections c join public.executors e on e.id = c.executor_id and e.revoked_at is null), '[]'::jsonb) else '[]'::jsonb end,
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object('process_id', x.legal_process_id, 'cnj', x.cnj_number, 'status', x.status, 'mode', x.mode, 'source', x.source,
                                          'pieces', x.pieces, 'pages', x.pages, 'cost', x.cost, 'error', x.error_message, 'updated_at', x.updated_at)
                       order by x.updated_at desc)
      from (select a.*, p.cnj_number from public.process_autos a
            join public.legal_processes p on p.id = a.legal_process_id and p.deleted_at is null
            order by a.updated_at desc limit 8) x), '[]'::jsonb));
end
$$;

create or replace function public.save_autos_settings(p_settings jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.autos_require('{ADMIN}');
  update public.autos_settings
     set enabled = coalesce((p_settings ->> 'enabled')::boolean, enabled),
         legalmail_enabled = coalesce((p_settings ->> 'legalmail_enabled')::boolean, legalmail_enabled),
         legalmail_limit = coalesce((p_settings ->> 'legalmail_limit')::numeric, legalmail_limit),
         legalmail_certificate_id = case when p_settings ? 'legalmail_certificate_id'
                                         then (p_settings ->> 'legalmail_certificate_id')::bigint else legalmail_certificate_id end,
         updated_by = auth.uid(), updated_at = now()
   where id;
  perform private.record_audit_event('AUTOS_SETTINGS_UPDATED', 'autos_settings', null, p_settings);
end
$$;

-- Credencial já cifrada no navegador com a chave pública do computador.
create or replace function public.send_autos_credential(p_executor_id uuid, p_target text, p_ciphertext text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.autos_require('{ADMIN}');
  if not exists (select 1 from public.autos_connections c join public.executors e on e.id = c.executor_id and e.revoked_at is null
                 where c.executor_id = p_executor_id) then
    raise exception 'Computador não encontrado' using errcode = 'P0002';
  end if;
  delete from public.autos_credentials where executor_id = p_executor_id and target = p_target and received_at is null;
  insert into public.autos_credentials (executor_id, target, ciphertext, created_by) values (p_executor_id, p_target, p_ciphertext, auth.uid());
  perform private.record_audit_event('AUTOS_CREDENTIAL_SENT', 'executors', p_executor_id, jsonb_build_object('target', p_target));
end
$$;

create or replace function public.get_process_autos(p_legal_process_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.autos_require('{}');
  return (
    select jsonb_build_object(
      'can_request', private.user_internal_role(auth.uid()) in ('ADMIN', 'LAWYER'),
      'available', s.enabled and p.cnj_number is not null and (private.autos_mni_covers(p.cnj_number) or private.autos_legalmail_ready()),
      'status', a.status, 'mode', a.mode, 'source', a.source, 'fetched_at', a.fetched_at, 'content_until', a.content_until,
      'pieces', a.pieces, 'pages', a.pages, 'cost', a.cost, 'error', a.error_message,
      'waiting_tasks', (select count(*) from public.process_tasks t where t.legal_process_id = p.id and t.autos_wait))
    from public.legal_processes p
    cross join public.autos_settings s
    left join public.process_autos a on a.legal_process_id = p.id
    where p.id = p_legal_process_id and p.deleted_at is null);
end
$$;

-- Botão "Buscar autos": sempre busca de novo. Se o MNI não der, segue pelo Legalmail.
create or replace function public.request_process_autos(p_legal_process_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.autos_require('{ADMIN,LAWYER}');
  if not coalesce((public.get_process_autos(p_legal_process_id) ->> 'available')::boolean, false) then
    raise exception 'Nenhum acesso ligado para este tribunal. Cadastre em DG Brasil → Integrações' using errcode = '22023';
  end if;
  perform private.autos_request(p_legal_process_id, true, now(), true);
  perform private.record_audit_event('PROCESS_AUTOS_REQUESTED', 'legal_processes', p_legal_process_id, '{}');
  return public.get_process_autos(p_legal_process_id);
end
$$;

-- ═════════════════════════════ 9. permissões ══════════════════════════════

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as s, n.nspname, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in (
             'cnj_segment', 'autos_mni_covers', 'autos_legalmail_ready', 'autos_ready', 'autos_actor', 'autos_release_tasks', 'autos_fail',
             'autos_fallback', 'autos_request', 'autos_since', 'autos_hold_task', 'autos_catch_up', 'legal_processes_autos',
             'process_tasks_autos_guard', 'process_tasks_follow_run', 'case_has_own_document',
             'document_versions_case_intake', 'case_documents_case_intake', 'deadline_task_create', 'autos_fetch_json', 'autos_running',
             'autos_require', 'executor_autos_sync', 'executor_autos_heartbeat', 'executor_autos_prepare',
             'executor_autos_finish'))
       or (n.nspname = 'public' and p.proname in (
             'get_autos_overview', 'save_autos_settings', 'send_autos_credential', 'get_process_autos', 'request_process_autos'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.s);
    if f.nspname = 'public' then
      execute format('grant execute on function %s to authenticated', f.s);
    elsif f.proname like 'executor\_autos\_%' then
      execute format('grant execute on function %s to dg_worker', f.s);
    end if;
  end loop;
end
$$;
