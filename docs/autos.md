# Autos automáticos (MNI e Legalmail)

Os agentes só redigem com os autos na mão, e baixar processo por processo era o
gargalo. Desde a migration 103 o DG Brasil busca os autos sozinho e os anexa ao
caso.

## Como funciona

1. **MNI primeiro.** É o webservice oficial dos tribunais (grátis). O conector
   do computador entra com a senha do advogado, baixa as peças e monta um PDF.
   Não usa o Claude e não gasta crédito.
2. **Legalmail quando o MNI não der.** O mesmo conector usa a API do Legalmail,
   também sem agente. É pago, então só entra quando uma tarefa ou uma pessoa
   precisa dos autos. Ele busca no tribunal em segundo plano: o conector volta a
   cada 10 minutos, por até 24 horas, até os autos ficarem prontos.
3. **A tarefa que esperava segue sozinha** quando os autos chegam. Se não
   chegarem, ela fica aberta com o motivo escrito.

Os autos são documento de consulta, interno: não passam por Revisões. A peça
feita com eles passa, como sempre.

## O que dispara uma busca

| Gatilho | MNI | Legalmail |
|---|---|---|
| Processo cadastrado com número (ou que ganhou número) | sim | nunca |
| Prazo do DJEN que vira tarefa, se os autos não chegam até a publicação | sim | se precisar |
| Tarefa devolvida pelo orquestrador com "AUTOS NÃO BAIXADOS" ou "AUTOS INCOMPLETOS" | sim | se precisar |
| Botão **Buscar autos** no processo (abas Tarefas e Documentos) | sim | se precisar |

Processos que já existiam não são baixados em massa. As tarefas que estavam
paradas por falta de autos entram na busca quando a **primeira senha do MNI** é
cadastrada; só a chave do Legalmail não as solta, para não gastar crédito em
todas de uma vez. Por isso, cadastre os tribunais antes do Legalmail.

## Ligar

Na ordem: migration 103, site, conector.

1. No computador que vai baixar, rode o instalador de novo (conector **1.5.0** ou
   mais novo) e abra a **Vigia**. Só funciona enquanto ela ou a Sessão estiver
   aberta.
2. Em **DG Brasil → Integrações → Autos dos processos** (só ADMIN cadastra), o
   computador aparece em até um minuto.
3. Em cada tribunal, **Cadastrar** o usuário e a senha que o advogado já usa. O
   computador testa a senha sem abrir processo de cliente e a tela mostra o
   resultado.
4. Na linha **Legalmail**, em **Cadastrar**, cole o token de acesso. Ele é criado
   no Legalmail em Configurações → Painel da API (uma chave só para o DG Brasil;
   não é a chave do webhook). Confira o saldo e o limite de gasto
   por processo e, se houver mais de um certificado, escolha qual usar.

**DG Brasil → Conexões** mostra os dois como cartões.

## Tribunais no MNI

A lista fica em `apps/executor/src/autos/tribunais.ts`. O que não está nela vai
direto ao Legalmail. O e-SAJ do TJSP tem formato próprio e ficou fora: o TJSP só
entra pelo eproc.

## Senhas

- O navegador cifra a senha com a chave pública daquele computador (RSA-3072 e
  AES-256-GCM). O DG Brasil só entrega o texto cifrado e o apaga quando o
  computador confirma.
- No computador, as senhas e a chave privada ficam em
  `%APPDATA%\DGBrasil\autos.dat`, cifradas pelo Windows para aquela conta.
- Trocou de computador ou de conta do Windows: cadastre de novo.
- Senha recusada não é tentada de novo até alguém trocar, para não bloquear o
  acesso do advogado.

## Regras que não mudam

- **Nunca chamar `consultarTeorComunicacao` no MNI:** ela registra ciência e
  pode abrir prazo. Só `consultarProcesso`.
- **O que gasta crédito no Legalmail não é repetido sozinho.** Se o resultado
  ficou em dúvida, a busca para e avisa.
- **O Legalmail bloqueia o escritório inteiro** (de 10 minutos a 7 dias) se
  receber chamadas demais. O conector para na hora e só volta depois do tempo
  que eles mandam. Referência: <https://app.legalmail.com.br/api/docs>.
- Um laço só por computador, mesmo com Sessão e Vigia abertas.

## Pelo terminal (conferência)

```powershell
node dg-executor.mjs autos testar <número CNJ>   # só lista as peças e o saldo; não gasta
node dg-executor.mjs autos baixar <número CNJ>   # só MNI; com --legalmail pode gastar
```

## Onde está o código

| Parte | Caminho |
|---|---|
| Banco | `supabase/migrations/20261214000103_autos_automaticos.sql` (o cabeçalho explica os estados) |
| Conector | `apps/executor/src/autos/` (`automatico.ts` é o laço, `cascata.ts` a ordem) |
| API do conector | `apps/frontend/src/server/executor/` (`autos/*`) |
| Tela | `apps/frontend/src/features/autos/` e `src/server/domain/autos/` |

## Ainda não validado

Login real de advogado no MNI e chamada autenticada ao Legalmail. O primeiro
processo de cada tribunal deve ser conferido por uma pessoa.
