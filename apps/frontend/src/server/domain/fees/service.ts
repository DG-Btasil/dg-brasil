import { requireAnyPermission, type ServiceContext } from "@/server/core/context";
import { unwrap } from "@/server/core/db-errors";
import { camel } from "@/server/domain/judicial/service";
import type { FeeDashboardDTO, FeeListDTO, FeeProcessOptionDTO, FeeListItemDTO, FeeSummaryDTO, FeeTotalsDTO, FinalizeResultDTO, ProcessFeesDTO } from "./dto";
import { dashboardPeriod, WITHOUT_PARTNER } from "./schemas";
import type {
  CancelEntryInput,
  CreateEntryInput,
  DashboardInput,
  DecideEntryInput,
  FinalizeInput,
  ListEntriesInput,
  ReopenInput,
  SearchProcessesInput,
  SaveTermsInput,
  SetSplitInput,
  SummaryInput,
  UpdateEntryInput,
} from "./schemas";

/**
 * Lançamentos de honorários do processo (093). Quem recebeu lança; a outra
 * parte confirma ou contesta; o banco calcula o acerto pela divisão da
 * parceria. Só administradores dos dois lados (ADMIN do escritório e
 * PARTNER_ADMIN do parceiro do processo). O banco confere tudo de novo: aqui é
 * só a porta.
 */

const rpc = async <T>(ctx: ServiceContext, fn: string, args: Record<string, unknown>) => unwrap(await ctx.db.rpc(fn, args)) as T;

/** Os dois lados que lidam com honorários (o banco separa quem vê o quê). */
function requireFeeUser(ctx: ServiceContext) {
  requireAnyPermission(ctx, "finance.manage", "partnerPortal.finance.view");
}

/** Só o escritório principal (ADMIN). */
function requireOwnerAdmin(ctx: ServiceContext) {
  requireAnyPermission(ctx, "finance.manage");
}

const ZERO_TOTALS: FeeTotalsDTO = {
  contractual: 0,
  succumbency: 0,
  other: 0,
  received: 0,
  splitTotal: 0,
  ownerDue: 0,
  partnerDue: 0,
  ownerHolds: 0,
  partnerHolds: 0,
  ownerSent: 0,
  partnerSent: 0,
  transfers: 0,
  balance: 0,
  pending: 0,
  contested: 0,
};

/** Números do jsonb chegam como número; garante os campos ausentes. */
function toNumbers<T extends object>(base: T, v: Partial<Record<keyof T, unknown>> | undefined): T {
  const out = { ...base } as Record<string, unknown>;
  for (const k of Object.keys(base)) {
    const x = v?.[k as keyof T];
    if (x !== undefined) out[k] = Number(x);
  }
  return out as T;
}

const entryData = (v: Omit<CreateEntryInput, "processId" | "idempotencyKey"> | Omit<UpdateEntryInput, "entryId">) => ({
  kind: v.kind,
  fee_type: v.kind === "ENTRY" ? v.feeType : null,
  in_split: v.kind === "ENTRY" && v.feeType === "OTHER" ? (v.inSplit ?? true) : true,
  amount: v.amount.toFixed(2),
  occurred_on: v.occurredOn,
  notes: v.notes || null,
  proof_document_id: v.proofDocumentId ?? null,
});

export async function getProcessFees(ctx: ServiceContext, processId: string): Promise<ProcessFeesDTO> {
  requireFeeUser(ctx);
  const r = camel<ProcessFeesDTO>(await rpc(ctx, "get_process_fees", { p_process_id: processId }));
  return {
    ...r,
    terms: {
      ...r.terms,
      contractualPercentage: Number(r.terms?.contractualPercentage ?? 30),
      succumbencyPercentage: Number(r.terms?.succumbencyPercentage ?? 10),
    },
    totals: toNumbers(ZERO_TOTALS, r.totals as unknown as Record<keyof FeeTotalsDTO, unknown>),
    entries: (r.entries ?? []).map((e) => ({ ...e, amount: Number(e.amount), inSplit: e.inSplit ?? true })),
  };
}

export async function saveTerms(ctx: ServiceContext, input: SaveTermsInput): Promise<void> {
  requireOwnerAdmin(ctx);
  await rpc(ctx, "save_process_fee_terms", {
    p_process_id: input.processId,
    p_final_value: input.finalValue,
    p_contractual_percentage: input.contractualPercentage,
  });
  ctx.log.info("fees.terms_saved", { processId: input.processId });
}

