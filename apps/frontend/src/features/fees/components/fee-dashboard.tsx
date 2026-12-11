"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, BadgeCheck, Briefcase, CircleAlert, FilterX, HandCoins, Hourglass, Scale, Wallet } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatCurrency, pluralize } from "@/lib/formatting";
import type { ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Button } from "@/components/ui/button";
import { Stat } from "@/components/ui/display";
import { Select } from "@/components/ui/form";
import type { FeeDashboardDTO } from "@/server/domain/fees/dto";
import {
  MONTH_OPTIONS,
  dashboardHref,
  hasFilters,
  partnerOptions,
  periodLabel,
  selectedMonthKey,
  selectedPartnerName,
  type DashboardFilters,
} from "../dashboard";
import { CaseValueByPartnerChart, ExpectedVsReceivedChart, FeesByPartnerChart, MonthlyFeesChart } from "./fee-charts";

/**
 * Visão geral do Financeiro do escritório (094/095), como um painel do Power
 * BI: ano, mês e parceiro no topo, e todos os indicadores e gráficos mudam
 * juntos. Os filtros ficam na URL e os números vêm somados do banco.
 *
 * Período: valor das ações, previsto e falta receber são dos processos
 * distribuídos no período (sem data de distribuição, a de cadastro); o
 * recebido é pela data do lançamento. A situação atual (acerto, aguardando,
 * contestados) só segue o parceiro.
 */
export function FeeDashboard({ dashboard, filters, recebimentosHref }: { dashboard: ActionResult<FeeDashboardDTO>; filters: DashboardFilters; recebimentosHref: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(filters);

  function apply(next: DashboardFilters) {
    startTransition(() => {
      setShown(next);
      router.replace(dashboardHref(next), { scroll: false });
    });
  }

  return (
    <div className="space-y-5">
      <FilterBar filters={shown} options={dashboard.ok ? dashboard.data.options : undefined} onChange={apply} pending={pending} />
      <div aria-busy={pending || undefined} className={cn("space-y-5 transition-opacity", pending && "pointer-events-none opacity-60")}>
        {dashboard.ok ? (
          <Board d={dashboard.data} filters={filters} recebimentosHref={recebimentosHref} />
        ) : (
          <ActionErrorState error={dashboard} title="Não foi possível carregar o painel do financeiro." />
        )}
      </div>
    </div>
  );
}

function FilterBar({ filters, options, onChange, pending }: { filters: DashboardFilters; options?: FeeDashboardDTO["options"]; onChange: (f: DashboardFilters) => void; pending: boolean }) {
  const years = (options?.years ?? []).map((y) => ({ value: String(y), label: String(y) }));
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3 shadow-hairline" role="search" aria-label="Filtros do painel">
      <span className="text-[12px] font-medium text-muted">Filtrar</span>
      <Select
        className="w-[150px]"
        aria-label="Ano"
        placeholder="Todos os anos"
        options={years}
        value={filters.year ? String(filters.year) : ""}
        onChange={(e) => onChange({ ...filters, year: e.target.value ? Number(e.target.value) : undefined, month: e.target.value ? filters.month : undefined })}
      />
      <Select
        className="w-[160px]"
        aria-label="Mês"
        placeholder="Todos os meses"
        options={MONTH_OPTIONS}
        disabled={!filters.year}
        title={filters.year ? undefined : "Escolha um ano para filtrar por mês"}
        value={filters.month ? String(filters.month) : ""}
        onChange={(e) => onChange({ ...filters, month: e.target.value ? Number(e.target.value) : undefined })}
      />
      <Select
        className="w-[260px]"
        aria-label="Parceiro"
        placeholder="Todos os parceiros"
        options={options ? partnerOptions(options) : []}
        value={filters.partner ?? ""}
        onChange={(e) => onChange({ ...filters, partner: e.target.value || undefined })}
      />
      {hasFilters(filters) && (
        <Button variant="ghost" size="sm" icon={<FilterX className="size-4" aria-hidden />} onClick={() => onChange({})}>
          Limpar filtros
        </Button>
      )}
      {pending && <span className="text-[12px] text-subtle">Atualizando…</span>}
    </div>
  );
}

