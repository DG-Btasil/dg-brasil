"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CalendarPlus, ClipboardList, ExternalLink, FileCheck2, Gavel, RotateCcw, XCircle } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Callout, SkeletonRows } from "@/components/feedback/states";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, Drawer } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { DefinitionGrid } from "@/components/ui/panel";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatCNJ, formatDate, formatEventTime } from "@/lib/formatting";
import { useCan } from "@/features/auth/hooks";
import { useDirectoryUser, useResponsibleUserOptions } from "@/features/directory/directory-context";
import {
  createDeadlineFromPublicationAction, decideJudicialPublicationAction, getJudicialPublicationAction, previewJudicialDeadlineAction,
  resolvePublicationDecisionAction,
} from "@/server/domain/judicial/actions";
import { NewTaskDialog, TASK_STATUS_LABEL } from "@/features/process-tasks/components/task-dialogs";
import type { ProcessTaskStatus } from "@/server/domain/process-tasks/dto";
import type { DeadlineCountDTO, JudicialPublicationDetailDTO } from "@/server/domain/judicial/dto";
import { useToast } from "@/store/ui-store";
import { agentBlocker, DEADLINE_TYPE_OPTIONS, decisionLabel, TRIAGE_LABEL, TRIAGE_TONE, waitingFor } from "../labels";

type Mode = "view" | "deadline" | "no-deadline" | "reopen";

/**
 * Uma publicação do DJEN: teor, contagem sugerida e a decisão humana — criar o
 * prazo (já com a contagem em dias úteis) ou registrar que não há prazo.
 * Proposta do agente, quando houver, é decidida em Revisões. Enquanto ela está
 * com o agente, a tela diz há quanto tempo e se ele tem como responder; a
 * pessoa pode assumir ("Tratar eu mesmo").
 */
