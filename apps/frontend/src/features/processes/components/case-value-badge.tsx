import { Check, FileCheck, Pencil } from "lucide-react";
import { cn } from "@/lib/cn";
import type { CaseValueSource } from "@/server/domain/processes/dto";
import { TONE_BADGE } from "@/components/ui/tone";
import { CASE_VALUE_SOURCE_LABEL } from "../case-value";

const STYLE: Record<CaseValueSource, { Icon: typeof Check; tone: keyof typeof TONE_BADGE }> = {
  DJEN: { Icon: Check, tone: "success" },
  DRIVE: { Icon: FileCheck, tone: "success" },
  AGENT: { Icon: FileCheck, tone: "success" },
  MANUAL: { Icon: Pencil, tone: "neutral" },
};

/**
 * Bolinha ao lado do valor da causa (084): ✓ conferido no DJEN, documento com
 * ✓ = lido da petição inicial, lápis = digitado à mão (ainda não conferido). O texto vai no título e
 * para o leitor de tela (a cor e o ícone sozinhos não bastam).
 */
export function CaseValueBadge({ source, className }: { source?: CaseValueSource; className?: string }) {
  if (!source) return null;
  const { Icon, tone } = STYLE[source];
  const label = CASE_VALUE_SOURCE_LABEL[source];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn("inline-flex size-[18px] shrink-0 items-center justify-center rounded-full border align-[-3px]", TONE_BADGE[tone], className)}
    >
      <Icon className="size-[11px]" strokeWidth={2.5} aria-hidden />
    </span>
  );
}
