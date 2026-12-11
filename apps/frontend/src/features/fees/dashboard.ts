import type { FeeDashboardDTO, FeeDashboardPartnerDTO } from "@/server/domain/fees/dto";

/**
 * Regras puras do painel do Financeiro (094). Fora dos componentes "use
 * client" de propósito: servidor, cliente e testes usam as mesmas.
 */

export const TOP_PARTNERS = 8;
/** Valor do filtro para os processos sem parceiro. */
export const NO_PARTNER = "sem-parceiro";

export const partnerLabel = (p: Pick<FeeDashboardPartnerDTO, "partnerOrganizationId" | "name">) => (p.partnerOrganizationId ? (p.name ?? "Parceiro") : "Sem parceiro");

/** Os maiores N e o resto somado em "Demais parceiros" (nunca uma cor nova por parceiro). */
export function topPartners(rows: FeeDashboardPartnerDTO[], key: "caseValueTotal" | "expectedTotal", n = TOP_PARTNERS) {
  const sorted = [...rows].filter((r) => r[key] > 0 || r.receivedTotal > 0).sort((a, b) => b[key] - a[key]);
  const top = sorted.slice(0, n).map((r) => ({ name: partnerLabel(r), caseValue: r.caseValueTotal, expected: r.expectedTotal, received: r.receivedTotal }));
  const rest = sorted.slice(n);
  if (rest.length > 0) {
    const sum = (k: "caseValueTotal" | "expectedTotal" | "receivedTotal") => Math.round(rest.reduce((s, r) => s + r[k], 0) * 100) / 100;
    top.push({ name: `Demais parceiros (${rest.length})`, caseValue: sum("caseValueTotal"), expected: sum("expectedTotal"), received: sum("receivedTotal") });
  }
  return top;
}

/** Opções do filtro do card: parceiros em ordem alfabética e, se houver, "Sem parceiro" no fim. */
export function partnerOptions(rows: FeeDashboardPartnerDTO[]) {
  const partners = rows
    .filter((r) => r.partnerOrganizationId)
    .map((r) => ({ value: r.partnerOrganizationId as string, label: partnerLabel(r) }))
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  return rows.some((r) => !r.partnerOrganizationId) ? [...partners, { value: NO_PARTNER, label: "Sem parceiro (só o escritório)" }] : partners;
}

/** O que o card "Valor total das ações" mostra para o filtro escolhido ("" = todos). */
export function caseValueFor(d: Pick<FeeDashboardDTO, "byPartner" | "caseValueTotal" | "processCount" | "expectedTotal" | "receivedTotal">, filter: string) {
  if (!filter) return { caseValue: d.caseValueTotal, processCount: d.processCount, expected: d.expectedTotal, received: d.receivedTotal };
  const row = d.byPartner.find((r) => (filter === NO_PARTNER ? !r.partnerOrganizationId : r.partnerOrganizationId === filter));
  return { caseValue: row?.caseValueTotal ?? 0, processCount: row?.processCount ?? 0, expected: row?.expectedTotal ?? 0, received: row?.receivedTotal ?? 0 };
}
