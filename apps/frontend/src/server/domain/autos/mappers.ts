import {
  AUTOS_STATUSES,
  type AutosConnectionDTO,
  type AutosOverviewDTO,
  type AutosStatus,
  type ProcessAutosDTO,
} from "./dto";

type Row = Record<string, unknown>;

/** O que get_autos_overview devolve. `state` vem do conector do computador: cada campo é conferido. */
export interface AutosOverviewRow {
  can_manage: boolean;
  settings: { enabled: boolean; legalmail_limit: number | string; legalmail_certificate_id: number | null } | null;
  legalmail_ready: boolean;
  counts: { queued: number; failed: number; done_30_days: number } | null;
  connections: { executor_id: string; name: string; online: boolean; reported_at: string; public_key: string; state: unknown; pending: string[] }[];
  recent: {
    process_id: string; cnj: string | null; status: string; source: string | null;
    pieces: number | null; pages: number | null; cost: number | string | null; error: string | null; updated_at: string;
  }[];
}

export interface ProcessAutosRow {
  can_request: boolean;
  available: boolean;
  limit: number | string | null;
  status: string | null;
  source: string | null;
  fetched_at: string | null;
  pieces: number | null;
  pages: number | null;
  cost: number | string | null;
  error: string | null;
  waiting_tasks: number | string;
}

const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): Row[] => (Array.isArray(v) ? v.map(obj) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
const oneOf = <T extends string>(values: readonly T[], v: unknown, fallback: T): T => (values.includes(v as T) ? (v as T) : fallback);
const status = (v: unknown): AutosStatus => oneOf(AUTOS_STATUSES, v, "FAILED");

function connection(row: AutosOverviewRow["connections"][number]): AutosConnectionDTO {
  const state = obj(row.state);
  const legalmail = obj(state.legalmail);
  return {
    executorId: row.executor_id,
    name: row.name,
    online: row.online === true,
    reportedAt: row.reported_at,
    publicKey: row.public_key,
    legalmail: {
      state: oneOf(["SEM_CHAVE", "OK", "RECUSADA", "INDISPONIVEL"] as const, legalmail.state, "SEM_CHAVE"),
      balance: num(legalmail.balance),
      certificates: list(legalmail.certificates).map((c) => ({ id: Number(c.id), name: text(c.name), expires: text(c.expires) })).filter((c) => Number.isInteger(c.id)),
    },
    notice: text(state.notice) || undefined,
    pending: (row.pending ?? []).includes("LEGALMAIL"),
  };
}

export function overviewFromRow(row: AutosOverviewRow): AutosOverviewDTO {
  return {
    canManage: row.can_manage === true,
    settings: {
      enabled: row.settings?.enabled ?? false,
      legalmailLimit: num(row.settings?.legalmail_limit) ?? 5,
      legalmailCertificateId: row.settings?.legalmail_certificate_id ?? undefined,
    },
    legalmailReady: row.legalmail_ready === true,
    counts: {
      queued: row.counts?.queued ?? 0,
      failed: row.counts?.failed ?? 0,
      done30Days: row.counts?.done_30_days ?? 0,
    },
    connections: (row.connections ?? []).map(connection),
    recent: (row.recent ?? []).map((r) => ({
      processId: r.process_id,
      cnj: r.cnj ?? undefined,
      status: status(r.status),
      source: r.source ?? undefined,
      pieces: num(r.pieces),
      pages: num(r.pages),
      cost: num(r.cost),
      error: r.error ?? undefined,
      updatedAt: r.updated_at,
    })),
  };
}

export function processAutosFromRow(row: ProcessAutosRow): ProcessAutosDTO {
  return {
    canRequest: row.can_request === true,
    available: row.available === true,
    limit: num(row.limit) ?? 5,
    status: row.status ? status(row.status) : undefined,
    source: row.source ?? undefined,
    fetchedAt: row.fetched_at ?? undefined,
    pieces: num(row.pieces),
    pages: num(row.pages),
    cost: num(row.cost),
    error: row.error ?? undefined,
    waitingTasks: Number(row.waiting_tasks ?? 0),
  };
}
