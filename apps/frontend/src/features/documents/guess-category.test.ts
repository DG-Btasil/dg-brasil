import { describe, expect, it } from "vitest";
import { guessDocumentCategory, normalizeFileName } from "./guess-category";

describe("guessDocumentCategory: o tipo pelo nome do arquivo", () => {
  it.each([
    // Extrato do INSS (o caso que motivou: HISCON entrava como identidade)
    ["HISCON.pdf", "BENEFIT_STATEMENT"],
    ["hiscon_maria_da_silva.pdf", "BENEFIT_STATEMENT"],
    ["HISCON NB 2.pdf", "BENEFIT_STATEMENT"],
    ["HISCREN 2026.pdf", "BENEFIT_STATEMENT"],
    ["Histórico de Empréstimo Consignado.pdf", "BENEFIT_STATEMENT"],
    ["Extrato de empréstimos INSS.pdf", "BENEFIT_STATEMENT"],
    ["extrato-do-beneficio.pdf", "BENEFIT_STATEMENT"],
    ["Meu INSS - extrato.pdf", "BENEFIT_STATEMENT"],
    // Identidade
    ["RG.jpg", "IDENTIFICATION"],
    ["rg frente e verso.pdf", "IDENTIFICATION"],
    ["CNH digital.pdf", "IDENTIFICATION"],
    ["CPF.png", "IDENTIFICATION"],
    ["Carteira de Identidade.pdf", "IDENTIFICATION"],
    ["documento pessoal.jpeg", "IDENTIFICATION"],
    ["Certidão de casamento.pdf", "IDENTIFICATION"],
    // Endereço
    ["Comprovante de residência.pdf", "ADDRESS_PROOF"],
    ["comprovante_endereco.jpg", "ADDRESS_PROOF"],
    ["Conta de luz outubro.pdf", "ADDRESS_PROOF"],
    ["fatura enel.pdf", "ADDRESS_PROOF"],
    ["Declaração de residência.pdf", "ADDRESS_PROOF"],
    // Renda
    ["Contracheque setembro.pdf", "INCOME_PROOF"],
    ["holerite.pdf", "INCOME_PROOF"],
    ["Comprovante de renda.pdf", "INCOME_PROOF"],
    ["Extrato de pagamento.pdf", "INCOME_PROOF"],
    ["IRPF 2025.pdf", "INCOME_PROOF"],
    ["Carta de concessão.pdf", "INCOME_PROOF"],
    // Banco
    ["Extrato bancário Bradesco.pdf", "BANK_STATEMENT"],
    ["extrato conta corrente.pdf", "BANK_STATEMENT"],
    ["Registrato CCS.pdf", "BANK_STATEMENT"],
    ["Contrato de empréstimo.pdf", "LOAN_CONTRACT"],
    ["CCB 123456.pdf", "LOAN_CONTRACT"],
    ["Fatura do cartão RMC.pdf", "LOAN_CONTRACT"],
    ["Extrato de empréstimo Bradesco.pdf", "LOAN_CONTRACT"],
    ["Banco Pan - extrato do consignado.pdf", "LOAN_CONTRACT"],
    ["Extrato de empréstimo.pdf", "BENEFIT_STATEMENT"],
    ["HISCON Bradesco Itaú.pdf", "BENEFIT_STATEMENT"],
    // Assinados
    ["Procuração assinada.pdf", "POWER_OF_ATTORNEY"],
    ["Declaração de hipossuficiência.pdf", "HARDSHIP_DECLARATION"],
    ["Comprovante de honorários.pdf", "FEE_RECEIPT"],
    ["Contrato de honorários.pdf", "OTHER"],
    // Empresa e processo
    ["Contrato social.pdf", "CORPORATE_DOCUMENTS"],
    ["Cartão CNPJ.pdf", "CORPORATE_DOCUMENTS"],
    ["Sentença.pdf", "COURT_DECISION"],
    ["Decisão liminar.pdf", "COURT_DECISION"],
    ["Petição inicial.docx", "PETITION"],
    ["Autos do processo na íntegra.pdf", "PETITION"],
    ["Certidão de arquivamento.pdf", "ARCHIVE_CONFIRMATION"],
  ])("%s → %s", (name, expected) => {
    expect(guessDocumentCategory(name)).toBe(expected);
  });

  it("nome que não diz nada não sugere tipo", () => {
    expect(guessDocumentCategory("EVANEIDE ALVES DE SOUZA.pdf")).toBeNull();
    expect(guessDocumentCategory("documento.pdf")).toBeNull();
    expect(guessDocumentCategory("IMG_20261214_101010.jpg")).toBeNull();
    expect(guessDocumentCategory("")).toBeNull();
  });

  it("sigla só casa sozinha (rg não casa dentro de outra palavra)", () => {
    expect(guessDocumentCategory("cargo e funcao.pdf")).toBeNull();
    expect(guessDocumentCategory("Jorge Silva.pdf")).toBeNull();
  });

  it("normaliza acento, caixa, separadores e extensão", () => {
    expect(normalizeFileName("Comprovante_de-Residência.PDF")).toBe(" comprovante de residencia ");
  });
});
