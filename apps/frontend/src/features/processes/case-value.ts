import type { CaseValueOriginDTO } from "@/server/domain/processes/dto";

export interface CaseValueStatus {
  /** source: de onde veio; searching: o agente está procurando; warning: a equipe precisa preencher. */
  tone: "source" | "searching" | "warning" | "muted";
  label: string;
  /** Trecho de onde o valor saiu, ou o motivo de não ter sido encontrado. */
  detail?: string;
}

export const CASE_VALUE_SOURCE_LABEL = {
  MANUAL: "Informado no cadastro",
  DJEN: "Preenchido automaticamente pelo DJEN",
  AGENT: "Preenchido automaticamente pela petição inicial",
} as const;

/**
 * O que a ficha mostra embaixo do valor da causa (083). Sem a origem (papel sem
 * o valor da causa, ou banco anterior à 083): nada.
 */
export function caseValueStatus(value: number | undefined, origin: CaseValueOriginDTO | undefined): CaseValueStatus | null {
  if (!origin) return null;
  if (origin.lookup === "SEARCHING") {
    return { tone: "searching", label: "O agente está procurando o valor na petição inicial…", detail: value !== undefined ? undefined : origin.note };
  }
  if (value !== undefined) {
    return origin.source ? { tone: "source", label: CASE_VALUE_SOURCE_LABEL[origin.source], detail: origin.source === "MANUAL" ? undefined : origin.note } : null;
  }
  if (origin.lookup === "NOT_FOUND") {
    return { tone: "warning", label: "Não foi possível obter o valor automaticamente. Informe em “Editar”.", detail: origin.note };
  }
  return { tone: "muted", label: "Ainda não obtido automaticamente: entra sozinho quando uma publicação do DJEN trouxer o valor ou o agente ler a petição inicial." };
}
