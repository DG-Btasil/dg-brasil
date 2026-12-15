"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bot, CheckCircle2, ChevronDown, Circle, CircleDashed, ClipboardList, Loader2, Plus, RotateCcw, Send, XCircle } from "lucide-react";
import { EmptyState } from "@/components/feedback/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/panel";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/formatting";
import { usePermission } from "@/features/auth/hooks";
import { useDirectoryUser } from "@/features/directory/directory-context";
import { listProcessTasksAction } from "@/server/domain/process-tasks/actions";
import type { ProcessTaskDTO, ProcessTaskStatus } from "@/server/domain/process-tasks/dto";
import { ActDialog, isDecisionTask, NewTaskDialog, TASK_STATUS_LABEL, TASK_STATUS_TONE, type TaskProcessOption } from "./task-dialogs";
import { useToast } from "@/store/ui-store";

/**
 * Lista de afazeres do processo para os agentes (Roadmap 2.0, 047). A equipe
 * escreve o que precisa ser feito; o orquestrador (no computador do
 * escritório) distribui; o agente entrega para revisão humana; a pessoa dá o
 * check. A situação de cada tarefa vem do banco e acompanha a execução.
 */
export function ProcessTasksPanel({
  processId,
  process,
  initial,
}: {
  processId: string;
  /** O processo (nome e caso), para a tarefa nova e para anexar os autos. */
  process: TaskProcessOption;
  initial: ActionResult<ProcessTaskDTO[]>;
}) {
  const canWork = usePermission("analyses.start");
  const canSeeRuns = usePermission("dgbrasil.activity.view");
  const failed = useActionFeedback();
  const toast = useToast();
  const [result, setResult] = useState(initial);
  const [creating, setCreating] = useState(false);
  const [acting, setActing] = useState<{ kind: "send" | "complete" | "cancel"; task: ProcessTaskDTO } | null>(null);
  const tasks = result.ok ? result.data : [];
  const pending = tasks.filter((t) => t.status !== "DONE" && t.status !== "CANCELLED").length;

  const reload = useCallback(async () => {
    const next = await callAction(() => listProcessTasksAction({ processId }));
    setResult(next);
  }, [processId]);

  // Enquanto houver tarefa com os agentes, confere de tempos em tempos (a situação muda no computador do escritório).
  const busy = tasks.some((t) => t.status === "QUEUED" || t.status === "IN_PROGRESS");
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(reload, 20_000);
    return () => clearInterval(timer);
  }, [busy, reload]);

  async function done(message: string) {
    toast({ tone: "success", title: message });
    setActing(null);
    await reload();
  }

  return (
    <Panel>
      <PanelHeader
        title="Tarefas para os agentes"
        description="Escreva o que precisa ser feito. O orquestrador entrega ao agente certo, o agente devolve para revisão e você dá o check de concluída."
        actions={
          canWork ? (
            <Button size="sm" icon={<Plus className="size-4" aria-hidden />} onClick={() => setCreating(true)}>
              Nova tarefa
            </Button>
          ) : undefined
        }
      />
      {!result.ok ? (
        <div className="px-5 py-4 text-[13px] text-danger">Não foi possível carregar as tarefas.</div>
      ) : tasks.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          compact
          title="Nenhuma tarefa ainda"
          description={canWork ? "Ex.: “Redigir a réplica à contestação do Banco Pan”, “Atualizar o cálculo com o extrato novo”." : undefined}
        />
      ) : (
        <>
          <p className="border-b border-line px-5 py-2 text-[12px] text-muted" aria-live="polite">
            {pending === 0 ? "Tudo concluído." : `${pending} ${pending === 1 ? "tarefa em aberto" : "tarefas em aberto"}.`}
          </p>
          <ul className="divide-y divide-line">
            {tasks.map((t) => (
              <TaskRow key={t.id} task={t} canWork={canWork} canSeeRuns={canSeeRuns} onAct={(kind) => setActing({ kind, task: t })} />
            ))}
          </ul>
        </>
      )}
      {creating && (
        <NewTaskDialog
          process={process}
          onClose={() => setCreating(false)}
          onCreated={(queued) => {
            setCreating(false);
            void done(queued ? "Tarefa enviada para a fila dos agentes" : "Tarefa registrada");
          }}
          failed={failed}
        />
      )}
      {acting && <ActDialog {...acting} onClose={() => setActing(null)} onDone={done} failed={failed} />}
    </Panel>
  );
}

