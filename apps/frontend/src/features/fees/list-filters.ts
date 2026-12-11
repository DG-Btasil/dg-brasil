import { FEE_ENTRY_STATUSES, FEE_TYPES, WITHOUT_PARTNER, type FeeEntryStatus, type FeeSide, type FeeType } from "@/server/domain/fees/schemas";

/**
 * Filtros da aba Lançamentos (093/096). Fora do componente "use client"
 * porque a página (Server Component) também os usa: o que é exportado de um
 * arquivo "use client" vira referência de cliente no servidor e não pode ser
 * chamado lá. Os filtros moram na URL: lançar, recarregar ou mandar o link
 * mantém o recorte.
 */
export interface FeeListFilters {
  awaitingMe: boolean;
  status: FeeEntryStatus | "";
  /** Tipo de honorário ou "TRANSFER" (repasse). */
  type: FeeType | "TRANSFER" | "";
  search: string;
  page: number;
  /** Quem recebeu (entrada) ou enviou (repasse). */
  side: FeeSide | "";
  /** Só no escritório: id do parceiro ou WITHOUT_PARTNER. */
  partner: string;
  from: string;
  to: string;
}

export const DEFAULT_FEE_FILTERS: FeeListFilters = { awaitingMe: false, status: "", type: "", search: "", page: 1, side: "", partner: "", from: "", to: "" };
export const FEE_PAGE_SIZE = 25;

/** Filtros da tela → entrada da action (pura, testável). */
export function feeListInput(f: FeeListFilters) {
  return {
    awaitingMe: f.awaitingMe || undefined,
    status: f.status || undefined,
    kind: f.type === "TRANSFER" ? "TRANSFER" : f.type ? "ENTRY" : undefined,
    feeType: f.type && f.type !== "TRANSFER" ? f.type : undefined,
    search: f.search.trim() || undefined,
    side: f.side || undefined,
    partnerId: f.partner && f.partner !== WITHOUT_PARTNER ? f.partner : undefined,
    withoutPartner: f.partner === WITHOUT_PARTNER || undefined,
    from: f.from || undefined,
    to: f.to || undefined,
    page: f.page,
    pageSize: FEE_PAGE_SIZE,
  };
}

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TYPES: readonly string[] = [...FEE_TYPES, "TRANSFER"];

/** URL → filtros (o que não for válido é ignorado). */
export function feeFiltersFromSearchParams(params: Params): FeeListFilters {
  const status = one(params.situacao);
  const type = one(params.tipo);
  const side = one(params.lado);
  const partner = one(params.parceiro);
  const from = one(params.de);
  const to = one(params.ate);
  const page = Number(one(params.pagina));
  return {
    awaitingMe: one(params.aguardando) === "1",
    status: (FEE_ENTRY_STATUSES as readonly string[]).includes(status) ? (status as FeeEntryStatus) : "",
    type: TYPES.includes(type) ? (type as FeeListFilters["type"]) : "",
    search: one(params.busca).slice(0, 200),
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
    side: side === "OWNER" || side === "PARTNER" ? side : "",
    partner: partner === WITHOUT_PARTNER || UUID.test(partner) ? partner : "",
    from: ISO.test(from) ? from : "",
    to: ISO.test(to) ? to : "",
  };
}

/**
 * Filtros → endereço. `base` é a aba (escritório: `/financeiro?aba=lancamentos`;
 * parceiro: `/financeiro`). Só entra o que difere do padrão.
 */
export function feeListHref(base: string, f: FeeListFilters): string {
  const q = new URLSearchParams();
  if (f.search.trim()) q.set("busca", f.search.trim());
  if (f.type) q.set("tipo", f.type);
  if (f.status) q.set("situacao", f.status);
  if (f.side) q.set("lado", f.side);
  if (f.partner) q.set("parceiro", f.partner);
  if (f.from) q.set("de", f.from);
  if (f.to) q.set("ate", f.to);
  if (f.awaitingMe) q.set("aguardando", "1");
  if (f.page > 1) q.set("pagina", String(f.page));
  const s = q.toString();
  if (!s) return base;
  return `${base}${base.includes("?") ? "&" : "?"}${s}`;
}

/** Há algum filtro além do padrão (para mostrar "Limpar filtros")? */
export const hasFeeFilters = (f: FeeListFilters) => feeListHref("", { ...f, page: 1 }) !== "";
