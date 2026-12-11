"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ArrowLeftRight, CheckCircle2, FileCheck2, FileWarning, Lock, Paperclip, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/formatting";
import type { ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState } from "@/components/feedback/states";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MenuButton } from "@/components/ui/menu";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { useDocumentActions } from "@/features/documents/use-document-actions";
import { percentInput } from "@/features/finance/server-input";
import type { FeeEntryDTO, ProcessFeesDTO } from "@/server/domain/fees/dto";
import type { FeeEntryKind } from "@/server/domain/fees/schemas";
import { FEE_STATUS_LABEL, FEE_STATUS_TONE, balanceText, entryPermissions, entryTitle, entryWho } from "../labels";
import { useFeeActions } from "../use-fee-actions";
import { CancelEntryDialog, DecideEntryDialog, FeeEntryDialog, FeeSplitDialog, FeeTermsDialog, FinalizeWarningsDialog, ReopenFeesDialog } from "./fee-dialogs";

type DialogState =
  | { kind: "entry"; entryKind: FeeEntryKind; entry?: FeeEntryDTO }
  | { kind: "decide"; entry: FeeEntryDTO; confirm: boolean }
  | { kind: "cancel"; entry: FeeEntryDTO }
  | { kind: "terms" }
  | { kind: "split" }
  | { kind: "warnings"; warnings: string[] }
  | { kind: "reopen" }
  | null;

