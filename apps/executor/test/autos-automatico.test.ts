import { createCipheriv, createPublicKey, constants, publicEncrypt, randomBytes } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { ErroApi, type BuscaDeAutos, type FimDosAutos } from '../src/api.js'
import { AutosAutomaticos, type OpcoesAutos } from '../src/autos/automatico.js'
import { chavePublica, decifrar, gerarChave } from '../src/autos/cifra.js'
import type { Cofre, Credenciais } from '../src/autos/credenciais.js'
import { ErroAutos, type CodigoAutos } from '../src/autos/erros.js'
import type { ClienteMni, CredencialMni } from '../src/autos/mni.js'
import { unirEmPartes } from '../src/autos/pdf.js'
import { cnjDeTeste } from '../src/autos/tribunais.js'
import { logMudo } from '../src/log.js'

const TJRJ = cnjDeTeste('8.19')
const TJBA = cnjDeTeste('8.05')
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
    cofre: { mni: {}, chave_privada: chave, ...inicial } as Credenciais,
    credenciais: [] as Array<{ id: string; target: string; ciphertext: string }>,
    buscas: [] as Array<Partial<BuscaDeAutos>>,
    syncs: [] as Sync[], fins: [] as FimDosAutos[], enviados: [] as Array<{ filename: string; size: number }>,
    preparos: 0, falharEnvios: 0,
  }
  const busca = (b: Partial<BuscaDeAutos>): BuscaDeAutos => ({ process_id: PROCESSO, cnj: TJRJ.digitos, mode: 'MNI', last_pieces: null, limit: 5, certificate_id: null, ...b })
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
  const autos = new AutosAutomaticos({
    api, cofre, mni: mni({}), log: logMudo,
    fetchFn: (async () => { if (k.falharEnvios-- > 0) throw new Error('queda'); return new Response('') }) as typeof fetch, ...o,
  })
  return { k, autos }
}
const mni = (o: Partial<ClienteMni>): ClienteMni => ({
  listar: async () => [{ id: '1', titulo: 'Inicial', dataHora: '20260101', mimetype: 'application/pdf', conteudo: await pdf(3) }],
  baixar: async () => [], ...o,
})
const recusa = (codigo: CodigoAutos) => async () => { throw new ErroAutos(codigo, `motivo ${codigo}`) }
const senha = { usuario: '1', senha: 's', modo: 'direta' as const }
const legalmail = (baixar: (cnj: unknown, op: any) => Promise<any>): OpcoesAutos['criarLegalmail'] => () => ({
  baixar, saldo: async () => 42.5, certificados: async () => [{ id: 7, titular: 'ADVOGADA FICTÍCIA', vencimento: '2027-01-01' }],
}) as never

