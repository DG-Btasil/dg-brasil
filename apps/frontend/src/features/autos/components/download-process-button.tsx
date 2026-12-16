"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { DownloadCloud } from "lucide-react";
import { Can } from "@/components/layout/guards";
import { Callout } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, MaskedInput } from "@/components/ui/form";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { isCnjFormat } from "@/lib/validation";
import { findProcessAutosAction, requestProcessAutosAction } from "@/server/domain/autos/actions";
import type { FoundProcessAutosDTO } from "@/server/domain/autos/dto";
import { useToast } from "@/store/ui-store";
import { AutosCostNotes, autosBusy, autosDetail } from "./autos-info";

/** "Baixar processo": digita o número, confere de quem é e quanto custa, confirma (104). */
export function DownloadProcessButton({ onRequested }: { onRequested?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Can permission="analyses.start">
      <Button variant="secondary" icon={<DownloadCloud className="size-4" aria-hidden />} onClick={() => setOpen(true)}>
        Baixar processo
      </Button>
      {open && <DownloadProcessDialog onClose={() => setOpen(false)} onRequested={onRequested} />}
    </Can>
  );
}

function DownloadProcessDialog({ onClose, onRequested }: { onClose: () => void; onRequested?: () => void }) {
  const failed = useActionFeedback();
  const toast = useToast();
  const [cnj, setCnj] = useState("");
  const [found, setFound] = useState<FoundProcessAutosDTO | null>(null);
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState(false);
  const canDownload = found !== null && found.autos.available && found.autos.canRequest && !autosBusy(found.autos);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (working) return;
    if (!found) return find();
    if (!canDownload) return;
    setWorking(true);
    const r = await callAction(() => requestProcessAutosAction({ processId: found.processId }));
    setWorking(false);
    if (!r.ok) return failed(r, "Não foi possível pedir o processo.");
    toast({ tone: "success", title: "Processo pedido ao Legalmail", description: "O PDF entra nos documentos do caso quando chegar." });
    onRequested?.();
    onClose();
  }

  async function find() {
    setWorking(true);
    const r = await callAction(() => findProcessAutosAction({ cnj }));
    setWorking(false);
    if (r.ok) setFound(r.data);
    else setError(r.error.fieldErrors?.cnj?.[0] ?? r.error.message);
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !working && onClose()}
      size="sm"
      title="Baixar processo"
      description="Pelo Legalmail. Usa créditos: nada é baixado antes de você confirmar."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={working}>
            Cancelar
          </Button>
          <Button type="submit" form="baixar-processo" loading={working} disabled={found ? !canDownload : !isCnjFormat(cnj)}>
            {!found ? "Continuar" : found.autos.fetchedAt ? "Baixar de novo" : "Baixar processo"}
          </Button>
        </>
      }
    >
      <form id="baixar-processo" onSubmit={submit} className="space-y-4">
        <Field label="Número do processo" error={error}>
          {(p) => (
            <MaskedInput
              {...p}
              mask="cnj"
              placeholder="0000000-00.0000.0.00.0000"
              value={cnj}
              disabled={working}
              autoFocus
              onChange={(e) => {
                setCnj(e.target.value);
                setFound(null);
                setError(undefined);
              }}
            />
          )}
        </Field>
        {found && (
          <div className="space-y-3" aria-live="polite">
            <p className="text-[13px] text-foreground">
              <Link href={`/processos/${found.processId}?aba=documentos`} className="font-semibold text-navy hover:underline underline-offset-2">
                {found.title}
              </Link>
              {found.autos.status && <span className="mt-0.5 block text-[12.5px] text-muted">{autosDetail(found.autos)}</span>}
            </p>
            {!found.autos.available ? (
              <Callout tone="warning">O Legalmail não está pronto: confira o token em DG Brasil → Integrações.</Callout>
            ) : autosBusy(found.autos) ? (
              <Callout tone="info">Este processo já está sendo baixado.</Callout>
            ) : (
              <>
                {found.autos.fetchedAt && <Callout tone="warning">Já existe uma cópia deste processo no DG Brasil. Baixar de novo é cobrado outra vez.</Callout>}
                <AutosCostNotes limit={found.autos.limit} />
              </>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}
