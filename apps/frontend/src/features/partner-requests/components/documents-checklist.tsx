"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Circle, Download, Paperclip, Send, X } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Callout, SkeletonRows } from "@/components/feedback/states";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Field, Input, MaskedInput, Select, Textarea } from "@/components/ui/form";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { cn } from "@/lib/cn";
import { BRAZILIAN_STATES, MARITAL_STATUS_LABEL, MARITAL_STATUSES } from "@/lib/constants/legal";
import type { DocumentCategory } from "@/lib/constants/status";
import { formatDateTime } from "@/lib/formatting";
import { UploadDialog } from "@/features/documents/components/upload-dialog";
import { useDocumentActions } from "@/features/documents/use-document-actions";
import {
  attachDocumentsItemAction,
  completeClientFromRequestAction,
  detachDocumentsItemAction,
  getDocumentsRequestAction,
  submitPartnerDocumentsAction,
} from "@/server/domain/viability/actions";
import type { DocumentsRequestDTO } from "@/server/domain/viability/dto";
import { CLIENT_FIELD_LABEL, type ClientField } from "@/server/domain/viability/schemas";
import { useToast } from "@/store/ui-store";

/** Categoria sugerida para o arquivo de cada item da lista. */
const CATEGORY: Record<string, DocumentCategory> = {
  IDENTITY: "IDENTIFICATION",
  RESIDENCE: "ADDRESS_PROOF",
  INCOME: "INCOME_PROOF",
  POWER_OF_ATTORNEY: "POWER_OF_ATTORNEY",
  HARDSHIP_DECLARATION: "HARDSHIP_DECLARATION",
};
const MARITAL_OPTIONS = MARITAL_STATUSES.map((m) => ({ value: m, label: MARITAL_STATUS_LABEL[m] }));
const UF_OPTIONS = BRAZILIAN_STATES.map((uf) => ({ value: uf, label: uf }));

/**
 * A lista "Documentos para a ação" (088): um arquivo para cada item, os dados
 * do cliente que faltam e o botão "Enviar ao escritório", que só aparece com
 * tudo completo. Quando o parceiro envia, o caso vai ao orquestrador para a
 * petição inicial. A equipe vê o mesmo e pode completar em nome do parceiro
 * (quando recebeu por outro canal).
 */
