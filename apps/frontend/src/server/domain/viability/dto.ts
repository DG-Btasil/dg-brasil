import type { ID, ISODateTime } from "@/types";
import type { ClientField } from "./schemas";

/** Onde o caso está na decisão "cabe ação?" (088), para o painel do caso e de Revisões. */
export interface CaseViabilityDTO {
  legalCaseId: ID;
  /** Só caso que veio de parceiro passa por aqui. */
  partnerCase: boolean;
  status: string;
  viability?: "VIABLE" | "NOT_VIABLE";
  actions?: string;
  decidedAt?: ISODateTime;
  decidedBy?: ID;
  /** Decidido sozinho pelo dano material (106): sem pessoa. */
  automatic?: boolean;
  /** Não cabe: o detalhe interno (no automático, os valores de cada ação). */
  internalReason?: string;
  rejectionReason?: string;
  /** Há análise aprovada (o advogado já pode decidir). */
  hasApprovedAnalysis: boolean;
  /** Revisão de análise ainda em aberto: decidir aqui também a aprova. */
  openAnalysisReviewId?: ID;
  /** A lista de documentos mandada ao parceiro. */
  documentsRequest?: { id: ID; status: string; dueAt?: ISODateTime; answeredAt?: ISODateTime };
}

/** O que falta do cliente do caso (088). */
export interface ClientMissingDTO {
  clientId: ID;
  missing: ClientField[];
}

/** A pendência "Documentos para a ação" (088), como o parceiro e a equipe veem. */
export interface DocumentsRequestDTO {
  id: ID;
  legalCaseId: ID;
  status: "OPEN" | "ANSWERED" | "RESOLVED" | "CANCELLED";
  dueAt?: ISODateTime;
  submittedAt?: ISODateTime;
  clientKind?: "INDIVIDUAL" | "COMPANY";
  /** Dados do cliente pedidos na lista. */
  clientFields: ClientField[];
  documents: { key: string; label: string; files: { documentId: ID; title: string }[] }[];
  /** O que ainda falta para "Enviar ao escritório". */
  pending: { documents: string[]; clientFields: ClientField[] };
}
