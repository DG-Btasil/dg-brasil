import { parseCurrencyInput } from "@/lib/validation";
import { parsePercentInput, type ProcessEditValues, type ProcessFormValues } from "./schemas";

/**
 * Formulário de processo (strings) → entrada das Server Actions. Puro: o
 * servidor valida de novo (schemas de server/domain/processes). O processo
 * não tem nome próprio (exibido com o título do caso) e o cadastro não cria
 * prazo inicial — prazos são lançados na aba Prazos.
 */

/** Campos comuns ao cadastro e à edição (servidor valida de novo; "" limpa na edição). */
function processFields(v: ProcessEditValues) {
  return {
    cnj: v.cnj ?? "",
    court: v.court ?? "",
    unit: v.unit ?? "",
    district: v.district ?? "",
    state: v.state ?? "",
    actionType: v.actionType,
    subject: v.subject ?? "",
    clientPole: v.clientPole,
    opposingParty: v.opposingParty ?? "",
    responsibleUserId: v.responsibleUserId,
    distributionDate: v.distributionDate ?? "",
    status: v.status,
    phase: v.phase,
    notes: v.notes ?? "",
  };
}

/** Percentual contratual quando o campo fica em branco (o mesmo padrão do banco, 093). */
export const DEFAULT_FEE_PERCENTAGE = 30;

/**
 * Honorário contratual esperado calculado no formulário: o percentual (em
 * branco, 30%) sobre o valor da causa, em centavos. Sem valor da causa (ou com
 * dado inválido), não há cálculo.
 */
export function expectedFeeFromForm(caseValue: string | undefined, feePercentage: string | undefined): number | undefined {
  const base = parseCurrencyInput(caseValue);
  const pct = parsePercentInput(feePercentage) ?? DEFAULT_FEE_PERCENTAGE;
  if (base === undefined || !Number.isFinite(pct) || pct < 0 || pct > 100) return undefined;
  return Math.round(base * pct) / 100;
}

/**
 * `feeIsAuto`: o esperado do formulário é o calculado (a pessoa não digitou
 * outro). Ele não é gravado como fixo: o banco calcula do mesmo jeito e, com o
 * valor final da condenação, passa a calcular sobre ele.
 */
type FeeOptions = { feeIsAuto?: boolean };

/** Formulário (cadastro) → createProcessAction (sem a chave de idempotência). */
export function processCreateInput(v: ProcessFormValues, { feeIsAuto = false }: FeeOptions = {}): Record<string, unknown> {
  return {
    ...processFields(v),
    legalCaseId: v.legalCaseId,
    // Cadastro: vazio = ausente (o servidor trata "" como ausente nos campos com formato).
    caseValue: parseCurrencyInput(v.caseValue),
    feeAmount: feeIsAuto ? undefined : parseCurrencyInput(v.feeAmount),
    feePercentage: parsePercentInput(v.feePercentage),
  };
}

/** Formulário (edição) → patch de updateProcessAction: vazio limpa (null). */
export function processEditPatch(v: ProcessEditValues, { feeIsAuto = false }: FeeOptions = {}): Record<string, unknown> {
  return {
    ...processFields(v),
    caseValue: parseCurrencyInput(v.caseValue) ?? null,
    feeAmount: feeIsAuto ? null : (parseCurrencyInput(v.feeAmount) ?? null),
    feePercentage: parsePercentInput(v.feePercentage) ?? null,
  };
}
