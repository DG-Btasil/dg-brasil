import type { Logger } from "@/server/core/logger";
import type { DjenItem } from "./djen";
import { DjenError } from "./djen";

/**
 * Conferência do valor da causa (084/085). Fontes, nesta ordem:
 *   1. DJEN, pelo NÚMERO do processo (todas as comunicações dele). Vale a mais
 *      recente que traz o valor;
 *   2. a petição inicial na pasta do cliente no Google Drive do DG Brasil,
 *      lida pelo próprio servidor (085);
 *   3. nenhuma das duas: o banco manda ao agente (se houver) ou marca "não foi
 *      possível conferir", com o que foi procurado.
 *
 * A leitura do texto das publicações é a mesma do banco
 * (private.case_value_from_text, 083): exige o valor logo depois da expressão
 * e os centavos; recusa porcentagem e pedido de correção.
 */

const VALUE_RE = new RegExp(
  String.raw`((?:valor\s+(?:da|[àÀa])\s+causa|valor\s+atribu[íÍiI]do\s+(?:[àÀa])\s+causa)\s*` +
    String.raw`(?:[:\-–—]|,?\s*(?:[ée]\s+)?de|,?\s*em|,?\s*no\s+(?:valor|montante)\s+de)\s*` +
    String.raw`(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)(?!\s*%))`,
  "i",
);

export interface CaseValueFound {
  amount: number;
  excerpt: string;
  available_on: string;
}

/** "Valor da causa: R$ 7.969,17" → { amount: 7969.17, excerpt }. Sem valor (ou zero): null. */
export function caseValueFromText(text: string | null | undefined): { amount: number; excerpt: string } | null {
  if (!text) return null;
  const m = VALUE_RE.exec(text);
  if (!m) return null;
  const amount = Number(m[2].replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e12) return null;
  return { amount: Math.round(amount * 100) / 100, excerpt: m[1].replace(/\s+/g, " ").slice(0, 200) };
}

/** A comunicação mais recente (não cancelada) que traz o valor da causa. */
export function latestCaseValue(items: DjenItem[]): CaseValueFound | null {
  const sorted = [...items].filter((i) => !i.cancelled).sort((a, b) => (a.available_on < b.available_on ? 1 : a.available_on > b.available_on ? -1 : 0));
  for (const item of sorted) {
    const found = caseValueFromText(item.content);
    if (found) return { ...found, available_on: item.available_on };
  }
  return null;
}

export type CaseValueCheckResult = "CONFIRMED" | "CORRECTED" | "FILLED" | "AGENT" | "NOT_FOUND" | "PENDING" | "SKIPPED";
export interface CaseValueCheckOutcome {
  result: CaseValueCheckResult;
  source?: "DJEN" | "DRIVE";
  case_value?: number;
  previous?: number | null;
  /** O que foi procurado, quando nada foi encontrado. */
  note?: string;
}

/** O que o servidor recebe do banco para conferir UM processo (085). */
export interface CaseValueTarget {
  legal_process_id: string;
  cnj?: string | null;
  drive_folder_id?: string | null;
  adverse_party?: string | null;
  title?: string | null;
  client_name?: string | null;
  siblings: number;
}

/** Resultado da leitura da petição inicial no Drive (petition-reader.ts). */
export type PetitionResult =
  | { found: { source: "DRIVE"; amount: number; excerpt: string; file_name: string }; note?: undefined }
  | { found: null; note: string };

export const CASE_VALUE_DB_FUNCTIONS = ["case_value_check_due", "case_value_check_apply", "case_value_check_target"] as const;
export type CaseValueDbFunction = (typeof CASE_VALUE_DB_FUNCTIONS)[number];

export interface CaseValueCheckDeps {
  db: <T>(fn: CaseValueDbFunction, args: unknown[]) => Promise<T>;
  djen: { byProcess(cnj: string, deadline?: number): Promise<DjenItem[]> };
  /** Petição inicial no Drive; ausente quando o Drive não está configurado no servidor. */
  petition?: (target: CaseValueTarget, deadline?: number) => Promise<PetitionResult>;
  log: Logger;
  /** Não começa consulta nova depois deste instante (ms). */
  deadline?: number;
  now?: () => number;
}

