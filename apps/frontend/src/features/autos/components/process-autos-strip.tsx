"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { DownloadCloud } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Panel } from "@/components/ui/panel";
import { callAction } from "@/lib/actions/result";
import { getProcessAutosAction } from "@/server/domain/autos/actions";
import type { ProcessAutosDTO } from "@/server/domain/autos/dto";
import { AUTOS_STATUS_LABEL, AUTOS_STATUS_TONE } from "../labels";
import { autosBusy, autosDetail } from "./autos-info";

/**
 * Situação do download dos autos deste processo (104). Só mostra: quem pede é o
 * botão "Baixar processo", no topo da ficha. Some enquanto nada foi pedido.
 */
export function ProcessAutosStrip({ processId }: { processId: string }) {
  const router = useRouter();
  const [autos, setAutos] = useState<ProcessAutosDTO | null>(null);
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

  if (!autos?.status) return null;
  return (
    <Panel className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
      <DownloadCloud className="size-4 shrink-0 text-navy-700" aria-hidden />
      <div className="min-w-0 flex-1 text-[13px]" aria-live="polite">
        <span className="mr-2 font-semibold text-foreground">Autos do processo</span>
        <Badge tone={AUTOS_STATUS_TONE[autos.status]}>{AUTOS_STATUS_LABEL[autos.status]}</Badge>
        <p className="mt-0.5 text-[12.5px] text-muted">{autosDetail(autos)}</p>
      </div>
    </Panel>
  );
}
