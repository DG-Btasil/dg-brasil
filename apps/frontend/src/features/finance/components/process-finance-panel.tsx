"use client";

import { useMemo } from "react";
import type { ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState } from "@/components/feedback/states";
import type { Page } from "@/server/core/pagination";
import type { ExpenseDTO, ProcessFinanceDetailDTO } from "@/server/domain/finance/dto";
import type { ProcessFeesDTO } from "@/server/domain/fees/dto";
import { ProcessFeesPanel } from "@/features/fees/components/process-fees-panel";
import { DEFAULT_EXPENSE_QUERY } from "../list-query";
import { ExpensesPanel } from "./expenses-panel";

/**
 * Aba "Financeiro" do processo (ADMIN, `finance.view`): honorários lançados
 * (093: entradas, repasses, acerto e finalização) e despesas.
 * `initial` vem de `getProcessFinanceAction({ processId })` no Server
 * Component (ver `loadProcessFinance`). Depois de cada mudança a página
 * recarrega do servidor (router.refresh) e os totais chegam novos.
 */
export function ProcessFinancePanel({ processId, initial, fees }: { processId: string; initial: ActionResult<ProcessFinanceDetailDTO>; fees?: ActionResult<ProcessFeesDTO> }) {
  // Identidade estável por resposta do servidor: useServerList recomeça quando ela muda.
  const expenses = useMemo<ActionResult<Page<ExpenseDTO>> | null>(() => (initial.ok ? { ok: true, data: initial.data.expenses, requestId: initial.requestId } : null), [initial]);

  if (!initial.ok) {
    if (initial.error.code === "NOT_FOUND") return <EmptyState compact title="Financeiro indisponível para este processo." description="O processo pode ter sido excluído." />;
    return <ActionErrorState error={initial} title="Não foi possível carregar o financeiro do processo." />;
  }
  return (
    <div className="space-y-5">
      {/* 093: honorários lançados (entradas, repasses, acerto e finalização). O contrato com parcelas saiu da tela. */}
      {fees && <ProcessFeesPanel initial={fees} />}
      {expenses && (
        <ExpensesPanel
          processId={processId}
          initialQuery={DEFAULT_EXPENSE_QUERY}
          initialResult={expenses}
          title="Despesas do processo"
          description="Custas, advogado contratado, perícia/avaliação, audiência, deslocamento e cartório."
        />
      )}
    </div>
  );
}
