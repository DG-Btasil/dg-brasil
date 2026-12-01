import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createLogger } from "@/server/core/logger";
import { caseValueCheckDeps } from "@/server/domain/processes/case-value-check";
import { runCaseValueChecks } from "@/server/integrations/judicial/case-value";

/**
 * Fila da conferência do valor da causa (084): para cada processo da fila,
 * consulta o DJEN pelo número e grava o resultado (igual, corrigido,
 * preenchido ou "vai para o agente ler a petição inicial").
 *
 * Quem chama: o pg_cron do banco (private.case_value_kick, a cada 10 min),
 * pelo pg_net, só quando há fila. O DJEN aceita 20 consultas por minuto: o
 * cliente espaça 3 s, e cada rodada trabalha até 4 min. Protegida por CRON_SECRET.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const WORK_MS = 240_000;

const log = createLogger({ area: "case-value-cron" });

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    if (!process.env.CRON_SECRET) log.error("case_value.cron_misconfigured", { missing: "CRON_SECRET" });
    else log.warn("case_value.cron_unauthorized", { hasAuthorization: request.headers.has("authorization") });
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!process.env.DG_WORKER_DB_URL) {
    log.error("case_value.cron_misconfigured", { missing: "DG_WORKER_DB_URL" });
    return NextResponse.json({ error: "misconfigured" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  const started = Date.now();
  const r = await runCaseValueChecks(caseValueCheckDeps(log, started + WORK_MS));
  log.info("case_value.cron", { ...r.byResult, checked: r.checked, failures: r.failures, durationMs: Date.now() - started });
  return NextResponse.json({ checked: r.checked, failures: r.failures, byResult: r.byResult }, { headers: { "Cache-Control": "no-store" } });
}
