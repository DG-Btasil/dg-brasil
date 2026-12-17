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

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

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
        ? { tone: "warning", title: "“Cabe ação?” automático desligado", description: "O advogado confirma cada caso, com a conta pronta." }
        : {
            tone: "success",
            title: "“Cabe ação?” automático ligado",
            description: r.data.decided ? `${formatNumber(r.data.decided)} caso(s) que esperavam foram decididos agora.` : "As próximas análises com o dano material serão decididas sozinhas.",
          },
    );
    onChanged();
  }

  return (
    <Panel>
      <PanelHeader
        title="“Cabe ação?” pelo dano material"
        description={`Caso de parceiro, depois da análise do HISCON: a ação com ${brl(s.viabilityFloor)} ou mais de dano material segue; nenhuma, o caso é recusado com “Não tem viabilidade.”. A conta é do script da Clara (últimos 5 anos, simples até 29/03/2021 e dobro depois), não da IA.`}
        actions={<Badge tone={on ? "success" : "neutral"}>{on ? "Ligado" : "Desligado"}</Badge>}
      />
      <PanelBody className="space-y-3">
        <p className="text-[13px] text-muted">
          {on
            ? "Ligado: a análise que chega com o dano material decide o caso sozinha (aceita, com a lista de documentos ao parceiro, ou recusa). Sem o número, fica com o advogado."
            : "Desligado: a análise fica em Revisões e, no caso, o advogado vê a conta pronta de cada ação e só confirma. Use assim até conferir que os valores estão certos."}
        </p>
        <DefinitionGrid
          columns={3}
          items={[
            { label: "Esperando decisão (com o número)", value: formatNumber(s.waiting) },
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
            ? "As próximas análises ficam em Revisões, e o advogado confirma cada caso com a conta pronta."
            : `Os casos de parceiro passam a ser aceitos ou recusados sozinhos pelo dano material.${s.waiting ? ` Os ${formatNumber(s.waiting)} que já esperam com o número são decididos agora.` : ""}`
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
