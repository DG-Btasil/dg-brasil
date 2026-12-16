import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSession } from "@/lib/auth/types";
import { createServiceContext } from "@/server/core/context";
import { DomainError } from "@/server/core/errors";
import { MAX_BULK_REVIEWS, MAX_SELECT_ALL_REVIEWS } from "./bulk-rules";
import type { ReviewRow } from "./mappers";
import { listReviewAgentsSchema, listReviewPartnersSchema, listReviewSelectionSchema, listReviewsSchema } from "./schemas";
import type { BulkDecisionResultDTO, ReviewListItem } from "./dto";
import { addBatch, chunkIds, emptySelectAllResult, planSelectAll } from "@/features/reviews/select-all";
import {
  DEFAULT_REVIEW_QUERY,
  countReviewFilters,
  reviewQueryFromSearchParams,
  reviewQueryToAgentsInput,
  reviewQueryToPartnersInput,
  reviewQueryToGroupInput,
  reviewQueryToInput,
  reviewQueryToSearchParams,
  reviewGroupSelectionInput,
  reviewQueryToSelectionInput,
} from "@/features/reviews/list-query";

// "Selecionar tudo" e filtro por agente (086). O repositório é simulado: a regra testada é a do service e da tela.
vi.mock("./repository", () => ({
  listIds: vi.fn(),
  listByIds: vi.fn(),
  listAgents: vi.fn(),
  listPartners: vi.fn(),
  list: vi.fn(),
}));

const repo = await import("./repository");
const { filtersToRpc } = await vi.importActual<typeof import("./repository")>("./repository");
const { listReviewAgents, listReviewPartners, listReviewSelection, listReviews } = await import("./service");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AGENT = id(77);
const PARTNER = id(88);

const ctxOf = (role: AppSession["role"]) =>
  createServiceContext({
    db: {} as SupabaseClient,
    requestId: id(999),
    session: { userId: id(900), organizationId: id(901), role, surface: role.startsWith("PARTNER") ? "PARTNER" : "INTERNAL" } as AppSession,
  });

const row = (n: number, type = "CREATE_DEADLINE"): ReviewRow =>
  ({
    id: id(n),
    legal_case_id: id(500),
    legal_process_id: null,
    document_version_id: null,
    legal_analysis_id: null,
    agent_proposal_id: id(700 + n),
    agent_run_id: id(600),
    status: "PENDING",
    priority: "NORMAL",
    assigned_reviewer_id: null,
    due_at: null,
    created_at: "2026-12-09T10:00:00Z",
    updated_at: "2026-12-09T10:00:00Z",
    decided_at: null,
    agent_proposals: { proposal_type: type, payload: { summary: `Prazo ${n}`, data: { title: `Prazo ${n}` } } },
  }) as ReviewRow;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("filtro por agente — URL, entrada e banco", () => {
  it("?agente=<id> vai e volta pela URL; valor que não é id é ignorado; conta como filtro", () => {
    const q = { ...DEFAULT_REVIEW_QUERY, agent: AGENT };
    expect(reviewQueryToSearchParams(q).toString()).toBe(`agente=${AGENT}`);
    expect(reviewQueryFromSearchParams({ agente: AGENT })).toEqual(q);
    expect(reviewQueryFromSearchParams({ agente: "prazos" }).agent).toBe("");
    expect(countReviewFilters(q)).toBe(1);
  });

  it("a lista, os grupos, o 'selecionar tudo' e as opções passam nos schemas reais", () => {
    const q = { ...DEFAULT_REVIEW_QUERY, agent: AGENT };
    expect(listReviewsSchema.parse(reviewQueryToInput(q))).toMatchObject({ agentId: AGENT, status: "OPEN" });
    expect(reviewQueryToGroupInput(q)).toMatchObject({ agentId: AGENT });
    expect(listReviewSelectionSchema.parse(reviewQueryToSelectionInput(q))).toMatchObject({ agentId: AGENT, status: "OPEN", sortDirection: "asc" });
    expect(reviewQueryToSelectionInput(q)).not.toHaveProperty("page");
    // As opções do filtro não dependem do agente escolhido.
    const agents = listReviewAgentsSchema.parse(reviewQueryToAgentsInput(q));
    expect(agents).not.toHaveProperty("agentId");
    expect(agents).toMatchObject({ status: "OPEN" });
    expect(listReviewAgentsSchema.safeParse({ agentId: "prazos" }).success).toBe(false);
  });

  it("o banco recebe agent_id; com o filtro, a lista vai pela função do banco (a consulta direta não filtra por agente)", async () => {
    expect(filtersToRpc({ agentId: AGENT })).toEqual({ agent_id: AGENT });
    vi.mocked(repo.list).mockResolvedValue({ rows: [], total: 0 });
    await listReviews(ctxOf("LAWYER"), listReviewsSchema.parse({ agentId: AGENT }));
    expect(vi.mocked(repo.list).mock.calls[0][1]).toMatchObject({ agentId: AGENT });
  });
});

