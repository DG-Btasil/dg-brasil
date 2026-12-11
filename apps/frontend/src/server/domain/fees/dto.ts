import type { FeeEntryKind, FeeEntryStatus, FeeSide, FeeType } from "./schemas";

/** Um lançamento do extrato (093). Valores em reais (número). */
export interface FeeEntryDTO {
  id: string;
  kind: FeeEntryKind;
  feeType?: FeeType;
  inSplit: boolean;
  /** ENTRY: quem recebeu. TRANSFER: quem mandou. */
  side: FeeSide;
  amount: number;
  occurredOn: string;
  notes?: string;
  status: FeeEntryStatus;
  proofDocumentId?: string;
  proofTitle?: string;
  createdByName?: string;
  createdAt: string;
  decidedByName?: string;
  decidedAt?: string;
  contestReason?: string;
  cancelledByName?: string;
  cancelledAt?: string;
  cancellationReason?: string;
}

/** Somas do extrato (aguardando + confirmado). balance > 0: o escritório deve ao parceiro. */
export interface FeeTotalsDTO {
  contractual: number;
  succumbency: number;
  other: number;
  received: number;
  splitTotal: number;
  ownerDue: number;
  partnerDue: number;
  ownerHolds: number;
  partnerHolds: number;
  ownerSent: number;
  partnerSent: number;
  transfers: number;
  balance: number;
  pending: number;
  contested: number;
}

export interface ProcessFeesDTO {
  processId: string;
  legalCaseId: string;
  status: string;
  viewerSide: FeeSide;
  partnership?: { partnerOrganizationId: string; partnerName: string; partnerPercentage: number; ownerPercentage: number };
  terms: {
    caseValue?: number;
    finalValue?: number;
    baseValue?: number;
    contractualPercentage: number;
    succumbencyPercentage: number;
    contractualExpected?: number;
    succumbencyExpected?: number;
  };
  totals: FeeTotalsDTO;
  entries: FeeEntryDTO[];
  archiveConfirmation?: { documentId: string; title: string; createdAt: string };
  finalized?: { at: string; byName?: string };
}

export interface FeeListItemDTO extends FeeEntryDTO {
  processId: string;
  legalCaseId: string;
  cnjNumber?: string;
  processTitle?: string;
  clientName?: string;
  partnerName?: string;
}

export interface FeeListDTO {
  items: FeeListItemDTO[];
  total: number;
  page: number;
  pageSize: number;
  viewerSide: FeeSide;
  /** Totais do recorte filtrado, sem os cancelados (096). */
  sums: { entriesTotal: number; confirmedTotal: number; transfersTotal: number };
  /** Parceiros com lançamento: opções do filtro (só para o escritório). */
  partners: { id: string; name: string }[];
}

/** Processo onde quem chama pode lançar (busca da aba Lançamentos, 096). */
export interface FeeProcessOptionDTO {
  id: string;
  title: string;
  clientName?: string;
  cnjNumber?: string;
  partnerName?: string;
  hasPartnership: boolean;
  finalized: boolean;
}

export interface FeeSummaryDTO {
  viewerSide: FeeSide;
  received: number;
  contractual: number;
  succumbency: number;
  other: number;
  myShare: number;
  awaitingMe: number;
  awaitingOther: number;
  contested: number;
  entries: number;
  iOwe: number;
  owedToMe: number;
  processesOpen: number;
  monthly: { month: string; amount: number }[];
}

export interface FinalizeResultDTO {
  finalized: boolean;
  warnings: string[];
}

/** Uma linha do painel por parceiro (094). `partnerOrganizationId` ausente: processos sem parceiro. */
export interface FeeDashboardPartnerDTO {
  partnerOrganizationId?: string;
  name?: string;
  processCount: number;
  caseValueTotal: number;
  expectedTotal: number;
  receivedTotal: number;
}

/** Painel do Financeiro do escritório (094): somado no banco, só ADMIN. */
export interface FeeDashboardDTO {
  processCount: number;
  caseValueCount: number;
  caseValueTotal: number;
  contractualExpected: number;
  succumbencyExpected: number;
  expectedTotal: number;
  expectedOwner: number;
  expectedPartner: number;
  receivedTotal: number;
  receivedOwner: number;
  receivedPartner: number;
  openTotal: number;
  processesWithEntries: number;
  /** Situação atual (só o filtro de parceiro). */
  iOwe: number;
  owedToMe: number;
  processesOpen: number;
  awaitingMe: number;
  awaitingOther: number;
  contested: number;
  byPartner: FeeDashboardPartnerDTO[];
  byType: { feeType: FeeType; expected: number; received: number }[];
  monthly: { month: string; contractual: number; succumbency: number; other: number }[];
  /** Opções dos filtros (095). */
  options: { years: number[]; partners: { id: string; name: string }[]; hasWithoutPartner: boolean };
}
