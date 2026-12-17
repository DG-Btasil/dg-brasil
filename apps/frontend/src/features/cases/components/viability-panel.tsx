"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Ban, CheckCircle2, Gavel, ListChecks, Plus, Trash2 } from "lucide-react";
import { Callout, SkeletonRows } from "@/components/feedback/states";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/form";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatDateTime } from "@/lib/formatting";
import { usePermission } from "@/features/auth/hooks";
import { useDirectoryUser } from "@/features/directory/directory-context";
import { RequestThreadDialog } from "@/features/partner-requests/components/request-thread-dialog";
import { decideCaseViabilityAction, getCaseClientMissingAction, getCaseViabilityAction, getViabilitySuggestionAction } from "@/server/domain/viability/actions";
import type { CaseViabilityDTO, ViabilityActionDTO, ViabilitySuggestionDTO } from "@/server/domain/viability/dto";
import { CLIENT_FIELD_LABEL, DEFAULT_PARTNER_DOCUMENTS, type ClientField } from "@/server/domain/viability/schemas";
import { useToast } from "@/store/ui-store";

const FINAL = ["DRAFT", "REJECTED", "CLOSED", "ARCHIVED"];

/**
 * "Cabe ação?" (088), no caso que veio de parceiro. Depois da análise do
 * HISCON, o advogado decide: cabendo, escolhe as ações e o parceiro recebe a
 * lista de documentos e dos dados do cliente que faltam (48 h); quando ele
 * envia, o caso vai ao orquestrador para a petição inicial. Não cabendo, o
 * parceiro recebe o motivo. `reviewId`: a revisão da análise aberta em
 * Revisões (decidir aqui também a aprova).
 */
export function ViabilityPanel({ legalCaseId, reviewId, compact = false }: { legalCaseId: string; reviewId?: string; compact?: boolean }) {
  const canDecide = usePermission("cases.decide");
  const [data, setData] = useState<ActionResult<CaseViabilityDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const [deciding, setDeciding] = useState<"viable" | "not" | null>(null);
  const [openRequest, setOpenRequest] = useState(false);
  const [suggestion, setSuggestion] = useState<ViabilitySuggestionDTO | null>(null);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    callAction(() => getCaseViabilityAction({ legalCaseId })).then((r) => alive && setData(r));
    // A conta do dano material (107): pronta para o advogado conferir e confirmar.
    callAction(() => getViabilitySuggestionAction({ legalCaseId })).then((r) => alive && setSuggestion(r.ok ? r.data : null));
    return () => {
      alive = false;
    };
  }, [legalCaseId, version]);

  if (!data) return compact ? null : <SkeletonRows rows={2} />;
  if (!data.ok || !data.data.partnerCase) return null;
  const v = data.data;
  const pendingReview = reviewId ?? v.openAnalysisReviewId;
  const canChoose = !v.viability && !FINAL.includes(v.status) && (v.hasApprovedAnalysis || !!pendingReview);

  return (
    <>
      {v.viability === "VIABLE" ? (
        <Viable v={v} onOpenList={() => setOpenRequest(true)} />
      ) : v.viability === "NOT_VIABLE" ? (
        <Callout tone="neutral" title={v.automatic ? "Não cabe ação (decisão automática)" : "Não cabe ação"}>
          {v.rejectionReason ?? "Não tem viabilidade."} O parceiro foi avisado.
          {v.internalReason && <span className="mt-1 block whitespace-pre-line text-[12.5px] opacity-80">{v.internalReason}</span>}
        </Callout>
      ) : canChoose ? (
        <Panel>
          <PanelHeader
            title="A análise está pronta: cabe ação?"
            description={
              v.hasApprovedAnalysis
                ? "Cabendo, o parceiro recebe a lista de documentos e dos dados do cliente que faltam (48 horas). Quando ele enviar, o caso vai ao orquestrador para a petição inicial. Não cabendo, ele recebe o motivo."
                : "Decidir aqui também aprova a análise em Revisões. Cabendo, o parceiro recebe a lista de documentos (48 horas); não cabendo, recebe o motivo."
            }
          />
          {suggestion?.available && (
            <PanelBody className="border-b border-line">
              <SuggestionTable s={suggestion} />
            </PanelBody>
          )}
          <PanelBody className="flex flex-wrap gap-2">
            {canDecide ? (
              <>
                <Button
                  variant={suggestion?.available && !suggestion.viable ? "secondary" : "primary"}
                  icon={<CheckCircle2 className="size-4" aria-hidden />}
                  onClick={() => setDeciding("viable")}
                >
                  Cabe ação
                </Button>
                <Button
                  variant={suggestion?.available && !suggestion.viable ? "primary" : "secondary"}
                  icon={<Ban className="size-4" aria-hidden />}
                  onClick={() => setDeciding("not")}
                >
                  Não cabe ação
                </Button>
              </>
            ) : (
              <p className="text-[13px] text-muted">Um advogado ou administrador decide.</p>
            )}
          </PanelBody>
        </Panel>
      ) : !v.viability && !FINAL.includes(v.status) && !compact ? (
        <Callout tone="info" title="Esperando a análise do HISCON">
          Quando a análise for aprovada em Revisões, decida aqui se cabe ação. Só depois disso o parceiro recebe a lista de documentos.
        </Callout>
      ) : null}
      {deciding && (
        <ViabilityDialog
          legalCaseId={legalCaseId}
          reviewId={v.hasApprovedAnalysis ? undefined : pendingReview}
          viable={deciding === "viable"}
          prefill={suggestion?.available ? { actions: suggestion.actionsText, internalNote: suggestion.internalNote } : undefined}
          onClose={() => setDeciding(null)}
          onDone={() => {
            setDeciding(null);
            reload();
          }}
        />
      )}
      {openRequest && v.documentsRequest && <RequestThreadDialog requestId={v.documentsRequest.id} onClose={() => (setOpenRequest(false), reload())} />}
    </>
  );
}

