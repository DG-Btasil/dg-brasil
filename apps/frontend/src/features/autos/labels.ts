import type { Tone } from "@/lib/constants/status";
import type { AutosMode, AutosStatus, CourtState } from "@/server/domain/autos/dto";

export const AUTOS_STATUS_TONE: Record<AutosStatus, Tone> = {
  PENDING: "info",
  RUNNING: "navy",
  DONE: "success",
  FAILED: "danger",
};

/** O Legalmail trabalha aos poucos: "na fila" ali é esperar por ele. */
export function autosStatusLabel(status: AutosStatus, mode?: AutosMode): string {
  if (status === "PENDING") return mode === "LEGALMAIL" ? "Legalmail buscando" : "Na fila";
  return { RUNNING: "Baixando", DONE: "Baixados", FAILED: "Não deu" }[status];
}

export const COURT_STATE_LABEL: Record<CourtState, string> = {
  SEM_SENHA: "Sem senha",
  NOVA: "Cadastrada, ainda não testada",
  OK: "Funcionando",
  RECUSADA: "Senha recusada",
};
export const COURT_STATE_TONE: Record<CourtState, Tone> = { SEM_SENHA: "neutral", NOVA: "info", OK: "success", RECUSADA: "danger" };

export const SYSTEM_LABEL: Record<string, string> = { eproc: "eproc", pje: "PJe" };
