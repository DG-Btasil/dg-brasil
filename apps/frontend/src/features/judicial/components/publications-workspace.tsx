"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Tabs, type TabItem } from "@/components/ui/tabs";
import { callAction } from "@/lib/actions/result";
import { TasksBoard, type TasksView } from "@/features/process-tasks/components/tasks-board";
import { countPublicationDecisionsAction } from "@/server/domain/judicial/actions";
import { PublicationsInbox } from "./publications-inbox";

type Section = "publicacoes" | "tarefas";
/** Parâmetro da URL com a seção ("lista" é a aba das publicações; "aba", a da ficha do processo). */
const SECTION_PARAM = "secao";
const TASKS_VIEWS: readonly TasksView[] = ["abertas", "decisao", "minhas", "concluidas"];

/**
 * Publicações e Tarefas (087), só a equipe do escritório. As publicações que
 * pedem decisão do advogado (sentença, liminar, gratuidade…) ganham aba e
 * contador próprios; a aba Tarefas reúne as tarefas para os agentes de todos
 * os processos.
 */
export function PublicationsWorkspace() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const section: Section = params.get(SECTION_PARAM) === "tarefas" ? "tarefas" : "publicacoes";
  const tasksView = params.get("tarefas");
  const [decisions, setDecisions] = useState<number>();

  useEffect(() => {
    let alive = true;
    callAction(() => countPublicationDecisionsAction({ mine: false })).then((r) => alive && r.ok && setDecisions(r.data));
    return () => {
      alive = false;
    };
  }, [section]);

  const items: TabItem<Section>[] = [
    { key: "publicacoes", label: "Publicações", count: decisions || undefined, attention: !!decisions },
    { key: "tarefas", label: "Tarefas" },
  ];

  return (
    <>
      <Tabs
        items={items}
        value={section}
        onChange={(s) => {
          const next = new URLSearchParams();
          if (s === "tarefas") next.set(SECTION_PARAM, "tarefas");
          router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
        }}
        label="Publicações e tarefas"
        className="mb-4"
      />
      {section === "tarefas" ? (
        <TasksBoard initialView={TASKS_VIEWS.includes(tasksView as TasksView) ? (tasksView as TasksView) : "abertas"} />
      ) : (
        <PublicationsInbox decisionCount={decisions} />
      )}
    </>
  );
}
