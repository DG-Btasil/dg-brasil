"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatCurrency, formatDateTime } from "@/lib/formatting";
import { usePermission } from "@/features/auth/hooks";
import { checkCaseValueAction } from "@/server/domain/processes/actions";
import type { ProcessInternalDTO } from "@/server/domain/processes/dto";
import { useToast } from "@/store/ui-store";
import { caseValueCheckLine, caseValueCheckToast, caseValueStatus } from "../case-value";
import { CaseValueBadge } from "./case-value-badge";

const CHECK_TONE = {
  success: "text-success",
  warning: "text-warning",
  muted: "text-muted",
  searching: "text-muted",
} as const;

/**
 * Valor da causa na ficha do processo (083/084): o valor com a bolinha da
 * origem (✓ DJEN, documento = petição inicial, lápis = digitado), de onde ele
 * veio, o resultado da conferência e o botão "Conferir valor da causa" (DJEN
 * na hora; se o DJEN não informar, o agente lê a petição inicial).
 */
export function CaseValueField({ process: p }: { process: ProcessInternalDTO }) {
  const router = useRouter();
  const toast = useToast();
  const failed = useActionFeedback();
  const canEdit = usePermission("processes.edit");
  const [checking, setChecking] = useState(false);
  const status = caseValueStatus(p.caseValue, p.caseValueOrigin);
  const check = caseValueCheckLine(p.caseValueOrigin);
  const busy = p.caseValueOrigin?.lookup === "SEARCHING" || p.caseValueOrigin?.check === "PENDING" || p.caseValueOrigin?.check === "AGENT";

  async function conferir() {
    setChecking(true);
    const r = await callAction(() => checkCaseValueAction({ id: p.id }));
    setChecking(false);
    if (!r.ok) return failed(r, "Não foi possível conferir o valor da causa.");
    toast(caseValueCheckToast(r.data));
    router.refresh();
  }

  return (
    <div className="space-y-1">
      <span className="inline-flex items-center gap-1.5">
        <span className="tabular">{p.caseValue !== undefined ? formatCurrency(p.caseValue) : "—"}</span>
        {p.caseValue !== undefined && <CaseValueBadge source={p.caseValueOrigin?.source} />}
      </span>
      {status && (
        <p className={status.tone === "warning" ? "text-[12px] leading-snug text-warning" : "text-[12px] leading-snug text-muted"}>
          {status.tone === "searching" && <Loader2 className="mr-1 inline size-3 animate-spin align-[-2px]" aria-hidden />}
          {status.label}
          {p.caseValueOrigin?.setAt && status.tone === "source" && <> · {formatDateTime(p.caseValueOrigin.setAt)}</>}
        </p>
      )}
      {status?.detail && <p className="text-[11.5px] leading-snug text-subtle" title={status.detail}>{status.detail}</p>}
      {check && (
        <p className={`text-[12px] leading-snug ${CHECK_TONE[check.tone]}`}>
          {check.tone === "searching" && <Loader2 className="mr-1 inline size-3 animate-spin align-[-2px]" aria-hidden />}
          {check.text}
          {check.detail && <span className="block text-[11.5px] text-subtle">{check.detail}</span>}
        </p>
      )}
      {canEdit && p.caseValueOrigin && p.cnj && !busy && (
        <Button size="sm" variant="link" icon={<ShieldCheck className="size-3.5" aria-hidden />} loading={checking} onClick={conferir} className="text-[12px]">
          Conferir valor da causa
        </Button>
      )}
    </div>
  );
}
