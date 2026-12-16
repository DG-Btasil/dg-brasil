import type { Tone } from "@/lib/constants/status";
import type { AutosStatus } from "@/server/domain/autos/dto";

export const AUTOS_STATUS_TONE: Record<AutosStatus, Tone> = {
  PENDING: "info",
  RUNNING: "navy",
  DONE: "success",
  FAILED: "danger",
};

/** O Legalmail trabalha em segundo plano: pedido na fila é esperar por ele. */
export const AUTOS_STATUS_LABEL: Record<AutosStatus, string> = {
  PENDING: "Legalmail buscando",
  RUNNING: "Baixando",
  DONE: "Baixados",
  FAILED: "Não deu",
};
