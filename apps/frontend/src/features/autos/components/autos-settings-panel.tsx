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
import { displayCNJ, formatCurrency, formatDate, formatEventTime, formatNumber } from "@/lib/formatting";
import { getAutosOverviewAction, saveAutosSettingsAction } from "@/server/domain/autos/actions";
import type { AutosConnectionDTO, AutosOverviewDTO } from "@/server/domain/autos/dto";
import { useToast } from "@/store/ui-store";
import { AUTOS_STATUS_TONE, COURT_STATE_LABEL, COURT_STATE_TONE, SYSTEM_LABEL, autosStatusLabel } from "../labels";
import { CredentialDialog, useSendCredential, type CredentialTarget } from "./credential-dialog";

/**
 * DG Brasil → Integrações: os autos dos processos baixados sozinhos (103).
 * Primeiro o MNI do tribunal (grátis); se ele não entregar, o Legalmail, pela
 * API. Tudo no conector, sem agente. As senhas são digitadas aqui, cifradas no navegador e
 * guardadas só no computador que baixa.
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

  // Senha a caminho ou busca andando: confere de tempos em tempos (a resposta vem do computador).
  const data = result?.ok ? result.data : undefined;
  const waitingPassword = data?.connections.some((c) => c.pending.length > 0) ?? false;
  const busy = waitingPassword || (data?.counts.queued ?? 0) > 0;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void reload(), waitingPassword ? 10_000 : 30_000);
    return () => clearInterval(timer);
  }, [busy, waitingPassword, reload]);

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
  const on = s.enabled && (data.mniCourts > 0 || data.legalmailReady);
  return (
    <Panel>
      <PanelHeader
        title="Baixar os autos sozinho"
        description="Primeiro pelo MNI, o acesso oficial do tribunal (grátis). Se ele não entregar e uma tarefa precisar dos autos, busca pelo Legalmail (pago). A tarefa que espera os autos segue sozinha quando eles chegam."
        actions={<Badge tone={on ? "success" : "neutral"}>{on ? "Funcionando" : s.enabled ? "Falta cadastrar as senhas" : "Desligado"}</Badge>}
      />
      <PanelBody className="space-y-5">
        <DefinitionGrid
          columns={3}
          items={[
            { label: "Baixados em 30 dias", value: formatNumber(counts.done30Days) },
            { label: "Na fila", value: formatNumber(counts.queued) },
            { label: "Não deu", value: formatNumber(counts.failed) },
          ]}
        />
        {data.canManage && (
          <div className="space-y-3">
            <Checkbox
              checked={s.enabled}
              disabled={saving}
              onChange={(e) => void onSave({ enabled: e.target.checked }, e.target.checked ? "Busca de autos ligada" : "Busca de autos desligada")}
              label="Buscar os autos sozinho"
              description="Em processo novo com número, prazo do DJEN e tarefa devolvida por falta de autos. Funciona enquanto a Vigia estiver aberta no computador."
            />
            <Checkbox
              checked={s.legalmailEnabled}
              disabled={saving || !s.enabled}
              onChange={(e) => void onSave({ legalmailEnabled: e.target.checked }, e.target.checked ? "Legalmail ligado" : "Legalmail desligado")}
              label="Usar o Legalmail quando o tribunal não entregar"
              description="Só quando uma tarefa ou uma pessoa precisa dos autos. Processo apenas cadastrado nunca gasta crédito."
            />
          </div>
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
  const [editing, setEditing] = useState<CredentialTarget | null>(null);
  const [removing, setRemoving] = useState<CredentialTarget | null>(null);
  const targetOf = (target: string, label: string): CredentialTarget => ({ executorId: c.executorId, computer: c.name, publicKey: c.publicKey, target, label });
  const lm = c.legalmail;
  const lmPending = c.pending.includes("LEGALMAIL");

  async function sent() {
    setEditing(null);
    toast({ tone: "success", title: "Enviada ao computador", description: c.online ? "A resposta do teste aparece aqui em um ou dois minutos." : "O computador está desligado: ele recebe quando a Vigia abrir." });
    await onChanged();
  }

  const actions = (target: CredentialTarget, has: boolean) => (
    <div className="flex justify-end gap-1.5">
      <Button size="sm" variant="secondary" icon={<KeyRound className="size-3.5" aria-hidden />} onClick={() => setEditing(target)}>
        {has ? "Trocar" : "Cadastrar"}
      </Button>
      {has && (
        <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" aria-hidden />} aria-label={`Remover o acesso: ${target.label}`} onClick={() => setRemoving(target)}>
          Remover
        </Button>
      )}
    </div>
  );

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
      <Table caption={`Acessos aos autos no computador ${c.name}`}>
        <THead>
          <tr>
            <Th>Acesso</Th>
            <Th>Situação</Th>
            <Th className="text-right">Ação</Th>
          </tr>
        </THead>
        <TBody>
          {c.courts.map((court) => {
            const target = `MNI:${court.id}`;
            const label = `${court.court} (${SYSTEM_LABEL[court.system] ?? court.system})`;
            return (
              <Tr key={court.id}>
                <Td>
                  <span className="font-medium text-foreground">{label}</span> <span className="text-[12px] text-muted">MNI</span>
                </Td>
                <Td>{c.pending.includes(target) ? <Badge tone="info">Enviando ao computador</Badge> : <Badge tone={COURT_STATE_TONE[court.state]}>{COURT_STATE_LABEL[court.state]}</Badge>}</Td>
                <Td className="text-right">{actions(targetOf(target, label), court.state !== "SEM_SENHA")}</Td>
              </Tr>
            );
          })}
          <Tr>
            <Td>
              <span className="font-medium text-foreground">Legalmail</span> <span className="text-[12px] text-muted">todos os outros tribunais</span>
            </Td>
            <Td>
              {lmPending ? (
                <Badge tone="info">Enviando ao computador</Badge>
              ) : lm.state === "OK" ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Badge tone="success">Funcionando</Badge>
                  {lm.balance !== undefined && <span className="text-[12.5px] text-muted">saldo {formatCurrency(lm.balance)}</span>}
                </span>
              ) : (
                <Badge tone={lm.state === "RECUSADA" ? "danger" : lm.state === "INDISPONIVEL" ? "warning" : "neutral"}>
                  {lm.state === "RECUSADA" ? "Token recusado" : lm.state === "INDISPONIVEL" ? "Fora do ar agora" : "Sem token"}
                </Badge>
              )}
            </Td>
            <Td className="text-right">{actions(targetOf("LEGALMAIL", "Legalmail"), lm.state !== "SEM_CHAVE")}</Td>
          </Tr>
        </TBody>
      </Table>
      {lm.state !== "SEM_CHAVE" && (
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
      {editing && <CredentialDialog key={editing.target} target={editing} onClose={() => setEditing(null)} onSent={() => void sent()} />}
      {removing && (
        <ConfirmDialog
          title={`Remover o acesso: ${removing.label}`}
          description={`A senha é apagada do computador “${c.name}”. Os autos já baixados continuam nos casos.`}
          confirmLabel="Remover"
          tone="danger"
          onConfirm={async () => {
            const ok = await send(removing, { remover: true });
            if (ok) await onChanged();
            return ok;
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function LimitField({ value, saving, onSave }: { value: number; saving: boolean; onSave: Save }) {
  const [text, setText] = useState(value.toFixed(2).replace(".", ","));
  const parsed = Number(text.replace(/\./g, "").replace(",", "."));
  const valid = Number.isFinite(parsed) && parsed > 0 && parsed <= 100;
  return (
    <Field label="Limite de gasto por processo (R$)" hint="Acima disso o Legalmail não baixa e a tarefa avisa. Cada peça custa R$ 0,02." error={valid ? undefined : "Informe um valor entre 0,01 e 100,00."}>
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
                <Badge tone={AUTOS_STATUS_TONE[r.status]}>{autosStatusLabel(r.status, r.mode)}</Badge>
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
