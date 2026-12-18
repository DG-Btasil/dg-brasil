"use client";

import { useCallback, useEffect, useState } from "react";
import { Power, PowerOff } from "lucide-react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { SectionHeader } from "@/features/settings/components/section-header";
import { SkeletonRows } from "@/components/feedback/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DefinitionGrid, Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { formatDateTime, formatNumber } from "@/lib/formatting";
import { useDirectoryUser } from "@/features/directory/directory-context";
import { getAutomationSettingsAction, saveAutomationSettingsAction } from "@/server/domain/viability/actions";
import type { AutomationSettingsDTO } from "@/server/domain/viability/dto";
import { useToast } from "@/store/ui-store";


/** DG Brasil → Automações (107): o que o sistema decide sozinho, com interruptor. */
export function AutomationsSection() {
  const [data, setData] = useState<ActionResult<AutomationSettingsDTO> | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let alive = true;
    callAction(() => getAutomationSettingsAction()).then((r) => alive && setData(r));
    return () => {
      alive = false;
    };
  }, [version]);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Automações"
        description="O que o DG Brasil decide sozinho, sem passar por Revisões. Cada automação tem interruptor: desligada, a decisão volta para a equipe."
      />
      {!data ? <SkeletonRows rows={3} /> : !data.ok ? <ActionErrorState error={data} title="Não foi possível ler as automações." /> : <ViabilityAutomation s={data.data} onChanged={reload} />}
    </div>
  );
}

function ViabilityAutomation({ s, onChanged }: { s: AutomationSettingsDTO; onChanged: () => void }) {
  const toast = useToast();
  const failed = useActionFeedback();
  const who = useDirectoryUser(s.viabilityAutoChangedBy);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const on = s.viabilityAuto;

  async function toggle() {
    setSaving(true);
    const r = await callAction(() => saveAutomationSettingsAction({ viabilityAuto: !on }));
    setSaving(false);
    if (!r.ok) {
      failed(r, "Não foi possível mudar a automação.");
      return;
    }
    setOpen(false);
    toast(
      on
        ? { tone: "warning", title: "“Cabe ação?” automático desligado", description: "O advogado confirma cada caso, com a triagem pronta." }
        : {
            tone: "success",
            title: "“Cabe ação?” automático ligado",
            description: r.data.decided ? `${formatNumber(r.data.decided)} caso(s) que esperavam foram decididos agora.` : "As próximas triagens com tese serão decididas sozinhas.",
          },
    );
    onChanged();
  }

  return (
    <Panel>
      <PanelHeader
        title="“Cabe ação?” pela triagem da Clara rápida"
        description="Caso de parceiro, depois da triagem do HISCON: basta uma tese para caber ação (a Clara rápida para na primeira, na ordem D, Caixa, E, A, B, C, G/H, F). Cabendo, o parceiro recebe a lista de documentos; com eles, vem a análise completa."
        actions={<Badge tone={on ? "success" : "neutral"}>{on ? "Ligado" : "Desligado"}</Badge>}
      />
      <PanelBody className="space-y-3">
        <p className="text-[13px] text-muted">
          {on
            ? "Ligado: a triagem que acha uma tese aceita o caso sozinha, com a lista de documentos ao parceiro. Sem tese ou com extrato inválido, fica com o advogado: o automático nunca recusa."
            : "Desligado: a triagem fica em Revisões e, no caso, o advogado vê a tese achada e só confirma. Use assim até conferir que a triagem acerta."}
        </p>
        <DefinitionGrid
          columns={3}
          items={[
            { label: "Triagens com tese esperando", value: formatNumber(s.waiting) },
            {
              label: "Últimos 30 dias",
              value: `${formatNumber(s.viability.autoViable + s.viability.autoNotViable)} automáticas (${formatNumber(s.viability.autoViable)} cabem, ${formatNumber(s.viability.autoNotViable)} não) · ${formatNumber(s.viability.manual)} pelo advogado`,
            },
            { label: "Última mudança", value: s.viabilityAutoChangedAt ? `${formatDateTime(s.viabilityAutoChangedAt)}${who ? ` · ${who.name}` : ""}` : "—" },
          ]}
        />
        {s.canManage ? (
          <Button variant={on ? "danger" : "primary"} icon={on ? <PowerOff className="size-4" aria-hidden /> : <Power className="size-4" aria-hidden />} onClick={() => setOpen(true)}>
            {on ? "Desligar o automático" : "Ligar o automático"}
          </Button>
        ) : (
          <p className="text-[12.5px] text-muted">Só o administrador liga ou desliga.</p>
        )}
      </PanelBody>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        size="sm"
        title={on ? "Desligar o “cabe ação?” automático?" : "Ligar o “cabe ação?” automático?"}
        description={
          on
            ? "As próximas triagens ficam em Revisões, e o advogado confirma cada caso com a tese pronta."
            : `Os casos de parceiro com tese na triagem passam a ser aceitos sozinhos; sem tese, continuam com o advogado.${s.waiting ? ` As ${formatNumber(s.waiting)} triagens com tese que já esperam são decididas agora.` : ""}`
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button variant={on ? "danger" : "primary"} loading={saving} onClick={toggle}>
              {on ? "Desligar" : "Ligar"}
            </Button>
          </>
        }
      />
    </Panel>
  );
}
