import type { FeeEntryStatus, FeeType } from "@/server/domain/fees/schemas";

/**
 * Filtros da lista de Recebimentos (093). Fica fora do componente "use client"
 * porque a página (Server Component) também os usa: o que é exportado de um
 * arquivo "use client" vira referência de cliente no servidor e não pode ser
 * chamado lá.
 */
export interface FeeListFilters {
  awaitingMe: boolean;
  status: FeeEntryStatus | "";
  type: FeeType | "TRANSFER" | "";
  search: string;
  page: number;
}

export const DEFAULT_FEE_FILTERS: FeeListFilters = { awaitingMe: false, status: "", type: "", search: "", page: 1 };
export const FEE_PAGE_SIZE = 25;

/** Filtros da tela → entrada da action (pura, testável). */
export function feeListInput(f: FeeListFilters) {
  return {
    awaitingMe: f.awaitingMe || undefined,
    status: f.status || undefined,
    kind: f.type === "TRANSFER" ? "TRANSFER" : f.type ? "ENTRY" : undefined,
    feeType: f.type && f.type !== "TRANSFER" ? f.type : undefined,
    search: f.search.trim() || undefined,
    page: f.page,
    pageSize: FEE_PAGE_SIZE,
  };
}