/** Falha que passa sozinha (rede, limite, 5xx): o processo continua na fila. */
function transient(e: unknown): string | null {
  if (e instanceof DjenError) return e.message;
  const status = (e as { status?: unknown })?.status;
  if (typeof status === "number" && (status === 429 || status >= 500)) return `Google Drive respondeu ${status}`;
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return "Google Drive não respondeu (tempo esgotado)";
  return null;
}

/** Confere UM processo: DJEN, depois a petição inicial no Drive, e grava o resultado. */
export async function checkOneCaseValue(deps: CaseValueCheckDeps, target: CaseValueTarget): Promise<CaseValueCheckOutcome> {
  const id = target.legal_process_id;
  const notes: string[] = [];
  let failure: string | null = null;

  if (target.cnj) {
    try {
      const found = latestCaseValue(await deps.djen.byProcess(target.cnj, deps.deadline));
      if (found) return deps.db<CaseValueCheckOutcome>("case_value_check_apply", [id, { source: "DJEN", ...found }, null, null]);
      notes.push("O DJEN não informa o valor");
    } catch (e) {
      failure = transient(e) ?? "falha inesperada no DJEN";
      notes.push("O DJEN não respondeu");
    }
  } else {
    notes.push("Sem número CNJ (o DJEN não é consultado)");
  }

  if (!target.drive_folder_id) {
    notes.push("o cliente não tem pasta ligada no Google Drive");
  } else if (!deps.petition) {
    notes.push("o Google Drive não está configurado no servidor");
  } else {
    try {
      const r = await deps.petition(target, deps.deadline);
      if (r.found) return deps.db<CaseValueCheckOutcome>("case_value_check_apply", [id, r.found, null, null]);
      notes.push(`no Drive, ${r.note}`);
    } catch (e) {
      const t = transient(e);
      if (t) failure = failure ?? t;
      else {
        notes.push("não foi possível ler a pasta do cliente no Drive");
        deps.log.warn("case_value.drive_failed", { processId: id, error: e instanceof Error ? e.name : typeof e });
      }
    }
  }

  // Falha passageira e nada encontrado: tenta de novo na próxima rodada.
  if (failure) return deps.db<CaseValueCheckOutcome>("case_value_check_apply", [id, null, failure.slice(0, 200), null]);
  return deps.db<CaseValueCheckOutcome>("case_value_check_apply", [id, null, null, `${notes.join("; ")}.`.slice(0, 500)]);
}

/**
 * Rodada da fila (rota /api/cron/case-value-check, chamada pelo pg_cron quando
 * há fila). Um processo por vez (o cliente do DJEN espaça 3 s); para de começar
 * consulta perto do prazo e depois de 3 falhas passageiras.
 */
export async function runCaseValueChecks(deps: CaseValueCheckDeps): Promise<{ checked: number; failures: number; byResult: Record<string, number> }> {
  const now = deps.now ?? Date.now;
  const byResult: Record<string, number> = {};
  let checked = 0;
  let failures = 0;
  while (failures < 3) {
    const due = await deps.db<CaseValueTarget[]>("case_value_check_due", [20]);
    if (!due.length) break;
    for (const target of due) {
      // ~20 s por processo: o intervalo do DJEN, a resposta e a leitura no Drive.
      if (deps.deadline !== undefined && now() + 20_000 > deps.deadline) return { checked, failures, byResult };
      const r = await checkOneCaseValue(deps, target);
      byResult[r.result] = (byResult[r.result] ?? 0) + 1;
      if (r.result === "PENDING") {
        failures += 1;
        if (failures >= 3) break;
      } else {
        checked += 1;
      }
    }
  }
  return { checked, failures, byResult };
}
