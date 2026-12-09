import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied, PageContainer } from "@/components/layout/guards";
import { AudienceSwitch, RequirePermission } from "@/components/layout/server-guards";
import { SkeletonRows } from "@/components/feedback/states";
import { PageHeader } from "@/components/ui/display";
import { PublicationsWorkspace } from "@/features/judicial/components/publications-workspace";

export const metadata: Metadata = { title: "Publicações" };

/** Caixa de publicações do DJEN (043). Só a equipe interna; o parceiro vê as publicações no próprio processo. */
export default function PublicacoesPage() {
  return (
    <AudienceSwitch
      partner={<AccessDenied />}
      owner={
        <RequirePermission permission="processes.view">
          <PageContainer>
            <PageHeader
              title="Publicações"
              description="Intimações e publicações do DJEN nos processos cadastrados no DG Brasil, e as tarefas para os agentes. Sentença, liminar, gratuidade e outras decisões não seguem sozinhas: o advogado decide o caminho e cria a tarefa."
            />
            <Suspense fallback={<SkeletonRows rows={6} />}>
              <PublicationsWorkspace />
            </Suspense>
          </PageContainer>
        </RequirePermission>
      }
    />
  );
}
