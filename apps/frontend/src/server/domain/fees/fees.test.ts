import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { AppSession } from "@/lib/auth/types";
import { createServiceContext } from "@/server/core/context";
import { DomainError } from "@/server/core/errors";
import { createEntrySchema, decideEntrySchema, finalizeSchema, listEntriesSchema } from "./schemas";
import * as service from "./service";

vi.mock("server-only", () => ({}));

/**
 * Lançamentos de honorários (093): a porta do service e a tradução para o
 * banco, com o db.rpc simulado. As regras de verdade (quem lança, quem decide,
 * acerto, finalização) são conferidas no banco em supabase/tests/verificar.mjs.
 */

const USER = "99999999-9999-4999-8999-999999999999";
const ORG = "11111111-1111-4111-8111-111111111111";
const PROCESS = "55555555-5555-4555-8555-555555555555";
const ENTRY = "44444444-4444-4444-8444-444444444444";
const KEY = "77777777-7777-4777-8777-777777777777";

function ctxOf(role: AppSession["role"], rpc = vi.fn<(fn: string, args: unknown) => Promise<{ data: unknown; error: unknown }>>(async () => ({ data: null, error: null }))) {
  const ctx = createServiceContext({
    db: { rpc } as unknown as SupabaseClient,
    requestId: "88888888-8888-4888-8888-888888888888",
    session: { userId: USER, organizationId: ORG, role, surface: role.startsWith("PARTNER") ? "PARTNER" : "INTERNAL" } as AppSession,
  });
  return { ctx, rpc };
}

async function failure(run: Promise<unknown>): Promise<DomainError> {
  try {
    await run;
  } catch (e) {
    if (e instanceof DomainError) return e;
    throw e;
  }
  throw new Error("esperava falhar");
}

describe("schemas", () => {
  const base = { processId: PROCESS, idempotencyKey: KEY, amount: 1000, occurredOn: "2026-12-01" };

  it("entrada exige o tipo de honorário; repasse não", () => {
    expect(createEntrySchema.safeParse({ ...base, kind: "ENTRY" }).success).toBe(false);
    expect(createEntrySchema.safeParse({ ...base, kind: "ENTRY", feeType: "CONTRACTUAL" }).success).toBe(true);
    expect(createEntrySchema.safeParse({ ...base, kind: "TRANSFER" }).success).toBe(true);
  });

  it("valor precisa ser positivo", () => {
    expect(createEntrySchema.safeParse({ ...base, kind: "TRANSFER", amount: 0 }).success).toBe(false);
  });

  it("contestar exige motivo; confirmar não", () => {
    expect(decideEntrySchema.safeParse({ entryId: ENTRY, confirm: false }).success).toBe(false);
    expect(decideEntrySchema.safeParse({ entryId: ENTRY, confirm: false, reason: "Valor errado" }).success).toBe(true);
    expect(decideEntrySchema.safeParse({ entryId: ENTRY, confirm: true }).success).toBe(true);
  });

  it("finalizar sem confirmar os avisos por padrão; lista com página padrão", () => {
    expect(finalizeSchema.parse({ processId: PROCESS }).confirmWarnings).toBe(false);
    expect(listEntriesSchema.parse({})).toMatchObject({ page: 1, pageSize: 25 });
  });
});

