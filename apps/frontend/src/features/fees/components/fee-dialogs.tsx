"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { todayISO } from "@/lib/clock";
import { formatCurrency, formatDate } from "@/lib/formatting";
import { mapFieldErrors } from "@/lib/actions/result";
import { useIdempotencyKey } from "@/lib/hooks/use-idempotency-key";
import { readCurrencyInput, readPercentInput } from "@/lib/validation";
import { Checkbox, ChoiceCards, Field, Input, Textarea } from "@/components/ui/form";
import { checkFile, createAndUpload } from "@/features/documents/upload";
import { FinanceDialog } from "@/features/finance/components/finance-dialogs";
import { moneyInput, percentInput } from "@/features/finance/server-input";
import type { FeeEntryDTO, ProcessFeesDTO } from "@/server/domain/fees/dto";
import type { FeeEntryKind, FeeType } from "@/server/domain/fees/schemas";
import { FEE_TYPE_LABEL, entryTitle } from "../labels";
import { useFeeActions } from "../use-fee-actions";

const TYPE_OPTIONS: { value: FeeType; label: string; description: string }[] = [
  { value: "CONTRACTUAL", label: FEE_TYPE_LABEL.CONTRACTUAL, description: "Pago pelo cliente (em geral 30%)." },
  { value: "SUCCUMBENCY", label: FEE_TYPE_LABEL.SUCCUMBENCY, description: "Pago pela parte que perdeu (10%)." },
  { value: "OTHER", label: FEE_TYPE_LABEL.OTHER, description: "Ex.: adiantamento na assinatura." },
];

/** Valor do campo (texto BR) → número; erro se não for número > 0. */
function readAmount(text: string): { value?: number; error?: string } {
  const r = readCurrencyInput(text);
  if (r.kind === "invalid") return { error: r.message };
  if (r.kind === "empty" || r.value <= 0) return { error: "Informe um valor maior que zero." };
  return { value: r.value };
}

/** Quanto falta receber do tipo (sugestão; o valor real é o que chegou). */
function suggestion(data: ProcessFeesDTO, kind: FeeEntryKind, type: FeeType | undefined): { amount: number; hint: string } | undefined {
  const t = data.terms;
  const base = t.baseValue !== undefined ? ` sobre ${formatCurrency(t.baseValue)}` : "";
  if (kind === "TRANSFER") {
    const b = data.totals.balance;
    const owes = data.viewerSide === "OWNER" ? b > 0 : b < 0;
    return owes ? { amount: Math.abs(b), hint: "o que falta para zerar o acerto" } : undefined;
  }
  if (type === "CONTRACTUAL" && t.contractualExpected !== undefined) {
    const left = t.contractualExpected - data.totals.contractual;
    return left > 0 ? { amount: left, hint: `${percentInput(t.contractualPercentage)}%${base}, menos o já lançado` } : undefined;
  }
  if (type === "SUCCUMBENCY" && t.succumbencyExpected !== undefined) {
    const left = t.succumbencyExpected - data.totals.succumbency;
    return left > 0 ? { amount: left, hint: `10%${base}, menos o já lançado` } : undefined;
  }
  return undefined;
}

/**
 * Lançar (ou corrigir) uma entrada ou um repasse. Quem lança a entrada é quem
 * recebeu; o repasse, quem mandou. O comprovante vira um documento do
 * processo ("Comprovante de honorários"), compartilhado com o parceiro.
 */
