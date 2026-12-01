import { describe, expect, it } from "vitest";
import { caseValueStatus } from "./case-value";

describe("valor da causa na ficha (083)", () => {
  it("sem a origem (papel sem o valor, banco anterior à 083): nada embaixo do valor", () => {
    expect(caseValueStatus(1000, undefined)).toBeNull();
  });

  it("com valor: diz de onde veio; o trecho só quando foi automático", () => {
    expect(caseValueStatus(7969.17, { source: "DJEN", note: "Publicação do DJEN de 20/11/2026: \"Valor da causa: R$ 7.969,17\"" })).toEqual({
      tone: "source", label: "Preenchido automaticamente pelo DJEN", detail: "Publicação do DJEN de 20/11/2026: \"Valor da causa: R$ 7.969,17\"",
    });
    expect(caseValueStatus(15000, { source: "AGENT", note: "Petição inicial (agente): p. 12" })?.label).toBe("Preenchido automaticamente pela petição inicial");
    expect(caseValueStatus(15000, { source: "MANUAL" })).toEqual({ tone: "source", label: "Informado no cadastro", detail: undefined });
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
