"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { FilterX, Paperclip, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatCurrency, formatDate, formatDateTime, pluralize } from "@/lib/formatting";
import type { ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState } from "@/components/feedback/states";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Input, SearchInput, Select } from "@/components/ui/form";
import { DefinitionGrid, Panel, PanelHeader } from "@/components/ui/panel";
import { Pagination } from "@/components/ui/pagination";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { useDocumentActions } from "@/features/documents/use-document-actions";
import type { FeeListDTO, FeeListItemDTO } from "@/server/domain/fees/dto";
import { FEE_ENTRY_STATUSES, FEE_TYPES, WITHOUT_PARTNER } from "@/server/domain/fees/schemas";
import { feeListHref, hasFeeFilters, DEFAULT_FEE_FILTERS, type FeeListFilters } from "../list-filters";
import { FEE_STATUS_LABEL, FEE_STATUS_TONE, FEE_TYPE_LABEL, entryTitle, entryWho } from "../labels";
import { NewFeeEntryDialog } from "./new-fee-entry-dialog";

const STATUS_OPTIONS = FEE_ENTRY_STATUSES.map((s) => ({ value: s, label: FEE_STATUS_LABEL[s] }));
const TYPE_OPTIONS = [...FEE_TYPES.map((t) => ({ value: t, label: FEE_TYPE_LABEL[t] })), { value: "TRANSFER", label: "Repasse" }];

/**
 * Lançamentos (093/096): o histórico de todos os lançamentos de honorários,
 * com filtros e os totais do recorte, e o "Novo lançamento" (escolhe o
 * processo ali mesmo). Escritório (ADMIN) vê todos; o administrador do
 * parceiro, só os do próprio escritório. Os filtros ficam na URL: lançar ou
 * recarregar mantém o recorte. Clicar abre o detalhe com o comprovante.
 */
