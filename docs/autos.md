# Autos dos processos (Legalmail)

Os agentes só redigem com os autos na mão. Desde a migration 104, uma pessoa
pede o processo pelo número e o DG Brasil o busca pela **API do Legalmail** e o
anexa ao caso. É pago, então **nada é baixado sozinho**.

## Como usar

1. Em **Processos** (ou em DG Brasil → Integrações), clique em **Baixar
   processo** e digite o número. A tela mostra de qual processo é, se já há
   cópia e o custo, e só baixa depois de confirmar (ADMIN ou advogado). O mesmo
   botão está no topo da ficha do processo, sem digitar o número; o andamento
   aparece na aba **Documentos**. O processo precisa estar
   cadastrado: é no caso dele que o PDF fica.
2. O Legalmail busca no tribunal em segundo plano. O conector volta a olhar a
   cada 10 minutos, por até 24 horas. A **Vigia** precisa estar aberta.
3. Quando os autos chegam, o PDF entra nos documentos do caso, e as tarefas
   daquele processo **paradas por falta de autos** seguem sozinhas para os
   agentes.
4. Se não der, o motivo aparece no processo e na tarefa. Ninguém tenta de novo
   até clicarem outra vez.

Os autos são documento de consulta, interno: não passam por Revisões. A peça
feita com eles passa, como sempre. Quem já tem o PDF pode anexá-lo à mão, sem
gastar nada.

O que **não** dispara busca: cadastrar processo, prazo do DJEN e tarefa
devolvida por falta de autos. Nesses casos a tarefa fica aberta, pedindo os autos.

## Quanto custa

Preços de tabela do Legalmail em 12/2026, debitados dos créditos da assinatura:

| Etapa | Preço |
|---|---|
| Consultar o processo | R$ 0,05 |
| Trazer um processo que não está no Legalmail | R$ 0,25 (até 50 peças), R$ 0,75 (até 500) ou R$ 1,00 |
| Atualizar um processo que já está lá | R$ 0,15 |
| Baixar | R$ 0,02 por peça |

Na primeira vez, 50 peças saem por perto de R$ 1,30 e 200 peças por R$ 4,80.
Com o PDF já gerado antes, só as peças novas são baixadas.

O **limite por processo** (R$ 5,00 de início) e o custo mostrado no DG Brasil
contam **só o download das peças**. O gasto total está no extrato do Legalmail.

## Ligar

Na ordem: migration 104, site, conector.

1. No computador que vai baixar, rode o instalador de novo (conector **1.6.0**) e
   abra a **Vigia**. O 1.5.0 continua funcionando, mas o 1.6.0 apaga do
   computador as senhas de tribunal que a versão anterior guardava.
2. Em **DG Brasil → Integrações → Autos dos processos** (só ADMIN), o computador
   aparece em até um minuto. Em **Cadastrar**, cole o token de acesso do
   Legalmail, criado lá em Configurações → Painel da API (uma chave só para o
   DG Brasil; não é a chave do webhook).
3. Confira o saldo e o limite e, se houver mais de um certificado, escolha qual
   usar.

Para desligar, desmarque "Permitir baixar processos pelo Legalmail" na mesma tela.

## O token

- O navegador cifra o token com a chave pública daquele computador (RSA-3072 e
  AES-256-GCM). O DG Brasil só entrega o texto cifrado e o apaga quando o
  computador confirma.
- No computador, o token e a chave privada ficam em `%APPDATA%\DGBrasil\autos.dat`,
  cifrados pelo Windows para aquela conta. Trocou de computador ou de conta:
  cadastre de novo.
- Token recusado não é usado de novo até alguém trocar.

## Regras que não mudam

- **Só leitura.** O conector não conhece nenhuma rota que protocole, dê ciência
  ou exclua. Um teste garante isso.
- **O que gasta crédito não é repetido sozinho.** Se o resultado ficou em
  dúvida, a busca para e avisa.
- **O Legalmail bloqueia o escritório inteiro** (de 10 minutos a 7 dias) se
  receber chamadas demais. O conector para na hora e só volta depois do tempo
  que eles mandam. Referência: <https://app.legalmail.com.br/api/docs>.
- Um laço só por computador, mesmo com Sessão e Vigia abertas.

## Por que não o MNI

A 103 buscava primeiro no MNI, o webservice dos tribunais, que é grátis. Saiu na
104: os eproc do TJRJ e do TJSP recusaram o login de advogado, e a norma do TJSP
(Resolução 963/2025) prevê essa integração para órgãos públicos e proíbe robô
sem autorização. Antes de tentar outro caminho grátis, confirme com uma chamada
real que ele aceita advogado.

## Onde está o código

| Parte | Caminho |
|---|---|
| Banco | `supabase/migrations/20261215000104_autos_so_legalmail.sql`, sobre a 103 |
| Conector | `apps/executor/src/autos/` (`busca.ts` é o laço, `legalmail.ts` a API) |
| API do conector | `apps/frontend/src/server/executor/` (`autos/*`) |
| Tela | `apps/frontend/src/features/autos/` e `src/server/domain/autos/` |

## Ainda não validado

O token real foi aceito, mas nenhum processo foi baixado de verdade ainda. O
primeiro deve ser conferido por uma pessoa: peças, páginas e o valor debitado.
