import { describe, expect, it, vi } from "vitest";
import { notificationTarget } from "@/features/notifications/presentation";
import { visibleCategories } from "@/features/notifications/categories";
import { balanceText, entryPermissions, entryTitle, entryWho } from "./labels";
import { DEFAULT_FEE_FILTERS, feeListInput } from "./list-filters";
import { NO_PARTNER, caseValueFor, partnerLabel, partnerOptions, topPartners } from "./dashboard";

vi.mock("server-only", () => ({}));

/** Lançamentos de honorários (093): regras puras da tela. O banco confere de novo (verificar.mjs, bloco 093). */

const PROCESS = "55555555-5555-4555-8555-555555555555";

describe("rótulos dos lançamentos", () => {
  it("título: repasse ou o tipo do honorário", () => {
    expect(entryTitle({ kind: "TRANSFER", feeType: undefined })).toBe("Repasse");
    expect(entryTitle({ kind: "ENTRY", feeType: "SUCCUMBENCY" })).toBe("Honorário de sucumbência");
    expect(entryTitle({ kind: "ENTRY", feeType: undefined })).toBe("Outro");
  });

  it("quem: recebido por um lado, ou repasse de um lado para o outro", () => {
    expect(entryWho({ kind: "ENTRY", side: "PARTNER" }, "Almeida")).toBe("Recebido por: Almeida");
    expect(entryWho({ kind: "ENTRY", side: "OWNER" })).toBe("Recebido por: Escritório");
    expect(entryWho({ kind: "TRANSFER", side: "OWNER" }, "Almeida")).toBe("Escritório → Almeida");
    expect(entryWho({ kind: "TRANSFER", side: "PARTNER" })).toBe("Parceiro → Escritório");
  });
});

describe("acerto do ponto de vista de quem lê", () => {
  it("zerado: acertado, ou nada lançado", () => {
    expect(balanceText(0, "OWNER", "Almeida", 1000)).toMatchObject({ tone: "success", iOwe: false });
    expect(balanceText(0.001, "PARTNER", "Almeida", 0)).toMatchObject({ text: "Nada lançado ainda.", tone: "neutral" });
  });

  it("saldo positivo: o escritório deve ao parceiro", () => {
    const owner = balanceText(1500, "OWNER", "Almeida", 3000);
    expect(owner.iOwe).toBe(true);
    expect(owner.text).toContain("O escritório ainda deve repassar");
    expect(owner.text).toContain("Almeida");
    const partner = balanceText(1500, "PARTNER", "Almeida", 3000);
    expect(partner.iOwe).toBe(false);
    expect(partner.text).toContain("a você");
  });

  it("saldo negativo: o parceiro deve ao escritório", () => {
    expect(balanceText(-200, "PARTNER", "Almeida", 400)).toMatchObject({ iOwe: true, tone: "warning" });
    expect(balanceText(-200, "OWNER", undefined, 400).text).toContain("parceiro ainda deve repassar");
  });
});

describe("o que cada lado pode fazer com um lançamento", () => {
  it("quem lançou corrige enquanto pendente ou contestado; a outra parte decide o pendente", () => {
    expect(entryPermissions({ side: "PARTNER", status: "PENDING" }, "OWNER", false)).toEqual({ decide: true, edit: false, cancel: true });
    expect(entryPermissions({ side: "PARTNER", status: "PENDING" }, "PARTNER", false)).toEqual({ decide: false, edit: true, cancel: true });
    expect(entryPermissions({ side: "PARTNER", status: "CONTESTED" }, "PARTNER", false)).toMatchObject({ decide: false, edit: true });
    expect(entryPermissions({ side: "OWNER", status: "CONFIRMED" }, "OWNER", false)).toMatchObject({ decide: false, edit: false, cancel: true });
  });

  it("o parceiro não cancela o lançamento do escritório; o escritório cancela os dois", () => {
    expect(entryPermissions({ side: "OWNER", status: "CONFIRMED" }, "PARTNER", false).cancel).toBe(false);
    expect(entryPermissions({ side: "PARTNER", status: "CONFIRMED" }, "OWNER", false).cancel).toBe(true);
  });

  it("finalizado ou cancelado: nada se corrige nem se cancela", () => {
    expect(entryPermissions({ side: "OWNER", status: "PENDING" }, "OWNER", true)).toMatchObject({ edit: false, cancel: false });
    expect(entryPermissions({ side: "OWNER", status: "CANCELLED" }, "OWNER", false)).toEqual({ decide: false, edit: false, cancel: false });
  });
});

