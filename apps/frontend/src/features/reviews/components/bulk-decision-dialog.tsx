"use client";

import { useId, useRef, useState } from "react";
import { CheckCircle2, CircleSlash, XCircle } from "lucide-react";
import { pluralize } from "@/lib/formatting";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { Callout } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/form";
import { decideReviewsBulkAction } from "@/server/domain/reviews/actions";
import type { BulkDecision } from "@/server/domain/reviews/bulk-rules";
import type { BulkDecisionItemDTO, ReviewListItem } from "@/server/domain/reviews/dto";
import { rejectSchema } from "../schemas";
import { addBatch, chunkIds, emptySelectAllResult, planSelectAll, type SelectAllResult } from "../select-all";

const TEXT: Record<BulkDecision, { title: string; included: string; confirm: (n: number) => string; done: string }> = {
  APPROVED: {
    title: "Aprovar os itens marcados",
    included: "Serão aprovados",
    confirm: (n) => `Aprovar ${pluralize(n, "item", "itens")}`,
    done: "aprovado",
  },
  REJECTED: {
    title: "Rejeitar os itens marcados",
    included: "Serão rejeitados",
    confirm: (n) => `Rejeitar ${pluralize(n, "item", "itens")}`,
    done: "rejeitado",
  },
};

/** Um item numa lista do diálogo: o rótulo, o que a proposta pede e, se houver, a observação. */
function ItemLine({ subject, detail, note, icon }: { subject: string; detail?: string; note?: string; icon?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 px-3 py-2">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-[13px] font-medium text-foreground">{detail ? `${subject}: ${detail}` : subject}</span>
        {note && <span className="block text-[12px] text-muted">{note}</span>}
      </span>
    </li>
  );
}

const OUTCOME_ICON: Record<BulkDecisionItemDTO["outcome"], React.ReactNode> = {
  DECIDED: <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />,
  SKIPPED: <CircleSlash className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />,
  FAILED: <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />,
};

