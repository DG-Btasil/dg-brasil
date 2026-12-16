"use client";

import { useState, type FormEvent } from "react";
import { LockKeyhole } from "lucide-react";
import { Callout } from "@/components/feedback/states";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/form";
import { callAction } from "@/lib/actions/result";
import { useActionFeedback } from "@/lib/actions/use-action-feedback";
import { sendAutosCredentialAction } from "@/server/domain/autos/actions";
import { AUTOS_TARGET, encryptCredential, type AutosCredential } from "../encrypt";

export interface CredentialTarget {
  executorId: string;
  computer: string;
  publicKey: string;
}

/** Cifra aqui no navegador e manda. Devolve true se o DG Brasil aceitou. */
export function useSendCredential() {
  const failed = useActionFeedback();
  return async (t: CredentialTarget, credential: AutosCredential): Promise<boolean> => {
    let ciphertext: string;
    try {
      ciphertext = await encryptCredential(t.publicKey, credential);
    } catch {
      failed({ ok: false, error: { code: "INTERNAL", message: "Este navegador não conseguiu cifrar o token. Use o Chrome ou o Edge atualizados." }, requestId: "" }, "O token não foi enviado.");
      return false;
    }
    const r = await callAction(() => sendAutosCredentialAction({ executorId: t.executorId, target: AUTOS_TARGET, ciphertext }));
    if (!r.ok) failed(r, "O token não foi enviado.");
    return r.ok;
  };
}

/** O token de acesso (chave da API) do Legalmail. */
export function CredentialDialog({ target, onClose, onSent }: { target: CredentialTarget; onClose: () => void; onSent: () => void }) {
  const send = useSendCredential();
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = token.trim() !== "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    const ok = await send(target, { chave: token.trim() });
    setSaving(false);
    if (ok) onSent();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      size="sm"
      title="Token do Legalmail"
      description="O token de acesso (chave da API) da conta do escritório no Legalmail."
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
        <Field label="Token de acesso" hint="No Legalmail: Configurações → Painel da API → criar chave. Dê um nome só para ela, como DG Brasil. Não é a chave do webhook.">
          {(p) => <PasswordInput {...p} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" maxLength={1000} autoFocus />}
        </Field>
        <Callout tone="info">
          <span className="inline-flex items-start gap-1.5">
            <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>O token sai deste navegador já cifrado e só o computador “{target.computer}” consegue abrir. O DG Brasil não consegue lê-lo: só o entrega e apaga.</span>
          </span>
        </Callout>
      </form>
    </Dialog>
  );
}