export function PublicationDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const can = useCan();
  const failed = useActionFeedback();
  const toast = useToast();
  const [data, setData] = useState<ActionResult<JudicialPublicationDetailDTO> | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [version, setVersion] = useState(0);
  const [takingOver, setTakingOver] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const [resolving, setResolving] = useState(false);

  useEffect(() => {
    let alive = true;
    callAction(() => getJudicialPublicationAction({ id })).then((r) => alive && setData(r));
    return () => {
      alive = false;
    };
  }, [id, version]);

  const done = () => {
    setMode("view");
    setVersion((v) => v + 1);
    onChanged();
  };
  const p = data?.ok ? data.data : null;
  const canDecide = can("processes.edit");
  const canTask = can("analyses.start");

  // "Tratar eu mesmo": tira a publicação do agente e devolve para a triagem da equipe.
  async function takeOver() {
    if (takingOver) return;
    setTakingOver(true);
    const r = await callAction(() => decideJudicialPublicationAction({ id, action: "TAKE_OVER" }));
    setTakingOver(false);
    if (!r.ok) return failed(r, "Não foi possível assumir a publicação.");
    toast({ tone: "success", title: "Publicação com você", description: "Ela voltou para “A tratar”. Crie o prazo ou registre que não há prazo." });
    done();
  }

  return (
    <Drawer open onOpenChange={(o) => !o && onClose()} width={680} title={p ? `Publicação — ${p.processTitle || p.caseTitle || formatCNJ(p.cnjNumber)}` : "Publicação"} description={p ? `${p.court ?? ""} · disponibilizada em ${formatDate(p.availableOn)}` : undefined}>
      {!data ? (
        <SkeletonRows rows={6} />
      ) : !data.ok ? (
        <ActionErrorState error={data} title="Não foi possível abrir a publicação." />
      ) : (
        p && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={p.triageStatus} labels={TRIAGE_LABEL} tones={TRIAGE_TONE} />
              {p.documentType && <Badge tone="navy">{p.documentType}</Badge>}
              {p.communicationType && <Badge tone="neutral">{p.communicationType}</Badge>}
              {p.cancelledAt && <Badge tone="danger">Cancelada pelo tribunal</Badge>}
            </div>
            {p.cancelledAt && (
              <Callout tone="danger" title="O tribunal cancelou esta publicação">
                {p.cancelReason ?? "Sem motivo informado."} Confira se o prazo criado a partir dela ainda vale.
              </Callout>
            )}
            <DecisionBlock
              p={p}
              canAct={canTask && canDecide}
              onCreateTask={() => setCreatingTask(true)}
              onResolve={() => setResolving(true)}
            />
            <DefinitionGrid
              items={[
                {
                  label: "Processo",
                  value: (
                    <Link href={`/processos/${p.legalProcessId}`} className="font-medium text-navy hover:underline underline-offset-2">
                      <span className="tabular">{formatCNJ(p.cnjNumber)}</span>
                    </Link>
                  ),
                },
                { label: "Cliente", value: p.clientName ?? "—" },
                { label: "Órgão", value: p.organ ?? "—" },
                { label: "Classe", value: p.className ?? "—" },
                { label: "Encontrada pela OAB", value: p.foundBy.join(", ") || "—" },
                { label: "Capturada em", value: formatEventTime(p.capturedAt) },
              ]}
            />
            <div className="flex flex-wrap gap-2">
              {p.link && (
                <a href={p.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-navy hover:underline underline-offset-2">
                  <ExternalLink className="size-3.5" aria-hidden /> Íntegra no tribunal
                </a>
              )}
              {p.certificateUrl && (
                <a href={p.certificateUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-navy hover:underline underline-offset-2">
                  <FileCheck2 className="size-3.5" aria-hidden /> Certidão do DJEN
                </a>
              )}
            </div>

            <div>
              <p className="mb-1.5 text-[11.5px] font-medium uppercase tracking-[0.06em] text-subtle">Teor</p>
              <div className="max-h-[320px] overflow-y-auto whitespace-pre-line rounded-md border border-line bg-surface-muted p-3 text-[13px] leading-relaxed text-foreground">
                {p.content}
              </div>
            </div>

            <TriageBlock p={p} onTakeOver={canDecide ? takeOver : undefined} takingOver={takingOver} />

            {canDecide && mode === "view" && (
              <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                {canTask && !(p.decisionNeeded && !p.decisionResolvedAt) && (
                  <Button variant="secondary" icon={<ClipboardList className="size-4" aria-hidden />} onClick={() => setCreatingTask(true)}>
                    Criar tarefa
                  </Button>
                )}
                {p.triageStatus !== "DONE" ? (
                  <>
                    <Button icon={<CalendarPlus className="size-4" aria-hidden />} onClick={() => setMode("deadline")}>
                      Criar prazo
                    </Button>
                    <Button variant="secondary" icon={<XCircle className="size-4" aria-hidden />} onClick={() => setMode("no-deadline")}>
                      Não há prazo
                    </Button>
                  </>
                ) : (
                  <Button variant="secondary" icon={<RotateCcw className="size-4" aria-hidden />} onClick={() => setMode("reopen")}>
                    Reabrir
                  </Button>
                )}
              </div>
            )}
            {mode === "deadline" && <DeadlineForm p={p} onCancel={() => setMode("view")} onDone={done} />}
            {(mode === "no-deadline" || mode === "reopen") && <DecideForm p={p} action={mode === "reopen" ? "REOPEN" : "NO_DEADLINE"} onCancel={() => setMode("view")} onDone={done} />}
          </div>
        )
      )}
      {creatingTask && p && (
        <NewTaskDialog
          process={{ id: p.legalProcessId, label: p.processTitle || p.caseTitle || formatCNJ(p.cnjNumber), description: p.clientName, legalCaseId: p.legalCaseId }}
          sourcePublicationId={p.id}
          context={`${p.documentType ?? p.communicationType ?? "Publicação"} disponibilizada em ${formatDate(p.availableOn)}. A tarefa fica ligada a esta publicação${
            p.decisionNeeded && !p.decisionResolvedAt ? " e, ao ser enviada, registra a decisão do advogado" : ""
          }.`}
          onClose={() => setCreatingTask(false)}
          onCreated={(queued) => {
            setCreatingTask(false);
            toast({ tone: "success", title: queued ? "Tarefa enviada para a fila dos agentes" : "Tarefa registrada" });
            done();
          }}
          failed={failed}
        />
      )}
      {resolving && p && (
        <ResolveDecisionDialog
          id={p.id}
          topics={decisionLabel(p.decisionTopics)}
          onClose={() => setResolving(false)}
          onDone={() => {
            setResolving(false);
            toast({ tone: "success", title: "Decisão registrada" });
            done();
          }}
        />
      )}
    </Drawer>
  );
}