function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = Math.round((done / total) * 100);
  return (
    <div>
      <p className="mb-1.5 text-[13px] text-foreground" aria-live="polite">
        Decidindo… {done} de {total}
      </p>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Itens decididos" className="h-2 overflow-hidden rounded-full bg-surface-sunken">
        <div className="h-full rounded-full bg-navy transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * Confirmação da decisão em conjunto. Mostra, ANTES de confirmar, a lista
 * exata do que será decidido e o que fica de fora, com o motivo. Só os itens
 * da primeira lista vão ao servidor, em lotes de 50; ele confere tudo de novo e
 * decide um a um, no nome de quem clicou. Dá para parar no meio: o que já foi
 * decidido fica decidido.
 */
export function BulkDecisionDialog({
  decision,
  items,
  isAdmin,
  onClose,
  onDone,
}: {
  decision: BulkDecision;
  /** Os itens marcados na tela. */
  items: ReviewListItem[];
  isAdmin: boolean;
  onClose: () => void;
  /** Houve decisão: a fila precisa ser lida de novo. */
  onDone: () => void;
}) {
  const formId = useId();
  const failed = useActionFeedback();
  const text = TEXT[decision];
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<SelectAllResult>();
  const stop = useRef(false);
  const running = progress !== null && !result;
  const { included, excluded, excludedTotal } = planSelectAll(items, decision, isAdmin);

  async function confirm() {
    if (running || included.length === 0) return;
    let justification: string | undefined;
    if (decision === "REJECTED") {
      const parsed = rejectSchema.safeParse({ comment: notes });
      if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Informe o motivo da rejeição.");
      justification = parsed.data.comment;
    }
    stop.current = false;
    const total = included.length;
    let acc = emptySelectAllResult(decision);
    let sent = 0;
    setProgress({ done: 0, total });
    for (const ids of chunkIds(included.map((i) => i.id))) {
      if (stop.current) break;
      const r = await callAction(() => decideReviewsBulkAction({ ids, decision, notes: justification }));
      if (!r.ok) {
        failed(r, sent === 0 ? "Não foi possível registrar as decisões." : "Uma parte não foi enviada. O que já foi decidido continua decidido.");
        break;
      }
      sent += ids.length;
      acc = addBatch(acc, r.data);
      setProgress({ done: sent, total });
    }
    // Nada chegou ao servidor: volta para a lista, com tudo marcado, para tentar de novo.
    if (sent === 0) return setProgress(null);
    setResult({ ...acc, notSent: total - sent });
  }

  function close() {
    if (running) return;
    // Com resultado na tela, a fila é lida de novo ao fechar (mesmo sem decisão: um item pode ter sido decidido por outra pessoa).
    if (result) onDone();
    onClose();
  }

  if (result) {
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && close()}
        title="Resultado da decisão em conjunto"
        description={[
          pluralize(result.decided, `item ${text.done}`, `itens ${text.done}s`),
          result.skipped > 0 && pluralize(result.skipped, "ficou de fora", "ficaram de fora"),
          result.failed > 0 && pluralize(result.failed, "não foi decidido", "não foram decididos"),
          result.notSent > 0 && pluralize(result.notSent, "não foi enviado", "não foram enviados"),
        ]
          .filter(Boolean)
          .join(" · ")}
        size="lg"
        footer={<Button onClick={close}>Fechar</Button>}
      >
        {result.notSent > 0 && (
          <Callout tone="warning" title="A decisão parou no meio" className="mb-3">
            Os itens que não foram enviados continuam na fila. Marque de novo para continuar.
          </Callout>
        )}
        {result.failed > 0 && (
          <Callout tone="warning" title="Alguns itens não foram decididos" className="mb-3">
            Os demais já estão decididos. Abra cada item que falhou para decidir.
          </Callout>
        )}
        {result.problems.length === 0 ? (
          result.notSent === 0 && <Callout tone="success" title="Tudo decidido">Cada item recebeu a sua decisão, registrada no seu nome.</Callout>
        ) : (
          <ul className="max-h-[360px] divide-y divide-line overflow-y-auto rounded-md border border-line" aria-label="Itens que não foram decididos">
            {result.problems.map((p) => (
              <ItemLine key={p.id} icon={OUTCOME_ICON[p.outcome]} subject={p.subject ?? "Revisão"} note={p.message} />
            ))}
          </ul>
        )}
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title={text.title}
      description="Cada item recebe a sua própria decisão, registrada no seu nome. Confira a lista antes de confirmar."
      size="lg"
      footer={
        <>
          {running ? (
            <Button variant="ghost" onClick={() => (stop.current = true)}>
              Parar
            </Button>
          ) : (
            <Button variant="ghost" onClick={close}>
              Cancelar
            </Button>
          )}
          <Button type="submit" form={formId} variant={decision === "REJECTED" ? "danger" : "primary"} loading={running} disabled={included.length === 0}>
            {text.confirm(included.length)}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        {running && progress && <ProgressBar done={progress.done} total={progress.total} />}
        {decision === "APPROVED" && included.length > 0 && !running && (
          <Callout tone="warning" title="Aprovar aplica cada proposta">
            O que cada proposta pede passa a valer no caso, em até um minuto. A aprovação não se desfaz por aqui.
          </Callout>
        )}
        {included.length === 0 ? (
          <Callout tone="neutral" title="Nenhum dos itens marcados pode ser decidido em conjunto">
            Abra cada item para ler e decidir.
          </Callout>
        ) : (
          <section aria-label={text.included}>
            <h3 className="mb-1.5 text-[12.5px] font-semibold text-foreground">
              {text.included} ({included.length})
            </h3>
            <ul className="max-h-[280px] divide-y divide-line overflow-y-auto rounded-md border border-line">
              {included.map((i) => (
                <ItemLine key={i.id} subject={i.subject} detail={i.detail} note={[i.agentName, i.caseTitle, i.clientName].filter(Boolean).join(" · ") || undefined} />
              ))}
            </ul>
          </section>
        )}
        {excludedTotal > 0 && (
          <section aria-label="Ficam de fora">
            <h3 className="mb-1.5 text-[12.5px] font-semibold text-foreground">Ficam de fora ({excludedTotal})</h3>
            <ul className="divide-y divide-line rounded-md border border-line bg-surface-muted">
              {excluded.map((g) => (
                <li key={g.message} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                  <span className="text-foreground">{g.message}</span>
                  <span className="shrink-0 tabular text-muted">{pluralize(g.count, "item", "itens")}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {decision === "REJECTED" && included.length > 0 && (
          <Field label="Motivo da rejeição" requirement="required" hint="Vale para todos os itens da lista e fica no histórico de cada um." error={error}>
            {(a) => (
              <Textarea
                {...a}
                rows={4}
                maxLength={5000}
                value={notes}
                disabled={running}
                placeholder="Explique por que o material não deve seguir."
                onChange={(e) => {
                  setNotes(e.target.value);
                  setError(undefined);
                }}
              />
            )}
          </Field>
        )}
      </form>
    </Dialog>
  );
}
