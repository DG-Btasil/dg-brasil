import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/layout/wordmark";
import { LegalDocumentView } from "@/features/auth/components/legal-document-view";
import { AUTH_ROUTES } from "@/lib/auth/redirects";
import { LEGAL_CONTROLLER, LEGAL_DOCUMENTS } from "@/lib/auth/legal-documents";

export const metadata: Metadata = {
  title: "Termos e privacidade",
  description: "Termos de Uso, Política de Privacidade e Termo de Confidencialidade do DG Brasil.",
};

/**
 * Página PÚBLICA (sem login) com os documentos legais vigentes. É o link de
 * política de privacidade do app OAuth do Google (Google Auth Platform →
 * Branding). O aceite continua em /termos, depois do login.
 */
export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-line px-4 py-5 sm:px-8">
        <div className="mx-auto flex max-w-[760px] items-center justify-between gap-4">
          <Wordmark tone="dark" />
          <Link href={AUTH_ROUTES.login} className="text-[13px] font-medium text-foreground underline-offset-4 hover:underline">
            Entrar
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-[760px] px-4 py-10 sm:px-8">
        <h1 className="text-[24px] font-semibold tracking-[-0.01em] text-foreground">Termos e privacidade</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">
          {LEGAL_CONTROLLER.tradeName} · CNPJ {LEGAL_CONTROLLER.cnpj} · Dados pessoais: {LEGAL_CONTROLLER.privacyEmail}
        </p>
        <nav aria-label="Documentos" className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[13.5px]">
          {LEGAL_DOCUMENTS.map((doc) => (
            <a key={doc.type} href={`#doc-${doc.type}`} className="text-foreground underline underline-offset-4">
              {doc.title}
            </a>
          ))}
        </nav>
        <div className="mt-10 space-y-14">
          {LEGAL_DOCUMENTS.map((doc) => (
            <LegalDocumentView key={doc.type} doc={doc} />
          ))}
        </div>
      </main>
    </div>
  );
}