function TriageBlock({ p, onTakeOver, takingOver }: { p: JudicialPublicationDetailDTO; onTakeOver?: () => void; takingOver: boolean }) {
  const by = useDirectoryUser(p.triagedBy);
  const reviewLink = p.pendingReviewId ? (
    <Link href={`/revisoes/${p.pendingReviewId}`} className="font-medium underline underline-offset-2">
      decidir em Revisões
    </Link>
  ) : null;
  if (p.triageStatus === "WITH_AGENT") {
    const since = p.agentRequestedAt ? `Está com o agente há ${waitingFor(p.agentRequestedAt)}.` : "A publicação virou um trabalho do agente no computador do escritório.";
    const takeOverButton = onTakeOver && (
      <Button size="sm" variant="secondary" loading={takingOver} onClick={onTakeOver}>
        Tratar eu mesmo
      </Button>
    );
    if (reviewLink) {
      return (
        <Callout tone="info" title="A proposta do agente está em Revisões" action={takeOverButton}>
          {since} O agente já respondeu: {reviewLink}. Enquanto a revisão estiver em aberto, a publicação fica aqui.
        </Callout>
      );
    }
    const blocker = agentBlocker(p.agentRuntime);
    const timeout = p.agentRuntime ? ` Sem resposta em ${p.agentRuntime.timeoutHours} h, a publicação volta sozinha para “A tratar” e o responsável é avisado.` : "";
    return blocker ? (
      <Callout tone="warning" title="O agente não está respondendo agora" action={takeOverButton}>
        {since} {blocker} Nenhum prazo nasce enquanto isso não for resolvido.{timeout} Para não esperar, trate você: “Tratar eu mesmo” ou crie o prazo abaixo.
      </Callout>
    ) : (
      <Callout tone="info" title="O agente está calculando o prazo" action={takeOverButton}>
        {since} O prazo que ele calcular entra na agenda do processo (ou aparece em Revisões, se o escritório preferiu revisar antes).{timeout} Você também pode criar o prazo aqui mesmo.
      </Callout>
    );
  }
  if (p.triageStatus === "DONE") {
    return (
      <Callout tone={p.triageOutcome === "DEADLINE" ? "success" : "neutral"} title={p.triageOutcome === "DEADLINE" ? "Prazo criado" : "Sem prazo"}>
        {p.deadline && (
          <>
            <Link href={`/processos/${p.legalProcessId}?aba=prazos`} className="font-medium underline underline-offset-2">
              {p.deadline.title}
            </Link>{" "}
            {/* Data local do prazo (Brasília): formatEventTime é para o passado e mostrava "vence em há -10 dias". */}
            — vence em {formatDate(p.deadline.dueOn ?? p.deadline.dueAt)}.{" "}
          </>
        )}
        {p.triageNotes && <span className="block">{p.triageNotes}</span>}
        <span className="mt-1 block text-[12px] text-muted">
          {by?.name ?? (p.triageOutcome === "DEADLINE" ? "Criado pelo agente de prazos" : "—")} · {p.triagedAt ? formatEventTime(p.triagedAt) : ""}
        </span>
      </Callout>
    );
  }
  // "A tratar": o motivo de ter voltado do agente e, se ele respondeu depois, a proposta que espera em Revisões.
  if (!p.agentError && !reviewLink) return null;
  return (
    <div className="space-y-2">
      {p.agentError && <Callout tone="warning">{p.agentError}</Callout>}
      {reviewLink && (
        <Callout tone="info" title="O agente respondeu: a proposta dele está em Revisões">
          Antes de tratar aqui, veja o que ele propôs: {reviewLink}. Se ele propôs um prazo e você criar outro aqui, rejeite a proposta lá, para não ficarem dois prazos.
        </Callout>
      )}
    </div>
  );
}

