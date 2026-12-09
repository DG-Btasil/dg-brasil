"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { pluralize } from "@/lib/formatting";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Callout, SkeletonRows } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/form";
import { decideReviewsBulkAction, listReviewSelectionAction } from "@/server/domain/reviews/actions";
import { MAX_SELECT_ALL_REVIEWS, type BulkDecision } from "@/server/domain/reviews/bulk-rules";
import type { ReviewSelectionDTO } from "@/server/domain/reviews/dto";
import { reviewQueryToSelectionInput, type ReviewListQuery } from "../list-query";
import { rejectSchema } from "../schemas";
import { addBatch, chunkIds, emptySelectAllResult, planSelectAll, type SelectAllResult } from "../select-all";
import { ItemLine, OUTCOME_ICON } from "./bulk-decision-dialog";

const DECISION_TEXT: Record<BulkDecision, { label: string; included: string; confirm: (n: number) => string; done: [string, string] }> = {
  APPROVED: { label: "Aprovar", included: "Serão aprovados", confirm: (n) => `Aprovar ${pluralize(n, "item", "itens")}`, done: ["aprovado", "aprovados"] },
  REJECTED: { label: "Rejeitar", included: "Serão rejeitados", confirm: (n) => `Rejeitar ${pluralize(n, "item", "itens")}`, done: ["rejeitado", "rejeitados"] },
};

/** Escolha entre aprovar e rejeitar tudo (um grupo de dois botões). */
function DecisionSwitch({ value, onChange, disabled }: { value: BulkDecision; onChange: (d: BulkDecision) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Decisão" className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
      {(["APPROVED", "REJECTED"] as const).map((d) => {
        const active = d === value;
        const Icon = d === "APPROVED" ? CheckCircle2 : XCircle;
        return (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(d)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-[5px] px-3 text-[13px] font-medium transition-colors disabled:opacity-60",
              active ? (d === "APPROVED" ? "bg-navy text-white" : "bg-danger text-white") : "text-muted hover:bg-surface-sunken hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" aria-hidden />
            {DECISION_TEXT[d].label} tudo
          </button>
        );
      })}
    </div>
  );
}

function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 100 : Math.round((done / total) * 100);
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
 * "Selecionar tudo" da fila (086). Lê do servidor TUDO o que a fila mostra
 * com os filtros atuais (até 1000), mostra o que entra e o que fica de fora
 * (agrupado pelo motivo) e, ao confirmar, manda em lotes de 50 para a mesma
 * decisão em conjunto de sempre, que decide item a item, no nome de quem
 * clicou. Dá para parar no meio: o que já foi decidido fica decidido.
 */
