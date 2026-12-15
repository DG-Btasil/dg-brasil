import { execFile } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { caminhoConfig } from '../config.js'
import { ErroAutos } from './erros.js'

/**
 * Senhas dos tribunais e chave do Legalmail, num arquivo criptografado pelo
 * Windows (DPAPI): só o usuário que gravou, neste computador, consegue abrir.
 * Copiado para outro lugar, não serve para nada. Fica em %APPDATA%\DGBrasil,
 * pasta que a sessão da Vigia é proibida de ler, e nunca vai para o DG Brasil:
 * a senha digitada lá chega cifrada com a chave pública deste cofre (cifra.ts).
 */

const Credenciais = z.object({
  /** Abre as senhas que vêm de DG Brasil → Integrações. */
  chave_privada: z.string().min(1).optional(),
  mni: z.record(z.string(), z.object({
    usuario: z.string().min(1), senha: z.string().min(1), modo: z.enum(['direta', 'sha256-data']).optional(),
    /** O tribunal recusou: não tenta de novo até alguém gravar a credencial outra vez (repetir bloqueia a conta). */
    recusada_em: z.string().optional(),
    /** Última vez que o tribunal aceitou a senha (a tela mostra "funcionando"). */
    ok_em: z.string().optional(),
  })).default({}),
  legalmail: z.object({ chave: z.string().min(1), certificado_id: z.number().int().positive().optional(), limite_reais: z.number().positive(), recusada_em: z.string().optional() }).optional(),
})
export type Credenciais = z.infer<typeof Credenciais>

export interface Cofre { ler(): Promise<Credenciais>; gravar(c: Credenciais): Promise<void> }
export type Dpapi = (acao: 'Protect' | 'Unprotect', dados: Buffer) => Promise<Buffer>

/** O conteúdo vai e volta pela entrada/saída padrão: nunca na linha de comando, que outros programas enxergam. */
export const dpapi: Dpapi = (acao, dados) => new Promise((ok, falha) => {
  if (process.platform !== 'win32') return falha(new ErroAutos('CONFIG', 'As credenciais dos autos só funcionam no Windows.'))
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${acao}($b,$null,'CurrentUser')))`
  const p = execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
    (e, saida) => (e ? falha(new ErroAutos('CONFIG', 'O Windows não conseguiu abrir as credenciais dos autos. Grave de novo com "autos configurar".')) : ok(Buffer.from(String(saida), 'base64'))))
  p.stdin?.end(dados.toString('base64'))
})

export const caminhoCofre = (env: NodeJS.ProcessEnv = process.env): string => join(dirname(caminhoConfig(env)), 'autos.dat')

export function abrirCofre(arquivo = caminhoCofre(), cripto: Dpapi = dpapi): Cofre {
  // Abrir custa um processo do Windows e o laço lê a cada minuto: só reabre se o arquivo mudou.
  let guardado: { em: number; c: Credenciais } | null = null
  return {
    async ler() {
      const em = await stat(arquivo).then((s) => s.mtimeMs, () => 0)
      if (guardado && em && guardado.em === em) return structuredClone(guardado.c)
      let b: Buffer
      try {
        b = await readFile(arquivo)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { mni: {} }
        throw new ErroAutos('CONFIG', 'Não foi possível ler as credenciais dos autos.')
      }
      const aberto = await cripto('Unprotect', b)
      try {
        const c = Credenciais.parse(JSON.parse(aberto.toString('utf8')))
        guardado = { em, c }
        return structuredClone(c)
      } catch {
        throw new ErroAutos('CONFIG', 'As credenciais dos autos estão corrompidas. Grave de novo com "autos configurar".')
      }
    },
    async gravar(c) {
      const fechado = await cripto('Protect', Buffer.from(JSON.stringify(Credenciais.parse(c)), 'utf8'))
      await mkdir(dirname(arquivo), { recursive: true })
      await writeFile(arquivo, fechado, { mode: 0o600 })
      guardado = null
    },
  }
}
