import { formatCurrency, formatDate } from "@/lib/formatting";
import type { CaseValueOriginDTO } from "@/server/domain/processes/dto";
import type { CaseValueCheckOutcome } from "@/server/integrations/judicial/case-value";

export interface CaseValueStatus {
  /** source: de onde veio; searching: o agente está procurando; warning: a equipe precisa preencher. */
  tone: "source" | "searching" | "warning" | "muted";
  label: string;
  /** Trecho de onde o valor saiu, ou o motivo de não ter sido encontrado. */
  detail?: string;
}

export const CASE_VALUE_SOURCE_LABEL = {
  MANUAL: "Digitado à mão (ainda não conferido)",
  DJEN: "Conferido no DJEN",
  AGENT: "Lido da petição inicial pelo agente",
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

export interface CaseValueCheckLine {
  tone: "success" | "warning" | "muted" | "searching";
  text: string;
  detail?: string;
}

/** Linha da conferência (084) na ficha: na fila, com o agente, igual, corrigido, preenchido ou não encontrado. */
export function caseValueCheckLine(origin: CaseValueOriginDTO | undefined): CaseValueCheckLine | null {
  if (!origin?.check) return null;
  const when = origin.checkedAt ? ` em ${formatDate(origin.checkedAt)}` : "";
  switch (origin.check) {
    case "PENDING":
      return { tone: "searching", text: "Na fila de conferência: o DJEN será consultado em instantes.", detail: origin.checkNote };
    case "AGENT":
      return { tone: "searching", text: "O DJEN não informa o valor: o agente vai ler a petição inicial." };
    case "CONFIRMED":
      return { tone: "success", text: `Conferido${when}: o valor confere.` };
    case "CORRECTED":
      return { tone: "warning", text: `Corrigido${when}: era ${origin.previous !== undefined ? formatCurrency(origin.previous) : "outro valor"}.` };
    case "FILLED":
      return { tone: "success", text: `Preenchido na conferência${when}.` };
    case "NOT_FOUND":
      return { tone: "warning", text: `Não foi possível conferir${when}.`, detail: origin.checkNote };
  }
}

/** Aviso depois do botão "Conferir valor da causa" (084). */
export function caseValueCheckToast(o: CaseValueCheckOutcome): { tone: "success" | "info" | "warning"; title: string; description?: string } {
  switch (o.result) {
    case "CONFIRMED":
      return { tone: "success", title: "Valor conferido no DJEN", description: "O valor da causa confere." };
    case "CORRECTED":
      return {
        tone: "warning",
        title: "Valor corrigido pelo DJEN",
        description: `Era ${o.previous != null ? formatCurrency(o.previous) : "outro valor"}; agora ${o.case_value !== undefined ? formatCurrency(o.case_value) : "o valor do DJEN"}.`,
      };
    case "FILLED":
      return { tone: "success", title: "Valor preenchido pelo DJEN" };
    case "AGENT":
      return { tone: "info", title: "O DJEN não informa o valor", description: "O agente vai ler a petição inicial e conferir. O resultado aparece aqui." };
    case "NOT_FOUND":
      return { tone: "warning", title: "Não foi possível conferir", description: "O DJEN não informa o valor, e nenhum agente lê a petição inicial (DG Brasil → Integrações)." };
    case "PENDING":
      return { tone: "info", title: "O DJEN não respondeu agora", description: "A conferência fica na fila e tenta de novo sozinha em alguns minutos." };
    default:
      return { tone: "info", title: "Conferência pedida" };
  }
}
