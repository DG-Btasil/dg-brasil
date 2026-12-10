import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { AppSession } from "@/lib/auth/types";
import { createServiceContext } from "@/server/core/context";
import { DomainError } from "@/server/core/errors";
import { decisionTopicsSchema, listPublicationsSchema, resolveDecisionSchema } from "@/server/domain/judicial/schemas";
import { DECISION_TOPICS } from "@/server/domain/judicial/dto";
import { createProcessTaskSchema, listAllProcessTasksSchema } from "@/server/domain/process-tasks/schemas";
import { TASK_TEMPLATES } from "@/features/process-tasks/components/task-dialogs";
import { completeClientSchema, decideViabilitySchema, DEFAULT_PARTNER_DOCUMENTS } from "./schemas";
import { completeClient, decideViability, submitDocuments } from "./service";

vi.mock("server-only", () => ({}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Banco falso: grava a chamada e devolve a resposta dada. */
function ctxWith(role: AppSession["role"], reply: unknown = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const db = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: reply, error: null });
    },
  } as unknown as SupabaseClient;
  const ctx = createServiceContext({
    db,
    requestId: id(999),
    session: { userId: id(900), organizationId: id(901), role, surface: role.startsWith("PARTNER") ? "PARTNER" : "INTERNAL" } as AppSession,
  });
  return { ctx, calls };
}

describe("cabe ação? — entrada", () => {
  it("cabe: exige as ações; a lista padrão tem os 6 documentos da advogada; item repetido é recusado", () => {
    expect(DEFAULT_PARTNER_DOCUMENTS.map((d) => d.key)).toEqual(["IDENTITY", "RESIDENCE", "INCOME", "POWER_OF_ATTORNEY", "FEE_CONTRACT", "HARDSHIP_DECLARATION"]);
    const base = { viable: true, legalCaseId: id(1), documents: [...DEFAULT_PARTNER_DOCUMENTS] };
    expect(decideViabilitySchema.safeParse({ ...base, actions: "  " }).success).toBe(false);
    expect(decideViabilitySchema.safeParse({ ...base, actions: "Fraude contra o Banco X" }).success).toBe(true);
    expect(decideViabilitySchema.safeParse({ ...base, actions: "x", documents: [{ key: "A", label: "RG" }, { key: "A", label: "CNH" }] }).success).toBe(false);
    expect(decideViabilitySchema.safeParse({ ...base, actions: "x", documents: [{ key: "minúscula", label: "RG" }] }).success).toBe(false);
  });

  it("não cabe: motivo e nota são opcionais", () => {
    expect(decideViabilitySchema.parse({ viable: false, legalCaseId: id(1) })).toMatchObject({ viable: false });
  });

  it("dados do cliente: telefone e CEP só com dígitos, UF em maiúsculas; e-mail e telefone inválidos são recusados", () => {
    const p = completeClientSchema.parse({
      requestId: id(1),
      data: { phone: "(21) 99999-0088", address: { zipCode: "20000-088", street: "Rua", number: "1", district: "Centro", city: "Rio", state: "rj" } },
    });
    expect(p.data.phone).toBe("21999990088");
    expect(p.data.address).toMatchObject({ zipCode: "20000088", state: "RJ" });
    expect(completeClientSchema.safeParse({ requestId: id(1), data: { phone: "9999" } }).success).toBe(false);
    expect(completeClientSchema.safeParse({ requestId: id(1), data: { email: "sem-arroba" } }).success).toBe(false);
    // CPF/CNPJ do cliente enviado sem ele (091): só dígitos, 11 ou 14.
    expect(completeClientSchema.parse({ requestId: id(1), data: { document: "999.091.000-05" } }).data.document).toBe("99909100005");
    for (const document of ["123", "111.111.111-11"]) expect(completeClientSchema.safeParse({ requestId: id(1), data: { document } }).success).toBe(false);
  });
});

