"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FileText, Paperclip, Send } from "lucide-react";
import { Callout } from "@/components/feedback/states";
import { AsyncPicker, type PickerOption } from "@/components/ui/async-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { callAction } from "@/lib/actions/result";
import type { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { cn } from "@/lib/cn";
import type { Tone } from "@/lib/constants/status";
import { formatCNJ } from "@/lib/formatting";
import { UploadDialog } from "@/features/documents/components/upload-dialog";
import {
  cancelProcessTaskAction,
  completeProcessTaskAction,
  createProcessTaskAction,
  listTaskAgentsAction,
  sendProcessTaskAction,
} from "@/server/domain/process-tasks/actions";
import type { ProcessTaskDTO, ProcessTaskStatus, TaskAgentDTO } from "@/server/domain/process-tasks/dto";
import { listProcessesAction } from "@/server/domain/processes/actions";

export const TASK_STATUS_LABEL: Record<ProcessTaskStatus, string> = {
  OPEN: "Aberta",
  QUEUED: "Na fila do orquestrador",
  IN_PROGRESS: "Agente trabalhando",
  IN_REVIEW: "Para revisar",
  DONE: "Concluída",
  CANCELLED: "Cancelada",
};
export const TASK_STATUS_TONE: Record<ProcessTaskStatus, Tone> = {
  OPEN: "neutral",
  QUEUED: "info",
  IN_PROGRESS: "navy",
  IN_REVIEW: "warning",
  DONE: "success",
  CANCELLED: "neutral",
};
export const PRIORITY_OPTIONS = [
  { value: "LOW", label: "Baixa" },
  { value: "NORMAL", label: "Normal" },
  { value: "HIGH", label: "Alta" },
  { value: "URGENT", label: "Urgente" },
];

/**
 * Modelos rápidos: para quem não é advogado, o pedido já vem escrito no jeito
 * que o orquestrador entende; a pessoa só completa o que está entre colchetes.
 * `agent`: parte do nome do agente que o modelo já escolhe (a Vera só dá o
 * parecer); sem isso, o orquestrador decide.
 */
export const TASK_TEMPLATES: { key: string; label: string; title: string; instructions: string; agent?: string }[] = [
  {
    key: "embargos",
    label: "Embargos de declaração",
    title: "Embargos de declaração",
    instructions:
      "Redigir embargos de declaração contra a decisão publicada. Apontar: [omissão, contradição, obscuridade ou erro material — diga qual e onde]. Conferir o cabimento e o prazo (5 dias úteis).",
  },
  {
    key: "recurso",
    label: "Recurso",
    title: "Recurso contra a sentença",
    instructions:
      "Redigir o recurso contra a sentença (recurso inominado no Juizado; apelação na Vara). Pontos a atacar: [o que a sentença negou ou errou]. Decisão do advogado: recorrer.",
  },
  {
    key: "cumprimento",
    label: "Cumprimento de sentença",
    title: "Cumprimento de sentença",
    instructions: "Redigir o pedido de cumprimento de sentença com o cálculo atualizado. Observações: [trânsito em julgado, valores, depósito do banco].",
  },
  {
    key: "manifestacao",
    label: "Manifestação",
    title: "Manifestação",
    instructions: "Redigir a manifestação pedida na publicação: [o que o juiz pediu e o que responder].",
  },
  {
    key: "viabilidade",
    label: "Vale a pena recorrer?",
    title: "Parecer: vale a pena recorrer?",
    instructions: "Analisar a decisão e dizer se vale a pena recorrer (embargos, recurso ou agravo), com cabimento, prazo e a chance de êxito no tribunal. Só o parecer: a peça vem depois, se o advogado decidir.",
    agent: "vera",
  },
];

/** Agentes para a tarefa (o orquestrador primeiro). Lido uma vez por diálogo. */
function useTaskAgents() {
  const [agents, setAgents] = useState<TaskAgentDTO[] | null>(null);
  useEffect(() => {
    let alive = true;
    void callAction(() => listTaskAgentsAction()).then((r) => alive && setAgents(r.ok ? r.data : []));
    return () => {
      alive = false;
    };
  }, []);
  return agents;
}

/** Processo escolhido na tarefa geral: o caso vem junto (para anexar os autos). */
export interface TaskProcessOption extends PickerOption {
  legalCaseId: string;
}

function useProcessSearch() {
  const cases = useRef(new Map<string, string>());
  const search = useCallback(async (q: string): Promise<{ ok: true; options: PickerOption[] } | { ok: false; message: string }> => {
    const r = await callAction(() => listProcessesAction({ q: q.trim() || undefined, pageSize: 20, sortBy: "updatedAt", sortDirection: "desc" }));
    if (!r.ok) return { ok: false, message: r.error.message };
    r.data.items.forEach((p) => cases.current.set(p.id, p.legalCaseId));
    return {
      ok: true,
      options: r.data.items.map((p) => ({ id: p.id, label: p.title, description: [p.clientName, p.cnj ? formatCNJ(p.cnj) : "sem número CNJ"].filter(Boolean).join(" · ") })),
    };
  }, []);
  return { search, caseOf: (id: string) => cases.current.get(id) };
}

/**
 * Nova tarefa para os agentes. Dentro do processo (`process` fixo) ou geral
 * (Publicações → Tarefas: escolhe o processo). `sourcePublicationId`: a
 * publicação de onde a tarefa sai (fica ligada a ela e resolve a decisão do
 * advogado quando a tarefa é enviada).
 */
export function NewTaskDialog({
  process,
  sourcePublicationId,
  context,
  onClose,
  onCreated,
  failed,
}: {
  process?: TaskProcessOption;
  sourcePublicationId?: string;
  /** Uma linha sobre de onde a tarefa sai (ex.: "Sentença de 03/12/2026"). */
  context?: string;
  onClose: () => void;
  onCreated: (queued: boolean) => void;
  failed: ReturnType<typeof useActionFeedback>;
}) {
  const formId = useId();
  const agents = useTaskAgents();
  const processes = useProcessSearch();
  const [chosen, setChosen] = useState<TaskProcessOption | null>(process ?? null);
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [agentId, setAgentId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [priority, setPriority] = useState("NORMAL");
  const [send, setSend] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [attached, setAttached] = useState<string[]>([]);

  const orchestrator = agents?.find((a) => a.isOrchestrator);
  const agentOptions = useMemo(
    () => [
      { value: "", label: orchestrator ? `Orquestrador decide (${orchestrator.name})` : "Orquestrador decide" },
      ...(agents ?? []).filter((a) => !a.isOrchestrator).map((a) => ({ value: a.id, label: a.name })),
    ],
    [agents, orchestrator],
  );

  function applyTemplate(t: (typeof TASK_TEMPLATES)[number]) {
    setTitle(t.title);
    setInstructions(t.instructions);
    const agent = t.agent ? agents?.find((a) => a.name.toLowerCase().includes(t.agent as string)) : undefined;
    setAgentId(agent?.id ?? "");
    setErrors({});
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!chosen) found.processId = "Escolha o processo da tarefa.";
    if (!title.trim()) found.title = "Informe o título da tarefa.";
    if (!instructions.trim()) found.instructions = "Diga o que o agente precisa fazer.";
    setErrors(found);
    if (Object.keys(found).length || saving || !chosen) return;
    setSaving(true);
    const result = await callAction(() =>
      createProcessTaskAction({
        processId: chosen.id,
        title: title.trim(),
        instructions: instructions.trim(),
        agentId: agentId || undefined,
        dueAt: dueAt ? new Date(dueAt).toISOString() : undefined,
        priority,
        send,
        sourcePublicationId,
      }),
    );
    setSaving(false);
    if (!result.ok) {
      if (result.error.fieldErrors) setErrors(Object.fromEntries(Object.entries(result.error.fieldErrors).map(([k, v]) => [k, v[0]])));
      else failed(result, "Não foi possível criar a tarefa.");
      return;
    }
    onCreated(result.data.status === "QUEUED");
  }

  if (uploading && chosen) {
    return (
      <UploadDialog
        target={{ kind: "new", legalCaseId: chosen.legalCaseId, legalProcessId: chosen.id, defaultCategory: "OTHER", defaultTitle: "Autos do processo (íntegra)" }}
        onClose={() => setUploading(false)}
        onUploaded={(doc) => {
          setAttached((list) => [...list, doc.title]);
          setUploading(false);
        }}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      size="lg"
      title="Nova tarefa para os agentes"
      description="Diga o que precisa ser feito. O orquestrador escolhe o agente pelo que você escrever (ou você escolhe), e o que ele fizer volta para Revisões."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" form={formId} loading={saving} icon={send ? <Send className="size-4" aria-hidden /> : undefined}>
            {send ? "Criar e enviar" : "Criar tarefa"}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="grid grid-cols-2 gap-4">
        {context && (
          <Callout tone="info" className="col-span-2">
            {context}
          </Callout>
        )}
        <Field
          label="Processo"
          requirement="required"
          error={errors.processId}
          hint={process ? undefined : "O processo dá o contexto: o cliente, o caso, os documentos e as publicações."}
          className="col-span-2"
        >
          {(a) =>
            process ? (
              <p className="text-[13px] font-medium text-foreground">
                {process.label}
                {process.description && <span className="ml-2 font-normal text-muted">{process.description}</span>}
              </p>
            ) : (
              <AsyncPicker
                {...a}
                value={chosen}
                search={processes.search}
                placeholder="Buscar pelo cliente, pelo caso ou pelo número do processo"
                onChange={(o) => {
                  const legalCaseId = o ? processes.caseOf(o.id) : undefined;
                  setChosen(o && legalCaseId ? { ...o, legalCaseId } : null);
                  setAttached([]);
                  setErrors((e) => ({ ...e, processId: "" }));
                }}
              />
            )
          }
        </Field>
        <div className="col-span-2">
          <p className="mb-1.5 text-[12.5px] font-medium text-foreground">Modelos rápidos</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Modelos rápidos de tarefa">
            {TASK_TEMPLATES.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => applyTemplate(t)}
                className={cn(
                  "rounded-full border border-line-strong bg-surface px-2.5 py-1 text-[12px] font-medium text-foreground transition-colors hover:border-navy hover:bg-navy-50",
                  title === t.title && "border-navy bg-navy-50 text-navy",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <Field label="Título" requirement="required" error={errors.title} className="col-span-2">
          {(a) => <Input {...a} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Ex.: Embargos de declaração" />}
        </Field>
        <Field
          label="O que fazer (observação)"
          requirement="required"
          error={errors.instructions}
          hint="Escreva o caminho escolhido e o que o agente precisa saber. Pode citar o agente (ex.: “quero a Vera”): o orquestrador entende."
          className="col-span-2"
        >
          {(a) => <Textarea {...a} rows={6} maxLength={10_000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />}
        </Field>
        <Field label="Agente" requirement="optional" hint={agents && !orchestrator ? "Nenhum orquestrador configurado: escolha um agente ou peça ao ADMIN para configurar (DG Brasil)." : undefined}>
          {(a) => <Select {...a} value={agentId} onChange={(e) => setAgentId(e.target.value)} options={agentOptions} disabled={!agents} />}
        </Field>
        <Field label="Prioridade" requirement="optional">
          {(a) => <Select {...a} value={priority} onChange={(e) => setPriority(e.target.value)} options={PRIORITY_OPTIONS} />}
        </Field>
        <Field label="Prazo interno" requirement="optional" error={errors.dueAt}>
          {(a) => <Input {...a} type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />}
        </Field>
        <div className="flex items-end pb-1.5">
          <Checkbox checked={send} onChange={(e) => setSend(e.target.checked)} label="Enviar agora para a fila" description="Desmarque para só registrar." />
        </div>
        <div className="col-span-2 rounded-md border border-line bg-surface-muted px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] text-muted">
              Recurso, embargos, cumprimento e outras peças do processo só saem com os <strong className="text-foreground">autos na íntegra</strong> (PDF) no caso.
            </p>
            <Button size="sm" variant="secondary" icon={<Paperclip className="size-3.5" aria-hidden />} disabled={!chosen} onClick={() => setUploading(true)}>
              Anexar os autos
            </Button>
          </div>
          {attached.length > 0 && (
            <ul className="mt-2 space-y-1" aria-label="Anexados ao caso">
              {attached.map((t, i) => (
                <li key={`${t}-${i}`} className="flex items-center gap-1.5 text-[12.5px] text-foreground">
                  <FileText className="size-3.5 text-success" aria-hidden /> {t} <span className="text-muted">(anexado ao caso)</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** Tarefa que espera a decisão do advogado (saiu de sentença, liminar…): o envio exige o caminho escolhido. */
export const isDecisionTask = (task: { title: string; status: ProcessTaskStatus }) => task.status === "OPEN" && task.title.startsWith("Decidir: ");

export function ActDialog({
  kind,
  task,
  onClose,
  onDone,
  failed,
}: {
  kind: "send" | "complete" | "cancel";
  task: ProcessTaskDTO;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
  failed: ReturnType<typeof useActionFeedback>;
}) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const decision = kind === "send" && isDecisionTask(task);
  const copy = {
    send: decision
      ? {
          title: "Decidir o caminho e enviar",
          description: "Esta tarefa saiu de uma publicação que pede decisão do advogado. Escreva o caminho escolhido: é ele que o orquestrador segue.",
          label: "Caminho escolhido pelo advogado",
          hint: "Ex.: “Recorrer: recurso inominado contra a parte que negou os danos morais”, “Embargar: omissão sobre os juros”.",
          button: "Enviar com a decisão",
          required: true,
        }
      : {
          title: task.status === "OPEN" ? "Enviar aos agentes" : "Devolver ao agente",
          description: "A tarefa volta para a fila do orquestrador com uma nova execução.",
          label: "Observação para o agente",
          hint: "Opcional. Ex.: o que corrigir, qual documento usar.",
          button: "Enviar",
          required: false,
        },
    complete: {
      title: "Concluir tarefa",
      description: "Confirma que o que o agente fez está correto. A tarefa fica concluída na lista e na linha do tempo.",
      label: "Nota da conferência",
      hint: "Opcional.",
      button: "Concluir ✓",
      required: false,
    },
    cancel: {
      title: "Cancelar tarefa",
      description: "Se a tarefa estiver na fila, o agente não começa.",
      label: "Motivo",
      hint: decision ? undefined : "Numa tarefa de decisão, o motivo registra o que o advogado decidiu (ex.: “não recorrer”).",
      button: "Cancelar tarefa",
      required: true,
    },
  }[kind];

  async function confirm() {
    if (copy.required && !text.trim()) {
      setError(decision ? "Escreva o caminho escolhido." : "Informe o motivo.");
      return;
    }
    setSaving(true);
    const note = text.trim() || undefined;
    const result =
      kind === "send"
        ? await callAction(() => sendProcessTaskAction({ taskId: task.id, note: decision ? `Decisão do advogado: ${text.trim()}` : note }))
        : kind === "complete"
          ? await callAction(() => completeProcessTaskAction({ taskId: task.id, note }))
          : await callAction(() => cancelProcessTaskAction({ taskId: task.id, reason: text.trim() }));
    setSaving(false);
    if (!result.ok) {
      failed(result, "Não foi possível atualizar a tarefa.");
      return;
    }
    await onDone(kind === "send" ? "Tarefa enviada aos agentes" : kind === "complete" ? "Tarefa concluída" : "Tarefa cancelada");
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={copy.title}
      description={copy.description}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Voltar
          </Button>
          <Button onClick={confirm} loading={saving} variant={kind === "cancel" ? "danger" : "primary"}>
            {copy.button}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[13px] font-medium text-foreground">{task.title}</p>
      <Field label={copy.label} requirement={copy.required ? "required" : "optional"} hint={copy.hint} error={error}>
        {(a) => <Textarea {...a} rows={3} maxLength={decision ? 1970 : 2000} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
    </Dialog>
  );
}
