"use client";

import { useRefresh } from "@/lib/hooks/use-refresh";
import { useState, type FormEvent } from "react";
import { Callout } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { invitePartnerOffice } from "@/server/auth/team-actions";
import { useToast } from "@/store/ui-store";

/**
 * Convidar parceiro só com o e-mail (Roadmap 2.0). O parceiro recebe o link
 * de uso único (vale 7 dias); no primeiro acesso cria a própria senha e
 * completa o cadastro do escritório e a OAB dele. Para cadastrar tudo pelo
 * escritório principal, continua existindo o formulário completo.
 */
export function InvitePartnerDialog({ onClose }: { onClose: () => void }) {
  const refresh = useRefresh();
  const toast = useToast();
  const [contactName, setContactName] = useState("");
  const [email, setEmail] = useState("");
  const [percentage, setPercentage] = useState("50");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (contactName.trim().length < 3) return setError("Informe o nome do contato.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError("Informe um e-mail válido.");
    const pct = Number(percentage.replace(",", "."));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return setError("Percentual do parceiro entre 0 e 100.");
    setError(null);
    setSending(true);
    const result = await invitePartnerOffice({ email, contactName, partnerPercentage: pct });
    setSending(false);
    if (!result.ok) return setError(result.error);
    toast({ tone: "success", title: "Convite enviado", description: `${email.trim()} recebe o link para criar a senha e completar o cadastro. O parceiro aparece em Parceiros depois de aceitar; até lá, o convite fica em Configurações → Equipe.` });
    refresh();
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !sending && onClose()}
      title="Convidar parceiro"
      description="Basta o e-mail. O parceiro cria a senha e completa os dados do escritório (nome, CNPJ ou CPF, telefone) e a OAB no primeiro acesso."
      footer={
        <>
          <Button variant="ghost" disabled={sending} onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={sending} onClick={() => submit()}>
            Enviar convite
          </Button>
        </>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        {error && <Callout tone="danger" title={error} />}
        <Field label="Nome do contato" requirement="required" hint="Quem vai administrar o escritório parceiro no DG Brasil.">
          {(p) => <Input {...p} autoComplete="off" value={contactName} onChange={(e) => setContactName(e.target.value)} />}
        </Field>
        <Field label="E-mail" requirement="required">
          {(p) => <Input {...p} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field
          label="Porcentagem do parceiro (%)"
          requirement="required"
          hint="É a parte dos honorários que fica com o parceiro. Ex.: 30 = 30% para o parceiro e 70% para o seu escritório. Vale para os casos criados a partir de agora."
        >
          {(p) => <Input {...p} inputMode="decimal" value={percentage} onChange={(e) => setPercentage(e.target.value)} className="max-w-[120px]" />}
        </Field>
        <SplitPreview value={percentage} />
        <Callout tone="info">
          Por segurança, o convite vai como um link de uso único (vale 7 dias) em vez de uma senha por e-mail: é o link que faz o papel da primeira senha.
        </Callout>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** Prévia da divisão (QA E-12): "Parceiro X% · Escritório Y%". */
function SplitPreview({ value }: { value: string }) {
  const pct = Number(value.replace(",", "."));
  if (!value.trim() || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  const fmt = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  return (
    <p className="-mt-2 text-[12.5px] text-muted" aria-live="polite">
      Divisão: <strong className="text-foreground">Parceiro {fmt(pct)}%</strong> · <strong className="text-foreground">Escritório {fmt(100 - pct)}%</strong>
    </p>
  );
}
