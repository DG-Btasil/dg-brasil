"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, ExternalLink, RefreshCcw, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { getReviewAction } from "@/server/domain/reviews/actions";
import { bulkBlock, type BulkDecision } from "@/server/domain/reviews/bulk-rules";
import type { ReviewGroupDTO, ReviewListItem, ReviewRedoDTO } from "@/server/domain/reviews/dto";
import { useToast } from "@/store/ui-store";
import { groupItemsByKind, REVIEW_KIND_LABEL, type ReviewKind } from "../list-query";
import { useReviewActions } from "../use-review-actions";
import { BulkDecisionDialog } from "./bulk-decision-dialog";
import { DecisionDialog } from "./decision-dialog";
import { PriorityBadge } from "./priority-badge";
import { RedoDialog } from "./redo-dialog";
import { DB_STATUS_LABEL } from "./review-table";

/**
 * Os itens de um grupo como lista de decisão: separados por tipo (análises,
 * documentos, propostas, avisos), cada um com o texto inteiro e os botões na
 * própria linha. Decide-se sem entrar e sair de cada item; o que exige leitura
 * (análise, documento) ou conferência maior continua com "Abrir". As regras de
 * quem decide o quê são as mesmas da decisão em conjunto (bulk-rules) e o
 * servidor confere tudo de novo.
 */

const KIND_PLURAL: Record<ReviewKind, string> = { ANALYSIS: "Análises", PIECE: "Peças judiciais", DOCUMENT_VERSION: "Documentos", PROPOSAL: "Propostas", NOTICE: "Avisos" };

const KIND_HINT: Record<ReviewKind, string> = {
  ANALYSIS: "Abra para ler a análise antes de decidir.",
  PIECE: "Minutas que vão ao processo (réplica, provas, recurso...): abra para ler antes de decidir.",
  DOCUMENT_VERSION: "Abra para ler o documento antes de decidir.",
  PROPOSAL: "Aprovada, a proposta muda alguma coisa no sistema (prazo, caso, processo ou pedido de documento).",
  NOTICE: "Aviso só informa: aprovar ou rejeitar registra que foi visto, nada muda.",
};

const isOpen = (r: ReviewListItem) => r.dbStatus === "PENDING" || r.dbStatus === "REOPENED";

export function ReviewGroupCards({
  group,
  items,
  canDecide,
  isAdmin,
  onChanged,
}: {
  group: ReviewGroupDTO;
  items: ReviewListItem[];
  canDecide: boolean;
  isAdmin: boolean;
  /** Houve decisão: o grupo, a fila e os indicadores são lidos de novo. */
  onChanged: () => void;
}) {
  const sections = groupItemsByKind(items);
  return (
    <div className="divide-y divide-line">
      {group.agentRunId && canDecide && items.some(isOpen) && <RedoBar group={group} items={items} onChanged={onChanged} />}
      {sections.map((section) => (
        <KindSection key={section.kind} kind={section.kind} items={section.items} canDecide={canDecide} isAdmin={isAdmin} onChanged={onChanged} />
      ))}
    </div>
  );
}