export function FeeEntriesPanel({ initial, filters, baseHref }: { initial: ActionResult<FeeListDTO>; filters: FeeListFilters; baseHref: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(filters);
  const [search, setSearch] = useState(filters.search);
  const [seenSearch, setSeenSearch] = useState(filters.search);
  const [open, setOpen] = useState<FeeListItemDTO | null>(null);
  const [creating, setCreating] = useState(false);
  const documents = useDocumentActions();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // A URL mudou por fora (voltar do navegador, limpar filtros): a busca acompanha.
  if (seenSearch !== filters.search) {
    setSeenSearch(filters.search);
    setSearch(filters.search);
  }
  useEffect(() => () => clearTimeout(timer.current), []);

  function apply(next: FeeListFilters) {
    clearTimeout(timer.current);
    startTransition(() => {
      setShown(next);
      router.replace(feeListHref(baseHref, next), { scroll: false });
    });
  }
  const set = (patch: Partial<FeeListFilters>) => apply({ ...shown, search, page: 1, ...patch });
  function typeSearch(text: string) {
    setSearch(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => apply({ ...shown, search: text, page: 1 }), 350);
  }

  const owner = !initial.ok || initial.data.viewerSide === "OWNER";
  const partnerFilterOptions = initial.ok
    ? [...initial.data.partners.map((p) => ({ value: p.id, label: p.name })), { value: WITHOUT_PARTNER, label: "Sem parceiro (só o escritório)" }]
    : [];
  const sideOptions = [
    { value: "OWNER", label: "Escritório" },
    { value: "PARTNER", label: owner ? "Parceiro" : "Você" },
  ];

  return (
    <Panel>
      <PanelHeader
        title="Lançamentos"
        description={
          owner
            ? "Honorários lançados em todos os processos: entradas (contratual, sucumbência, outros) e repasses com os parceiros."
            : "Honorários lançados nos seus processos: o que chegou para cada lado e os repasses. Confirme o que for seu."
        }
        actions={
          <Button icon={<Plus className="size-4" aria-hidden />} onClick={() => setCreating(true)}>
            Novo lançamento
          </Button>
        }
      />
      <div className="space-y-3 border-b border-line px-5 py-3" role="search" aria-label="Filtrar lançamentos">
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput className="w-[280px]" placeholder="Buscar por cliente, processo ou CNJ" value={search} onChange={(e) => typeSearch(e.target.value)} aria-label="Buscar" />
          <Select className="w-[210px]" aria-label="Tipo" placeholder="Todos os tipos" options={TYPE_OPTIONS} value={shown.type} onChange={(e) => set({ type: e.target.value as FeeListFilters["type"] })} />
          <Select className="w-[210px]" aria-label="Situação" placeholder="Todas as situações" options={STATUS_OPTIONS} value={shown.status} onChange={(e) => set({ status: e.target.value as FeeListFilters["status"] })} />
          <Select
            className="w-[230px]"
            aria-label="Quem recebeu ou enviou"
            placeholder="Recebido ou enviado por todos"
            options={sideOptions}
            value={shown.side}
            onChange={(e) => set({ side: e.target.value as FeeListFilters["side"] })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {owner && <Select className="w-[260px]" aria-label="Parceiro" placeholder="Todos os parceiros" options={partnerFilterOptions} value={shown.partner} onChange={(e) => set({ partner: e.target.value })} />}
          <label className="flex items-center gap-2 text-[12.5px] text-muted">
            De
            <Input type="date" className="w-[150px]" aria-label="Data inicial" value={shown.from} max={shown.to || undefined} onChange={(e) => set({ from: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-[12.5px] text-muted">
            até
            <Input type="date" className="w-[150px]" aria-label="Data final" value={shown.to} min={shown.from || undefined} onChange={(e) => set({ to: e.target.value })} />
          </label>
          <Checkbox label="Aguardando minha confirmação" checked={shown.awaitingMe} onChange={(e) => set({ awaitingMe: e.target.checked })} />
          {hasFeeFilters({ ...shown, search }) && (
            <Button
              variant="ghost"
              size="sm"
              icon={<FilterX className="size-4" aria-hidden />}
              onClick={() => {
                setSearch("");
                apply(DEFAULT_FEE_FILTERS);
              }}
            >
              Limpar filtros
            </Button>
          )}
          {pending && <span className="text-[12px] text-subtle">Atualizando…</span>}
        </div>
      </div>
      <div aria-busy={pending || undefined} className={cn("transition-opacity", pending && "opacity-60")}>
        {!initial.ok ? (
          <ActionErrorState error={initial} title="Não foi possível carregar os lançamentos." />
        ) : (
          <>
            <Totals data={initial.data} />
            {initial.data.items.length === 0 ? (
              <EmptyState
                compact
                title="Nenhum lançamento encontrado."
                description={hasFeeFilters(shown) ? "Mude ou limpe os filtros." : "Use “Novo lançamento” ou a aba Financeiro do processo."}
              />
            ) : (
              <>
                <Table caption="Lançamentos de honorários">
                  <THead>
                    <Tr>
                      <Th>Data</Th>
                      <Th>Processo</Th>
                      <Th>Lançamento</Th>
                      <Th className="text-right">Valor</Th>
                      <Th>Situação</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {initial.data.items.map((e) => (
                      <Tr key={e.id} interactive onClick={() => setOpen(e)}>
                        <Td className="whitespace-nowrap tabular">{formatDate(e.occurredOn)}</Td>
                        <Td>
                          <span className="font-medium text-ink">{e.clientName ?? "—"}</span>
                          <span className="block text-[12px] text-muted">{e.processTitle}</span>
                        </Td>
                        <Td>
                          <span className={cn("text-ink", e.status === "CANCELLED" && "line-through text-muted")}>{entryTitle(e)}</span>
                          <span className="block text-[12px] text-muted">
                            {entryWho(e, e.partnerName)}
                            {e.proofDocumentId && (
                              <>
                                {" "}
                                · <Paperclip className="inline size-3" aria-label="com comprovante" />
                              </>
                            )}
                          </span>
                        </Td>
                        <Td className={cn("whitespace-nowrap text-right tabular", e.status === "CANCELLED" && "line-through text-muted")}>{formatCurrency(e.amount)}</Td>
                        <Td>
                          <StatusBadge status={e.status} labels={FEE_STATUS_LABEL} tones={FEE_STATUS_TONE} />
                        </Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
                <Pagination
                  page={initial.data.page}
                  pageSize={initial.data.pageSize}
                  total={initial.data.total}
                  onPageChange={(page) => apply({ ...shown, search, page })}
                  disabled={pending}
                  noun={{ one: "lançamento", many: "lançamentos" }}
                />
              </>
            )}
          </>
        )}
      </div>

      {creating && <NewFeeEntryDialog onClose={() => setCreating(false)} />}

      {open && (
        <Dialog
          open
          onOpenChange={(o) => !o && setOpen(null)}
          title={`${entryTitle(open)} · ${formatCurrency(open.amount)}`}
          description={`${formatDate(open.occurredOn)} · ${FEE_STATUS_LABEL[open.status]}`}
          size="lg"
          footer={
            <>
              {open.proofDocumentId && (
                <Button variant="secondary" icon={<Paperclip className="size-4" aria-hidden />} onClick={() => documents.download(open.proofDocumentId as string)}>
                  Abrir comprovante
                </Button>
              )}
              <Link href={`/processos/${open.processId}?aba=financeiro`} className="inline-flex h-9 items-center rounded-md bg-navy px-4 text-[13.5px] font-medium text-white hover:bg-navy-700">
                Ir para o processo
              </Link>
            </>
          }
        >
          <DefinitionGrid
            columns={2}
            items={[
              { label: "Processo", value: open.processTitle ?? "—" },
              { label: "Cliente", value: open.clientName ?? "—" },
              { label: "CNJ", value: open.cnjNumber ?? "—" },
              { label: "Parceiro", value: open.partnerName ?? "Sem parceria" },
              { label: open.kind === "TRANSFER" ? "Repasse" : "Quem recebeu", value: entryWho(open, open.partnerName).replace("Recebido por: ", "") },
              { label: "Lançado por", value: `${open.createdByName ?? "—"} em ${formatDateTime(open.createdAt)}` },
              {
                label: open.status === "CONTESTED" ? "Contestado por" : "Confirmado por",
                value: open.decidedByName ? `${open.decidedByName}${open.decidedAt ? ` em ${formatDateTime(open.decidedAt)}` : ""}` : open.status === "PENDING" ? "Aguardando a outra parte" : "—",
              },
              { label: "Comprovante", value: open.proofTitle ?? "Sem comprovante" },
              ...(open.notes ? [{ label: "Observação", value: open.notes, wide: true }] : []),
              ...(open.contestReason ? [{ label: "Motivo da contestação", value: open.contestReason, wide: true }] : []),
              ...(open.cancellationReason ? [{ label: "Motivo do cancelamento", value: open.cancellationReason, wide: true }] : []),
            ]}
          />
        </Dialog>
      )}
    </Panel>
  );
}

/** Totais do recorte filtrado (sem os cancelados), somados no banco. */
function Totals({ data }: { data: FeeListDTO }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-b border-line bg-surface-muted px-5 py-2.5 text-[12.5px] text-muted">
      <span>
        <strong className="font-semibold text-ink">{pluralize(data.total, "lançamento", "lançamentos")}</strong> no recorte
      </span>
      <span>
        Entradas <strong className="font-semibold tabular text-ink">{formatCurrency(data.sums.entriesTotal)}</strong>
        {data.sums.confirmedTotal !== data.sums.entriesTotal && <> (confirmadas {formatCurrency(data.sums.confirmedTotal)})</>}
      </span>
      <span>
        Repasses <strong className="font-semibold tabular text-ink">{formatCurrency(data.sums.transfersTotal)}</strong>
      </span>
      <span className="text-subtle">Cancelados não entram nos totais.</span>
    </div>
  );
}