function DeadlineForm({ p, onCancel, onDone }: { p: JudicialPublicationDetailDTO; onCancel: () => void; onDone: () => void }) {
  const failed = useActionFeedback();
  const toast = useToast();
  const responsibleOptions = useResponsibleUserOptions();
  const [days, setDays] = useState("15");
  const [count, setCount] = useState<DeadlineCountDTO>(p.suggestion);
  const [dueOn, setDueOn] = useState(p.suggestion.dueOn);
  const [title, setTitle] = useState(`${p.communicationType ?? "Manifestação"} — ${formatDate(p.availableOn)}`);
  const [type, setType] = useState("MANIFESTATION");
  const [responsible, setResponsible] = useState(p.responsibleUserId ?? "");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  async function recount(value: string) {
    setDays(value);
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 120) return;
    const r = await callAction(() => previewJudicialDeadlineAction({ availableOn: p.availableOn, court: p.court, businessDays: n }));
    if (r.ok) {
      setCount(r.data);
      setDueOn(r.data.dueOn);
    }
  }

  async function save() {
    setSaving(true);
    const r = await callAction(() =>
      createDeadlineFromPublicationAction({
        id: p.id, title, dueOn, deadlineType: type, priority: "HIGH", responsibleUserId: responsible || undefined,
        description: `Publicação do DJEN disponibilizada em ${formatDate(p.availableOn)} (${p.court ?? "tribunal"}), publicada em ${formatDate(count.publishedOn)}. Contagem: ${count.businessDays} dias úteis a partir do dia seguinte à publicação.`,
        notes: notes || undefined,
      }),
    );
    setSaving(false);
    if (!r.ok) return failed(r, "Não foi possível criar o prazo.");
    toast({ tone: "success", title: "Prazo criado", description: `Vence em ${formatDate(dueOn)}.` });
    onDone();
  }

  return (
    <div className="space-y-4 rounded-md border border-line p-4">
      <p className="text-[13px] font-semibold text-foreground">Criar prazo a partir desta publicação</p>
      <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
        <Field label="Dias úteis" hint="15, 5…">
          {(a) => <Input {...a} type="number" min={1} max={120} value={days} onChange={(e) => recount(e.target.value)} />}
        </Field>
        <Field label="Data do prazo" requirement="required" hint="Calculado. Ajuste se houver feriado na cidade do fórum: feriado municipal não entra no calendário.">
          {(a) => <Input {...a} type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />}
        </Field>
      </div>
      <p className="text-[12px] text-muted">
        Publicada em {formatDate(count.publishedOn)} (1º dia útil após a disponibilização); a contagem começa no dia útil seguinte.
        {count.skipped.length > 0 && ` Dias não contados: ${count.skipped.map((s) => `${formatDate(s.day)} (${s.reason})`).join("; ")}.`}
      </p>
      <Field label="Título" requirement="required">
        {(a) => <Input {...a} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />}
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Tipo">{(a) => <Select {...a} value={type} onChange={(e) => setType(e.target.value)} options={DEADLINE_TYPE_OPTIONS} />}</Field>
        <Field label="Responsável">{(a) => <Select {...a} value={responsible} onChange={(e) => setResponsible(e.target.value)} options={responsibleOptions} placeholder="Do processo" />}</Field>
      </div>
      <Field label="Observação" requirement="optional">
        {(a) => <Textarea {...a} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />}
      </Field>
      {p.triageStatus === "WITH_AGENT" && !p.pendingReviewId && <Callout tone="warning">O agente também está calculando um prazo para esta publicação. Se você criar aqui, a resposta dele vai para Revisões: rejeite a proposta lá, para não ficarem dois prazos.</Callout>}
      {p.pendingReviewId && <Callout tone="warning">Há uma proposta do agente em Revisões para esta publicação. Se ela for de prazo e você criar outro aqui, rejeite a proposta lá, para não ficarem dois prazos.</Callout>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button loading={saving} disabled={!title.trim() || !dueOn} onClick={save}>
          Criar prazo
        </Button>
      </div>
    </div>
  );
}

function DecideForm({ p, action, onCancel, onDone }: { p: JudicialPublicationDetailDTO; action: "NO_DEADLINE" | "REOPEN"; onCancel: () => void; onDone: () => void }) {
  const failed = useActionFeedback();
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    const r = await callAction(() => decideJudicialPublicationAction({ id: p.id, action, notes: notes || undefined }));
    setSaving(false);
    if (!r.ok) return failed(r, "Não foi possível registrar.");
    onDone();
  }
  return (
    <div className="space-y-3 rounded-md border border-line p-4">
      <Field label={action === "NO_DEADLINE" ? "Por que esta publicação não tem prazo?" : "Motivo para reabrir"} requirement={action === "NO_DEADLINE" ? "required" : "optional"}>
        {(a) => <Textarea {...a} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} placeholder={action === "NO_DEADLINE" ? "Ex.: mero expediente; prazo já controlado; só ciência." : ""} />}
      </Field>
      {action === "REOPEN" && p.deadline && <Callout tone="info">O prazo já criado continua existindo; cancele-o em Prazos se não valer mais.</Callout>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button loading={saving} disabled={action === "NO_DEADLINE" && !notes.trim()} onClick={save}>
          {action === "NO_DEADLINE" ? "Registrar sem prazo" : "Reabrir"}
        </Button>
      </div>
    </div>
  );
}

