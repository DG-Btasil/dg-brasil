"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { Callout, SkeletonRows } from "@/components/feedback/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { DefinitionGrid, Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { TBody, THead, Table, Td, Th, Tr } from "@/components/ui/table";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import type { Tone } from "@/lib/constants/status";
import { displayCNJ, formatCurrency, formatDate, formatEventTime, formatNumber } from "@/lib/formatting";
import { getAutosOverviewAction, saveAutosSettingsAction } from "@/server/domain/autos/actions";
import type { AutosConnectionDTO, AutosOverviewDTO } from "@/server/domain/autos/dto";
import { useToast } from "@/store/ui-store";
import { AUTOS_STATUS_LABEL, AUTOS_STATUS_TONE } from "../labels";
import { CredentialDialog, useSendCredential } from "./credential-dialog";
import { DownloadProcessButton } from "./download-process-button";

/**
 * DG Brasil → Integrações: os autos dos processos pelo Legalmail (104). É pago,
 * então nada é baixado sozinho: só quando alguém pede em "Baixar
 * processo", pelo número. Quem baixa é o conector, pela API, sem agente. O token é digitado
 * aqui, cifrado no navegador e guardado só no computador que baixa.
 */
export function AutosSettingsPanel() {
  const failed = useActionFeedback();
  const toast = useToast();
  const [result, setResult] = useState<ActionResult<AutosOverviewDTO> | null>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => setResult(await callAction(() => getAutosOverviewAction())), []);
  useEffect(() => {
    let alive = true;
    void callAction(() => getAutosOverviewAction()).then((r) => alive && setResult(r));
    return () => {
      alive = false;
    };
  }, []);

  // Token a caminho ou busca andando: confere de tempos em tempos (a resposta vem do computador).
  const data = result?.ok ? result.data : undefined;
  const waitingToken = data?.connections.some((c) => c.pending) ?? false;
  const busy = waitingToken || (data?.counts.queued ?? 0) > 0;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void reload(), waitingToken ? 10_000 : 30_000);
    return () => clearInterval(timer);
  }, [busy, waitingToken, reload]);

  async function save(input: Parameters<typeof saveAutosSettingsAction>[0], title: string): Promise<boolean> {
    setSaving(true);
    const r = await callAction(() => saveAutosSettingsAction(input));
    setSaving(false);
    if (!r.ok) failed(r, "Não foi possível salvar.");
    else toast({ tone: "success", title });
    await reload();
    return r.ok;
  }

  return (
    <section aria-labelledby="autos-title" className="space-y-3">
      <h3 id="autos-title" className="text-[15px] font-semibold text-foreground">
        Autos dos processos
      </h3>
      {!result ? (
        <SkeletonRows rows={3} />
      ) : !result.ok ? (
        <ActionErrorState error={result} title="Não foi possível ler a situação dos autos." />
      ) : (
        <Overview data={result.data} saving={saving} onSave={save} onChanged={reload} />
      )}
    </section>
  );
}

type Save = (input: Record<string, unknown>, title: string) => Promise<boolean>;

