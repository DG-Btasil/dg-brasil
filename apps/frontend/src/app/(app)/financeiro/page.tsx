import type { Metadata } from "next";
import { loadAllPages } from "@/lib/actions/all-pages";
import { AudienceSwitch, RequirePermission } from "@/components/layout/server-guards";
import { AgreementsPanel } from "@/features/finance/components/agreements-table";
import { CaseValueCheckPanel } from "@/features/finance/components/case-value-check-panel";
import { ExpensesPanel } from "@/features/finance/components/expenses-panel";
import { FeeModelsPanel } from "@/features/finance/components/fee-models-panel";
import { FinanceWorkspace } from "@/features/finance/components/finance-workspace";
import { ProcessFinanceTable } from "@/features/finance/components/process-finance-table";
import { ReceivablesPanel } from "@/features/finance/components/receivables-panel";
import {
  agreementQueryFromSearchParams,
  agreementQueryToInput,
  expenseQueryFromSearchParams,
  expenseQueryToInput,
  financeTabFromSearchParams,
  processFinanceQueryFromSearchParams,
  processFinanceQueryToInput,
  receivableQueryFromSearchParams,
  receivableQueryToInput,
  type FinanceTab,
} from "@/features/finance/list-query";
import { PageContainer } from "@/components/layout/guards";
import { PageHeader } from "@/components/ui/display";
import { OWNER_OFFICE_NAME } from "@/lib/constants/office";
import { FeeEntriesPanel } from "@/features/fees/components/fee-entries-panel";
import { DEFAULT_FEE_FILTERS, feeListInput, type FeeListFilters } from "@/features/fees/list-filters";
import { FeeDashboard } from "@/features/fees/components/fee-dashboard";
import { dashboardFiltersFromSearchParams } from "@/features/fees/dashboard";
import { FeeOverview } from "@/features/fees/components/fee-overview";
import { getFeeDashboardAction, getFeeSummaryAction, listFeeEntriesAction } from "@/server/domain/fees/actions";
import { getCaseCatalogAction } from "@/server/domain/cases/actions";
import {
  exportAgreementsAction,
  exportExpensesAction,
  exportProcessFinanceAction,
  exportReceivablesAction,
  listAgreementRowsAction,
  listExpensesAction,
  listFeeModelsAction,
  listProcessFinanceAction,
  listReceivablesAction,
} from "@/server/domain/finance/actions";
import { todaySaoPaulo } from "@/server/domain/finance/schemas";

export const metadata: Metadata = { title: "Financeiro" };

type Params = Record<string, string | string[] | undefined>;

/** `?aguardando=1` (atalho dos indicadores) abre a lista já filtrada. */
function feeFiltersFromSearchParams(params: Params): FeeListFilters {
  const v = params.aguardando;
  return { ...DEFAULT_FEE_FILTERS, awaitingMe: (Array.isArray(v) ? v[0] : v) === "1" };
}

/** Lê NO SERVIDOR só os dados da aba aberta (com os filtros da URL). */
async function InternalTab({ tab, searchParams }: { tab: FinanceTab; searchParams: Params }) {
  switch (tab) {
    case "processos": {
      const query = processFinanceQueryFromSearchParams(searchParams);
      return <ProcessFinanceTable initialQuery={query} initialResult={await listProcessFinanceAction(processFinanceQueryToInput(query))} exportAction={exportProcessFinanceAction} />;
    }
    case "contratos": {
      const query = agreementQueryFromSearchParams(searchParams);
      return (
        <AgreementsPanel
          initialQuery={query}
          initialResult={await listAgreementRowsAction(agreementQueryToInput(query))}
          syncUrl
          urlTab="contratos"
          description="Contratos de honorários de cada processo. Abra um contrato para ver as parcelas e registrar recebimentos."
          exportAction={exportAgreementsAction}
        />
      );
    }
    case "a-receber": {
      const query = receivableQueryFromSearchParams(searchParams);
      return <ReceivablesPanel initialQuery={query} initialResult={await listReceivablesAction(receivableQueryToInput(query))} exportAction={exportReceivablesAction} />;
    }
    case "recebimentos": {
      // 093: lançamentos de honorários (o extrato de parcelas antigo saiu da tela).
      const filters = feeFiltersFromSearchParams(searchParams);
      return <FeeEntriesPanel initial={await listFeeEntriesAction(feeListInput(filters))} initialFilters={filters} />;
    }
    case "despesas": {
      const query = expenseQueryFromSearchParams(searchParams);
      return (
        <ExpensesPanel
          initialQuery={query}
          initialResult={await listExpensesAction(expenseQueryToInput(query))}
          syncUrl
          urlTab="despesas"
          title="Despesas dos processos"
          exportAction={exportExpensesAction}
        />
      );
    }
    case "modelos": {
      const [models, catalog] = await Promise.all([loadAllPages((page, pageSize) => listFeeModelsAction({ page, pageSize })), getCaseCatalogAction()]);
      const areas = catalog.ok ? catalog.data.areas.map((a) => ({ value: a.id, label: a.name })) : [];
      return <FeeModelsPanel models={models} areas={areas} />;
    }
    default: {
      // 094/095: painel com filtros de ano, mês e parceiro (na URL); tudo somado no banco.
      const filters = dashboardFiltersFromSearchParams(searchParams);
      const dashboard = await getFeeDashboardAction(filters);
      return (
        <div className="space-y-5">
          <FeeDashboard dashboard={dashboard} filters={filters} recebimentosHref="/financeiro?aba=recebimentos" />
          {/* Conferência do valor da causa (084). */}
          <CaseValueCheckPanel />
        </div>
      );
    }
  }
}

/** Interno (ADMIN): Financeiro em abas (`?aba=`), tudo ligado ao processo. */
async function Internal({ searchParams }: { searchParams: Params }) {
  const tab = financeTabFromSearchParams(searchParams);
  return (
    <FinanceWorkspace tab={tab}>
      <InternalTab tab={tab} searchParams={searchParams} />
    </FinanceWorkspace>
  );
}

/** Portal (só PARTNER_ADMIN): os honorários dos processos do próprio escritório (093). O escritório vem da sessão. */
async function Partner({ searchParams }: { searchParams: Params }) {
  const year = todaySaoPaulo().slice(0, 4);
  const filters = feeFiltersFromSearchParams(searchParams);
  const [summary, list] = await Promise.all([getFeeSummaryAction({ from: `${year}-01-01` }), listFeeEntriesAction(feeListInput(filters))]);
  return (
    <PageContainer>
      <PageHeader title="Financeiro" description={`Os honorários dos seus processos com a ${OWNER_OFFICE_NAME}: o que chegou para cada lado, os repasses e o que falta acertar.`} />
      <div className="space-y-5">
        <FeeOverview summary={summary} year={year} recebimentosHref="/financeiro" />
        <FeeEntriesPanel initial={list} initialFilters={filters} />
      </div>
    </PageContainer>
  );
}

export default async function FinancePage({ searchParams }: PageProps<"/financeiro">) {
  const params = await searchParams;
  return (
    <AudienceSwitch
      owner={
        <RequirePermission permission="finance.view">
          <Internal searchParams={params} />
        </RequirePermission>
      }
      partner={
        <RequirePermission permission="partnerPortal.finance.view">
          <Partner searchParams={params} />
        </RequirePermission>
      }
    />
  );
}