export function DocumentsChecklist({ requestId, surface, onSubmitted }: { requestId: string; surface: "INTERNAL" | "PARTNER"; onSubmitted: () => void }) {
  const failed = useActionFeedback();
  const toast = useToast();
  const documents = useDocumentActions();
  const [data, setData] = useState<ActionResult<DocumentsRequestDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const [uploading, setUploading] = useState<{ key: string; label: string } | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    callAction(() => getDocumentsRequestAction({ id: requestId })).then((r) => alive && setData(r));
    return () => {
      alive = false;
    };
  }, [requestId, version]);

  if (!data) return <SkeletonRows rows={4} />;
  if (!data.ok) return <ActionErrorState error={data} onRetry={reload} title="Não foi possível abrir a lista de documentos." />;
  const r = data.data;
  const editable = r.status === "OPEN";
  const missingDocs = r.pending.documents.length;
  const missingFields = r.pending.clientFields.length;
  const complete = missingDocs === 0 && missingFields === 0;

  async function detach(key: string, documentId: string) {
    const res = await callAction(() => detachDocumentsItemAction({ requestId, itemKey: key, documentId }));
    if (!res.ok) return failed(res, "Não foi possível tirar o arquivo.");
    reload();
  }

  async function submit() {
    setSending(true);
    const res = await callAction(() => submitPartnerDocumentsAction({ requestId, note: note.trim() || undefined }));
    setSending(false);
    if (!res.ok) return failed(res, "Não foi possível enviar.");
    toast({ tone: "success", title: "Documentos enviados ao escritório", description: "A equipe já recebeu e a petição inicial entra na fila." });
    onSubmitted();
    reload();
  }

  return (
    <section aria-label="Lista de documentos" className="space-y-4">
      {!editable ? (
        <Callout tone="success" title="Documentos enviados ao escritório">
          {r.submittedAt ? `Enviados em ${formatDateTime(r.submittedAt)}. ` : ""}A petição inicial está com a equipe e os agentes.
        </Callout>
      ) : (
        <Callout tone={complete ? "success" : "info"} title={complete ? "Tudo pronto para enviar" : "O que falta"}>
          {complete
            ? "Confira e clique em “Enviar ao escritório”."
            : [missingDocs > 0 && `${missingDocs} ${missingDocs === 1 ? "documento" : "documentos"}`, missingFields > 0 && "dados do cliente"].filter(Boolean).join(" e ") +
              (r.dueAt ? `. Prazo: ${formatDateTime(r.dueAt)}.` : ".")}
        </Callout>
      )}

      <div>
        <h3 className="mb-1.5 text-[12.5px] font-semibold text-foreground">Documentos</h3>
        <ul className="divide-y divide-line rounded-md border border-line">
          {r.documents.map((d) => {
            const done = d.files.length > 0;
            return (
              <li key={d.key} className="flex flex-wrap items-start gap-3 px-3 py-2.5">
                {done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-foreground">{d.label}</p>
                  {d.files.map((f) => (
                    <span key={f.documentId} className="mt-1 mr-2 inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[12px]">
                      <button type="button" onClick={() => void documents.download(f.documentId)} className="inline-flex items-center gap-1 text-navy-700 hover:underline">
                        <Download className="size-3" aria-hidden /> {f.title}
                      </button>
                      {editable && (
                        <IconButton label={`Tirar ${f.title} deste item`} size="sm" onClick={() => void detach(d.key, f.documentId)}>
                          <X className="size-3" aria-hidden />
                        </IconButton>
                      )}
                    </span>
                  ))}
                </div>
                {editable && (
                  <Button size="sm" variant={done ? "ghost" : "secondary"} icon={<Paperclip className="size-3.5" aria-hidden />} onClick={() => setUploading({ key: d.key, label: d.label })}>
                    {done ? "Outro arquivo" : "Enviar arquivo"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {r.clientFields.length > 0 && (
        <ClientDataForm requestId={requestId} kind={r.clientKind} asked={r.clientFields} missing={r.pending.clientFields} editable={editable} onSaved={reload} />
      )}

      {editable && (
        <div className="space-y-2 border-t border-line pt-3">
          <Field label="Observação para o escritório" requirement="optional">
            {(a) => <Textarea {...a} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="flex justify-end">
            <Button icon={<Send className="size-4" aria-hidden />} disabled={!complete} loading={sending} onClick={submit}>
              {surface === "PARTNER" ? "Enviar ao escritório" : "Marcar como recebido e enviar"}
            </Button>
          </div>
        </div>
      )}

      {uploading && (
        <UploadDialog
          target={{ kind: "new", legalCaseId: r.legalCaseId, defaultCategory: CATEGORY[uploading.key] ?? "OTHER", defaultTitle: uploading.label }}
          onClose={() => setUploading(null)}
          onUploaded={async (doc) => {
            const key = uploading.key;
            setUploading(null);
            const res = await callAction(() => attachDocumentsItemAction({ requestId, itemKey: key, documentId: doc.documentId }));
            if (!res.ok) failed(res, "O arquivo foi enviado, mas não entrou na lista.");
            reload();
          }}
        />
      )}
    </section>
  );
}

function ClientDataForm({
  requestId,
  kind,
  asked,
  missing,
  editable,
  onSaved,
}: {
  requestId: string;
  kind?: "INDIVIDUAL" | "COMPANY";
  asked: ClientField[];
  missing: ClientField[];
  editable: boolean;
  onSaved: () => void;
}) {
  const failed = useActionFeedback();
  const [v, setV] = useState({ document: "", nationality: "", maritalStatus: "", profession: "", email: "", phone: "", zipCode: "", street: "", number: "", complement: "", district: "", city: "", state: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const need = (f: ClientField) => missing.includes(f);

  async function save() {
    const data: Record<string, unknown> = {};
    if (need("document") && v.document.trim()) data.document = v.document;
    if (need("nationality") && v.nationality.trim()) data.nationality = v.nationality.trim();
    if (need("marital_status") && v.maritalStatus) data.maritalStatus = v.maritalStatus;
    if (need("profession") && v.profession.trim()) data.profession = v.profession.trim();
    if (need("email") && v.email.trim()) data.email = v.email.trim();
    if (need("phone") && v.phone.trim()) data.phone = v.phone;
    if (need("address") && [v.zipCode, v.street, v.number, v.district, v.city, v.state].some((x) => x.trim())) {
      data.address = { zipCode: v.zipCode, street: v.street, number: v.number, complement: v.complement || undefined, district: v.district, city: v.city, state: v.state };
    }
    if (Object.keys(data).length === 0) return setErrors({ form: "Preencha pelo menos um dado." });
    setSaving(true);
    const r = await callAction(() => completeClientFromRequestAction({ requestId, data }));
    setSaving(false);
    if (!r.ok) {
      if (r.error.fieldErrors) setErrors(Object.fromEntries(Object.entries(r.error.fieldErrors).map(([k, e]) => [k.replace(/^data\./, "").replace(/^address\./, ""), e[0]])));
      else failed(r, "Não foi possível salvar os dados do cliente.");
      return;
    }
    setErrors({});
    onSaved();
  }

  return (
    <div>
      <h3 className="mb-1.5 flex items-center gap-2 text-[12.5px] font-semibold text-foreground">
        Dados do cliente
        {missing.length === 0 ? <Badge tone="success">Completos</Badge> : <Badge tone="warning">Faltam {missing.length}</Badge>}
      </h3>
      <p className="mb-2 text-[12px] text-muted">
        Pedidos: {asked.map((f) => CLIENT_FIELD_LABEL[f]).join(", ")}. O que já está no cadastro não muda.
      </p>
      {missing.length > 0 && editable && (
        <div className={cn("grid grid-cols-2 gap-x-4 gap-y-3 rounded-md border border-line p-3")}>
          {need("document") && (
            <Field label={kind === "COMPANY" ? "CNPJ" : "CPF"} requirement="required" error={errors.document}>
              {(a) => <MaskedInput {...a} mask={kind === "COMPANY" ? "cnpj" : "cpf"} value={v.document} onChange={set("document")} />}
            </Field>
          )}
          {kind !== "COMPANY" && need("nationality") && (
            <Field label="Nacionalidade" requirement="required" error={errors.nationality}>
              {(a) => <Input {...a} value={v.nationality} maxLength={80} onChange={set("nationality")} placeholder="Brasileira" />}
            </Field>
          )}
          {kind !== "COMPANY" && need("marital_status") && (
            <Field label="Estado civil" requirement="required" error={errors.maritalStatus}>
              {(a) => <Select {...a} value={v.maritalStatus} placeholder="Selecione" options={MARITAL_OPTIONS} onChange={set("maritalStatus")} />}
            </Field>
          )}
          {kind !== "COMPANY" && need("profession") && (
            <Field label="Profissão" requirement="required" error={errors.profession}>
              {(a) => <Input {...a} value={v.profession} maxLength={120} onChange={set("profession")} />}
            </Field>
          )}
          {need("email") && (
            <Field label="E-mail" requirement="required" error={errors.email}>
              {(a) => <Input {...a} type="email" value={v.email} maxLength={200} onChange={set("email")} />}
            </Field>
          )}
          {need("phone") && (
            <Field label="Telefone" requirement="required" error={errors.phone}>
              {(a) => <MaskedInput {...a} mask="phone" value={v.phone} onChange={set("phone")} />}
            </Field>
          )}
          {need("address") && (
            <>
              <Field label="CEP" requirement="required" error={errors.zipCode}>
                {(a) => <MaskedInput {...a} mask="cep" value={v.zipCode} onChange={set("zipCode")} />}
              </Field>
              <Field label="Logradouro" requirement="required" error={errors.street}>
                {(a) => <Input {...a} value={v.street} maxLength={200} onChange={set("street")} />}
              </Field>
              <Field label="Número" requirement="required" error={errors.number}>
                {(a) => <Input {...a} value={v.number} maxLength={20} onChange={set("number")} />}
              </Field>
              <Field label="Complemento" requirement="optional">
                {(a) => <Input {...a} value={v.complement} maxLength={100} onChange={set("complement")} />}
              </Field>
              <Field label="Bairro" requirement="required" error={errors.district}>
                {(a) => <Input {...a} value={v.district} maxLength={100} onChange={set("district")} />}
              </Field>
              <Field label="Município" requirement="required" error={errors.city}>
                {(a) => <Input {...a} value={v.city} maxLength={100} onChange={set("city")} />}
              </Field>
              <Field label="UF" requirement="required" error={errors.state}>
                {(a) => <Select {...a} value={v.state} placeholder="—" options={UF_OPTIONS} onChange={set("state")} />}
              </Field>
            </>
          )}
          <div className="col-span-2 flex items-center justify-end gap-3">
            {errors.form && <p className="mr-auto text-[12px] text-danger">{errors.form}</p>}
            <Button size="sm" variant="secondary" loading={saving} onClick={save}>
              Salvar dados do cliente
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
