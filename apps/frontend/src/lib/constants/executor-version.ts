import { commandOrigin } from "@/lib/hosts";

/**
 * Versões do conector, o programa do DG Brasil no computador do escritório
 * (apps/executor). Usado no servidor (recusa a versão antiga demais) e na tela
 * DG Brasil → Computador (diz quem precisa atualizar).
 *
 *  - MIN: a mínima que o servidor aceita. Quem sobe este número obriga todos os
 *    computadores a atualizar. 1.3.4 é a primeira que entende a pasta do cliente
 *    com o escritório de origem (060); as anteriores gravariam na pasta errada.
 *  - RECOMMENDED: abaixo dela a tela avisa que há atualização. Só suba quando a
 *    versão nova trouxer algo que faça falta (1.6.0: "Baixar processo"; 1.8.0: a
 *    triagem da Clara rápida que decide o "cabe ação?", 110; 1.9.0: a ficha de revisão vira
 *    um aviso só, 113); ajuste
 *    de texto não vale incomodar ninguém.
 *  - LATEST: a que o instalador baixa hoje. Um teste confere com o conector publicado.
 */
export const MIN_EXECUTOR_VERSION = "1.3.4";
export const RECOMMENDED_EXECUTOR_VERSION = "1.9.0";
export const LATEST_EXECUTOR_VERSION = "1.9.0";

/** "dg-executor/1.3.4" → [1, 3, 4]; qualquer outro formato → null. */
export function parseExecutorVersion(header: string | null | undefined): [number, number, number] | null {
  const m = /^dg-executor\/(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:[-+][0-9A-Za-z.-]{1,40})?$/.exec((header ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** O conector que mandou este cabeçalho é pelo menos `minimum`? Sem cabeçalho ou ilegível: não. */
export function executorVersionAccepted(header: string | null | undefined, minimum: string = MIN_EXECUTOR_VERSION): boolean {
  const got = parseExecutorVersion(header);
  const min = parseExecutorVersion(`dg-executor/${minimum}`);
  if (!got || !min) return false;
  for (let i = 0; i < 3; i++) {
    if (got[i] !== min[i]) return got[i] > min[i];
  }
  return true;
}

export type ExecutorVersionState = "UNKNOWN" | "REQUIRED" | "AVAILABLE" | "CURRENT";

/** O que a tela mostra ao lado da versão. UNKNOWN: o computador nunca conectou. */
export function executorVersionState(header: string | null | undefined): ExecutorVersionState {
  if (!header) return "UNKNOWN";
  if (!executorVersionAccepted(header)) return "REQUIRED";
  return executorVersionAccepted(header, RECOMMENDED_EXECUTOR_VERSION) ? "CURRENT" : "AVAILABLE";
}

/**
 * Comando do PowerShell que instala (ou atualiza) o conector. Fora do endereço
 * oficial, diz ao instalador de onde baixar. `keepToken`: atualização, mantém o
 * token que o computador já tem, sem perguntar.
 */
export function installerCommand(rawOrigin: string, opts: { keepToken?: boolean } = {}): string {
  const origin = commandOrigin(rawOrigin);
  const env = [
    ...(origin.endsWith("://app.dgbrasil.adv.br") ? [] : [`$env:DG_BRASIL_URL='${origin}'; `]),
    ...(opts.keepToken ? ["$env:DG_BRASIL_MANTER_TOKEN='1'; "] : []),
  ].join("");
  return `${env}irm ${origin}/executor/instalar.ps1 | iex`;
}
