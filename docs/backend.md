# Backend de domínio (Etapa 4.2)

Backend real do DG Brasil dentro do próprio Next.js — sem segundo servidor.
A interface (Etapa 4.3) passa a consumir estas operações no lugar dos mocks.

```
Navegador
  → Server Action  (src/server/domain/<domínio>/actions.ts)   "use server"
      → runAction: correlation ID, sessão aal2 + termos + permissão, Zod
  → Service        (service.ts)     regra de negócio, autorização contextual
  → Repository     (repository.ts)  queries/RPCs, colunas explícitas
  → Supabase/Postgres               RLS + funções do banco (segunda barreira)

Operação longa (agentes): Service → request_agent_run → pgmq → worker
```

## Camadas

| Camada | Arquivo | Faz | Não faz |
|---|---|---|---|
| Server Action | `actions.ts` | Recebe `unknown`, chama `runAction` com schema e permissão | SQL, regra de negócio |
| Service | `service.ts` | Permissão por contexto (interno × parceiro), invariantes de aplicação, coordenação | Montar SQL, confiar em id/papel do navegador |
| Repository | `repository.ts` | Queries, RPCs, `unwrap`/`fromDbError` | Regras de negócio |
| Mappers | `mappers.ts` | Banco (snake_case) ↔ domínio (camelCase); payloads de gravação | I/O |
| DTOs | `dto.ts` | Um DTO por superfície (ex.: `ClientInternalDTO` × `ClientPartnerDTO`) | DTO "gigante" compartilhado |
| Schemas | `schemas.ts` | Zod de toda entrada externa | — |

Services e repositories não importam Next.js: recebem um `ServiceContext`
(`src/server/core/context.ts`) com `db` (Supabase com o JWT do **usuário**),
`session` (identidade validada no servidor), `requestId` e `log`. Por isso os
mesmos services rodam na Server Action e no teste de integração.

**Server Actions × Route Handlers.** Operações internas da aplicação são Server
Actions (proteção nativa de origem/CSRF do Next). Route Handler só para HTTP
explícito: callbacks (`/auth/confirm`), integrações futuras, streaming. Nenhuma
operação tem os dois. Não há API pública nem versionamento `/v1`.

## Fronteira de autorização

`runAction` (`src/server/core/action.ts`) para TODA operação:

1. correlation ID novo (`randomUUID`, sem PII);
2. `authorizeAction(permissão)`: sessão válida no Auth, conta/vínculo/escritório
   ativos, termos aceitos, **MFA aal2** e permissão da matriz central — o papel
   vem do banco nesta requisição, nunca do navegador;
3. input validado pelo schema Zod (`VALIDATION` com erros por campo);
4. client Supabase do usuário com cabeçalho `x-dg-request-id`;
5. service; erro → `DomainResult` com mensagem segura.

Dentro do service: `requirePermission`, `requireInternal`, `requireRole`,
`isPartner` (`context.ts`). `organizationId`, `userId` e papel vêm de
`ctx.session`. A RLS e as funções do banco continuam como segunda barreira —
e regras que o banco já garante (máquina de estados, CPF único, snapshot de
parceria, ledger) **não** são reimplementadas em TypeScript.

## Modelo de erro

`src/server/core/errors.ts`: `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`,
`CONFLICT`, `VALIDATION`, `INVALID_STATE`, `DUPLICATE_CLIENT`,
`BUSINESS_RULE`, `RATE_LIMITED` (≈ HTTP 429), `INTERNAL`. O navegador recebe:

```ts
{ ok: true, data, requestId } | { ok: false, error: { code, message, fieldErrors? }, requestId }
```

`fromDbError` (`db-errors.ts`) traduz o Postgres: mensagens escritas por nós
nas funções do banco (português) passam; mensagens da plataforma (nomes de
tabela, constraint, RLS) nunca — viram texto genérico. Unique de CPF/CNPJ →
`DUPLICATE_CLIENT` ("Cliente já cadastrado no sistema."); CNJ → `CONFLICT`
amigável; `PGRST116` → `NOT_FOUND`. Registro de outro escritório é sempre
"não encontrado" (não revela que existe).

## Correlation ID, logs e observabilidade

- `requestId` (UUID) em todo log da operação e no cabeçalho `x-dg-request-id`.
  A migration 025 instala uma pré-requisição do PostgREST que copia o cabeçalho
  (só se for UUID) para `dg.request_id`: os eventos de `audit_events` e
  `personal_data_access_events` da operação ficam com o mesmo ID.
- `src/server/core/logger.ts`: uma linha JSON por evento; campos com nome
  sensível (cpf, email, nome, prompt, conteúdo, token…) viram `[oculto]` e
  todo texto passa por redação (CPF, CNPJ, e-mail, JWT). `setLogSink` permite
  plugar Sentry depois sem mudar quem loga.

## Paginação, filtros e colunas

`src/server/core/pagination.ts`: página 1-based, 25 por padrão, máximo 50,
`count: exact`. Ordenação só por whitelist (`sortSchema`): o navegador manda o
nome público (`name`), o servidor escolhe a coluna (`display_name`). Busca
textual escapa curingas do `ILIKE`. Nenhum `select *`: colunas explícitas, e
DTO de parceiro com menos colunas que o interno.

## Exportação de planilhas (CSV)

Onde está ligada: Clientes (`/clientes`), Processos (`/processos`), Prazos
(`/prazos`) e as cinco listas do Financeiro (`/financeiro`: por processo,
contratos, a receber, recebimentos e despesas). As listas de contratos e de
despesas dentro do caso e do processo não têm o botão. Colunas de cada
planilha: `export.ts` do domínio (`clients`, `processes`, `processes/deadlines`,
`finance`). Em recebimentos, cada lançamento sai com a parte do escritório e a
do parceiro (a divisão que o banco gravou); estorno e ajuste para menos saem
com valor negativo, como número.

Em todas: botão "Exportar planilha" (só ADMIN). O
arquivo sai com os filtros e a ordem da tela, em CSV que o Excel brasileiro
abre direto (`;`, BOM UTF-8, datas dd/mm/aaaa, vírgula decimal). Limite de
**5.000 linhas** por arquivo (`EXPORT_MAX_ROWS`); passou disso, sai cortado e a
tela avisa. Toda exportação grava `DATA_EXPORTED` na auditoria ANTES de o
arquivo sair (migration 066): tipo da lista, filtros e quantidade de linhas. O
texto da busca não é gravado (vira `search: true`) e o banco recusa filtro que
pareça CPF, CNPJ ou e-mail. CPF/CNPJ sai completo e com máscara no arquivo
(sem máscara o Excel corta zeros e estraga o CNJ); nunca vai para URL nem log.

