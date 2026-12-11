import { describe, expect, it, vi } from "vitest";
import { notificationTarget } from "@/features/notifications/presentation";
import { visibleCategories } from "@/features/notifications/categories";
import { balanceText, entryPermissions, entryTitle, entryWho, feeProcessOption } from "./labels";
import { DEFAULT_FEE_FILTERS, feeFiltersFromSearchParams, feeListHref, feeListInput, hasFeeFilters } from "./list-filters";
import { financeTabFromSearchParams } from "@/features/finance/list-query";
import { NO_PARTNER, dashboardFiltersFromSearchParams, dashboardHref, partnerLabel, partnerOptions, periodLabel, selectedMonthKey, selectedPartnerName, topPartners } from "./dashboard";
import { dashboardPeriod } from "@/server/domain/fees/schemas";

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

describe("aba Lançamentos: filtros da lista (093/096)", () => {
  const ALMEIDA = "11111111-1111-4111-8111-111111111111";

  it("padrão: nada filtrado, primeira página", () => {
    expect(feeListInput(DEFAULT_FEE_FILTERS)).toEqual({
      awaitingMe: undefined,
      status: undefined,
      kind: undefined,
      feeType: undefined,
      search: undefined,
      side: undefined,
      partnerId: undefined,
      withoutPartner: undefined,
      from: undefined,
      to: undefined,
      page: 1,
      pageSize: 25,
    });
  });

  it("repasse vira kind TRANSFER; tipo de honorário vira ENTRY + feeType", () => {
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, type: "TRANSFER" })).toMatchObject({ kind: "TRANSFER", feeType: undefined });
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, type: "CONTRACTUAL" })).toMatchObject({ kind: "ENTRY", feeType: "CONTRACTUAL" });
  });

  it("aguardando, status, busca aparada, lado, período e página", () => {
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, awaitingMe: true, status: "PENDING", search: "  silva ", side: "PARTNER", from: "2026-01-01", to: "2026-03-31", page: 3 })).toMatchObject({
      awaitingMe: true,
      status: "PENDING",
      search: "silva",
      side: "PARTNER",
      from: "2026-01-01",
      to: "2026-03-31",
      page: 3,
    });
  });

  it("parceiro: um parceiro vira partnerId; 'sem parceiro' vira withoutPartner", () => {
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, partner: ALMEIDA })).toMatchObject({ partnerId: ALMEIDA, withoutPartner: undefined });
    expect(feeListInput({ ...DEFAULT_FEE_FILTERS, partner: "sem-parceiro" })).toMatchObject({ partnerId: undefined, withoutPartner: true });
  });

  it("URL ida e volta: o endereço guarda o recorte e o que é inválido é ignorado", () => {
    const f = { ...DEFAULT_FEE_FILTERS, type: "SUCCUMBENCY" as const, status: "CONFIRMED" as const, side: "OWNER" as const, partner: ALMEIDA, from: "2026-01-01", to: "2026-12-31", awaitingMe: true, search: "silva", page: 2 };
    const href = feeListHref("/financeiro?aba=lancamentos", f);
    expect(href.startsWith("/financeiro?aba=lancamentos&")).toBe(true);
    expect(feeFiltersFromSearchParams(Object.fromEntries(new URL(href, "http://x").searchParams))).toEqual(f);
    expect(feeListHref("/financeiro", DEFAULT_FEE_FILTERS)).toBe("/financeiro");
    expect(feeFiltersFromSearchParams({ tipo: "X", situacao: "Y", lado: "Z", parceiro: "1 or 1", de: "ontem", pagina: "-1" })).toEqual(DEFAULT_FEE_FILTERS);
    expect([hasFeeFilters(DEFAULT_FEE_FILTERS), hasFeeFilters({ ...DEFAULT_FEE_FILTERS, page: 4 }), hasFeeFilters({ ...DEFAULT_FEE_FILTERS, side: "OWNER" })]).toEqual([false, false, true]);
  });

  it("o endereço antigo de Recebimentos abre Lançamentos", () => {
    expect(financeTabFromSearchParams({ aba: "recebimentos" })).toBe("lancamentos");
    expect(financeTabFromSearchParams({ aba: "lancamentos" })).toBe("lancamentos");
  });

  it("processo no seletor: título, cliente, CNJ, parceiro e se está finalizado", () => {
    const o = feeProcessOption({ id: PROCESS, title: "Cliente x Banco", clientName: "Maria", cnjNumber: "00000010220268050001", partnerName: "Almeida", hasPartnership: true, finalized: true });
    expect(o.label).toBe("Cliente x Banco");
    expect(o.description).toContain("Maria");
    expect(o.description).toContain("Almeida");
    expect(o.description).toContain("Finalizado");
    expect(feeProcessOption({ id: PROCESS, title: "Próprio", hasPartnership: false, finalized: false }).description).toBe("Sem número CNJ · Sem parceiro");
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

describe("painel do Financeiro com filtros (094/095)", () => {
  const ALMEIDA = "11111111-1111-4111-8111-111111111111";
  const FERREIRA = "22222222-2222-4222-8222-222222222222";
  const rows = [
    { partnerOrganizationId: ALMEIDA, name: "Almeida", processCount: 3, caseValueTotal: 100_000, expectedTotal: 40_000, receivedTotal: 8_000 },
    { partnerOrganizationId: FERREIRA, name: "Ferreira", processCount: 1, caseValueTotal: 50_000, expectedTotal: 20_000, receivedTotal: 0 },
    { processCount: 2, caseValueTotal: 10_000, expectedTotal: 4_000, receivedTotal: 300 },
  ];
  const options = { years: [2026, 2025], partners: [{ id: FERREIRA, name: "Ferreira" }, { id: ALMEIDA, name: "Almeida" }], hasWithoutPartner: true };

  it("filtros pela URL: ano, mês só com ano, parceiro válido", () => {
    expect(dashboardFiltersFromSearchParams({ ano: "2026", mes: "3", parceiro: ALMEIDA })).toEqual({ year: 2026, month: 3, partner: ALMEIDA });
    expect(dashboardFiltersFromSearchParams({ mes: "3" })).toEqual({});
    expect(dashboardFiltersFromSearchParams({ ano: "abc", mes: "13", parceiro: "x' or 1=1" })).toEqual({});
    expect(dashboardFiltersFromSearchParams({ parceiro: NO_PARTNER })).toEqual({ partner: NO_PARTNER });
  });

  it("filtros → endereço, e o período legível", () => {
    expect(dashboardHref({})).toBe("/financeiro");
    expect(dashboardHref({ year: 2026, month: 3, partner: ALMEIDA })).toBe(`/financeiro?ano=2026&mes=3&parceiro=${ALMEIDA}`);
    expect(dashboardHref({ month: 3 })).toBe("/financeiro");
    expect([periodLabel({}), periodLabel({ year: 2026 }), periodLabel({ year: 2026, month: 3 })]).toEqual(["em todo o período", "em 2026", "em março de 2026"]);
    expect(selectedMonthKey({ year: 2026, month: 3 })).toBe("2026-03");
  });

  it("ano/mês → primeiro e último dia (fevereiro bissexto incluso)", () => {
    expect(dashboardPeriod({})).toEqual({ from: null, to: null });
    expect(dashboardPeriod({ year: 2026 })).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(dashboardPeriod({ year: 2028, month: 2 })).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });

  it("opções de parceiro: ordem alfabética e 'sem parceiro' no fim; nome do filtrado", () => {
    expect(partnerOptions(options).map((o) => o.label)).toEqual(["Almeida", "Ferreira", "Sem parceiro (só o escritório)"]);
    expect(partnerOptions({ ...options, hasWithoutPartner: false }).map((o) => o.value)).toEqual([ALMEIDA, FERREIRA]);
    expect([selectedPartnerName({ partner: FERREIRA }, options), selectedPartnerName({ partner: NO_PARTNER }, options), selectedPartnerName({}, options)]).toEqual(["Ferreira", "Sem parceiro", undefined]);
  });

  it("gráfico por parceiro: os maiores, o resto em 'Demais', e o filtrado sempre aparece", () => {
    expect(topPartners(rows, "caseValueTotal", undefined, 1)).toEqual([
      { key: ALMEIDA, name: "Almeida", caseValue: 100_000, expected: 40_000, received: 8_000 },
      { key: "rest", name: "Demais parceiros (2)", caseValue: 60_000, expected: 24_000, received: 300 },
    ]);
    expect(topPartners(rows, "caseValueTotal", NO_PARTNER, 1).map((p) => p.key)).toEqual([ALMEIDA, NO_PARTNER, "rest"]);
    expect(partnerLabel(rows[2])).toBe("Sem parceiro");
  });
});
