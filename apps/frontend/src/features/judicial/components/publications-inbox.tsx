"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Gavel, Newspaper, SearchX } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState, SkeletonRows } from "@/components/feedback/states";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SearchInput, Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelHeader } from "@/components/ui/panel";
import { TBody, THead, Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs, type TabItem } from "@/components/ui/tabs";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { formatCNJ, formatDate } from "@/lib/formatting";
import { useDebouncedCallback } from "@/lib/hooks/use-server-list";
import { useLawyerOptions, useOrganizationName, useOrgDirectory } from "@/features/directory/directory-context";
import { getDecisionOriginsAction, listJudicialPublicationsAction, listPublicationCourtsAction } from "@/server/domain/judicial/actions";
import {
  DECISION_TOPIC_LABEL,
  DECISION_TOPICS,
  type DecisionOriginCountDTO,
  type DecisionTopic,
  type JudicialPublicationDTO,
  type PublicationCourtDTO,
  type PublicationPageDTO,
} from "@/server/domain/judicial/dto";
import { decisionLabel, TRIAGE_LABEL, TRIAGE_TONE } from "../labels";
import { PublicationDrawer } from "./publication-drawer";

type View = "minhas" | "abertas" | "decisao" | "agente" | "tratadas";
const VIEWS: TabItem<View>[] = [
  { key: "minhas", label: "Minhas a tratar" },
  { key: "abertas", label: "Todas a tratar" },
  { key: "decisao", label: "Decisão do advogado" },
  { key: "agente", label: "Com o agente" },
  { key: "tratadas", label: "Tratadas" },
];
const FILTER: Record<View, { status?: "OPEN" | "WITH_AGENT" | "DONE"; mine?: boolean; decision?: boolean }> = {
  minhas: { status: "OPEN", mine: true },
  abertas: { status: "OPEN" },
  decisao: { decision: true },
  agente: { status: "WITH_AGENT" },
  tratadas: { status: "DONE" },
};
const PAGE = 25;

/** Parâmetro da URL com a aba escolhida ("aba" já é a aba da ficha do processo). */
const VIEW_PARAM = "lista";
const isView = (v: string | null): v is View => v === "minhas" || v === "abertas" || v === "decisao" || v === "agente" || v === "tratadas";

/**
 * Filtros (089), na URL para o link abrir igual (a busca fica só na tela: pode
 * ter CPF/número). Valem em todas as abas; "situação" só na de decisão.
 */
const P = { origin: "origem", topic: "assunto", responsible: "advogado", due: "prazo", state: "situacao", court: "tribunal" } as const;
const COURT = /^[A-Za-z0-9 .-]{2,40}$/;
/** Na aba de decisão, a situação do PRAZO vem em texto menor, separada da decisão (090). */
const DEADLINE_STATE: Record<JudicialPublicationDTO["triageStatus"], string> = { PENDING: "a tratar", WITH_AGENT: "com o agente", DONE: "tratado" };
const DUE_OPTIONS = [
  { value: "7dias", label: "Prazo vence em até 7 dias (inclui vencidos)" },
  { value: "sem", label: "Sem prazo lançado" },
];
const DUE_TO_SERVER: Record<string, "NEXT_7_DAYS" | "NONE"> = { "7dias": "NEXT_7_DAYS", sem: "NONE" };
const STATE_OPTIONS = [
  { value: "", label: "Pendentes" },
  { value: "resolvidas", label: "Já decididas" },
  { value: "todas", label: "Pendentes e decididas" },
];
const STATE_TO_SERVER: Record<string, "RESOLVED" | "ALL"> = { resolvidas: "RESOLVED", todas: "ALL" };
const TOPIC_OPTIONS = DECISION_TOPICS.map((t) => ({ value: t, label: DECISION_TOPIC_LABEL[t] }));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lista vazia: a frase diz qual aba está vazia. */
const EMPTY_TITLE: Record<View, string> = {
  minhas: "Nenhuma publicação sua a tratar.",
  abertas: "Nenhuma publicação a tratar.",
  decisao: "Nenhuma publicação esperando decisão do advogado.",
  agente: "Nenhuma publicação com o agente.",
  tratadas: "Nenhuma publicação tratada.",
};
const EMPTY_DESCRIPTION: Partial<Record<View, string>> = {
  minhas: "Publicações dos processos em que você é o responsável aparecem aqui.",
  agente: "Publicação enviada a um agente para ler e propor o prazo fica aqui até a resposta chegar em Revisões.",
  decisao: "Sentença, acórdão, liminar, gratuidade, extinção, incompetência, emenda e perícia ficam aqui até o advogado criar a tarefa ou registrar o que decidiu.",
};

