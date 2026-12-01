-- 083 · Valor da causa automático: o processo ganha o valor sem ninguém digitar.
--
-- Pedido da dona do escritório (01/12/2026): "ao invés de ser um ser humano que
-- tem que colocar o valor do processo, ele já vê no DJEN e já coloca
-- automaticamente. O ser humano pode editar. Se não encontrar, fica com um
-- aviso de que não conseguiu, para a pessoa inserir."
--
-- O que foi conferido antes (01/12/2026, APIs públicas do CNJ):
--   · o DataJud público NÃO traz o valor da causa (só classe, assuntos, órgão e
--     movimentos);
--   · o DJEN não tem campo de valor: só o texto da comunicação. Em 1.100
--     publicações de 27/11 (TJRJ, TRF1, TRF2, TRT1, TJMG, TJBA, TJPE), 2 traziam
--     o valor escrito ("Valor da causa: R$ 7.969,17").
-- Por isso, decisão da dona (01/12/2026): DJEN + petição inicial, e o valor
-- encontrado SEMPRE atualiza (inclusive por cima do que foi digitado).
--
--   1. Origem do valor (colunas novas em legal_processes): case_value_source
--      MANUAL (digitado no cadastro, na importação ou na edição), DJEN ou
--      AGENT (lido da petição inicial pelo agente); case_value_note diz de onde
--      saiu (o trecho) ou por que não foi encontrado; case_value_lookup
--      SEARCHING (o agente está procurando) ou NOT_FOUND (o aviso para a equipe
--      preencher). Só as funções desta migration gravam essas colunas (sinal
--      dg.case_value_auto na transação); qualquer outra mudança do valor vira
--      MANUAL, e quem não muda o valor não mexe na origem.
--   2. DJEN: cada publicação nova de processo cadastrado é lida pelo banco
--      (gatilho em judicial_publications). Texto com "Valor da causa: R$ …"
--      (ou "valor atribuído à causa", "valor da causa, de R$ …") → o valor vai
--      para o processo, com o trecho e a data da publicação. Publicação mais
--      antiga que a que deu o valor atual não volta o valor para trás. Uma falha
--      aqui NUNCA para a captura do DJEN (o erro vira aviso no log).
--      Publicações que já estavam no banco: preenchem só processo SEM valor.
--   3. Petição inicial: processo com número CNJ e sem valor vira um trabalho do
--      agente escolhido em DG Brasil → Integrações (case_value_settings). A
--      rodada (pg_cron, a cada 10 min) pede no máximo 3 de cada vez, para não
--      encher a fila do computador do escritório (importação de 300 processos,
--      por exemplo). "Buscar na petição inicial", na tela do processo, pede na
--      hora (ADMIN ou advogado), mesmo com valor.
--   4. Resposta do agente: proposta UPDATE_CASE com dados {case_value,
--      case_value_evidence} (sem outros campos), no trabalho que o processo
--      espera. SEGUNDA EXCEÇÃO ao "o agente propõe, o humano confirma" (a
--      primeira é o prazo direto, 059): a proposta nasce sem exigir revisão e é
--      aplicada na mesma transação, como a 059 faz. case_value null = "não
--      encontrado" (vira o aviso, com o motivo). Fora dessas condições o banco
--      RECUSA a proposta (não vai para Revisões: o aplicador de UPDATE_CASE não
--      mexe em processo). O trabalho que termina sem resposta vira "não
--      encontrado".
--   5. O valor da causa continua sendo dado jurídico: não é honorário, não entra
--      em divisão. Nada muda no financeiro.
--
-- Para desligar a busca na petição inicial: Integrações → "Agente que lê o
-- valor da causa" = nenhum (ou save_case_value_settings({"auto_lookup": false})
-- para só o botão funcionar). A leitura do DJEN não tem chave: só preenche.
--
-- 001–082 não são alteradas (legal_processes ganha colunas por ALTER;
-- worker_create_proposal, da 059, é redefinida com o bloco novo).

-- ═════════════════════════════ 1. origem do valor ═════════════════════════

alter table public.legal_processes
  add column if not exists case_value_source text
    check (case_value_source in ('MANUAL', 'DJEN', 'AGENT')),
  add column if not exists case_value_note text
    check (case_value_note is null or length(case_value_note) <= 600),
  add column if not exists case_value_set_at timestamptz,
  add column if not exists case_value_lookup text
    check (case_value_lookup in ('SEARCHING', 'NOT_FOUND')),
  add column if not exists case_value_lookup_run_id uuid
    references public.agent_runs (id) on delete set null,
  add column if not exists case_value_publication_id uuid
    references public.judicial_publications (id) on delete set null;

