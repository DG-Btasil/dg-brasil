"use client";

import { formatPercent } from "@/lib/formatting";

import { useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Callout } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/form";
import { useDirectoryUserMap, useLawyerOptions } from "@/features/directory/directory-context";
import type { PartnerOfficeAdminDTO } from "@/server/domain/organizations/dto";
import { usePartnerOfficeActions } from "../use-partner-office-actions";
import {
  parsePercent,
  shareSchema,
  type ShareFormValues,
} from "../schemas";
import { ShareFields } from "./share-fields";

/* ------------------------------------------------------------------ */

/** Alteração da divisão padrão: explícita, auditada e só para novos casos. */
export function ChangeShareDialog({ partner, open, onOpenChange }: { partner: PartnerOfficeAdminDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const actions = usePartnerOfficeActions();
  const form = useForm<ShareFormValues>({
    resolver: zodResolver(shareSchema),
    defaultValues: { partnerPercentage: String(partner.partnershipPercentage), ownerPercentage: String(partner.ownerPercentage) },
  });
  // Dois passos (QA E-11): editar e depois confirmar "atual → nova".
  const [pending, setPending] = useState<{ partner: number; owner: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const review = form.handleSubmit((v) => setPending({ partner: parsePercent(v.partnerPercentage), owner: parsePercent(v.ownerPercentage) }));
  async function confirm() {
    if (!pending) return;
    setSaving(true);
    const result = await actions.changeShare(partner.id, pending.partner, pending.owner);
    setSaving(false);
    if (result.ok) onOpenChange(false);
    else {
      setPending(null);
      if (result.error.fieldErrors) form.setError("ownerPercentage", { message: Object.values(result.error.fieldErrors)[0]?.[0] });
    }
  }
  const onSubmit = pending ? confirm : review;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Alterar divisão da parceria"
      description={`${partner.name} · divisão atual: ${formatPercent(partner.partnershipPercentage)} parceiro / ${formatPercent(partner.ownerPercentage)} escritório.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => (pending ? setPending(null) : onOpenChange(false))} disabled={saving}>
            {pending ? "Voltar" : "Cancelar"}
          </Button>
          <Button onClick={onSubmit} loading={saving}>
            {pending ? "Confirmar nova divisão" : "Revisar"}
          </Button>
        </>
      }
    >
      {pending ? (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-3 text-[13px]">
            <div className="rounded-md border border-line bg-surface-muted px-4 py-3">
              <dt className="text-[11.5px] font-medium uppercase tracking-[0.05em] text-subtle">Divisão atual</dt>
              <dd className="mt-1 font-semibold tabular text-foreground">
                Parceiro {formatPercent(partner.partnershipPercentage)} · Escritório {formatPercent(partner.ownerPercentage)}
              </dd>
            </div>
            <div className="rounded-md border border-navy-600/40 bg-surface px-4 py-3">
              <dt className="text-[11.5px] font-medium uppercase tracking-[0.05em] text-subtle">Nova divisão</dt>
              <dd className="mt-1 font-semibold tabular text-navy">
                Parceiro {pending.partner}% · Escritório {pending.owner}%
              </dd>
            </div>
          </dl>
          <Callout tone="warning" title="Vale para os casos criados a partir de agora">
            Casos que já existem continuam com a divisão de quando foram criados, mesmo que sejam aceitos depois. A alteração fica registrada na auditoria.
          </Callout>
        </div>
      ) : (
        <FormProvider {...form}>
          <form onSubmit={review} noValidate className="grid grid-cols-2 gap-x-5 gap-y-4">
            <ShareFields partnerField="partnerPercentage" ownerField="ownerPercentage" />
            <Callout tone="warning" className="col-span-full" title="Vale para os casos criados a partir de agora">
              Casos que já existem continuam com a divisão de quando foram criados. Você confere a mudança antes de salvar.
            </Callout>
          </form>
        </FormProvider>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */

/**
 * Configurações do parceiro (ADMIN). Por ora, o advogado padrão: caso deste
 * parceiro que chega sem advogado vai para a análise automática (orquestrador)
 * em nome dele (migration 097). Sem padrão, o caso fica parado e o
 * Administrador é avisado.
 */
export function PartnerSettingsDialog({ partner, open, onOpenChange }: { partner: PartnerOfficeAdminDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const actions = usePartnerOfficeActions();
  const lawyers = useLawyerOptions();
  const users = useDirectoryUserMap();
  const [lawyerId, setLawyerId] = useState(partner.defaultLawyerId ?? "");
  const [saving, setSaving] = useState(false);
  // O padrão salvo continua na lista mesmo se a pessoa deixou de constar entre os advogados com OAB.
  const options =
    partner.defaultLawyerId && !lawyers.some((l) => l.value === partner.defaultLawyerId)
      ? [...lawyers, { value: partner.defaultLawyerId, label: users.get(partner.defaultLawyerId)?.name ?? "Advogado atual" }]
      : lawyers;
  const changed = lawyerId !== (partner.defaultLawyerId ?? "");

  async function save() {
    setSaving(true);
    const result = await actions.saveDefaultLawyer(partner.id, lawyerId || null);
    setSaving(false);
    if (result.ok) onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Configurações do parceiro"
      description={`${partner.name} · como os casos deste parceiro andam no escritório.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={save} loading={saving} disabled={!changed}>
            Salvar configurações
          </Button>
        </>
      }
    >
      <section className="space-y-4">
        <div>
          <h3 className="text-[11.5px] font-medium uppercase tracking-[0.05em] text-subtle">Esteira dos casos</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            Quando o parceiro envia um caso, a análise do HISCON começa sozinha e vai para Revisões. Ela roda em nome de um advogado do escritório.
          </p>
        </div>
        <Field
          label="Advogado padrão"
          requirement="optional"
          hint="É o responsável dos casos deste parceiro que chegam sem advogado: aparece como responsável na lista de Casos e a análise automática roda em nome dele. Quem for posto no próprio caso tem prioridade."
        >
          {(p) => <Select {...p} value={lawyerId} onChange={(e) => setLawyerId(e.target.value)} options={options} placeholder="Nenhum (o caso fica parado até alguém definir)" />}
        </Field>
        {changed && lawyerId && (
          <Callout tone="info" title="Casos sem responsável passam a ele ao salvar">
            Os casos abertos deste parceiro que estão sem responsável passam a ser do advogado escolhido (ele recebe um aviso só), e os que estavam parados por falta de advogado entram na análise automática. Casos que já têm responsável não mudam.
          </Callout>
        )}
        {changed && !lawyerId && partner.defaultLawyerId && (
          <Callout tone="warning" title="Sem advogado padrão">
            Os próximos casos deste parceiro vão chegar sem responsável e ficar parados, e o Administrador recebe um aviso para cada um. Os casos que já têm responsável não mudam.
          </Callout>
        )}
      </section>
    </Dialog>
  );
}
