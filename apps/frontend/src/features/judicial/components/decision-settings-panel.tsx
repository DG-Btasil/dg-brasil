"use client";

import { useEffect, useState } from "react";
import { ActionErrorState } from "@/components/feedback/action-error";
import { SkeletonRows } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { callAction, type ActionResult } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { usePermission } from "@/features/auth/hooks";
import { getDecisionSettingsAction, saveDecisionTopicsAction } from "@/server/domain/judicial/actions";
import { DECISION_TOPIC_LABEL, DECISION_TOPICS, type DecisionTopic } from "@/server/domain/judicial/dto";
import { useToast } from "@/store/ui-store";

const HINT: Record<DecisionTopic, string> = {
  SENTENCE: "Pelo tipo do ato no DJEN (ou “julgo procedente/improcedente” no texto).",
  JUDGMENT: "Pelo tipo do ato no DJEN (ou “acordam” no texto).",
  INJUNCTION: "“Tutela de urgência”, “tutela antecipada”, “liminar”…",
  LEGAL_AID: "“Gratuidade”, “justiça gratuita”, “assistência judiciária”.",
  DISMISSAL: "“Extinção”, “julgo extinto”…",
  JURISDICTION: "“Incompetência”.",
  AMENDMENT: "“Emenda”, “emende a inicial”…",
  EXPERT: "“Perícia”, “perito”, “pericial”.",
};

/**
 * O que espera a decisão do advogado (087), em Integrações. A publicação com
 * um destes assuntos não segue sozinha: o prazo entra na agenda, mas a tarefa
 * fica aberta até o advogado escolher o caminho. Ato ordinatório e edital
 * nunca entram. Ler: equipe; mudar: ADMIN.
 */
export function DecisionSettingsPanel() {
  const canManage = usePermission("settings.integrations.manage");
  const failed = useActionFeedback();
  const toast = useToast();
  const [data, setData] = useState<ActionResult<{ decisionTopics: DecisionTopic[] }> | null>(null);
  const [chosen, setChosen] = useState<Set<DecisionTopic>>(new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    callAction(() => getDecisionSettingsAction()).then((r) => {
      if (!alive) return;
      setData(r);
      if (r.ok) setChosen(new Set(r.data.decisionTopics));
    });
    return () => {
      alive = false;
    };
  }, []);

  const saved = data?.ok ? new Set(data.data.decisionTopics) : new Set<DecisionTopic>();
  const changed = saved.size !== chosen.size || [...chosen].some((t) => !saved.has(t));

  async function save() {
    setSaving(true);
    const r = await callAction(() => saveDecisionTopicsAction({ topics: [...chosen] }));
    setSaving(false);
    if (!r.ok) return failed(r, "Não foi possível salvar.");
    const fresh = await callAction(() => getDecisionSettingsAction());
    setData(fresh);
    if (fresh.ok) setChosen(new Set(fresh.data.decisionTopics));
    toast({ tone: "success", title: "Configuração salva" });
  }

  return (
    <Panel>
      <PanelHeader
        title="O que espera a decisão do advogado"
        description="Publicação com um destes assuntos não segue sozinha: o prazo entra na agenda, mas a tarefa para os agentes fica aberta até o advogado escolher o caminho. O advogado do processo e a administração são avisados na hora. Despacho simples, ato ordinatório e edital seguem normalmente."
      />
      <PanelBody className="space-y-3">
        {!data ? (
          <SkeletonRows rows={3} />
        ) : !data.ok ? (
          <ActionErrorState error={data} title="Não foi possível ler a configuração." />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-x-6 gap-y-2.5">
              {DECISION_TOPICS.map((t) => (
                <Checkbox
                  key={t}
                  label={DECISION_TOPIC_LABEL[t]}
                  description={HINT[t]}
                  checked={chosen.has(t)}
                  disabled={!canManage || saving}
                  onChange={(e) =>
                    setChosen((cur) => {
                      const next = new Set(cur);
                      if (e.target.checked) next.add(t);
                      else next.delete(t);
                      return next;
                    })
                  }
                />
              ))}
            </div>
            {canManage && (
              <div className="flex justify-end">
                <Button size="sm" onClick={save} loading={saving} disabled={!changed}>
                  Salvar
                </Button>
              </div>
            )}
          </>
        )}
      </PanelBody>
    </Panel>
  );
}