function Overview({ data, saving, onSave, onChanged }: { data: AutosOverviewDTO; saving: boolean; onSave: Save; onChanged: () => Promise<void> }) {
  const { settings: s, counts } = data;
  const on = s.enabled && data.legalmailReady;
  return (
    <Panel>
      <PanelHeader
        title="Autos pelo Legalmail"
        description="Nada é baixado sozinho, nem por tarefa. Clique em “Baixar processo”, digite o número e confirme: o Legalmail busca no tribunal e o PDF entra nos documentos do caso."
        actions={<Badge tone={on ? "success" : "neutral"}>{on ? "Funcionando" : s.enabled ? "Falta cadastrar o token" : "Desligado"}</Badge>}
      />
      <PanelBody className="space-y-5">
        <DefinitionGrid
          columns={3}
          items={[
            { label: "Baixados em 30 dias", value: formatNumber(counts.done30Days) },
            { label: "Buscando agora", value: formatNumber(counts.queued) },
            { label: "Não deu", value: formatNumber(counts.failed) },
          ]}
        />
        {on && <DownloadProcessButton onRequested={() => void onChanged()} />}
        {data.canManage && (
          <Checkbox
            checked={s.enabled}
            disabled={saving}
            onChange={(e) => void onSave({ enabled: e.target.checked }, e.target.checked ? "Botão “Baixar processo” ligado" : "Botão “Baixar processo” desligado")}
            label="Permitir baixar processos pelo Legalmail"
            description="ADMIN e advogados pedem em “Baixar processo”, aqui ou na página Processos. Funciona enquanto a Vigia estiver aberta no computador."
          />
        )}
        {data.canManage && data.connections.length === 0 && (
          <Callout tone="warning" title="Nenhum computador pronto para baixar autos">
            Atualize o conector no computador que vai baixar (rode o instalador de novo) e abra a Vigia. Ele aparece aqui em um minuto.
          </Callout>
        )}
      </PanelBody>
      {data.connections.map((c) => (
        <Connection key={c.executorId} connection={c} settings={s} saving={saving} onSave={onSave} onChanged={onChanged} />
      ))}
      {data.recent.length > 0 && <Recent items={data.recent} />}
    </Panel>
  );
}