describe("filtro por parceiro — URL, entrada e banco (100)", () => {
  it("?parceiro=<id> vai e volta pela URL; valor que não é id é ignorado; conta como filtro", () => {
    const q = { ...DEFAULT_REVIEW_QUERY, partner: PARTNER };
    expect(reviewQueryToSearchParams(q).toString()).toBe(`parceiro=${PARTNER}`);
    expect(reviewQueryFromSearchParams({ parceiro: PARTNER })).toEqual(q);
    expect(reviewQueryFromSearchParams({ parceiro: "almeida" }).partner).toBe("");
    expect(countReviewFilters(q)).toBe(1);
    expect(countReviewFilters({ ...q, agent: AGENT })).toBe(2);
  });

  it("a lista, os grupos, o 'selecionar tudo' e as opções passam nos schemas reais", () => {
    const q = { ...DEFAULT_REVIEW_QUERY, partner: PARTNER, agent: AGENT };
    expect(listReviewsSchema.parse(reviewQueryToInput(q))).toMatchObject({ partnerId: PARTNER, agentId: AGENT });
    expect(reviewQueryToGroupInput(q)).toMatchObject({ partnerId: PARTNER });
    expect(listReviewSelectionSchema.parse(reviewQueryToSelectionInput(q))).toMatchObject({ partnerId: PARTNER });
    // As opções de parceiro não dependem do parceiro escolhido, mas respeitam o agente; e vice-versa.
    const partners = listReviewPartnersSchema.parse(reviewQueryToPartnersInput(q));
    expect(partners).not.toHaveProperty("partnerId");
    expect(partners).toMatchObject({ agentId: AGENT, status: "OPEN" });
    expect(reviewQueryToAgentsInput(q)).toMatchObject({ partnerId: PARTNER });
    expect(listReviewPartnersSchema.safeParse({ partnerId: "almeida" }).success).toBe(false);
  });

  it("o banco recebe partner_id; com o filtro, a lista vai pela função do banco", async () => {
    expect(filtersToRpc({ partnerId: PARTNER })).toEqual({ partner_id: PARTNER });
    vi.mocked(repo.list).mockResolvedValue({ rows: [], total: 0 });
    await listReviews(ctxOf("LAWYER"), listReviewsSchema.parse({ partnerId: PARTNER }));
    expect(vi.mocked(repo.list).mock.calls[0][1]).toMatchObject({ partnerId: PARTNER });
  });

  it("parceiros da fila: nome e total, com os filtros atuais; parceiro e assistente não veem", async () => {
    vi.mocked(repo.listPartners).mockResolvedValue([{ partner_id: PARTNER, name: "Almeida Advogados", total: 12 }]);
    const out = await listReviewPartners(ctxOf("LAWYER"), listReviewPartnersSchema.parse({ status: "OPEN", agentId: AGENT }));
    expect(out).toEqual([{ id: PARTNER, name: "Almeida Advogados", total: 12 }]);
    expect(vi.mocked(repo.listPartners).mock.calls[0][1]).toMatchObject({ statuses: ["PENDING", "REOPENED"], agentId: AGENT });
    await expect(listReviewPartners(ctxOf("PARTNER_ADMIN"), listReviewPartnersSchema.parse({}))).rejects.toBeInstanceOf(DomainError);
  });
});

