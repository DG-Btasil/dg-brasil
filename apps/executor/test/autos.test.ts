import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lerCnj, type Cnj } from '../src/autos/cnj.js'
import { abrirCofre, dpapi, type Credenciais, type Dpapi } from '../src/autos/credenciais.js'
import { Legalmail } from '../src/autos/legalmail.js'

/** Número fictício com dígito verificador certo. */
function ficticio(seq: string, jtr: string): Cnj {
  const base = `${seq}2024${jtr}0001`
  const dv = String(98n - (BigInt(base) * 100n) % 97n).padStart(2, '0')
  return lerCnj(`${seq}${dv}2024${jtr}0001`)!
}
const TJRJ = ficticio('0000001', '819')
const TJBA = ficticio('0000001', '805')

async function pdf(paginas = 1): Promise<Buffer> {
  const d = await PDFDocument.create()
  for (let i = 0; i < paginas; i++) d.addPage([200, 200])
  return Buffer.from(await d.save())
}
let pasta: string
beforeEach(async () => { pasta = await realpath(await mkdtemp(join(tmpdir(), 'dg-autos-teste-'))) })
afterEach(async () => { await rm(pasta, { recursive: true, force: true }) })

describe('número CNJ', () => {
  it('confere o dígito verificador e aceita com ou sem máscara', () => {
    expect(lerCnj(TJRJ.formatado)).toEqual(TJRJ)
    expect(TJRJ.segmento).toBe('8.19')
    const errado = `${TJRJ.digitos.slice(0, 7)}${String((Number(TJRJ.digitos.slice(7, 9)) + 1) % 97).padStart(2, '0')}${TJRJ.digitos.slice(9)}`
    expect(lerCnj(errado)).toBeNull()
    expect(lerCnj('123')).toBeNull()
  })
})

it('o código não conhece nenhuma rota que protocole, dê ciência ou exclua', async () => {
  const dir = new URL('../src/autos/', import.meta.url)
  for (const f of await readdir(dir)) {
    const t = await readFile(new URL(f, dir), 'utf8')
    expect(t, f).not.toMatch(/consultarTeorComunicacao|consultarAvisosPendentes|entregarManifestacaoProcessual|confirmarRecebimento|\/send\b|pleading|complaint/)
  }
})

