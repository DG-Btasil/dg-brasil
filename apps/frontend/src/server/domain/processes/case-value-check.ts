import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { requireRole, type ServiceContext } from "@/server/core/context";
import { unwrap } from "@/server/core/db-errors";
import { callPrivate } from "@/server/core/worker-db";
import {
  CASE_VALUE_DB_FUNCTIONS, checkOneCaseValue, type CaseValueCheckDeps, type CaseValueCheckOutcome, type CaseValueDbFunction,
} from "@/server/integrations/judicial/case-value";
import { DjenClient } from "@/server/integrations/judicial/djen";
import type { CaseValueCheckSummaryDTO } from "./dto";

/**
 * Conferência do valor da causa (084): botão na ficha do processo e "Conferir
 * todas as causas" no Financeiro. O pedido sai com o JWT de quem clicou (o
 * banco confere o papel); a consulta ao DJEN e a gravação do resultado são do
 * servidor, pelo login dg_worker (as duas portas da 084).
 */

export function caseValueCheckDeps(log: ServiceContext["log"], deadline?: number): CaseValueCheckDeps {
  return {
    db: <T>(fn: CaseValueDbFunction, args: unknown[]) => callPrivate<T>(CASE_VALUE_DB_FUNCTIONS, fn, args),
    djen: new DjenClient(),
    log,
    deadline,
  };
}

const rpc = async <T>(db: SupabaseClient, fn: string, args: Record<string, unknown> = {}) => unwrap(await db.rpc(fn, args)) as T;

/** Botão "Conferir valor da causa": consulta o DJEN na hora e responde o que achou. */
export async function checkCaseValue(ctx: ServiceContext, id: string): Promise<CaseValueCheckOutcome> {
  requireRole(ctx, "ADMIN", "LAWYER");
  const req = await rpc<{ legal_process_id: string; cnj: string }>(ctx.db, "request_case_value_check", { p_process_id: id });
  const outcome = await checkOneCaseValue(caseValueCheckDeps(ctx.log, Date.now() + 45_000), req.legal_process_id, req.cnj);
  ctx.log.info("case_value.checked", { processId: id, result: outcome.result });
  return outcome;
}

/** "Conferir todas as causas" (ADMIN): põe na fila; a rodada do banco faz o resto. */
export async function checkAllCaseValues(ctx: ServiceContext): Promise<{ queued: number }> {
  requireRole(ctx, "ADMIN");
  const r = await rpc<{ queued: number }>(ctx.db, "request_case_value_check_all");
  ctx.log.info("case_value.check_all", { queued: r.queued });
  return r;
}

/** Resumo para o Financeiro (ADMIN e advogado). */
export async function getCaseValueCheckSummary(ctx: ServiceContext): Promise<CaseValueCheckSummaryDTO> {
  requireRole(ctx, "ADMIN", "LAWYER");
  const r = await rpc<RawSummary>(ctx.db, "get_case_value_check_summary");
  const n = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
  return {
    canCheckAll: r.can_check_all,
    agentConfigured: r.agent_configured,
    counts: {
      total: r.counts.total, withValue: r.counts.with_value, withoutCnj: r.counts.without_cnj, notChecked: r.counts.not_checked,
      pending: r.counts.pending, withAgent: r.counts.with_agent, confirmed: r.counts.confirmed, corrected: r.counts.corrected,
      filled: r.counts.filled, notFound: r.counts.not_found,
    },
    totalValue: Number(r.total_value),
    checkedValue: Number(r.checked_value),
    correctedBefore: Number(r.corrected_before),
    correctedAfter: Number(r.corrected_after),
    corrections: r.corrections.map((c) => ({
      processId: c.legal_process_id, title: c.title ?? "", cnj: c.cnj ?? undefined, previous: n(c.previous), caseValue: n(c.case_value),
      source: c.source ?? undefined, checkedAt: c.checked_at ?? undefined,
    })),
    notFound: r.not_found.map((c) => ({ processId: c.legal_process_id, title: c.title ?? "", cnj: c.cnj ?? undefined, caseValue: n(c.case_value), note: c.note ?? undefined })),
  };
}

interface RawSummary {
  can_check_all: boolean;
  agent_configured: boolean;
  counts: Record<"total" | "with_value" | "without_cnj" | "not_checked" | "pending" | "with_agent" | "confirmed" | "corrected" | "filled" | "not_found", number>;
  total_value: number | string;
  checked_value: number | string;
  corrected_before: number | string;
  corrected_after: number | string;
  corrections: { legal_process_id: string; title: string | null; cnj: string | null; previous: number | null; case_value: number | null; source: "MANUAL" | "DJEN" | "AGENT" | null; checked_at: string | null }[];
  not_found: { legal_process_id: string; title: string | null; cnj: string | null; case_value: number | null; note: string | null }[];
}