/** "Pedir para o agente refazer" vale para o trabalho inteiro (070): fica no grupo, não em cada item. */
function RedoBar({ group, items, onChanged }: { group: ReviewGroupDTO; items: ReviewListItem[]; onChanged: () => void }) {
  const toast = useToast();
  const failed = useActionFeedback();
  const [loading, setLoading] = useState(false);
  const [redo, setRedo] = useState<{ reviewId: string; subject: string; info: ReviewRedoDTO } | null>(null);
  const first = items.find(isOpen)!;

  async function start() {
    setLoading(true);
    const r = await callAction(() => getReviewAction({ id: first.id }));
    setLoading(false);
    if (!r.ok) return failed(r, "Não foi possível abrir o pedido para refazer.");
    const info = r.data.redo;
    if (!info?.canRedo) {
      toast({ tone: "warning", title: "Este trabalho não pode ser refeito por aqui.", description: info?.message ?? "Abra um item para ver o motivo." });
      return;
    }
    setRedo({ reviewId: first.id, subject: r.data.subject, info });
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
      <p className="text-[12.5px] text-muted">
        Algo errado no trabalho {group.agentName ? `de ${group.agentName}` : "do agente"}? O pedido para refazer vale para o trabalho inteiro.
      </p>
      <Button size="sm" variant="secondary" icon={<RefreshCcw className="size-3.5" aria-hidden />} loading={loading} onClick={() => void start()}>
        Pedir para refazer
      </Button>
      {redo && (
        <RedoDialog
          reviewId={redo.reviewId}
          subject={redo.subject}
          agentName={redo.info.agentName ?? group.agentName}
          round={redo.info.round}
          onClose={() => {
            setRedo(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function KindSection({
  kind,
  items,
  canDecide,
  isAdmin,
  onChanged,
}: {
  kind: ReviewKind;
  items: ReviewListItem[];
  canDecide: boolean;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const [bulk, setBulk] = useState<BulkDecision | null>(null);
  const approvable = items.filter((r) => bulkBlock(r, "APPROVED", isAdmin) === null);
  const rejectable = items.filter((r) => bulkBlock(r, "REJECTED", isAdmin) === null);
  return (
    <section aria-label={KIND_PLURAL[kind]}>
      <header className="flex flex-wrap items-center justify-between gap-3 bg-surface-muted/60 px-5 py-2">
        <div className="min-w-0">
          <h3 className="text-[12.5px] font-semibold uppercase tracking-wide text-navy">
            {KIND_PLURAL[kind]} <span className="font-normal text-muted">· {items.length}</span>
          </h3>
          <p className="text-[12px] text-muted">{KIND_HINT[kind]}</p>
        </div>
        {canDecide && (approvable.length > 1 || rejectable.length > 1) && (
          <div className="flex gap-2">
            {approvable.length > 1 && (
              <Button size="sm" variant="secondary" icon={<Check className="size-3.5" aria-hidden />} onClick={() => setBulk("APPROVED")}>
                Aprovar todos ({approvable.length})
              </Button>
            )}
            {rejectable.length > 1 && (
              <Button size="sm" variant="ghost" icon={<X className="size-3.5" aria-hidden />} onClick={() => setBulk("REJECTED")}>
                Rejeitar todos ({rejectable.length})
              </Button>
            )}
          </div>
        )}
      </header>
      <ul className="divide-y divide-line">
        {items.map((item) => (
          <ItemRow key={item.id} item={item} kind={kind} canDecide={canDecide} isAdmin={isAdmin} onChanged={onChanged} />
        ))}
      </ul>
      {bulk && <BulkDecisionDialog decision={bulk} items={items} isAdmin={isAdmin} onClose={() => setBulk(null)} onDone={onChanged} />}
    </section>
  );
}

function ItemRow({
  item,
  kind,
  canDecide,
  isAdmin,
  onChanged,
}: {
  item: ReviewListItem;
  kind: ReviewKind;
  canDecide: boolean;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const actions = useReviewActions();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const open = isOpen(item);
  const canApprove = canDecide && bulkBlock(item, "APPROVED", isAdmin) === null;
  const canReject = canDecide && bulkBlock(item, "REJECTED", isAdmin) === null;
  const title = item.detail ?? item.subject;
  const long = (item.body?.length ?? 0) > 240 || (item.body?.split("\n").length ?? 0) > 3;

  async function approve() {
    setBusy(true);
    const ok = await actions.decide(item.id, "APPROVED");
    setBusy(false);
    if (ok) onChanged();
  }

  return (
    <li className={cn("flex gap-4 px-5 py-3", !open && "opacity-70")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link href={`/revisoes/${item.id}`} className="text-[13.5px] font-medium text-navy hover:underline underline-offset-2">
            {title}
          </Link>
          {item.priority !== "NORMAL" && <PriorityBadge priority={item.priority} />}
          {!open && <span className="text-[12px] text-muted">({DB_STATUS_LABEL[item.dbStatus]})</span>}
        </div>
        <p className="mt-0.5 text-[12px] text-subtle">
          {kind === "PROPOSAL" || kind === "NOTICE" ? item.subject : REVIEW_KIND_LABEL[kind]}
          {item.sendsToPartner && " · leva mensagem ao parceiro: abra para conferir o texto"}
          {item.requiresAdmin && !isAdmin && " · só ADMIN decide"}
        </p>
        {item.body && (
          <div className="mt-1.5">
            <p className={cn("whitespace-pre-line text-[13px] leading-relaxed text-foreground", !expanded && "line-clamp-3")}>{item.body}</p>
            {long && (
              <button type="button" onClick={() => setExpanded((v) => !v)} className="mt-0.5 text-[12px] font-medium text-navy hover:underline underline-offset-2">
                {expanded ? "Mostrar menos" : "Ver tudo"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-start gap-2">
        {open && canApprove && (
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" aria-hidden />} loading={busy} onClick={() => void approve()}>
            Aprovar
          </Button>
        )}
        {open && canReject && (
          <Button size="sm" variant="ghost" icon={<X className="size-3.5" aria-hidden />} disabled={busy} onClick={() => setRejecting(true)}>
            Rejeitar
          </Button>
        )}
        <ButtonLink
          href={`/revisoes/${item.id}`}
          size="sm"
          variant={open && !canApprove && canDecide ? "secondary" : "ghost"}
          icon={<ExternalLink className="size-3.5" aria-hidden />}
          title="Abrir o item"
        >
          {open && !canApprove && canDecide ? "Abrir para decidir" : "Abrir"}
        </ButtonLink>
      </div>
      {rejecting && (
        <DecisionDialog
          decision="REJECTED"
          description={<>Rejeitar: <strong>{title}</strong>. Nada é aplicado.</>}
          onClose={() => setRejecting(false)}
          onConfirm={async (comment) => {
            const ok = await actions.decide(item.id, "REJECTED", comment);
            if (ok) onChanged();
            return ok;
          }}
        />
      )}
    </li>
  );
}
