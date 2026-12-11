"use client";

import { ArrowLeftRight, BadgeCheck, CircleAlert, Hourglass, Landmark, Wallet } from "lucide-react";
import { formatCurrency } from "@/lib/formatting";
import type { ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Stat } from "@/components/ui/display";
import { MonthlyReceiptsChart } from "@/features/finance/components/finance-charts";
import type { FeeSummaryDTO } from "@/server/domain/fees/dto";

/**
 * Indicadores dos honorários (093), do ponto de vista de quem lê: o escritório
 * (todos os processos) ou o parceiro (os dele). Recebido = entradas
 * confirmadas no ano; acerto = aguardando + confirmado, de todo o período.
 */
export function FeeOverview({ summary, year, recebimentosHref }: { summary: ActionResult<FeeSummaryDTO>; year: string; recebimentosHref: string }) {
  if (!summary.ok) return <ActionErrorState error={summary} title="Não foi possível carregar os honorários." />;
  const s = summary.data;
  const owner = s.viewerSide === "OWNER";
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Stat label={`Honorários recebidos em ${year}`} value={formatCurrency(s.received)} icon={Landmark} hint={`Contratual ${formatCurrency(s.contractual)} · sucumbência ${formatCurrency(s.succumbency)}${s.other > 0 ? ` · outros ${formatCurrency(s.other)}` : ""}`} />
        <Stat label={owner ? `Parte do escritório em ${year}` : `Sua parte em ${year}`} value={formatCurrency(s.myShare)} icon={Wallet} hint="Pela divisão de cada processo" />
        <Stat
          label={owner ? "A repassar aos parceiros" : "Você deve repassar ao escritório"}
          value={formatCurrency(s.iOwe)}
          icon={ArrowLeftRight}
          tone={s.iOwe > 0 ? "warning" : "neutral"}
          hint={s.iOwe > 0 ? "Lance o repasse no processo" : "Nada pendente"}
        />
        <Stat
          label={owner ? "A receber dos parceiros" : "A receber do escritório"}
          value={formatCurrency(s.owedToMe)}
          icon={ArrowLeftRight}
          tone={s.owedToMe > 0 ? "info" : "neutral"}
          hint={s.processesOpen > 0 ? `${s.processesOpen} processo(s) com acerto em aberto` : "Acertos em dia"}
        />
        <Stat
          label="Aguardando sua confirmação"
          value={String(s.awaitingMe)}
          icon={Hourglass}
          tone={s.awaitingMe > 0 ? "warning" : "neutral"}
          href={`${recebimentosHref}${recebimentosHref.includes("?") ? "&" : "?"}aguardando=1`}
          hint={s.awaitingOther > 0 ? `${s.awaitingOther} seu(s) aguardando a outra parte` : undefined}
        />
        <Stat
          label="Contestados"
          value={String(s.contested)}
          icon={s.contested > 0 ? CircleAlert : BadgeCheck}
          tone={s.contested > 0 ? "danger" : "neutral"}
          hint={s.contested > 0 ? "Corrija ou cancele o lançamento" : "Nenhum"}
        />
      </div>
      <MonthlyReceiptsChart data={s.monthly} />
    </div>
  );
}
