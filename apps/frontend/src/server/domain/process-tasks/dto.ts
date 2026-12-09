import type { ID, ISODateTime } from "@/types";

export const PROCESS_TASK_STATUSES = ["OPEN", "QUEUED", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELLED"] as const;
export type ProcessTaskStatus = (typeof PROCESS_TASK_STATUSES)[number];
export type ProcessTaskPriority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

/** Tarefa do processo para os agentes, como a equipe interna vê. */
export interface ProcessTaskDTO {
  id: ID;
  processId: ID;
  legalCaseId: ID;
  title: string;
  instructions: string;
  status: ProcessTaskStatus;
  priority: ProcessTaskPriority;
  agentId?: ID;
  agentRunId?: ID;
  attempts: number;
  dueAt?: ISODateTime;
  lastError?: string;
  createdBy?: ID;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  completedBy?: ID;
  completedAt?: ISODateTime;
  completionNote?: string;
  cancelledAt?: ISODateTime;
  cancelReason?: string;
}

/** Tarefa na lista geral (087): com o processo, o caso, o cliente e a publicação de origem. */
export interface ProcessTaskListItemDTO extends ProcessTaskDTO {
  agentName?: string;
  processTitle?: string;
  cnjNumber?: string;
  caseTitle?: string;
  clientName?: string;
  responsibleUserId?: ID;
  /** Parceiro do caso (o parceiro ou, sem ele, a origem quando é parceiro), 089. Vazio = escritório. */
  partnerOrganizationId?: ID;
  sourceDeadlineId?: ID;
  sourcePublicationId?: ID;
  /** Assuntos da publicação de origem que pedem decisão do advogado (sentença, liminar…). */
  decisionTopics?: string[];
}

export interface ProcessTaskPageDTO {
  total: number;
  page: number;
  pageSize: number;
  items: ProcessTaskListItemDTO[];
}

export interface TaskAgentDTO {
  id: ID;
  name: string;
  purpose?: string;
  isOrchestrator: boolean;
}
