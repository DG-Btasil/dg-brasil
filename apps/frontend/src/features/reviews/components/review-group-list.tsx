"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatDateTime, formatWaitingTime, pluralize } from "@/lib/formatting";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState, SkeletonRows } from "@/components/feedback/states";
import { Checkbox } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import type { Page } from "@/server/core/pagination";
import { listReviewsAction } from "@/server/domain/reviews/actions";
import { bulkBlock, bulkBlockMessage } from "@/server/domain/reviews/bulk-rules";
import type { ReviewGroupDTO, ReviewListItem } from "@/server/domain/reviews/dto";
import { usePermission, useRole } from "@/features/auth/hooks";
import { useDirectoryUserMap } from "@/features/directory/directory-context";
import { REVIEW_GROUP_ITEMS_PAGE_SIZE, reviewGroupItemsInput, type ReviewListQuery } from "../list-query";
import { groupCountsLabel, groupTitle } from "../queue-entries";
import { groupSelectable, groupState } from "../selection";
import { PriorityBadge } from "./priority-badge";
import { ReviewGroupCards } from "./review-group-cards";
import { ReviewTable, type ReviewSelection } from "./review-table";
import type { ReviewSelectionControl } from "./use-review-selection";

/**
 * A fila agrupada: um bloco por execução do agente (ou, para o que a equipe
 * enviou, um bloco por caso). O cabeçalho mostra o agente, o caso, o cliente,
 * quando chegou, quantos itens há por tipo e a prioridade mais alta; abrir o
 * bloco carrega os itens do servidor, com os mesmos filtros da fila. O
 * quadradinho do bloco marca todos os itens dele, mesmo com o bloco fechado.
 */
export interface ReviewGroupListProps {
  groups: ReviewGroupDTO[];
  query: ReviewListQuery;
  /** Só no modo de seleção; sem ela, os quadradinhos não aparecem. */
  selection?: ReviewSelectionControl;
  /** A fila está sendo relida: não dá para marcar agora. */
  disabled?: boolean;
  /** Muda depois de uma decisão: os grupos abertos leem os itens de novo. */
  version?: number;
  /** Decidiu-se um item dentro do grupo: a fila e os indicadores são lidos de novo. */
  onChanged?: () => void;
}

export function ReviewGroupList({ groups, query, selection, disabled, version = 0, onChanged }: ReviewGroupListProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <div className="overflow-x-auto">
      <ul aria-label="Revisões agrupadas por execução" className="min-w-[1024px] divide-y divide-line">
        {groups.map((group) => (
          <ReviewGroup key={group.key} group={group} query={query} open={open.has(group.key)} onToggle={() => toggle(group.key)} selection={selection} disabled={disabled} version={version} onChanged={onChanged} />
        ))}
      </ul>
    </div>
  );
}

function Responsible({ group }: { group: ReviewGroupDTO }) {
  const users = useDirectoryUserMap();
  if (group.reviewerIds.length === 0) return <span className="text-subtle">Sem responsável</span>;
  if (group.reviewerIds.length > 1 || group.unassigned > 0) return <>Vários responsáveis</>;
  return <>{users.get(group.reviewerIds[0])?.name ?? "—"}</>;
}

/** Quadradinho do grupo: vazio, traço (alguns) ou marcado (todos). */
function GroupCheckbox({ group, selection, disabled }: { group: ReviewGroupDTO; selection: ReviewSelectionControl; disabled?: boolean }) {
  if (selection.loading === group.key) return <Loader2 className="ml-5 mr-3 size-4 shrink-0 animate-spin text-subtle" aria-label="Selecionando" />;
  const check = groupState(selection.state, group);
  const selectable = groupSelectable(selection.state, group);
  return (
    <span className="shrink-0 self-center pl-2" title={selectable ? undefined : "Estes itens são decididos um a um: abra cada um para ler."}>
      <Checkbox
        label={<span className="sr-only">Marcar todos os itens: {[groupTitle(group), group.caseTitle].filter(Boolean).join(", ")}</span>}
        className={cn("animate-fade-in items-center gap-0 p-3 [&>input]:mt-0 [&>input]:size-[18px]", !selectable && "cursor-not-allowed [&>input]:cursor-not-allowed")}
        checked={check === "all"}
        indeterminate={check === "some"}
        disabled={disabled || !selectable || selection.loading !== null}
        onChange={() => void selection.toggleGroup(group)}
      />
    </span>
  );
}

interface ReviewGroupProps extends Omit<ReviewGroupListProps, "groups"> {
  group: ReviewGroupDTO;
  open: boolean;
  onToggle: () => void;
}

