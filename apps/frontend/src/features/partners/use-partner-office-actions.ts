"use client";

import { useRefresh } from "@/lib/hooks/use-refresh";
import { useCallback, useMemo } from "react";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { changePartnerShareAction, createPartnerAction, savePartnerDefaultLawyerAction, setPartnerStatusAction, updatePartnerAction } from "@/server/domain/organizations/actions";
import { useToast } from "@/store/ui-store";
import type { ID } from "@/types";

type Notice = { title: string; description?: string };

/** Cadastro e gestão de escritório parceiro no BACKEND (ADMIN). Banco primeiro; depois recarrega do servidor. */
export function usePartnerOfficeActions() {
  const refresh = useRefresh();
  const toast = useToast();
  const failed = useActionFeedback();

  const run = useCallback(
    async <T>(call: () => Promise<ActionResult<T>>, success: Notice, failure: string, reload = true): Promise<ActionResult<T>> => {
      const result = await callAction(call);
      if (!result.ok) {
        if (!result.error.fieldErrors) failed(result, failure);
        return result;
      }
      toast({ tone: "success", ...success });
      if (reload) refresh();
      return result;
    },
    [failed, toast, refresh],
  );

  return useMemo(
    () => ({
      create: (input: Record<string, unknown>) =>
        run(
          () => createPartnerAction(input),
          { title: "Parceiro cadastrado", description: "Convide o responsável em Configurações → Equipe, escolhendo o escritório." },
          "Não foi possível cadastrar o parceiro.",
          false,
        ),
      update: (id: ID, patch: Record<string, unknown>) => run(() => updatePartnerAction({ id, patch }), { title: "Dados do parceiro atualizados" }, "Não foi possível salvar."),
      setStatus: (id: ID, status: "ACTIVE" | "SUSPENDED" | "INACTIVE") =>
        run(() => setPartnerStatusAction({ id, status }), { title: "Situação do parceiro atualizada" }, "Não foi possível alterar a situação."),
      changeShare: (id: ID, partnershipPercentage: number, ownerPercentage: number) =>
        run(
          () => changePartnerShareAction({ id, partnershipPercentage, ownerPercentage }),
          { title: "Divisão atualizada", description: "Vale para os casos criados a partir de agora. Os casos já criados mantêm a divisão anterior." },
          "Não foi possível alterar a divisão.",
        ),
      /** Advogado padrão (097, 112). O aviso diz quantos casos parados foram para a análise automática. */
      saveDefaultLawyer: async (id: ID, lawyerId: ID | null) => {
        const result = await callAction(() => savePartnerDefaultLawyerAction({ id, lawyerId }));
        if (!result.ok) {
          failed(result, "Não foi possível salvar as configurações do parceiro.");
          return result;
        }
        const { queued } = result.data;
        toast({
          tone: "success",
          title: "Configurações do parceiro salvas",
          description: !lawyerId
            ? "Sem advogado padrão: casos novos deste parceiro sem advogado ficam parados e o Administrador é avisado."
            : queued > 0
              ? `${queued} ${queued === 1 ? "caso parado foi" : "casos parados foram"} para a análise automática. Os casos sem responsável agora são do advogado escolhido.`
              : "Os casos deste parceiro sem responsável, e os próximos, ficam com o advogado escolhido.",
        });
        refresh();
        return result;
      },
    }),
    [run, failed, toast, refresh],
  );
}
