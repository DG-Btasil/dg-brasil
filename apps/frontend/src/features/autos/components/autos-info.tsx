import { formatCurrency, formatEventTime, pluralize } from "@/lib/formatting";
import type { ProcessAutosDTO } from "@/server/domain/autos/dto";

export const autosBusy = (a: ProcessAutosDTO | null) => a?.status === "PENDING" || a?.status === "RUNNING";

/** O que a pessoa precisa saber antes de gastar crédito do Legalmail. */
export function AutosCostNotes({ limit }: { limit: number }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-foreground">
      <li>Um processo de 50 peças custa perto de R$ 1,30; um de 200, perto de R$ 4,80.</li>
      <li>Se o download das peças passar de {formatCurrency(limit)}, nada é baixado e o motivo aparece no processo.</li>
      <li>Pode levar de minutos a algumas horas. A Vigia precisa estar aberta no computador.</li>
    </ul>
  );
}

export function autosDetail(a: ProcessAutosDTO): string {
  const waiting = a.waitingTasks > 0 ? ` ${pluralize(a.waitingTasks, "tarefa espera", "tarefas esperam")} por eles.` : "";
  const last = a.fetchedAt
    ? `Última cópia: ${formatEventTime(a.fetchedAt)}, ${a.source ?? ""}, ${pluralize(a.pages ?? 0, "página", "páginas")}${a.cost ? `, ${formatCurrency(a.cost)}` : ""}.`
    : "";
  if (a.status === "FAILED") return `${a.error ?? "Motivo não informado."}${last ? ` ${last}` : ""}${waiting}`;
  if (autosBusy(a)) return `${(a.status === "PENDING" && a.error) || "O computador do escritório está cuidando disso."}${waiting}`;
  return last || `Pelo Legalmail, só quando alguém pede.${waiting}`;
}