/**
 * Publicação que pede decisão do advogado (sentença, liminar, gratuidade…,
 * 087): o sistema não segue sozinho. O advogado decide e cria a tarefa (ou
 * envia a "Decidir: …" que o prazo da Diana já abriu), ou registra que não há
 * o que fazer.
 */
function DecisionBlock({ p, canAct, onCreateTask, onResolve }: { p: JudicialPublicationDetailDTO; canAct: boolean; onCreateTask: () => void; onResolve: () => void }) {
  const resolver = useDirectoryUser(p.decisionResolvedBy);
  const tasks = p.tasks ?? [];
  const waiting = tasks.find((t) => t.status === "OPEN" && t.title.startsWith("Decidir: "));
  if (!p.decisionNeeded && tasks.length === 0) return null;
  return (
    <div className="space-y-2">
      {p.decisionNeeded && !p.decisionResolvedAt && (
        <Callout tone="danger" title={`Decisão do advogado: ${decisionLabel(p.decisionTopics)}`}>
          O DG Brasil não segue sozinho nesta publicação. Leia o teor, decida o caminho (recorrer, embargar, cumprir, só acompanhar…) e crie a tarefa para os agentes, ou registre que não há o que fazer.
          {waiting && (
            <span className="mt-1 block">
              O prazo já abriu a tarefa <strong>{waiting.title}</strong>: envie-a com o caminho escolhido em{" "}
              <Link href={`/processos/${p.legalProcessId}?aba=tarefas`} className="font-medium underline underline-offset-2">
                Tarefas do processo
              </Link>
              .
            </span>
          )}
          {canAct && (
            <span className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" icon={<Gavel className="size-3.5" aria-hidden />} onClick={onCreateTask}>
                Criar tarefa com a decisão
              </Button>
              <Button size="sm" variant="secondary" onClick={onResolve}>
                Resolvido, sem tarefa
              </Button>
            </span>
          )}
        </Callout>
      )}
      {p.decisionNeeded && p.decisionResolvedAt && (
        <Callout tone="success" title="Decisão registrada">
          {p.decisionNote ?? "—"}
          <span className="block text-[12px] opacity-80">
            {formatEventTime(p.decisionResolvedAt)}
            {resolver ? ` · ${resolver.name}` : ""}
          </span>
        </Callout>
      )}
      {tasks.length > 0 && (
        <div>
          <p className="mb-1 text-[11.5px] font-medium uppercase tracking-[0.06em] text-subtle">Tarefas desta publicação</p>
          <ul className="space-y-1">
            {tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <Link href={`/processos/${p.legalProcessId}?aba=tarefas`} className="font-medium text-navy hover:underline underline-offset-2">
                  {t.title}
                </Link>
                <Badge tone="neutral">{TASK_STATUS_LABEL[t.status as ProcessTaskStatus] ?? t.status}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ResolveDecisionDialog({ id, topics, onClose, onDone }: { id: string; topics: string; onClose: () => void; onDone: () => void }) {
  const failed = useActionFeedback();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  async function confirm() {
    if (!note.trim()) return setError("Escreva o que foi decidido.");
    setSaving(true);
    const r = await callAction(() => resolvePublicationDecisionAction({ id, note: note.trim() }));
    setSaving(false);
    if (!r.ok) return failed(r, "Não foi possível registrar a decisão.");
    onDone();
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Resolvido, sem tarefa"
      description={`Registre o que foi decidido sobre esta publicação (${topics}). Fica no histórico, com o seu nome.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Voltar
          </Button>
          <Button onClick={confirm} loading={saving}>
            Registrar decisão
          </Button>
        </>
      }
    >
      <Field label="O que foi decidido" requirement="required" error={error} hint="Ex.: “Não recorrer: sentença favorável, só acompanhar o pagamento”.">
        {(a) => (
          <Textarea
            {...a}
            rows={3}
            maxLength={2000}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setError(undefined);
            }}
          />
        )}
      </Field>
    </Dialog>
  );
}
