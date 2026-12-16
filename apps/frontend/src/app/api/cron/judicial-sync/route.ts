import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createLogger } from "@/server/core/logger";
import { judicialSyncDeps } from "@/server/domain/judicial/service";
import { runJudicialSync } from "@/server/integrations/judicial/sync";

/**
 * Rodada agendada da integração judicial (Vercel Cron — vercel.json): publicações
 * do DJEN pelas OABs acompanhadas.
 *
 * Quem chama:
 *  - o pg_cron do banco (043, seção 9), em lotes a cada 5 min: a partir das
 *    05:00 (o DJEN libera o caderno às 03:00), enquanto houver OAB não conferida
 *    no dia. O DJEN aceita 20 consultas por minuto: com muitas OABs, são
 *    vários lotes;
 *  - a Vercel Cron às 06:30 (09:30 UTC), como reserva.
 * Protegida por CRON_SECRET.
 *
 * Tempo da rodada (13/11/2026): a função pode rodar até 5 min (Fluid Compute da
 * Vercel) e trabalha 4. Quem chama (pg_net, 60 s) desiste
 * antes; a função segue até o fim e grava o resultado no banco.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
/** Tempo de trabalho da rodada; o resto fica para gravar o fim (JUD-06). */
const WORK_MS = 240_000;

const log = createLogger({ area: "judicial-cron" });

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    // Deixa rastro (sem o segredo): servidor sem CRON_SECRET é erro de configuração;
    // segredo diferente do que o agendador manda também para a captura.
    if (!process.env.CRON_SECRET) log.error("judicial.cron_misconfigured", { missing: "CRON_SECRET" });
    else log.warn("judicial.cron_unauthorized", { hasAuthorization: request.headers.has("authorization") });
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!process.env.DG_WORKER_DB_URL) {
    // Antes respondia 200 "skipped" e ninguém ficava sabendo que a captura não rodou.
    log.error("judicial.cron_misconfigured", { missing: "DG_WORKER_DB_URL" });
    return NextResponse.json({ error: "misconfigured" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  const started = Date.now();
  const r = await runJudicialSync(judicialSyncDeps(log, started + WORK_MS), { trigger: "CRON" });
  if (r.busy || ("idle" in r && r.idle)) {
    log.info(r.busy ? "judicial.cron_busy" : "judicial.cron_idle");
    return NextResponse.json(r.busy ? { busy: true } : { idle: true }, { headers: { "Cache-Control": "no-store" } });
  }
  log.info("judicial.cron", { status: r.status, ...r.stats, durationMs: Date.now() - started });
  // Sem detalhes de erro na resposta (ficam no banco, na tela de Integrações).
  return NextResponse.json({ status: r.status, stats: r.stats }, { headers: { "Cache-Control": "no-store" } });
}