function ReviewGroup({ group, query, open, onToggle, selection, disabled, version, onChanged }: ReviewGroupProps) {
  const panelId = `grupo-${group.key.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li>
      <div className={cn("flex transition-colors hover:bg-navy-50/40", open && "bg-surface-muted", selection && groupState(selection.state, group) !== "none" && "bg-navy-50")}>
        {selection && <GroupCheckbox group={group} selection={selection} disabled={disabled} />}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className={cn("flex min-w-0 flex-1 items-center gap-4 py-3 pr-5 text-left", selection ? "pl-1" : "pl-5")}
        >
          <Chevron className="size-4 shrink-0 text-subtle" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-semibold text-navy">{groupTitle(group)}</span>
            <span className="mt-0.5 block truncate text-[12.5px] text-muted">
              {[group.caseTitle, group.clientName].filter(Boolean).join(" · ") || "Sem caso (configuração do DG Brasil)"}
            </span>
          </span>
          <span className="w-[230px] shrink-0 text-[12.5px] text-foreground">
            <span className="block font-medium">{pluralize(group.total, "item", "itens")}</span>
            <span className="block truncate text-[12px] text-muted">{groupCountsLabel(group)}</span>
          </span>
          <span className="w-[150px] shrink-0 truncate text-[12.5px]">
            <Responsible group={group} />
          </span>
          <span className="w-[170px] shrink-0 text-[12.5px] text-muted">
            <span className="block">{group.open > 0 ? `Aguardando há ${formatWaitingTime(group.firstCreatedAt)}` : "Tudo decidido"}</span>
            <span className="block text-[11.5px] text-subtle tabular">chegou {formatDateTime(group.firstCreatedAt)}</span>
          </span>
          <span className="w-[100px] shrink-0">
            <PriorityBadge priority={group.topPriority} />
          </span>
        </button>
      </div>
      {open && (
        <div id={panelId} className="border-t border-line bg-surface">
          <ReviewGroupItems group={group} query={query} selection={selection} disabled={disabled} version={version} onChanged={onChanged} />
        </div>
      )}
    </li>
  );
}

/** Itens de um grupo, lidos do servidor ao abrir. */
function ReviewGroupItems({ group, query, selection, disabled, version, onChanged }: Omit<ReviewGroupProps, "open" | "onToggle">) {
  const isAdmin = useRole() === "ADMIN";
  const canDecide = usePermission("reviews.decide");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ActionResult<Page<ReviewListItem>> | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Os filtros da fila valem dentro do grupo: mudou o filtro, os itens são lidos de novo.
  const inputKey = JSON.stringify(reviewGroupItemsInput(query, group, page));

  useEffect(() => {
    let alive = true;
    callAction(() => listReviewsAction(JSON.parse(inputKey))).then((r) => alive && setResult(r));
    return () => {
      alive = false;
    };
  }, [inputKey, version, attempt]);

  const reload = useCallback(() => setAttempt((v) => v + 1), []);
  // Decidiu na própria lista: relê o grupo e avisa a fila (contadores e grupos).
  const changed = useCallback(() => {
    reload();
    onChanged?.();
  }, [reload, onChanged]);

  if (!result) return <SkeletonRows rows={3} />;
  if (!result.ok) return <ActionErrorState error={result} onRetry={reload} title="Não foi possível carregar os itens." />;
  const items = result.data.items;
  if (items.length === 0) return <EmptyState compact title="Nenhum item deste grupo corresponde aos filtros." />;

  return (
    <>
      {(group.agentRunId || group.legalCaseId) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-2.5 text-[12.5px] text-muted">
          {group.agentRunId && (
            <Link href={`/execucoes/${group.agentRunId}`} className="font-medium text-navy hover:underline underline-offset-2">
              Ver a execução do agente
            </Link>
          )}
          {group.legalCaseId && (
            <Link href={`/casos/${group.legalCaseId}`} className="font-medium text-navy hover:underline underline-offset-2">
              Abrir o caso
            </Link>
          )}
        </div>
      )}
      {/* Marcando vários: a tabela com os quadradinhos. Fora disso: a lista por tipo, com os botões na linha. */}
      {selection ? (
        <ReviewTable rows={items} showCase={false} caption={`Itens: ${groupTitle(group)}`} selection={tableSelection(selection, isAdmin, disabled)} />
      ) : (
        <ReviewGroupCards group={group} items={items} canDecide={canDecide} isAdmin={isAdmin} onChanged={changed} />
      )}
      {result.data.total > REVIEW_GROUP_ITEMS_PAGE_SIZE && (
        <Pagination page={result.data.page} pageSize={REVIEW_GROUP_ITEMS_PAGE_SIZE} total={result.data.total} onPageChange={setPage} noun={{ one: "item", many: "itens" }} />
      )}
    </>
  );
}

/** A seleção da fila no formato da tabela (a mesma dentro do grupo e na lista). */
export function tableSelection(selection: ReviewSelectionControl, isAdmin: boolean, disabled?: boolean): ReviewSelection {
  return {
    selected: selection.state.items,
    blocked: (review) => {
      const reason = bulkBlock(review, "REJECTED", isAdmin);
      return reason ? bulkBlockMessage(reason, review) : undefined;
    },
    onToggle: selection.toggle,
    disabled: disabled || selection.loading !== null,
  };
}