export function SelectAllDialog({
  query,
  filterLabel,
  isAdmin,
  onClose,
  onDone,
}: {
  query: ReviewListQuery;
  /** Os filtros em palavras (ex.: "Agente: Prazos"), para a pessoa saber o que está marcando. */
  filterLabel?: string;
  isAdmin: boolean;
  onClose: () => void;
  /** Houve decisão: a fila precisa ser lida de novo. */
  onDone: () => void;
}) {
  const formId = useId();
  const failed = useActionFeedback();
  const [selection, setSelection] = useState<ActionResult<ReviewSelectionDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const [decision, setDecision] = useState<BulkDecision>("APPROVED");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<SelectAllResult>();
  const stop = useRef(false);
  const inputKey = JSON.stringify(reviewQueryToSelectionInput(query));

  useEffect(() => {
    let alive = true;
    callAction(() => listReviewSelectionAction(JSON.parse(inputKey))).then((r) => alive && setSelection(r));
    return () => {
      alive = false;
    };
  }, [inputKey, version]);

  const running = progress !== null && !result;
  const text = DECISION_TEXT[decision];
  const data = selection?.ok ? selection.data : undefined;
  const plan = data ? planSelectAll(data.items, decision, isAdmin) : undefined;

  async function confirm() {
    if (running || !plan || plan.included.length === 0) return;
    let justification: string | undefined;
    if (decision === "REJECTED") {
      const parsed = rejectSchema.safeParse({ comment: notes });
      if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Informe o motivo da rejeição.");
      justification = parsed.data.comment;
    }
    stop.current = false;
    const batches = chunkIds(plan.included.map((i) => i.id));
    const total = plan.included.length;
    let acc = emptySelectAllResult(decision);
    let sent = 0;
    setProgress({ done: 0, total });
    for (const ids of batches) {
      if (stop.current) break;
      const r = await callAction(() => decideReviewsBulkAction({ ids, decision, notes: justification }));
      if (!r.ok) {
        failed(r, "Um lote não foi enviado. O que já foi decidido continua decidido.");
        break;
      }
      sent += ids.length;
      acc = addBatch(acc, r.data);
      setProgress({ done: sent, total });
    }
    setResult({ ...acc, notSent: total - sent });
  }

  function close() {
    if (running) return;
    if (result && result.decided > 0) onDone();
    onClose();
  }

  if (result) {
    const [one, many] = DECISION_TEXT[result.decision].done;
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && close()}
        title="Resultado da decisão em conjunto"
        description={[
          pluralize(result.decided, `item ${one}`, `itens ${many}`),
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
            Os itens que não foram enviados continuam na fila. Use &quot;Selecionar tudo&quot; de novo para continuar.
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
      title="Selecionar tudo da fila"
      description={`Tudo o que a fila mostra com os filtros atuais${filterLabel ? ` (${filterLabel})` : ""}. Cada item recebe a sua própria decisão, registrada no seu nome.`}
      size="lg"
      footer={
        <>
          {running ? (
            <Button variant="ghost" onClick={() => (stop.current = true)}>
              Parar depois deste lote
            </Button>
          ) : (
            <Button variant="ghost" onClick={close}>
              Cancelar
            </Button>
          )}
          <Button
            type="submit"
            form={formId}
            variant={decision === "REJECTED" ? "danger" : "primary"}
            loading={running}
            disabled={!plan || plan.included.length === 0}
          >
            {text.confirm(plan?.included.length ?? 0)}
          </Button>
        </>
      }
    >
      {!selection ? (
        <SkeletonRows rows={4} />
      ) : !selection.ok ? (
        <ActionErrorState error={selection} onRetry={() => {
            setSelection(null);
            setVersion((v) => v + 1);
          }} title="Não foi possível ler a fila." />
      ) : (
        <form
          id={formId}
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13px] text-foreground">
              <span className="font-semibold">{pluralize(data!.total, "item", "itens")}</span> na fila com estes filtros.
            </p>
            <DecisionSwitch value={decision} onChange={(d) => (setDecision(d), setError(undefined))} disabled={running} />
          </div>
          {data!.truncated && (
            <Callout tone="warning" title={`Entram os ${MAX_SELECT_ALL_REVIEWS} primeiros`}>
              A fila tem {data!.total} itens com estes filtros. Depois de decidir, use &quot;Selecionar tudo&quot; de novo para o restante.
            </Callout>
          )}
          {running && <ProgressBar done={progress!.done} total={progress!.total} />}
          {decision === "APPROVED" && plan!.included.length > 0 && !running && (
            <Callout tone="warning" title="Aprovar aplica cada proposta">
              O que cada proposta pede passa a valer no caso, em até um minuto (o prazo é lançado no processo). A aprovação não se desfaz por aqui.
            </Callout>
          )}
          {plan!.included.length === 0 ? (
            <Callout tone="neutral" title={`Nenhum item pode ser ${decision === "APPROVED" ? "aprovado" : "rejeitado"} em conjunto`}>
              Abra cada item para ler e decidir.
            </Callout>
          ) : (
            <section aria-label={text.included}>
              <h3 className="mb-1.5 text-[12.5px] font-semibold text-foreground">
                {text.included} ({plan!.included.length})
              </h3>
              <ul className="max-h-[280px] divide-y divide-line overflow-y-auto rounded-md border border-line">
                {plan!.included.map((i) => (
                  <ItemLine key={i.id} subject={i.subject} detail={i.detail} note={[i.agentName, i.caseTitle, i.clientName].filter(Boolean).join(" · ") || undefined} />
                ))}
              </ul>
            </section>
          )}
          {plan!.excludedTotal > 0 && (
            <section aria-label="Ficam de fora">
              <h3 className="mb-1.5 text-[12.5px] font-semibold text-foreground">Ficam de fora ({plan!.excludedTotal})</h3>
              <ul className="divide-y divide-line rounded-md border border-line bg-surface-muted">
                {plan!.excluded.map((g) => (
                  <li key={g.message} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                    <span className="text-foreground">{g.message}</span>
                    <span className="shrink-0 tabular text-muted">{pluralize(g.count, "item", "itens")}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {decision === "REJECTED" && plan!.included.length > 0 && (
            <Field label="Motivo da rejeição" requirement="required" hint="Vale para todos os itens e fica no histórico de cada um." error={error}>
              {(a) => (
                <Textarea
                  {...a}
                  rows={3}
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
      )}
    </Dialog>
  );
}