function Viable({ v, onOpenList }: { v: CaseViabilityDTO; onOpenList: () => void }) {
  const who = useDirectoryUser(v.decidedBy);
  const r = v.documentsRequest;
  return (
    <Callout tone="success" title={v.automatic ? "Cabe ação (decisão automática)" : "Cabe ação"}>
      <span className="block whitespace-pre-line">{v.actions}</span>
      <span className="mt-1 block text-[12px] opacity-80">
        Decidido {v.decidedAt ? formatDateTime(v.decidedAt) : ""}
        {v.automatic ? " pelo DG Brasil, pelo dano material de cada ação (R$ 500,00 ou mais segue)" : who ? ` por ${who.name}` : ""}.
      </span>
      {r && (
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[12.5px]">
            {r.status === "OPEN"
              ? `Esperando os documentos do parceiro${r.dueAt ? ` (prazo: ${formatDateTime(r.dueAt)})` : ""}.`
              : r.status === "ANSWERED"
                ? `O parceiro enviou os documentos${r.answeredAt ? ` em ${formatDateTime(r.answeredAt)}` : ""}: o caso foi ao orquestrador.`
                : "Lista de documentos encerrada."}
          </span>
          <Button size="sm" variant="secondary" icon={<ListChecks className="size-3.5" aria-hidden />} onClick={onOpenList}>
            Ver a lista
          </Button>
        </span>
      )}
    </Callout>
  );
}

let customSeq = 0;

