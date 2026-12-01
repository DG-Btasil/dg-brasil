-- 086 · Agente do valor da causa (valor-causa-dg): o último recurso da
--       conferência do valor da causa (083/084/085).
--
-- Pedido da dona do escritório (01/12/2026): criar o agente que lê a petição
-- inicial quando o DG Brasil não consegue sozinho (PDF escaneado, nome de
-- arquivo fora do padrão, cliente com vários processos).
--
-- O problema: o trabalho de um agente só enxerga os documentos ligados ao CASO
-- (case_documents). Os arquivos que a sincronização traz da pasta do cliente no
-- Google Drive (041) entram como documentos do CLIENTE, sem caso. O agente não
-- veria a petição.
--
--   1. Trabalho de valor da causa (o processo aponta para ele em
--      legal_processes.case_value_lookup_run_id, gravado só pela 083): além dos
--      documentos do caso, o trabalho lista e abre os documentos do CLIENTE do
--      caso cujo título ou nome do arquivo parece petição inicial ou emenda
--      ("inicial", "emenda", "PI"; contestação, réplica, procuração, contrato e
--      afins ficam de fora). Só esses, só desse cliente, e só enquanto o
--      processo espera o trabalho. Nenhum outro trabalho muda. O conector do
--      computador do escritório não muda (as portas são as mesmas).
--   2. O pedido ao agente (083) diz que os arquivos já estão na pasta entrada,
--      que não é para abrir o Drive, e o que o DG Brasil já tentou.
--   3. Registro do agente no site, no molde da 054/080: "Valor da causa ·
--      petição inicial", agente local valor-causa-dg, ATIVO. NÃO é escolhido
--      em Integrações: a dona escolhe depois de instalar o agente no computador
--      do escritório (o instalador o baixa de /executor/agentes/). Agente com o
--      mesmo slug fica como está.
--
-- 001–085 não são alteradas (funções da 039, 040 e 083 redefinidas com as
-- mesmas assinaturas).

-- ═════════════════════════════ 1. documentos do cliente no trabalho ═══════

-- Documentos do CLIENTE que o trabalho de valor da causa também vê.
create or replace function private.case_value_run_documents(p_agent_run_id uuid)
returns table (document_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id
  from public.legal_processes lp
  join public.legal_cases c on c.id = lp.legal_case_id
  join public.documents d on d.client_id = c.client_id and d.deleted_at is null
  join lateral (select x.original_filename from public.document_versions x where x.document_id = d.id
                order by x.version_number desc limit 1) v on true
  where lp.case_value_lookup_run_id = p_agent_run_id and lp.case_value_lookup = 'SEARCHING' and lp.deleted_at is null
    and (coalesce(d.title, '') || ' ' || coalesce(v.original_filename, '')) ~* '(inicial|emenda|(^|[^a-z])pi([^a-z]|$))'
    and (coalesce(d.title, '') || ' ' || coalesce(v.original_filename, ''))
        !~* '(contesta|r[ée]plica|impugna|recurso|apela|embargo|procura[çc]|declara[çc]|contrato|substabelec|despacho|decis[ãa]o|senten[çc]a)'
$$;

-- Lista do trabalho (040): os documentos do caso e, no trabalho de valor da
-- causa, as petições do cliente.
create or replace function private.executor_list_documents(p_token_hash text, p_agent_run_id uuid, p_lease_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope record;
begin
  select * into v_scope from private.worker_scope(p_agent_run_id,
    private.executor_lease(p_token_hash, p_agent_run_id, p_lease_hash, 'documents.read'));
  if v_scope.legal_case_id is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'document_id', d.id, 'title', d.title, 'category', d.category::text, 'visibility', d.visibility,
      'version_id', v.id, 'version_number', v.version_number, 'filename', v.original_filename,
      'mime_type', v.mime_type, 'size', v.file_size, 'checksum_sha256', v.checksum_sha256,
      'source', v.source, 'created_at', v.created_at) order by d.category, d.title)
    from public.documents d
    join lateral (select x.* from public.document_versions x where x.document_id = d.id
                  order by x.version_number desc limit 1) v on true
    where d.deleted_at is null
      and (d.id in (select cd.document_id from public.case_documents cd where cd.legal_case_id = v_scope.legal_case_id)
           or d.id in (select x.document_id from private.case_value_run_documents(p_agent_run_id) x))), '[]'::jsonb);
end
$$;