describe('Legalmail', () => {
  /** Servidor de mentira: rota → resposta. Registra o que foi chamado. */
  function falso(rotas: Record<string, (url: string, init?: RequestInit) => [number, unknown]>, arquivo: Buffer) {
    const chamadas: Array<{ rota: string; auth: string | null }> = []
    const f = (async (u: string | URL | Request, init?: RequestInit) => {
      const url = String(u)
      const rota = `${init?.method ?? 'GET'} ${url.replace('https://api.legalmail.com.br/api/v1/', '').split('?')[0]}`
      chamadas.push({ rota, auth: new Headers(init?.headers).get('authorization') })
      if (url.startsWith('https://s3.exemplo/')) return new Response(new Uint8Array(arquivo))
      const r = rotas[rota]
      if (!r) throw new Error(`rota não prevista: ${rota}`)
      const [status, corpo] = r(url, init)
      return new Response(JSON.stringify(corpo), { status })
    }) as typeof fetch
    return { f, chamadas }
  }
  const achado = { 'GET lawsuit/detail': () => [200, [{ idprocessos: 5, numero_processo: TJBA.formatado }]] as [number, unknown] }
  const peca = (id: number, em: string) => ({ idmovimentacoes: id, tipo: 'principal', data_movimentacao: em.slice(0, 10), baixado_em: em })
  const novo = (f: typeof fetch, limiteReais = 5) => new Legalmail({ chave: 'segredo', limiteReais, fetchFn: f, esperar: async () => undefined, consultas: 3 })
  const op = { importar: false, atualizar: false }

  it('pede o PDF completo, espera ficar pronto e não manda a chave para a Amazon', async () => {
    let n = 0
    const { f, chamadas } = falso({
      ...achado,
      'GET lawsuit/case-files': () => [200, [peca(1, '2026-12-01 10:00:00'), { tipo: 'movimentacao', idmovimentacoes: 2 }]],
      'GET lawsuit/case-files/download/status': () => (n++ < 2 ? [n === 1 ? 404 : 200, { job_status: 'PENDING', output_url: null }] : [200, { output_url: 'https://s3.exemplo/a.pdf', last_merge_at: '2026-12-14 10:00:00' }]),
      'POST lawsuit/case-files/download/request': () => [200, { job_id: 'm1', autos: 1, custo: 0.02 }],
    }, await pdf())
    expect(await novo(f).baixar(TJBA, op)).toMatchObject({ pecas: 1, custo: 0.02, atualizadoEm: '2026-12-01 10:00:00' })
    expect(chamadas.filter((c) => c.rota.includes('s3.exemplo')).map((c) => c.auth)).toEqual([null])
    expect(chamadas[0].auth).toBe('Bearer segredo')
  })
  it('com PDF já gerado, baixa e cobra só a peça nova', async () => {
    const { f, chamadas } = falso({
      ...achado,
      'GET lawsuit/case-files': () => [200, [peca(1, '2026-12-01 10:00:00'), peca(2, '2026-12-13 10:00:00')]],
      'GET lawsuit/case-files/download/status': () => [200, { output_url: 'https://s3.exemplo/a.pdf', last_merge_at: '2026-12-10 10:00:00' }],
      'GET lawsuit/docket-entry/url': (u) => [200, { s3_url: `https://s3.exemplo/${new URL(u).searchParams.get('idmovimentacoes')}.pdf` }],
    }, await pdf())
    const r = await novo(f).baixar(TJBA, op)
    expect(r.pdfs).toHaveLength(2)
    expect(r.custo).toBeCloseTo(0.02)
    expect(chamadas.some((c) => c.rota.startsWith('POST'))).toBe(false)
  })
  it('acima do limite de gasto, não pede nada', async () => {
    const { f, chamadas } = falso({
      ...achado,
      'GET lawsuit/case-files': () => [200, Array.from({ length: 300 }, (_, i) => peca(i + 1, '2026-12-01 10:00:00'))],
      'GET lawsuit/case-files/download/status': () => [404, {}],
    }, await pdf())
    await expect(novo(f).baixar(TJBA, op)).rejects.toMatchObject({ codigo: 'ACIMA_DO_LIMITE' })
    expect(chamadas.some((c) => c.rota.startsWith('POST'))).toBe(false)
  })
  it('processo que não está lá: sem autorização, não importa nem gasta', async () => {
    const { f, chamadas } = falso({ 'GET lawsuit/detail': () => [404, { error: 'Processo não encontrado' }], 'GET uploads/status': () => [200, { pedidos: [] }] }, await pdf())
    await expect(novo(f).baixar(TJBA, op)).rejects.toMatchObject({ codigo: 'FORA_DO_LEGALMAIL' })
    expect(chamadas.some((c) => c.rota.startsWith('POST'))).toBe(false)
  })
  it('já atualizado nos últimos 3 dias não é excesso de chamadas: segue com o pedido que já existe; falta de credencial diz o motivo', async () => {
    const com = (status: number, corpo: unknown) => novo(falso({ ...achado, 'POST lawsuit/case-files/update': () => [status, corpo] }, Buffer.alloc(0)).f).baixar(TJBA, { importar: true, atualizar: true })
    await expect(com(429, { error: 'Este processo já teve atualização solicitada nos últimos 3 dias.' })).rejects.toMatchObject({ codigo: 'AGUARDE' })
    await expect(com(409, { error: 'Atualização de autos em andamento.' })).rejects.toMatchObject({ codigo: 'AGUARDE' })
    await expect(com(422, { status: 'error', message: 'Falta credencial.' })).rejects.toMatchObject({ codigo: 'FORA_DO_LEGALMAIL', message: expect.stringContaining('Falta credencial') })
  })
  it('depois de pedir, espera o Legalmail terminar (não baixa as peças antigas) e mostra o motivo se ele não conseguir', async () => {
    const com = (status: string, motivo_falha: string | null = null) => {
      const { f, chamadas } = falso({
        ...achado,
        'GET uploads/status': () => [200, { pedidos: [{ status, motivo_falha, fonte_pedido: 'atualizacao_autos' }, { status: 'Importado com sucesso' }] }],
        'GET lawsuit/case-files': () => [200, [peca(1, '2026-12-01 10:00:00')]],
        'GET lawsuit/case-files/download/status': () => [200, { output_url: 'https://s3.exemplo/a.pdf', last_merge_at: '2026-12-02 10:00:00' }],
      }, pronto)
      // 1 peça agora, 1 na última olhada: só a contagem diria que está pronto.
      return { r: novo(f).baixar(TJBA, { ...op, anterior: status.startsWith('Importado') ? -1 : 1 }), chamadas }
    }
    const pronto = await pdf()
    const fila = com('Em fila')
    await expect(fila.r).rejects.toMatchObject({ codigo: 'AGUARDE' })
    expect(fila.chamadas.some((c) => c.rota === 'GET lawsuit/case-files')).toBe(false)
    await expect(com('Concluído sem autos', 'usuário ou senha inválidos').r).rejects.toMatchObject({ codigo: 'FORA_DO_LEGALMAIL', message: expect.stringContaining('usuário ou senha inválidos') })
    expect((await com('Importado com sucesso').r).pecas).toBe(1)
  })
  it('excesso de chamadas: para na hora e só volta depois do tempo que eles mandam', async () => {
    const pausa = { ate: 0 }
    const { f, chamadas } = falso({ 'GET lawsuit/detail': () => [429, { error: 'Prática de polling detectada', retry_after_seconds: 1800 }] }, Buffer.alloc(0))
    const l = () => new Legalmail({ chave: 'segredo', limiteReais: 5, fetchFn: f, esperar: async () => undefined, pausa })
    for (let i = 0; i < 2; i++) await expect(l().baixar(TJBA, op)).rejects.toMatchObject({ codigo: 'LIMITE_DE_CHAMADAS' })
    expect(chamadas).toHaveLength(1)
    expect(pausa.ate - Date.now()).toBeGreaterThan(1_700_000)
  })
  it('importação em andamento não é pedida outra vez; recusa dentro de um 200 é erro', async () => {
    const a = falso({ 'GET lawsuit/detail': () => [404, {}], 'GET uploads/status': () => [200, { pedidos: [{ status: 'Em fila' }] }] }, await pdf())
    await expect(novo(a.f).baixar(TJBA, { importar: true, atualizar: false })).rejects.toMatchObject({ codigo: 'AGUARDE' })
    expect(a.chamadas.some((c) => c.rota.startsWith('POST'))).toBe(false)

    const b = falso({
      'GET lawsuit/detail': () => [404, {}], 'GET uploads/status': () => [200, { pedidos: [] }],
      'GET uploads/allowed-systems': () => [200, { tribunal: 'TJBA', sistemas_permitidos: [{ value: 'pje' }, { value: 'projudi' }] }],
      'POST https://api-publica.datajud.cnj.jus.br/api_publica_tjba/_search': () => [200, { hits: { hits: [{ _source: { classe: { nome: 'Procedimento Comum Cível' }, sistema: { nome: 'Pje' }, grau: 'G1' } }] } }],
      'GET uploads/classes': () => [200, [{ id: 8, nome: 'Procedimento Comum Cível' }]],
      'GET workspace/certificates': () => [200, [{ idcertificados: 3 }]],
      'POST uploads/request': (_u, init) => {
        expect(JSON.parse(String(init!.body)).pedidos[0]).toMatchObject({ tribunal: 'TJBA', sistema: 'pje', classe_id: '8', certificado_id: 3 })
        return [200, { resultados: [{ status: 'error', message: 'Falta credencial.' }] }]
      },
    }, await pdf())
    await expect(novo(b.f).baixar(TJBA, { importar: true, atualizar: false })).rejects.toMatchObject({ codigo: 'FORA_DO_LEGALMAIL' })
  })
})

