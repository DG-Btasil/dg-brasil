"use client";

import { useState, type FormEvent } from "react";
import { LockKeyhole } from "lucide-react";
import { Callout } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, PasswordInput } from "@/components/ui/form";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { sendAutosCredentialAction } from "@/server/domain/autos/actions";
import { encryptCredential, type AutosCredential } from "../encrypt";

export interface CredentialTarget {
  executorId: string;
  computer: string;
  publicKey: string;
  /** "MNI:TJRJ:eproc" ou "LEGALMAIL" */
  target: string;
  label: string;
}

/** Cifra aqui no navegador e manda. Devolve true se o DG Brasil aceitou. */
export function useSendCredential() {
  const failed = useActionFeedback();
  return async (t: CredentialTarget, credential: AutosCredential): Promise<boolean> => {
    let ciphertext: string;
    try {
      ciphertext = await encryptCredential(t.publicKey, t.target, credential);
    } catch {
      failed({ ok: false, error: { code: "INTERNAL", message: "Este navegador não conseguiu cifrar a senha. Use o Chrome ou o Edge atualizados." }, requestId: "" }, "A senha não foi enviada.");
      return false;
    }
    const r = await callAction(() => sendAutosCredentialAction({ executorId: t.executorId, target: t.target, ciphertext }));
    if (!r.ok) failed(r, "A senha não foi enviada.");
    return r.ok;
  };
}

/** Usuário e senha de um tribunal, ou a chave da API do Legalmail. */
export function CredentialDialog({ target, onClose, onSent }: { target: CredentialTarget; onClose: () => void; onSent: () => void }) {
  const legalmail = target.target === "LEGALMAIL";
  const send = useSendCredential();
  const [user, setUser] = useState("");
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = secret.trim() !== "" && (legalmail || user.trim() !== "");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    const ok = await send(target, legalmail ? { chave: secret.trim() } : { usuario: user.trim(), senha: secret });
    setSaving(false);
    if (ok) onSent();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      size="sm"
      title={target.label}
      description={legalmail ? "O token de acesso (chave da API) da conta do escritório no Legalmail." : "O mesmo usuário e senha que o advogado usa para entrar no sistema do tribunal."}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" form="autos-credencial" loading={saving} disabled={!ready}>
            Enviar ao computador
          </Button>
        </>
      }
    >
      <form id="autos-credencial" onSubmit={submit} autoComplete="off" className="space-y-4">
        {!legalmail && (
          <Field label="CPF ou usuário" hint="No PJe, o CPF. No eproc, o usuário de acesso do advogado.">
            {(p) => <Input {...p} value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" spellCheck={false} maxLength={100} autoFocus />}
          </Field>
        )}
        <Field label={legalmail ? "Token de acesso" : "Senha"} hint={legalmail ? "No Legalmail: Configurações → Painel da API → criar chave. Dê um nome só para ela, como DG Brasil. Não é a chave do webhook." : undefined}>
          {(p) => <PasswordInput {...p} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" maxLength={legalmail ? 1000 : 200} />}
        </Field>
        <Callout tone="info">
          <span className="inline-flex items-start gap-1.5">
            <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>A senha sai deste navegador já cifrada e só o computador “{target.computer}” consegue abrir. O DG Brasil não consegue lê-la: só a entrega e apaga.</span>
          </span>
        </Callout>
      </form>
    </Dialog>
  );
}
