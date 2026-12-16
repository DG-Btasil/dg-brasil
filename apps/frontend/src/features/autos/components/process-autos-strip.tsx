"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { DownloadCloud } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel } from "@/components/ui/panel";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { getProcessAutosAction, requestProcessAutosAction } from "@/server/domain/autos/actions";
import type { ProcessAutosDTO } from "@/server/domain/autos/dto";
import { useToast } from "@/store/ui-store";
import { AUTOS_STATUS_LABEL, AUTOS_STATUS_TONE } from "../labels";
import { AutosCostNotes, autosBusy, autosDetail } from "./autos-info";

/**
 * Situação dos autos deste processo e o botão de baixar pelo Legalmail (104). É
 * pago: só busca depois de confirmar. Some quando não há token cadastrado nem
 * download anterior: nada a oferecer.
 */
export function ProcessAutosStrip({ processId }: { processId: string }) {
  const router = useRouter();
  const toast = useToast();
  const failed = useActionFeedback();
  const [autos, setAutos] = useState<ProcessAutosDTO | null>(null);
  const [confirming, setConfirming] = useState(false);
  const wasBusy = useRef(false);

  const receive = useCallback(
    (next: ProcessAutosDTO) => {
      setAutos(next);
      // Os autos acabaram de chegar: a lista de documentos e as tarefas mudaram.
      if (wasBusy.current && next.status === "DONE") router.refresh();
      wasBusy.current = autosBusy(next);
    },
    [router],
  );

  const busy = autosBusy(autos);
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
    const r = await callAction(() => requestProcessAutosAction({ processId }));
    if (!r.ok) {
      failed(r, "Não foi possível pedir os autos.");
      return false;
    }
    receive(r.data);
    toast({ tone: "success", title: "Autos pedidos", description: "Eles entram nos documentos do caso quando chegarem." });
    return true;
  }

  if (!autos || (!autos.available && !autos.status)) return null;
  return (
    <Panel className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
      <DownloadCloud className="size-4 shrink-0 text-navy-700" aria-hidden />
      <div className="min-w-0 flex-1 text-[13px]" aria-live="polite">
        <span className="mr-2 font-semibold text-foreground">Autos do processo</span>
        {autos.status ? <Badge tone={AUTOS_STATUS_TONE[autos.status]}>{AUTOS_STATUS_LABEL[autos.status]}</Badge> : <span className="text-muted">ainda não baixados</span>}
        <p className="mt-0.5 text-[12.5px] text-muted">{autosDetail(autos)}</p>
      </div>
      {autos.canRequest && autos.available && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>
          {autos.fetchedAt ? "Baixar de novo" : "Baixar processo"}
        </Button>
      )}
      {confirming && (
        <ConfirmDialog
          title="Baixar o processo pelo Legalmail?"
          description="Usa créditos do Legalmail."
          confirmLabel="Baixar processo"
          onConfirm={ask}
          onClose={() => setConfirming(false)}
        >
          <AutosCostNotes limit={autos.limit} />
        </ConfirmDialog>
      )}
    </Panel>
  );
}
