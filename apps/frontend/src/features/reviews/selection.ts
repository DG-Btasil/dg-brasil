import { bulkSelectable } from "@/server/domain/reviews/bulk-rules";
import type { ReviewListItem, ReviewSelectionDTO } from "@/server/domain/reviews/dto";

/**
 * Os quadradinhos da fila de Revisões, a parte pura. Uma seleção só para a
 * tela inteira: marcar uma linha, um grupo ou "Selecionar tudo" mexe no mesmo
 * conjunto, que atravessa as páginas. Só entra item que dá para decidir em
 * conjunto (`bulkSelectable`); documento e análise são abertos um a um.
 */
export interface SelectionState {
  /** Os filtros em que foi marcada. Mudou o filtro, a seleção não vale mais: ninguém decide o que não está vendo. */
  key: string;
  items: ReadonlyMap<string, ReviewListItem>;
  /** Quantos itens marcáveis cada grupo tem, para os grupos já lidos do servidor. */
  groupSizes: ReadonlyMap<string, number>;
  /** Resposta do último "Selecionar tudo". */
  all?: { selectable: number; skipped: number; total: number; truncated: boolean };
}

export type CheckState = "none" | "some" | "all";

export const emptySelection = (key: string): SelectionState => ({ key, items: new Map(), groupSizes: new Map() });

/** A chave do grupo em que a fila mostra o item (a mesma que o banco devolve em `ReviewGroupDTO.key`). */
export const groupKeyOf = (item: Pick<ReviewListItem, "agentRunId" | "legalCaseId">): string =>
  item.agentRunId ? `run:${item.agentRunId}` : `case:${item.legalCaseId ?? ""}`;

/** Marca ou desmarca itens; o que não pode ser decidido em conjunto é ignorado. */
export function toggleItems(state: SelectionState, items: readonly ReviewListItem[], checked: boolean, isAdmin: boolean): SelectionState {
  const next = new Map(state.items);
  for (const item of items) {
    if (!checked) next.delete(item.id);
    else if (bulkSelectable(item, isAdmin)) next.set(item.id, item);
  }
  return { ...state, items: next };
}

/** Grupo lido do servidor: marca tudo o que dá e guarda quantos são. */
export function selectGroup(state: SelectionState, groupKey: string, items: readonly ReviewListItem[], isAdmin: boolean): SelectionState {
  const size = items.filter((i) => bulkSelectable(i, isAdmin)).length;
  return { ...toggleItems(state, items, true, isAdmin), groupSizes: new Map(state.groupSizes).set(groupKey, size) };
}

export function clearGroup(state: SelectionState, groupKey: string): SelectionState {
  return { ...state, items: new Map([...state.items].filter(([, item]) => groupKeyOf(item) !== groupKey)) };
}

/** "Selecionar tudo": a fila inteira com os filtros atuais, de todas as páginas. */
export function selectAll(key: string, selection: ReviewSelectionDTO, isAdmin: boolean): SelectionState {
  const state = toggleItems(emptySelection(key), selection.items, true, isAdmin);
  const groupSizes = new Map<string, number>();
  for (const item of selection.items) {
    const group = groupKeyOf(item);
    groupSizes.set(group, (groupSizes.get(group) ?? 0) + (state.items.has(item.id) ? 1 : 0));
  }
  return {
    ...state,
    groupSizes,
    all: { selectable: state.items.size, skipped: selection.items.length - state.items.size, total: selection.total, truncated: selection.truncated },
  };
}

export function allState(state: SelectionState): CheckState {
  if (state.items.size === 0) return "none";
  return state.all && state.items.size >= state.all.selectable ? "all" : "some";
}

/** Sem leitura do servidor, o grupo conta as propostas do cabeçalho (documento e análise não entram). */
export function groupState(state: SelectionState, group: { key: string; proposals: number }): CheckState {
  let selected = 0;
  for (const item of state.items.values()) if (groupKeyOf(item) === group.key) selected++;
  if (selected === 0) return "none";
  return selected >= (state.groupSizes.get(group.key) ?? group.proposals) ? "all" : "some";
}

/** O grupo tem o que marcar? (Lido do servidor, vale a conta exata.) */
export function groupSelectable(state: SelectionState, group: { key: string; proposals: number; open: number }): boolean {
  return (state.groupSizes.get(group.key) ?? Math.min(group.proposals, group.open)) > 0;
}