describe("quem passa pela porta", () => {
  it("advogado e assistente do escritório não lidam com honorários", async () => {
    for (const role of ["LAWYER", "ASSISTANT"] as const) {
      const { ctx, rpc } = ctxOf(role);
      expect((await failure(service.getProcessFees(ctx, PROCESS))).code).toBe("FORBIDDEN");
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("usuário comum do parceiro também não", async () => {
    const { ctx } = ctxOf("PARTNER_USER");
    expect((await failure(service.listEntries(ctx, listEntriesSchema.parse({})))).code).toBe("FORBIDDEN");
  });

  it("administrador do parceiro lança, mas não finaliza nem muda a divisão", async () => {
    const { ctx, rpc } = ctxOf("PARTNER_ADMIN");
    rpc.mockResolvedValueOnce({ data: ENTRY, error: null });
    await expect(service.createEntry(ctx, { processId: PROCESS, idempotencyKey: KEY, kind: "TRANSFER", amount: 10, occurredOn: "2026-12-01" })).resolves.toEqual({ id: ENTRY });
    expect((await failure(service.finalize(ctx, { processId: PROCESS, confirmWarnings: true }))).code).toBe("FORBIDDEN");
    expect((await failure(service.setSplit(ctx, { processId: PROCESS, partnerPercentage: 60, reason: "x" }))).code).toBe("FORBIDDEN");
  });
});

describe("tradução para o banco", () => {
  it("lançamento: valor com 2 casas, Outros entra na divisão por padrão, repasse sem tipo", async () => {
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValue({ data: ENTRY, error: null });
    await service.createEntry(ctx, { processId: PROCESS, idempotencyKey: KEY, kind: "ENTRY", feeType: "OTHER", amount: 1500.5, occurredOn: "2026-12-01" });
    expect(rpc).toHaveBeenLastCalledWith("create_process_fee_entry", {
      p_process_id: PROCESS,
      p_idempotency_key: KEY,
      p_data: { kind: "ENTRY", fee_type: "OTHER", in_split: true, amount: "1500.50", occurred_on: "2026-12-01", notes: null, proof_document_id: null },
    });
    await service.createEntry(ctx, { processId: PROCESS, idempotencyKey: KEY, kind: "ENTRY", feeType: "OTHER", inSplit: false, amount: 10, occurredOn: "2026-12-01" });
    expect((rpc.mock.lastCall?.[1] as { p_data: { in_split: boolean } }).p_data.in_split).toBe(false);
    await service.createEntry(ctx, { processId: PROCESS, idempotencyKey: KEY, kind: "TRANSFER", feeType: "CONTRACTUAL", inSplit: false, amount: 10, occurredOn: "2026-12-01" });
    expect((rpc.mock.lastCall?.[1] as { p_data: object }).p_data).toMatchObject({ fee_type: null, in_split: true });
  });

  it("processo: totais viram número e campos ausentes ficam em zero", async () => {
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValueOnce({
      data: {
        process_id: PROCESS,
        viewer_side: "OWNER",
        terms: { contractual_percentage: null, succumbency_percentage: "10" },
        totals: { received: "3000.00", balance: "1500" },
        entries: [{ id: ENTRY, amount: "3000.00", kind: "ENTRY", in_split: null }],
      },
      error: null,
    });
    const r = await service.getProcessFees(ctx, PROCESS);
    expect(r.terms.contractualPercentage).toBe(30);
    expect(r.terms.succumbencyPercentage).toBe(10);
    expect(r.totals).toMatchObject({ received: 3000, balance: 1500, transfers: 0, pending: 0 });
    expect(r.entries[0]).toMatchObject({ amount: 3000, inSplit: true });
  });

  it("finalizar devolve os avisos quando o banco pede confirmação", async () => {
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValueOnce({ data: { finalized: false, warnings: ["Há entradas e nenhum repasse."] }, error: null });
    await expect(service.finalize(ctx, { processId: PROCESS, confirmWarnings: false })).resolves.toEqual({
      finalized: false,
      warnings: ["Há entradas e nenhum repasse."],
    });
    expect(rpc).toHaveBeenCalledWith("finalize_process_fees", { p_process_id: PROCESS, p_confirm_warnings: false });
  });

  it("lista: filtros em snake_case e deslocamento pela página", async () => {
    const { ctx, rpc } = ctxOf("PARTNER_ADMIN");
    rpc.mockResolvedValueOnce({ data: { total: "41", items: [{ id: ENTRY, amount: "10" }], viewer_side: "PARTNER" }, error: null });
    const r = await service.listEntries(ctx, listEntriesSchema.parse({ awaitingMe: true, kind: "ENTRY", page: 2, pageSize: 20 }));
    expect(rpc).toHaveBeenCalledWith("list_process_fee_entries", {
      p_filters: { status: null, awaiting_me: true, kind: "ENTRY", fee_type: null, process_id: null, from: null, to: null, search: null, side: null, partner_id: null, without_partner: false },
      p_limit: 20,
      p_offset: 20,
    });
    expect(r).toMatchObject({ total: 41, page: 2, pageSize: 20, viewerSide: "PARTNER" });
    expect(r.items[0].amount).toBe(10);
    expect(r.sums).toEqual({ entriesTotal: 0, confirmedTotal: 0, transfersTotal: 0 });
    expect(r.partners).toEqual([]);
  });

  it("lista (096): lado, parceiro e totais do recorte", async () => {
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValueOnce({
      data: { total: 2, items: [], viewer_side: "OWNER", sums: { entries_total: "1500.50", confirmed_total: "1000", transfers_total: "250" }, partners: [{ id: ORG, name: "Almeida" }] },
      error: null,
    });
    const r = await service.listEntries(ctx, listEntriesSchema.parse({ side: "PARTNER", partnerId: ORG }));
    expect((rpc.mock.lastCall?.[1] as { p_filters: object }).p_filters).toMatchObject({ side: "PARTNER", partner_id: ORG, without_partner: false });
    expect(r.sums).toEqual({ entriesTotal: 1500.5, confirmedTotal: 1000, transfersTotal: 250 });
    expect(r.partners).toEqual([{ id: ORG, name: "Almeida" }]);
  });

  it("busca de processo para lançar: o parceiro também pode; campos faltando viram padrão", async () => {
    const { ctx, rpc } = ctxOf("PARTNER_ADMIN");
    rpc.mockResolvedValueOnce({ data: [{ id: PROCESS, title: "Cliente x Banco", has_partnership: true, finalized: false }, { id: ENTRY }], error: null });
    const r = await service.searchProcesses(ctx, { q: " banco " });
    expect(rpc).toHaveBeenCalledWith("search_fee_processes", { p_query: "banco", p_limit: 10 });
    expect(r).toEqual([
      { id: PROCESS, title: "Cliente x Banco", clientName: undefined, cnjNumber: undefined, partnerName: undefined, hasPartnership: true, finalized: false },
      { id: ENTRY, title: "Processo sem título", clientName: undefined, cnjNumber: undefined, partnerName: undefined, hasPartnership: false, finalized: false },
    ]);
    const lawyer = ctxOf("LAWYER");
    expect((await failure(service.searchProcesses(lawyer.ctx, {}))).code).toBe("FORBIDDEN");
  });

  it("painel (094): só o escritório; números do banco viram número e listas faltando viram vazias", async () => {
    const partner = ctxOf("PARTNER_ADMIN");
    expect((await failure(service.getDashboard(partner.ctx))).code).toBe("FORBIDDEN");
    expect(partner.rpc).not.toHaveBeenCalled();
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValueOnce({
      data: {
        process_count: 2,
        case_value_total: "150000.00",
        expected_total: "60000.00",
        by_partner: [{ partner_organization_id: ORG, name: "Almeida", process_count: 1, case_value_total: "100000.00", expected_total: "40000", received_total: "0" }, { process_count: 1, case_value_total: "50000" }],
        by_type: [{ fee_type: "CONTRACTUAL", expected: "45000", received: "0.00" }],
      },
      error: null,
    });
    const d = await service.getDashboard(ctx);
    expect(rpc).toHaveBeenCalledWith("fee_dashboard", { p_from: null, p_to: null, p_partner: null, p_without_partner: false });
    expect(d).toMatchObject({ processCount: 2, caseValueTotal: 150_000, expectedTotal: 60_000, receivedTotal: 0, monthly: [] });
    expect(d.byPartner[0]).toEqual({ partnerOrganizationId: ORG, name: "Almeida", processCount: 1, caseValueTotal: 100_000, expectedTotal: 40_000, receivedTotal: 0 });
    expect(d.byPartner[1]).toMatchObject({ partnerOrganizationId: undefined, caseValueTotal: 50_000, receivedTotal: 0 });
    expect(d.byType).toEqual([{ feeType: "CONTRACTUAL", expected: 45_000, received: 0 }]);
    expect(d.options).toEqual({ years: [], partners: [], hasWithoutPartner: false });
  });

  it("painel com filtros: mês vira período e 'sem parceiro' vira a opção do banco", async () => {
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValue({ data: {}, error: null });
    await service.getDashboard(ctx, { year: 2026, month: 3, partner: ORG });
    expect(rpc).toHaveBeenLastCalledWith("fee_dashboard", { p_from: "2026-03-01", p_to: "2026-03-31", p_partner: ORG, p_without_partner: false });
    await service.getDashboard(ctx, { partner: "sem-parceiro" });
    expect(rpc).toHaveBeenLastCalledWith("fee_dashboard", { p_from: null, p_to: null, p_partner: null, p_without_partner: true });
  });

  it("erro do banco vira erro de domínio com a mensagem dele", async () => {
    const { ctx, rpc } = ctxOf("ADMIN");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "Há lançamentos aguardando confirmação ou contestados." } });
    const e = await failure(service.finalize(ctx, { processId: PROCESS, confirmWarnings: true }));
    expect(e.message).toContain("aguardando confirmação");
  });
});
