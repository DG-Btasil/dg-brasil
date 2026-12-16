import type { Logger } from "@/server/core/logger";
import { DjenError, type DjenItem } from "./djen";
import { addDays, safeError } from "./text";

/**
 * Rodada da integração judicial (043), feita pelo SERVIDOR (rota agendada ou
 * "Buscar agora"). O banco decide o escopo e grava (funções private.judicial_*,
 * login dg_worker); aqui só se consulta o DJEN e se entrega o
 * resultado normalizado.
 *
 *  1. judicial_sync_begin: abre a rodada (ou devolve busy/idle) com as OABs a
 *     consultar (cada OAB uma vez, a consultada há mais tempo primeiro) e a
 *     janela de dias. Agendada: só as OABs ainda não conferidas hoje; o
 *     agendador do banco chama a cada 5 min até todas darem certo.
 *  2. DJEN: para cada OAB, as comunicações de [hoje − janela, hoje]. O banco só
 *     guarda as de processos cadastrados (das outras, só conta). Limite de
 *     consultas (429): encerra o DJEN desta rodada; as OABs restantes ficam
 *     para o próximo lote.
 *     Dias antigos (062): quando a OAB tem dia anterior à janela que ainda não
 *     foi lido (captura parada por dias, OAB nova, OAB pausada), o banco manda
 *     `from`. Depois da janela normal de TODAS as OABs, o tempo que sobra lê
 *     esses dias em pedaços de até 7 dias, do mais antigo para o mais novo. O
 *     que não couber fica para o próximo lote (a OAB continua na fila do banco).
 *  3. judicial_sync_finish: COMPLETED, PARTIAL (alguma falha) ou FAILED.
 */

export type JudicialDbFunction = "judicial_sync_begin" | "judicial_ingest_djen" | "judicial_sync_finish";
export const JUDICIAL_DB_FUNCTIONS: readonly JudicialDbFunction[] = ["judicial_sync_begin", "judicial_ingest_djen", "judicial_sync_finish"];

export interface JudicialSyncDeps {
  db: <T>(fn: JudicialDbFunction, args: unknown[]) => Promise<T>;
  djen: { byOab(oabNumber: string, oabState: string, from: string, to: string, deadline?: number): Promise<DjenItem[]> };
  log: Logger;
  /** Não começa trabalho novo depois deste instante (ms). */
  deadline?: number;
  now?: () => number;
  /** Tempo mínimo para começar uma OAB no DJEN (uma página com intervalo e resposta). */
  djenCallBudgetMs?: number;
}

export interface JudicialSyncOptions {
  trigger: "CRON" | "MANUAL";
  requestedBy?: string | null;
}

export interface JudicialSyncStats {
  oabs: number;
  oabsChecked: number;
  oabsLeftForNextRun: number;
  djenErrors: number;
  publicationsFound: number;
  publicationsNew: number;
  publicationsDuplicate: number;
  /** Só a contagem: de processo que não está no DG Brasil nada é guardado. */
  publicationsOutsideDgBrasil: number;
  /** Pedaços de dias antigos (anteriores à janela normal) lidos com sucesso nesta rodada (062). */
  djenBackfillWindows: number;
  /** OABs que ainda têm dia antigo por ler depois desta rodada (062). */
  djenBackfillLeftForNextRun: number;
}

export type JudicialSyncResult =
  | { busy: true }
  | { busy: false; idle: true }
  | { busy: false; idle?: false; runId: string; status: "COMPLETED" | "PARTIAL" | "FAILED"; stats: JudicialSyncStats; errors: string[] };

interface Begin {
  busy: boolean;
  idle?: boolean;
  run_id?: string;
  djen_enabled?: boolean;
  lookback_days?: number;
  today?: string;
  /**
   * `essential` (062): ler a janela normal desta OAB nesta rodada (ausente = sim,
   * banco anterior à 062). `from`: dia mais antigo que ainda falta ler, quando é
   * anterior à janela normal.
   */
  oabs?: { oab_number: string; oab_state: string; essential?: boolean; from?: string }[];
}

const emptyStats = (): JudicialSyncStats => ({
  oabs: 0, oabsChecked: 0, oabsLeftForNextRun: 0, djenErrors: 0, publicationsFound: 0, publicationsNew: 0,
  publicationsDuplicate: 0, publicationsOutsideDgBrasil: 0,
  djenBackfillWindows: 0, djenBackfillLeftForNextRun: 0,
});

/** Tamanho máximo, em dias, de cada pedaço de dias antigos (a janela normal vai até 7). */
export const BACKFILL_CHUNK_DAYS = 7;

/**
 * Pedaços [início, fim] (datas inclusivas) que cobrem os dias antigos de uma
 * OAB, de `from` até a véspera da janela normal (`baseFrom`), do mais antigo
 * para o mais novo. Nunca mais de 31 dias para trás de `baseFrom`.
 */
export function backfillWindows(from: string, baseFrom: string, size = BACKFILL_CHUNK_DAYS): [string, string][] {
  const out: [string, string][] = [];
  const floor = addDays(baseFrom, -31);
  let start = from < floor ? floor : from;
  const last = addDays(baseFrom, -1);
  while (start <= last && out.length < 10) {
    const end = addDays(start, size - 1);
    out.push([start, end > last ? last : end]);
    start = addDays(start, size);
  }
  return out;
}

