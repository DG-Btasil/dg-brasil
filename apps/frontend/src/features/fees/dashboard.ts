import type { FeeDashboardDTO, FeeDashboardPartnerDTO } from "@/server/domain/fees/dto";
import { WITHOUT_PARTNER } from "@/server/domain/fees/schemas";

/**
 * Regras puras do painel do Financeiro (094/095). Fora dos componentes "use
 * client" de propósito: a página (servidor), a tela e os testes usam as mesmas.
 * Os filtros moram na URL (`?ano=2026&mes=3&parceiro=<id>`): recarregar ou
 * mandar o link mostra o mesmo recorte.
 */

export const TOP_PARTNERS = 8;
export const NO_PARTNER = WITHOUT_PARTNER;

export interface DashboardFilters {
  year?: number;
  month?: number;
  /** Id do parceiro ou NO_PARTNER. */
  partner?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** URL → filtros. O que não for válido é ignorado; mês sem ano não vale. */
export function dashboardFiltersFromSearchParams(params: Record<string, string | string[] | undefined>): DashboardFilters {
  const year = Number(first(params.ano));
  const month = Number(first(params.mes));
  const partner = first(params.parceiro);
  const f: DashboardFilters = {};
  if (Number.isInteger(year) && year >= 2000 && year <= 2100) {
    f.year = year;
    if (Number.isInteger(month) && month >= 1 && month <= 12) f.month = month;
  }
  if (partner && (partner === NO_PARTNER || UUID.test(partner))) f.partner = partner;
  return f;
}

/** Filtros → endereço da visão geral (a aba padrão do Financeiro). */
export function dashboardHref(f: DashboardFilters): string {
  const q = new URLSearchParams();
  if (f.year) q.set("ano", String(f.year));
  if (f.year && f.month) q.set("mes", String(f.month));
  if (f.partner) q.set("parceiro", f.partner);
  const s = q.toString();
  return s ? `/financeiro?${s}` : "/financeiro";
}

export const hasFilters = (f: DashboardFilters) => Boolean(f.year || f.partner);

const MONTH_NAMES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
export const MONTH_OPTIONS = MONTH_NAMES.map((m, i) => ({ value: String(i + 1), label: m[0].toUpperCase() + m.slice(1) }));

/** "em 2026", "em março de 2026" ou "em todo o período". */
export function periodLabel(f: DashboardFilters): string {
  if (!f.year) return "em todo o período";
  return f.month ? `em ${MONTH_NAMES[f.month - 1]} de ${f.year}` : `em ${f.year}`;
}

/** "YYYY-MM" do mês filtrado (para destacar a barra no gráfico mensal). */
export const selectedMonthKey = (f: DashboardFilters) => (f.year && f.month ? `${f.year}-${String(f.month).padStart(2, "0")}` : undefined);

export const partnerLabel = (p: Pick<FeeDashboardPartnerDTO, "partnerOrganizationId" | "name">) => (p.partnerOrganizationId ? (p.name ?? "Parceiro") : "Sem parceiro");

/** Opções do filtro de parceiro: em ordem alfabética e "Sem parceiro" no fim. */
export function partnerOptions(options: FeeDashboardDTO["options"]) {
  const partners = [...options.partners].map((p) => ({ value: p.id, label: p.name })).sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  return options.hasWithoutPartner ? [...partners, { value: NO_PARTNER, label: "Sem parceiro (só o escritório)" }] : partners;
}

/** Nome do parceiro filtrado, para os textos da tela. */
export function selectedPartnerName(f: DashboardFilters, options: FeeDashboardDTO["options"]): string | undefined {
  if (!f.partner) return undefined;
  if (f.partner === NO_PARTNER) return "Sem parceiro";
  return options.partners.find((p) => p.id === f.partner)?.name ?? "Parceiro";
}

export interface PartnerPoint {
  /** Id do parceiro, NO_PARTNER ou "rest" (Demais parceiros). */
  key: string;
  name: string;
  caseValue: number;
  expected: number;
  received: number;
}

/**
 * Os maiores N e o resto somado em "Demais parceiros" (nunca uma cor nova por
 * parceiro). O parceiro filtrado entra sempre, mesmo fora dos N, para a tela
 * poder destacá-lo.
 */
export function topPartners(rows: FeeDashboardPartnerDTO[], key: "caseValueTotal" | "expectedTotal", selected?: string, n = TOP_PARTNERS): PartnerPoint[] {
  const keyOf = (r: FeeDashboardPartnerDTO) => r.partnerOrganizationId ?? NO_PARTNER;
  const sorted = [...rows].filter((r) => r[key] > 0 || r.receivedTotal > 0).sort((a, b) => b[key] - a[key]);
  const top = sorted.slice(0, n);
  const extra = selected ? sorted.slice(n).find((r) => keyOf(r) === selected) : undefined;
  if (extra) top.push(extra);
  const rest = sorted.slice(n).filter((r) => r !== extra);
  const points: PartnerPoint[] = top.map((r) => ({ key: keyOf(r), name: partnerLabel(r), caseValue: r.caseValueTotal, expected: r.expectedTotal, received: r.receivedTotal }));
  if (rest.length > 0) {
    const sum = (k: "caseValueTotal" | "expectedTotal" | "receivedTotal") => Math.round(rest.reduce((s, r) => s + r[k], 0) * 100) / 100;
    points.push({ key: "rest", name: `Demais parceiros (${rest.length})`, caseValue: sum("caseValueTotal"), expected: sum("expectedTotal"), received: sum("receivedTotal") });
  }
  return points;
}