export function FeeEntryDialog({ data, kind, entry, onClose }: { data: ProcessFeesDTO; kind: FeeEntryKind; entry?: FeeEntryDTO; onClose: () => void }) {
  const actions = useFeeActions();
  const idempotency = useIdempotencyKey();
  const [type, setType] = useState<FeeType | undefined>(entry?.feeType ?? (kind === "ENTRY" ? "CONTRACTUAL" : undefined));
  const [amount, setAmount] = useState(entry ? moneyInput(entry.amount) : "");
  const [date, setDate] = useState(entry?.occurredOn ?? todayISO());
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const [inSplit, setInSplit] = useState(entry?.inSplit ?? true);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState<string>();
  const partnership = !!data.partnership;
  const sug = entry ? undefined : suggestion(data, kind, type);
  const label = kind === "TRANSFER" ? "repasse" : "recebimento";

  async function confirm() {
    const missing: Record<string, string> = {};
    const a = readAmount(amount);
    if (a.error) missing.amount = a.error;
    if (!date) missing.occurredOn = "Informe a data.";
    else if (date > todayISO()) missing.occurredOn = "A data não pode estar no futuro.";
    if (kind === "ENTRY" && !type) missing.feeType = "Escolha o tipo de honorário.";
    if (file) {
      const problem = checkFile(file);
      if (problem) missing.file = problem;
    }
    if (Object.keys(missing).length > 0) {
      setErrors(missing);
      return;
    }
    setSaving(true);
    let proofDocumentId = entry?.proofDocumentId;
    if (file) {
      setStep("Enviando o comprovante…");
      const up = await createAndUpload(
        {
          legalProcessId: data.processId,
          category: "FEE_RECEIPT",
          title: `Comprovante · ${entryTitle({ kind, feeType: type })} · ${formatDate(date)}`,
          visibility: partnership ? "PARTNER_VISIBLE" : undefined,
        },
        file,
        () => undefined,
      );
      if (!up.ok) {
        setSaving(false);
        setStep(undefined);
        setErrors({ file: up.error.error.message ?? "Não foi possível enviar o comprovante." });
        return;
      }
      proofDocumentId = up.documentId;
    }
    setStep(undefined);
    const fields = {
      kind,
      feeType: kind === "ENTRY" ? type : undefined,
      inSplit: kind === "ENTRY" && type === "OTHER" ? inSplit : undefined,
      amount: a.value,
      occurredOn: date,
      notes: notes.trim() || undefined,
      proofDocumentId,
    };
    const r = entry
      ? await actions.update({ entryId: entry.id, ...fields })
      : await actions.create({ processId: data.processId, ...fields, idempotencyKey: idempotency.keyFor({ ...fields, processId: data.processId }) });
    setSaving(false);
    if (r.ok) {
      idempotency.reset();
      onClose();
    } else setErrors(mapFieldErrors(r.error.fieldErrors, {}));
  }

  return (
    <FinanceDialog
      size="lg"
      title={entry ? `Corrigir ${label}` : kind === "TRANSFER" ? "Lançar repasse" : "Lançar recebimento"}
      description={
        kind === "TRANSFER"
          ? `Registre o dinheiro que ${data.viewerSide === "OWNER" ? "o escritório mandou ao parceiro" : "você mandou ao escritório"}. A outra parte confirma quando ver o valor na conta.`
          : partnership
            ? "Registre o que chegou para você (alvará, depósito, cliente…). A outra parte confere e confirma."
            : "Registre o que o escritório recebeu (alvará, depósito, cliente…)."
      }
      confirmLabel={saving && step ? step : entry ? "Salvar correção" : "Lançar"}
      saving={saving}
      onConfirm={confirm}
      onClose={onClose}
    >
      {kind === "ENTRY" && (
        <Field label="Tipo" requirement="required" error={errors.feeType}>
          {() => <ChoiceCards name="fee-type" legend="Tipo de honorário" value={type} onChange={(v) => setType(v)} options={TYPE_OPTIONS} />}
        </Field>
      )}
      <div className="grid grid-cols-2 gap-4">
        <Field
          label={kind === "TRANSFER" ? "Valor repassado (R$)" : "Valor recebido (R$)"}
          requirement="required"
          error={errors.amount}
          hint={
            sug ? (
              <span>
                Sugestão: {formatCurrency(sug.amount)} ({sug.hint}).{" "}
                <button type="button" className="text-navy-700 underline underline-offset-2" onClick={() => setAmount(moneyInput(sug.amount))}>
                  Usar
                </button>
              </span>
            ) : undefined
          }
        >
          {(p) => <Input {...p} inputMode="decimal" placeholder="0,00" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label="Data" requirement="required" error={errors.occurredOn}>
          {(p) => <Input {...p} type="date" max={todayISO()} value={date} onChange={(e) => setDate(e.target.value)} />}
        </Field>
        {kind === "ENTRY" && type === "OTHER" && partnership && (
          <Checkbox
            className="col-span-2"
            label="Entra na divisão com o parceiro"
            description="Desmarque se o valor é só de quem recebeu (ex.: reembolso de despesa)."
            checked={inSplit}
            onChange={(e) => setInSplit(e.target.checked)}
          />
        )}
        <Field
          label="Comprovante"
          requirement="optional"
          className="col-span-2"
          error={errors.file}
          hint={
            entry?.proofTitle && !file
              ? `Atual: ${entry.proofTitle}. Escolha outro arquivo para trocar.`
              : kind === "TRANSFER"
                ? "Recomendado: o comprovante do PIX/TED do repasse."
                : "Recomendado: o comprovante do alvará ou do depósito."
          }
        >
          {(p) => <Input {...p} type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <Field label="Observação" requirement="optional" className="col-span-2" error={errors.notes}>
          {(p) => <Textarea {...p} rows={2} maxLength={2000} placeholder="Ex.: alvará pago só ao escritório; acordo em 3 parcelas…" value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
      </div>
    </FinanceDialog>
  );
}

/** Confirmar ("o valor chegou / está certo") ou contestar com motivo. */
export function DecideEntryDialog({ entry, confirm, partnerName, onClose }: { entry: FeeEntryDTO; confirm: boolean; partnerName?: string; onClose: () => void }) {
  const actions = useFeeActions();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const what = `${entryTitle(entry)} de ${formatCurrency(entry.amount)} em ${formatDate(entry.occurredOn)}`;
  return (
    <FinanceDialog
      title={confirm ? "Confirmar lançamento" : "Contestar lançamento"}
      description={
        confirm
          ? entry.kind === "TRANSFER"
            ? `Confirme que o repasse (${what}) chegou na sua conta.`
            : `Confirme que ${entry.side === "OWNER" ? "o escritório" : (partnerName ?? "o parceiro")} recebeu ${what}.`
          : `Diga o que está errado em ${what}. Quem lançou é avisado para corrigir ou cancelar.`
      }
      confirmLabel={confirm ? "Confirmar" : "Contestar"}
      variant={confirm ? "primary" : "danger"}
      saving={saving}
      onClose={onClose}
      onConfirm={async () => {
        if (!confirm && !reason.trim()) {
          setError("Diga o motivo da contestação.");
          return;
        }
        setSaving(true);
        const r = await actions.decide(entry.id, confirm, reason.trim() || undefined);
        setSaving(false);
        if (r.ok) onClose();
        else setError(mapFieldErrors(r.error.fieldErrors, {}).reason);
      }}
    >
      {!confirm && (
        <Field label="Motivo" requirement="required" error={error}>
          {(p) => <Textarea {...p} rows={3} maxLength={2000} placeholder="Ex.: o alvará foi de R$ 2.000, não R$ 2.500." value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
    </FinanceDialog>
  );
}

/** Cancelar (fica no extrato, riscado, com o motivo). */
export function CancelEntryDialog({ entry, onClose }: { entry: FeeEntryDTO; onClose: () => void }) {
  const actions = useFeeActions();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  return (
    <FinanceDialog
      title="Cancelar lançamento"
      description={`${entryTitle(entry)} de ${formatCurrency(entry.amount)} em ${formatDate(entry.occurredOn)}. O lançamento continua no extrato, riscado, com o motivo.`}
      confirmLabel="Cancelar lançamento"
      variant="danger"
      saving={saving}
      onClose={onClose}
      onConfirm={async () => {
        if (!reason.trim()) {
          setError("Diga o motivo do cancelamento.");
          return;
        }
        setSaving(true);
        const r = await actions.cancel(entry.id, reason.trim());
        setSaving(false);
        if (r.ok) onClose();
        else setError(mapFieldErrors(r.error.fieldErrors, {}).reason);
      }}
    >
      <Field label="Motivo" requirement="required" error={error}>
        {(p) => <Textarea {...p} rows={3} maxLength={2000} placeholder="Ex.: lançado em duplicidade." value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </FinanceDialog>
  );
}

/** Valor final (acordo ou condenação) e % do contratual. Só o escritório. */
export function FeeTermsDialog({ data, onClose }: { data: ProcessFeesDTO; onClose: () => void }) {
  const actions = useFeeActions();
  const [finalValue, setFinalValue] = useState(moneyInput(data.terms.finalValue));
  const [pct, setPct] = useState(percentInput(data.terms.contractualPercentage));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  return (
    <FinanceDialog
      title="Valores do processo"
      description="Os valores esperados são só sugestão: o lançamento aceita o que de fato chegou."
      confirmLabel="Salvar"
      saving={saving}
      onClose={onClose}
      onConfirm={async () => {
        const e: Record<string, string> = {};
        const fv = readCurrencyInput(finalValue);
        const pv = readPercentInput(pct);
        if (fv.kind === "invalid") e.finalValue = fv.message;
        if (pv.kind === "invalid") e.pct = pv.message;
        else if (pv.kind === "ok" && (pv.value < 0 || pv.value > 100)) e.pct = "O percentual vai de 0 a 100.";
        if (Object.keys(e).length > 0) {
          setErrors(e);
          return;
        }
        setSaving(true);
        const r = await actions.saveTerms(data.processId, fv.kind === "ok" ? fv.value : null, pv.kind === "ok" ? pv.value : null);
        setSaving(false);
        if (r.ok) onClose();
        else setErrors(mapFieldErrors(r.error.fieldErrors, { finalValue: "finalValue", contractualPercentage: "pct" }));
      }}
    >
      <Field
        label="Valor final (acordo ou condenação)"
        requirement="optional"
        hint={`Vazio: vale o valor da causa (${data.terms.caseValue !== undefined ? formatCurrency(data.terms.caseValue) : "não informado"}).`}
        error={errors.finalValue}
      >
        {(p) => <Input {...p} inputMode="decimal" placeholder="R$ 0,00" className="tabular" value={finalValue} onChange={(e) => setFinalValue(e.target.value)} />}
      </Field>
      <Field label="Honorário contratual (%)" requirement="optional" hint="Vazio: 30%. A sucumbência é sempre 10%." error={errors.pct}>
        {(p) => <Input {...p} inputMode="decimal" placeholder="30" className="tabular" value={pct} onChange={(e) => setPct(e.target.value)} />}
      </Field>
    </FinanceDialog>
  );
}

/** Divisão da parceria (só o escritório principal). Vale para o caso inteiro. */
export function FeeSplitDialog({ data, onClose }: { data: ProcessFeesDTO; onClose: () => void }) {
  const actions = useFeeActions();
  const [pct, setPct] = useState(percentInput(data.partnership?.partnerPercentage));
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const read = readPercentInput(pct);
  const partner = read.kind === "ok" ? read.value : undefined;
  return (
    <FinanceDialog
      title="Mudar a divisão"
      description={`Hoje: escritório ${percentInput(data.partnership?.ownerPercentage)}% · ${data.partnership?.partnerName ?? "parceiro"} ${percentInput(data.partnership?.partnerPercentage)}%. A divisão vale para o caso inteiro e o acerto é recalculado.`}
      confirmLabel="Mudar a divisão"
      saving={saving}
      onClose={onClose}
      onConfirm={async () => {
        const e: Record<string, string> = {};
        if (partner === undefined || partner < 0 || partner > 100) e.pct = "Informe a parte do parceiro, de 0 a 100.";
        if (!reason.trim()) e.reason = "Diga o motivo da mudança.";
        if (Object.keys(e).length > 0) {
          setErrors(e);
          return;
        }
        setSaving(true);
        const r = await actions.setSplit(data.processId, partner as number, reason.trim());
        setSaving(false);
        if (r.ok) onClose();
        else setErrors(mapFieldErrors(r.error.fieldErrors, { partnerPercentage: "pct" }));
      }}
    >
      <Field
        label={`Parte de ${data.partnership?.partnerName ?? "parceiro"} (%)`}
        requirement="required"
        hint={partner !== undefined && partner >= 0 && partner <= 100 ? `O escritório fica com ${percentInput(100 - partner)}%.` : undefined}
        error={errors.pct}
      >
        {(p) => <Input {...p} inputMode="decimal" className="tabular" value={pct} onChange={(e) => setPct(e.target.value)} />}
      </Field>
      <Field label="Motivo" requirement="required" error={errors.reason}>
        {(p) => <Textarea {...p} rows={2} maxLength={500} placeholder="Ex.: o parceiro fez as audiências." value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </FinanceDialog>
  );
}

/** Avisos antes de finalizar: a pessoa lê e decide se segue. */
export function FinalizeWarningsDialog({ processId, warnings, onClose }: { processId: string; warnings: string[]; onClose: () => void }) {
  const actions = useFeeActions();
  const [saving, setSaving] = useState(false);
  return (
    <FinanceDialog
      title="Finalizar mesmo assim?"
      description="Confira os pontos abaixo. Se estiver tudo certo assim, finalize: o processo vai para Recebido."
      confirmLabel="Finalizar mesmo assim"
      saving={saving}
      onClose={onClose}
      onConfirm={async () => {
        setSaving(true);
        const r = await actions.finalize(processId, true);
        setSaving(false);
        if (r.ok && r.data.finalized) onClose();
      }}
    >
      <ul className="space-y-2">
        {warnings.map((w) => (
          <li key={w} className="flex items-start gap-2 text-[13.5px] text-ink">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            {w}
          </li>
        ))}
      </ul>
    </FinanceDialog>
  );
}

/** Reabrir um processo finalizado (com motivo). */
export function ReopenFeesDialog({ processId, onClose }: { processId: string; onClose: () => void }) {
  const actions = useFeeActions();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  return (
    <FinanceDialog
      title="Reabrir o processo"
      description="O processo volta ao status de antes da finalização e os lançamentos ficam liberados de novo."
      confirmLabel="Reabrir"
      saving={saving}
      onClose={onClose}
      onConfirm={async () => {
        if (!reason.trim()) {
          setError("Diga o motivo da reabertura.");
          return;
        }
        setSaving(true);
        const r = await actions.reopen(processId, reason.trim());
        setSaving(false);
        if (r.ok) onClose();
        else setError(mapFieldErrors(r.error.fieldErrors, {}).reason);
      }}
    >
      <Field label="Motivo" requirement="required" error={error}>
        {(p) => <Textarea {...p} rows={3} maxLength={2000} placeholder="Ex.: chegou mais uma parcela do acordo." value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </FinanceDialog>
  );
}

