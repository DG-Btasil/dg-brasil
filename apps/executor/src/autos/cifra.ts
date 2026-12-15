import { constants, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, privateDecrypt } from 'node:crypto'
import { z } from 'zod'
import { ErroAutos } from './erros.js'

/**
 * A senha digitada em DG Brasil → Integrações sai do navegador já cifrada com a
 * chave pública DESTE computador. O site e o banco só veem o texto cifrado; a
 * chave privada fica no cofre (DPAPI) e nunca sai daqui.
 *
 * Formato (base64): chave AES cifrada em RSA-OAEP-SHA256 (384 bytes) + IV (12)
 * + AES-256-GCM do JSON. O alvo ("MNI:TJRJ:eproc") entra como dado autenticado:
 * ninguém troca o destino de uma senha no caminho. O par no navegador é
 * apps/frontend/src/features/autos/encrypt.ts.
 */

const TAMANHO_RSA = 384

/** Chave privada nova (PKCS8 em base64). */
export function gerarChave(): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
  return privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')
}

const abrir = (privada: string) => createPrivateKey({ key: Buffer.from(privada, 'base64'), type: 'pkcs8', format: 'der' })

/** A pública correspondente (SPKI em base64), que vai para o DG Brasil. */
export const chavePublica = (privada: string): string =>
  createPublicKey(abrir(privada)).export({ type: 'spki', format: 'der' }).toString('base64')

const Conteudo = z.union([
  z.object({ remover: z.literal(true) }).strict(),
  z.object({ usuario: z.string().trim().min(1).max(100), senha: z.string().min(1).max(200) }).strict(),
  z.object({ chave: z.string().trim().min(1).max(1000) }).strict(),
])
export type CredencialRecebida = z.infer<typeof Conteudo>

export function decifrar(privada: string, alvo: string, cifrado: string): CredencialRecebida {
  try {
    const b = Buffer.from(cifrado, 'base64')
    const aes = privateDecrypt({ key: abrir(privada), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, b.subarray(0, TAMANHO_RSA))
    const d = createDecipheriv('aes-256-gcm', aes, b.subarray(TAMANHO_RSA, TAMANHO_RSA + 12), { authTagLength: 16 })
    d.setAAD(Buffer.from(alvo, 'utf8'))
    d.setAuthTag(b.subarray(-16))
    return Conteudo.parse(JSON.parse(Buffer.concat([d.update(b.subarray(TAMANHO_RSA + 12, -16)), d.final()]).toString('utf8')))
  } catch {
    throw new ErroAutos('CONFIG', 'A senha enviada pelo DG Brasil não pôde ser aberta neste computador.')
  }
}
