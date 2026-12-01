"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Callout, SkeletonRows } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DefinitionGrid, Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatCurrency, formatDate, formatNumber } from "@/lib/formatting";
import { CaseValueBadge } from "@/features/processes/components/case-value-badge";
import { CnjText } from "@/features/processes/components/cnj-text";
import { checkAllCaseValuesAction, getCaseValueCheckSummaryAction } from "@/server/domain/processes/actions";
import type { CaseValueCheckSummaryDTO } from "@/server/domain/processes/dto";
import { useToast } from "@/store/ui-store";

/**
 * Conferência do valor da causa (084), no Financeiro: o total das causas, quanto
 * já foi conferido, o botão "Conferir todas as causas" (ADMIN) e a lista dos
 * valores corrigidos (o antigo e o novo) para revisar sem abrir processo por
 * processo. Enquanto há fila, a tela se atualiza sozinha a cada 30 s.
 */
export function CaseValueCheckPanel() {
  const toast = useToast();
  const failed = useActionFeedback();
  const [data, setData] = useState<ActionResult<CaseValueCheckSummaryDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let alive = true;
    callAction(() => getCaseValueCheckSummaryAction()).then((r) => {
      if (alive) setData(r);
    });
    return () => {
      alive = false;
    };
  }, [version]);

  const s = data?.ok ? data.data : undefined;
  const running = !!s && s.counts.pending + s.counts.withAgent > 0;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setVersion((v) => v + 1), 30_000);
    return () => clearInterval(t);
  }, [running]);

  async function checkAll() {
    const r = await callAction(() => checkAllCaseValuesAction());
    if (!r.ok) {
      failed(r, "Não foi possível começar a conferência.");
      return false;
    }
    toast({
      tone: "success",
      title: r.data.queued ? `${formatNumber(r.data.queued)} processos na fila de conferência` : "Nada novo para conferir",
      description: r.data.queued ? "O DJEN e a petição inicial no Drive são lidos aos poucos (cerca de 20 processos a cada 10 minutos); o que nenhum dos dois resolver vai para o agente." : "Todos os processos já foram conferidos.",
    });
    setVersion((v) => v + 1);
    return true;
  }

  return (
    <Panel>
      <PanelHeader
        title="Conferência do valor da causa"
        description="Confere o valor da causa de cada processo no DJEN e na petição inicial da pasta do cliente no Google Drive; o que nenhum dos dois resolver vai para o agente (se houver). Valor diferente é corrigido, e o antigo fica na lista abaixo para você revisar."
        actions={
          s?.canCheckAll && (
            <Button size="sm" icon={<ShieldCheck className="size-4" aria-hidden />} onClick={() => setConfirming(true)}>
              Conferir todas as causas
            </Button>
          )
        }
      />
      <PanelBody className="space-y-4">
        {!data ? (
          <SkeletonRows rows={3} />
        ) : !data.ok ? (
          <ActionErrorState error={data} title="Não foi possível ler a conferência do valor da causa." />
        ) : (
          s && <Summary s={s} running={running} />
        )}
      </PanelBody>
      {confirming && (
        <ConfirmDialog
          title="Conferir todas as causas?"
          description="Os processos ainda não conferidos (com número CNJ ou com pasta no Drive) entram na fila. Valor diferente do DJEN ou da petição inicial é corrigido no processo (o antigo fica registrado). Pode levar algumas horas; você pode sair da tela."
          confirmLabel="Conferir todas"
          onConfirm={checkAll}
          onClose={() => setConfirming(false)}
        />
      )}
    </Panel>
  );
}