comment on column public.legal_processes.case_value_source is
  'De onde veio o valor da causa (083): MANUAL (digitado/importado), DJEN (texto de publicação) ou AGENT (petição inicial lida pelo agente).';
comment on column public.legal_processes.case_value_note is
  'Trecho de onde o valor saiu, ou o motivo de não ter sido encontrado (083).';
comment on column public.legal_processes.case_value_lookup is
  'Busca automática do valor (083): SEARCHING (agente procurando na petição inicial) ou NOT_FOUND (a equipe preenche).';

create index if not exists legal_processes_case_value_run_idx
  on public.legal_processes (case_value_lookup_run_id) where case_value_lookup_run_id is not null;
create index if not exists legal_processes_case_value_missing_idx
  on public.legal_processes (created_at desc)
  where case_value is null and case_value_lookup is null and cnj_number is not null and deleted_at is null;

-- Quem já tinha valor: digitado (antes da 083 não havia outra fonte).
update public.legal_processes
   set case_value_source = 'MANUAL', case_value_set_at = updated_at
 where case_value is not null and case_value_source is null;

-- Só as funções desta migration gravam a origem. Qualquer outra mudança do
-- valor (tela, importação, aplicador de proposta) é MANUAL e limpa a busca.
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
  else
    new.case_value_source := old.case_value_source;
    new.case_value_note := old.case_value_note;
    new.case_value_set_at := old.case_value_set_at;
    new.case_value_lookup := old.case_value_lookup;
    new.case_value_lookup_run_id := old.case_value_lookup_run_id;
    new.case_value_publication_id := old.case_value_publication_id;
  end if;
  return new;
end
$$;

drop trigger if exists legal_processes_case_value_origin on public.legal_processes;
create trigger legal_processes_case_value_origin
  before insert or update on public.legal_processes
  for each row execute function private.legal_processes_case_value_origin();

-- 15000.5 → "15.000,50" (formato brasileiro, sem depender do idioma do servidor).
create or replace function private.case_value_brl(p_value numeric)
returns text
language sql
immutable
set search_path = ''
as $$ select translate(to_char(p_value, 'FM999,999,999,990.00'), ',.', '.,') $$;

-- ═════════════════════════════ 2. leitura do texto ════════════════════════

-- "Valor da causa: R$ 7.969,17" → {amount: 7969.17, excerpt: "Valor da causa: R$ 7.969,17"}.
-- Exige o valor logo depois da expressão (dois-pontos, travessão, "de", "em",
-- "no valor de") e os centavos; recusa porcentagem ("10,00% sobre o valor da
-- causa") e pedido de correção ("retifique o valor da causa para R$ …", que
-- ainda não é o valor). Sem valor (ou zero): null.
create or replace function private.case_value_from_text(p_text text)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_m      text[];
  v_amount numeric;
begin
  if p_text is null then
    return null;
  end if;
  v_m := regexp_match(p_text,
    '((?:valor\s+(?:da|[àÀa])\s+causa|valor\s+atribu[íÍiI]do\s+(?:[àÀa])\s+causa)\s*'
    || '(?:[:\-–—]|,?\s*(?:[ée]\s+)?de|,?\s*em|,?\s*no\s+(?:valor|montante)\s+de)\s*'
    || '(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)(?!\s*%))', 'i');
  if v_m is null then
    return null;
  end if;
  v_amount := replace(replace(v_m[2], '.', ''), ',', '.')::numeric;
  if v_amount <= 0 or v_amount >= 1000000000000 then
    return null;
  end if;
  return jsonb_build_object('amount', v_amount,
                            'excerpt', left(regexp_replace(v_m[1], '\s+', ' ', 'g'), 200));
end
$$;

