"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Archive, Check, FolderPlus, Handshake, Pencil, Send, X } from "lucide-react";
import { ACQUISITION_CHANNEL_LABEL, LEGAL_AREA_LABEL, type LegalArea } from "@/lib/constants/legal";
import { LEGAL_CASE_STATUS_LABEL, LEGAL_CASE_STATUS_TONE } from "@/lib/constants/status";
import { isAccepted, isDecidable, processBlockedReason } from "@/lib/domain/legal-case";
import { formatDateTime, formatEventTime } from "@/lib/formatting";
import { useUrlTab } from "@/lib/hooks/use-url-tab";
import type { ActionResult } from "@/lib/actions/result";
import { Can } from "@/components/layout/guards";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Callout, EmptyState } from "@/components/feedback/states";
import { StatusBadge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Avatar, Breadcrumbs } from "@/components/ui/display";
import { MenuButton } from "@/components/ui/menu";
import { DefinitionGrid, Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { TabPanel, Tabs, type TabItem } from "@/components/ui/tabs";
import type { Page } from "@/server/core/pagination";
import type { CaseCatalogDTO, CaseInternalDTO } from "@/server/domain/cases/dto";
import type { DocumentListItem } from "@/server/domain/documents/dto";
import type { RequirementDTO } from "@/server/domain/documents/requirements/dto";
import type { ProcessListItem } from "@/server/domain/processes/dto";
import { DocumentsPanel } from "@/features/documents/components/documents-panel";
import { RequirementsPanel } from "@/features/documents/components/requirements-panel";
import { RequestsPanel } from "@/features/partner-requests/components/requests-panel";
import type { PartnerRequestListItem } from "@/server/domain/partner-requests/dto";
import { usePermission } from "@/features/auth/hooks";
import { useDirectoryUser, useOrganizationName, useOrgDirectory, useOriginOptions } from "@/features/directory/directory-context";
import { ProcessListTable } from "@/features/processes/components/process-list-table";
import type { AnalysisDetailDTO, AnalysisListItem, TemplateFieldDTO } from "@/server/domain/analyses/dto";
import type { ReviewListItem } from "@/server/domain/reviews/dto";
import { AnalysisPanel } from "@/features/analyses/components/analysis-panel";
import { AgentRunsPanel } from "@/features/agent-runs/components/agent-runs-panel";
import { DEFAULT_AGENT_RUN_QUERY } from "@/features/agent-runs/list-query";
import type { AgentRunSummaryDTO } from "@/server/domain/agents/dto";
import { CaseFinancePanel } from "@/features/finance/components/case-finance-panel";
import { AuditTimeline } from "@/features/audit/components/audit-timeline";
import type { AuditEventDTO } from "@/server/domain/audit/dto";
import type { AgreementListItemDTO, CasePartnershipDTO } from "@/server/domain/finance/dto";
import { isOpen, ReviewTable } from "@/features/reviews/components/review-table";
import { useCaseActions } from "../use-case-actions";
import { ViabilityPanel } from "./viability-panel";
import { canMarkWaitingDocuments, caseStatusOverrideFor } from "../utils";
import { AcceptCaseDialog, AssignLawyerDialog, ChangeOriginDialog, EditCaseDialog, OverrideCaseStatusDialog, RejectCaseDialog } from "./case-dialogs";

const TAB_KEYS = ["visao-geral", "documentos", "analise", "revisoes", "processos", "financeiro", "atividade"] as const;
type TabKey = (typeof TAB_KEYS)[number];
type DialogKey = "accept" | "reject" | "origin" | "lawyer" | "edit" | "close" | "archive" | "wait-documents" | "reopen" | "reconsider";

/**
 * Página do caso (equipe interna), com dados do servidor (getCaseAction):
 * visão geral, documentos/pendências, análise e revisões (ADMIN/LAWYER),
 * processos, financeiro e atividade (ADMIN).
 * Precisa estar dentro de <Suspense> (useUrlTab).
 */
export function CaseDetail({
  legalCase,
  catalog,
  processes,
  documents,
  requirements,
  partnerRequests,
  analysis,
  reviews,
  finance,
  activity,
}: {
  legalCase: CaseInternalDTO;
  catalog: CaseCatalogDTO;
  processes: ActionResult<Page<ProcessListItem>>;
  documents: ActionResult<Page<DocumentListItem>>;
  requirements: ActionResult<Page<RequirementDTO>>;
  /** Só quando o caso tem parceiro vinculado. */
  partnerRequests?: ActionResult<Page<PartnerRequestListItem>>;
  /** Só ADMIN/LAWYER (analyses.start). */
  analysis?: {
    list: ActionResult<Page<AnalysisListItem>>;
    current?: ActionResult<AnalysisDetailDTO>;
    fieldDefs: TemplateFieldDTO[];
    runs: ActionResult<Page<AgentRunSummaryDTO>>;
    /** Interruptor geral da IA (039). */
    office?: { enabled: boolean; online: boolean };
  };
  /** Só ADMIN/LAWYER (reviews.view). */
  reviews?: ActionResult<Page<ReviewListItem>>;
  /** Só ADMIN (finance.view). */
  finance?: { agreements: ActionResult<Page<AgreementListItemDTO>>; partnerships: ActionResult<CasePartnershipDTO> };
  /** Só ADMIN (audit.view). */
  activity?: ActionResult<Page<AuditEventDTO>>;
}) {
  const canFinance = usePermission("finance.view");
  const [tab, setTab] = useUrlTab<TabKey>(TAB_KEYS, "visao-geral");
  const [dialog, setDialog] = useState<DialogKey | null>(null);
  const actions = useCaseActions();
  const processCount = processes.ok ? processes.data.total : undefined;

  const items = useMemo<TabItem<TabKey>[]>(
    () => [
      { key: "visao-geral", label: "Visão geral" },
      {
        key: "documentos",
        label: "Documentos",
        count: documents.ok ? documents.data.total : undefined,
        attention: requirements.ok && requirements.data.items.some((r) => r.required && (r.status === "MISSING" || r.status === "REQUESTED" || r.status === "REJECTED")),
      },
      ...(analysis ? [{ key: "analise" as const, label: "Análise" }] : []),
      ...(reviews
        ? [{ key: "revisoes" as const, label: "Revisões", count: reviews.ok ? reviews.data.items.filter(isOpen).length || undefined : undefined, attention: reviews.ok && reviews.data.items.some(isOpen) }]
        : []),
      { key: "processos", label: "Processos", count: processCount },
      ...(canFinance ? [{ key: "financeiro" as const, label: "Financeiro" }] : []),
      ...(activity ? [{ key: "atividade" as const, label: "Atividade" }] : []),
    ],
    [processCount, canFinance, documents, requirements, analysis, reviews, activity],
  );
  const close = (o: boolean) => !o && setDialog(null);

  return (
    <>
      <CaseHeader legalCase={legalCase} onDialog={setDialog} />
      {legalCase.partnerOrganizationId && (
        <div className="mb-5">
          <ViabilityPanel legalCaseId={legalCase.id} />
        </div>
      )}
      <Tabs items={items} value={tab} onChange={setTab} label="Seções do caso" className="mb-5" />
      <TabPanel tabKey={tab}>
        {tab === "visao-geral" && <CaseOverview legalCase={legalCase} onDialog={setDialog} />}
        {tab === "documentos" && (
          <div className="space-y-5">
            <RequirementsPanel legalCaseId={legalCase.id} requirements={requirements} documents={documents} />
            <DocumentsPanel
              scope={{ legalCaseId: legalCase.id }}
              initial={documents}
              title="Documentos do caso"
              description="Documentos ligados ao caso e aos processos dele. Documentos só do cadastro do cliente ficam na página do cliente."
              allowSharing={!!legalCase.partnerOrganizationId}
            />
            {partnerRequests && (
              <RequestsPanel
                scope={{ legalCaseId: legalCase.id }}
                initial={partnerRequests}
                title="Solicitações ao parceiro"
                description="Pendências deste caso enviadas ao escritório parceiro, com a conversa."
                newRequest={{ legalCaseId: legalCase.id }}
                showCase={false}
              />
            )}
          </div>
        )}
        {tab === "analise" && analysis && (
          <div className="space-y-5">
            <AnalysisPanel legalCaseId={legalCase.id} analyses={analysis.list} current={analysis.current} fieldDefs={analysis.fieldDefs} onGoToDocuments={() => setTab("documentos")} office={analysis.office} />
            <AgentRunsPanel
              legalCaseId={legalCase.id}
              initialQuery={DEFAULT_AGENT_RUN_QUERY}
              initialResult={analysis.runs}
              title="Execuções de agente neste caso"
              description="Pedidos feitos aos agentes para este caso. O resultado passa por revisão humana."
            />
          </div>
        )}
        {tab === "revisoes" && reviews && <CaseReviews reviews={reviews} />}
        {tab === "processos" && <CaseProcessesTab legalCase={legalCase} processes={processes} />}
        {tab === "financeiro" && canFinance && finance && <CaseFinancePanel legalCaseId={legalCase.id} agreements={finance.agreements} partnerships={finance.partnerships} />}
        {tab === "atividade" && activity && <AuditTimeline entityId={legalCase.id} initial={activity} description="Registro de auditoria do caso." />}
      </TabPanel>
      {dialog === "accept" && <AcceptCaseDialog legalCase={legalCase} open onOpenChange={close} />}
      {dialog === "reject" && <RejectCaseDialog legalCase={legalCase} open onOpenChange={close} />}
      {dialog === "lawyer" && <AssignLawyerDialog legalCase={legalCase} open onOpenChange={close} />}
      {dialog === "edit" && <EditCaseDialog legalCase={legalCase} catalog={catalog} open onOpenChange={close} />}
      {dialog === "origin" && <OriginDialog legalCase={legalCase} onOpenChange={close} />}
      {(dialog === "reopen" || dialog === "reconsider") && <OverrideCaseStatusDialog legalCase={legalCase} kind={dialog} open onOpenChange={close} />}
      {dialog === "close" && (
        <ConfirmDialog
          title="Encerrar caso?"
          description={`“${legalCase.title}” passa para Encerrado. Depois disso, só o Administrador reabre o caso, informando o motivo.`}
          confirmLabel="Encerrar caso"
          onConfirm={() => actions.close(legalCase.id)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "archive" && (
        <ConfirmDialog
          title="Arquivar caso?"
          description={`“${legalCase.title}” sai das listas de casos ativos e não volta a ser editado. O histórico, os documentos e os processos continuam guardados.`}
          confirmLabel="Arquivar caso"
          tone="danger"
          icon={<Archive className="size-4" aria-hidden />}
          onConfirm={() => actions.archive(legalCase.id)}
          onClose={() => setDialog(null)}
        >
          <Callout tone="warning">Arquivar não pode ser desfeito pela tela.</Callout>
        </ConfirmDialog>
      )}
      {dialog === "wait-documents" && (
        <ConfirmDialog
          title="Marcar como aguardando documentos?"
          description={`“${legalCase.title}” fica em Aguardando documentos até a documentação chegar. Registre o que falta em Documentos → Pendências documentais.`}
          confirmLabel="Marcar como aguardando"
          onConfirm={() => actions.requestDocuments(legalCase.id)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function CaseReviews({ reviews }: { reviews: ActionResult<Page<ReviewListItem>> }) {
  if (!reviews.ok) return <ActionErrorState error={reviews} title="Não foi possível carregar as revisões do caso." />;
  return (
    <Panel>
      <PanelHeader title="Revisões do caso" description="Material dos agentes e documentos aguardando ou com decisão humana." />
      {reviews.data.items.length === 0 ? <EmptyState compact title="Nenhuma revisão neste caso." /> : <ReviewTable rows={reviews.data.items} />}
    </Panel>
  );
}

function OriginDialog({ legalCase, onOpenChange }: { legalCase: CaseInternalDTO; onOpenChange: (o: boolean) => void }) {
  const allowed = useOriginOptions(legalCase.originOrganizationId);
  return <ChangeOriginDialog legalCase={legalCase} options={allowed} open onOpenChange={onOpenChange} />;
}

/* ------------------------------------------------------------------ */
/* Cabeçalho e ações por situação                                      */
/* ------------------------------------------------------------------ */

/** Origem do caso, com destaque quando é um parceiro. */
export function CaseOriginLabel({ originOrganizationId }: { originOrganizationId: string }) {
  const { owner } = useOrgDirectory();
  const name = useOrganizationName(originOrganizationId);
  if (originOrganizationId === owner.id) return <span>Escritório de origem: {owner.name}</span>;
  return (
    <span className="inline-flex items-center gap-1">
      <Handshake className="size-3.5 text-gold-600" aria-hidden />
      Escritório de origem:{" "}
      <Can permission="partners.view">
        <Link href={`/parceiros/${originOrganizationId}`} className="font-medium text-navy hover:underline underline-offset-2">
          {name ?? "Escritório parceiro"}
        </Link>
      </Can>
    </span>
  );
}

function CaseHeader({ legalCase, onDialog }: { legalCase: CaseInternalDTO; onDialog: (d: DialogKey) => void }) {
  const lawyer = useDirectoryUser(legalCase.assignedLawyerId ?? undefined);
  const actions = useCaseActions();
  const canEdit = usePermission("cases.edit");
  const canDecide = usePermission("cases.decide");
  // Exceções do caso (origem de caso aceito, reabrir, reconsiderar): só Administrador; o servidor confere o papel.
  const canOverride = usePermission("cases.origin.override");
  const [busy, setBusy] = useState<string | null>(null);
  const status = legalCase.status;
  const override = canOverride ? caseStatusOverrideFor(status) : undefined;
  const accepted = isAccepted(status);
  const locked = status === "ARCHIVED" || status === "REJECTED";

  async function act(key: string, run: () => Promise<unknown>) {
    setBusy(key);
    await run();
    setBusy(null);
  }

  const editItems = [
    ...(canEdit && !locked ? [{ key: "edit", label: "Editar dados do caso", onSelect: () => onDialog("edit") }] : []),
    ...(canEdit && !locked && (!accepted || canOverride)
      ? [{ key: "origin", label: "Alterar origem", description: accepted ? "Somente Administrador, com motivo e confirmação." : undefined, onSelect: () => onDialog("origin") }]
      : []),
    ...(canEdit && !locked ? [{ key: "lawyer", label: "Definir advogado responsável", onSelect: () => onDialog("lawyer") }] : []),
    ...(canEdit && canMarkWaitingDocuments(status)
      ? [{ key: "wait-documents", label: "Marcar como aguardando documentos", description: "Quando falta documento para analisar o caso.", onSelect: () => onDialog("wait-documents") }]
      : []),
  ];

  return (
    <header className="mb-5">
      <Breadcrumbs items={[{ label: "Casos", href: "/casos" }, { label: legalCase.title }]} />
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-foreground">{legalCase.title}</h1>
            <StatusBadge status={status} labels={LEGAL_CASE_STATUS_LABEL} tones={LEGAL_CASE_STATUS_TONE} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-muted">
            <span>
              <span className="text-subtle">Cliente</span>{" "}
              <Link href={`/clientes/${legalCase.clientId}`} className="font-medium text-navy-700 hover:underline underline-offset-2">
                {legalCase.clientName || "Cliente"}
              </Link>
            </span>
            <CaseOriginLabel originOrganizationId={legalCase.originOrganizationId} />
            <span className="inline-flex items-center gap-2">
              <span className="text-subtle">Responsável</span>
              {lawyer ? (
                <>
                  <Avatar name={lawyer.name} size="xs" />
                  <span className="text-foreground">{lawyer.name}</span>
                </>
              ) : (
                <span className="font-medium text-warning">{legalCase.assignedLawyerId ? "—" : "Não definido"}</span>
              )}
            </span>
            <span>
              <span className="text-subtle">Atualizado</span> {formatEventTime(legalCase.updatedAt)}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {editItems.length > 0 && <MenuButton label="Editar" icon={<Pencil className="size-4" aria-hidden />} items={editItems} size="md" />}
          {status === "DRAFT" && canEdit && (
            <Button icon={<Send className="size-4" aria-hidden />} loading={busy === "submit"} disabled={!!busy} onClick={() => act("submit", () => actions.submit(legalCase.id))}>
              Enviar para análise
            </Button>
          )}
          {isDecidable(status) && canDecide && (
            <>
              <Button variant="secondary" icon={<X className="size-4" aria-hidden />} disabled={!!busy} onClick={() => onDialog("reject")}>
                Rejeitar
              </Button>
              <Button icon={<Check className="size-4" aria-hidden />} disabled={!!busy} onClick={() => onDialog("accept")}>
                Aceitar
              </Button>
            </>
          )}
          {status === "ACCEPTED" && canDecide && (
            <Button variant="secondary" loading={busy === "start"} disabled={!!busy} onClick={() => act("start", () => actions.start(legalCase.id))}>
              Marcar em andamento
            </Button>
          )}
          {(status === "ACCEPTED" || status === "IN_PROGRESS") && canDecide && (
            <Button variant="secondary" disabled={!!busy} onClick={() => onDialog("close")}>
              Encerrar caso
            </Button>
          )}
          {override && (
            <Button variant="secondary" disabled={!!busy} onClick={() => onDialog(override)}>
              {override === "reopen" ? "Reabrir caso" : "Reconsiderar rejeição"}
            </Button>
          )}
          {(status === "DRAFT" || status === "CLOSED" || status === "REJECTED") && canDecide && (
            <Button variant="secondary" icon={<Archive className="size-4" aria-hidden />} disabled={!!busy} onClick={() => onDialog("archive")}>
              Arquivar
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* Abas                                                                */
/* ------------------------------------------------------------------ */

function CaseOverview({ legalCase, onDialog }: { legalCase: CaseInternalDTO; onDialog: (d: DialogKey) => void }) {
  const { owner } = useOrgDirectory();
  const originName = useOrganizationName(legalCase.originOrganizationId);
  const createdByOrg = useOrganizationName(legalCase.createdByOrganizationId);
  const createdBy = useDirectoryUser(legalCase.createdBy || undefined);
  const acceptedBy = useDirectoryUser(legalCase.acceptedBy);
  const canDecide = usePermission("cases.decide");
  const partnerOrigin = legalCase.originOrganizationId !== owner.id;
  const needsLawyer = !legalCase.assignedLawyerId && isDecidable(legalCase.status);
  // A coluna da direita só tem o painel "Parceria". Sem ele, os dados ocupam a
  // largura toda (antes sobrava um terço da tela vazio ao lado do quadro).
  const hasAside = partnerOrigin;

  return (
    <div className="grid grid-cols-12 gap-5">
      <div className={`col-span-12 space-y-5 ${hasAside ? "xl:col-span-8" : ""}`}>
        {needsLawyer && (
          <Callout
            tone="warning"
            title="Advogado responsável necessário"
            action={
              canDecide ? (
                <Button size="sm" variant="secondary" onClick={() => onDialog("lawyer")}>
                  Definir responsável
                </Button>
              ) : undefined
            }
          >
            O caso só pode ser aceito com um advogado responsável definido.
          </Callout>
        )}
        {legalCase.status === "REJECTED" && (
          <Panel>
            <PanelHeader title="Rejeição" description={legalCase.rejectedAt ? `Rejeitado em ${formatDateTime(legalCase.rejectedAt)}` : undefined} />
            <PanelBody>
              <DefinitionGrid
                items={[
                  { label: "Comunicação ao parceiro", value: legalCase.rejectionReasonPublic, wide: true },
                  { label: "Nota interna (não visível ao parceiro)", value: legalCase.rejectionReasonInternal ?? "—", wide: true },
                ]}
              />
            </PanelBody>
          </Panel>
        )}
        <Panel>
          <PanelHeader title="Dados do caso" />
          <PanelBody>
            <DefinitionGrid
              columns={hasAside ? 2 : 3}
              items={[
                { label: "Área", value: LEGAL_AREA_LABEL[legalCase.area as LegalArea] ?? legalCase.areaName },
                { label: "Parte contrária", value: legalCase.opposingParty ?? "—" },
                {
                  label: "Canal (como o cliente chegou)",
                  value: legalCase.acquisitionChannel
                    ? `${ACQUISITION_CHANNEL_LABEL[legalCase.acquisitionChannel]}${legalCase.acquisitionDetail ? ` · ${legalCase.acquisitionDetail}` : ""}`
                    : "Não informado",
                },
                { label: "Escritório de origem", value: originName ?? "—" },
                { label: "Criado por", value: `${createdBy?.name ?? "—"} · ${createdByOrg ?? "—"}` },
                { label: "Criado em", value: formatDateTime(legalCase.createdAt) },
                { label: "Enviado para análise", value: legalCase.submittedAt ? formatDateTime(legalCase.submittedAt) : "—" },
                { label: "Aceito", value: legalCase.acceptedAt ? `${formatDateTime(legalCase.acceptedAt)}${acceptedBy ? ` · ${acceptedBy.name}` : ""}` : "—" },
                { label: "Resumo", value: legalCase.summary || "—", wide: true },
                ...(legalCase.partnerNotes ? [{ label: "Observações do parceiro", value: legalCase.partnerNotes, wide: true }] : []),
                ...(legalCase.notes ? [{ label: "Observações internas", value: legalCase.notes, wide: true }] : []),
              ]}
            />
          </PanelBody>
        </Panel>
      </div>
      {hasAside && (
        <div className="col-span-12 space-y-5 xl:col-span-4">
          <Panel>
            <PanelHeader title="Parceria" />
            <PanelBody className="space-y-2 text-[13px]">
              <p className="text-[12.5px] text-muted">
                {isAccepted(legalCase.status)
                  ? "O acordo de parceria foi registrado no aceite, com a divisão do parceiro vigente quando o caso foi criado. Os valores aparecem no Financeiro."
                  : "O acordo de parceria é criado no aceite, com a divisão do parceiro vigente quando o caso foi criado."}
              </p>
              <p className="text-[12.5px] text-muted">
                {legalCase.partnerOrganizationId ? "O parceiro tem acesso operacional a este caso." : "O parceiro de origem não tem acesso operacional a este caso (vínculo não habilitado)."}
              </p>
            </PanelBody>
          </Panel>
        </div>
      )}
    </div>
  );
}

function CaseProcessesTab({ legalCase, processes }: { legalCase: CaseInternalDTO; processes: ActionResult<Page<ProcessListItem>> }) {
  const newHref = `/processos/novo?caso=${legalCase.id}`;
  // Rascunho, rejeitado e arquivado não recebem processo: em vez do botão, a explicação.
  const blocked = processBlockedReason(legalCase.status);
  if (!processes.ok) return <ActionErrorState error={processes} title="Não foi possível carregar os processos do caso." />;
  const cta = blocked ? undefined : (
    <Can permission="processes.edit">
      <ButtonLink href={newHref} icon={<FolderPlus className="size-4" aria-hidden />}>
        Cadastrar processo
      </ButtonLink>
    </Can>
  );
  if (processes.data.items.length === 0) {
    return (
      <Panel>
        <EmptyState
          icon={FolderPlus}
          title="Este caso ainda não possui processo judicial vinculado."
          description={blocked ?? "Um caso pode existir antes do processo. Cadastre o processo quando houver distribuição."}
          action={cta}
        />
      </Panel>
    );
  }
  return (
    <Panel>
      <PanelHeader
        title="Processos do caso"
        description={
          blocked ?? (processes.data.total > processes.data.items.length ? `Mostrando ${processes.data.items.length} de ${processes.data.total}. Veja todos em Processos.` : undefined)
        }
        actions={
          blocked ? undefined : (
            <Can permission="processes.edit">
              <ButtonLink href={newHref} variant="secondary" size="sm" icon={<FolderPlus className="size-4" aria-hidden />}>
                Cadastrar processo
              </ButtonLink>
            </Can>
          )
        }
      />
      <ProcessListTable rows={processes.data.items} showClient={false} />
    </Panel>
  );
}