Planilha com dado de cliente (clientes, processos, prazos) passa `clientIds` ao
`exportCsv`: cada cliente ganha um acesso "Exportou · Exportação de dados" em
"Acessos a dados pessoais (LGPD)", ligado ao `DATA_EXPORTED`
(`record_personal_data_export`, migration 071). As planilhas do Financeiro
ainda não passam os clientes.

Para ligar outra lista (três passos):

```ts
// 1. server/domain/<x>/service.ts — mesmas consultas da lista, até o limite
export async function exportDeadlines(ctx: ServiceContext, input: ListDeadlinesInput): Promise<ExportFileDTO> {
  requirePermission(ctx, "data.export");
  const { rows, total, truncated } = await collectForExport((page) => repo.listDeadlines(ctx.db, filtersOf(input), page, sortOf(input)));
  return exportCsv(ctx, {
    kind: "deadlines",          // vai para a auditoria (minúsculas, sem espaço)
    fileName: "prazos",         // prazos-2026-11-13.csv
    columns: [
      { header: "Prazo", value: (d) => d.title },
      { header: "Vencimento", value: (d) => csvDate(d.due_at) },   // csvDate, csvDateTime, csvMoney
    ],
    rows,
    filters: { q: input.q, status: input.status },   // q nunca é gravado
    total,
    truncated,
  });
}

// 2. server/domain/<x>/actions.ts
export async function exportDeadlinesAction(input: unknown) {
  return runAction({ name: "deadlines.export", permission: "data.export", schema: listDeadlinesSchema, input, handler: service.exportDeadlines });
}

// 3. na tela, com a MESMA entrada da listagem
<ExportButton action={exportDeadlinesAction} input={deadlineQueryToInput(query)} />
```

`collectForExport` pede páginas de 500 (o PostgREST do projeto devolve no
máximo 1000 linhas) e para no limite. Consulta auxiliar com `in (ids)` usa
`chunked(ids, 100)`: os ids vão na URL. Código: `server/domain/exports/`
(`csv.ts` puro, `service.ts`) e `features/export/export-button.tsx`.

## Lixeira e número CNJ de processo excluído (066)

Excluir cliente, processo ou documento é exclusão lógica (`deleted_at`) e não
mexe em mais nada. A Lixeira (`/configuracoes/lixeira`, só ADMIN) lista os três
e restaura. Regras que ficam no banco:

- **CPF/CNPJ**: continua "um CPF/CNPJ = um cliente", contando o excluído. Quem
  tenta cadastrar o documento de um cliente excluído recebe a orientação de
  restaurar (`DELETED_CLIENT_MESSAGE`).
- **CNJ**: o índice único da 008 não mudou. Quando alguém cadastra (ou corrige)
  um processo com o número de um processo EXCLUÍDO, o excluído solta o número
  (`released_cnj_number` guarda o que ele tinha). Restaurar devolve o número, se nenhum processo ativo o
  estiver usando. Publicações e movimentações que o excluído já tinha ficam
  com ele. Os índices não viraram parciais porque a importação (042) e o
  portal do parceiro (025/045) supõem uma linha por CPF/CNPJ e por CNJ.
- O que não se desfaz: publicações e andamentos que saíram enquanto o processo
  esteve excluído não foram capturados. A tela diz isso antes de restaurar.

## Cache

Dado jurídico nunca passa por cache compartilhado: o client do servidor usa
`fetch` com `cache: "no-store"` e as rotas autenticadas são dinâmicas.

## Supabase clients e service role

| Client | Onde | Uso |
|---|---|---|
| `createSupabaseServerClient({ requestId })` | Server Actions / Server Components | **Padrão.** JWT do usuário, RLS vale |
| `createSupabaseBrowserClient` | Telas de login/MFA | Só Auth no navegador |
| `createSupabaseAdminClient` | Servidor, `server-only` | Inventário abaixo — qualquer outro uso é bug |

### Inventário da service role (completo)

| Onde | Operação | Por que não dá com o JWT | Pré-validação | Auditoria |
|---|---|---|---|---|
| `server/auth/team-actions.ts` → `inviteUser` | `create_invitation` com `p_actor` | A RPC foi fechada ao navegador (023: impedia sondar quais e-mails têm conta) | `authorizeAction` (aal2) + papel; o banco revalida o papel do ator | `USER_INVITED` com o ator |
| `server/auth/team-actions.ts` → envio do convite | `auth.admin.inviteUserByEmail` / `updateUserById` / `resetPasswordForEmail` | Admin API do Auth | Convite já criado e autorizado pelo banco | Convite auditado |
| `server/auth/team-actions.ts` → `resetUserMfa` | `auth.admin.mfa.listFactors/deleteFactor` + `record_auth_event` | Admin API do Auth | Só ADMIN, nunca a si mesmo; o banco revalida | `MFA_RESET_REQUESTED/COMPLETED` |
| `server/domain/documents/signed-storage.ts` | `createSignedUploadUrl`, `info`, `createSignedUrl(60 s)` no bucket `legal-documents` | Buckets privados sem política para o usuário (017) | `authorize_document_upload/download` com o JWT do usuário devolve o caminho exato; o servidor confere e só assina esse caminho | `DOCUMENT_DOWNLOADED` + acesso LGPD gravados pela RPC, ator USER |
| `server/domain/imports/storage.ts` (Etapa 7) | `createSignedUploadUrl`, `download` e `remove` no bucket `imports` | Bucket privado com política RESTRICTIVE para o usuário (017) | `import_create_job` / `import_authorize_file` / `import_files_to_delete` (042) com o JWT do ADMIN devolvem o caminho exato (`jobs/{id}/source.{csv\|xlsx}`); o servidor recalcula a regra e só usa esse caminho | Job e conflitos auditados por gatilho (013); resumo `IMPORT_JOB_SUMMARY` ao concluir |

Nenhuma consulta ou gravação de domínio usa a service role. A Etapa 4.3.2
(sessões) **não** acrescentou uso: listar e encerrar as próprias sessões usa o
JWT do usuário (`auth.signOut({ scope: "others" | "global" })` e RPCs da 038). A importação (042) lê e grava tudo com o JWT do ADMIN; só o arquivo no Storage passa pela service role, como os documentos. `grep createSupabaseAdminClient src` lista exatamente estes arquivos.

## Domínios

Cada domínio fica em `src/server/domain/<domínio>/` com `schemas`, `dto`,
`mappers`, `repository`, `service`, `actions` e testes unitários ao lado;
integração em `tests/integration/<domínio>.int.test.ts`.