describe("selecionar tudo — service", () => {
  it("lê os ids da fila inteira (até 1000), busca os rótulos em lotes e devolve na ordem da fila", async () => {
    const ids = Array.from({ length: 230 }, (_, i) => id(i + 1));
    vi.mocked(repo.listIds).mockResolvedValue({ ids, total: 230 });
    // O banco devolve cada lote fora de ordem: o service reordena.
    vi.mocked(repo.listByIds).mockImplementation(async (_db, chunk) => [...chunk].reverse().map((x) => row(Number(x.slice(-12)))));
    const ctx = ctxOf("LAWYER");
    const out = await listReviewSelection(ctx, listReviewSelectionSchema.parse({ status: "OPEN", agentId: AGENT }));
    expect(vi.mocked(repo.listIds).mock.calls[0].slice(1)).toEqual([expect.objectContaining({ agentId: AGENT, statuses: ["PENDING", "REOPENED"] }), true, MAX_SELECT_ALL_REVIEWS]);
    expect(vi.mocked(repo.listByIds).mock.calls.map((c) => c[1].length)).toEqual([100, 100, 30]);
    expect(out.items.map((i) => i.id)).toEqual(ids);
    expect([out.total, out.truncated]).toEqual([230, false]);
    expect(out.items[0]).toMatchObject({ proposalType: "CREATE_DEADLINE", subject: "Proposta de prazo" });
  });

  it("mais de 1000 na fila: avisa que veio só o começo; item que sumiu entre as consultas fica de fora", async () => {
    vi.mocked(repo.listIds).mockResolvedValue({ ids: [id(1), id(2)], total: 1500 });
    vi.mocked(repo.listByIds).mockResolvedValue([row(2)]);
    const out = await listReviewSelection(ctxOf("ADMIN"), listReviewSelectionSchema.parse({}));
    expect([out.total, out.truncated, out.items.map((i) => i.id)]).toEqual([1500, true, [id(2)]]);
  });

  it("quadradinho do grupo: o banco recebe a execução (ou o caso) junto com os filtros; um grupo só por vez", async () => {
    vi.mocked(repo.listIds).mockResolvedValue({ ids: [], total: 0 });
    const q = { ...DEFAULT_REVIEW_QUERY, agent: AGENT };
    await listReviewSelection(ctxOf("LAWYER"), listReviewSelectionSchema.parse(reviewGroupSelectionInput(q, { agentRunId: id(600), legalCaseId: id(500) })));
    await listReviewSelection(ctxOf("LAWYER"), listReviewSelectionSchema.parse(reviewGroupSelectionInput(q, { legalCaseId: id(500) })));
    expect(vi.mocked(repo.listIds).mock.calls.map((c) => [c[1].group, c[1].agentId])).toEqual([
      [{ kind: "run", id: id(600) }, AGENT],
      [{ kind: "case", id: id(500) }, AGENT],
    ]);
    expect(listReviewSelectionSchema.safeParse({ groupRunId: id(600), groupCaseId: id(500) }).success).toBe(false);
  });

  it("só quem decide revisões; parceiro e assistente não", async () => {
    for (const role of ["ASSISTANT", "PARTNER_ADMIN"] as AppSession["role"][]) {
      await expect(listReviewSelection(ctxOf(role), listReviewSelectionSchema.parse({}))).rejects.toBeInstanceOf(DomainError);
    }
    expect(repo.listIds).not.toHaveBeenCalled();
  });

  it("agentes da fila: nome e total, com os filtros atuais", async () => {
    vi.mocked(repo.listAgents).mockResolvedValue([{ agent_id: AGENT, name: "Prazos", total: 317 }]);
    const out = await listReviewAgents(ctxOf("LAWYER"), listReviewAgentsSchema.parse({ status: "OPEN" }));
    expect(out).toEqual([{ id: AGENT, name: "Prazos", total: 317 }]);
    expect(vi.mocked(repo.listAgents).mock.calls[0][1]).toMatchObject({ statuses: ["PENDING", "REOPENED"] });
  });
});

