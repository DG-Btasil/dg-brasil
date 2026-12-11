"use client";

import { useCallback, useMemo } from "react";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { useRefresh } from "@/lib/hooks/use-refresh";
import {
  cancelFeeEntryAction,
  createFeeEntryAction,
  decideFeeEntryAction,
  finalizeProcessFeesAction,
  reopenProcessFeesAction,
  saveProcessFeeTermsAction,
  setProcessFeeSplitAction,
  updateFeeEntryAction,
} from "@/server/domain/fees/actions";
import type { FinalizeResultDTO } from "@/server/domain/fees/dto";
import { useToast } from "@/store/ui-store";

type Notice = { title: string; description?: string };

/**
 * Mutações dos honorários do processo (093), sempre pelo servidor. Sem UI
 * otimista: a página recarrega do servidor depois da resposta.
 */
export function useFeeActions() {
  const refresh = useRefresh();
  const toast = useToast();
  const failed = useActionFeedback();

  const run = useCallback(
    async <T>(call: () => Promise<ActionResult<T>>, success: Notice | null, failure: string): Promise<ActionResult<T>> => {
      const result = await callAction(call);
      if (!result.ok) {
        if (!result.error.fieldErrors) failed(result, failure);
        return result;
      }
      if (success) toast({ tone: "success", ...success });
      refresh();
      return result;
    },
    [failed, toast, refresh],
  );

  return useMemo(
    () => ({
      create: (input: Record<string, unknown>) =>
        run(() => createFeeEntryAction(input), { title: "Lançamento registrado", description: "A outra parte foi avisada para confirmar." }, "Não foi possível lançar."),
      update: (input: Record<string, unknown>) =>
        run(() => updateFeeEntryAction(input), { title: "Lançamento corrigido", description: "Ele volta a aguardar a confirmação da outra parte." }, "Não foi possível corrigir."),
      decide: (entryId: string, confirm: boolean, reason?: string) =>
        run(() => decideFeeEntryAction({ entryId, confirm, reason }), { title: confirm ? "Lançamento confirmado" : "Lançamento contestado" }, "Não foi possível registrar a resposta."),
      cancel: (entryId: string, reason: string) => run(() => cancelFeeEntryAction({ entryId, reason }), { title: "Lançamento cancelado" }, "Não foi possível cancelar."),
      saveTerms: (processId: string, finalValue: number | null, contractualPercentage: number | null) =>
        run(() => saveProcessFeeTermsAction({ processId, finalValue, contractualPercentage }), { title: "Valores do processo salvos" }, "Não foi possível salvar os valores."),
      setSplit: (processId: string, partnerPercentage: number, reason: string) =>
        run(() => setProcessFeeSplitAction({ processId, partnerPercentage, reason }), { title: "Divisão alterada", description: "Vale para o caso inteiro; o parceiro foi avisado." }, "Não foi possível mudar a divisão."),
      /** Sem toast de sucesso quando volta só com avisos: a tela mostra os avisos. */
      finalize: async (processId: string, confirmWarnings: boolean): Promise<ActionResult<FinalizeResultDTO>> => {
        const r = await callAction(() => finalizeProcessFeesAction({ processId, confirmWarnings }));
        if (!r.ok) {
          failed(r, "Não foi possível finalizar o processo.");
          return r;
        }
        if (r.data.finalized) {
          toast({ tone: "success", title: "Processo finalizado", description: "Ele foi para Recebido." });
          refresh();
        }
        return r;
      },
      reopen: (processId: string, reason: string) =>
        run(() => reopenProcessFeesAction({ processId, reason }), { title: "Processo reaberto", description: "Ele voltou ao status de antes da finalização." }, "Não foi possível reabrir."),
    }),
    [run, failed, toast, refresh],
  );
}