| Domínio | Operações | Mecanismo no banco |
|---|---|---|
| Clientes | listar/buscar (paginado), ficha (LGPD), consultar CPF/CNPJ, criar, editar, contato/endereço do parceiro, inativar/reativar, excluir (ADMIN), relacionamentos | `client_directory`, `save_client`, `set_client_status`, `partner_lookup_client` (025); representantes/sócios de PJ: `replace_company_people` (028, estado final atômico) |
| Casos | listar, ficha, criar (interno), envio pelo portal, editar rascunho, enviar, pedir documentos, aceitar, rejeitar, iniciar, encerrar, arquivar, advogado, troca de origem, exceção de status | `partner_submit_case`, `change_case_origin`, `override_case_status`; máquina de estados e snapshot por trigger |
| Processos e prazos | processos (CRUD, partes), movimentações (só MANUAL pela tela), prazos (criar com chave de envio, editar, cumprir, cancelar com motivo, perdido, reabrir com motivo, conferir prazo de agente; agenda do escritório com filtros; próximos e vencidos derivados) | `deadline_agenda`, `deadline_transition`, `deadline_mark_checked`, `create_deadline_once` (063); `deadline_status` (026) |
| Documentos | listar, ficha, criar/vincular, preparar e confirmar upload (idempotente), download, visibilidade, arquivar, excluir, verificação; pendências (criar, solicitar, atender com versão, aprovar/rejeitar) | `authorize_document_upload/download` (026) + Storage assinado |
| Solicitações ao parceiro | listar, ficha com mensagens, criar, responder (atômico), resolver/cancelar | `answer_partner_request` + máquina de estados (026) |
| Revisões | listar (lista ou agrupada por execução do agente, com busca por texto), ficha (conteúdo do alvo), atribuir, decidir, decidir em conjunto, reabrir | `decide_review` (nunca `UPDATE reviews.status`); `list_review_groups` e `list_review_queue` (067); `list_review_queue_ids` e `list_review_agents` (086) |
| Análises | listar, ficha, iniciar, documentos que faltam, enviar ao agente | `legal_analyses` + `request_agent_run_once` |
| Execuções de agente | pedir (idempotente), resumos, cancelar (ADMIN) | `request_agent_run_once` (026), `get_agent_run_summaries` |
| Financeiro | modelos, contratos (com reabertura), parcelas, lançamentos (recebimento, ajuste, estorno — append-only), extrato de recebimentos por período, "a receber", despesas, divisões (leitura), parcerias, repasses, visão do parceiro | ledger + views; chaves de idempotência e `create_partner_transfer` (026, 064); listas e totais somados no banco (`finance_agreement_list`, `finance_receipt_statement`, `finance_receivables`, `finance_summary`, 064) |
| Organizações | escritório proprietário, parceiros (listar, cadastrar atômico, editar, status, divisão padrão), usuários (leitura), divisão do próprio escritório (administrador do parceiro) | `create_partner_office` (026), `get_my_partner_settings` (027); gestão de equipe segue em `server/auth/team-actions.ts` |
| Notificações | listar, contar não lidas, marcar lida(s); preferências por categoria (Segurança e Prazos não desligam) | RLS do próprio usuário (aal2); `private.notify` (037, 063) |
| Integração judicial (043) | visão e configuração; OABs (ADMIN e administrador do parceiro); cobertura; publicações (listar, abrir, criar prazo, sem prazo, reabrir); prévia da contagem; calendário; buscar agora | RPCs `*_judicial_*` (invoker → definer, papel conferido no banco); busca no DJEN pelo servidor com `dg_worker` (`docs/judicial.md`) |
| Conta (`server/domain/account`) | sessões da própria conta (lista, MFA), sair dos outros dispositivos, sair de todos — toda sessão liberada, qualquer papel, sem `userId` no input | `get_my_sessions`, `record_account_security_event` (038) + `auth.signOut({ scope })` com o JWT do usuário |
| Auditoria | eventos e acessos a dado pessoal (ADMIN, paginado, metadata por whitelist, sem IP/navegador) | `audit_events`, `personal_data_access_events` |
| Lixeira (`server/domain/trash`, 066) | listar clientes, processos e documentos excluídos (quem excluiu, quando, busca e página no servidor), restaurar — só ADMIN (`trash.manage`) | `trash_list`, `restore_client`, `restore_process`, `restore_document` (o banco confere o ADMIN, recusa a restauração que deixaria dois registros ativos com o mesmo CPF/CNPJ ou CNJ e grava a auditoria) |
| Exportação (`server/domain/exports`, 066) | CSV das listas com os filtros da tela — só ADMIN (`data.export`); ligada em Clientes, Processos, Prazos e nas cinco listas do Financeiro | `record_data_export` grava `DATA_EXPORTED` (tipo, filtros, quantidade de linhas; nunca o conteúdo) |
| Busca global (`server/domain/search`) | uma action que chama as buscas das listas de clientes, casos e processos, 5 resultados por grupo | nenhuma função própria: permissão e RLS das listas |

## Prazos (063)

Tela: aba Prazos do processo e a agenda `/prazos` (todos os prazos do
escritório, agrupados por dia, vencidos no topo; mesma permissão de ver
processos; parceiro não entra). Prazo de caso sem processo aparece e é tratado
na agenda.

- **Leitura**: tudo sai da view `deadline_agenda` (security_invoker): prazo +
  situação efetiva (`OVERDUE` derivado) + cliente, caso, processo e CNJ. Filtros
  no servidor: responsável (`me`), situação gravada ou derivada, tipo, período
  (datas do fuso do escritório), "do agente, não conferidos", caso e processo.
- **Situação**: o banco é quem decide (gatilho `deadlines_transition_guard` e
  `deadline_transition`): em aberto → cumprido, cancelado ou perdido; e de volta
  para em aberto ao **reabrir**. Cancelar e reabrir exigem motivo. Cancelar,
  perder e reabrir gravam auditoria própria com o motivo (`DEADLINE_CANCELLED`,
  `DEADLINE_MISSED`, `DEADLINE_REOPENED`). O service só chama a função: não repete
  a regra. A edição continua só em prazo em aberto.
- **Prazo de agente**: `source = 'AGENT'` (prazo direto ou aprovado em Revisões)
  aparece com o selo "Agente, sem conferência" até alguém clicar em "Conferido"
  (`deadline_mark_checked`: quem, quando, uma vez só, auditado). Prazo de
  proposta corrigida em "Corrigir e aprovar" já nasce conferido por quem
  corrigiu (071: gatilho em `agent_proposals`, auditoria `DEADLINE_CHECKED`
  com `via = PROPOSAL_CORRECTED`). O aplicador
  grava o `deadline_type` da proposta quando vem (o contrato do computador do
  escritório aceita a chave opcional `deadline_type`).
- **Audiência**: tipo `HEARING` guarda hora (em `due_at`), modalidade, local e
  link (`hearing_mode`, `hearing_location`, `hearing_link`). Nos outros tipos o
  vencimento continua sendo o fim do dia em Brasília.
- **Avisos** (`private.notify_deadline_reminders`, a cada 15 min): 5, 3 e 1 dia
  útil antes, no dia, e vencido uma vez por dia útil enquanto estiver em aberto
  (vencido avisa também os ADMINs). Destinatário de reserva: responsável ativo →
  advogado do caso ativo → ADMINs. A data entra na chave do aviso (mudou a data,
  rearma). Dia útil = `private.non_business_reason` sem tribunal (feriados
  nacionais, recesso e dias cadastrados para todos os tribunais). A categoria
  Prazos não se desliga. **Não há envio por e-mail**: os avisos são só no
  sistema.
