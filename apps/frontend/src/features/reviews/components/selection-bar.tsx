"use client";

import { CheckCircle2, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { pluralize } from "@/lib/formatting";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { MAX_SELECT_ALL_REVIEWS, type BulkDecision } from "@/server/domain/reviews/bulk-rules";
import { allState, type SelectionState } from "../selection";

/**
 * A linha "Selecionar tudo", no topo da fila. Com algo marcado, mostra quantos
 * são e os botões de decidir, e acompanha a rolagem da página.
 */
export function SelectionBar({
  state,
  total,
  showAll,
  loading,
  disabled,
  onToggleAll,
  onClear,
  onDecide,
}: {
  state: SelectionState;
  /** Itens na fila com os filtros atuais. */
  total?: number;
  /** Em "Todas" não há "Selecionar tudo": a lista mistura o que já foi decidido. */
  showAll: boolean;
  loading: boolean;
  disabled?: boolean;
  onToggleAll: () => void;
  onClear: () => void;
  onDecide: (decision: BulkDecision) => void;
}) {
  const count = state.items.size;
  const check = allState(state);
  if (!showAll && count === 0) return null;
  return (
    <div
      role="group"
      aria-label="Seleção"
      className={cn("sticky top-[var(--header-height)] z-10 flex min-h-[49px] flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-2", count > 0 ? "bg-navy-50 shadow-sm" : "bg-surface-muted")}
    >
      {showAll && (
        <Checkbox
          label={<span className="font-medium">{loading ? "Selecionando…" : `Selecionar tudo${total !== undefined ? ` (${total})` : ""}`}</span>}
          className="-m-2 items-center p-2 [&>input]:mt-0"
          checked={check === "all"}
          indeterminate={check === "some"}
          disabled={disabled || loading}
          onChange={onToggleAll}
        />
      )}
      <p aria-live="polite" className="text-[12.5px] text-muted">
        {count > 0 && <span className="font-semibold text-foreground">{pluralize(count, "marcado", "marcados")}</span>}
        {check === "all" && state.all && state.all.skipped > 0 && ` · ${pluralize(state.all.skipped, "ficou de fora: abra para ler e decidir", "ficaram de fora: abra cada um para ler e decidir")}`}
        {check === "all" && state.all?.truncated && ` · entram os ${MAX_SELECT_ALL_REVIEWS} primeiros da fila; repita depois de decidir`}
      </p>
      {count > 0 && (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onClear}>
            Desmarcar
          </Button>
          <Button size="sm" variant="danger" icon={<XCircle className="size-3.5" aria-hidden />} disabled={disabled || loading} onClick={() => onDecide("REJECTED")}>
            Rejeitar
          </Button>
          <Button size="sm" icon={<CheckCircle2 className="size-3.5" aria-hidden />} disabled={disabled || loading} onClick={() => onDecide("APPROVED")}>
            Aprovar
          </Button>
        </div>
      )}
    </div>
  );
}
