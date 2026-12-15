import type { ISODateTime } from "@/types";

/** Autos automáticos (103): MNI do tribunal primeiro, Legalmail (API) quando ele não der. */

export const AUTOS_STATUSES = ["PENDING", "RUNNING", "DONE", "FAILED"] as const;
export type AutosStatus = (typeof AUTOS_STATUSES)[number];
export type AutosMode = "MNI" | "LEGALMAIL";

export const COURT_STATES = ["SEM_SENHA", "NOVA", "OK", "RECUSADA"] as const;
export type CourtState = (typeof COURT_STATES)[number];

export interface AutosCourtDTO {
  /** "TJRJ:eproc" */
  id: string;
  court: string;
  system: string;
  state: CourtState;
}

export interface AutosConnectionDTO {
  executorId: string;
  name: string;
  online: boolean;
  reportedAt: ISODateTime;
  /** Pública: o navegador cifra a senha com ela. */
  publicKey: string;
  courts: AutosCourtDTO[];
  legalmail: {
    state: "SEM_CHAVE" | "OK" | "RECUSADA" | "INDISPONIVEL";
    balance?: number;
    certificates: { id: number; name: string; expires: string }[];
  };
  notice?: string;
  /** Senhas enviadas que o computador ainda não confirmou ("MNI:TJRJ:eproc", "LEGALMAIL"). */
  pending: string[];
}

export interface AutosRecentDTO {
  processId: string;
  cnj?: string;
  status: AutosStatus;
  mode: AutosMode;
  source?: string;
  pieces?: number;
  pages?: number;
  cost?: number;
  error?: string;
  updatedAt: ISODateTime;
}

export interface AutosOverviewDTO {
  canManage: boolean;
  settings: { enabled: boolean; legalmailEnabled: boolean; legalmailLimit: number; legalmailCertificateId?: number };
  mniCourts: number;
  legalmailReady: boolean;
  counts: { queued: number; failed: number; done30Days: number };
  connections: AutosConnectionDTO[];
  recent: AutosRecentDTO[];
}

export interface ProcessAutosDTO {
  canRequest: boolean;
  /** Há senha do tribunal ou chave do Legalmail para este processo. */
  available: boolean;
  status?: AutosStatus;
  mode?: AutosMode;
  source?: string;
  fetchedAt?: ISODateTime;
  pieces?: number;
  pages?: number;
  cost?: number;
  error?: string;
  waitingTasks: number;
}
