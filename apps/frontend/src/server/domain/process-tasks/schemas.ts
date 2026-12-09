import { z } from "zod";
import { zIsoDateTime, zOptionalText, zText, zUuid } from "@/server/core/validation";

/**
 * Tarefas do processo para os agentes (Roadmap 2.0, migration 047). A
 * situação da tarefa é do banco (acompanha a execução); daqui só saem os
 * pedidos da equipe: criar, enviar de novo, concluir (o "check") e cancelar.
 */

export const PROCESS_TASK_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;

export const listProcessTasksSchema = z.object({ processId: zUuid() });

export const createProcessTaskSchema = z.object({
  processId: zUuid(),
  title: zText(200, "Informe o título da tarefa."),
  instructions: zText(10_000, "Diga o que o agente precisa fazer."),
  /** Vazio = o orquestrador escolhe quem faz. */
  agentId: zUuid().optional(),
  dueAt: zIsoDateTime().optional(),
  priority: z.enum(PROCESS_TASK_PRIORITIES).default("NORMAL"),
  /** false = só registra (fica aberta); true = já vai para a fila. */
  send: z.boolean().default(true),
  /** Publicação de onde a tarefa saiu (087): tem de ser do mesmo processo. */
  sourcePublicationId: zUuid().optional(),
});
export type CreateProcessTaskInput = z.infer<typeof createProcessTaskSchema>;

/** Situações da lista geral; "OPEN_ALL" = tudo que ainda não terminou. */
export const TASK_LIST_STATUSES = ["OPEN_ALL", "OPEN", "QUEUED", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELLED"] as const;

/** Tarefas de todos os processos (aba Tarefas em Publicações, 087). */
export const listAllProcessTasksSchema = z.object({
  status: z.array(z.enum(TASK_LIST_STATUSES)).max(TASK_LIST_STATUSES.length).optional(),
  agentId: zUuid().optional(),
  processId: zUuid().optional(),
  /** "OWN" = caso do escritório (sem parceiro) ou o id do parceiro (089). */
  origin: z.union([z.literal("OWN"), zUuid()]).optional(),
  mine: z.boolean().optional(),
  /** Só as que esperam decisão do advogado. */
  decision: z.boolean().optional(),
  search: z.string().trim().max(120).optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(50).default(25),
});
export type ListAllProcessTasksInput = z.infer<typeof listAllProcessTasksSchema>;

export const sendProcessTaskSchema = z.object({ taskId: zUuid(), note: zOptionalText(2000) });
export const completeProcessTaskSchema = z.object({ taskId: zUuid(), note: zOptionalText(2000) });
export const cancelProcessTaskSchema = z.object({ taskId: zUuid(), reason: zText(1000, "Informe o motivo do cancelamento.") });
export const saveTaskSettingsSchema = z.object({ orchestratorAgentId: zUuid().nullable() });
/** Caso novo e análise aprovada vão ao orquestrador (081). */
export const saveCaseOrchestrationSchema = z.object({ enabled: z.boolean() });
