import type { ISODate, ISODateTime } from "@/types";

/** Integração judicial (043): DJEN, DataJud, publicações e prazos. */

export interface JudicialMonitorDTO {
  id: string;
  oabNumber: string;
  oabState: string;
  lawyerName?: string;
  active: boolean;
  responsibleUserId?: string;
  organizationId: string;
  organizationName?: string;
  organizationType?: "OWNER" | "PARTNER";
  createdAt: ISODateTime;
  lastAttemptAt?: ISODateTime;
  lastSuccessAt?: ISODateTime;
  lastError?: string;
  lastFound?: number;
  /** Das publicações da última busca, quantas são de processos do DG Brasil (das outras, nada é guardado). */
  lastMatched?: number;
}

export interface JudicialRunDTO {
  id: string;
  trigger: "CRON" | "MANUAL";
  scope: "ALL" | "DATAJUD" | "PROCESS";
  status: "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED";
  startedAt: ISODateTime;
  finishedAt?: ISODateTime;
  stats: Record<string, number>;
  error?: string;
}

export interface CourtCalendarDayDTO {
  id: string;
  court?: string;
  day: ISODate;
  kind: "HOLIDAY" | "SUSPENSION";
  description: string;
}

/** Estado da captura do DJEN no dia (062). */
export interface JudicialCaptureDTO {
  /** Dia de conferir: dia útil, depois das 08:00 de Brasília, com o DJEN ligado e OAB ativa. */
  applies: boolean;
  /** Há OAB sem busca concluída hoje (desde as 05:00). */
  late: boolean;
  reason?: "NOT_RUN" | "OAB_FAILED";
  title?: string;
  message?: string;
  oabsTotal: number;
  oabsPending: number;
  lastSuccessAt?: ISODateTime;
  /** O agendador do sistema não consegue chamar a busca em lotes (texto técnico, para quem cuida do sistema). */
  configProblem?: string;
  checkedAt: ISODateTime;
}

export interface JudicialCaptureAlertDTO extends JudicialCaptureDTO {
  canManage: boolean;
}

export interface JudicialOverviewDTO {
  canManage: boolean;
  settings: {
    djenEnabled: boolean;
    datajudEnabled: boolean;
    lookbackDays: number;
    deadlineAgentId?: string;
    deadlineAgentName?: string;
    /** Prazo do agente entra direto na agenda, sem Revisões (059). Ausente em banco anterior à 059. */
    deadlineAutoApply?: boolean;
    /** Prazo do agente vira tarefa do processo para o orquestrador (061). Ausente em banco anterior à 061. */
    deadlineAutoTask?: boolean;
    /** Horas que a publicação espera o agente antes de voltar para a equipe (062). Ausente em banco anterior à 062. */
    agentTimeoutHours?: number;
    updatedAt: ISODateTime;
  };
  monitors: JudicialMonitorDTO[];
  /** As 10 últimas rodadas (de qualquer tipo). */
  runs: JudicialRunDTO[];
  /** A última busca completa (publicações e andamentos), mesmo fora das 10 últimas (062). */
  lastFullRun?: Pick<JudicialRunDTO, "id" | "trigger" | "status" | "startedAt" | "finishedAt">;
  /** Estado da captura do dia (062). Ausente em banco anterior à 062. */
  capture?: JudicialCaptureDTO;
  processes: {
    tracked: number;
    paused: number;
    neverSynced: number;
    /** Acompanhados com erro na última leitura. Desde a 075, sem os que ainda não aparecem no DataJud. */
    withError: number;
    /** Acompanhados lidos com sucesso nas últimas 24 h (074). Ausente em banco anterior à 074. */
    syncedLast24h?: number;
    /** Acompanhados que ainda não aparecem no DataJud (075; a cópia pública atrasa semanas). Ausente em banco anterior à 075. */
    notInDatajud?: number;
  };
  publications: { pending: number; withAgent: number; doneLast30Days: number };
  agents: { id: string; name: string }[];
  calendar: CourtCalendarDayDTO[];
}

/** Valor da causa automático (083), em DG Brasil → Integrações. */
export interface CaseValueSettingsDTO {
  /** Agente que lê o valor na petição inicial. Ausente: só o DJEN preenche. */
  agentId?: string;
  /** Processo sem valor vira trabalho sozinho (no máximo 3 abertos). Desligado: só o botão da ficha. */
  autoLookup: boolean;
  canManage: boolean;
  /** Processos com CNJ, não encerrados nem arquivados. */
  processes: {
    withCnj: number;
    fromDjen: number;
    fromAgent: number;
    manual: number;
    searching: number;
    /** Sem valor e com o aviso "não foi possível obter". */
    notFound: number;
    /** Sem valor e ainda não procurados pelo agente. */
    waiting: number;
  };
}

export interface MyJudicialMonitorsDTO {
  canManage: boolean;
  monitors: JudicialMonitorDTO[];
  lastRunAt?: ISODateTime;
}

export interface CoverageDayDTO {
  day: ISODate;
  checked: boolean;
  settled: boolean;
  found?: number;
  lastOkAt?: ISODateTime;
  lastError?: string;
}

export type TriageStatus = "PENDING" | "WITH_AGENT" | "DONE";