- **Aplicador de propostas**: não cria prazo em caso ou processo excluído;
  `due_at` só com a data vale como fim do dia em Brasília; proposta aprovada que
  falha ao aplicar avisa quem aprovou e os ADMINs.

### Revisões: fila por execução e decisão em conjunto (067)

- **Execução e responsável ao nascer.** O banco grava em `reviews.agent_run_id`
  a execução do agente que gerou o item (proposta, resultado de análise ou
  minuta) e atribui a revisão ao advogado responsável pelo caso, se ele estiver
  ativo. Nada disso vem do navegador. Item enviado por pessoa fica sem execução.
  O aviso "revisão atribuída" sai uma vez por execução e por responsável.
- **Fila agrupada (padrão) e lista.** `list_review_groups` devolve um grupo por
  execução (agente, caso, cliente, quando chegou, contagem por tipo, prioridade
  mais alta); o que veio de pessoas forma um grupo por caso. Abrir o grupo usa a
  listagem normal com `groupRunId` ou `groupCaseId`. Filtros, busca (cliente,
  caso, título, agente; sem diferenciar acento) e página ficam no banco.
- **Decisão em conjunto** (`decideReviewsBulkAction`, regras em
  `server/domain/reviews/bulk-rules.ts`): é um laço no servidor sobre
  `decide_review`, item a item, na sessão de quem clicou, com a auditoria de
  cada um. Documento e análise nunca entram. Aprovar em conjunto vale para
  pedido de documento (sem mensagem ao parceiro), proposta sem efeito
  automático e proposta de prazo (086); rejeitar, para qualquer proposta que a
  pessoa pode decidir. A falha de um item não desfaz os outros e o resultado
  volta item a item.
- **Proposta só se aprova ou rejeita.** `decide_review` recusa "alterações
  solicitadas" quando o alvo é proposta do agente (antes, a revisão ficava sem
  saída). Documento e análise continuam aceitando.

### Revisões em massa: filtro por agente e "Selecionar tudo" (086)

- **Por quê.** O agente de prazos gera centenas de propostas por rodada; decidir
  50 de cada vez, grupo a grupo, não dava conta.
- **Filtro por agente.** `agent_id` nos filtros da fila (`review_queue_rows`):
  só os itens das execuções daquele agente. As opções vêm de
  `list_review_agents` (agentes com itens na fila e quantos, com os filtros
  atuais menos o de agente). Com o filtro, a lista vai pela função do banco,
  como a busca por texto.
- **Selecionar tudo** (`listReviewSelectionAction`): `list_review_queue_ids`
  devolve os ids de tudo o que passa nos filtros (até 1000) e o total; os
  rótulos vêm da tabela, com a RLS, em lotes de 100. Com
  `groupRunId`/`groupCaseId`, só os de um grupo. Na tela são quadradinhos (linha,
  grupo e "Selecionar tudo" no mesmo conjunto, `features/reviews/selection.ts`);
  mudar o filtro desmarca. Só aparecem depois do botão "Selecionar múltiplos",
  em todas as linhas e grupos (apagados no que se decide um a um); "Cancelar" ou
  a decisão sai do modo. A confirmação mostra o que entra
  e o que fica de fora (agrupado pelo motivo) e manda em lotes de 50 para a
  mesma `decideReviewsBulkAction`. Dá para parar no meio; o que foi decidido
  fica decidido. Nada novo grava: a decisão continua item a item.
- **Prazo entra na aprovação em conjunto.** A equipe confere pela lista (título
  e data de cada prazo). Cadastro de processo, atualização do caso e proposta
  estrutural continuam sendo abertos um a um.

### "Cabe ação?" e os documentos do parceiro (088)

- **Análise aprovada em caso de parceiro não chama ninguém**: avisa o advogado
  do caso para decidir. Caso do próprio escritório segue como antes (081).
- **`decide_case_viability`** (domínio `server/domain/viability`, painel no
  caso e na revisão da análise): não cabe → caso rejeitado com "Não tem
  viabilidade." + complemento; cabe → caso aceito, ações gravadas e UMA
  pendência `CASE_DOCUMENTS` ao parceiro (6 documentos padrão + os dados do
  cliente que faltam, 48 h, lembrete de hora em hora quando vence).
- **O parceiro** anexa um arquivo por item (`attach_partner_request_item`),
  completa os dados que faltam sem sobrescrever (`partner_complete_client`) e
  envia (`submit_partner_documents`, só com tudo completo). A mensagem na
  conversa dessa pendência não a marca como respondida.
- **Enviado**: o caso volta ao orquestrador como "ANÁLISE APROVADA" (o roteiro
  do computador do escritório já reconhece), com as ações e os documentos;
  procuração, contrato e declaração assinados vieram → o recado manda não
  gerar o kit do Lucas, só a inicial.

### "Cabe ação?" automático (106)

> Substituído pela triagem da Clara rápida (110). Fica aqui o histórico.

Decisão da dona do escritório em 17/12/2026 (terceira exceção do contrato, no
[README](../README.md)). No caso de parceiro o "cabe ação?" passa a ser uma conta:

- **De onde vem o número**: a Clara roda `mapa_consignado.py --json` (Passo 5-B)
  e grava `DANO_MATERIAL_*.json` (dano material de cada ação, restituição dos
  últimos 5 anos, simples até 29/03/2021 e dobro depois). O conector traz o
  arquivo (`trazer_da_pasta_do_cliente`, sem copiar para a `saida`) e o anexa ao
  resultado em `entregar_analise` como `result.viabilidade`
  (`viabilitySchema` em `server/executor/contract.ts`). O que o agente escrever
  nessa chave é descartado; vale o arquivo mais recente de cada benefício.
- **O banco decide** (`private.auto_case_viability`, gatilho
  `reviews_viability_auto` quando nasce a revisão do resultado): ação com
  R$ 500,00 ou mais (`private.viability_floor()`) segue; nenhuma → recusado com
  "Não tem viabilidade." e os valores na nota interna. A revisão é aprovada sem
  pessoa (`reviews.decided_automatically`, sem linha em `review_decisions`) e o
  caso fica com `viability_auto = true` e `viability_decided_by` vazio. Cabendo,
  nasce a mesma lista de documentos da 088.
- **Fica com o advogado** (auditoria `CASE_VIABILITY_AUTO_SKIPPED` com o motivo):
  resultado sem o bloco ou fora do formato (`FORMAT`), sem advogado para o caso
  (`NO_LAWYER`), caso que não pode ir para o status (`STATUS`: aceito que não
  cabe, em andamento, encerrado), lista de documentos já aberta, erro (`ERROR`;
  a entrega da análise nunca cai).
