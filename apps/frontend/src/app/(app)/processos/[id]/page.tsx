import type { Metadata } from "next";
import { loadProcessFinance } from "@/features/finance/load";
import { loadProcessFees } from "@/features/fees/load";
import { Suspense } from "react";
import { FileSearch } from "lucide-react";
import { PageContainer } from "@/components/layout/guards";
import { AudienceSwitch, RequirePermission } from "@/components/layout/server-guards";
import { ActionErrorState } from "@/components/feedback/action-error";
import { EmptyState, SkeletonRows } from "@/components/feedback/states";
import { ButtonLink } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { ProcessDetail } from "@/features/processes/components/process-detail";
import { PortalProcessDetail } from "@/features/partner-portal/components/portal-processes";
import { getProcessAction, listProcessEventsAction, listProcessPartiesAction } from "@/server/domain/processes/actions";
import { listDeadlinesAction } from "@/server/domain/processes/deadlines/actions";
import { listDocumentsAction } from "@/server/domain/documents/actions";
import { documentListInput } from "@/features/documents/constants";
import { requestListInput } from "@/features/partner-requests/query";
import { can } from "@/lib/permissions";
import { requireAppSession } from "@/server/auth/session";
import { listReviewsAction } from "@/server/domain/reviews/actions";
import { listPartnerRequestsAction } from "@/server/domain/partner-requests/actions";
import { listProcessTasksAction } from "@/server/domain/process-tasks/actions";

export const metadata: Metadata = { title: "Processo" };

// "Buscar andamentos agora" (Server Action desta página) espera o DataJud até 2 min.
export const maxDuration = 180;

const fallback = (
  <PageContainer>
    <SkeletonRows rows={8} />
  </PageContainer>
);

function ProcessNotFound() {
  return (
    <PageContainer>
      <Panel className="mt-6">
        <EmptyState
          icon={FileSearch}
          title="Processo não encontrado."
          description="O processo pode ter sido removido ou o endereço está incorreto."
          action={
            <ButtonLink href="/processos" variant="secondary">
              Voltar para Processos
            </ButtonLink>
          }
        />
      </Panel>
    </PageContainer>
  );
}

/**
 * Ficha do processo lida no servidor (com o registro LGPD de acesso).
 * Sem acesso, id inexistente ou malformado → "não encontrado".
 */
async function InternalProcess({ id }: { id: string }) {
  // Tudo que só depende do id sai junto com a ficha (antes era em sequência).
  const session = await requireAppSession();
  const pending = Promise.all([
    listProcessPartiesAction({ processId: id, pageSize: 50 }),
    listProcessEventsAction({ processId: id, pageSize: 50 }),
    listDeadlinesAction({ processId: id, pageSize: 50 }),
    listDocumentsAction(documentListInput({ legalProcessId: id })),
    can(session.role, "reviews.view") ? listReviewsAction({ processId: id, pageSize: 50 }) : Promise.resolve(undefined),
    listProcessTasksAction({ processId: id }),
  ]);
  const result = await getProcessAction({ id });
  if (!result.ok) {
    if (result.error.code === "NOT_FOUND" || result.error.code === "VALIDATION") return <ProcessNotFound />;
    return (
      <PageContainer>
        <ActionErrorState error={result} title="Não foi possível abrir o processo." />
      </PageContainer>
    );
  }
  if (result.data.surface !== "INTERNAL") return <ProcessNotFound />;
  const [[parties, events, deadlines, documents, reviews, tasks], agreements, fees] = await Promise.all([
    pending,
    loadProcessFinance(id),
    loadProcessFees(id),
  ]);
  return (
    <Suspense fallback={fallback}>
      <ProcessDetail process={result.data.process} parties={parties} events={events} deadlines={deadlines} documents={documents} reviews={reviews} agreements={agreements} fees={fees} tasks={tasks} />
    </Suspense>
  );
}

/** Portal: ProcessPartnerDTO + movimentações oficiais/sistema, documentos e solicitações do caso. */
async function PartnerProcess({ id }: { id: string }) {
  const result = await getProcessAction({ id });
  if (!result.ok) {
    if (result.error.code === "NOT_FOUND" || result.error.code === "VALIDATION") return <ProcessNotFound />;
    return (
      <PageContainer>
        <ActionErrorState error={result} title="Não foi possível abrir o processo." />
      </PageContainer>
    );
  }
  if (result.data.surface !== "PARTNER") return <ProcessNotFound />;
  const process = result.data.process;
  const [events, documents, requests, fees] = await Promise.all([
    listProcessEventsAction({ processId: id, pageSize: 50 }),
    listDocumentsAction(documentListInput({ legalProcessId: id })),
    listPartnerRequestsAction(requestListInput({ legalCaseId: process.legalCaseId })),
    loadProcessFees(id),
  ]);
  return (
    <Suspense fallback={fallback}>
      <PortalProcessDetail process={process} events={events} documents={documents} requests={requests} fees={fees} />
    </Suspense>
  );
}

export default async function ProcessDetailPage({ params }: PageProps<"/processos/[id]">) {
  const { id } = await params;
  return (
    <AudienceSwitch
      owner={
        <RequirePermission permission="processes.view">
          <InternalProcess id={id} />
        </RequirePermission>
      }
      partner={
        <RequirePermission permission="partnerPortal.view">
          <PartnerProcess id={id} />
        </RequirePermission>
      }
    />
  );
}
