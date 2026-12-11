"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { formatCurrency, formatCurrencyCompact } from "@/lib/formatting";
import type { FeeDashboardDTO, FeeDashboardPartnerDTO } from "@/server/domain/fees/dto";
import { CHART_AXIS_TICK, CHART_CURSOR, CHART_GRID_STROKE, CHART_LEGEND_STYLE, CHART_TOOLTIP_LABEL_STYLE, CHART_TOOLTIP_STYLE } from "@/features/finance/components/chart-theme";
import { TOP_PARTNERS, topPartners } from "../dashboard";
import { FEE_TYPE_LABEL } from "../labels";

/**
 * Gráficos do painel do Financeiro (094). Cores fixas por significado, nunca
 * pela posição: contratual azul, sucumbência dourado, outros cinza-azulado;
 * previsto cinza-azulado e recebido azul. O dourado tem pouco contraste com o
 * fundo: por isso todo gráfico tem legenda, dica ao passar o mouse e o resumo
 * em texto para leitor de tela.
 */
const COLOR = {
  CONTRACTUAL: "var(--chart-8)",
  SUCCUMBENCY: "var(--chart-3)",
  OTHER: "var(--chart-4)",
  expected: "var(--chart-4)",
  received: "var(--chart-8)",
} as const;

/** Espaço de 2px entre segmentos e barras vizinhas (contorno da cor do fundo). */
const GAP = { stroke: "var(--surface)", strokeWidth: 2 } as const;

const MONTH_LABEL = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" });
const monthLabel = (month: string) => MONTH_LABEL.format(new Date(`${month}-01T00:00:00Z`)).replace(". de ", "/").replace(".", "");
const money = (v: unknown) => formatCurrency(Number(v));

function Empty({ children }: { children: string }) {
  return <p className="py-10 text-center text-[13px] text-muted">{children}</p>;
}

