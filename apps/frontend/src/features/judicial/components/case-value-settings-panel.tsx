"use client";

import { useEffect, useState } from "react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { SkeletonRows } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Select } from "@/components/ui/form";
import { DefinitionGrid, Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatNumber } from "@/lib/formatting";
import { getCaseValueSettingsAction, saveCaseValueSettingsAction } from "@/server/domain/judicial/actions";
import type { CaseValueSettingsDTO } from "@/server/domain/judicial/dto";
import { useToast } from "@/store/ui-store";

/**
 * Valor da causa automático (083), em DG Brasil → Integrações. O DJEN preenche
 * sozinho quando a publicação traz o valor; o agente escolhido aqui lê a
 * petição inicial dos processos que ficaram sem valor. ADMIN configura.
 */
export function CaseValueSettingsPanel({ agents }: { agents: { id: string; name: string }[] }) {
  const [data, setData] = useState<ActionResult<CaseValueSettingsDTO> | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    callAction(() => getCaseValueSettingsAction()).then((r) => {
      if (alive) setData(r);
    });
    return () => {
      alive = false;
    };
  }, [version]);

  return (
    <Panel>
      <PanelHeader
        title="Valor da causa automático"
        description="O valor da causa entra sozinho no processo: pelo texto das publicações do DJEN que trazem o valor e, quando nenhuma traz, pela petição inicial, lida pelo agente no computador do escritório. O valor encontrado sempre atualiza o cadastro; a equipe pode editar a qualquer momento."
      />
      <PanelBody className="space-y-3">
        {!data ? (
          <SkeletonRows rows={2} />
        ) : !data.ok ? (
          <ActionErrorState error={data} title="Não foi possível ler a configuração do valor da causa." />
        ) : (
          <>
            <Numbers s={data.data} />
            {data.data.canManage && <CaseValueForm s={data.data} agents={agents} onSaved={() => setVersion((v) => v + 1)} />}
          </>
        )}
      </PanelBody>
    </Panel>
  );
}

function Numbers({ s }: { s: CaseValueSettingsDTO }) {
  const p = s.processes;
  return (
    <DefinitionGrid
      columns={4}
      items={[
        { label: "Processos com CNJ", value: formatNumber(p.withCnj) },
        { label: "Preenchidos automaticamente", value: `${formatNumber(p.fromDjen + p.fromAgent)} (DJEN ${formatNumber(p.fromDjen)} · petição inicial ${formatNumber(p.fromAgent)})` },
        { label: "Com o agente agora", value: formatNumber(p.searching) },
        {
          label: "Sem valor",
          value: `${formatNumber(p.notFound + p.waiting)}${p.notFound ? ` · ${formatNumber(p.notFound)} não encontrados (a equipe preenche)` : ""}`,
        },
      ]}
    />
  );
}

function CaseValueForm({ s, agents, onSaved }: { s: CaseValueSettingsDTO; agents: { id: string; name: string }[]; onSaved: () => void }) {
  const toast = useToast();
  const failed = useActionFeedback();
  const [agent, setAgent] = useState(s.agentId ?? "");
  const [auto, setAuto] = useState(s.autoLookup);
  const [saving, setSaving] = useState(false);
  const dirty = agent !== (s.agentId ?? "") || auto !== s.autoLookup;

  async function save() {
    setSaving(true);
    const r = await callAction(() => saveCaseValueSettingsAction({ agentId: agent || null, autoLookup: auto }));
    setSaving(false);
    if (!r.ok) return failed(r, "Não foi possível salvar.");
    toast({ tone: "success", title: "Configuração salva" });
    onSaved();
  }

  return (
    <div className="rounded-md border border-line bg-surface-muted p-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Field
          label="Agente que lê o valor da causa"
          hint="Lê a petição inicial nos documentos do caso (e na pasta do cliente no Drive, se o computador tiver acesso). O valor que ele encontra entra direto no processo, sem passar por Revisões. Sem agente, só o DJEN preenche."
        >
          {(a) => (
            <Select {...a} value={agent} onChange={(e) => setAgent(e.target.value)} options={[{ value: "", label: "Nenhum (só o DJEN)" }, ...agents.map((x) => ({ value: x.id, label: x.name }))]} />
          )}
        </Field>
        <Checkbox
          label="Procurar sozinho nos processos sem valor"
          description={
            auto
              ? "A cada 10 minutos, os processos com CNJ e sem valor viram trabalho do agente, no máximo 3 por vez (os mais novos primeiro)."
              : "Desligado: o agente só é chamado pelo botão “Buscar na petição inicial”, na ficha do processo."
          }
          checked={auto}
          disabled={!agent}
          onChange={(e) => setAuto(e.target.checked)}
        />
      </div>
      <div className="mt-3 flex justify-end">
        <Button size="sm" disabled={!dirty} loading={saving} onClick={save}>
          Salvar configuração
        </Button>
      </div>
    </div>
  );
}
