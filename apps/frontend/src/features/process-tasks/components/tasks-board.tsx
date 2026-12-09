"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ClipboardList, Gavel, Plus, RotateCcw, Send, CheckCircle2 } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState, SkeletonRows } from "@/components/feedback/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SearchInput, Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelHeader } from "@/components/ui/panel";
import { TBody, THead, Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs, type TabItem } from "@/components/ui/tabs";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { cn } from "@/lib/cn";
import { formatCNJ, formatDateTime } from "@/lib/formatting";
import { useDebouncedCallback } from "@/lib/hooks/use-server-list";
import { usePermission } from "@/features/auth/hooks";
import { useOrganizationName, useOrgDirectory } from "@/features/directory/directory-context";
import { DECISION_TOPIC_LABEL, type DecisionTopic } from "@/server/domain/judicial/dto";
import { listAllProcessTasksAction, listTaskAgentsAction } from "@/server/domain/process-tasks/actions";
import type { ProcessTaskListItemDTO, ProcessTaskPageDTO, TaskAgentDTO } from "@/server/domain/process-tasks/dto";
import { useToast } from "@/store/ui-store";
import { ActDialog, isDecisionTask, NewTaskDialog, TASK_STATUS_LABEL, TASK_STATUS_TONE } from "./task-dialogs";

export type TasksView = "abertas" | "decisao" | "minhas" | "concluidas";
const VIEWS: TabItem<TasksView>[] = [
  { key: "abertas", label: "Em aberto" },
  { key: "decisao", label: "Esperando decisão" },
  { key: "minhas", label: "Minhas" },
  { key: "concluidas", label: "Concluídas" },
];
const FILTER: Record<TasksView, Record<string, unknown>> = {
  abertas: { status: ["OPEN_ALL"] },
  decisao: { decision: true },
  minhas: { status: ["OPEN_ALL"], mine: true },
  concluidas: { status: ["DONE", "CANCELLED"] },
};
const EMPTY: Record<TasksView, string> = {
  abertas: "Nenhuma tarefa em aberto.",
  decisao: "Nenhuma tarefa esperando decisão do advogado.",
  minhas: "Nenhuma tarefa sua em aberto.",
  concluidas: "Nenhuma tarefa concluída.",
};
const PAGE = 25;

const topicsLabel = (topics?: string[]) =>
  (topics ?? []).map((t) => DECISION_TOPIC_LABEL[t as DecisionTopic] ?? t).join(", ");

/**
 * Tarefas para os agentes de TODOS os processos (Publicações → Tarefas, 087).
 * A equipe escreve o que fazer, com o processo de contexto; o orquestrador
 * escolhe o agente (ou a pessoa escolhe) e o resultado vai para Revisões. O
 * que saiu de sentença, liminar, gratuidade… espera o advogado decidir o
 * caminho ("Esperando decisão"). Só a equipe do escritório.
 */
