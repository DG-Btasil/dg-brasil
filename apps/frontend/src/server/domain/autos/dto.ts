import type { ISODateTime } from "@/types";

/** Autos dos processos pelo Legalmail (API), só quando alguém pede (104). */

export const AUTOS_STATUSES = ["PENDING", "RUNNING", "DONE", "FAILED"] as const;
export type AutosStatus = (typeof AUTOS_STATUSES)[number];

export interface AutosConnectionDTO {
  executorId: string;
  name: string;
  online: boolean;
  reportedAt: ISODateTime;
  /** Pública: o navegador cifra o token com ela. */
  publicKey: string;
  legalmail: {
    state: "SEM_CHAVE" | "OK" | "RECUSADA" | "INDISPONIVEL";
    balance?: number;
    certificates: { id: number; name: string; expires: string }[];
  };
  notice?: string;
  /** Token enviado que o computador ainda não confirmou. */
  pending: boolean;
}

export interface AutosRecentDTO {
  processId: string;
  cnj?: string;
  status: AutosStatus;
  source?: string;
  pieces?: number;
  pages?: number;
  cost?: number;
  error?: string;
  updatedAt: ISODateTime;
}

export interface AutosOverviewDTO {
  canManage: boolean;
  settings: { enabled: boolean; legalmailLimit: number; legalmailCertificateId?: number };
  legalmailReady: boolean;
  counts: { queued: number; failed: number; done30Days: number };
  connections: AutosConnectionDTO[];
  recent: AutosRecentDTO[];
}

/** Resposta de "Baixar processo" antes de confirmar. */
export interface FoundProcessAutosDTO {
  processId: string;
  title: string;
  autos: ProcessAutosDTO;
}

export interface ProcessAutosDTO {
  canRequest: boolean;
  /** Busca ligada, token no computador e processo com número. */
  available: boolean;
  /** Teto, em reais, para baixar as peças de um processo. */
  limit: number;
  status?: AutosStatus;
  source?: string;
  fetchedAt?: ISODateTime;
  pieces?: number;
  pages?: number;
  cost?: number;
  error?: string;
  waitingTasks: number;
}