/** Recebido por mês, empilhado por tipo de honorário (lançamentos confirmados). */
export function MonthlyFeesChart({ data }: { data: FeeDashboardDTO["monthly"] }) {
  const points = data.map((d) => ({ label: monthLabel(d.month), ...d }));
  const any = data.some((d) => d.contractual + d.succumbency + d.other > 0);
  const summary = points.map((d) => `${d.label}: contratual ${money(d.contractual)}, sucumbência ${money(d.succumbency)}, outros ${money(d.other)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Honorários recebidos por mês" description="Lançamentos confirmados nos últimos 12 meses, por tipo." as="h3" />
      <PanelBody>
        {!any ? (
          <Empty>Nenhum honorário confirmado nos últimos 12 meses.</Empty>
        ) : (
          <figure>
            <div className="h-[240px]" aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer={false} data={points} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="28%">
                  <CartesianGrid vertical={false} stroke={CHART_GRID_STROKE} />
                  <XAxis dataKey="label" tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_GRID_STROKE }} />
                  <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={64} tickFormatter={(v: number) => formatCurrencyCompact(v)} />
                  <Tooltip formatter={money} contentStyle={CHART_TOOLTIP_STYLE} labelStyle={CHART_TOOLTIP_LABEL_STYLE} cursor={CHART_CURSOR} />
                  <Legend wrapperStyle={CHART_LEGEND_STYLE} iconType="circle" iconSize={8} />
                  <Bar dataKey="contractual" name="Contratual" stackId="m" fill={COLOR.CONTRACTUAL} {...GAP} maxBarSize={22} />
                  <Bar dataKey="succumbency" name="Sucumbência" stackId="m" fill={COLOR.SUCCUMBENCY} {...GAP} maxBarSize={22} />
                  <Bar dataKey="other" name="Outros" stackId="m" fill={COLOR.OTHER} {...GAP} radius={[4, 4, 0, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <figcaption className="sr-only">{summary}</figcaption>
          </figure>
        )}
      </PanelBody>
    </Panel>
  );
}

/** Previsto × recebido por tipo. "Outros" só aparece se houver recebido (não tem previsto). */
export function ExpectedVsReceivedChart({ data }: { data: FeeDashboardDTO["byType"] }) {
  const points = data.filter((d) => d.feeType !== "OTHER" || d.received > 0).map((d) => ({ name: FEE_TYPE_LABEL[d.feeType].replace("Honorário de ", "").replace("Honorário ", ""), ...d }));
  const any = points.some((d) => d.expected + d.received > 0);
  const summary = points.map((d) => `${d.name}: previsto ${money(d.expected)}, recebido ${money(d.received)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Previsto × recebido por tipo" description="Previsto: 30% (ou o fixado) e 10% de sucumbência sobre o valor de cada processo. Recebido: confirmado." as="h3" />
      <PanelBody>
        {!any ? (
          <Empty>Sem valores previstos ou recebidos ainda.</Empty>
        ) : (
          <figure>
            <div className="h-[240px]" aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer={false} data={points} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="32%" barGap={2}>
                  <CartesianGrid vertical={false} stroke={CHART_GRID_STROKE} />
                  <XAxis dataKey="name" tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_GRID_STROKE }} />
                  <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={64} tickFormatter={(v: number) => formatCurrencyCompact(v)} />
                  <Tooltip formatter={money} contentStyle={CHART_TOOLTIP_STYLE} labelStyle={CHART_TOOLTIP_LABEL_STYLE} cursor={CHART_CURSOR} />
                  <Legend wrapperStyle={CHART_LEGEND_STYLE} iconType="circle" iconSize={8} />
                  <Bar dataKey="expected" name="Previsto" fill={COLOR.expected} radius={[4, 4, 0, 0]} maxBarSize={40} />
                  <Bar dataKey="received" name="Recebido" fill={COLOR.received} radius={[4, 4, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <figcaption className="sr-only">{summary}</figcaption>
          </figure>
        )}
      </PanelBody>
    </Panel>
  );
}

const barsHeight = (n: number) => Math.max(160, n * 36 + 48);

/** Valor das ações por parceiro (soma do valor da causa), os 8 maiores. Uma série: sem legenda. */
export function CaseValueByPartnerChart({ data }: { data: FeeDashboardPartnerDTO[] }) {
  const points = topPartners(data, "caseValueTotal").filter((p) => p.caseValue > 0);
  const summary = points.map((p) => `${p.name}: ${money(p.caseValue)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Valor das ações por parceiro" description={`Soma do valor da causa dos processos de cada parceiro. Os ${TOP_PARTNERS} maiores.`} as="h3" />
      <PanelBody>
        {points.length === 0 ? (
          <Empty>Nenhum processo com valor da causa.</Empty>
        ) : (
          <figure>
            <div style={{ height: barsHeight(points.length) }} aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer={false} data={points} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }} barCategoryGap="30%">
                  <CartesianGrid horizontal={false} stroke={CHART_GRID_STROKE} />
                  <XAxis type="number" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(v: number) => formatCurrencyCompact(v)} />
                  <YAxis type="category" dataKey="name" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={170} />
                  <Tooltip formatter={money} contentStyle={CHART_TOOLTIP_STYLE} labelStyle={CHART_TOOLTIP_LABEL_STYLE} cursor={CHART_CURSOR} />
                  <Bar dataKey="caseValue" name="Valor das ações" fill={COLOR.received} radius={[0, 4, 4, 0]} maxBarSize={16} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <figcaption className="sr-only">{summary}</figcaption>
          </figure>
        )}
      </PanelBody>
    </Panel>
  );
}

/** Honorários por parceiro: previsto × recebido, os 8 maiores pelo previsto. */
export function FeesByPartnerChart({ data }: { data: FeeDashboardPartnerDTO[] }) {
  const points = topPartners(data, "expectedTotal");
  const summary = points.map((p) => `${p.name}: previsto ${money(p.expected)}, recebido ${money(p.received)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Honorários por parceiro" description={`Previsto × recebido nos processos de cada parceiro. Os ${TOP_PARTNERS} maiores.`} as="h3" />
      <PanelBody>
        {points.length === 0 ? (
          <Empty>Sem honorários previstos ou recebidos ainda.</Empty>
        ) : (
          <figure>
            <div style={{ height: barsHeight(points.length) + 24 }} aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer={false} data={points} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }} barCategoryGap="24%" barGap={2}>
                  <CartesianGrid horizontal={false} stroke={CHART_GRID_STROKE} />
                  <XAxis type="number" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(v: number) => formatCurrencyCompact(v)} />
                  <YAxis type="category" dataKey="name" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={170} />
                  <Tooltip formatter={money} contentStyle={CHART_TOOLTIP_STYLE} labelStyle={CHART_TOOLTIP_LABEL_STYLE} cursor={CHART_CURSOR} />
                  <Legend wrapperStyle={CHART_LEGEND_STYLE} iconType="circle" iconSize={8} />
                  <Bar dataKey="expected" name="Previsto" fill={COLOR.expected} radius={[0, 4, 4, 0]} maxBarSize={12} />
                  <Bar dataKey="received" name="Recebido" fill={COLOR.received} radius={[0, 4, 4, 0]} maxBarSize={12} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <figcaption className="sr-only">{summary}</figcaption>
          </figure>
        )}
      </PanelBody>
    </Panel>
  );
}
