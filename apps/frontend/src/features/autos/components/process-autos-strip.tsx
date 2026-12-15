"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { DownloadCloud } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatCurrency, formatEventTime, formatNumber, pluralize } from "@/lib/formatting";
import { getProcessAutosAction, requestProcessAutosAction } from "@/server/domain/autos/actions";
import type { ProcessAutosDTO } from "@/server/domain/autos/dto";
import { useToast } from "@/store/ui-store";
import { AUTOS_STATUS_TONE, autosStatusLabel } from "../labels";

const isBusy = (a: ProcessAutosDTO | null) => a?.status === "PENDING" || a?.status === "RUNNING";

/**
 * Situação dos autos deste processo (103) e o botão de buscar. Some quando não
 * há acesso cadastrado para o tribunal nem busca anterior: nada a oferecer.
 */
export function ProcessAutosStrip({ processId }: { processId: string }) {
  const router = useRouter();
  const toast = useToast();
  const failed = useActionFeedback();
  const [autos, setAutos] = useState<ProcessAutosDTO | null>(null);
  const [asking, setAsking] = useState(false);
  const wasBusy = useRef(false);

  const receive = useCallback(
    (next: ProcessAutosDTO) => {
      setAutos(next);
      // Os autos acabaram de chegar: a lista de documentos e as tarefas mudaram.
      if (wasBusy.current && next.status === "DONE") router.refresh();
      wasBusy.current = isBusy(next);
    },
    [router],
  );

  const busy = isBusy(autos);
  useEffect(() => {
    let alive = true;
    const read = () => void callAction(() => getProcessAutosAction({ processId })).then((r) => alive && r.ok && receive(r.data));
    if (!busy) {
      read();
      return () => {
        alive = false;
      };
    }
    const timer = setInterval(read, 20_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [busy, processId, receive]);

  async function ask() {
    setAsking(true);
    const r = await callAction(() => requestProcessAutosAction({ processId }));
    setAsking(false);
    if (!r.ok) return failed(r, "Não foi possível pedir os autos.");
    receive(r.data);
    toast({ tone: "success", title: "Autos pedidos", description: "Eles entram nos documentos do caso quando chegarem." });
  }

  if (!autos || (!autos.available && !autos.status)) return null;
  return (
    <Panel className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
      <DownloadCloud className="size-4 shrink-0 text-navy-700" aria-hidden />
      <div className="min-w-0 flex-1 text-[13px]" aria-live="polite">
        <span className="mr-2 font-semibold text-foreground">Autos do processo</span>
        {autos.status ? <Badge tone={AUTOS_STATUS_TONE[autos.status]}>{autosStatusLabel(autos.status, autos.mode)}</Badge> : <span className="text-muted">ainda não buscados</span>}
        <p className="mt-0.5 text-[12.5px] text-muted">{detail(autos)}</p>
      </div>
      {autos.canRequest && autos.available && (
        <Button size="sm" variant="secondary" loading={asking} disabled={busy} onClick={ask}>
          {autos.fetchedAt ? "Buscar de novo" : "Buscar autos"}
        </Button>
      )}
    </Panel>
  );
}

function detail(a: ProcessAutosDTO): string {
  const waiting = a.waitingTasks > 0 ? ` ${pluralize(a.waitingTasks, "tarefa espera", "tarefas esperam")} por eles.` : "";
  const last = a.fetchedAt
    ? `Última cópia: ${formatEventTime(a.fetchedAt)}, ${a.source ?? ""}, ${pluralize(a.pages ?? 0, "página", "páginas").replace(String(a.pages ?? 0), formatNumber(a.pages ?? 0))}${a.cost ? `, ${formatCurrency(a.cost)}` : ""}.`
    : "";
  if (a.status === "FAILED") return `${a.error ?? "Motivo não informado."}${last ? ` ${last}` : ""}${waiting}`;
  if (isBusy(a)) return `${a.error && a.status === "PENDING" ? `${a.error}${a.mode === "MNI" ? " Tentando de novo." : ""}` : "O computador do escritório está cuidando disso."}${waiting}`;
  return last || `Pelo sistema do tribunal ou pelo Legalmail.${waiting}`;
}