function Connection({ connection: c, settings, saving, onSave, onChanged }: {
  connection: AutosConnectionDTO;
  settings: AutosOverviewDTO["settings"];
  saving: boolean;
  onSave: Save;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const send = useSendCredential();
  const [dialog, setDialog] = useState<"token" | "remove" | null>(null);
  const target = { executorId: c.executorId, computer: c.name, publicKey: c.publicKey };
  const lm = c.legalmail;
  const has = lm.state !== "SEM_CHAVE";

  async function sent() {
    setDialog(null);
    toast({ tone: "success", title: "Enviado ao computador", description: c.online ? "A resposta do teste aparece aqui em um ou dois minutos." : "O computador está desligado: ele recebe quando a Vigia abrir." });
    await onChanged();
  }

  return (
    <div className="border-t border-line">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
        <p className="text-[13px] font-semibold text-foreground">Computador: {c.name}</p>
        <p className="text-[12px] text-muted">
          <Badge tone={c.online ? "success" : "neutral"}>{c.online ? "Conectado" : "Desconectado"}</Badge>
          <span className="ml-2">última notícia: {formatEventTime(c.reportedAt)}</span>
        </p>
      </div>
      {c.notice && (
        <div className="px-5 pb-3">
          <Callout tone="warning">{c.notice}</Callout>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-5 py-3">
        <span className="text-[13px] font-medium text-foreground">Token do Legalmail</span>
        <span className="flex flex-1 flex-wrap items-center gap-2">
          {c.pending ? (
            <Badge tone="info">Enviando ao computador</Badge>
          ) : (
            <Badge tone={TOKEN_STATE[lm.state].tone}>{TOKEN_STATE[lm.state].label}</Badge>
          )}
          {lm.balance !== undefined && <span className="text-[12.5px] text-muted">saldo {formatCurrency(lm.balance)}</span>}
        </span>
        <Button size="sm" variant="secondary" icon={<KeyRound className="size-3.5" aria-hidden />} onClick={() => setDialog("token")}>
          {has ? "Trocar" : "Cadastrar"}
        </Button>
        {has && (
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" aria-hidden />} onClick={() => setDialog("remove")}>
            Remover
          </Button>
        )}
      </div>
      {has && (
        <div className="grid gap-4 border-t border-line px-5 py-4 sm:grid-cols-2">
          <LimitField key={settings.legalmailLimit} value={settings.legalmailLimit} saving={saving} onSave={onSave} />
          <Field label="Certificado para importar processos" hint="É com ele que o Legalmail entra no tribunal. Com um certificado só, ele é usado sozinho.">
            {(p) => (
              <Select
                {...p}
                value={settings.legalmailCertificateId ? String(settings.legalmailCertificateId) : ""}
                disabled={saving || lm.certificates.length === 0}
                onChange={(e) => void onSave({ legalmailCertificateId: e.target.value ? Number(e.target.value) : null }, "Certificado salvo")}
                options={lm.certificates.map((x) => ({ value: String(x.id), label: `${x.name || `Certificado ${x.id}`}${/^\d{4}-\d{2}-\d{2}/.test(x.expires) ? ` (vence ${formatDate(x.expires.slice(0, 10))})` : ""}` }))}
                placeholder={lm.certificates.length > 1 ? "Escolha o certificado" : "Automático"}
              />
            )}
          </Field>
        </div>
      )}
      {dialog === "token" && <CredentialDialog target={target} onClose={() => setDialog(null)} onSent={() => void sent()} />}
      {dialog === "remove" && (
        <ConfirmDialog
          title="Remover o token do Legalmail"
          description={`O token é apagado do computador “${c.name}” e o botão “Baixar processo” para de funcionar. Os autos já baixados continuam nos casos.`}
          confirmLabel="Remover"
          tone="danger"
          onConfirm={async () => {
            const ok = await send(target, { remover: true });
            if (ok) await onChanged();
            return ok;
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

const TOKEN_STATE: Record<AutosConnectionDTO["legalmail"]["state"], { label: string; tone: Tone }> = {
  SEM_CHAVE: { label: "Sem token", tone: "neutral" },
  OK: { label: "Funcionando", tone: "success" },
  RECUSADA: { label: "Token recusado", tone: "danger" },
  INDISPONIVEL: { label: "Fora do ar agora", tone: "warning" },
};

function LimitField({ value, saving, onSave }: { value: number; saving: boolean; onSave: Save }) {
  const [text, setText] = useState(value.toFixed(2).replace(".", ","));
  const parsed = Number(text.replace(/\./g, "").replace(",", "."));
  const valid = Number.isFinite(parsed) && parsed > 0 && parsed <= 100;
  return (
    <Field label="Limite de gasto por processo (R$)" hint="Vale para baixar as peças (R$ 0,02 cada): passou disso, não baixa e avisa. Buscar no tribunal custa à parte, de R$ 0,15 a R$ 1,00." error={valid ? undefined : "Informe um valor entre 0,01 e 100,00."}>
      {(p) => (
        <div className="flex gap-2">
          <Input {...p} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} className="max-w-32" />
          <Button size="sm" variant="secondary" className="h-9" disabled={!valid || saving || parsed === value} onClick={() => void onSave({ legalmailLimit: parsed }, "Limite salvo")}>
            Salvar
          </Button>
        </div>
      )}
    </Field>
  );
}

function Recent({ items }: { items: AutosOverviewDTO["recent"] }) {
  return (
    <div className="border-t border-line">
      <p className="px-5 py-3 text-[13px] font-semibold text-foreground">Últimas buscas</p>
      <Table caption="Últimas buscas de autos">
        <THead>
          <tr>
            <Th>Processo</Th>
            <Th>Situação</Th>
            <Th>Detalhe</Th>
            <Th className="text-right">Quando</Th>
          </tr>
        </THead>
        <TBody>
          {items.map((r) => (
            <Tr key={r.processId}>
              <Td>
                <Link href={`/processos/${r.processId}?aba=documentos`} className="font-medium text-navy hover:underline underline-offset-2">
                  {r.cnj ? displayCNJ(r.cnj) : "Processo"}
                </Link>
              </Td>
              <Td>
                <Badge tone={AUTOS_STATUS_TONE[r.status]}>{AUTOS_STATUS_LABEL[r.status]}</Badge>
              </Td>
              <Td className="text-[12.5px] text-muted">
                {r.status === "DONE" ? `${r.source ?? ""} · ${formatNumber(r.pieces ?? 0)} peças · ${formatNumber(r.pages ?? 0)} páginas${r.cost ? ` · ${formatCurrency(r.cost)}` : ""}` : r.error}
              </Td>
              <Td className="whitespace-nowrap text-right text-[12.5px] text-muted">{formatEventTime(r.updatedAt)}</Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}