describe("filtros da lista de recebimentos", () => {
  it("padrão: nada filtrado, primeira página", () => {
    expect(feeListInput(DEFAULT_FEE_FILTERS)).toEqual({
      awaitingMe: undefined,
      status: undefined,
      kind: undefined,
      feeType: undefined,
      search: undefined,
      page: 1,
      pageSize: 25,
    });
  });

  it("repasse vira kind TRANSFER; tipo de honorário vira ENTRY + feeType", () => {
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, type: "TRANSFER" })).toMatchObject({ kind: "TRANSFER", feeType: undefined });
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, type: "CONTRACTUAL" })).toMatchObject({ kind: "ENTRY", feeType: "CONTRACTUAL" });
  });

  it("aguardando eu, status, busca aparada e página", () => {
    expect(feeListInput({ awaitingMe: true, status: "PENDING", type: "", search: "  silva ", page: 3 })).toMatchObject({
      awaitingMe: true,
      status: "PENDING",
      search: "silva",
      page: 3,
    });
  });
});

describe("avisos de honorários", () => {
  it("levam à aba Financeiro do processo, para o escritório e para o parceiro", () => {
    const n = { type: "FEE_ENTRY_PENDING", processId: PROCESS, legalCaseId: undefined, partnerRequestId: undefined, relatedType: undefined, relatedId: undefined };
    expect(notificationTarget(n, "INTERNAL")).toEqual({ href: `/processos/${PROCESS}?aba=financeiro`, label: "Ver honorários" });
    expect(notificationTarget({ ...n, type: "PROCESS_FEES_FINALIZED" }, "PARTNER")?.href).toBe(`/processos/${PROCESS}?aba=financeiro`);
    expect(notificationTarget({ ...n, type: "CASE_UPDATE" }, "INTERNAL")?.href).toBe(`/processos/${PROCESS}`);
  });

  it("categoria Financeiro: administrador do escritório e do parceiro", () => {
    expect(visibleCategories("INTERNAL", (p) => p === "finance.manage")).toContain("FINANCE");
    expect(visibleCategories("INTERNAL", () => false)).not.toContain("FINANCE");
    expect(visibleCategories("PARTNER", (p) => p === "partnerPortal.finance.view")).toContain("FINANCE");
  });
});

describe("painel do Financeiro (094)", () => {
  const ALMEIDA = "11111111-1111-4111-8111-111111111111";
  const FERREIRA = "22222222-2222-4222-8222-222222222222";
  const rows = [
    { partnerOrganizationId: ALMEIDA, name: "Almeida", processCount: 3, caseValueTotal: 100_000, expectedTotal: 40_000, receivedTotal: 8_000 },
    { partnerOrganizationId: FERREIRA, name: "Ferreira", processCount: 1, caseValueTotal: 50_000, expectedTotal: 20_000, receivedTotal: 0 },
    { processCount: 2, caseValueTotal: 10_000, expectedTotal: 4_000, receivedTotal: 300 },
  ];
  const dash = { byPartner: rows, caseValueTotal: 160_000, processCount: 6, expectedTotal: 64_000, receivedTotal: 8_300 };

  it("filtro do card: todos, um parceiro e sem parceiro", () => {
    expect(caseValueFor(dash, "")).toEqual({ caseValue: 160_000, processCount: 6, expected: 64_000, received: 8_300 });
    expect(caseValueFor(dash, FERREIRA)).toMatchObject({ caseValue: 50_000, processCount: 1 });
    expect(caseValueFor(dash, NO_PARTNER)).toMatchObject({ caseValue: 10_000, processCount: 2, received: 300 });
    expect(caseValueFor(dash, "33333333-3333-4333-8333-333333333333")).toMatchObject({ caseValue: 0, processCount: 0 });
  });

  it("opções: parceiros em ordem alfabética e 'sem parceiro' no fim", () => {
    expect(partnerOptions([rows[1], rows[2], rows[0]]).map((o) => o.label)).toEqual(["Almeida", "Ferreira", "Sem parceiro (só o escritório)"]);
    expect(partnerOptions([rows[0]]).map((o) => o.value)).toEqual([ALMEIDA]);
  });

  it("gráfico por parceiro: os maiores e o resto somado em 'Demais parceiros'", () => {
    const top = topPartners(rows, "caseValueTotal", 1);
    expect(top).toEqual([
      { name: "Almeida", caseValue: 100_000, expected: 40_000, received: 8_000 },
      { name: "Demais parceiros (2)", caseValue: 60_000, expected: 24_000, received: 300 },
    ]);
    expect(partnerLabel(rows[2])).toBe("Sem parceiro");
    expect(topPartners([{ ...rows[1], caseValueTotal: 0, receivedTotal: 0 }], "caseValueTotal")).toEqual([]);
  });
});