function Board({ d, filters, recebimentosHref }: { d: FeeDashboardDTO; filters: DashboardFilters; recebimentosHref: string }) {
  const period = periodLabel(filters);
  const partner = selectedPartnerName(filters, d.options);
  const pct = d.expectedTotal > 0 ? Math.round((d.receivedTotal / d.expectedTotal) * 100) : 0;
  const scope = filters.year ? `distribuídos ${period}` : "";
  return (
    <>
      {(filters.year || partner) && (
        <p className="text-[13px] text-muted">
          Mostrando {filters.year ? period.replace(/^em /, "") : "todo o período"}
          {partner ? ` · ${partner}` : ""}.
          {filters.year && " Valor das ações e previsto seguem a data de distribuição do processo (sem ela, a de cadastro); o recebido segue a data do lançamento."}
        </p>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Valor total das ações"
          value={formatCurrency(d.caseValueTotal)}
          icon={Scale}
          hint={`Soma do valor da causa de ${pluralize(d.processCount, "processo", "processos")}${scope ? ` ${scope}` : ""}`}
        />
        <Stat
          label="Honorários previstos"
          value={formatCurrency(d.expectedTotal)}
          icon={Briefcase}
          tone="gold"
          hint={
            <>
              Contratual {formatCurrency(d.contractualExpected)} · sucumbência {formatCurrency(d.succumbencyExpected)}
              <span className="block">
                Escritório {formatCurrency(d.expectedOwner)} · parceiros {formatCurrency(d.expectedPartner)}
              </span>
            </>
          }
        />
        <Stat
          label={filters.year ? `Recebido ${period}` : "Recebido"}
          value={formatCurrency(d.receivedTotal)}
          icon={HandCoins}
          tone="success"
          href={recebimentosHref}
          hint={
            <>
              Escritório {formatCurrency(d.receivedOwner)} · parceiros {formatCurrency(d.receivedPartner)}
              <span className="block">Lançamentos confirmados, pela data do lançamento</span>
            </>
          }
        />
        <Stat
          label="Falta receber"
          value={formatCurrency(d.openTotal)}
          icon={Wallet}
          hint={
            <>
              {d.expectedTotal > 0 ? `Dos processos do recorte, ${pct}% do previsto já entrou` : "Sem valor previsto neste recorte"}
              <span className="block">{pluralize(d.processesWithEntries, "processo com lançamento", "processos com lançamento")}</span>
            </>
          }
        />
        <Stat
          label="A repassar aos parceiros"
          value={formatCurrency(d.iOwe)}
          icon={ArrowLeftRight}
          tone={d.iOwe > 0 ? "warning" : "neutral"}
          hint={d.iOwe > 0 ? "Situação atual. Lance o repasse no processo" : "Situação atual: nada pendente"}
        />
        <Stat
          label="A receber dos parceiros"
          value={formatCurrency(d.owedToMe)}
          icon={ArrowLeftRight}
          tone={d.owedToMe > 0 ? "info" : "neutral"}
          hint={d.processesOpen > 0 ? `${pluralize(d.processesOpen, "processo", "processos")} com acerto em aberto` : "Situação atual: acertos em dia"}
        />
        <Stat
          label="Aguardando sua confirmação"
          value={String(d.awaitingMe)}
          icon={Hourglass}
          tone={d.awaitingMe > 0 ? "warning" : "neutral"}
          href={`${recebimentosHref}${recebimentosHref.includes("?") ? "&" : "?"}aguardando=1`}
          hint={d.awaitingOther > 0 ? `${pluralize(d.awaitingOther, "lançamento seu aguarda", "lançamentos seus aguardam")} o parceiro` : "Nenhum lançamento seu pendente"}
        />
        <Stat
          label="Contestados"
          value={String(d.contested)}
          icon={d.contested > 0 ? CircleAlert : BadgeCheck}
          tone={d.contested > 0 ? "danger" : "neutral"}
          hint={d.contested > 0 ? "Corrija ou cancele o lançamento" : "Nenhum"}
        />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <MonthlyFeesChart
          data={d.monthly}
          title={filters.year ? `Honorários recebidos por mês em ${filters.year}` : "Honorários recebidos por mês (últimos 12 meses)"}
          selectedMonth={selectedMonthKey(filters)}
        />
        <ExpectedVsReceivedChart data={d.byType} />
        <CaseValueByPartnerChart data={d.byPartner} selected={filters.partner} />
        <FeesByPartnerChart data={d.byPartner} selected={filters.partner} />
      </div>
    </>
  );
}
