# Termos de uso e política de privacidade: versão 1.0

Redigidos em 26/11/2026. Fecham o item 2 do
[checklist da virada](checklist-da-virada.md) e o item 13 de [pos-mvp.md](pos-mvp.md),
**depois** da aprovação da advogada responsável.

- **Texto:** `apps/frontend/src/lib/auth/legal-documents.ts` (fonte única).
- **Onde aparece:**
  - `/termos`, para o aceite depois do login;
  - `/privacidade`, página pública, sem login;
  - o rodapé das telas de login aponta para a página pública.
- **Efeito de publicar:** a versão muda de `0.1-provisorio` para `1.0`, e todas as
  pessoas aceitam de novo no próximo acesso.

## Decisões antes de publicar

1. **Encarregada (seção 2 da política).** O texto indica Barbara Amaral Cardoso e
   o e-mail do escritório. Confirmar os dois.
   - Quando o e-mail no domínio existir ([producao.md](producao.md), item 5),
     trocar `privacyEmail` e subir a versão para `1.1`.
2. **Parceiro como controlador (seção 1 da política; seção 5 dos termos).** O
   texto diz que o parceiro também é controlador dos dados que coletou do próprio
   cliente. Confirmar. O contrato com o parceiro deve dizer o mesmo
   ([pos-mvp.md](pos-mvp.md), item 14).
3. **IA e Google como operadores (seções 6 e 7 da política).**
   - O texto se compromete com isto: dado de cliente só vai ao provedor de IA
     com contrato comercial, em que ele é operador e não treina modelos. Isso
     precisa ser verdade no dia da publicação. Ver [producao.md](producao.md),
     item 7.
   - A seção 7 chama o Google de **operador**. Isso só vale com o Google
     Workspace (Cloud Data Processing Addendum). Numa conta Gmail pessoal, o
     Google é controlador. Publicar depois da troca, ou ajustar o texto.
4. **Transferência internacional (seção 8 da política).** O texto cita o art. 33
   da LGPD e a Resolução CD/ANPD n.º 19/2024 sem escolher o mecanismo. Registrar
   qual vale para cada operador.
5. **Prazos de guarda (seção 9 da política).** O texto fala em critérios, e não
   em prazos. Quando o item 18 de [producao.md](producao.md) for decidido,
   detalhar e subir a versão.
6. **Foro (seção 12 dos termos):** Petrópolis/RJ. Confirmar.

## Publicar

1. Aprovação do texto pela advogada responsável.
2. Merge do ramo `feat/termos-definitivos` e deploy.
3. Sem login, abrir `https://app.dgbrasil.adv.br/privacidade` e
   `https://portal.dgbrasil.adv.br/privacidade`. As duas devem abrir.
4. Entrar com uma conta. A tela de termos deve aparecer com a versão 1.0.
5. No Google Cloud, em **Google Auth Platform → Branding**, trocar o link da
   política de privacidade para `https://app.dgbrasil.adv.br/privacidade`.