- **Tela**: o painel do caso diz "decisão automática" e, no "não cabe", mostra a
  nota interna; o resultado da análise traz a tabela "Dano material por ação";
  em Revisões a linha fica "Aprovada sozinha".

### Automações: interruptor do "cabe ação?" (107)

- `process_task_settings.viability_auto`, **desligado** por padrão. Desligado,
  `auto_case_viability` devolve `SKIP_DISABLED` sem auditoria e a revisão fica em
  Revisões.
- `get_case_viability_suggestion` (advogado e ADMIN): a conta da última análise
  do caso (`viability_plan`: ações que seguem e que ficam de fora, texto pronto
  e nota interna). O painel do caso mostra a tabela e preenche a decisão da 088;
  o advogado confere e confirma.
- DG Brasil → Automações (`features/dg-brasil/components/automations`):
  `get_automation_settings` / `save_automation_settings` (só ADMIN, auditoria
  `AUTOMATION_VIABILITY_TOGGLED`). Ao ligar, os casos que já esperam com o dano
  material válido são decididos na hora.

### Clara rápida: a triagem decide o "cabe ação?" (110)

Decisão de 17/12/2026: sai o piso de R$ 500 da 106; o fluxo do caso bancário
passa a ser **HISCON → Clara rápida (triagem) → cabe ação? → documentos do
parceiro → Clara completa → orquestrador → Lucas e Alice**. O caso do escritório
também começa pela Clara rápida (o orquestrador pede `ANÁLISE: clara-rapida-dg`).

- **Cadastro**: agente `clara-rapida-dg` e modelo "Triagem do HISCON (Clara
  rápida)" na área bancária (requisito: o HISCON). `private.review_is_triage`
  diz se uma revisão é da triagem (pelo agente do modelo).
- **De onde vem**: a Clara rápida grava `TRIAGEM_HISCON_*.json` (só a primeira
  tese, na ordem D, Caixa, E, A, B, C, G/H, F). O conector 1.8.0 lê o arquivo
  (não vira documento) e o anexa em `entregar_analise` como `result.triagem`
  (`triageSchema` em `server/executor/contract.ts`; `TriagemArquivo` em
  `apps/executor/src/ponte.ts`). Vale a mais recente.
- **O banco**: `private.triage_from_result` (formato), `private.triage_plan`
  (tese em texto, texto pronto para "Ações que seguem" e nota interna).
  `auto_case_viability` (interruptor da 107) só decide o **CABE**; sem tese
  (`NOT_VIABLE`) ou extrato inválido (`INVALID`) fica com o advogado. Auditoria
  com `rule: TRIAGE`. `get_case_viability_suggestion` passa a devolver a triagem
  (`valid`, `viable`, `thesis`, `alerts`, `has_closed_contracts`...).
- **Depois dos documentos**: `submit_partner_documents` diz ao orquestrador que
  agora é a análise completa (`clara-hiscon-dg`) quando o aprovado foi a
  triagem. Aprovada a completa de um caso de parceiro já aceito e com os
  documentos enviados, `analysis_sequence_enqueue` chama o orquestrador com os
  documentos (`private.partner_documents_note`), que segue para o kit e as
  iniciais. `analysis_approved_request` diz se o aprovado foi a triagem.
- **Tela**: o resultado da análise mostra "Triagem do HISCON (Clara rápida)"; o
  painel do caso mostra a tese achada; Automações fala da triagem. O dano
  material da 106 (`viabilidade`) continua aceito e aparece só para consulta.

### Tarefa fecha com o prazo, responsável do prazo e avisos agrupados (113)

- **Tarefa e prazo**: gatilho `deadlines_close_tasks`. Prazo que sai de `OPEN`
  encerra as tarefas `OPEN` com `source_deadline_id` dele
  (`private.close_tasks_of_deadline`): concluído → tarefa `DONE` por quem
  concluiu; cancelado, perdido ou sem autor → `CANCELLED` com o motivo. Tarefa
  já com os agentes não muda; reabrir o prazo não reabre a tarefa.
- **Responsável do prazo**: `deadline_agenda.effective_responsible_id` = o do
  prazo ou o advogado do caso (o mesmo de `deadline_recipient`, que recebe os
  avisos). A agenda, a aba Prazos, o início e a exportação mostram e filtram por
  ele (`effectiveResponsibleId`); a edição continua com o do prazo.
- **Avisos agrupados**: `private.notify` grava o aviso do item como sempre e,
  nos tipos de `private.notification_is_grouped` (publicação, prazo novo, perto
  de vencer e vencido, revisão atribuída e decidida, atenção de execução), a
  partir do segundo do dia (Brasília) para a mesma pessoa monta um resumo
  (`related_type = 'digest'`, `event_key = resumo:<tipo>:<dia>`) e marca os
  itens com `grouped_into`. A RLS esconde os itens agrupados, então sino,
  contador e página veem só o resumo; o `event_key` de cada item segue barrando
  a repetição. Ler o resumo lê os itens. Na tela, o resumo leva à lista do tipo
  (`DIGEST_TARGET` em `features/notifications/presentation.ts`).
- **Ficha de revisão** (conector 1.9.0): os pontos de COMPLETAR, DECIDIR e
  CONFERIR viram **uma** proposta `OTHER` (`avisoDaFicha` em
  `apps/executor/src/ponte.ts`), com texto fixo para a mesma ficha e no máximo
  4.000 caracteres. A Clara completa escreve no máximo 6 pontos.

### Advogado padrão do parceiro é o responsável do caso (112)

- O advogado padrão do parceiro (097, `partner_office_settings.default_lawyer_id`)
  deixa de ser só um "plano B" escondido: caso aberto do parceiro sem advogado
  passa a ter **ele** em `legal_cases.assigned_lawyer_id`, e aparece como
  responsável em toda tela e filtro.
- Gatilho `legal_cases_default_lawyer` (AFTER, porque a política de inserção do
  parceiro exige o caso sem advogado): ao sair do rascunho, ou quando alguém
  tira o advogado de um caso aberto, entra o padrão. Rascunho e caso
  `REJECTED`/`CLOSED`/`ARCHIVED` não ganham.
- `save_partner_default_lawyer` manda os parados à fila (a contagem devolvida é
  essa) e depois passa os abertos sem responsável ao advogado
  (`private.assign_partner_default_lawyer`), com **um** aviso só para ele
  (`dg.silent_case_assignment` cala o "Caso atribuído a você" de cada caso em
  `notify_legal_cases`). Trocar o padrão não mexe em quem já tem responsável.
- A migration fez o mesmo com os casos que já existiam.

### Proposta "Gerar a 2ª rodada" (111)

- Tipo `NEXT_ROUND` em `agent_proposals` (data: `actions`, 1 a 30 linhas, e
  `note`). É Proposta (muda algo), não Aviso.