export function TasksBoard({ initialView = "abertas" }: { initialView?: TasksView }) {
  const canWork = usePermission("analyses.start");
  const failed = useActionFeedback();
  const toast = useToast();
  const [view, setView] = useState<TasksView>(initialView);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [agentId, setAgentId] = useState("");
  const [origin, setOrigin] = useState("");
  const { owner, partners } = useOrgDirectory();
  const [agents, setAgents] = useState<TaskAgentDTO[]>([]);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ActionResult<ProcessTaskPageDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  const [acting, setActing] = useState<{ kind: "send" | "complete" | "cancel"; task: ProcessTaskListItemDTO } | null>(null);
  const commit = useDebouncedCallback((text: string) => {
    setQuery(text.trim());
    setPage(1);
  });
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    void callAction(() => listTaskAgentsAction()).then((r) => alive && r.ok && setAgents(r.data));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const input = { ...FILTER[view], search: query || undefined, agentId: agentId || undefined, origin: origin || undefined, page, pageSize: PAGE };
    callAction(() => listAllProcessTasksAction(input)).then((r) => alive && setData(r));
    return () => {
      alive = false;
    };
  }, [view, query, agentId, origin, page, version]);

  // Tarefa com os agentes muda no computador do escritório: confere de tempos em tempos.
  const busy = data?.ok && data.data.items.some((t) => t.status === "QUEUED" || t.status === "IN_PROGRESS");
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(reload, 20_000);
    return () => clearInterval(timer);
  }, [busy, reload]);

  const agentOptions = useMemo(() => agents.map((a) => ({ value: a.id, label: a.isOrchestrator ? `${a.name} (orquestrador)` : a.name })), [agents]);

  async function done(message: string) {
    toast({ tone: "success", title: message });
    setActing(null);
    reload();
  }

  return (
    <Panel>
      <PanelHeader
        title="Tarefas para os agentes"
        description="Escreva o que precisa ser feito e escolha o processo: o orquestrador chama o agente certo e o resultado volta para Revisões. Sentença, liminar, gratuidade e outras decisões esperam o advogado escolher o caminho."
        actions={
          canWork ? (
            <Button size="sm" icon={<Plus className="size-4" aria-hidden />} onClick={() => setCreating(true)}>
              Nova tarefa
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-wrap items-center gap-3 px-5 pt-3">
        <Tabs
          items={VIEWS}
          value={view}
          onChange={(v) => {
            setView(v);
            setPage(1);
            setData(null);
          }}
          label="Filtro das tarefas"
        />
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3" role="search" aria-label="Filtrar tarefas">
        <SearchInput
          aria-label="Buscar tarefas por título, cliente, caso ou número do processo"
          placeholder="Buscar por título, cliente, caso ou número do processo"
          value={search}
          maxLength={120}
          onChange={(e) => {
            setSearch(e.target.value);
            commit(e.target.value);
          }}
          className="w-[380px] max-w-full"
        />
        <Select
          aria-label="Agente"
          placeholder="Todos os agentes"
          options={agentOptions}
          value={agentId}
          onChange={(e) => {
            setAgentId(e.target.value);
            setPage(1);
          }}
          className="h-8 w-[240px] text-[12.5px]"
        />
        <Select
          aria-label="Origem"
          placeholder="Todas as origens"
          options={[{ value: "OWN", label: `${owner.name || "Escritório"} (sem parceiro)` }, ...partners.map((p) => ({ value: p.id, label: `Parceiro: ${p.name}` }))]}
          value={origin}
          onChange={(e) => {
            setOrigin(e.target.value);
            setPage(1);
          }}
          className="h-8 w-[220px] text-[12.5px]"
        />
      </div>
      {!data ? (
        <div className="p-5">
          <SkeletonRows rows={5} />
        </div>
      ) : !data.ok ? (
        <ActionErrorState error={data} onRetry={reload} title="Não foi possível carregar as tarefas." />
      ) : data.data.items.length === 0 ? (
        <EmptyState
          compact
          icon={view === "decisao" ? Gavel : ClipboardList}
          title={query || agentId || origin ? "Nenhuma tarefa corresponde aos filtros." : EMPTY[view]}
          description={view === "abertas" && canWork && !query ? "Ex.: “Embargos de declaração contra a sentença”, “Parecer: vale a pena recorrer?”." : undefined}
        />
      ) : (
        <>
          <Table caption="Tarefas para os agentes">
            <THead>
              <tr>
                <Th>Tarefa</Th>
                <Th>Processo</Th>
                <Th>Agente</Th>
                <Th>Prazo interno</Th>
                <Th className="text-right">Ação</Th>
              </tr>
            </THead>
            <TBody>
              {data.data.items.map((t) => (
                <TaskLine key={t.id} task={t} canWork={canWork} onAct={(kind) => setActing({ kind, task: t })} />
              ))}
            </TBody>
          </Table>
          <div className="px-5 py-3">
            <Pagination page={page} pageSize={PAGE} total={data.data.total} onPageChange={setPage} noun={{ one: "tarefa", many: "tarefas" }} />
          </div>
        </>
      )}
      {creating && (
        <NewTaskDialog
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

function TaskLine({ task, canWork, onAct }: { task: ProcessTaskListItemDTO; canWork: boolean; onAct: (kind: "send" | "complete" | "cancel") => void }) {
  const finished = task.status === "DONE" || task.status === "CANCELLED";
  const decision = isDecisionTask(task);
  return (
    <Tr className={cn(finished && "bg-surface-muted/50")}>
      <Td className="max-w-[420px] text-[12.5px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cn("font-semibold", finished ? "text-muted line-through decoration-1" : "text-foreground")}>{task.title}</span>
          <Badge tone={TASK_STATUS_TONE[task.status]}>{TASK_STATUS_LABEL[task.status]}</Badge>
          {(task.priority === "HIGH" || task.priority === "URGENT") && <Badge tone={task.priority === "URGENT" ? "danger" : "orange"}>{task.priority === "URGENT" ? "Urgente" : "Alta"}</Badge>}
          {decision && (
            <Badge tone="danger" icon={<Gavel className="size-3" aria-hidden />}>
              Decisão do advogado{task.decisionTopics?.length ? `: ${topicsLabel(task.decisionTopics)}` : ""}
            </Badge>
          )}
        </div>
        <p className="mt-0.5 line-clamp-2 text-muted">{task.instructions}</p>
        {task.lastError && task.status === "OPEN" && <p className={cn("mt-0.5", decision ? "text-danger" : "text-warning")}>{task.lastError}</p>}
        {task.status === "CANCELLED" && task.cancelReason && <p className="mt-0.5 text-muted">Cancelada: {task.cancelReason}</p>}
        {task.status === "IN_REVIEW" && (
          <p className="mt-0.5 text-muted">
            O agente entregou: confira em{" "}
            <Link href={`/revisoes?processo=${task.processId}`} className="font-medium text-navy hover:underline underline-offset-2">
              Revisões
            </Link>
            .
          </p>
        )}
      </Td>
      <Td className="text-[12.5px]">
        <Link href={`/processos/${task.processId}?aba=tarefas`} className="font-medium text-navy hover:underline underline-offset-2">
          {task.processTitle || task.caseTitle || (task.cnjNumber ? formatCNJ(task.cnjNumber) : "Processo")}
        </Link>
        <span className="block text-muted">{[task.clientName, task.cnjNumber ? formatCNJ(task.cnjNumber) : undefined].filter(Boolean).join(" · ")}</span>
        {task.partnerOrganizationId && <PartnerTag id={task.partnerOrganizationId} />}
      </Td>
      <Td className="text-[12.5px] text-foreground">{task.agentName ?? <span className="text-muted">Orquestrador decide</span>}</Td>
      <Td className="whitespace-nowrap tabular text-[12.5px]">{task.dueAt ? formatDateTime(task.dueAt) : <span className="text-subtle">—</span>}</Td>
      <Td className="text-right">
        {canWork && !finished && (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {task.status === "IN_REVIEW" && (
              <Button size="sm" icon={<CheckCircle2 className="size-4" aria-hidden />} onClick={() => onAct("complete")}>
                Concluir
              </Button>
            )}
            {(task.status === "OPEN" || task.status === "IN_REVIEW") && (
              <Button
                size="sm"
                variant={decision ? "primary" : "secondary"}
                icon={task.status === "OPEN" ? <Send className="size-4" aria-hidden /> : <RotateCcw className="size-4" aria-hidden />}
                onClick={() => onAct("send")}
              >
                {task.status === "OPEN" ? (decision ? "Decidir e enviar" : "Enviar") : "Devolver"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => onAct("cancel")}>
              Cancelar
            </Button>
          </div>
        )}
      </Td>
    </Tr>
  );
}

/** Parceiro do caso da tarefa (089). */
function PartnerTag({ id }: { id: string }) {
  const name = useOrganizationName(id);
  return (
    <Badge tone="gold" className="mt-0.5">
      Parceiro: {name ?? "—"}
    </Badge>
  );
}