function ViabilityDialog({
  legalCaseId,
  reviewId,
  viable,
  prefill,
  onClose,
  onDone,
}: {
  legalCaseId: string;
  reviewId?: string;
  viable: boolean;
  /** A conta do dano material (107): o texto já vem pronto, o advogado confere. */
  prefill?: { actions?: string; internalNote?: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const formId = useId();
  const failed = useActionFeedback();
  const toast = useToast();
  const [actions, setActions] = useState(prefill?.actions ?? "");
  const [docs, setDocs] = useState<{ key: string; label: string; checked: boolean; custom?: boolean }[]>(
    DEFAULT_PARTNER_DOCUMENTS.map((d) => ({ ...d, checked: true })),
  );
  const [missing, setMissing] = useState<ClientField[] | null>(null);
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const [internalNote, setInternalNote] = useState(prefill?.internalNote ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!viable) return;
    let alive = true;
    callAction(() => getCaseClientMissingAction({ legalCaseId })).then((r) => alive && setMissing(r.ok ? r.data.missing ?? [] : []));
    return () => {
      alive = false;
    };
  }, [legalCaseId, viable]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found: Record<string, string> = {};
    const chosen = docs.filter((d) => d.checked).map((d) => ({ key: d.key, label: d.label.trim() }));
    if (viable) {
      if (!actions.trim()) found.actions = "Diga quais ações vão seguir.";
      if (chosen.some((d) => !d.label)) found.docs = "Dê um nome a cada documento acrescentado.";
      if (chosen.length === 0 && (missing ?? []).length === 0) found.docs = "Peça pelo menos um documento.";
    }
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    const r = await callAction(() =>
      decideCaseViabilityAction(
        viable
          ? { viable: true, legalCaseId, reviewId, actions: actions.trim(), documents: chosen, message: message.trim() || undefined }
          : { viable: false, legalCaseId, reviewId, reason: reason.trim() || undefined, internalNote: internalNote.trim() || undefined },
      ),
    );
    setSaving(false);
    if (!r.ok) {
      if (r.error.fieldErrors) setErrors(Object.fromEntries(Object.entries(r.error.fieldErrors).map(([k, v]) => [k, v[0]])));
      else failed(r, "Não foi possível registrar a decisão.");
      return;
    }
    toast(
      viable
        ? { tone: "success", title: "Cabe ação: lista enviada ao parceiro", description: "Ele tem 48 horas para mandar os documentos e completar os dados." }
        : { tone: "success", title: "Parceiro avisado: não cabe ação" },
    );
    onDone();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={viable ? "Cabe ação: pedir os documentos ao parceiro" : "Não cabe ação"}
      description={
        viable
          ? "O caso fica aceito e o parceiro recebe, em Pendências, a lista abaixo com prazo de 48 horas. O Lucas e a Alice só começam quando ele enviar tudo."
          : "O caso é rejeitado e o parceiro vê o motivo. Nenhum agente é chamado."
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Voltar
          </Button>
          <Button type="submit" form={formId} loading={saving} variant={viable ? "primary" : "danger"} icon={<Gavel className="size-4" aria-hidden />}>
            {viable ? "Enviar a lista ao parceiro" : "Avisar o parceiro"}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-4">
        {viable ? (
          <>
            <Field label="Ações que vão seguir" requirement="required" error={errors.actions} hint="Ex.: “Fraude do consignado contra o Banco X (contratos 123 e 456)”. Vai para o orquestrador e para a Alice.">
              {(a) => <Textarea {...a} rows={3} maxLength={4000} value={actions} onChange={(e) => setActions(e.target.value)} />}
            </Field>
            <fieldset>
              <legend className="mb-1.5 text-[12.5px] font-medium text-foreground">Documentos que o parceiro manda</legend>
              <div className="space-y-2">
                {docs.map((d, i) => (
                  <div key={d.key} className="flex items-center gap-2">
                    {d.custom ? (
                      <>
                        <Input
                          aria-label={`Documento ${i + 1}`}
                          value={d.label}
                          maxLength={200}
                          placeholder="Nome do documento"
                          onChange={(e) => setDocs((list) => list.map((x) => (x.key === d.key ? { ...x, label: e.target.value } : x)))}
                          className="h-8 flex-1 text-[13px]"
                        />
                        <IconButton label="Tirar da lista" size="sm" onClick={() => setDocs((list) => list.filter((x) => x.key !== d.key))}>
                          <Trash2 className="size-4" aria-hidden />
                        </IconButton>
                      </>
                    ) : (
                      <Checkbox
                        label={d.label}
                        checked={d.checked}
                        onChange={(e) => setDocs((list) => list.map((x) => (x.key === d.key ? { ...x, checked: e.target.checked } : x)))}
                      />
                    )}
                  </div>
                ))}
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="mt-1.5"
                icon={<Plus className="size-3.5" aria-hidden />}
                onClick={() => setDocs((list) => [...list, { key: `OTHER_${++customSeq}`, label: "", checked: true, custom: true }])}
              >
                Acrescentar documento
              </Button>
              {errors.docs && <p className="mt-1 text-[12px] text-danger">{errors.docs}</p>}
            </fieldset>
            <div className="rounded-md border border-line bg-surface-muted px-3 py-2.5 text-[12.5px]">
              <p className="font-medium text-foreground">Dados do cliente que o parceiro vai completar</p>
              <p className="mt-0.5 text-muted">
                {missing === null
                  ? "Conferindo o cadastro…"
                  : missing.length === 0
                    ? "Nenhum: o cadastro do cliente já está completo."
                    : missing.map((f) => CLIENT_FIELD_LABEL[f]).join(", ") + "."}
              </p>
            </div>
            <Field label="Recado ao parceiro" requirement="optional" hint="Aparece na pendência. Ex.: “Urgente: prazo prescricional”.">
              {(a) => <Textarea {...a} rows={2} maxLength={3000} value={message} onChange={(e) => setMessage(e.target.value)} />}
            </Field>
          </>
        ) : (
          <>
            <Field label="Motivo que o parceiro vê" requirement="optional" hint="Começa sempre com “Não tem viabilidade.”; complete se quiser explicar.">
              {(a) => (
                <div>
                  <p className="mb-1 text-[13px] font-medium text-foreground">Não tem viabilidade.</p>
                  <Textarea {...a} rows={3} maxLength={1500} value={reason} placeholder="Ex.: os contratos estão fora do prazo." onChange={(e) => setReason(e.target.value)} />
                </div>
              )}
            </Field>
            <Field label="Nota interna" requirement="optional" hint="Só a equipe vê.">
              {(a) => <Textarea {...a} rows={2} maxLength={2000} value={internalNote} onChange={(e) => setInternalNote(e.target.value)} />}
            </Field>
          </>
        )}
      </form>
    </Dialog>
  );
}

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** A conta do dano material por ação (106/107): o que o advogado confere antes de decidir. */
function SuggestionTable({ s }: { s: ViabilitySuggestionDTO }) {
  const floor = s.floor ?? 500;
  const rows: (ViabilityActionDTO & { passes: boolean })[] = [
    ...(s.pass ?? []).map((a) => ({ ...a, passes: true })),
    ...(s.fail ?? []).map((a) => ({ ...a, passes: false })),
  ];
  const nbs = new Set(rows.map((r) => r.nb ?? "")).size > 1;
  return (
    <div>
      <p className="mb-2 text-[13px] text-foreground">
        <span className="font-medium">Pela conta do dano material: {s.viable ? "cabe ação" : "não cabe ação"}.</span>{" "}
        <span className="text-muted">
          Segue a ação com {brl(floor)} ou mais (regra do escritório de 17/12/2026). Confira os valores com o HISCON antes de confirmar.
        </span>
      </p>
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted">O roteiro não tem ação.</p>
      ) : (
        <table className="w-full text-[13px]">
          <caption className="sr-only">Dano material por ação</caption>
          <thead>
            <tr className="text-left text-[11.5px] uppercase tracking-[0.06em] text-subtle">
              <th className="pb-1 font-medium">Ação</th>
              <th className="pb-1 font-medium">Banco</th>
              <th className="pb-1 text-right font-medium">Dano material</th>
              <th className="pb-1 text-right font-medium"><span className="sr-only">Situação</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a, i) => (
              <tr key={`${i}-${a.acao}`} className="border-t border-line">
                <td className="py-1 pr-3 font-medium text-foreground">{nbs && a.nb ? `${a.nb} · ` : ""}{a.acao}</td>
                <td className="py-1 pr-3 text-muted">{a.banco ?? "—"}</td>
                <td className="py-1 pr-3 text-right tabular-nums text-foreground">{brl(a.dano)}</td>
                <td className="py-1 text-right">{a.passes ? <Badge tone="success">Segue</Badge> : <Badge tone="neutral">Abaixo do piso</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
