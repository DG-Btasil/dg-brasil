"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/formatting";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState } from "@/components/feedback/states";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, SearchInput, Select } from "@/components/ui/form";
import { DefinitionGrid, Panel, PanelHeader } from "@/components/ui/panel";
import { Pagination } from "@/components/ui/pagination";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { useDocumentActions } from "@/features/documents/use-document-actions";
import { listFeeEntriesAction } from "@/server/domain/fees/actions";
import type { FeeListDTO, FeeListItemDTO } from "@/server/domain/fees/dto";
import { FEE_ENTRY_STATUSES, FEE_TYPES, type FeeEntryStatus, type FeeType } from "@/server/domain/fees/schemas";
import { FEE_STATUS_LABEL, FEE_STATUS_TONE, FEE_TYPE_LABEL, entryTitle, entryWho } from "../labels";

export interface FeeListFilters {
  awaitingMe: boolean;
  status: FeeEntryStatus | "";
  type: FeeType | "TRANSFER" | "";
  search: string;
  page: number;
}

export const DEFAULT_FEE_FILTERS: FeeListFilters = { awaitingMe: false, status: "", type: "", search: "", page: 1 };
const PAGE_SIZE = 25;

/** Filtros da tela → entrada da action (pura, testável). */
export function feeListInput(f: FeeListFilters) {
  return {
    awaitingMe: f.awaitingMe || undefined,
    status: f.status || undefined,
    kind: f.type === "TRANSFER" ? "TRANSFER" : f.type ? "ENTRY" : undefined,
    feeType: f.type && f.type !== "TRANSFER" ? f.type : undefined,
    search: f.search.trim() || undefined,
    page: f.page,
    pageSize: PAGE_SIZE,
  };
}

const STATUS_OPTIONS = FEE_ENTRY_STATUSES.map((s) => ({ value: s, label: FEE_STATUS_LABEL[s] }));
const TYPE_OPTIONS = [...FEE_TYPES.map((t) => ({ value: t, label: FEE_TYPE_LABEL[t] })), { value: "TRANSFER", label: "Repasse" }];

/**
 * Recebimentos (093): todos os lançamentos de honorários. Escritório (ADMIN)
 * vê todos; o administrador do parceiro, só os do próprio escritório. Clicar
 * abre o detalhe: processo, quem recebeu, quem lançou e confirmou, comprovante.
 */
export function FeeEntriesPanel({ initial, initialFilters = DEFAULT_FEE_FILTERS }: { initial: ActionResult<FeeListDTO>; initialFilters?: FeeListFilters }) {
  const [filters, setFilters] = useState<FeeListFilters>(initialFilters);
  const [result, setResult] = useState<ActionResult<FeeListDTO>>(initial);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<FeeListItemDTO | null>(null);
  const [seen, setSeen] = useState(initial);
  const documents = useDocumentActions();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seq = useRef(0);

  // A página recarregou do servidor: resposta nova, filtros da URL.
  if (seen !== initial) {
    setSeen(initial);
    setResult(initial);
    setFilters(initialFilters);
  }

  useEffect(() => () => clearTimeout(timer.current), []);

  function load(next: FeeListFilters, delay = 0) {
    setFilters(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const id = ++seq.current;
      setLoading(true);
      const r = await callAction(() => listFeeEntriesAction(feeListInput(next)));
      if (id !== seq.current) return;
      setResult(r);
      setLoading(false);
    }, delay);
  }

  const set = (patch: Partial<FeeListFilters>) => load({ ...filters, page: 1, ...patch }, patch.search !== undefined ? 300 : 0);
  const partnerView = result.ok && result.data.viewerSide === "PARTNER";

  return (
    <Panel>
      <PanelHeader
        title="Recebimentos"
        description={
          partnerView
            ? "Honorários lançados nos seus processos: o que chegou para cada lado e os repasses. Confirme o que for seu."
            : "Honorários lançados em todos os processos: entradas (contratual, sucumbência, outros) e repasses com os parceiros."
        }
      />
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3" role="search" aria-label="Filtrar recebimentos">
        <SearchInput className="w-[280px]" placeholder="Buscar por cliente, processo ou CNJ" value={filters.search} onChange={(e) => set({ search: e.target.value })} aria-label="Buscar" />
        <Select className="w-[200px]" aria-label="Tipo" placeholder="Todos os tipos" options={TYPE_OPTIONS} value={filters.type} onChange={(e) => set({ type: e.target.value as FeeListFilters["type"] })} />
        <Select className="w-[210px]" aria-label="Situação" placeholder="Todas as situações" options={STATUS_OPTIONS} value={filters.status} onChange={(e) => set({ status: e.target.value as FeeListFilters["status"] })} />
        <Checkbox label="Aguardando minha confirmação" checked={filters.awaitingMe} onChange={(e) => set({ awaitingMe: e.target.checked })} />
      </div>
      <div aria-busy={loading || undefined} className={cn("transition-opacity", loading && "opacity-60")}>
        {!result.ok ? (
          <ActionErrorState error={result} title="Não foi possível carregar os recebimentos." />
        ) : result.data.items.length === 0 ? (
          <EmptyState compact title="Nenhum lançamento encontrado." description="Os lançamentos são feitos na aba Financeiro de cada processo." />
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
                {result.data.items.map((e) => (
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
              page={result.data.page}
              pageSize={result.data.pageSize}
              total={result.data.total}
              onPageChange={(page) => load({ ...filters, page })}
              disabled={loading}
              noun={{ one: "lançamento", many: "lançamentos" }}
            />
          </>
        )}
      </div>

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
