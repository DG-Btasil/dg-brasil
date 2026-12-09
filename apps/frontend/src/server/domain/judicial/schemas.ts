import { z } from "zod";
import { DECISION_TOPICS } from "./dto";
import { zUuid } from "@/server/core/validation";

/** Entradas da integração judicial (043). O banco revalida papel, escopo e formato. */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida.");
const uf = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Selecione a UF.");

export const saveMonitorSchema = z.object({
  oabNumber: z.string().trim().min(1, "Informe o número da OAB.").max(20),
  oabState: uf,
  lawyerName: z.string().trim().max(200).optional(),
  organizationId: zUuid().optional(),
  responsibleUserId: zUuid().optional(),
});

export const monitorActiveSchema = z.object({ id: zUuid(), active: z.boolean() });

export const coverageSchema = z.object({
  oabNumber: z.string().trim().min(1).max(20),
  oabState: uf,
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const settingsSchema = z.object({
  djenEnabled: z.boolean().optional(),
  datajudEnabled: z.boolean().optional(),
  lookbackDays: z.number().int().min(1).max(7).optional(),
  deadlineAgentId: zUuid().nullable().optional(),
  deadlineAutoApply: z.boolean().optional(),
  deadlineAutoTask: z.boolean().optional(),
  agentTimeoutHours: z.number().int().min(1, "De 1 a 72 horas.").max(72, "De 1 a 72 horas.").optional(),
});

/** Valor da causa automático (083): agente que lê a petição inicial e a rodada automática. */
export const caseValueSettingsSchema = z.object({
  agentId: zUuid().nullable().optional(),
  autoLookup: z.boolean().optional(),
});

export const calendarDaySchema = z.object({
  court: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,15}$/, "Sigla do tribunal inválida (ex.: TJSP).").optional().or(z.literal("")),
  day: isoDate,
  kind: z.enum(["HOLIDAY", "SUSPENSION"]),
  description: z.string().trim().min(1, "Descreva o dia.").max(200),
});

export const idSchema = z.object({ id: zUuid() });
export const processIdSchema = z.object({ processId: zUuid() });
export const processSyncSchema = z.object({ processId: zUuid(), enabled: z.boolean() });

export const listPublicationsSchema = z.object({
  status: z.enum(["OPEN", "PENDING", "WITH_AGENT", "DONE"]).optional(),
  processId: zUuid().optional(),
  mine: z.boolean().optional(),
  /** Só as que pedem decisão do advogado (087). */
  decision: z.boolean().optional(),
  /** Na aba de decisão: pendentes (padrão), resolvidas ou todas (089). */
  decisionState: z.enum(["PENDING", "RESOLVED", "ALL"]).optional(),
  /** "OWN" = caso do escritório (sem parceiro) ou o id do parceiro (089). */
  origin: z.union([z.literal("OWN"), zUuid()]).optional(),
  /** Um assunto de decisão (sentença, liminar…), 089. */
  topic: z.enum(DECISION_TOPICS).optional(),
  /** Advogado responsável (do processo ou, sem ele, do caso), 089. */
  responsibleId: zUuid().optional(),
  /** Prazo vencendo em até 7 dias (inclui vencidos) ou sem prazo lançado (089). */
  due: z.enum(["NEXT_7_DAYS", "NONE"]).optional(),
  /** Tribunal (sigla, ex.: TJRJ), 089. */
  court: z.string().trim().regex(/^[A-Za-z0-9 .-]{2,40}$/, "Tribunal inválido.").optional(),
  /** Cliente, caso, processo, vara ou número CNJ (089). */
  search: z.string().trim().max(120).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(50).default(25),
});

/** "Resolvido, sem tarefa" (087): o que o advogado decidiu. */
export const resolveDecisionSchema = z.object({
  id: zUuid(),
  note: z.string().trim().min(1, "Escreva o que foi decidido.").max(2000, "Até 2000 caracteres."),
});

/** Assuntos que param a automação (087). Só ADMIN. */
export const decisionTopicsSchema = z.object({ topics: z.array(z.enum(DECISION_TOPICS)).max(DECISION_TOPICS.length) });

export const countDecisionsSchema = z.object({ mine: z.boolean().default(false) });

export const decideSchema = z.object({
  id: zUuid(),
  action: z.enum(["NO_DEADLINE", "REOPEN", "TAKE_OVER"]),
  notes: z.string().trim().max(2000).optional(),
});

export const DEADLINE_TYPES = ["MANIFESTATION", "REPLY", "APPEAL", "HEARING", "DOCUMENT_DELIVERY", "FILING", "INTERNAL"] as const;

export const createDeadlineSchema = z.object({
  id: zUuid(),
  title: z.string().trim().min(1, "Informe o título do prazo.").max(200),
  dueOn: isoDate,
  deadlineType: z.enum(DEADLINE_TYPES).default("MANIFESTATION"),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).default("HIGH"),
  responsibleUserId: zUuid().optional(),
  description: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const previewSchema = z.object({
  availableOn: isoDate,
  court: z.string().trim().max(15).optional(),
  businessDays: z.number().int().min(1).max(120),
});

export const syncNowSchema = z.object({ processId: zUuid().optional() });