/** Tipo do ato normalizado (087). */
export type ActKind = "SENTENCE" | "JUDGMENT" | "DECISION" | "ORDER" | "CLERICAL" | "EDICT" | "OTHER";

/** Assuntos que param a automação e pedem decisão do advogado (087, decisão da advogada em 09/12/2026). */
export const DECISION_TOPICS = ["SENTENCE", "JUDGMENT", "INJUNCTION", "LEGAL_AID", "DISMISSAL", "JURISDICTION", "AMENDMENT", "EXPERT"] as const;
export type DecisionTopic = (typeof DECISION_TOPICS)[number];
export const DECISION_TOPIC_LABEL: Record<DecisionTopic, string> = {
  SENTENCE: "Sentença",
  JUDGMENT: "Acórdão",
  INJUNCTION: "Liminar ou tutela",
  LEGAL_AID: "Gratuidade de justiça",
  DISMISSAL: "Extinção",
  JURISDICTION: "Incompetência",
  AMENDMENT: "Emenda",
  EXPERT: "Perícia",
};
export const ACT_KIND_LABEL: Record<ActKind, string> = {
  SENTENCE: "Sentença",
  JUDGMENT: "Acórdão",
  DECISION: "Decisão",
  ORDER: "Despacho",
  CLERICAL: "Ato ordinatório",
  EDICT: "Edital",
  OTHER: "Outro",
};

export interface JudicialPublicationDTO {
  id: string;
  externalId: string;
  legalProcessId: string;
  cnjNumber: string;
  processTitle?: string;
  legalCaseId: string;
  caseTitle?: string;
  clientName?: string;
  responsibleUserId?: string;
  /** Origem e parceiro do caso (089): para o filtro e a etiqueta "Parceiro: …". */
  originOrganizationId?: string;
  partnerOrganizationId?: string;
  court?: string;
  organ?: string;
  communicationType?: string;
  /** Tipo do ato como veio do DJEN ("Sentença", "Decisão", "Despacho"…), 087. */
  documentType?: string;
  /** Tipo normalizado (087). */
  actKind?: ActKind;
  /** Assuntos que pedem decisão do advogado, achados no tipo e no texto (087). */
  decisionTopics?: DecisionTopic[];
  /** Pede decisão do advogado agora (assunto da lista em vigor, não cancelada). */
  decisionNeeded?: boolean;
  decisionResolvedAt?: ISODateTime;
  decisionResolvedBy?: string;
  decisionNote?: string;
  /** Tarefas para os agentes que saíram desta publicação (087). */
  tasks?: { id: string; title: string; status: string }[];
  className?: string;
  availableOn: ISODate;
  foundBy: string[];
  excerpt: string;
  content?: string;
  link?: string;
  certificateUrl?: string;
  cancelledAt?: ISODateTime;
  cancelReason?: string;
  triageStatus: TriageStatus;
  triageOutcome?: "DEADLINE" | "NO_DEADLINE";
  triageNotes?: string;
  triagedBy?: string;
  triagedAt?: ISODateTime;
  /** dueOn: data local do vencimento (Brasília), 062. */
  deadline?: { id: string; title: string; dueAt: ISODateTime; dueOn?: ISODate; status: string };
  agentRunId?: string;
  agentRunStatus?: string;
  /** Desde quando a publicação está com o agente (062). */
  agentRequestedAt?: ISODateTime;
  agentError?: string;
  pendingReviewId?: string;
  capturedAt: ISODateTime;
}

/** Decisões pendentes por origem (089): "OWN" = escritório; senão, o id do parceiro. */
export interface DecisionOriginCountDTO {
  origin: string;
  total: number;
}

/** Tribunal com publicação (opção do filtro, 089). */
export interface PublicationCourtDTO {
  court: string;
  total: number;
}

export interface DeadlineCountDTO {
  availableOn: ISODate;
  publishedOn: ISODate;
  businessDays: number;
  dueOn: ISODate;
  skipped: { day: ISODate; reason: string }[];
  court?: string;
  note: string;
}

export interface JudicialPublicationDetailDTO extends JudicialPublicationDTO {
  suggestion: DeadlineCountDTO;
  /** O agente tem como responder? (062). Ausente em banco anterior à 062. */
  agentRuntime?: { executionEnabled: boolean; executorOnline: boolean; timeoutHours: number };
}

export interface PublicationPageDTO {
  total: number;
  items: JudicialPublicationDTO[];
}

export interface ProcessJudicialStatusDTO {
  hasCnj: boolean;
  tracked: boolean;
  syncEnabled: boolean;
  lastSyncedAt?: ISODateTime;
  baselineAt?: ISODateTime;
  courtAlias?: string;
  lastError?: string;
  /** Tipo do último erro (075): NOT_FOUND é "ainda não aparece no DataJud", não falha. Só para a equipe; ausente em banco anterior à 075. */
  lastErrorKind?: "NOT_FOUND" | "TRANSIENT" | "OTHER";
  lastAttemptAt?: ISODateTime;
  canManage: boolean;
  publications?: { total: number; open: number };
}

export interface JudicialSyncNowDTO {
  busy: boolean;
  status?: "COMPLETED" | "PARTIAL" | "FAILED";
  stats?: Record<string, number>;
  errors?: string[];
}