export async function runJudicialSync(d: JudicialSyncDeps, opts: JudicialSyncOptions): Promise<JudicialSyncResult> {
  const now = d.now ?? Date.now;
  const outOfTime = () => d.deadline !== undefined && now() > d.deadline;
  const begin = await d.db<Begin>("judicial_sync_begin", [opts.trigger, opts.requestedBy ?? null]);
  if (begin.busy) return { busy: true };
  if (begin.idle || !begin.run_id) return { busy: false, idle: true };
  const runId = begin.run_id;
  const stats = emptyStats();
  const errors: string[] = [];
  let status: "COMPLETED" | "PARTIAL" | "FAILED" = "COMPLETED";

  try {
    // ── DJEN ──────────────────────────────────────────────────────────
    if (begin.djen_enabled && begin.today) {
      const to = begin.today;
      const from = addDays(to, -Math.max(1, begin.lookback_days ?? 5));
      const all = begin.oabs ?? [];
      const oabs = all.filter((o) => o.essential !== false);
      const key = (o: { oab_number: string; oab_state: string }) => `${o.oab_state}${o.oab_number}`;
      const fresh = new Set<string>();
      stats.oabs = oabs.length;
      let stop = false;
      let started = 0;
      const noTime = () => outOfTime() || (d.deadline !== undefined && now() + (d.djenCallBudgetMs ?? 12_000) > d.deadline);
      // 1. A janela normal de cada OAB: é ela que traz a publicação do dia.
      for (const o of oabs) {
        if (stop || noTime()) {
          stats.oabsLeftForNextRun++;
          continue;
        }
        started++;
        try {
          const items = await d.djen.byOab(o.oab_number, o.oab_state, from, to, d.deadline);
          const r = await d.db<{ found: number; new: number; duplicates: number; unmatched: number }>(
            "judicial_ingest_djen", [runId, o.oab_number, o.oab_state, from, to, true, null, items]);
          fresh.add(key(o));
          stats.oabsChecked++;
          stats.publicationsFound += r.found ?? 0;
          stats.publicationsNew += r.new ?? 0;
          stats.publicationsDuplicate += r.duplicates ?? 0;
          stats.publicationsOutsideDgBrasil += r.unmatched ?? 0;
        } catch (e) {
          // Não coube no fim da rodada: fica para o próximo lote, sem falha. Só é
          // falha quando nem com a rodada inteira (primeira OAB) ela coube.
          if (e instanceof DjenError && e.outOfTime && started > 1) {
            stats.oabsLeftForNextRun++;
            stop = true;
            continue;
          }
          const msg = safeError(e);
          stats.djenErrors++;
          errors.push(`OAB ${o.oab_state} ${o.oab_number}: ${msg}`);
          d.log.warn("judicial.djen_failed", { oab: `${o.oab_state}${o.oab_number}`, error: msg });
          await d.db("judicial_ingest_djen", [runId, o.oab_number, o.oab_state, from, to, false, msg, null]).catch(() => undefined);
          if (e instanceof DjenError && e.rateLimited) stop = true;
        }
      }
      // 2. Dias antigos que faltam (062), só de OAB cuja janela normal está em
      //    dia: nesta rodada ou, na agendada, mais cedo no mesmo dia.
      for (const o of all) {
        if (!o.from || o.from >= from) continue;
        if (o.essential !== false && !fresh.has(key(o))) {
          stats.djenBackfillLeftForNextRun++;
          continue;
        }
        let done = true;
        for (const [a, b] of backfillWindows(o.from, from)) {
          if (stop || noTime()) {
            done = false;
            break;
          }
          try {
            const items = await d.djen.byOab(o.oab_number, o.oab_state, a, b, d.deadline);
            const r = await d.db<{ found: number; new: number; duplicates: number; unmatched: number }>(
              "judicial_ingest_djen", [runId, o.oab_number, o.oab_state, a, b, true, null, items]);
            stats.djenBackfillWindows++;
            stats.publicationsFound += r.found ?? 0;
            stats.publicationsNew += r.new ?? 0;
            stats.publicationsDuplicate += r.duplicates ?? 0;
            stats.publicationsOutsideDgBrasil += r.unmatched ?? 0;
          } catch (e) {
            done = false;
            // Faltou tempo: o resto fica para o próximo lote, sem falha.
            if (e instanceof DjenError && e.outOfTime) {
              stop = true;
              break;
            }
            const msg = safeError(e);
            stats.djenErrors++;
            errors.push(`OAB ${o.oab_state} ${o.oab_number} (dias antigos, ${a} a ${b}): ${msg}`);
            d.log.warn("judicial.djen_backfill_failed", { oab: `${o.oab_state}${o.oab_number}`, from: a, to: b, error: msg });
            await d.db("judicial_ingest_djen", [runId, o.oab_number, o.oab_state, a, b, false, msg, null]).catch(() => undefined);
            if (e instanceof DjenError && e.rateLimited) stop = true;
            break;
          }
        }
        if (!done) stats.djenBackfillLeftForNextRun++;
      }
    }

    if (errors.length) status = "PARTIAL";
  } catch (e) {
    status = "FAILED";
    errors.push(safeError(e));
    d.log.error("judicial.sync_crashed", { error: safeError(e) });
  } finally {
    await d.db("judicial_sync_finish", [runId, status, stats, errors.length ? [...new Set(errors)].join("\n").slice(0, 1000) : null])
      .catch((e) => d.log.error("judicial.finish_failed", { error: safeError(e) }));
  }
  return { busy: false, runId, status, stats, errors };
}