/**
 * Caixa de publicações do DJEN (equipe interna). Cada publicação de processo
 * cadastrado chega aqui "a tratar" até uma pessoa criar o prazo ou registrar
 * que não há prazo. `processId`: só as de um processo (aba do processo).
 */
export function PublicationsInbox({ processId, decisionCount }: { processId?: string; decisionCount?: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  // A aba escolhida vai para a URL: recarregar ou mandar o link abre na mesma aba.
  const fromUrl = params.get(VIEW_PARAM);
  const view: View = isView(fromUrl) && !(processId && fromUrl === "minhas") ? fromUrl : processId ? "abertas" : "minhas";
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ActionResult<PublicationPageDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const openId = params.get("id");
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const lawyers = useLawyerOptions();
  const { owner, partners } = useOrgDirectory();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const commitSearch = useDebouncedCallback((text: string) => {
    setQuery(text.trim());
    setPage(1);
  });

  // Filtros da URL (089), só valores conhecidos.
  const originParam = params.get(P.origin) ?? "";
  const origin = originParam === "escritorio" ? "OWN" : UUID.test(originParam) ? originParam : "";
  const topic = (DECISION_TOPICS as readonly string[]).includes(params.get(P.topic) ?? "") ? (params.get(P.topic) as DecisionTopic) : "";
  const responsible = UUID.test(params.get(P.responsible) ?? "") ? (params.get(P.responsible) as string) : "";
  const due = DUE_TO_SERVER[params.get(P.due) ?? ""] ? (params.get(P.due) as string) : "";
  const state = view === "decisao" && STATE_TO_SERVER[params.get(P.state) ?? ""] ? (params.get(P.state) as string) : "";
  const court = COURT.test(params.get(P.court) ?? "") ? (params.get(P.court) as string) : "";
  const activeFilters = [origin, topic, responsible, due, state, court, query].filter(Boolean).length;
  const filterKey = JSON.stringify({ origin, topic, responsible, due, state, court, query });
  const [courts, setCourts] = useState<PublicationCourtDTO[]>([]);
  const [origins, setOrigins] = useState<DecisionOriginCountDTO[]>([]);

  useEffect(() => {
    let alive = true;
    callAction(() => listPublicationCourtsAction()).then((r) => alive && r.ok && setCourts(r.data));
    return () => {
      alive = false;
    };
  }, []);

  // Decisões pendentes por origem (089): a faixa de contadores da aba de decisão.
  const showOrigins = view === "decisao" && !processId;
  useEffect(() => {
    if (!showOrigins) return;
    let alive = true;
    callAction(() => getDecisionOriginsAction()).then((r) => alive && r.ok && setOrigins(r.data));
    return () => {
      alive = false;
    };
  }, [showOrigins, version]);

  useEffect(() => {
    let alive = true;
    const f = processId
      ? view === "decisao"
        ? { decision: true }
        : { status: view === "tratadas" ? "DONE" : view === "agente" ? "WITH_AGENT" : "OPEN" }
      : FILTER[view];
    const x = JSON.parse(filterKey) as { origin: string; topic: string; responsible: string; due: string; state: string; court: string; query: string };
    const filters = {
      origin: x.origin || undefined,
      topic: x.topic || undefined,
      responsibleId: x.responsible || undefined,
      due: x.due ? DUE_TO_SERVER[x.due] : undefined,
      decisionState: x.state ? STATE_TO_SERVER[x.state] : undefined,
      court: x.court || undefined,
      search: x.query || undefined,
    };
    callAction(() => listJudicialPublicationsAction({ ...f, ...filters, processId, page, pageSize: PAGE })).then((r) => alive && setData(r));
    return () => {
      alive = false;
    };
  }, [view, page, processId, version, filterKey]);

  /** Troca um filtro na URL e volta para a página 1. */
  const setFilter = (key: (typeof P)[keyof typeof P], value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    setPage(1);
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(params.toString());
    Object.values(P).forEach((k) => next.delete(k));
    setSearch("");
    setQuery("");
    setPage(1);
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  };
  const originOptions = [
    { value: "escritorio", label: `${owner.name || "Escritório"} (sem parceiro)` },
    ...partners.map((p) => ({ value: p.id, label: `Parceiro: ${p.name}` })),
  ];

  const open = (id: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (id) next.set("id", id);
    else next.delete("id");
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  };

  const setView = (v: View) => {
    const next = new URLSearchParams(params.toString());
    next.set(VIEW_PARAM, v);
    // Até a lista da aba nova chegar, nada da aba anterior fica na tela.
    setData(null);
    router.replace(`${pathname}?${next}`, { scroll: false });
  };

  const tabs = (processId ? VIEWS.filter((v) => v.key !== "minhas") : VIEWS).map((v) =>
    v.key === "decisao" && decisionCount ? { ...v, count: decisionCount, attention: true } : v,
  );

  return (
    <Panel>
      <PanelHeader
        title={processId ? "Publicações do processo" : "Publicações do DJEN"}
        description="Publicações dos processos cadastrados, capturadas pelas OABs acompanhadas. O prazo é tratado por uma pessoa ou pelo agente de prazos; sentença, liminar, gratuidade e outras decisões esperam o advogado escolher o caminho."
      />
      <div className="px-5 pt-3">
        <Tabs
          items={tabs}
          value={view}
          onChange={(v) => {
            setView(v);
            setPage(1);
          }}
          label="Filtro das publicações"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-5 py-3" role="search" aria-label="Filtrar publicações">
        <SearchInput
          aria-label="Buscar por cliente, caso, processo, vara ou número CNJ"
          placeholder="Buscar por cliente, caso, processo, vara ou número"
          value={search}
          maxLength={120}
          onChange={(e) => {
            setSearch(e.target.value);
            commitSearch(e.target.value);
          }}
          className="w-[300px] max-w-full"
        />
        {!processId && (
          <Select
            aria-label="Origem"
            placeholder="Todas as origens"
            options={originOptions}
            value={originParam === "escritorio" || UUID.test(originParam) ? originParam : ""}
            onChange={(e) => setFilter(P.origin, e.target.value)}
            className="h-8 w-[220px] text-[12.5px]"
          />
        )}
        <Select
          aria-label="Assunto da decisão"
          placeholder="Qualquer assunto"
          options={TOPIC_OPTIONS}
          value={topic}
          onChange={(e) => setFilter(P.topic, e.target.value)}
          className="h-8 w-[190px] text-[12.5px]"
        />
        {!processId && (
          <Select
            aria-label="Advogado responsável"
            placeholder="Qualquer advogado"
            options={lawyers}
            value={responsible}
            onChange={(e) => setFilter(P.responsible, e.target.value)}
            className="h-8 w-[200px] text-[12.5px]"
          />
        )}
        {!processId && courts.length > 0 && (
          <Select
            aria-label="Tribunal"
            placeholder="Todos os tribunais"
            options={courts.map((c) => ({ value: c.court, label: c.court }))}
            value={court}
            onChange={(e) => setFilter(P.court, e.target.value)}
            className="h-8 w-[160px] text-[12.5px]"
          />
        )}
        <Select
          aria-label="Prazo"
          placeholder="Qualquer prazo"
          options={DUE_OPTIONS}
          value={due}
          onChange={(e) => setFilter(P.due, e.target.value)}
          className="h-8 w-[260px] text-[12.5px]"
        />
        {view === "decisao" && (
          <Select
            aria-label="Situação da decisão"
            options={STATE_OPTIONS}
            value={state}
            onChange={(e) => setFilter(P.state, e.target.value)}
            className="h-8 w-[190px] text-[12.5px]"
          />
        )}
        {activeFilters > 0 && (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            Limpar filtros
          </Button>
        )}
        {data?.ok && (
          <p className="ml-auto text-[12.5px] text-muted" aria-live="polite">
            {data.data.total} {data.data.total === 1 ? "publicação" : "publicações"}
            {view === "decisao" && " · a tratar primeiro, depois o prazo mais próximo"}
          </p>
        )}
      </div>
      {showOrigins && origins.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2.5" role="group" aria-label="Decisões pendentes por origem">
          <span className="text-[12px] font-medium text-muted">Pendentes por origem:</span>
          {origins.map((o) => {
            const value = o.origin === "OWN" ? "escritorio" : o.origin;
            const active = originParam === value;
            const name = o.origin === "OWN" ? owner.name || "Escritório" : partners.find((p) => p.id === o.origin)?.name ?? "Parceiro";
            return (
              <button
                key={o.origin}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(P.origin, active ? "" : value)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-colors ${
                  active ? "border-navy bg-navy text-white" : "border-line-strong bg-surface text-foreground hover:border-navy hover:bg-navy-50"
                }`}
              >
                {o.origin === "OWN" ? name : `Parceiro: ${name}`}
                <span className={`tabular ${active ? "text-white/80" : "text-muted"}`}>{o.total}</span>
              </button>
            );
          })}
        </div>
      )}
      {!data ? (
        <div className="p-5">
          <SkeletonRows rows={5} />
        </div>
      ) : !data.ok ? (
        <ActionErrorState error={data} title="Não foi possível carregar as publicações." />
      ) : data.data.items.length === 0 ? (
        activeFilters > 0 ? (
          <EmptyState
            compact
            icon={SearchX}
            title="Nenhuma publicação corresponde aos filtros."
            action={
              <Button variant="secondary" onClick={clearFilters}>
                Limpar filtros
              </Button>
            }
          />
        ) : (
          <EmptyState compact icon={Newspaper} title={EMPTY_TITLE[view]} description={EMPTY_DESCRIPTION[view]} />
        )
      ) : (
        <>
          <Table caption="Publicações">
            <THead>
              <tr>
                <Th>Disponibilizada</Th>
                {!processId && <Th>Processo</Th>}
                <Th>Publicação</Th>
                <Th>Situação</Th>
                <Th className="text-right">Ação</Th>
              </tr>
            </THead>
            <TBody>
              {data.data.items.map((p) => (
                <Tr key={p.id} className="cursor-pointer" onClick={() => open(p.id)}>
                  <Td className="whitespace-nowrap tabular text-[12.5px]">{formatDate(p.availableOn)}</Td>
                  {!processId && (
                    <Td className="text-[12.5px]">
                      <Link href={`/processos/${p.legalProcessId}`} onClick={(e) => e.stopPropagation()} className="font-medium text-navy hover:underline underline-offset-2">
                        {/* Processo sem título próprio leva o nome do caso. */}
                        {p.processTitle || p.caseTitle || formatCNJ(p.cnjNumber)}
                      </Link>
                      <span className="block text-muted">{p.clientName ?? ""}</span>
                      <OriginTag p={p} />
                    </Td>
                  )}
                  <Td className="text-[12.5px]">
                    <span className="font-medium text-foreground">
                      {p.documentType ?? p.communicationType ?? "Publicação"} · {p.court ?? ""}
                    </span>
                    {p.decisionNeeded && !p.decisionResolvedAt && (
                      <Badge tone="danger" icon={<Gavel className="size-3" aria-hidden />} className="ml-1.5">
                        Decisão do advogado: {decisionLabel(p.decisionTopics)}
                      </Badge>
                    )}
                    {p.decisionNeeded && p.decisionResolvedAt && (
                      <Badge tone="success" className="ml-1.5">
                        Decidido
                      </Badge>
                    )}
                    {p.cancelledAt && (
                      <Badge tone="danger" className="ml-1.5">
                        Cancelada
                      </Badge>
                    )}
                    <span className="mt-0.5 block line-clamp-2 text-muted">{p.excerpt}</span>
                    {view === "decisao" && (
                      <span className={`mt-0.5 block font-medium ${p.deadline ? "text-foreground" : "text-warning"}`}>
                        {p.deadline ? `Prazo: ${formatDate(p.deadline.dueOn ?? p.deadline.dueAt)}` : "Sem prazo lançado"}
                      </span>
                    )}
                  </Td>
                  <Td>
                    {view === "decisao" ? (
                      <>
                        {p.decisionResolvedAt ? <Badge tone="success">Decidido</Badge> : <Badge tone="danger">Esperando decisão</Badge>}
                        {/* O prazo é outra coisa: a Diana ou a equipe pode já ter lançado sem o advogado ter decidido o caminho. */}
                        <span className="mt-1 block whitespace-nowrap text-[11.5px] text-muted">Prazo: {DEADLINE_STATE[p.triageStatus]}</span>
                      </>
                    ) : (
                      <StatusBadge status={p.triageStatus} labels={TRIAGE_LABEL} tones={TRIAGE_TONE} />
                    )}
                  </Td>
                  <Td className="text-right">
                    {/* A linha inteira abre com o mouse; o botão abre pelo teclado e por leitor de tela. */}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Abrir a publicação de ${formatDate(p.availableOn)}, ${p.processTitle || p.caseTitle || formatCNJ(p.cnjNumber)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        open(p.id);
                      }}
                    >
                      Abrir
                    </Button>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          <div className="px-5 py-3">
            <Pagination page={page} pageSize={PAGE} total={data.data.total} onPageChange={setPage} noun={{ one: "publicação", many: "publicações" }} />
          </div>
        </>
      )}
      {openId && <PublicationDrawer key={openId} id={openId} onClose={() => open(null)} onChanged={reload} />}
    </Panel>
  );
}

/** De onde é o caso: o parceiro do caso ou, sem ele, a origem quando ela é um parceiro (089). */
function OriginTag({ p }: { p: JudicialPublicationDTO }) {
  const { owner } = useOrgDirectory();
  const partnerId = p.partnerOrganizationId ?? (p.originOrganizationId && p.originOrganizationId !== owner.id ? p.originOrganizationId : undefined);
  const name = useOrganizationName(partnerId);
  if (!partnerId) return null;
  return (
    <Badge tone="gold" className="mt-0.5">
      Parceiro: {name ?? "—"}
    </Badge>
  );
}