-- Abrir uma versão (039): do caso ou, no trabalho de valor da causa, as
-- petições do cliente.
create or replace function private.worker_open_document(p_agent_run_id uuid, p_worker text, p_document_version_id uuid)
returns table (
  storage_object_name text, original_filename text, file_size bigint, mime_type text,
  document_id uuid, title text, category text, version_number integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope record;
begin
  select * into v_scope from private.worker_scope(p_agent_run_id, p_worker);
  if v_scope.legal_case_id is null then
    return;
  end if;
  return query
  select v.storage_object_name, v.original_filename, v.file_size, v.mime_type,
         d.id, d.title, d.category::text, v.version_number
  from public.document_versions v
  join public.documents d on d.id = v.document_id and d.deleted_at is null
  where v.id = p_document_version_id
    and (exists (select 1 from public.case_documents cd where cd.document_id = d.id and cd.legal_case_id = v_scope.legal_case_id)
         or d.id in (select x.document_id from private.case_value_run_documents(p_agent_run_id) x));
  if found then
    perform private.record_personal_data_access(v_scope.client_id, 'DOCUMENT_VERSION', p_document_version_id,
                                                'DOWNLOAD', 'Execução de agente');
  end if;
end
$$;

-- ═════════════════════════════ 2. o pedido ao agente ══════════════════════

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
         lp.case_value_check_note, lp.adverse_party_summary, lp.responsible_user_id, c.assigned_lawyer_id,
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
    || E'.\nNosso cliente: ' || coalesce(nullif(left(btrim(regexp_replace(coalesce(v_proc.client_name, ''), '\s+', ' ', 'g')), 100), ''), 'sem nome no cadastro')
    || coalesce(E'\nParte contrária: ' || nullif(left(btrim(regexp_replace(v_proc.adverse_party_summary, '\s+', ' ', 'g')), 150), ''), '')
    || case when v_proc.case_value is not null
            then E'\nValor hoje no cadastro: R$ ' || private.case_value_brl(v_proc.case_value)
                 || ' (' || case v_proc.case_value_source when 'DJEN' then 'lido de publicação do DJEN'
                              when 'DRIVE' then 'lido da petição inicial no Drive' when 'AGENT' then 'lido da petição inicial'
                              else 'digitado' end || ').'
            else '' end
    || coalesce(E'\nO que o DG Brasil já tentou: ' || nullif(btrim(v_proc.case_value_check_note), ''), '')
    || E'\n\nOS ARQUIVOS: os documentos do caso e, do cliente, os que parecem petição inicial ou emenda (vindos da pasta '
    || 'dele no Google Drive) já estão na pasta entrada deste trabalho. Não abra o Drive nem outras pastas. Petição '
    || 'escaneada: leia as páginas como imagem.'
    || E'\n\nO QUE FAZER: encontre a PETIÇÃO INICIAL deste processo (contra a parte contrária acima) e leia o valor da causa '
    || 'que ela declara (normalmente no fim: "Dá-se à causa o valor de R$ …"). Se uma emenda à inicial corrigiu o valor, '
    || 'use o valor corrigido. NÃO calcule nem estime: só vale o valor escrito no documento. Cliente com petições contra '
    || 'réus diferentes e sem como saber qual é a deste processo: não escolha.'
    || E'\n\nACHOU: chame a ferramenta propor UMA vez, tipo UPDATE_CASE, resumo "Valor da causa: R$ …", dados '
    || '{case_value: o valor em reais, número com ponto decimal (ex.: 15000.00), case_value_evidence: o arquivo, a página e o '
    || 'trecho (ex.: "INICIAL - BANCO PAN.pdf, p. 18: Dá-se à causa o valor de R$ 15.000,00")}. Não mande outros campos. '
    || 'ATENÇÃO: o valor ENTRA DIRETO no cadastro do processo, sem revisão de um advogado.'
    || E'\n\nNÃO ACHOU: chame propor tipo UPDATE_CASE, resumo "Valor da causa não encontrado", dados {case_value: null, '
    || 'case_value_evidence: o motivo (ex.: "a petição inicial não está entre os documentos do trabalho")}. A equipe preenche à mão.';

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
  perform set_config('dg.actor_user_id', '', true);
  return v_run;
end
$$;

-- ═════════════════════════════ 3. o registro do agente ════════════════════

do $$
declare
  v_id      uuid;
  v_version uuid;
begin
  if exists (select 1 from public.agents a where a.slug = 'valor-causa-dg') then
    raise notice 'Agente do valor da causa já cadastrado: nada a fazer';
    return;
  end if;
  v_id := gen_random_uuid();
  insert into public.agents (id, slug, name, description, purpose, status)
  values (v_id, 'valor-causa-dg', 'Valor da causa · petição inicial',
          'Lê a petição inicial (ou a emenda) de um processo, inclusive PDF escaneado, e informa o valor da causa escrito nela. É o último recurso da conferência do valor da causa, quando o DJEN e a leitura automática do Drive não resolvem.',
          'Conferir e preencher o valor da causa a partir da petição inicial.',
          'DRAFT');
  insert into public.agent_versions (agent_id, instructions, configuration)
  values (v_id,
          concat_ws(E'\n',
            'Como entregar no DG Brasil:',
            '- O agente termina a resposta com um bloco PROPOR (tipo UPDATE_CASE, resumo, dados). Chame a ferramenta propor UMA vez, exatamente com esses dados.',
            '- Os arquivos estão na pasta entrada do trabalho. Não abra o Drive nem outras pastas.',
            '- O valor informado entra direto no cadastro do processo, sem Revisões: só o valor lido na peça; na dúvida, "não encontrado" (case_value: null, com o motivo).',
            '- Nunca escreva ao cliente nem diga que algo foi enviado ou protocolado.'),
          jsonb_build_object('local_agent', 'valor-causa-dg'))
  returning id into v_version;
  update public.agents set current_version_id = v_version, status = 'ACTIVE' where id = v_id;
end
$$;

-- ═════════════════════════════ 4. permissões ══════════════════════════════

revoke all on function private.case_value_run_documents(uuid) from public, anon, authenticated, service_role;
revoke all on function private.case_value_request_lookup(uuid, uuid) from public, anon, authenticated, service_role;
-- Portas da 039/040: as mesmas permissões de antes.
revoke all on function private.worker_open_document(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function private.executor_list_documents(text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.worker_open_document(uuid, text, uuid) to dg_worker;
grant execute on function private.executor_list_documents(text, uuid, text) to dg_worker;