function Summary({ s, running }: { s: CaseValueCheckSummaryDTO; running: boolean }) {
  const c = s.counts;
  const diff = s.correctedAfter - s.correctedBefore;
  return (
    <>
      {!s.agentConfigured && (
        <Callout tone="info" title="Sem agente para o último recurso">
          O DJEN e a petição inicial no Drive são lidos pelo próprio sistema. O processo que nenhum dos dois resolver (petição escaneada, fora da pasta) fica como &ldquo;não foi possível conferir&rdquo;. Para mandar esses ao agente, escolha-o em DG Brasil → Integrações → &ldquo;Valor da causa automático&rdquo;.
        </Callout>
      )}
      <DefinitionGrid
        columns={4}
        items={[
          { label: "Soma do valor da causa", value: <span className="tabular">{formatCurrency(s.totalValue)}</span> },
          { label: "Já conferido", value: <span className="tabular">{formatCurrency(s.checkedValue)}</span> },
          {
            label: "Processos",
            value: `${formatNumber(c.confirmed + c.corrected + c.filled)} conferidos · ${formatNumber(c.notChecked)} a conferir`,
          },
          {
            label: "Em andamento",
            value: running ? `${formatNumber(c.pending)} no DJEN · ${formatNumber(c.withAgent)} com o agente` : "Nenhuma conferência em andamento",
          },
        ]}
      />
      <p className="text-[12px] text-muted">
        {formatNumber(c.confirmed)} iguais · {formatNumber(c.corrected)} corrigidos · {formatNumber(c.filled)} preenchidos · {formatNumber(c.notFound)} não foi possível conferir
        {c.withoutCnj ? ` · ${formatNumber(c.withoutCnj)} sem número CNJ (só pelo Drive)` : ""}. Processos arquivados e encerrados ficam de fora.
      </p>

      {c.corrected > 0 && (
        <div className="space-y-2">
          <p className="text-[13px] font-medium text-foreground">
            Corrigidos: a soma era {formatCurrency(s.correctedBefore)} e passou a {formatCurrency(s.correctedAfter)} ({diff <= 0 ? "−" : "+"}
            {formatCurrency(Math.abs(diff))}).
          </p>
          <div className="-mx-5 border-t border-line">
            <Table caption="Valores da causa corrigidos na conferência">
              <THead>
                <tr>
                  <Th>Processo</Th>
                  <Th className="text-right">Era</Th>
                  <Th className="text-right">Agora</Th>
                  <Th>Conferido em</Th>
                </tr>
              </THead>
              <TBody>
                {s.corrections.map((x) => (
                  <Tr key={x.processId}>
                    <Td>
                      <Link href={`/processos/${x.processId}`} className="font-medium text-navy hover:underline underline-offset-2">
                        {x.title || "Processo"}
                      </Link>
                      {x.cnj && <div className="text-[11.5px] text-muted"><CnjText cnj={x.cnj} /></div>}
                    </Td>
                    <Td className="whitespace-nowrap text-right tabular text-muted line-through">{x.previous !== undefined ? formatCurrency(x.previous) : "—"}</Td>
                    <Td className="whitespace-nowrap text-right tabular">
                      <span className="inline-flex items-center justify-end gap-1.5">
                        {x.caseValue !== undefined ? formatCurrency(x.caseValue) : "—"}
                        <CaseValueBadge source={x.source} />
                      </span>
                    </Td>
                    <Td className="whitespace-nowrap text-[12.5px] text-muted">{x.checkedAt ? formatDate(x.checkedAt) : "—"}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </div>
          {c.corrected > s.corrections.length && <p className="text-[12px] text-muted">Mostrando os {s.corrections.length} de maior diferença.</p>}
        </div>
      )}

      {c.notFound > 0 && (
        <details className="rounded-md border border-line px-4 py-3">
          <summary className="cursor-pointer text-[13px] font-medium text-foreground">
            {formatNumber(c.notFound)} {c.notFound === 1 ? "processo" : "processos"} sem como conferir (os de maior valor primeiro)
          </summary>
          <ul className="mt-2 space-y-1.5 text-[12.5px]">
            {s.notFound.map((x) => (
              <li key={x.processId} className="flex flex-wrap items-baseline justify-between gap-2">
                <span>
                  <Link href={`/processos/${x.processId}`} className="text-navy hover:underline underline-offset-2">{x.title || "Processo"}</Link>
                  {x.note && <span className="ml-2 text-muted">{x.note}</span>}
                </span>
                <span className="tabular text-muted">{x.caseValue !== undefined ? formatCurrency(x.caseValue) : "sem valor"}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