export async function setSplit(ctx: ServiceContext, input: SetSplitInput): Promise<void> {
  requireOwnerAdmin(ctx);
  await rpc(ctx, "set_process_fee_split", { p_process_id: input.processId, p_partner_percentage: input.partnerPercentage, p_reason: input.reason });
  ctx.log.info("fees.split_changed", { processId: input.processId, partnerPercentage: input.partnerPercentage });
}

export async function createEntry(ctx: ServiceContext, input: CreateEntryInput): Promise<{ id: string }> {
  requireFeeUser(ctx);
  const { processId, idempotencyKey, ...data } = input;
  const id = await rpc<string>(ctx, "create_process_fee_entry", { p_process_id: processId, p_data: entryData(data), p_idempotency_key: idempotencyKey });
  ctx.log.info("fees.entry_created", { processId, entryId: id, kind: input.kind });
  return { id };
}

export async function updateEntry(ctx: ServiceContext, input: UpdateEntryInput): Promise<void> {
  requireFeeUser(ctx);
  const { entryId, ...data } = input;
  await rpc(ctx, "update_process_fee_entry", { p_entry_id: entryId, p_data: entryData(data) });
  ctx.log.info("fees.entry_updated", { entryId });
}

export async function decideEntry(ctx: ServiceContext, input: DecideEntryInput): Promise<void> {
  requireFeeUser(ctx);
  await rpc(ctx, "decide_process_fee_entry", { p_entry_id: input.entryId, p_confirm: input.confirm, p_reason: input.reason || null });
  ctx.log.info("fees.entry_decided", { entryId: input.entryId, confirm: input.confirm });
}

export async function cancelEntry(ctx: ServiceContext, input: CancelEntryInput): Promise<void> {
  requireFeeUser(ctx);
  await rpc(ctx, "cancel_process_fee_entry", { p_entry_id: input.entryId, p_reason: input.reason });
  ctx.log.info("fees.entry_cancelled", { entryId: input.entryId });
}

export async function finalize(ctx: ServiceContext, input: FinalizeInput): Promise<FinalizeResultDTO> {
  requireOwnerAdmin(ctx);
  const r = await rpc<{ finalized: boolean; warnings?: string[] }>(ctx, "finalize_process_fees", {
    p_process_id: input.processId,
    p_confirm_warnings: input.confirmWarnings,
  });
  ctx.log.info("fees.finalize", { processId: input.processId, finalized: r.finalized });
  return { finalized: r.finalized, warnings: r.warnings ?? [] };
}

export async function reopen(ctx: ServiceContext, input: ReopenInput): Promise<void> {
  requireOwnerAdmin(ctx);
  await rpc(ctx, "reopen_process_fees", { p_process_id: input.processId, p_reason: input.reason });
  ctx.log.info("fees.reopened", { processId: input.processId });
}