describe("selecionar tudo — o que entra, lotes e soma", () => {
  const item = (n: number, over: Partial<ReviewListItem> = {}): ReviewListItem =>
    ({ id: id(n), targetKind: "AGENT_PROPOSAL", proposalType: "CREATE_DEADLINE", requiresAdmin: false, dbStatus: "PENDING", subject: "Proposta de prazo", ...over }) as ReviewListItem;

  it("aprovar: prazos entram; documento, cadastro de processo e estrutural ficam de fora, agrupados pelo motivo", () => {
    const items = [
      item(1),
      item(2),
      item(3, { targetKind: "DOCUMENT_VERSION", proposalType: undefined }),
      item(4, { targetKind: "DOCUMENT_VERSION", proposalType: undefined }),
      item(5, { proposalType: "CREATE_PROCESS" }),
      item(6, { proposalType: "UPDATE_AGENT", requiresAdmin: true }),
    ];
    const plan = planSelectAll(items, "APPROVED", false);
    expect(plan.included.map((i) => i.id)).toEqual([id(1), id(2)]);
    expect(plan.excludedTotal).toBe(4);
    expect(plan.excluded).toEqual([
      { message: "Documento: abra para ler e decidir.", count: 2 },
      { message: "Cadastro de processo: abra para conferir antes de aprovar.", count: 1 },
      { message: "Só um administrador decide esta proposta.", count: 1 },
    ]);
    // Rejeitar: o cadastro de processo entra; para ADMIN, o estrutural também.
    expect(planSelectAll(items, "REJECTED", true).included.map((i) => i.id)).toEqual([id(1), id(2), id(5), id(6)]);
  });

  it("lotes do tamanho que o servidor aceita", () => {
    const ids = Array.from({ length: 317 }, (_, i) => id(i));
    const batches = chunkIds(ids);
    expect(batches.map((b) => b.length)).toEqual([50, 50, 50, 50, 50, 50, 17]);
    expect(batches.flat()).toEqual(ids);
    expect(MAX_BULK_REVIEWS).toBe(50);
    expect(chunkIds([])).toEqual([]);
  });

  it("soma dos lotes: guarda só o que não foi decidido, para mostrar", () => {
    const batch = (decided: number, problems: BulkDecisionResultDTO["items"]): BulkDecisionResultDTO => ({
      decision: "APPROVED",
      decided,
      skipped: problems.filter((p) => p.outcome === "SKIPPED").length,
      failed: problems.filter((p) => p.outcome === "FAILED").length,
      items: [...Array.from({ length: decided }, (_, i) => ({ id: id(i), outcome: "DECIDED" as const })), ...problems],
    });
    let acc = emptySelectAllResult("APPROVED");
    acc = addBatch(acc, batch(50, []));
    acc = addBatch(acc, batch(48, [{ id: id(98), outcome: "SKIPPED", reason: "DECIDED", message: "Já foi decidida." }, { id: id(99), outcome: "FAILED", message: "Erro." }]));
    expect([acc.decided, acc.skipped, acc.failed, acc.notSent]).toEqual([98, 1, 1, 0]);
    expect(acc.problems.map((p) => p.id)).toEqual([id(98), id(99)]);
  });
});