describe('senha que vem do DG Brasil', () => {
  it('só abre com a chave deste computador e para o tribunal certo', () => {
    const publica = chavePublica(chave)
    const c = cifrar(publica, 'MNI:TJRJ:eproc', { usuario: 'RJ123', senha: 'ç@1' })
    expect(decifrar(chave, 'MNI:TJRJ:eproc', c)).toEqual({ usuario: 'RJ123', senha: 'ç@1' })
    expect(() => decifrar(chave, 'MNI:TJRJ:pje', c)).toThrow(ErroAutos)
    expect(() => decifrar(gerarChave(), 'MNI:TJRJ:eproc', c)).toThrow(ErroAutos)
    expect(() => decifrar(chave, 'MNI:TJRJ:eproc', cifrar(publica, 'MNI:TJRJ:eproc', { outra: 1 }))).toThrow(ErroAutos)
  })

  it('primeira volta cria a chave do computador; nada com senha sai para o site', async () => {
    const { k, autos } = cenario({ chave_privada: undefined, mni: { 'TJRJ:eproc': { usuario: 'SEGREDO1', senha: 'SEGREDO2' } } })
    expect(await autos.passo()).toBe(false)
    expect(k.cofre.chave_privada).toBeTruthy()
    expect(k.syncs[0]).toMatchObject({ segments: ['8.19'], legalmail: false, claim: true, public_key: chavePublica(k.cofre.chave_privada!) })
    expect(JSON.stringify(k.syncs)).not.toMatch(/SEGREDO/)
    expect(JSON.stringify(k.syncs)).not.toContain(k.cofre.chave_privada)
  })

  it('grava, testa na hora e confirma; o CPF perde a pontuação', async () => {
    const testes: CredencialMni[] = []
    const { k, autos } = cenario({}, { mni: mni({ listar: async (_p, c) => { testes.push(c); return recusa('SEM_ACESSO')() } }) })
    k.credenciais = [{ id: 'c1', target: 'MNI:TJPE:pje', ciphertext: cifrar(chavePublica(chave), 'MNI:TJPE:pje', { usuario: '123.456.789-09', senha: 'x' }) }]
    expect(await autos.passo()).toBe(true)
    expect(testes).toEqual([{ usuario: '12345678909', senha: 'x', modo: 'direta' }])
    expect(k.cofre.mni['TJPE:pje'].ok_em).toBeTruthy()
    expect(k.syncs[1]).toMatchObject({ received: ['c1'], segments: ['8.17'], claim: false })
    expect(k.syncs[1].info.mni.find((x: any) => x.id === 'TJPE:pje').state).toBe('OK')
  })

  it('eproc: tenta os dois jeitos de mandar a senha e para; recusada não conta como acesso', async () => {
    const modos: unknown[] = []
    const { k, autos } = cenario({}, { mni: mni({ listar: async (_p, c) => { modos.push(c.modo); return recusa('CREDENCIAL_RECUSADA')() } }) })
    k.credenciais = [{ id: 'c1', target: 'MNI:TJRJ:eproc', ciphertext: cifrar(chavePublica(chave), 'MNI:TJRJ:eproc', { usuario: 'RJ1', senha: 'x' }) }]
    await autos.passo()
    expect(modos).toEqual(['direta', 'sha256-data'])
    expect(k.syncs[1].segments).toEqual([])
    expect(k.syncs[1].info.mni.find((x: any) => x.id === 'TJRJ:eproc').state).toBe('RECUSADA')
  })

  it('chave do Legalmail mostra saldo e certificados; remover apaga; cifra quebrada vira aviso e não trava', async () => {
    const { k, autos } = cenario({ mni: { 'TJRJ:eproc': senha } }, { criarLegalmail: legalmail(async () => ({})) })
    const de = (target: string, c: unknown) => cifrar(chavePublica(chave), target, c)
    k.credenciais = [
      { id: 'c1', target: 'LEGALMAIL', ciphertext: de('LEGALMAIL', { chave: 'k' }) },
      { id: 'c2', target: 'MNI:TJRJ:eproc', ciphertext: de('MNI:TJRJ:eproc', { remover: true }) },
      { id: 'c3', target: 'MNI:TJSP:eproc', ciphertext: 'A'.repeat(600) },
    ]
    await autos.passo()
    expect(k.cofre.mni).toEqual({})
    expect(k.syncs[1]).toMatchObject({ legalmail: true, received: ['c1', 'c2', 'c3'], segments: [] })
    expect(k.syncs[1].info.legalmail).toMatchObject({ state: 'OK', balance: 42.5, certificates: [{ id: 7, name: 'ADVOGADA FICTÍCIA' }] })
    expect(k.syncs[1].info.notice).toMatch(/TJSP:eproc/)
  })
})