function StatusIcon({ status }: { status: ProcessTaskStatus }) {
  const cls = "size-5 shrink-0";
  if (status === "DONE") return <CheckCircle2 className={cn(cls, "text-success")} aria-hidden />;
  if (status === "CANCELLED") return <XCircle className={cn(cls, "text-subtle")} aria-hidden />;
  if (status === "IN_PROGRESS") return <Loader2 className={cn(cls, "animate-spin text-navy-700")} aria-hidden />;
  if (status === "QUEUED") return <CircleDashed className={cn(cls, "text-info")} aria-hidden />;
  if (status === "IN_REVIEW") return <Circle className={cn(cls, "text-warning")} aria-hidden />;
  return <Circle className={cn(cls, "text-subtle")} aria-hidden />;
}

function TaskRow({ task, canWork, canSeeRuns, onAct }: { task: ProcessTaskDTO; canWork: boolean; canSeeRuns: boolean; onAct: (kind: "send" | "complete" | "cancel") => void }) {
  const [open, setOpen] = useState(task.status === "IN_REVIEW" || task.status === "OPEN");
  const author = useDirectoryUser(task.createdBy);
  const closer = useDirectoryUser(task.completedBy);
  const finished = task.status === "DONE" || task.status === "CANCELLED";
  return (
    <li className={cn("px-5 py-3.5", finished && "bg-surface-muted/50")}>
      <div className="flex items-start gap-3">
        <StatusIcon status={task.status} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={cn("inline-flex items-center gap-1 text-left text-[13.5px] font-semibold", finished ? "text-muted line-through decoration-1" : "text-foreground")}>
              {task.title}
              <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
            </button>
            <Badge tone={TASK_STATUS_TONE[task.status]}>{TASK_STATUS_LABEL[task.status]}</Badge>
            {(task.priority === "HIGH" || task.priority === "URGENT") && <Badge tone={task.priority === "URGENT" ? "danger" : "orange"}>{task.priority === "URGENT" ? "Urgente" : "Alta"}</Badge>}
            {task.attempts > 1 && <span className="text-[11.5px] text-muted">{task.attempts}ª tentativa</span>}
          </div>
          <p className="mt-0.5 text-[12px] text-muted">
            Criada {formatDateTime(task.createdAt)}
            {author ? ` por ${author.name}` : !task.createdBy ? " pelo agente de prazos" : ""}
            {task.dueAt ? ` · prazo interno ${formatDateTime(task.dueAt)}` : ""}
          </p>
          {open && (
            <div className="mt-2 space-y-2">
              <p className="whitespace-pre-line rounded-md border border-line bg-surface-muted px-3 py-2 text-[13px] text-foreground">{task.instructions}</p>
              {/* Na tarefa automática (sem autor, 061) isto é um aviso do que falta, não um erro. */}
              {task.lastError && task.status === "OPEN" && <p className={cn("text-[12.5px]", task.createdBy && !task.lastError.startsWith("Buscando os autos") ? "text-danger" : "text-warning")}>{task.lastError}</p>}
              {task.status === "IN_REVIEW" && (
                <p className="text-[12.5px] text-muted">
                  O agente entregou. Confira o que ele fez em{" "}
                  <Link href={`/revisoes?processo=${task.processId}`} className="font-medium text-navy-700 underline-offset-2 hover:underline">
                    Revisões
                  </Link>{" "}
                  e, se estiver certo, dê o check. Se não, devolva ao agente com uma observação.
                </p>
              )}
              {task.status === "DONE" && (
                <p className="text-[12.5px] text-success">
                  Concluída {task.completedAt ? formatDateTime(task.completedAt) : ""}
                  {closer ? ` por ${closer.name}` : ""}
                  {task.completionNote ? ` — ${task.completionNote}` : ""}
                </p>
              )}
              {task.status === "CANCELLED" && task.cancelReason && <p className="text-[12.5px] text-muted">Cancelada: {task.cancelReason}</p>}
              {task.agentRunId && canSeeRuns && (
                <Link href={`/execucoes/${task.agentRunId}`} className="inline-flex items-center gap-1 text-[12.5px] font-medium text-navy-700 hover:underline">
                  <Bot className="size-3.5" aria-hidden /> Ver a execução do agente
                </Link>
              )}
            </div>
          )}
        </div>
        {canWork && !finished && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {task.status === "IN_REVIEW" && (
              <Button size="sm" icon={<CheckCircle2 className="size-4" aria-hidden />} onClick={() => onAct("complete")}>
                Concluir
              </Button>
            )}
            {(task.status === "OPEN" || task.status === "IN_REVIEW") && (
              <Button size="sm" variant="secondary" icon={task.status === "OPEN" ? <Send className="size-4" aria-hidden /> : <RotateCcw className="size-4" aria-hidden />} onClick={() => onAct("send")}>
                {task.status === "OPEN" ? (isDecisionTask(task) ? "Decidir e enviar" : "Enviar aos agentes") : "Devolver ao agente"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => onAct("cancel")}>
              Cancelar
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}