- Quem propõe: a Alice lista a 2ª rodada (C e Caixa) na seção `## 2ª RODADA` da
  ficha; o conector (`pendenciasDaFicha`, tipo `SEGUNDA_RODADA`) manda o
  mensageiro registrar **uma** proposta `NEXT_ROUND` com as linhas.
- Aprovada: o aplicador de sempre (`maintenance_tick` → `apply_proposal_effect`,
  ramo `NEXT_ROUND`) pede um trabalho novo ao **mesmo agente**, no mesmo caso,
  em nome de quem aprovou (`request_agent_run_as`), com "SEGUNDA RODADA (DG
  Brasil) ... PODE GERAR as ações abaixo, e só elas" e o pedido da 1ª rodada.
  `applied_entity_type = 'agent_runs'`. Rejeitada, nada acontece.
- O contrato não muda: o trabalho novo entrega minutas, que passam por Revisões.

### Revisões: filtro "Aviso" (108)

- Aviso = revisão de proposta `OTHER` do agente ("Conferir", "Decidir"...):
  aprovar ou rejeitar só registra que foi visto. `private.review_is_notice`.
- `review_queue_rows` aceita `notice`: `ONLY` (só avisos) ou `EXCLUDE` (só o
  que muda alguma coisa); sem ele, tudo. Vale para lista, grupos, seleção e
  contadores de agente/parceiro.
- Na tela, o filtro "Tipo" tem Análise, Documento, **Proposta** e **Aviso**
  (`?tipo=PROPOSAL|NOTICE`, `reviewKindOf` em `features/reviews/list-query.ts`);
  a coluna "Tipo" e o detalhe seguem a mesma separação. O rótulo de `OTHER` é
  "Aviso do agente".
- Nome do caso: "Hiscon" é o nome certo (o cliente aparece ao lado). O
  orquestrador só sugere renomear quando o nome está errado (outra pessoa,
  outro serviço, texto de teste); `UPDATE_CASE` com `title` segue aceito.

### Revisões: tipo "Peça" e o grupo como lista de decisão (109)

- Peça judicial = revisão de versão de documento da categoria `PETITION`
  (`private.review_is_piece`). `review_queue_rows` aceita `piece` (`ONLY` /
  `EXCLUDE`); o "Tipo" da tela fica Análise, Peça judicial, Documento, Proposta
  e Aviso. `list_review_groups` devolve também `notices` e `pieces`.
- Ao abrir um grupo (fora do "Selecionar múltiplos"), os itens aparecem em
  blocos por tipo (`review-group-cards.tsx`, `groupItemsByKind`), cada um com
  o texto inteiro (`ReviewListItem.body`) e os botões na linha: Aprovar e
  Rejeitar (as mesmas regras de `bulk-rules`), "Aprovar todos" por bloco e
  "Pedir para refazer" no trabalho inteiro. Análise, peça e o que exige
  conferência maior continuam com "Abrir para decidir".

### Revisões: "Corrigir e aprovar" (069)

- **O que é.** Na proposta do agente de prazo, pedido de documento,
  atualização do caso ou cadastro de processo, a pessoa abre o formulário do
  tipo (o prazo usa as regras do diálogo de prazo da equipe), já preenchido com
  o que o agente propôs, confere o resumo "antes → depois" e confirma. Corrigir
  e aprovar é UMA decisão: `correctAndApproveReviewAction` →
  `correct_and_approve_review`, que troca `payload.data` e aprova pela mesma
  `private.decide_review`, na mesma transação. "OTHER" e proposta estrutural não
  se corrigem; a decisão em conjunto não muda.
- **Quem e quando.** Quem decide a revisão (ADMIN ou advogado; estrutural só
  ADMIN), só com a revisão em aberto e a proposta PENDING.
- **Validação em dois lugares.** O service passa os dados pelo mesmo contrato do
  agente (`PROPOSAL_DATA`, em `server/executor/contract.ts`); o banco
  (`private.proposal_correction_data`) confere de novo e acrescenta o que o
  aplicador exigiria: vencimento com fuso e no futuro, responsável interno
  ativo, caso e processo não excluídos, processo do prazo fixo, caso ainda
  alterável, CNJ válido e livre.
- **Rastro.** `agent_proposals.original_payload` guarda o que o agente propôs
  (com `corrected_by` e `corrected_at`; só a correção escreve e nada muda
  depois). Auditoria `AGENT_PROPOSAL_CORRECTED` com a revisão, a decisão e os
  nomes dos campos (nunca os valores). A tela mostra "Corrigida por <pessoa> em
  <data>" com o que mudou e a proposta original.
- **Aplicação.** Continua sendo do aplicador, só de proposta aprovada. Prazo de
  publicação corrigido fecha a publicação como antes (gatilho da 062), com quem
  corrigiu como quem tratou.

### Revisões: "Pedir para o agente refazer" (070)

- **O que é.** Em revisão em aberto que nasceu de um trabalho de agente
  (`reviews.agent_run_id`: proposta, minuta ou análise), a pessoa escreve "O que
  precisa mudar" (10 a 4000 caracteres) e `redoReviewAction` →
  `redo_agent_review` faz, numa transação: encerra a revisão por
  `decide_review` como REJEITADA ("Pedido ao agente para refazer: <recado>";
  nada é aplicado) e pede um trabalho novo ao MESMO agente, no mesmo caso e
  processo, por `request_agent_run`, em nome de quem pediu. Na minuta de texto,
  o botão do painel de conteúdo é o mesmo ("Pedir para o agente refazer").
- **O pedido do trabalho novo** começa com "REFAZER", traz o recado, o que foi
  entregue antes (proposta com o resumo e os dados, minuta com título, versão e
  arquivo, ou análise com o resumo), a convenção `_v2`/`_v3`/`_v4` do nome do
  arquivo e o pedido original. Os parâmetros do trabalho anterior vão junto. É
  o "Pedido de quem enviou" que o computador do escritório mostra ao agente (e
  repassa ao agente da máquina na ponte): o conector não mudou.
- **Análise**: o trabalho novo vira a execução da própria análise (volta para a
  fila, como o reenvio da 039/045) e o agente recebe o resultado anterior e o
  recado em `analysis.previous`.
- **Vínculo e limite.** `agent_runs.redo_of_run_id` e `redo_of_review_id` (só a
  função grava; não mudam). Um refazer por trabalho; no máximo 3 em cadeia a
  partir do original (o quarto é recusado e a tela manda tratar à mão).
  `get_review_redo` dá à tela os dois lados ("Refeito em ..." e "Refazer de
  ...") e o motivo quando não dá para pedir (agente ainda trabalhando, já
  refeito, limite, agente desativado).
