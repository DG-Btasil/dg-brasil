import type { Metadata } from "next";
import { connection } from "next/server";
import { PageContainer } from "@/components/layout/guards";
import { AutomationsSection } from "@/features/dg-brasil/components/automations/automations-section";
import { DgHeader } from "@/features/dg-brasil/components/shared/dg-header";
import { getDgOverviewAction } from "@/server/domain/dg/actions";

export const metadata: Metadata = { title: "Automações" };

/** Central DG Brasil → Automações (107): o que o sistema decide sozinho, com interruptor. */
export default async function DgAutomationsPage() {
  // Página por usuário (lê a sessão): só é montada com a requisição, nunca no build.
  await connection();
  const overview = await getDgOverviewAction();
  return (
    <PageContainer>
      <DgHeader active="automacoes" overview={overview.ok ? overview.data : undefined} />
      <AutomationsSection />
    </PageContainer>
  );
}