describe('credenciais', () => {
  it.runIf(process.platform === 'win32')('vão criptografadas para o disco e voltam iguais (DPAPI de verdade)', async () => {
    const arquivo = join(pasta, 'autos.dat')
    const c: Credenciais = { chave_privada: 'privada', legalmail: { chave: 'chave-x çã&"$' } }
    await abrirCofre(arquivo, dpapi).gravar(c)
    const cru = (await readFile(arquivo)).toString('latin1')
    expect(cru).not.toMatch(/privada|chave-x/)
    expect(await abrirCofre(arquivo, dpapi).ler()).toEqual(c)
  }, 60_000)
  it('sem arquivo, começa vazio', async () => {
    expect(await abrirCofre(join(pasta, 'nao-existe.dat')).ler()).toEqual({})
  })
  it('cofre da 1.5.0: as senhas de tribunal somem do disco na primeira leitura; o token fica', async () => {
    const arquivo = join(pasta, 'autos.dat')
    const aberto: Dpapi = async (_acao, dados) => dados
    await writeFile(arquivo, JSON.stringify({ chave_privada: 'p', mni: { 'TJRJ:eproc': { usuario: 'u', senha: 'SEGREDO' } }, legalmail: { chave: 'k', limite_reais: 5 } }))
    expect(await abrirCofre(arquivo, aberto).ler()).toEqual({ chave_privada: 'p', legalmail: { chave: 'k' } })
    expect(await readFile(arquivo, 'utf8')).not.toMatch(/SEGREDO|mni/)
  })
})