- **Publicação.** A publicação do trabalho anterior, sem prazo e ainda não
  tratada, passa para o trabalho novo e fica "Com o agente": a vigia da 062 não
  a solta por "revisão terminou sem prazo", e o tempo de espera conta a partir
  do refazer. O prazo proposto pelo trabalho refeito NUNCA entra direto
  (`judicial_direct_deadline_check` recusa trabalho com `redo_of_run_id`): vai
  para Revisões e, aprovado, fecha a publicação pelo gatilho de sempre.
- **Fila.** Com a execução desligada ou sem computador conectado, o pedido entra
  na fila do mesmo jeito; o diálogo e o aviso de sucesso dizem isso.
- Auditoria `AGENT_RUN_REDO_REQUESTED` (sem o recado, que fica na decisão e no
  pedido).

### Depois de gravar: "Atualizando a tela"

Toda gravação que recarrega os dados do servidor usa `useRefresh()`
(`lib/hooks/use-refresh.ts`) em vez de `router.refresh()`. A recarga roda numa
transição do `RefreshHost` (app-shell), que nunca sai da tela: o aviso
"Atualizando a tela" aparece se a recarga passar de 250 ms, e as listas de
`useServerList` ficam marcadas como ocupadas até os dados novos chegarem (antes,
a lista antiga ficava parada alguns segundos sem sinal). A consulta periódica
(`useAutoRefresh`) continua sem aviso. Edição de texto longa (minuta) usa
`useUnsavedChangesGuard` (`components/feedback/unsaved-changes.tsx`): aviso do
navegador ao fechar ou recarregar, e o diálogo do sistema ao clicar em link
interno; o botão Voltar do navegador não é interceptado.

## Idempotência

**Contrato com a tela (vale para toda operação com `idempotencyKey`):** a chave
é um UUID aleatório gerado UMA vez por **intenção de envio** (ao abrir/montar o
formulário ou ao clicar em enviar pela primeira vez). Nova tentativa da mesma
intenção — clique duplo, retry após timeout, reenvio por erro de rede — usa a
**mesma** chave. Nova intenção (o usuário muda os dados, ou quer criar outro
registro) = chave nova. Resposta com `deduplicated: true` = nada novo foi criado.

**Mecanismo genérico (027)** — `private.idempotency_operations`, fora da Data
API (schema `private`, sem grant para ninguém; só as funções
`private.idempotency_begin/complete` tocam a tabela):

- escopo único: **usuário + operação + chave** (`actor_organization_id` fica
  registrado para auditoria);
- `request_hash` = SHA-256 de `chave | operação | pedido canônico (jsonb)`. A
  própria chave entra como sal: o hash não permite testar CPFs fora daquela
  linha. Nenhum dado de negócio fica em claro na tabela (a `response` guarda só
  IDs e flags);
- **determinismo do hash** (verificado, testes `[027] determinismo`): o pedido
  é `jsonb`, que o Postgres normaliza — chaves ordenadas em todos os níveis,
  sem espaços, chave duplicada fica com o último valor. Logo a **ordem das
  propriedades não muda o hash**. Continuam sendo conteúdo (de propósito): a
  ordem dos itens de um array, `null` × chave ausente, a escala decimal
  (`1234.5` ≠ `1234.50`) e a forma Unicode (NFC ≠ NFD). Isso não gera falso
  conflito porque o pedido é montado **no servidor** pelos mappers, a partir
  da entrada já validada/normalizada pelo Zod — o mesmo formulário reenviado
  produz sempre o mesmo `jsonb`. Regra para quem mexer nos mappers: manter a
  montagem determinística (sem data/hora "agora", sem id gerado, sem ordem
  variável de arrays);