export async function listEntries(ctx: ServiceContext, input: ListEntriesInput): Promise<FeeListDTO> {
  requireFeeUser(ctx);
  const filters = {
    status: input.status ?? null,
    awaiting_me: input.awaitingMe ?? false,
    kind: input.kind ?? null,
    fee_type: input.feeType ?? null,
    process_id: input.processId ?? null,
    from: input.from ?? null,
    to: input.to ?? null,
    search: input.search || null,
    side: input.side ?? null,
    partner_id: input.partnerId ?? null,
    without_partner: input.withoutPartner ?? false,
  };
  const r = camel<{
    total: number;
    items?: FeeListItemDTO[];
    viewerSide: FeeListDTO["viewerSide"];
    sums?: Partial<Record<keyof FeeListDTO["sums"], unknown>>;
    partners?: { id: string; name?: string }[];
  }>(
    await rpc(ctx, "list_process_fee_entries", { p_filters: filters, p_limit: input.pageSize, p_offset: (input.page - 1) * input.pageSize }),
  );
  return {
    items: (r.items ?? []).map((e) => ({ ...e, amount: Number(e.amount), inSplit: e.inSplit ?? true })),
    total: Number(r.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
    viewerSide: r.viewerSide,
    sums: { entriesTotal: Number(r.sums?.entriesTotal ?? 0), confirmedTotal: Number(r.sums?.confirmedTotal ?? 0), transfersTotal: Number(r.sums?.transfersTotal ?? 0) },
    partners: (r.partners ?? []).map((p) => ({ id: p.id, name: p.name ?? "Parceiro" })),
  };
}

/** Processos onde quem chama pode lançar: o escritório todos, o parceiro os dele (o banco filtra). */
export async function searchProcesses(ctx: ServiceContext, input: SearchProcessesInput): Promise<FeeProcessOptionDTO[]> {
  requireFeeUser(ctx);
  const rows = camel<Partial<FeeProcessOptionDTO>[]>(await rpc(ctx, "search_fee_processes", { p_query: input.q?.trim() || null, p_limit: 10 }));
  return (rows ?? []).map((p) => ({
    id: p.id as string,
    title: p.title ?? "Processo sem título",
    clientName: p.clientName,
    cnjNumber: p.cnjNumber,
    partnerName: p.partnerName,
    hasPartnership: p.hasPartnership ?? false,
    finalized: p.finalized ?? false,
  }));
}

const ZERO_SUMMARY = {
  received: 0,
  contractual: 0,
  succumbency: 0,
  other: 0,
  myShare: 0,
  awaitingMe: 0,
  awaitingOther: 0,
  contested: 0,
  entries: 0,
  iOwe: 0,
  owedToMe: 0,
  processesOpen: 0,
};

export async function getSummary(ctx: ServiceContext, input: SummaryInput): Promise<FeeSummaryDTO> {
  requireFeeUser(ctx);
  const r = camel<Partial<FeeSummaryDTO>>(await rpc(ctx, "fee_summary", { p_from: input.from ?? null, p_to: input.to ?? null }));
  return {
    ...toNumbers(ZERO_SUMMARY, r as Record<keyof typeof ZERO_SUMMARY, unknown>),
    viewerSide: r.viewerSide ?? "OWNER",
    monthly: (r.monthly ?? []).map((m) => ({ month: m.month, amount: Number(m.amount) })),
  };
}

const ZERO_DASHBOARD = {
  processCount: 0,
  caseValueCount: 0,
  caseValueTotal: 0,
  contractualExpected: 0,
  succumbencyExpected: 0,
  expectedTotal: 0,
  expectedOwner: 0,
  expectedPartner: 0,
  receivedTotal: 0,
  receivedOwner: 0,
  receivedPartner: 0,
  openTotal: 0,
  processesWithEntries: 0,
  iOwe: 0,
  owedToMe: 0,
  processesOpen: 0,
  awaitingMe: 0,
  awaitingOther: 0,
  contested: 0,
};

/** Painel do Financeiro (094/095): só o escritório principal; filtros de ano, mês e parceiro. */
export async function getDashboard(ctx: ServiceContext, input: DashboardInput = {}): Promise<FeeDashboardDTO> {
  requireOwnerAdmin(ctx);
  const { from, to } = dashboardPeriod(input);
  const without = input.partner === WITHOUT_PARTNER;
  const r = camel<Partial<FeeDashboardDTO>>(
    await rpc(ctx, "fee_dashboard", { p_from: from, p_to: to, p_partner: input.partner && !without ? input.partner : null, p_without_partner: without }),
  );
  return {
    ...toNumbers(ZERO_DASHBOARD, r as Record<keyof typeof ZERO_DASHBOARD, unknown>),
    byPartner: (r.byPartner ?? []).map((p) => ({
      partnerOrganizationId: p.partnerOrganizationId,
      name: p.name,
      processCount: Number(p.processCount ?? 0),
      caseValueTotal: Number(p.caseValueTotal ?? 0),
      expectedTotal: Number(p.expectedTotal ?? 0),
      receivedTotal: Number(p.receivedTotal ?? 0),
    })),
    byType: (r.byType ?? []).map((t) => ({ feeType: t.feeType, expected: Number(t.expected ?? 0), received: Number(t.received ?? 0) })),
    monthly: (r.monthly ?? []).map((m) => ({ month: m.month, contractual: Number(m.contractual ?? 0), succumbency: Number(m.succumbency ?? 0), other: Number(m.other ?? 0) })),
    options: {
      years: (r.options?.years ?? []).map(Number),
      partners: (r.options?.partners ?? []).map((p) => ({ id: p.id, name: p.name ?? "Parceiro" })),
      hasWithoutPartner: r.options?.hasWithoutPartner ?? false,
    },
  };
}
