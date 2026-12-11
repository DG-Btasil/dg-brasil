"use client";

import { useId, useState } from "react";
import { ArrowLeftRight, BadgeCheck, Briefcase, CircleAlert, HandCoins, Hourglass, Scale, Wallet } from "lucide-react";
import { formatCurrency, pluralize } from "@/lib/formatting";
import type { ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Stat } from "@/components/ui/display";
import { Select } from "@/components/ui/form";
import type { FeeDashboardDTO, FeeSummaryDTO } from "@/server/domain/fees/dto";
import { caseValueFor, partnerOptions } from "../dashboard";
import { CaseValueByPartnerChart, ExpectedVsReceivedChart, FeesByPartnerChart, MonthlyFeesChart } from "./fee-charts";

/**
 * Visão geral do Financeiro do escritório (094): os indicadores antigos que
 * valiam (valor total das ações, previsto, recebido, falta receber) e os dos
 * lançamentos de honorários (acerto com os parceiros, aguardando, contestados),
 * com os gráficos. Tudo somado no banco.
 */
export function FeeDashboard({ dashboard, summary, recebimentosHref }: { dashboard: ActionResult<FeeDashboardDTO>; summary: ActionResult<FeeSummaryDTO>; recebimentosHref: string }) {
  if (!dashboard.ok) return <ActionErrorState error={dashboard} title="Não foi possível carregar o painel do financeiro." />;
  const d = dashboard.data;
  const pct = d.expectedTotal > 0 ? Math.round((d.receivedTotal / d.expectedTotal) * 100) : 0;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <CaseValueCard data={d} />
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
          label="Recebido"
          value={formatCurrency(d.receivedTotal)}
          icon={HandCoins}
          tone="success"
          href={recebimentosHref}
          hint={
            <>
              Escritório {formatCurrency(d.receivedOwner)} · parceiros {formatCurrency(d.receivedPartner)}
              <span className="block">Lançamentos confirmados, todo o período</span>
            </>
          }
        />
        <Stat
          label="Falta receber"
          value={formatCurrency(d.openTotal)}
          icon={Wallet}
          hint={
            <>
              {d.expectedTotal > 0 ? `${pct}% do previsto já recebido` : "Sem valor previsto ainda"}
              <span className="block">{pluralize(d.processesWithEntries, "processo com lançamento", "processos com lançamento")}</span>
            </>
          }
        />
        <OperationalStats summary={summary} recebimentosHref={recebimentosHref} />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <MonthlyFeesChart data={d.monthly} />
        <ExpectedVsReceivedChart data={d.byType} />
        <CaseValueByPartnerChart data={d.byPartner} />
        <FeesByPartnerChart data={d.byPartner} />
      </div>
    </div>
  );
}

/** "Valor total das ações" com o filtro por parceiro dentro do card (sem ir ao banco: a divisão por parceiro já veio). */
function CaseValueCard({ data }: { data: FeeDashboardDTO }) {
  const [partner, setPartner] = useState("");
  const selectId = useId();
  const v = caseValueFor(data, partner);
  const options = partnerOptions(data.byPartner);
  return (
    <div className="rounded-lg border border-line bg-surface px-5 py-4 shadow-hairline">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-muted">Valor total das ações</span>
        <Scale className="size-4 text-subtle" aria-hidden />
      </div>
      <div className="mt-2 font-serif text-[30px] font-medium leading-none tabular text-navy" aria-live="polite">
        {formatCurrency(v.caseValue)}
      </div>
      <div className="mt-2 text-[12px] text-muted">
        Soma do valor da causa de {pluralize(v.processCount, "processo", "processos")}
        {partner && (
          <span className="block">
            Previsto {formatCurrency(v.expected)} · recebido {formatCurrency(v.received)}
          </span>
        )}
      </div>
      <label htmlFor={selectId} className="sr-only">
        Filtrar o valor das ações por parceiro
      </label>
      <Select id={selectId} className="mt-3 h-8 text-[12.5px]" placeholder="Todos os parceiros" options={options} value={partner} onChange={(e) => setPartner(e.target.value)} />
    </div>
  );
}

/** Segunda linha: o dia a dia dos lançamentos (acerto, aguardando, contestados). */
function OperationalStats({ summary, recebimentosHref }: { summary: ActionResult<FeeSummaryDTO>; recebimentosHref: string }) {
  if (!summary.ok) {
    return (
      <div className="md:col-span-2 xl:col-span-4">
        <ActionErrorState error={summary} title="Não foi possível carregar os lançamentos." />
      </div>
    );
  }
  const s = summary.data;
  return (
    <>
      <Stat
        label="A repassar aos parceiros"
        value={formatCurrency(s.iOwe)}
        icon={ArrowLeftRight}
        tone={s.iOwe > 0 ? "warning" : "neutral"}
        hint={s.iOwe > 0 ? "Lance o repasse no processo" : "Nada pendente"}
      />
      <Stat
        label="A receber dos parceiros"
        value={formatCurrency(s.owedToMe)}
        icon={ArrowLeftRight}
        tone={s.owedToMe > 0 ? "info" : "neutral"}
        hint={s.processesOpen > 0 ? `${pluralize(s.processesOpen, "processo", "processos")} com acerto em aberto` : "Acertos em dia"}
      />
      <Stat
        label="Aguardando sua confirmação"
        value={String(s.awaitingMe)}
        icon={Hourglass}
        tone={s.awaitingMe > 0 ? "warning" : "neutral"}
        href={`${recebimentosHref}${recebimentosHref.includes("?") ? "&" : "?"}aguardando=1`}
        hint={s.awaitingOther > 0 ? `${pluralize(s.awaitingOther, "lançamento seu aguarda", "lançamentos seus aguardam")} o parceiro` : "Nenhum lançamento seu pendente"}
      />
      <Stat
        label="Contestados"
        value={String(s.contested)}
        icon={s.contested > 0 ? CircleAlert : BadgeCheck}
        tone={s.contested > 0 ? "danger" : "neutral"}
        hint={s.contested > 0 ? "Corrija ou cancele o lançamento" : "Nenhum"}
      />
    </>
  );
}