describe("cabe ação? — o que vai ao banco", () => {
  it("cabe: decide_case_viability com as ações, os documentos e o recado; aprova a revisão junto quando vem o id", async () => {
    const { ctx, calls } = ctxWith("LAWYER", { viable: true, partner_request_id: id(7) });
    const r = await decideViability(ctx, decideViabilitySchema.parse({ viable: true, legalCaseId: id(1), reviewId: id(2), actions: "Ação X", documents: [{ key: "IDENTITY", label: "RG" }], message: "Urgente" }));
    expect(r).toEqual({ viable: true, partnerRequestId: id(7) });
    expect(calls).toEqual([["decide_case_viability", { p_legal_case_id: id(1), p_viable: true, p_review_id: id(2), p_data: { actions: "Ação X", documents: [{ key: "IDENTITY", label: "RG" }], message: "Urgente" } }]]);
  });

  it("não cabe: motivo e nota interna", async () => {
    const { ctx, calls } = ctxWith("ADMIN", { viable: false });
    await decideViability(ctx, decideViabilitySchema.parse({ viable: false, legalCaseId: id(1), reason: "Fora do prazo", internalNote: "ok" }));
    expect(calls[0]).toEqual(["decide_case_viability", { p_legal_case_id: id(1), p_viable: false, p_review_id: null, p_data: { reason: "Fora do prazo", internal_note: "ok" } }]);
  });

  it("parceiro e assistente não decidem (o banco também recusa)", async () => {
    for (const role of ["PARTNER_ADMIN", "ASSISTANT"] as AppSession["role"][]) {
      const { ctx, calls } = ctxWith(role);
      await expect(decideViability(ctx, decideViabilitySchema.parse({ viable: false, legalCaseId: id(1) }))).rejects.toBeInstanceOf(DomainError);
      expect(calls).toEqual([]);
    }
  });

  it("dados do cliente: só o que veio preenchido, nos nomes do banco (bairro = neighborhood)", async () => {
    const { ctx, calls } = ctxWith("PARTNER_ADMIN", { client_id: id(3), missing: [] });
    await completeClient(
      ctx,
      completeClientSchema.parse({
        requestId: id(1),
        data: { document: "99909100005", maritalStatus: "MARRIED", address: { zipCode: "20000088", street: "Rua", number: "1", district: "Centro", city: "Rio", state: "RJ" } },
      }),
    );
    expect(calls[0]).toEqual([
      "partner_complete_client",
      {
        p_request_id: id(1),
        p_data: { document: "99909100005", marital_status: "MARRIED", address: { postal_code: "20000088", street: "Rua", number: "1", complement: null, neighborhood: "Centro", city: "Rio", state: "RJ" } },
      },
    ]);
  });

  it("enviar ao escritório: o parceiro envia; a resposta diz quantos trabalhos entraram na fila", async () => {
    const { ctx, calls } = ctxWith("PARTNER_USER", { queued: 1 });
    expect(await submitDocuments(ctx, { requestId: id(1), note: "" })).toEqual({ queued: 1 });
    expect(calls[0]).toEqual(["submit_partner_documents", { p_request_id: id(1), p_note: null }]);
  });
});

describe("decisão do advogado e tarefas gerais — entrada", () => {
  it("assuntos que param a automação: os 8 da advogada; desconhecido é recusado", () => {
    expect([...DECISION_TOPICS]).toEqual(["SENTENCE", "JUDGMENT", "INJUNCTION", "LEGAL_AID", "DISMISSAL", "JURISDICTION", "AMENDMENT", "EXPERT"]);
    expect(decisionTopicsSchema.safeParse({ topics: ["SENTENCE", "QUALQUER"] }).success).toBe(false);
    expect(decisionTopicsSchema.parse({ topics: [] })).toEqual({ topics: [] });
  });

  it("filtros da caixa (089): origem do escritório ou id do parceiro; assunto, prazo e situação conhecidos", () => {
    expect(listPublicationsSchema.parse({ decision: true, origin: "OWN", topic: "SENTENCE", due: "NEXT_7_DAYS", decisionState: "RESOLVED", search: " maria " }))
      .toMatchObject({ origin: "OWN", topic: "SENTENCE", due: "NEXT_7_DAYS", decisionState: "RESOLVED", search: "maria" });
    expect(listPublicationsSchema.parse({ origin: id(5), responsibleId: id(6) })).toMatchObject({ origin: id(5), responsibleId: id(6) });
    expect(listPublicationsSchema.parse({ court: "TJRJ" })).toMatchObject({ court: "TJRJ" });
    expect(listAllProcessTasksSchema.parse({ origin: "OWN" })).toMatchObject({ origin: "OWN" });
    expect(listAllProcessTasksSchema.safeParse({ origin: "parceiro" }).success).toBe(false);
    for (const bad of [{ origin: "parceiro" }, { topic: "QUALQUER" }, { due: "30dias" }, { decisionState: "X" }, { court: "<script>" }]) {
      expect(listPublicationsSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("filtro de decisão na lista de publicações; 'resolvido, sem tarefa' exige o texto", () => {
    expect(listPublicationsSchema.parse({ decision: true })).toMatchObject({ decision: true, page: 1 });
    expect(resolveDecisionSchema.safeParse({ id: id(1), note: "  " }).success).toBe(false);
  });

  it("tarefa: aceita a publicação de origem; a lista geral aceita os filtros da aba", () => {
    expect(createProcessTaskSchema.parse({ processId: id(1), title: "Embargos", instructions: "x", sourcePublicationId: id(2) })).toMatchObject({ sourcePublicationId: id(2), send: true });
    expect(listAllProcessTasksSchema.parse({ status: ["OPEN_ALL"], decision: true, search: "maria" })).toMatchObject({ page: 1, pageSize: 25 });
    expect(listAllProcessTasksSchema.safeParse({ status: ["QUALQUER"] }).success).toBe(false);
  });

  it("modelos rápidos: título e pedido preenchidos; só o de viabilidade escolhe agente (a Vera)", () => {
    for (const t of TASK_TEMPLATES) expect(t.title.length * t.instructions.length).toBeGreaterThan(0);
    expect(TASK_TEMPLATES.filter((t) => t.agent).map((t) => t.agent)).toEqual(["vera"]);
  });
});
