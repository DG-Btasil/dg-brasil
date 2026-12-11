import { z } from "zod";
import { zIsoDate, zMoney, zPercentage, zPositiveMoney, zText, zUuid } from "@/server/core/validation";

/**
 * Lançamentos de honorários do processo (093). Daqui só sai a entrada; o banco
 * confere de novo quem lança, quem confirma, o processo finalizado e o acerto.
 */

export const FEE_ENTRY_KINDS = ["ENTRY", "TRANSFER"] as const;
export type FeeEntryKind = (typeof FEE_ENTRY_KINDS)[number];

export const FEE_TYPES = ["CONTRACTUAL", "SUCCUMBENCY", "OTHER"] as const;
export type FeeType = (typeof FEE_TYPES)[number];

export const FEE_ENTRY_STATUSES = ["PENDING", "CONFIRMED", "CONTESTED", "CANCELLED"] as const;
export type FeeEntryStatus = (typeof FEE_ENTRY_STATUSES)[number];

export type FeeSide = "OWNER" | "PARTNER";

export const processIdSchema = z.object({ processId: zUuid() });

export const saveTermsSchema = z.object({
  processId: zUuid(),
  finalValue: zMoney().nullable(),
  contractualPercentage: zPercentage().nullable(),
});
export type SaveTermsInput = z.infer<typeof saveTermsSchema>;

export const setSplitSchema = z.object({
  processId: zUuid(),
  partnerPercentage: zPercentage(),
  reason: zText(500, "Diga o motivo da mudança."),
});
export type SetSplitInput = z.infer<typeof setSplitSchema>;

const entryFields = {
  kind: z.enum(FEE_ENTRY_KINDS),
  feeType: z.enum(FEE_TYPES).optional(),
  inSplit: z.boolean().optional(),
  amount: zPositiveMoney(),
  occurredOn: zIsoDate(),
  notes: z.string().trim().max(2000, "Máximo de 2000 caracteres.").optional(),
  proofDocumentId: zUuid().optional(),
};

const needsType = (v: { kind: FeeEntryKind; feeType?: FeeType }, ctx: z.RefinementCtx) => {
  if (v.kind === "ENTRY" && !v.feeType) ctx.addIssue({ code: "custom", path: ["feeType"], message: "Escolha o tipo de honorário." });
};

export const createEntrySchema = z.object({ processId: zUuid(), idempotencyKey: zUuid(), ...entryFields }).superRefine(needsType);
export type CreateEntryInput = z.infer<typeof createEntrySchema>;

export const updateEntrySchema = z.object({ entryId: zUuid(), ...entryFields }).superRefine(needsType);
export type UpdateEntryInput = z.infer<typeof updateEntrySchema>;

export const decideEntrySchema = z
  .object({ entryId: zUuid(), confirm: z.boolean(), reason: z.string().trim().max(2000, "Máximo de 2000 caracteres.").optional() })
  .superRefine((v, ctx) => {
    if (!v.confirm && !v.reason) ctx.addIssue({ code: "custom", path: ["reason"], message: "Diga o motivo da contestação." });
  });
export type DecideEntryInput = z.infer<typeof decideEntrySchema>;

export const cancelEntrySchema = z.object({ entryId: zUuid(), reason: zText(2000, "Diga o motivo do cancelamento.") });
export type CancelEntryInput = z.infer<typeof cancelEntrySchema>;

export const finalizeSchema = z.object({ processId: zUuid(), confirmWarnings: z.boolean().default(false) });
export type FinalizeInput = z.infer<typeof finalizeSchema>;

export const reopenSchema = z.object({ processId: zUuid(), reason: zText(2000, "Diga o motivo da reabertura.") });
export type ReopenInput = z.infer<typeof reopenSchema>;

export const listEntriesSchema = z.object({
  status: z.enum(FEE_ENTRY_STATUSES).optional(),
  awaitingMe: z.boolean().optional(),
  kind: z.enum(FEE_ENTRY_KINDS).optional(),
  feeType: z.enum(FEE_TYPES).optional(),
  processId: zUuid().optional(),
  from: zIsoDate().optional(),
  to: zIsoDate().optional(),
  search: z.string().trim().max(200).optional(),
  /** Quem recebeu (entrada) ou enviou (repasse). */
  side: z.enum(["OWNER", "PARTNER"]).optional(),
  /** Só para o escritório: um parceiro ou os processos sem parceiro. */
  partnerId: zUuid().optional(),
  withoutPartner: z.boolean().optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(200).default(25),
});
export type ListEntriesInput = z.infer<typeof listEntriesSchema>;

export const summarySchema = z.object({ from: zIsoDate().optional(), to: zIsoDate().optional() });
export type SummaryInput = z.infer<typeof summarySchema>;

/** Valor do filtro de parceiro para os processos sem parceiro (só o escritório). */
export const WITHOUT_PARTNER = "sem-parceiro";

/** Filtros do painel do Financeiro (095): ano, mês (só com ano) e parceiro. */
export const dashboardSchema = z.object({
  year: z.number().int().min(2000).max(2100).optional(),
  month: z.number().int().min(1).max(12).optional(),
  partner: z.union([zUuid(), z.literal(WITHOUT_PARTNER)]).optional(),
});
export type DashboardInput = z.infer<typeof dashboardSchema>;

/** Ano/mês → período (primeiro e último dia). Mês sem ano não filtra. */
export function dashboardPeriod(f: Pick<DashboardInput, "year" | "month">): { from: string | null; to: string | null } {
  if (!f.year) return { from: null, to: null };
  if (!f.month) return { from: `${f.year}-01-01`, to: `${f.year}-12-31` };
  const mm = String(f.month).padStart(2, "0");
  const last = new Date(Date.UTC(f.year, f.month, 0)).getUTCDate();
  return { from: `${f.year}-${mm}-01`, to: `${f.year}-${mm}-${String(last).padStart(2, "0")}` };
}

/** Busca de processo para lançar (aba Lançamentos, 096). */
export const searchProcessesSchema = z.object({ q: z.string().trim().max(200).optional() });
export type SearchProcessesInput = z.infer<typeof searchProcessesSchema>;
