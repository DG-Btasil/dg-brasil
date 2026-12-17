"use client";

import { CheckCircle2, XCircle } from "lucide-react";
import { pluralize } from "@/lib/formatting";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { MAX_SELECT_ALL_REVIEWS, type BulkDecision } from "@/server/domain/reviews/bulk-rules";
import { allState, type SelectionState } from "../selection";

/**
 * A barra do modo de seleção, no topo da fila: "Selecionar tudo", quantos estão
 * marcados e os botões de decidir. Acompanha a rolagem da página.
 */
export function SelectionBar({
  state,
  total,
  loading,
  disabled,
  onToggleAll,
  onCancel,
  onDecide,
}: {
  state: SelectionState;
  /** Itens na fila com os filtros atuais. */
  total?: number;
  loading: boolean;
  disabled?: boolean;
  onToggleAll: () => void;
  onCancel: () => void;
  onDecide: (decision: BulkDecision) => void;
}) {
  const count = state.items.size;
  const check = allState(state);
  return (
    <div
      role="group"
      aria-label="Seleção"
      className="animate-panel-down sticky top-[var(--header-height)] z-10 flex min-h-[49px] flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-navy-50 px-5 py-2 shadow-sm"
    >
      <Checkbox
        label={<span className="font-medium">{loading ? "Selecionando…" : `Selecionar tudo${total !== undefined ? ` (${total})` : ""}`}</span>}
        className="-m-2 items-center p-2 [&>input]:mt-0 [&>input]:size-[18px]"
        checked={check === "all"}
        indeterminate={check === "some"}
        disabled={disabled || loading}
        onChange={onToggleAll}
        // O botão "Selecionar múltiplos" some ao ser clicado: o teclado continua daqui.
        autoFocus
      />
      <p aria-live="polite" className="text-[12.5px] text-muted">
        {count > 0 ? <span className="font-semibold text-foreground">{pluralize(count, "marcado", "marcados")}</span> : "Marque os itens que quer decidir juntos."}
        {check === "all" && state.all && state.all.skipped > 0 && ` · ${pluralize(state.all.skipped, "ficou de fora: abra para ler e decidir", "ficaram de fora: abra cada um para ler e decidir")}`}
        {check === "all" && state.all?.truncated && ` · entram os ${MAX_SELECT_ALL_REVIEWS} primeiros da fila; repita depois de decidir`}
      </p>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button size="sm" variant="danger" icon={<XCircle className="size-3.5" aria-hidden />} disabled={disabled || loading || count === 0} onClick={() => onDecide("REJECTED")}>
          Rejeitar
        </Button>
        <Button size="sm" icon={<CheckCircle2 className="size-3.5" aria-hidden />} disabled={disabled || loading || count === 0} onClick={() => onDecide("APPROVED")}>
          Aprovar
        </Button>
      </div>
    </div>
  );
}
