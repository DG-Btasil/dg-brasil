/**
 * Cifra o token do Legalmail NO NAVEGADOR, com a chave
 * pública do computador que vai usá-la. O servidor e o banco do DG Brasil só
 * recebem o resultado; a chave que abre fica no computador.
 *
 * Formato (base64): chave AES em RSA-OAEP-SHA256 (384 bytes) + IV (12) +
 * AES-256-GCM do JSON, com o alvo como dado autenticado. Quem abre é
 * apps/executor/src/autos/cifra.ts: mudar aqui exige mudar lá.
 */

export type AutosCredential = { chave: string } | { remover: true };
/** Para que serve o que vai cifrado: entra na conta da cifra, ninguém troca no caminho. */
export const AUTOS_TARGET = "LEGALMAIL";

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export async function encryptCredential(publicKey: string, credential: AutosCredential): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const text = new TextEncoder();
  const rsa = await subtle.importKey("spki", fromBase64(publicKey), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const aes = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(
    await subtle.encrypt({ name: "AES-GCM", iv, additionalData: text.encode(AUTOS_TARGET) }, aes, text.encode(JSON.stringify(credential))),
  );
  const key = new Uint8Array(await subtle.encrypt({ name: "RSA-OAEP" }, rsa, await subtle.exportKey("raw", aes)));
  const out = new Uint8Array(key.length + iv.length + body.length);
  out.set(key, 0);
  out.set(iv, key.length);
  out.set(body, key.length + iv.length);
  return toBase64(out);
}