-- Grava o valor lido de uma publicação. Devolve true quando o processo mudou.
-- Publicação mais antiga que a que deu o valor atual não volta o valor para
-- trás; com p_only_empty, só preenche processo sem valor (leitura das antigas).
create or replace function private.case_value_from_publication(p_publication_id uuid, p_only_empty boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pub   public.judicial_publications;
  v_found jsonb;
  v_proc  record;
begin
  select * into v_pub from public.judicial_publications where id = p_publication_id;
  if v_pub.id is null or v_pub.cancelled_at is not null then
    return false;
  end if;
  v_found := private.case_value_from_text(v_pub.content);
  if v_found is null then
    return false;
  end if;
  select lp.id, lp.case_value, lp.case_value_source, cur.available_on as current_on
    into v_proc
  from public.legal_processes lp
  left join public.judicial_publications cur on cur.id = lp.case_value_publication_id
  where lp.id = v_pub.legal_process_id and lp.deleted_at is null
  for update of lp;
  if v_proc.id is null
     or (p_only_empty and v_proc.case_value is not null)
     or (v_proc.case_value_source = 'DJEN' and v_proc.current_on is not null and v_proc.current_on > v_pub.available_on)
     or (v_proc.case_value_source = 'DJEN' and v_proc.case_value = (v_found ->> 'amount')::numeric) then
    return false;
  end if;

  perform set_config('dg.case_value_auto', 'on', true);
  update public.legal_processes
     set case_value = (v_found ->> 'amount')::numeric,
         case_value_source = 'DJEN',
         case_value_note = left('Publicação do DJEN de ' || to_char(v_pub.available_on, 'DD/MM/YYYY')
                                || ': "' || (v_found ->> 'excerpt') || '"', 600),
         case_value_set_at = now(),
         case_value_lookup = null,
         case_value_lookup_run_id = null,
         case_value_publication_id = v_pub.id
   where id = v_proc.id;
  perform set_config('dg.case_value_auto', '', true);
  return true;
end
$$;

-- Gatilho: publicação nova → tenta ler o valor. Nunca derruba a captura.
create or replace function private.judicial_publications_case_value()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.case_value_from_publication(new.id);
  exception when others then
    perform set_config('dg.case_value_auto', '', true);
    raise warning 'valor da causa: publicação % não lida (%)', new.id, sqlerrm;
  end;
  return null;
end
$$;

drop trigger if exists judicial_publications_case_value on public.judicial_publications;
create trigger judicial_publications_case_value
  after insert on public.judicial_publications
  for each row execute function private.judicial_publications_case_value();

-- Publicações que já estavam no banco: a mais recente com valor preenche o
-- processo que ainda não tem valor (não passa por cima do que foi digitado).
do $$
declare
  r   record;
  v_n integer := 0;
begin
  for r in
    select p.id
    from public.judicial_publications p
    join public.legal_processes lp on lp.id = p.legal_process_id
    where lp.case_value is null and lp.deleted_at is null and p.cancelled_at is null
      and p.content ~* 'valor\s+(?:da|[àÀa]|atribu[íÍiI]do\s+[àÀa])\s+causa'
    order by p.available_on desc, p.id
  loop
    if private.case_value_from_publication(r.id, true) then
      v_n := v_n + 1;
    end if;
  end loop;
  if v_n > 0 then
    raise notice 'Valor da causa: % processo(s) preenchido(s) pelas publicações já capturadas', v_n;
  end if;
end
$$;

-- ═════════════════════════════ 3. configuração ════════════════════════════

create table if not exists public.case_value_settings (
  id          boolean primary key default true check (id),
  -- Agente que lê o valor na petição inicial. Nulo: ninguém é chamado (o DJEN
  -- continua preenchendo).
  agent_id    uuid references public.agents (id) on delete set null,
  -- Rodada automática (processo sem valor vira trabalho sozinho). Desligada,
  -- só o botão "Buscar na petição inicial" chama o agente.
  auto_lookup boolean not null default true,
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);
insert into public.case_value_settings (id) values (true) on conflict (id) do nothing;
alter table public.case_value_settings enable row level security;
revoke all on table public.case_value_settings from public, anon, authenticated, service_role;

comment on table public.case_value_settings is
  'Valor da causa automático (083): agente que lê a petição inicial e se a rodada automática está ligada. Só por RPC.';

-- ═════════════════════════════ 4. pedido ao agente ════════════════════════

-- Trabalho "ler o valor da causa na petição inicial" de UM processo. Devolve o
-- trabalho, ou null quando não deu (o motivo fica no processo, como NOT_FOUND).
create or replace function private.case_value_request_lookup(p_process_id uuid, p_actor uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s     public.case_value_settings;
  v_proc  record;
  v_actor uuid := p_actor;
  v_run   uuid;
  v_text  text;
begin
  select * into v_s from public.case_value_settings where id;
  select lp.id, lp.legal_case_id, lp.cnj_number, lp.court, lp.title, lp.case_value, lp.case_value_source,
         lp.responsible_user_id, c.assigned_lawyer_id,
         coalesce((select i.full_name from public.individual_client_details i where i.client_id = c.client_id),
                  (select co.legal_name from public.company_client_details co where co.client_id = c.client_id)) as client_name
    into v_proc
  from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
  where lp.id = p_process_id and lp.deleted_at is null and c.deleted_at is null;
  if v_proc.id is null then
    return null;
  end if;

  perform set_config('dg.case_value_auto', 'on', true);
  if v_s.agent_id is null then
    update public.legal_processes set case_value_lookup = 'NOT_FOUND',
           case_value_note = 'Nenhum agente escolhido para ler a petição inicial (DG Brasil → Integrações).'
     where id = v_proc.id and case_value is null;
    perform set_config('dg.case_value_auto', '', true);
    return null;
  end if;
  if v_actor is null then
    select u into v_actor from unnest(array[v_proc.responsible_user_id, v_proc.assigned_lawyer_id, v_s.updated_by]) with ordinality t(u, o)
    where u is not null and private.is_active_internal_user(u) and private.user_internal_role(u) in ('ADMIN', 'LAWYER')
    order by o limit 1;
  end if;
  if v_actor is null then
    update public.legal_processes set case_value_lookup = 'NOT_FOUND',
           case_value_note = 'Nenhum advogado ativo no processo para pedir a leitura ao agente.'
     where id = v_proc.id and case_value is null;
    perform set_config('dg.case_value_auto', '', true);
    return null;
  end if;

  v_text := 'Valor da causa do processo ' || coalesce(private.format_cnj(v_proc.cnj_number), 'sem número CNJ')
    || coalesce(' (' || v_proc.court || ')', '')
    || '. Nosso cliente: ' || coalesce(nullif(left(btrim(regexp_replace(coalesce(v_proc.client_name, ''), '\s+', ' ', 'g')), 100), ''), 'sem nome no cadastro')
    || '.' || case when v_proc.case_value is not null
                   then E'\nValor hoje no cadastro: R$ ' || private.case_value_brl(v_proc.case_value)
                        || ' (' || case v_proc.case_value_source when 'DJEN' then 'lido de publicação do DJEN'
                                     when 'AGENT' then 'lido da petição inicial' else 'digitado' end || ').'
                   else '' end
    || E'\n\nO QUE FAZER: encontre a PETIÇÃO INICIAL deste processo e leia o valor da causa que ela declara '
    || '(normalmente no fim: "Dá-se à causa o valor de R$ …"). Procure primeiro nos documentos do caso (ferramenta de '
    || 'documentos do trabalho) e, se este computador tiver acesso, na pasta do cliente no Google Drive. Se uma emenda '
    || 'à inicial corrigiu o valor, use o valor corrigido. NÃO calcule nem estime: só vale o valor escrito no documento.'
    || E'\n\nACHOU: chame a ferramenta propor UMA vez, tipo UPDATE_CASE, resumo "Valor da causa: R$ …", dados '
    || '{case_value: o valor em reais, número com ponto decimal (ex.: 15000.00), case_value_evidence: de onde tirou, com o '
    || 'trecho (ex.: "Petição inicial, p. 12: Dá-se à causa o valor de R$ 15.000,00")}. Não mande outros campos. '
    || 'ATENÇÃO: o valor ENTRA DIRETO no cadastro do processo, sem revisão de um advogado.'
    || E'\n\nNÃO ACHOU: chame propor tipo UPDATE_CASE, resumo "Valor da causa não encontrado", dados {case_value: null, '
    || 'case_value_evidence: o motivo (ex.: "a petição inicial não está nos documentos do caso")}. A equipe preenche à mão.';

  begin
    v_run := private.request_agent_run(
      v_s.agent_id, v_proc.legal_case_id, v_proc.id, v_text,
      jsonb_build_object('kind', 'CASE_VALUE', 'legal_process_id', v_proc.id, 'cnj', v_proc.cnj_number),
      'EXECUTE', v_actor);
    update public.legal_processes
       set case_value_lookup = 'SEARCHING', case_value_lookup_run_id = v_run,
           case_value_note = case when case_value is null then null else case_value_note end
     where id = v_proc.id;
  exception when others then
    update public.legal_processes set case_value_lookup = 'NOT_FOUND',
           case_value_note = left('Agente não acionado: ' || sqlerrm, 600)
     where id = v_proc.id and case_value is null;
    v_run := null;
  end;
  perform set_config('dg.case_value_auto', '', true);
  -- request_agent_run fixa o ator da transação: limpa para o que vier depois.
  perform set_config('dg.actor_user_id', '', true);
  return v_run;
end
$$;

-- Rodada (pg_cron, a cada 10 min): processos com CNJ, sem valor e nunca
-- procurados viram trabalho, no máximo 3 abertos de cada vez. Os mais novos
-- primeiro (o processo que acabou de ser cadastrado é o que a equipe espera).
create or replace function private.case_value_kick()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s     public.case_value_settings;
  v_open  integer;
  v_n     integer := 0;
  r       record;
begin
  select * into v_s from public.case_value_settings where id;
  if v_s.agent_id is null or not v_s.auto_lookup then
    return 0;
  end if;
  select count(*) into v_open
  from public.legal_processes lp join public.agent_runs ar on ar.id = lp.case_value_lookup_run_id
  where lp.case_value_lookup = 'SEARCHING' and ar.status in ('QUEUED', 'RUNNING', 'WAITING_HUMAN');
  for r in
    select lp.id
    from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
    where lp.case_value is null and lp.case_value_lookup is null and lp.cnj_number is not null
      and lp.deleted_at is null and c.deleted_at is null
      and lp.status not in ('CLOSED', 'ARCHIVED')
    order by lp.created_at desc
    limit greatest(3 - v_open, 0)
  loop
    if private.case_value_request_lookup(r.id) is not null then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$$;

-- Trabalho terminou sem resposta → "não encontrado" (a equipe preenche).
create or replace function private.agent_runs_case_value_finished()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('COMPLETED', 'FAILED', 'CANCELLED') and new.status is distinct from old.status then
    perform set_config('dg.case_value_auto', 'on', true);
    update public.legal_processes
       set case_value_lookup = case when case_value is null then 'NOT_FOUND' end,
           case_value_lookup_run_id = null,
           case_value_note = case when case_value is null
                                  then case new.status when 'COMPLETED' then 'O agente terminou sem informar o valor da causa.'
                                                       when 'FAILED' then 'O trabalho do agente falhou antes de informar o valor da causa.'
                                                       else 'O trabalho do agente foi cancelado.' end
                                  else case_value_note end
     where case_value_lookup_run_id = new.id and case_value_lookup = 'SEARCHING';
    perform set_config('dg.case_value_auto', '', true);
  end if;
  return null;
end
$$;

drop trigger if exists agent_runs_case_value_finished on public.agent_runs;
create trigger agent_runs_case_value_finished
  after update of status on public.agent_runs
  for each row execute function private.agent_runs_case_value_finished();

-- ═════════════════════════════ 5. resposta do agente ══════════════════════

-- Confere a resposta antes de gravar. Qualquer falha RECUSA a proposta (o
-- agente recebe o motivo); não há caminho por Revisões.
create or replace function private.case_value_direct_check(p_agent_run_id uuid, p_process_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_data jsonb := coalesce(p_payload -> 'data', '{}'::jsonb);
  v_key  text;
  v_ev   text := btrim(coalesce(v_data ->> 'case_value_evidence', ''));
  v_val  numeric;
begin
  for v_key in select jsonb_object_keys(v_data) loop
    if v_key not in ('case_value', 'case_value_evidence') then
      raise exception 'Valor da causa vai sozinho: tire "%" dos dados (só case_value e case_value_evidence)', v_key using errcode = '22023';
    end if;
  end loop;
  if p_process_id is null or not exists (
    select 1 from public.legal_processes lp
    where lp.id = p_process_id and lp.deleted_at is null
      and lp.case_value_lookup = 'SEARCHING' and lp.case_value_lookup_run_id = p_agent_run_id) then
    raise exception 'Este trabalho não é o pedido de valor da causa em aberto do processo (o valor pode já ter sido preenchido)' using errcode = '23514';
  end if;
  if jsonb_typeof(v_data -> 'case_value') not in ('number', 'null') then
    raise exception 'case_value precisa ser número em reais (ex.: 15000.00) ou null' using errcode = '22023';
  end if;
  if v_ev = '' or length(v_ev) > 500 then
    raise exception 'case_value_evidence é obrigatório (o trecho do documento ou o motivo), até 500 caracteres' using errcode = '22023';
  end if;
  if jsonb_typeof(v_data -> 'case_value') = 'number' then
    v_val := round((v_data ->> 'case_value')::numeric, 2);
    if v_val <= 0 or v_val >= 1000000000000 then
      raise exception 'Valor da causa fora do intervalo aceito' using errcode = '22023';
    end if;
  end if;
  return jsonb_build_object('legal_process_id', p_process_id, 'case_value', v_val, 'evidence', v_ev);
end
$$;

-- Aplica a resposta já conferida: proposta PENDING → APPROVED → APPLIED (sem
-- exigir revisão desde o nascimento, como o prazo direto da 059).
create or replace function private.case_value_direct_apply(p_proposal_id uuid, p_check jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ap   record;
  v_proc uuid := (p_check ->> 'legal_process_id')::uuid;
  v_val  numeric := (p_check ->> 'case_value')::numeric;
  v_msg  text;
begin
  select ap.id, ap.agent_run_id, ap.status, ap.requires_human_review into v_ap
  from public.agent_proposals ap where ap.id = p_proposal_id for update;
  if v_ap.id is null or v_ap.status <> 'PENDING' or v_ap.requires_human_review then
    raise exception 'Proposta fora da regra do valor da causa' using errcode = '23514';
  end if;
  update public.agent_proposals set status = 'APPROVED' where id = p_proposal_id;

  perform set_config('dg.case_value_auto', 'on', true);
  if v_val is not null then
    update public.legal_processes
       set case_value = v_val, case_value_source = 'AGENT',
           case_value_note = left('Petição inicial (agente): ' || (p_check ->> 'evidence'), 600),
           case_value_set_at = now(), case_value_lookup = null, case_value_lookup_run_id = null,
           case_value_publication_id = null
     where id = v_proc and case_value_lookup_run_id = v_ap.agent_run_id;
  else
    update public.legal_processes
       set case_value_lookup = case when case_value is null then 'NOT_FOUND' end,
           case_value_lookup_run_id = null,
           case_value_note = case when case_value is null
                                  then left('Não encontrado na petição inicial: ' || (p_check ->> 'evidence'), 600)
                                  else case_value_note end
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
                       'direct', true, 'case_value', v_val));

  v_msg := case when v_val is not null
                then 'Valor da causa lançado direto no processo, sem revisão: R$ ' || private.case_value_brl(v_val)
                else 'Valor da causa não encontrado: ' || (p_check ->> 'evidence') end;
  insert into public.agent_run_events (agent_run_id, kind, message, executor_id)
  select r.id, 'OUTPUT', left(v_msg, 500), r.executor_id from public.agent_runs r where r.id = v_ap.agent_run_id;
end
$$;

-- Porta de toda proposta (018 → 059). Igual à 059, mais o bloco do valor da
-- causa: UPDATE_CASE com case_value nos dados só existe no trabalho que o
-- processo espera, e é aplicado na hora.
create or replace function private.worker_create_proposal(
  p_agent_run_id     uuid,
  p_worker           text,
  p_proposal_type    text,
  p_payload          jsonb,
  p_idempotency_key  text,
  p_priority         text default 'NORMAL',
  p_legal_process_id uuid default null
)
returns table (proposal_id uuid, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope   record;
  v_process uuid;
  v_id      uuid;
  v_check   jsonb := '{}'::jsonb;
  v_direct  boolean := false;
  v_reason  text;
  v_cv      jsonb;
begin
  select * into v_scope from private.worker_scope(p_agent_run_id, p_worker);

  if p_proposal_type in ('CREATE_DEADLINE', 'REQUEST_DOCUMENT', 'UPDATE_CASE', 'CREATE_PROCESS')
     and v_scope.legal_case_id is null then
    raise exception '% só pode ser proposto numa execução ligada a um caso', p_proposal_type using errcode = '23514';
  end if;

  v_process := coalesce(p_legal_process_id, v_scope.legal_process_id);
  if v_process is not null and v_scope.legal_case_id is null then
    v_process := null;
  end if;
  if v_process is not null and not exists (
    select 1 from public.legal_processes p where p.id = v_process and p.legal_case_id = v_scope.legal_case_id
  ) then
    raise exception 'legal_process_id não pertence ao caso desta execução' using errcode = '23514';
  end if;

  -- Valor da causa (083): a mesma chamada repetida devolve a proposta já
  -- aplicada; a primeira passa pela conferência (que recusa o que não vale).
  if p_proposal_type = 'UPDATE_CASE' and coalesce(p_payload -> 'data', '{}'::jsonb) ? 'case_value' then
    select p.id into v_id from public.agent_proposals p
    where p.agent_run_id = p_agent_run_id and p.idempotency_key = p_idempotency_key;
    if v_id is not null then
      return query select v_id, false;
      return;
    end if;
    v_cv := private.case_value_direct_check(p_agent_run_id, v_process, p_payload);
    v_direct := true;
  end if;

  -- Prazo direto (059): confere antes de gravar, porque a proposta já nasce
  -- dizendo se exige revisão humana (a guarda não deixa desligar depois).
  if p_proposal_type = 'CREATE_DEADLINE' then
    v_check := private.judicial_direct_deadline_check(p_agent_run_id, v_scope.legal_case_id, v_process, p_payload);
    v_direct := coalesce((v_check ->> 'ok')::boolean, false);
    v_reason := v_check ->> 'reason';
  end if;

  insert into public.agent_proposals
    (agent_run_id, legal_case_id, legal_process_id, proposal_type, payload, requires_human_review, idempotency_key)
  values
    (p_agent_run_id, v_scope.legal_case_id, v_process, p_proposal_type, p_payload, not v_direct, p_idempotency_key)
  on conflict on constraint agent_proposals_idempotency_key do nothing
  returning id into v_id;

  if v_id is null then
    select p.id into v_id from public.agent_proposals p
    where p.agent_run_id = p_agent_run_id and p.idempotency_key = p_idempotency_key;
    return query select v_id, false;
    return;
  end if;

  -- Valor da causa: sem Revisões. Se a aplicação falhar, a chamada inteira
  -- falha (a proposta não fica gravada) e o agente recebe o motivo.
  if v_cv is not null then
    perform private.case_value_direct_apply(v_id, v_cv);
    return query select v_id, true;
    return;
  end if;

  if v_direct then
    begin
      perform private.judicial_direct_deadline_apply(v_id, v_check);
    exception when others then
      -- Nada fica pela metade: o bloco é desfeito e a proposta segue para
      -- Revisões, exigindo revisão humana (ligar a exigência a guarda aceita).
      v_direct := false;
      v_reason := 'não foi possível criar o prazo (' || sqlerrm || ')';
      perform set_config('dg.prazo_direto', '', true);
      update public.agent_proposals set requires_human_review = true where id = v_id;
    end;
  end if;

  if not v_direct then
    insert into public.reviews (legal_case_id, agent_proposal_id, priority)
    values (v_scope.legal_case_id, v_id, coalesce(p_priority, 'NORMAL'));
    if v_reason is not null then
      insert into public.agent_run_events (agent_run_id, kind, message, executor_id)
      select r.id, 'OUTPUT', left('Prazo não entrou direto na agenda (foi para Revisões): ' || v_reason, 500), r.executor_id
      from public.agent_runs r where r.id = p_agent_run_id;
    end if;
  end if;
  return query select v_id, true;
end
$$;

-- ═════════════════════════════ 6. telas ═══════════════════════════════════

-- Configuração e números (DG Brasil → Integrações). ADMIN e advogado leem.
create or replace function private.get_case_value_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s public.case_value_settings;
begin
  perform private.judicial_require_internal(false);
  select * into v_s from public.case_value_settings where id;
  return jsonb_build_object(
    'agent_id', v_s.agent_id,
    'auto_lookup', v_s.auto_lookup,
    'can_manage', private.is_admin(),
    'processes', (
      select jsonb_build_object(
        'with_cnj', count(*),
        'from_djen', count(*) filter (where lp.case_value_source = 'DJEN'),
        'from_agent', count(*) filter (where lp.case_value_source = 'AGENT'),
        'manual', count(*) filter (where lp.case_value_source = 'MANUAL'),
        'searching', count(*) filter (where lp.case_value_lookup = 'SEARCHING'),
        'not_found', count(*) filter (where lp.case_value is null and lp.case_value_lookup = 'NOT_FOUND'),
        'waiting', count(*) filter (where lp.case_value is null and lp.case_value_lookup is null))
      from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
      where lp.cnj_number is not null and lp.deleted_at is null and c.deleted_at is null
        and lp.status not in ('CLOSED', 'ARCHIVED')));
end
$$;

create or replace function public.get_case_value_settings()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.get_case_value_settings() $$;

-- Salvar (ADMIN). Chaves ausentes não mudam.
create or replace function private.save_case_value_settings(p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agent uuid := nullif(p_settings ->> 'agent_id', '')::uuid;
begin
  perform private.judicial_require_internal(true);
  if v_agent is not null and not exists (
    select 1 from public.agents a where a.id = v_agent and a.status = 'ACTIVE' and a.deleted_at is null) then
    raise exception 'Agente inexistente ou inativo' using errcode = '23514';
  end if;
  update public.case_value_settings
     set agent_id = case when p_settings ? 'agent_id' then v_agent else agent_id end,
         auto_lookup = coalesce((p_settings ->> 'auto_lookup')::boolean, auto_lookup),
         updated_by = auth.uid(), updated_at = now()
   where id;
  -- Agente escolhido agora: os "sem agente" voltam para a fila da rodada.
  if v_agent is not null then
    perform set_config('dg.case_value_auto', 'on', true);
    update public.legal_processes
       set case_value_lookup = null, case_value_note = null
     where case_value is null and case_value_lookup = 'NOT_FOUND'
       and case_value_note = 'Nenhum agente escolhido para ler a petição inicial (DG Brasil → Integrações).';
    perform set_config('dg.case_value_auto', '', true);
  end if;
  return jsonb_build_object('ok', true);
end
$$;

create or replace function public.save_case_value_settings(p_settings jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.save_case_value_settings(p_settings) $$;

-- "Buscar na petição inicial" (tela do processo): ADMIN ou advogado, na hora.
create or replace function private.request_case_value_lookup(p_process_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.judicial_require_internal(false);
  v_run uuid;
begin
  if not exists (select 1 from public.case_value_settings s where s.id and s.agent_id is not null) then
    raise exception 'Escolha o agente que lê o valor da causa em DG Brasil → Integrações' using errcode = '55000';
  end if;
  if not exists (select 1 from public.legal_processes lp join public.legal_cases c on c.id = lp.legal_case_id
                 where lp.id = p_process_id and lp.deleted_at is null and c.deleted_at is null) then
    raise exception 'Processo não encontrado' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.legal_processes lp join public.agent_runs ar on ar.id = lp.case_value_lookup_run_id
             where lp.id = p_process_id and lp.case_value_lookup = 'SEARCHING'
               and ar.status in ('QUEUED', 'RUNNING', 'WAITING_HUMAN')) then
    raise exception 'O agente já está procurando o valor da causa deste processo' using errcode = '55000';
  end if;
  v_run := private.case_value_request_lookup(p_process_id, v_uid);
  if v_run is null then
    raise exception '%', coalesce((select lp.case_value_note from public.legal_processes lp where lp.id = p_process_id),
                                  'O agente não pôde ser acionado') using errcode = '55000';
  end if;
  return jsonb_build_object('agent_run_id', v_run);
end
$$;

create or replace function public.request_case_value_lookup(p_process_id uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.request_case_value_lookup(p_process_id) $$;

-- ═════════════════════════════ 7. agendamento ═════════════════════════════
-- A cada 10 min. cron.schedule com nome é idempotente.

do $$
begin
  if to_regnamespace('cron') is not null then
    perform cron.schedule('dg-valor-da-causa', '*/10 * * * *', 'select private.case_value_kick()');
  else
    raise notice 'pg_cron indisponível: agende private.case_value_kick() a cada 10 minutos';
  end if;
end
$$;

-- ═════════════════════════════ 8. permissões ══════════════════════════════

-- Blocos internos e gatilhos: ninguém chama direto.
revoke all on function private.legal_processes_case_value_origin() from public, anon, authenticated, service_role;
revoke all on function private.case_value_from_text(text) from public, anon, authenticated, service_role;
revoke all on function private.case_value_brl(numeric) from public, anon, authenticated, service_role;
revoke all on function private.case_value_from_publication(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function private.judicial_publications_case_value() from public, anon, authenticated, service_role;
revoke all on function private.case_value_request_lookup(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_value_kick() from public, anon, authenticated, service_role;
revoke all on function private.agent_runs_case_value_finished() from public, anon, authenticated, service_role;
revoke all on function private.case_value_direct_check(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.case_value_direct_apply(uuid, jsonb) from public, anon, authenticated, service_role;
-- Telas: pública (invoker) → privada (definer); a privada confere o papel.
revoke all on function private.get_case_value_settings() from public, anon, authenticated, service_role;
revoke all on function public.get_case_value_settings() from public, anon, authenticated, service_role;
revoke all on function private.save_case_value_settings(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.save_case_value_settings(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.request_case_value_lookup(uuid) from public, anon, authenticated, service_role;
revoke all on function public.request_case_value_lookup(uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_case_value_settings() to authenticated;
grant execute on function public.get_case_value_settings() to authenticated;
grant execute on function private.save_case_value_settings(jsonb) to authenticated;
grant execute on function public.save_case_value_settings(jsonb) to authenticated;
grant execute on function private.request_case_value_lookup(uuid) to authenticated;
grant execute on function public.request_case_value_lookup(uuid) to authenticated;
-- Porta do worker (018/059): só o dg_worker.
revoke all on function private.worker_create_proposal(uuid, text, text, jsonb, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function private.worker_create_proposal(uuid, text, text, jsonb, text, text, uuid) to dg_worker;
