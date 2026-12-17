"use client";

import { useEffect, useRef, useState } from "react";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { listReviewSelectionAction } from "@/server/domain/reviews/actions";
import type { ReviewGroupDTO, ReviewListItem } from "@/server/domain/reviews/dto";
import { useToast } from "@/store/ui-store";
import { reviewGroupSelectionInput, reviewQueryToSelectionInput, type ReviewListQuery } from "../list-query";
import { allState, clearGroup, emptySelection, groupKeyOf, groupState, selectAll, selectGroup, toggleItems, type SelectionState } from "../selection";

/**
 * Os quadradinhos da fila: um conjunto só para linhas, grupos e "Selecionar
 * tudo", que continua valendo ao trocar de página ou entre grupos e lista.
 * Mudar um filtro desmarca tudo. Os quadradinhos só aparecem no modo de
 * seleção (`active`), que começa em "Selecionar múltiplos" e termina ao
 * cancelar ou depois da decisão.
 */
export function useReviewSelection(query: ReviewListQuery, isAdmin: boolean) {
  const failed = useActionFeedback();
  const toast = useToast();
  const key = JSON.stringify(reviewQueryToSelectionInput(query));
  const [stored, setStored] = useState<SelectionState>(() => emptySelection(key));
  const [active, setActive] = useState(false);
  /** "all" ou a chave do grupo que está sendo lido do servidor. */
  const [loading, setLoading] = useState<string | null>(null);
  const state = stored.key === key ? stored : emptySelection(key);
  const keyRef = useRef(key);
  useEffect(() => {
    keyRef.current = key;
  });

  const update = (fn: (s: SelectionState) => SelectionState) => setStored((s) => fn(s.key === key ? s : emptySelection(key)));

  async function load(target: string, input: Record<string, unknown>) {
    setLoading(target);
    const r = await callAction(() => listReviewSelectionAction(input));
    setLoading(null);
    // O filtro mudou enquanto lia: a resposta é de outra fila.
    if (keyRef.current !== key) return undefined;
    if (!r.ok) {
      failed(r, "Não foi possível selecionar os itens.");
      return undefined;
    }
    return r.data;
  }

  const nothing = () => toast({ tone: "info", title: "Nada para marcar aqui", description: "Estes itens são decididos um a um: abra cada um para ler." });

  return {
    state,
    loading,
    active,
    start: () => setActive(true),
    cancel: () => {
      setActive(false);
      setStored(emptySelection(key));
    },
    toggle: (item: ReviewListItem, checked: boolean) => update((s) => toggleItems(s, [item], checked, isAdmin)),
    async toggleGroup(group: ReviewGroupDTO) {
      if (groupState(state, group) === "all") return update((s) => clearGroup(s, group.key));
      const data = await load(group.key, reviewGroupSelectionInput(query, group));
      if (!data) return;
      // Só o que é mesmo deste grupo, mesmo que a resposta traga mais.
      const items = data.items.filter((i) => groupKeyOf(i) === group.key);
      const next = selectGroup(state, group.key, items, isAdmin);
      if (next.groupSizes.get(group.key) === 0) nothing();
      update((s) => selectGroup(s, group.key, items, isAdmin));
    },
    async toggleAll() {
      if (allState(state) === "all") return setStored(emptySelection(key));
      const data = await load("all", JSON.parse(key));
      if (!data) return;
      const next = selectAll(key, data, isAdmin);
      if (next.items.size === 0) nothing();
      setStored(next);
    },
  };
}

export type ReviewSelectionControl = ReturnType<typeof useReviewSelection>;
