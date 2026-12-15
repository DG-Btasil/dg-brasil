import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baixarAutos, ErroCascata, type DependenciasCascata } from '../src/autos/cascata.js'
import { abrirCofre, dpapi, type Cofre, type Credenciais } from '../src/autos/credenciais.js'
import { ErroAutos } from '../src/autos/erros.js'
import { Legalmail } from '../src/autos/legalmail.js'
import { criarClienteMni, envelope, erroDoTribunal, lerResposta, senhaParaEnvio, type ClienteMni } from '../src/autos/mni.js'
import { unirPecas } from '../src/autos/pdf.js'
import { lerCnj, todosOsPontos, type Cnj } from '../src/autos/tribunais.js'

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
const resposta = (miolo: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns4:consultarProcessoResposta xmlns:ns2="http://www.cnj.jus.br/intercomunicacao-2.2.2" xmlns:ns3="http://www.cnj.jus.br/tipos-servico-intercomunicacao-2.2.2" xmlns:ns4="http://www.cnj.jus.br/servico-intercomunicacao-2.2.2/">${miolo}</ns4:consultarProcessoResposta></soap:Body></soap:Envelope>`

function cofreDe(c: Partial<Credenciais>): Cofre & { atual: Credenciais; gravacoes: number } {
  const k = { atual: { mni: {}, ...c } as Credenciais, gravacoes: 0, ler: async () => structuredClone(k.atual), gravar: async (n: Credenciais) => { k.atual = n; k.gravacoes++ } }
  return k
}

let pasta: string
beforeEach(async () => { pasta = await realpath(await mkdtemp(join(tmpdir(), 'dg-autos-teste-'))) })
afterEach(async () => { await rm(pasta, { recursive: true, force: true }) })

describe('número CNJ e tribunais', () => {
  it('confere o dígito verificador e aceita com ou sem máscara', () => {
    expect(lerCnj(TJRJ.formatado)).toEqual(TJRJ)
    expect(TJRJ.segmento).toBe('8.19')
    const errado = `${TJRJ.digitos.slice(0, 7)}${String((Number(TJRJ.digitos.slice(7, 9)) + 1) % 97).padStart(2, '0')}${TJRJ.digitos.slice(9)}`
    expect(lerCnj(errado)).toBeNull()
    expect(lerCnj('123')).toBeNull()
  })
  it('só há endereço https (a senha vai na mensagem)', () => {
    for (const p of todosOsPontos()) expect(p.url).toMatch(/^https:\/\/[a-z0-9.-]+\.jus\.br\//)
  })
})

describe('MNI', () => {
  it('o código não conhece nenhuma operação que dê ciência ou protocole', async () => {
    const dir = new URL('../src/autos/', import.meta.url)
    for (const f of await readdir(dir)) {
      const t = await readFile(new URL(f, dir), 'utf8')
      expect(t, f).not.toMatch(/consultarTeorComunicacao|consultarAvisosPendentes|entregarManifestacaoProcessual|confirmarRecebimento|\/send\b|pleading|complaint/)
    }
  })
  it('monta o pedido na ordem do esquema e escapa a senha', () => {
    const e = envelope({ usuario: '1', senha: 'a<b&"c' }, TJRJ, ['10', '11'])
    expect(e).toContain('<tip:senhaConsultante>a&lt;b&amp;&quot;c</tip:senhaConsultante>')
    const ordem = [...e.matchAll(/<tip:(\w+)>/g)].map((m) => m[1])
    expect(ordem).toEqual(['idConsultante', 'senhaConsultante', 'numeroProcesso', 'movimentos', 'incluirCabecalho', 'incluirDocumentos', 'documento', 'documento'])
  })
  it('SHA-256 com a data de Brasília, quando o eproc pede', () => {
    const c = { usuario: '1', senha: 'x', modo: 'sha256-data' as const }
    expect(senhaParaEnvio(c)).toMatch(/^[0-9a-f]{64}$/)
    // 01:00 UTC ainda é o dia anterior em Brasília.
    expect(senhaParaEnvio(c, new Date('2026-12-15T01:00:00Z'))).toBe(senhaParaEnvio(c, new Date('2026-12-14T15:00:00Z')))
  })
  it('classifica as recusas reais dos tribunais e não repete o CPF', () => {
    for (const m of ['Erro ao realizar login via MNI. Este usuário não está ativo.', 'Erro ao realizar login via MNI. exception invoking: loginFailed', '->Falha na autenticação do usuário 00000000000 [Senha ou usuário Inválidos ]']) {
      const e = erroDoTribunal(m)
      expect(e.codigo).toBe('CREDENCIAL_RECUSADA')
      expect(e.message).not.toContain('00000000000')
    }
    expect(erroDoTribunal('Usuário sem permissão de acesso ao processo').codigo).toBe('SEM_ACESSO')
    expect(erroDoTribunal('Processo não encontrado').codigo).toBe('SEM_ACESSO')
  })
  it('lê a resposta MTOM byte a byte, inclusive quebra de linha no fim do arquivo', () => {
    const binario = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0x0d, 0x0a])
    const x = resposta('<ns3:sucesso>true</ns3:sucesso><ns3:mensagem>ok</ns3:mensagem><ns3:processo><ns2:documento idDocumento="7" descricao="Sentença" mimetype="application/pdf" dataHora="20260102"><ns2:conteudo><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:abc-1@cxf.apache.org"/></ns2:conteudo></ns2:documento></ns3:processo>')
    const corpo = Buffer.concat([
      Buffer.from(`\r\n--uuid:1\r\nContent-Type: application/xop+xml\r\nContent-ID: <root.message@cxf.apache.org>\r\n\r\n${x}\r\n--uuid:1\r\nContent-Type: application/pdf\r\nContent-ID: <abc-1@cxf.apache.org>\r\n\r\n`),
      binario, Buffer.from('\r\n--uuid:1--'),
    ])
    const [p] = lerResposta(corpo, 'multipart/related; type="application/xop+xml"; boundary="uuid:1"; start="<root.message@cxf.apache.org>"')
    expect(p).toMatchObject({ id: '7', titulo: 'Sentença' })
    expect(p.conteudo!.equals(binario)).toBe(true)
  })
  it('lista em ordem de data, com os anexos logo depois do documento', () => {
    const x = resposta('<ns3:sucesso>true</ns3:sucesso><ns3:processo><ns2:documento idDocumento="3" dataHora="20260301" tipoDocumento="z"/><ns2:documento idDocumento="1" dataHora="20260101" tipoDocumento="z"><ns2:documentoVinculado idDocumento="2" dataHora="20260101" tipoDocumento="z"/></ns2:documento></ns3:processo>')
    expect(lerResposta(Buffer.from(x), 'text/xml').map((p) => p.id)).toEqual(['1', '2', '3'])
  })
  it('página de bloqueio não vira "sem peças"', async () => {
    expect(() => lerResposta(Buffer.from('<html><body>Request blocked</body></html>'), 'text/html')).toThrow(ErroAutos)
    const c = criarClienteMni((async () => new Response('x', { status: 403 })) as typeof fetch)
    await expect(c.listar(todosOsPontos()[0], { usuario: '1', senha: 's' }, TJRJ)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
  })
})

describe('união das peças', () => {
  it('junta PDF e HTML, com índice; o que não vira PDF é avisado', async () => {
    const u = await unirPecas([
      { titulo: 'Inicial', dataHora: '20260101', mimetype: 'application/pdf', conteudo: await pdf(3) },
      { titulo: 'Despacho', dataHora: '20260102', mimetype: 'text/html', conteudo: Buffer.from('<p>Cite-se</p>') },
      { titulo: 'Planilha', dataHora: '20260103', mimetype: 'application/vnd.ms-excel', conteudo: Buffer.from('ID3xxxx') },
    ], async (_h, saida) => { await writeFile(saida, await pdf(1)) })
    expect(u.paginas).toBe(4)
    expect(u.indice[1]).toContain('p. 4-4')
    expect(u.falhas).toEqual(['Planilha'])
  })
})

describe('cascata', () => {
  const mniCom = (o: Partial<ClienteMni> & { chamadas?: string[] }): ClienteMni => ({
    listar: async (p) => { o.chamadas?.push(`listar ${p.id}`); return [{ id: '1', titulo: 'Inicial', dataHora: '20260101', mimetype: 'application/pdf' }] },
    baixar: async (_p, _c, _n, ids) => Promise.all(ids.map(async (id) => ({ id, titulo: 'Inicial', dataHora: '', mimetype: 'application/pdf', conteudo: await pdf(2) }))),
    ...o,
  })
  const senha = { usuario: '1', senha: 's' }
  const op = { legalmail: false, importar: false, atualizar: false }
  const proibido: DependenciasCascata['criarLegalmail'] = () => { throw new Error('não podia chamar o Legalmail') }

  it('MNI entrega: grava AUTOS <CNJ>.pdf e não gasta nada', async () => {
    const r = await baixarAutos(TJRJ, { ...op, legalmail: true, pasta }, { cofre: cofreDe({ mni: { 'TJRJ:eproc': senha } }), mni: mniCom({}), criarLegalmail: proibido })
    expect(r).toMatchObject({ fonte: 'MNI TJRJ (eproc)', paginas: 2, custo: 0 })
    expect(await readdir(pasta)).toEqual([`AUTOS ${TJRJ.formatado}.pdf`])
  })
  it('processo fora do eproc: tenta o PJe do mesmo tribunal', async () => {
    const chamadas: string[] = []
    const mni = mniCom({ listar: async (p) => {
      chamadas.push(p.id)
      if (p.sistema === 'eproc') throw new ErroAutos('SEM_ACESSO', 'não está aqui')
      return [{ id: '1', titulo: 'Inicial', dataHora: '', mimetype: 'application/pdf' }]
    } })
    const r = await baixarAutos(TJRJ, { ...op, pasta }, { cofre: cofreDe({ mni: { 'TJRJ:eproc': senha, 'TJRJ:pje': senha } }), mni })
    expect(chamadas).toEqual(['TJRJ:eproc', 'TJRJ:pje'])
    expect(r.fonte).toBe('MNI TJRJ (pje)')
  })
  it('senha recusada não é tentada de novo (insistir bloqueia a conta)', async () => {
    let vezes = 0
    const cofre = cofreDe({ mni: { 'TJRJ:eproc': senha } })
    const mni = mniCom({ listar: async () => { vezes++; throw new ErroAutos('CREDENCIAL_RECUSADA', 'recusada') } })
    for (let i = 0; i < 2; i++) await expect(baixarAutos(TJRJ, { ...op, pasta }, { cofre, mni })).rejects.toBeInstanceOf(ErroCascata)
    expect(vezes).toBe(1)
    expect(cofre.atual.mni['TJRJ:eproc'].recusada_em).toBeTruthy()
  })
  it('peça faltando não vira autos: nada é gravado e o Legalmail só entra se autorizado', async () => {
    const mni = mniCom({ baixar: async () => [] })
    const cofre = cofreDe({ mni: { 'TJRJ:eproc': senha }, legalmail: { chave: 'k', limite_reais: 5 } })
    const e = await baixarAutos(TJRJ, { ...op, pasta }, { cofre, mni, criarLegalmail: proibido }).catch((x) => x)
    expect(e.tentativas[0].codigo).toBe('INCOMPLETO')
    expect(await readdir(pasta)).toEqual([])
    const r = await baixarAutos(TJRJ, { ...op, legalmail: true, pasta }, {
      cofre, mni, criarLegalmail: () => ({ baixar: async () => ({ pdfs: [await pdf(5)], pecas: 9, custo: 0.18, atualizadoEm: '2026-12-01' }) }),
    })
    expect(r).toMatchObject({ fonte: 'Legalmail', paginas: 5, custo: 0.18 })
    expect(r.tentativas[0].codigo).toBe('INCOMPLETO')
  })
  it('tribunal sem MNI vai direto ao Legalmail', async () => {
    const chamadas: string[] = []
    const r = await baixarAutos(TJBA, { ...op, legalmail: true, pasta }, {
      cofre: cofreDe({ legalmail: { chave: 'k', limite_reais: 5 } }), mni: mniCom({ chamadas }),
      criarLegalmail: () => ({ baixar: async () => ({ pdfs: [await pdf()], pecas: 1, custo: 0, atualizadoEm: null }) }),
    })
    expect(chamadas).toEqual([])
    expect(r.tentativas[0].codigo).toBe('SEM_MNI')
  })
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
  it('processo que não está lá: sem --importar, não importa nem gasta', async () => {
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
    const c: Credenciais = { mni: { 'TJRJ:eproc': { usuario: '123', senha: 'çã&"$senha', modo: 'direta' } }, legalmail: { chave: 'chave-x', limite_reais: 5 } }
    await abrirCofre(arquivo, dpapi).gravar(c)
    const cru = (await readFile(arquivo)).toString('latin1')
    expect(cru).not.toMatch(/senha|chave-x|TJRJ/)
    expect(await abrirCofre(arquivo, dpapi).ler()).toEqual(c)
  }, 60_000)
  it('sem arquivo, começa vazio', async () => {
    expect(await abrirCofre(join(pasta, 'nao-existe.dat')).ler()).toEqual({ mni: {} })
  })
})
