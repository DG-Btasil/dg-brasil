import { createCipheriv, createPublicKey, constants, publicEncrypt, randomBytes } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { ErroApi, type BuscaDeAutos, type FimDosAutos } from '../src/api.js'
import { BuscaAutos, type OpcoesAutos } from '../src/autos/busca.js'
import { chavePublica, decifrar, gerarChave } from '../src/autos/cifra.js'
import type { Cofre, Credenciais } from '../src/autos/credenciais.js'
import { ErroAutos } from '../src/autos/erros.js'
import { unirEmPartes } from '../src/autos/pdf.js'
import { lerCnj } from '../src/autos/cnj.js'
import { logMudo } from '../src/log.js'

/** Fictício, com dígito certo. */
const CNJ = lerCnj(`0000001${String(98n - (BigInt('000000120248050001') * 100n) % 97n).padStart(2, '0')}20248050001`)!
const PROCESSO = '11111111-2222-4333-8444-555555555555'
const chave = gerarChave()

/** O que o navegador faz (apps/frontend/src/features/autos/encrypt.ts), em Node. */
function cifrar(publica: string, alvo: string, conteudo: unknown): string {
  const aes = randomBytes(32), iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', aes, iv)
  c.setAAD(Buffer.from(alvo))
  const corpo = Buffer.concat([c.update(JSON.stringify(conteudo)), c.final(), c.getAuthTag()])
  const rsa = publicEncrypt({ key: createPublicKey({ key: Buffer.from(publica, 'base64'), type: 'spki', format: 'der' }), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aes)
  return Buffer.concat([rsa, iv, corpo]).toString('base64')
}
async function pdf(paginas = 1, peso = 0): Promise<Buffer> {
  const d = await PDFDocument.create()
  for (let i = 0; i < paginas; i++) {
    const p = d.addPage([200, 200])
    if (peso) p.node.set(d.context.obj('Peso') as never, d.context.register(d.context.stream(randomBytes(peso))))
  }
  return Buffer.from(await d.save())
}

type Sync = { public_key: string; segments: string[]; legalmail: boolean; received: string[]; info: Record<string, any>; claim: boolean }

/** DG Brasil de mentira: entrega as credenciais e uma busca por volta. */
function cenario(inicial: Partial<Credenciais> = {}, o: Partial<OpcoesAutos> = {}) {
  const k = {
    cofre: { chave_privada: chave, ...inicial } as Credenciais,
    credenciais: [] as Array<{ id: string; target: string; ciphertext: string }>,
    buscas: [] as Array<Partial<BuscaDeAutos>>,
    syncs: [] as Sync[], fins: [] as FimDosAutos[], enviados: [] as Array<{ filename: string; size: number }>,
    preparos: 0, falharEnvios: 0,
  }
  const busca = (b: Partial<BuscaDeAutos>): BuscaDeAutos => ({ process_id: PROCESSO, cnj: CNJ.digitos, last_pieces: null, limit: 5, certificate_id: null, ...b })
  const api: OpcoesAutos['api'] = {
    autosSync: async (c) => {
      k.syncs.push(c as Sync)
      k.credenciais = k.credenciais.filter((x) => !c.received.includes(x.id))
      const b = c.claim ? k.buscas.shift() : undefined
      return { enabled: true, certificate_id: null, credentials: k.credenciais, fetch: b ? busca(b) : null }
    },
    autosBatimento: async () => ({ ok: true }),
    autosPreparar: async (_p, files) => {
      k.preparos++; k.enviados = files
      return { files: files.map((_f, i) => ({ document_id: `d${i}`, document_version_id: `v${i}`, storage_object_name: `o${i}`, upload_url: `https://storage.teste/${i}` })) }
    },
    autosTerminar: async (_p, fim) => { k.fins.push(fim); return { status: 'DONE' } },
  }
  const cofre: Cofre = { ler: async () => structuredClone(k.cofre), gravar: async (c) => { k.cofre = structuredClone(c) } }
  const autos = new BuscaAutos({
    api, cofre, log: logMudo, criarLegalmail: legalmail(entrega),
    fetchFn: (async () => { if (k.falharEnvios-- > 0) throw new Error('queda'); return new Response('') }) as typeof fetch, ...o,
  })
  return { k, autos }
}
const inicial = { legalmail: { chave: 'k' } }
const entrega = async () => ({ pdfs: [await pdf(3)], pecas: 30, custo: 0.601, atualizadoEm: null })
const legalmail = (baixar: (cnj: unknown, op: any) => Promise<any>): OpcoesAutos['criarLegalmail'] => () => ({
  baixar, saldo: async () => 42.5, certificados: async () => [{ id: 7, titular: 'ADVOGADA FICTÍCIA', vencimento: '2027-01-01' }],
}) as never

describe('token que vem do DG Brasil', () => {
  it('só abre com a chave deste computador e para o alvo certo', () => {
    const publica = chavePublica(chave)
    const c = cifrar(publica, 'LEGALMAIL', { chave: 'ç@1' })
    expect(decifrar(chave, 'LEGALMAIL', c)).toEqual({ chave: 'ç@1' })
    expect(() => decifrar(chave, 'OUTRO', c)).toThrow(ErroAutos)
    expect(() => decifrar(gerarChave(), 'LEGALMAIL', c)).toThrow(ErroAutos)
    expect(() => decifrar(chave, 'LEGALMAIL', cifrar(publica, 'LEGALMAIL', { usuario: 'a', senha: 'b' }))).toThrow(ErroAutos)
  })

  it('primeira volta cria a chave do computador; o token não sai para o site', async () => {
    const { k, autos } = cenario({ chave_privada: undefined, legalmail: { chave: 'SEGREDO1' } })
    expect(await autos.passo()).toBe(false)
    expect(k.cofre.chave_privada).toBeTruthy()
    expect(k.syncs[0]).toMatchObject({ legalmail: true, claim: true, public_key: chavePublica(k.cofre.chave_privada!) })
    expect(JSON.stringify(k.syncs)).not.toMatch(/SEGREDO/)
    expect(JSON.stringify(k.syncs)).not.toContain(k.cofre.chave_privada)
  })

  it('token novo mostra saldo e certificados; remover apaga; alvo de tribunal é ignorado; cifra quebrada vira aviso e não trava', async () => {
    const { k, autos } = cenario()
    const chega = async (id: string, target: string, ciphertext: string) => { k.credenciais = [{ id, target, ciphertext }]; await autos.passo(); return k.syncs.at(-1)! }
    const de = (c: unknown) => cifrar(chavePublica(chave), 'LEGALMAIL', c)
    let s = await chega('c1', 'LEGALMAIL', de({ chave: 'k' }))
    expect(s).toMatchObject({ legalmail: true, received: ['c1'], claim: false })
    expect(s.info.legalmail).toMatchObject({ state: 'OK', balance: 42.5, certificates: [{ id: 7, name: 'ADVOGADA FICTÍCIA' }] })
    s = await chega('c2', 'MNI:TJSP:eproc', 'A'.repeat(600))
    expect([s.received, s.info.notice]).toEqual([['c2'], null])
    s = await chega('c3', 'LEGALMAIL', 'A'.repeat(600))
    expect([s.received, s.legalmail]).toEqual([['c3'], true])
    expect(s.info.notice).toMatch(/Envie de novo/)
    s = await chega('c4', 'LEGALMAIL', de({ remover: true }))
    expect([s.legalmail, s.info.legalmail.state, k.cofre.legalmail]).toEqual([false, 'SEM_CHAVE', undefined])
  })

  it('token recusado pelo Legalmail não é usado de novo', async () => {
    let vezes = 0
    const { k, autos } = cenario(inicial, { criarLegalmail: (() => ({ saldo: async () => { vezes++; throw new ErroAutos('CREDENCIAL_RECUSADA', 'x') } })) as never })
    await autos.passo(); await autos.passo()
    expect([vezes, k.syncs.map((s) => [s.legalmail, s.info.legalmail.state])]).toEqual([1, [[false, 'RECUSADA'], [false, 'RECUSADA']]])
  })
})

describe('busca pedida no DG Brasil', () => {
  it('sem pedido, não chama o Legalmail para baixar nada', async () => {
    const { k, autos } = cenario(inicial, { criarLegalmail: legalmail(async () => { throw new Error('não podia') }) })
    expect(await autos.passo()).toBe(false)
    expect([k.fins, k.preparos]).toEqual([[], 0])
  })

  it('primeira olhada pede a importação e a atualização; as seguintes só conferem se parou de chegar peça', async () => {
    const ops: any[] = []
    const { k, autos } = cenario(inicial, { criarLegalmail: legalmail(async (_c, op) => {
      ops.push(op)
      if (op.anterior !== 30) throw new ErroAutos('AGUARDE', 'ainda', op.anterior === undefined ? undefined : 30)
      return entrega()
    }) })
    k.buscas = [null, -1, 30].map((last_pieces) => ({ last_pieces }))
    await autos.passo(); await autos.passo(); await autos.passo()
    expect(ops.map((o) => [o.importar, o.atualizar, o.anterior])).toEqual([[true, true, undefined], [false, false, -1], [false, false, 30]])
    expect(k.fins.map((f) => (f.ok ? [f.source, f.pieces, f.pages, f.cost] : [f.code, f.pieces]))).toEqual([['AGUARDE', undefined], ['AGUARDE', 30], ['Legalmail', 30, 3, 0.6]])
    expect(k.enviados.map((f) => f.filename)).toEqual([`AUTOS ${CNJ.formatado}.pdf`])
  })

  it('o envio que cai é refeito com caminhos novos, sem baixar de novo', async () => {
    const { k, autos } = cenario(inicial)
    k.buscas = [{}]; k.falharEnvios = 1
    await autos.passo()
    expect([k.preparos, k.fins[0].ok]).toEqual([2, true])
  })

  it('se já pagou e falhou, não repete sozinho; fora do ar sem gastar, repete', async () => {
    const pago = cenario(inicial)
    pago.k.falharEnvios = 99; pago.k.buscas = [{}]
    await pago.autos.passo()
    expect(pago.k.fins[0]).toMatchObject({ ok: false, code: 'INDISPONIVEL', retry: false })
    const fora = cenario(inicial, { criarLegalmail: legalmail(async () => { throw new ErroAutos('INDISPONIVEL', 'fora') }) })
    fora.k.buscas = [{}]
    await fora.autos.passo()
    expect(fora.k.fins[0]).toMatchObject({ ok: false, retry: true })
  })

  it('a busca foi para outro computador: não entrega nada', async () => {
    const { k, autos } = cenario(inicial, {
      batimentoMs: 5, criarLegalmail: legalmail(async () => { await new Promise((r) => setTimeout(r, 60)); return entrega() }),
    })
    ;(autos as any).o.api.autosBatimento = async () => { throw new ErroApi(403, 'FORBIDDEN', 'outro computador') }
    k.buscas = [{}]
    await autos.passo()
    expect([k.fins, k.preparos]).toEqual([[], 0])
  })
})

describe('autos grandes', () => {
  it('divide em partes que cabem, sem perder página', async () => {
    const pecas = await Promise.all([1, 2, 3].map(() => pdf(4, 20_000)))
    const { partes, paginas } = await unirEmPartes(pecas, 60_000)
    expect(paginas).toBe(12)
    expect(partes.length).toBeGreaterThan(3)
    for (const p of partes) expect(p.length).toBeLessThanOrEqual(60_000)
    const total = await Promise.all(partes.map(async (p) => (await PDFDocument.load(p)).getPageCount()))
    expect(total.reduce((a, b) => a + b)).toBe(12)
  })
  it('PDF que não abre não vira autos pela metade', async () => {
    await expect(unirEmPartes([await pdf(), Buffer.from('%PDF-1.7 quebrado')])).rejects.toMatchObject({ codigo: 'PDF' })
  })
})