- **mesma chave + mesmo pedido** → devolve o recurso já criado;
  **mesma chave + pedido diferente** → `CONFLICT` ("Esta chave de envio já foi
  usada com outros dados");
- **atômico**: reivindicar a chave → criar o recurso → associar → responder,
  numa só transação (funções `*_once`). Corrida com a mesma chave: o segundo
  pedido espera o primeiro no índice único e devolve o mesmo recurso. Se a
  criação falha, a reivindicação é desfeita junto (a mesma chave pode tentar de
  novo);
- retenção: uma linha por envio de criação, volume pequeno. Sem expurgo na V1;
  a linha também é rastro de "quem criou, com qual envio". Reavaliar se o
  volume crescer (expurgo de linhas com mais de N meses é seguro: chave velha
  não é reenviada).

| Operação | Função | Observação |
|---|---|---|
| Criar caso (interno) | `create_legal_case_once` | caso + notas internas atômicos; SECURITY INVOKER (RLS de `legal_cases` vale) |
| Enviar caso (portal) | `partner_submit_case_once` | envolve `partner_submit_case` (025, inalterada); repete cliente + caso |
| Criar processo (interno e portal) | `create_legal_process_once` | processo + dados internos + prazo inicial atômicos; não depende do CNJ; parceiro não grava campo interno nem chamando direto |
| Criar prazo (manual) | `create_deadline_once` (063) | SECURITY INVOKER (RLS de `deadlines` vale); o id nasce no banco e a origem é sempre MANUAL |
| Lançamentos, obrigações, acordos, repasses, execução de agente | índices únicos por autor (026) | mesmo contrato da tela |
| Despesa do processo | índice único por autor (064) | `createExpense` devolve a despesa já lançada no reenvio |

Outros: upload (id da versão gerado no servidor é a chave natural da
confirmação), resposta a solicitação (id da mensagem), aceite de caso (update
condicionado ao status + índice parcial do snapshot).

## Rate limit (consulta/cadastro por CPF/CNPJ do parceiro)

**Decisão de produto V1: só na aplicação Next.js — best-effort
application-level throttling, NÃO barreira de segurança absoluta.**

- Onde: Server Action → `enforcePartnerTaxIdLimit` (`src/server/core/rate-limit.ts`)
  → service. Aplica a `lookupClientDocumentAction` e `partnerSubmitCaseAction`
  (as duas operações do parceiro que recebem CPF/CNPJ). Equipe interna não é
  limitada aqui.
- Algoritmo: janela deslizante de 60 s, em memória da instância.
- Limites (env, com padrão): `PARTNER_TAX_ID_LIMIT_PER_USER` = **10/min por
  usuário**; `PARTNER_TAX_ID_LIMIT_PER_ORGANIZATION` = **30/min por
  escritório**. Os dois precisam ter folga para o uso consumir.
- Chave: só IDs (`partner-tax-id:user:<id>`, `partner-tax-id:org:<id>`). O
  CPF/CNPJ consultado nunca entra no limitador nem no log.
- Excedeu: `RATE_LIMITED` (equivale a HTTP 429) — "Muitas consultas em pouco
  tempo. Aguarde alguns instantes e tente novamente."
- Sem Redis, KV, tabela, trigger ou contador no Postgres.

**Risco residual ACEITO nesta V1:** em serverless/várias instâncias, cada
instância conta separado; e, como não há limite no banco, um usuário
autenticado tecnicamente sofisticado pode chamar `partner_lookup_client`
direto pela API do Supabase e contornar esta camada. Aceito pelo contexto
fechado (parceiros convidados e conhecidos, poucos usuários, não é SaaS
aberto). As regras de privacidade continuam no banco: a consulta devolve só
NOT_FOUND / ALREADY_RELATED / EXISTS — nunca escritório, caso, processo,
responsável ou origem — e cada consulta de CPF existente fica auditada
(`CLIENT_DUPLICATE_DETECTED`). **Reavaliar** antes de produto aberto, se o
número de parceiros crescer muito, se houver abuso ou antes de exposição
externa relevante.

### Ações de segurança da conta (4.3.2)

`enforceAccountSecurityLimit`: **5/min por usuário** para "sair dos outros
dispositivos" e "sair de todos" (cada uma audita e gera aviso). Mesmo modelo
best-effort em memória; a revogação em si é do Supabase Auth, e o banco
recusa ação fora da lista. Chave `account-security:user:<id>`.

## Hardening pendente por domínio

### Agents / Analysis
**Resolvido desde a migration 029** (conferido em 14/11/2026; este texto estava
desatualizado): `start_legal_analysis_once` cria a análise e pede a execução numa
transação só, e `send_legal_analysis_once` trava a linha, confere o status, pede
a execução e grava QUEUED + `agent_run_id` juntos. Dois envios com chaves
diferentes: o segundo espera a trava e é recusado. Chamados por
`startAnalysis`/`sendAnalysisToAgent` em `server/domain/analyses/service.ts`.

Sobra uma coisa, aceita para o lançamento: `legal_analyses` não tem trigger que
recuse transição de status inválida (as funções do banco é que conferem). Um
trigger agora poderia barrar caminhos legítimos (entrega do conector, cancelar,
refazer da 070) sem teste ao vivo; fica para o pós-MVP.

### Finance
Fechado na revisão final (migration 064, testes `[064]` do verificador):

- Máquina de estados do contrato no banco (030/046) e **reabertura** com motivo
  (064): todo lançamento exige contrato ativo; estornar depois de concluir passa
  por "Reabrir contrato" (ADMIN, auditado). Não há mais saldo "em aberto" preso em
  contrato concluído.
- Ajuste para menos exige o recebimento corrigido; cancelar parcela com
  recebimento é recusado no banco (não só no service).
- Repasse limitado ao saldo **líquido** do parceiro (divisões negativas contam).
- Totais da visão geral e das listas somados no banco (`finance_summary` e as
  funções `*_totals`): a Home e o Financeiro leem a mesma conta. Listas de
  contratos, recebimentos e parcelas a receber filtram e paginam no banco.
- Despesa com chave de idempotência.
- Contrato em **rascunho** fica fora do "Em aberto", do "Em atraso" e do contador
  de parcelas (visão geral, Home, totais por processo) e aparece à parte
  ("Em contratos em rascunho: R$ X"); na aba A receber, numa lista separada
  (`?contratos=rascunho`); na planilha, "Nos totais por processo" = Não (071).
- Despesas com o total do período, com os filtros da lista
  (`finance_expenses_totals`, 071).
- Gaveta do contrato: as gravações não recarregam a página na hora (a recarga
  entrava na fila do Next antes da leitura das parcelas); a gaveta relê as
  parcelas e o contrato, e a página recarrega ao fechar (`refresh-deferral`).
  Recebimento já estornado por inteiro não oferece "Estornar" nem entra como
  "Recebimento corrigido" no ajuste. Percentual de contrato aparece com até duas
  casas (2,5%), sem arredondar.
- Valor digitado: `readCurrencyInput`/`readPercentInput` (`lib/validation`) aceitam
  só o formato brasileiro e distinguem vazio de inválido; data de lançamento é
  validada pelo dia civil de São Paulo (`zPastDateTime`), e o instante gravado
  nunca fica no futuro (`pastInstant`).

Pendente: acordo financeiro continua sem `cancelled_at/by/reason` próprios (o
motivo do cancelamento do contrato não é pedido; só o das parcelas e o da
reabertura). Totais do parceiro (`shareTotals`) e o "a receber por vencimento"
do gráfico (`getReceivableAging`) ainda são somados no service, com teto de
leitura. Exportação das listas: há um lugar reservado no cabeçalho de cada uma
(`exportAction`), sem implementação.

### Agent Runs
`get_agent_run_summaries` sem paginação (limite até 50). Paginar antes de
escala/produção.

### Partner CPF/CNPJ lookup
Rate limit atual é só na aplicação, best-effort (acima). Reavaliar limite
forte/distribuído antes de expansão do produto.

### Outros
- LAWYER não vê o advogado responsável do parceiro (está em
  `partner_office_settings`, só ADMIN).
- Notificação ao parceiro quando uma solicitação é criada (exige RPC/trigger).
- Busca: `*` digitado vira curinga do PostgREST (amplia o resultado, não
  injeta). Sem índice de trigram por enquanto.
- Busca de processo pelo número CNJ casa por qualquer trecho (`like %dígitos%`),
  na lista e na busca global: sem índice de trigram, lê a coluna inteira. Com
  a carteira atual é imperceptível; reavaliar se passar de dezenas de milhares.
- Busca global (cabeçalho, Ctrl+K): o texto vai no corpo da Server Action e
  nunca para a URL; "Ver todos" só leva a busca para a lista quando não há
  dígitos (mesma regra do `?busca=` das listas). O CPF/CNPJ volta mascarado.

## Testes

- Unitários (`npm test`): mapeamentos, schemas, tradução de erros, redação de
  logs, paginação, DTOs (o do parceiro não tem campo interno).
- Banco (`supabase/: npm run verificar`): 951 verificações até a migration 061, mais as de cada migration seguinte; o total aparece no fim do comando (038: sessão
  revogada/vencida/de outro usuário sem dados, reset de MFA, lista só das
  próprias, parser de navegador, auditoria e avisos da conta), inclusive as RPCs
  da 025–028 (envio de caso do parceiro, gravação de cliente, busca,
  correlation ID, Storage autorizado, idempotência, divisão do parceiro,
  bloco societário de PJ) e as da 4.3.1 (032–037: RLS dos caminhos quentes,
  interrupção de execução, edição manual na revisão, cronograma, valores da
  parceria, contratado por modelo, histórico e contagens do portal, produtor
  de notificações), com conferência de catálogo das funções novas.
- Integração (`apps/frontend: npm run test:integration`) — **107/107 no
  Supabase DEV (2026-10-13)**, 11 domínios: services contra o
  **Supabase DEV** real (dados fictícios, `supabase/.env.real`,
  `DG_ENV=development`). O setup cria parceiros A e B e um usuário por papel
  com termos aceitos e **MFA TOTP real** (aal2); cada teste usa o service com o
  JWT do papel — RLS e funções do banco reais.
