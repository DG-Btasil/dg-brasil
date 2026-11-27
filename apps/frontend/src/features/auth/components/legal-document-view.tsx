import type { LegalDocument } from "@/lib/auth/legal-documents";

/**
 * Um documento legal com título, versão e seções. Usado na tela de aceite
 * (/termos, compacto) e na página pública (/privacidade).
 */
export function LegalDocumentView({ doc, compact = false }: { doc: LegalDocument; compact?: boolean }) {
  const text = compact ? "text-[12.5px]" : "text-[14px]";
  return (
    <section aria-labelledby={`doc-${doc.type}`}>
      <h2 id={`doc-${doc.type}`} className={compact ? "text-[13.5px] font-semibold text-foreground" : "text-[18px] font-semibold text-foreground"}>
        {doc.title} <span className="font-normal text-muted">· versão {doc.version}</span>
      </h2>
      {doc.provisional && (
        <p className={`mt-2 ${text} font-semibold text-warning`}>Documento jurídico provisório, ainda não aprovado.</p>
      )}
      {doc.sections.map((section, s) => (
        <div key={s} className={compact ? "mt-3" : "mt-5"}>
          {section.heading && (
            <h3 className={compact ? "text-[12.5px] font-semibold text-foreground" : "text-[14.5px] font-semibold text-foreground"}>{section.heading}</h3>
          )}
          {section.paragraphs.map((p, i) => (
            <p key={i} className={`mt-1.5 ${text} leading-relaxed text-foreground/80`}>
              {p}
            </p>
          ))}
        </div>
      ))}
    </section>
  );
}
