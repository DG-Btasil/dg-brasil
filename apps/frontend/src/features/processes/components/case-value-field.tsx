"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FileSearch, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatCurrency, formatDateTime } from "@/lib/formatting";
import { usePermission } from "@/features/auth/hooks";
import { requestCaseValueLookupAction } from "@/server/domain/processes/actions";
import type { ProcessInternalDTO } from "@/server/domain/processes/dto";
import { useToast } from "@/store/ui-store";
import { caseValueStatus } from "../case-value";

/**
 * Valor da causa na ficha do processo (083): o valor, de onde ele veio (DJEN,
 * petição inicial ou digitado) e, sem valor, o aviso para a equipe preencher.
 * "Buscar na petição inicial" pede ao agente na hora (o servidor confere o papel).
 */
export function CaseValueField({ process: p }: { process: ProcessInternalDTO }) {
  const router = useRouter();
  const toast = useToast();
  const failed = useActionFeedback();
  const canEdit = usePermission("processes.edit");
  const [asking, setAsking] = useState(false);
  const status = caseValueStatus(p.caseValue, p.caseValueOrigin);

  async function ask() {
    setAsking(true);
    const r = await callAction(() => requestCaseValueLookupAction({ id: p.id }));
    setAsking(false);
    if (!r.ok) return failed(r, "Não foi possível pedir a busca ao agente.");
    toast({ tone: "success", title: "Busca pedida ao agente", description: "O valor entra no processo assim que o agente ler a petição inicial." });
    router.refresh();
  }

  return (
    <div className="space-y-1">
      <span className="tabular">{p.caseValue !== undefined ? formatCurrency(p.caseValue) : "—"}</span>
      {status && (
        <p className={status.tone === "warning" ? "text-[12px] leading-snug text-warning" : "text-[12px] leading-snug text-muted"}>
          {status.tone === "searching" && <Loader2 className="mr-1 inline size-3 animate-spin align-[-2px]" aria-hidden />}
          {status.label}
          {p.caseValueOrigin?.setAt && status.tone === "source" && <> · {formatDateTime(p.caseValueOrigin.setAt)}</>}
        </p>
      )}
      {status?.detail && <p className="text-[11.5px] leading-snug text-subtle" title={status.detail}>{status.detail}</p>}
      {canEdit && status?.tone !== "searching" && p.caseValueOrigin && (
        <Button size="sm" variant="link" icon={<FileSearch className="size-3.5" aria-hidden />} loading={asking} onClick={ask} className="text-[12px]">
          Buscar na petição inicial
        </Button>
      )}
    </div>
  );
}