describe('busca automática', () => {
  it('MNI: baixa, envia e informa; não usa o Legalmail', async () => {
    const { k, autos } = cenario({ mni: { 'TJRJ:eproc': senha } }, { criarLegalmail: () => { throw new Error('não podia') } })
    k.buscas = [{}]
    expect(await autos.passo()).toBe(true)
    expect(k.enviados.map((f) => f.filename)).toEqual([`AUTOS ${TJRJ.formatado}.pdf`])
    expect(k.fins[0]).toMatchObject({ ok: true, source: 'MNI (TJRJ eproc)', pieces: 1, pages: 3, cost: 0 })
    expect(k.cofre.mni['TJRJ:eproc'].ok_em).toBeTruthy()
    expect(await autos.passo()).toBe(false)
  })

  it('o envio que cai é refeito com caminhos novos, sem baixar de novo', async () => {
    const { k, autos } = cenario({ mni: { 'TJRJ:eproc': senha } })
    k.buscas = [{}]; k.falharEnvios = 1
    await autos.passo()
    expect([k.preparos, k.fins[0].ok]).toEqual([2, true])
  })

  it('tribunal fora do ar pede para repetir; sem acesso ou senha recusada, não', async () => {
    for (const [codigo, retry] of [['INDISPONIVEL', true], ['SEM_ACESSO', false], ['CREDENCIAL_RECUSADA', false]] as const) {
      const { k, autos } = cenario({ mni: { 'TJRJ:eproc': senha } }, { mni: mni({ listar: recusa(codigo) }) })
      k.buscas = [{}]
      await autos.passo()
      // O PJe do mesmo tribunal está sem senha: o motivo leva os dois.
      expect(k.fins[0]).toMatchObject({ ok: false, retry })
      expect((k.fins[0] as { message: string }).message).toContain(`motivo ${codigo}`)
      expect(!!k.cofre.mni['TJRJ:eproc'].recusada_em).toBe(codigo === 'CREDENCIAL_RECUSADA')
    }
  })

  it('a busca foi para outro computador: não entrega nada', async () => {
    const { k, autos } = cenario({ mni: { 'TJRJ:eproc': senha } }, {
      batimentoMs: 5, mni: mni({ listar: async () => { await new Promise((r) => setTimeout(r, 60)); return mni({}).listar({} as never, senha, TJRJ) } }),
    })
    ;(autos as any).o.api.autosBatimento = async () => { throw new ErroApi(403, 'FORBIDDEN', 'outro computador') }
    k.buscas = [{}]
    await autos.passo()
    expect([k.fins, k.preparos]).toEqual([[], 0])
  })
})

describe('Legalmail pela API, sem agente', () => {
  const inicial = { legalmail: { chave: 'k', limite_reais: 5 } }
  it('primeira olhada pede a importação e a atualização; as seguintes só conferem se parou de chegar peça', async () => {
    const ops: any[] = []
    const { k, autos } = cenario(inicial, { criarLegalmail: legalmail(async (_c, op) => {
      ops.push(op)
      if (op.anterior !== 30) throw new ErroAutos('AGUARDE', 'ainda', op.anterior === undefined ? undefined : 30)
      return { pdfs: [await pdf(2)], pecas: 30, custo: 0.601, atualizadoEm: null }
    }) })
    k.buscas = [null, -1, 30].map((last_pieces) => ({ mode: 'LEGALMAIL' as const, cnj: TJBA.digitos, last_pieces }))
    await autos.passo(); await autos.passo(); await autos.passo()
    expect(ops.map((o) => [o.importar, o.atualizar, o.anterior])).toEqual([[true, true, undefined], [false, false, -1], [false, false, 30]])
    expect(k.fins.map((f) => (f.ok ? f.cost : [f.code, f.pieces]))).toEqual([['AGUARDE', undefined], ['AGUARDE', 30], 0.6])
  })

  it('se já pagou e falhou, não repete sozinho', async () => {
    const { k, autos } = cenario(inicial, { criarLegalmail: legalmail(async () => ({ pdfs: [await pdf()], pecas: 1, custo: 0.02, atualizadoEm: null })) })
    k.falharEnvios = 99; k.buscas = [{ mode: 'LEGALMAIL' }]
    await autos.passo()
    expect(k.fins[0]).toMatchObject({ ok: false, code: 'INDISPONIVEL', retry: false })
  })
})

describe('autos grandes', () => {
  it('divide em partes que cabem, sem perder página', async () => {
    const pecas = await Promise.all([1, 2, 3].map(async (i) => ({ titulo: `Peça ${i}`, dataHora: '', mimetype: 'application/pdf', conteudo: await pdf(4, 20_000) })))
    const { partes, paginas } = await unirEmPartes(pecas, undefined, 60_000)
    expect(paginas).toBe(12)
    expect(partes.length).toBeGreaterThan(3)
    for (const p of partes) expect(p.length).toBeLessThanOrEqual(60_000)
    const total = await Promise.all(partes.map(async (p) => (await PDFDocument.load(p)).getPageCount()))
    expect(total.reduce((a, b) => a + b)).toBe(12)
  })
  it('gravação de audiência vira uma folha de aviso; planilha não vira autos pela metade', async () => {
    const peca = (mimetype: string) => ({ titulo: 'Audiência “AIJ”', dataHora: '', mimetype, conteudo: Buffer.from('xx') })
    expect((await unirEmPartes([peca('video/mp4')])).paginas).toBe(1)
    await expect(unirEmPartes([peca('application/vnd.ms-excel')])).rejects.toMatchObject({ codigo: 'PDF' })
  })
})
