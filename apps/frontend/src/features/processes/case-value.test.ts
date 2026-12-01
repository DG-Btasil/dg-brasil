import { describe, expect, it } from "vitest";
import { formatCurrency } from "@/lib/formatting";
import { caseValueCheckLine, caseValueCheckToast, caseValueStatus } from "./case-value";

describe("valor da causa na ficha (083)", () => {
  it("sem a origem (papel sem o valor, banco anterior à 083): nada embaixo do valor", () => {
    expect(caseValueStatus(1000, undefined)).toBeNull();
  });

  it("com valor: diz de onde veio; o trecho só quando foi automático", () => {
    expect(caseValueStatus(7969.17, { source: "DJEN", note: "Publicação do DJEN de 20/11/2026: \"Valor da causa: R$ 7.969,17\"" })).toEqual({
      tone: "source", label: "Conferido no DJEN", detail: "Publicação do DJEN de 20/11/2026: \"Valor da causa: R$ 7.969,17\"",
    });
    expect(caseValueStatus(15000, { source: "AGENT", note: "Petição inicial (agente): p. 12" })?.label).toBe("Lido da petição inicial pelo agente");
    expect(caseValueStatus(15000, { source: "MANUAL" })).toEqual({ tone: "source", label: "Digitado à mão (ainda não conferido)", detail: undefined });
  });

  it("procurando: o agente está lendo a petição inicial (com ou sem valor)", () => {
    expect(caseValueStatus(undefined, { lookup: "SEARCHING" })?.tone).toBe("searching");
    expect(caseValueStatus(15000, { source: "MANUAL", lookup: "SEARCHING" })?.tone).toBe("searching");
  });

  it("sem valor: o aviso para a equipe preencher, com o motivo; ainda não procurado é neutro", () => {
    expect(caseValueStatus(undefined, { lookup: "NOT_FOUND", note: "Não encontrado na petição inicial: sem documentos" })).toEqual({
      tone: "warning", label: "Não foi possível obter o valor automaticamente. Informe em “Editar”.", detail: "Não encontrado na petição inicial: sem documentos",
    });
    expect(caseValueStatus(undefined, {})?.tone).toBe("muted");
  });
});

describe("conferência do valor da causa na ficha (084)", () => {
  it("linha da conferência: igual, corrigido (com o antigo), não encontrado (com o motivo), na fila", () => {
    expect(caseValueCheckLine(undefined)).toBeNull();
    expect(caseValueCheckLine({ source: "DJEN" })).toBeNull();
    expect(caseValueCheckLine({ check: "CONFIRMED" })).toEqual({ tone: "success", text: "Conferido: o valor confere." });
    expect(caseValueCheckLine({ check: "CORRECTED", previous: 950000 })?.text).toBe(`Corrigido: era ${formatCurrency(950000)}.`);
    expect(caseValueCheckLine({ check: "NOT_FOUND", checkNote: "sem petição inicial" })).toMatchObject({ tone: "warning", detail: "sem petição inicial" });
    expect(caseValueCheckLine({ check: "PENDING" })?.tone).toBe("searching");
    expect(caseValueCheckLine({ check: "AGENT" })?.text).toContain("petição inicial");
  });

  it("aviso depois do botão", () => {
    expect(caseValueCheckToast({ result: "CONFIRMED" }).title).toBe("Valor conferido no DJEN");
    expect(caseValueCheckToast({ result: "CORRECTED", case_value: 9500, previous: 950000 }).description).toBe(`Era ${formatCurrency(950000)}; agora ${formatCurrency(9500)}.`);
    expect(caseValueCheckToast({ result: "AGENT" }).tone).toBe("info");
    expect(caseValueCheckToast({ result: "PENDING" }).title).toBe("O DJEN ou o Drive não respondeu agora");
    // 085: de onde veio o valor (DJEN ou a petição inicial no Drive) e o que foi procurado quando nada foi achado.
    expect(caseValueCheckToast({ result: "CONFIRMED", source: "DRIVE" }).title).toBe("Valor conferido pela petição inicial (Drive)");
    expect(caseValueCheckToast({ result: "NOT_FOUND", note: "O DJEN não informa o valor; o cliente não tem pasta ligada no Google Drive." }).description)
      .toBe("O DJEN não informa o valor; o cliente não tem pasta ligada no Google Drive.");
  });
});
