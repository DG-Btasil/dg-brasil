import type { Logger } from "@/server/core/logger";
import type { DjenItem } from "./djen";
import { DjenError } from "./djen";

/**
 * Conferência do valor da causa pelo DJEN (084). A consulta é pelo NÚMERO do
 * processo: traz todas as comunicações dele, não só as capturadas desde o
 * cadastro. Vale a mais recente que traz o valor.
 *
 * A leitura do texto é a mesma do banco (private.case_value_from_text, 083):
 * exige o valor logo depois da expressão e os centavos; recusa porcentagem e
 * pedido de correção ("retifique o valor da causa para R$ …").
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
  case_value?: number;
  previous?: number | null;
}

export const CASE_VALUE_DB_FUNCTIONS = ["case_value_check_due", "case_value_check_djen"] as const;
export type CaseValueDbFunction = (typeof CASE_VALUE_DB_FUNCTIONS)[number];

export interface CaseValueCheckDeps {
  db: <T>(fn: CaseValueDbFunction, args: unknown[]) => Promise<T>;
  djen: { byProcess(cnj: string, deadline?: number): Promise<DjenItem[]> };
  log: Logger;
  /** Não começa consulta nova depois deste instante (ms). */
  deadline?: number;
  now?: () => number;
}

/** Consulta o DJEN de UM processo da fila e grava o resultado. Falha do DJEN: o processo continua na fila. */
export async function checkOneCaseValue(deps: CaseValueCheckDeps, processId: string, cnj: string): Promise<CaseValueCheckOutcome> {
  let found: CaseValueFound | null;
  try {
    found = latestCaseValue(await deps.djen.byProcess(cnj, deps.deadline));
  } catch (e) {
    const message = e instanceof DjenError ? e.message : "falha inesperada";
    await deps.db("case_value_check_djen", [processId, null, message.slice(0, 200)]);
    if (!(e instanceof DjenError)) deps.log.error("case_value.check_failed", { processId, error: e instanceof Error ? e.name : typeof e });
    return { result: "PENDING" };
  }
  return deps.db<CaseValueCheckOutcome>("case_value_check_djen", [processId, found, null]);
}

/**
 * Rodada da fila (rota /api/cron/case-value-check, chamada pelo pg_cron quando
 * há fila). Um processo por vez (o cliente do DJEN espaça 3 s); para de começar
 * consulta perto do prazo e depois de 3 falhas do DJEN.
 */
export async function runCaseValueChecks(deps: CaseValueCheckDeps): Promise<{ checked: number; failures: number; byResult: Record<string, number> }> {
  const now = deps.now ?? Date.now;
  const byResult: Record<string, number> = {};
  let checked = 0;
  let failures = 0;
  while (failures < 3) {
    const due = await deps.db<{ legal_process_id: string; cnj: string }[]>("case_value_check_due", [20]);
    if (!due.length) break;
    for (const item of due) {
      // ~12 s por consulta: o intervalo do DJEN e a resposta.
      if (deps.deadline !== undefined && now() + 12_000 > deps.deadline) return { checked, failures, byResult };
      const r = await checkOneCaseValue(deps, item.legal_process_id, item.cnj);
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
