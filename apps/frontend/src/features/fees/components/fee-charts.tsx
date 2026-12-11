"use client";

import { Bar, BarChart, CartesianGrid, Cell, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { formatCurrency, formatCurrencyCompact } from "@/lib/formatting";
import type { FeeDashboardDTO, FeeDashboardPartnerDTO } from "@/server/domain/fees/dto";
import { CHART_AXIS_TICK, CHART_CURSOR, CHART_GRID_STROKE, CHART_LEGEND_STYLE, CHART_TOOLTIP_LABEL_STYLE, CHART_TOOLTIP_STYLE } from "@/features/finance/components/chart-theme";
import { TOP_PARTNERS, topPartners, type PartnerPoint } from "../dashboard";
import { FEE_TYPE_LABEL } from "../labels";

/**
 * Gráficos do painel do Financeiro (094/095). Cores fixas por significado,
 * nunca pela posição: contratual azul, sucumbência dourado, outros
 * cinza-azulado; previsto cinza-azulado e recebido azul. O dourado tem pouco
 * contraste com o fundo: por isso todo gráfico tem legenda, dica ao passar o
 * mouse e o resumo em texto para leitor de tela.
 *
 * Filtro cruzado (como no Power BI): o mês ou o parceiro escolhido fica com a
 * cor cheia e os demais ficam claros, sem mudar de cor.
 */
const COLOR = {
  CONTRACTUAL: "var(--chart-8)",
  SUCCUMBENCY: "var(--chart-3)",
  OTHER: "var(--chart-4)",
  expected: "var(--chart-4)",
  received: "var(--chart-8)",
} as const;

/** Espaço de 2px entre segmentos empilhados (contorno da cor do fundo). */
const GAP = { stroke: "var(--surface)", strokeWidth: 2 } as const;
const DIM = 0.3;

const MONTH_LABEL = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" });
const monthLabel = (month: string) => MONTH_LABEL.format(new Date(`${month}-01T00:00:00Z`)).replace(". de ", "/").replace(".", "");
const money = (v: unknown) => formatCurrency(Number(v));
const opacity = (selected: string | undefined, key: string) => (!selected || selected === key ? 1 : DIM);

function Empty({ children }: { children: string }) {
  return <p className="py-10 text-center text-[13px] text-muted">{children}</p>;
}

/** Recebido por mês, empilhado por tipo (lançamentos confirmados). `selectedMonth`: "YYYY-MM" em destaque. */
export function MonthlyFeesChart({ data, title, selectedMonth }: { data: FeeDashboardDTO["monthly"]; title: string; selectedMonth?: string }) {
  const points = data.map((d) => ({ label: monthLabel(d.month), ...d }));
  const any = data.some((d) => d.contractual + d.succumbency + d.other > 0);
  const summary = points.map((d) => `${d.label}: contratual ${money(d.contractual)}, sucumbência ${money(d.succumbency)}, outros ${money(d.other)}`).join("; ");
  const series = [
    { key: "contractual", name: "Contratual", color: COLOR.CONTRACTUAL },
    { key: "succumbency", name: "Sucumbência", color: COLOR.SUCCUMBENCY },
    { key: "other", name: "Outros", color: COLOR.OTHER },
  ] as const;
  return (
    <Panel>
      <PanelHeader title={title} description="Lançamentos confirmados, pela data do lançamento, por tipo." as="h3" />
      <PanelBody>
        {!any ? (
          <Empty>Nenhum honorário confirmado neste período.</Empty>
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
                  {series.map((s, i) => (
                    <Bar key={s.key} dataKey={s.key} name={s.name} stackId="m" fill={s.color} {...GAP} radius={i === series.length - 1 ? [4, 4, 0, 0] : undefined} maxBarSize={22}>
                      {points.map((p) => (
                        <Cell key={p.month} fillOpacity={opacity(selectedMonth, p.month)} />
                      ))}
                    </Bar>
                  ))}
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
  const points = data
    .filter((d) => d.feeType !== "OTHER" || d.received > 0)
    .map((d) => ({ name: FEE_TYPE_LABEL[d.feeType].replace("Honorário de ", "").replace("Honorário ", ""), ...d }));
  const any = points.some((d) => d.expected + d.received > 0);
  const summary = points.map((d) => `${d.name}: previsto ${money(d.expected)}, recebido ${money(d.received)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Previsto × recebido por tipo" description="Previsto: 30% (ou o fixado) e 10% de sucumbência sobre o valor dos processos do período. Recebido: confirmado no período." as="h3" />
      <PanelBody>
        {!any ? (
          <Empty>Sem valores previstos ou recebidos neste recorte.</Empty>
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

function PartnerBars({ points, dataKeys, selected }: { points: PartnerPoint[]; dataKeys: { key: "caseValue" | "expected" | "received"; name: string; color: string }[]; selected?: string }) {
  return (
    <div style={{ height: barsHeight(points.length) + (dataKeys.length > 1 ? 24 : 0) }} aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart accessibilityLayer={false} data={points} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }} barCategoryGap={dataKeys.length > 1 ? "24%" : "30%"} barGap={2}>
          <CartesianGrid horizontal={false} stroke={CHART_GRID_STROKE} />
          <XAxis type="number" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(v: number) => formatCurrencyCompact(v)} />
          <YAxis type="category" dataKey="name" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={170} />
          <Tooltip formatter={money} contentStyle={CHART_TOOLTIP_STYLE} labelStyle={CHART_TOOLTIP_LABEL_STYLE} cursor={CHART_CURSOR} />
          {dataKeys.length > 1 && <Legend wrapperStyle={CHART_LEGEND_STYLE} iconType="circle" iconSize={8} />}
          {dataKeys.map((d) => (
            <Bar key={d.key} dataKey={d.key} name={d.name} fill={d.color} radius={[0, 4, 4, 0]} maxBarSize={dataKeys.length > 1 ? 12 : 16}>
              {points.map((p) => (
                <Cell key={p.key} fillOpacity={opacity(selected, p.key)} />
              ))}
            </Bar>
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Valor das ações por parceiro (soma do valor da causa dos processos do período). Uma série: sem legenda. */
export function CaseValueByPartnerChart({ data, selected }: { data: FeeDashboardPartnerDTO[]; selected?: string }) {
  const points = topPartners(data, "caseValueTotal", selected).filter((p) => p.caseValue > 0);
  const summary = points.map((p) => `${p.name}: ${money(p.caseValue)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Valor das ações por parceiro" description={`Soma do valor da causa dos processos do período. Os ${TOP_PARTNERS} maiores; o parceiro filtrado fica em destaque.`} as="h3" />
      <PanelBody>
        {points.length === 0 ? (
          <Empty>Nenhum processo com valor da causa neste período.</Empty>
        ) : (
          <figure>
            <PartnerBars points={points} selected={selected} dataKeys={[{ key: "caseValue", name: "Valor das ações", color: COLOR.received }]} />
            <figcaption className="sr-only">{summary}</figcaption>
          </figure>
        )}
      </PanelBody>
    </Panel>
  );
}

/** Honorários por parceiro: previsto × recebido, os 8 maiores pelo previsto. */
export function FeesByPartnerChart({ data, selected }: { data: FeeDashboardPartnerDTO[]; selected?: string }) {
  const points = topPartners(data, "expectedTotal", selected);
  const summary = points.map((p) => `${p.name}: previsto ${money(p.expected)}, recebido ${money(p.received)}`).join("; ");
  return (
    <Panel>
      <PanelHeader title="Honorários por parceiro" description={`Previsto × recebido no período. Os ${TOP_PARTNERS} maiores; o parceiro filtrado fica em destaque.`} as="h3" />
      <PanelBody>
        {points.length === 0 ? (
          <Empty>Sem honorários previstos ou recebidos neste período.</Empty>
        ) : (
          <figure>
            <PartnerBars
              points={points}
              selected={selected}
              dataKeys={[
                { key: "expected", name: "Previsto", color: COLOR.expected },
                { key: "received", name: "Recebido", color: COLOR.received },
              ]}
            />
            <figcaption className="sr-only">{summary}</figcaption>
          </figure>
        )}
      </PanelBody>
    </Panel>
  );
}