function Tile({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "success" | "warning" }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-3 shadow-hairline">
      <span className="block text-[12px] font-medium text-muted">{label}</span>
      <span className={cn("mt-1 block font-serif text-[19px] font-medium leading-tight tabular", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-navy")}>
        {value}
      </span>
      {hint && <span className="mt-1 block text-[11.5px] text-muted">{hint}</span>}
    </div>
  );
}

const money = (v: number | undefined) => (v === undefined ? "—" : formatCurrency(v));

/**
 * Honorários do processo (093): valores esperados (sugestão), o extrato de
 * entradas e repasses, o acerto entre escritório e parceiro e a finalização.
 * Mesma tela para os dois lados; o banco decide o que cada um pode fazer.
 */
export function ProcessFeesPanel({ initial }: { initial: ActionResult<ProcessFeesDTO> }) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const [finalizing, setFinalizing] = useState(false);
  const actions = useFeeActions();
  const documents = useDocumentActions();

  if (!initial.ok) {
    if (initial.error.code === "NOT_FOUND") return <EmptyState compact title="Honorários indisponíveis para este processo." />;
    return <ActionErrorState error={initial} title="Não foi possível carregar os honorários do processo." />;
  }
  const data = initial.data;
  const owner = data.viewerSide === "OWNER";
  const partnerName = data.partnership?.partnerName;
  const finalized = !!data.finalized;
  const t = data.totals;
  const terms = data.terms;
  const balance = balanceText(t.balance, data.viewerSide, partnerName, t.splitTotal);
  const blocked = t.pending + t.contested > 0;
  const close = () => setDialog(null);

  async function finalize() {
    setFinalizing(true);
    const r = await actions.finalize(data.processId, false);
    setFinalizing(false);
    if (r.ok && !r.data.finalized) setDialog({ kind: "warnings", warnings: r.data.warnings });
  }

  return (
    <div className="space-y-5">
      <Panel>
        <PanelHeader
          title="Honorários do processo"
          description={
            data.partnership
              ? `Parceria com ${partnerName}: escritório ${percentInput(data.partnership.ownerPercentage)}% · parceiro ${percentInput(data.partnership.partnerPercentage)}%. Quem recebeu lança; a outra parte confirma.`
              : "Processo sem parceria: os honorários são do escritório."
          }
          actions={
            !finalized && (
              <div className="flex flex-wrap gap-2">
                {owner && (
                  <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "terms" })}>
                    Editar valores
                  </Button>
                )}
                {owner && data.partnership && (
                  <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "split" })}>
                    Mudar divisão
                  </Button>
                )}
                {data.partnership && (
                  <Button variant="secondary" size="sm" icon={<ArrowLeftRight className="size-4" aria-hidden />} onClick={() => setDialog({ kind: "entry", entryKind: "TRANSFER" })}>
                    Lançar repasse
                  </Button>
                )}
                <Button size="sm" icon={<Plus className="size-4" aria-hidden />} onClick={() => setDialog({ kind: "entry", entryKind: "ENTRY" })}>
                  Lançar recebimento
                </Button>
              </div>
            )
          }
        />
        <PanelBody>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile
              label={terms.finalValue !== undefined ? "Valor final (acordo/condenação)" : "Valor da causa"}
              value={money(terms.baseValue)}
              hint={terms.finalValue !== undefined ? `Valor da causa: ${money(terms.caseValue)}` : owner ? "Sem valor final: use “Editar valores”." : undefined}
            />
            <Tile
              label={`Contratual esperado (${percentInput(terms.contractualPercentage)}%)`}
              value={money(terms.contractualExpected)}
              hint={`Lançado: ${formatCurrency(t.contractual)}`}
              tone={terms.contractualExpected !== undefined && t.contractual >= terms.contractualExpected && t.contractual > 0 ? "success" : undefined}
            />
            <Tile
              label="Sucumbência esperada (10%)"
              value={money(terms.succumbencyExpected)}
              hint={`Lançado: ${formatCurrency(t.succumbency)}`}
              tone={terms.succumbencyExpected !== undefined && t.succumbency >= terms.succumbencyExpected && t.succumbency > 0 ? "success" : undefined}
            />
            <Tile label="Total recebido" value={formatCurrency(t.received)} hint={t.other > 0 ? `Inclui ${formatCurrency(t.other)} de outros` : "Aguardando + confirmado"} />
          </div>
          <p className="mt-2 text-[12px] text-subtle">Os valores esperados são só sugestão; vale o que de fato chegou.</p>

          {data.partnership && (
            <div className={cn("mt-4 rounded-lg border px-4 py-3", balance.tone === "warning" ? "border-warning/40 bg-warning-soft" : balance.tone === "success" ? "border-success/30 bg-success-soft" : "border-line bg-surface-sunken")}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[12px] font-medium uppercase tracking-wide text-muted">Acerto</p>
                  <p className="mt-0.5 text-[15px] font-medium text-ink">{balance.text}</p>
                  {t.splitTotal > 0 && (
                    <p className="mt-1 text-[12.5px] text-muted tabular">
                      Direito: escritório {formatCurrency(t.ownerDue)} · {partnerName} {formatCurrency(t.partnerDue)}. Com cada um hoje: escritório {formatCurrency(t.ownerHolds)} · {partnerName}{" "}
                      {formatCurrency(t.partnerHolds)}.
                    </p>
                  )}
                  {t.pending > 0 && <p className="mt-1 text-[12px] text-subtle">Conta inclui {t.pending} lançamento(s) aguardando confirmação.</p>}
                </div>
                {balance.iOwe && !finalized && (
                  <Button size="sm" variant="secondary" icon={<ArrowLeftRight className="size-4" aria-hidden />} onClick={() => setDialog({ kind: "entry", entryKind: "TRANSFER" })}>
                    Lançar repasse de {formatCurrency(Math.abs(t.balance))}
                  </Button>
                )}
              </div>
            </div>
          )}
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader
          title="Extrato"
          description="Cada entrada (dinheiro que chegou) e cada repasse entre escritório e parceiro, com o comprovante e a confirmação da outra parte."
        />
        {data.entries.length === 0 ? (
          <EmptyState compact title="Nenhum lançamento ainda." description="Quando o dinheiro chegar, use “Lançar recebimento”." />
        ) : (
          <Table caption="Lançamentos de honorários do processo">
            <THead>
              <Tr>
                <Th>Data</Th>
                <Th>Lançamento</Th>
                <Th className="text-right">Valor</Th>
                <Th>Comprovante</Th>
                <Th>Situação</Th>
                <Th className="text-right">
                  <span className="sr-only">Ações</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {data.entries.map((e) => {
                const can = entryPermissions(e, data.viewerSide, finalized);
                const cancelled = e.status === "CANCELLED";
                return (
                  <Tr key={e.id}>
                    <Td className="whitespace-nowrap tabular">{formatDate(e.occurredOn)}</Td>
                    <Td>
                      <span className={cn("font-medium text-ink", cancelled && "line-through text-muted")}>{entryTitle(e)}</span>
                      {e.kind === "ENTRY" && e.feeType === "OTHER" && !e.inSplit && <Badge className="ml-2">Fora da divisão</Badge>}
                      <span className="block text-[12px] text-muted">
                        {entryWho(e, partnerName)} · lançado por {e.createdByName ?? "—"}
                      </span>
                      {e.notes && <span className="block text-[12px] text-subtle">{e.notes}</span>}
                      {e.status === "CONTESTED" && e.contestReason && <span className="block text-[12px] text-danger">Contestado: {e.contestReason}</span>}
                      {cancelled && e.cancellationReason && <span className="block text-[12px] text-subtle">Cancelado: {e.cancellationReason}</span>}
                    </Td>
                    <Td className={cn("whitespace-nowrap text-right tabular", cancelled && "line-through text-muted")}>{formatCurrency(e.amount)}</Td>
                    <Td>
                      {e.proofDocumentId ? (
                        <button type="button" className="inline-flex items-center gap-1 text-[13px] text-navy-700 underline underline-offset-2" onClick={() => documents.download(e.proofDocumentId as string)}>
                          <Paperclip className="size-3.5" aria-hidden />
                          Abrir
                        </button>
                      ) : (
                        <span className="text-[12px] text-subtle">Sem comprovante</span>
                      )}
                    </Td>
                    <Td>
                      <StatusBadge status={e.status} labels={FEE_STATUS_LABEL} tones={FEE_STATUS_TONE} />
                      {e.status === "CONFIRMED" && e.decidedByName && (
                        <span className="mt-0.5 block text-[11.5px] text-subtle">
                          por {e.decidedByName}
                          {e.decidedAt ? ` em ${formatDateTime(e.decidedAt)}` : ""}
                        </span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      <div className="flex justify-end gap-2">
                        {can.decide && (
                          <>
                            <Button size="sm" onClick={() => setDialog({ kind: "decide", entry: e, confirm: true })}>
                              Confirmar
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "decide", entry: e, confirm: false })}>
                              Contestar
                            </Button>
                          </>
                        )}
                        {(can.edit || can.cancel) && (
                          <MenuButton
                            label="Mais"
                            items={[
                              ...(can.edit ? [{ key: "edit", label: "Corrigir", onSelect: () => setDialog({ kind: "entry", entryKind: e.kind, entry: e }) }] : []),
                              ...(can.cancel ? [{ key: "cancel", label: "Cancelar", onSelect: () => setDialog({ kind: "cancel", entry: e }) }] : []),
                            ]}
                          />
                        )}
                      </div>
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Finalização" description="O processo só é finalizado com a confirmação de arquivamento: a prova de que acabou e foi tudo pago." />
        <PanelBody className="space-y-3">
          {finalized ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-center gap-2 text-[14px] text-ink">
                <Lock className="size-4 text-success" aria-hidden />
                Finalizado em {formatDateTime(data.finalized?.at)}
                {data.finalized?.byName ? ` por ${data.finalized.byName}` : ""}. O processo está em Recebido.
              </p>
              {owner && (
                <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "reopen" })}>
                  Reabrir
                </Button>
              )}
            </div>
          ) : (
            <>
              {data.archiveConfirmation ? (
                <p className="flex items-center gap-2 text-[14px] text-ink">
                  <FileCheck2 className="size-4 text-success" aria-hidden />
                  Confirmação de arquivamento anexada: {data.archiveConfirmation.title} ({formatDate(data.archiveConfirmation.createdAt)}).
                </p>
              ) : (
                <p className="flex items-center gap-2 text-[14px] text-ink">
                  <FileWarning className="size-4 text-warning" aria-hidden />
                  Falta a confirmação de arquivamento. Anexe em{" "}
                  <Link href="?aba=documentos" className="text-navy-700 underline underline-offset-2">
                    Documentos
                  </Link>{" "}
                  com o tipo “Confirmação de arquivamento”{data.partnership ? ", compartilhado com o parceiro" : ""}.
                </p>
              )}
              {blocked && <p className="text-[13px] text-warning">Há lançamentos aguardando confirmação ou contestados: resolva antes de finalizar.</p>}
              {owner ? (
                <Button
                  icon={<CheckCircle2 className="size-4" aria-hidden />}
                  disabled={!data.archiveConfirmation || blocked}
                  loading={finalizing}
                  onClick={finalize}
                >
                  Finalizar processo
                </Button>
              ) : (
                <p className="text-[13px] text-muted">Quem finaliza é o escritório, depois da confirmação de arquivamento.</p>
              )}
            </>
          )}
        </PanelBody>
      </Panel>

      {dialog?.kind === "entry" && <FeeEntryDialog data={data} kind={dialog.entryKind} entry={dialog.entry} onClose={close} />}
      {dialog?.kind === "decide" && <DecideEntryDialog entry={dialog.entry} confirm={dialog.confirm} partnerName={partnerName} onClose={close} />}
      {dialog?.kind === "cancel" && <CancelEntryDialog entry={dialog.entry} onClose={close} />}
      {dialog?.kind === "terms" && <FeeTermsDialog data={data} onClose={close} />}
      {dialog?.kind === "split" && <FeeSplitDialog data={data} onClose={close} />}
      {dialog?.kind === "warnings" && <FinalizeWarningsDialog processId={data.processId} warnings={dialog.warnings} onClose={close} />}
      {dialog?.kind === "reopen" && <ReopenFeesDialog processId={data.processId} onClose={close} />}
    </div>
  );
}
