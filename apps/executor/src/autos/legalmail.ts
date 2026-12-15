import { ErroAutos } from './erros.js'
import type { Cnj } from './tribunais.js'

/**
 * Legalmail (API pública, https://app.legalmail.com.br/api/docs): a segunda
 * opção da cascata, paga com os créditos da assinatura do escritório.
 *
 * Só as rotas de LEITURA e de AUTOS estão aqui. Protocolo, exclusão,
 * arquivamento e qualquer outra rota de escrita ficam de fora de propósito: a
 * chave vale para o escritório inteiro e não existe ambiente de teste.
 *
 * Preços de tabela (12/2026): consulta R$ 0,05; importação R$ 0,25 a 1,00;
 * atualização R$ 0,15; download R$ 0,02 por peça. Consulta repetida em 24 h e
 * resposta de erro não são cobradas.
 *
 * O 429 tem dois sentidos na API deles: "muitas chamadas" (insistir bloqueia o
 * escritório inteiro por até 7 dias) e "já pedido nos últimos 3 dias".
 */

export const LEGALMAIL_URL = 'https://api.legalmail.com.br'
export const PRECO_POR_PECA = 0.02
const DATAJUD_CHAVE = 'cDZHYzlZa0JadVREZDJCendQbXY6SkJlTzNjLV9TRENyQk1RdnFKZGRQdw=='

export interface OpcoesLegalmail {
  chave: string
  /** Certificado usado para importar. Sem ele, só se houver um único no escritório. */
  certificadoId?: number
  /** Teto por processo, em reais. Acima disso não baixa. */
  limiteReais: number
  fetchFn?: typeof fetch
  esperar?: (ms: number) => Promise<void>
  /** Quantas vezes pergunta se o PDF ficou pronto (a cada 15 s). */
  consultas?: number
  /** Até quando o Legalmail mandou parar de chamar. Compartilhado entre as buscas do mesmo computador. */
  pausa?: { ate: number }
}

export interface AutosLegalmail {
  pdfs: Buffer[]
  /** Dia em que o Legalmail buscou a peça mais nova: até onde estes autos vão. */
  atualizadoEm: string | null
  pecas: number
  custo: number
}

type No = Record<string, unknown>
const no = (v: unknown): No => (v && typeof v === 'object' && !Array.isArray(v) ? v as No : {})
const lista = (v: unknown): No[] => (Array.isArray(v) ? v.map(no) : [])
const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const reais = (n: number) => n.toFixed(2).replace('.', ',')
const igual = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** Situação de um pedido de importação ou de atualização, pelo nome que a API devolve. */
const falhou = (p: No) => /falha|erro|excedid|excedente|sem autos/.test(igual(p.status))
const andando = (p: No) => !falhou(p) && /fila|aguardando|andamento|process/.test(igual(p.status)) && !/importado/.test(igual(p.status))

export class Legalmail {
  private readonly f: typeof fetch
  private readonly pausa: { ate: number }
  private readonly esperar: (ms: number) => Promise<void>

  constructor(private readonly o: OpcoesLegalmail) {
    this.f = o.fetchFn ?? fetch
    this.esperar = o.esperar ?? dormir
    this.pausa = o.pausa ?? { ate: 0 }
  }

  private async pedir(metodo: 'GET' | 'POST', rota: string, corpo?: unknown): Promise<{ status: number; corpo: unknown }> {
    const muitas = 'O Legalmail pediu para esperar (muitas chamadas). O DG Brasil tenta mais tarde: insistir bloqueia o escritório.'
    if (Date.now() < this.pausa.ate) throw new ErroAutos('LIMITE_DE_CHAMADAS', muitas)
    let r: Response
    try {
      r = await this.f(`${LEGALMAIL_URL}/api/v1/${rota}`, {
        method: metodo, redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { authorization: `Bearer ${this.o.chave}`, accept: 'application/json', ...(corpo ? { 'content-type': 'application/json' } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined,
      })
    } catch {
      // Um POST pode ter sido aceito (e cobrado) antes da queda: nunca repete sozinho.
      throw new ErroAutos('INDISPONIVEL', 'O Legalmail não respondeu.')
    }
    const t = await r.text()
    let json: unknown = null
    try { json = t ? JSON.parse(t) : null } catch { json = null }
    const erro = String(no(json).error ?? '')
    if (r.status === 401 || /api key/i.test(erro)) throw new ErroAutos('CREDENCIAL_RECUSADA', 'O Legalmail recusou a chave da API.')
    if (r.status === 402) throw new ErroAutos('SEM_SALDO', 'O Legalmail está sem créditos para esta consulta.')
    // "Já pedido nos últimos 3 dias" também é 429 e é tratado por quem chamou; sem essa explicação, é excesso de chamadas.
    const segundos = Number(no(json).retry_after_seconds ?? r.headers.get('retry-after'))
    if (r.status === 429 && (!erro || segundos > 0 || /rate limit|polling/i.test(erro))) {
      this.pausa.ate = Date.now() + Math.max(segundos || 0, 600) * 1000
      throw new ErroAutos('LIMITE_DE_CHAMADAS', muitas)
    }
    if (r.status >= 500) throw new ErroAutos('INDISPONIVEL', `O Legalmail respondeu com erro (${r.status}).`)
    return { status: r.status, corpo: json }
  }

  /** Saldo de créditos. Consulta grátis: serve para testar a chave. */
  async saldo(): Promise<number | null> {
    const v = Number(no((await this.pedir('GET', 'balance')).corpo).saldo_disponivel)
    return Number.isFinite(v) ? v : null
  }

  async certificados(): Promise<Array<{ id: number; titular: string; vencimento: string }>> {
    return lista((await this.pedir('GET', 'workspace/certificates')).corpo)
      .map((c) => ({ id: Number(c.idcertificados), titular: String(c.advogado_nome ?? ''), vencimento: String(c.vencimento ?? '') }))
  }

  /** Um número pode ter mais de um registro (1º grau, recurso): vêm todos. */
  private async localizar(cnj: Cnj): Promise<number[]> {
    const r = await this.pedir('GET', `lawsuit/detail?numero_processo=${encodeURIComponent(cnj.formatado)}`)
    return [...new Set(lista(r.corpo)
      .filter((p) => String(p.numero_processo ?? '').replace(/\D/g, '') === cnj.digitos)
      .map((p) => Number(p.idprocessos)).filter((n) => Number.isInteger(n) && n > 0))]
  }

  /** `anterior`: peças da última olhada. Só baixa quando o número para de subir (o Legalmail traz aos poucos). */
  async baixar(cnj: Cnj, op: { importar: boolean; atualizar: boolean; anterior?: number }): Promise<AutosLegalmail> {
    const ids = await this.localizar(cnj)
    if (!ids.length) {
      await this.importar(cnj, op.importar)
      throw new ErroAutos('AGUARDE', 'Importação pedida ao Legalmail. Ele busca no tribunal em segundo plano; repita o comando mais tarde.')
    }
    if (op.atualizar) {
      for (const id of ids) await this.atualizar(id)
      throw new ErroAutos('AGUARDE', 'Atualização pedida ao Legalmail. Repita o comando mais tarde, sem --atualizar.')
    }
    // Enquanto o pedido está na fila deles, as peças que aparecem são as antigas.
    const pedido = op.anterior === undefined ? undefined : await this.ultimoPedido(cnj)
    if (pedido && andando(pedido)) throw new ErroAutos('AGUARDE', 'O Legalmail ainda está buscando os autos no tribunal.')
    if (pedido && falhou(pedido)) throw new ErroAutos('FORA_DO_LEGALMAIL', this.motivo(pedido))

    const registros: Array<{ id: number; pecas: No[]; novo: string }> = []
    for (const id of ids) {
      const r = await this.pedir('GET', `lawsuit/case-files?idprocessos=${id}`)
      if (r.status === 403) throw new ErroAutos('CONFIG', 'O escritório está com a importação de autos desligada no Legalmail.')
      const pecas = lista(r.corpo).filter((a) => a.tipo === 'principal' || a.tipo === 'anexo')
      if (pecas.length) registros.push({ id, pecas, novo: pecas.map((p) => String(p.baixado_em ?? '')).sort().at(-1) ?? '' })
    }
    const total = registros.reduce((n, r) => n + r.pecas.length, 0)
    if (op.anterior !== undefined && (!total || (!pedido && total !== op.anterior))) {
      throw new ErroAutos('AGUARDE', `O Legalmail ainda está trazendo as peças do tribunal (${total} até agora).`, total)
    }
    if (!total) {
      throw new ErroAutos('FORA_DO_LEGALMAIL', 'O processo está no Legalmail, mas sem os autos. Repita com --atualizar para pedir a busca no tribunal.')
    }

    const s: AutosLegalmail = { pdfs: [], pecas: total, custo: 0, atualizadoEm: registros.map((r) => r.novo).sort().at(-1) || null }
    // PDF completo já gerado sai de graça: dele em diante, só as peças novas são
    // baixadas (e cobradas). Também é o que contorna o limite do Legalmail de um
    // PDF completo por processo a cada 3 dias, que não espera prazo nenhum.
    const plano: Array<{ id: number; base: Buffer | null; pecas: No[] }> = []
    for (const r of registros) {
      const pronto = await this.situacao(r.id)
      const base = pronto?.em ? await this.arquivo(pronto.url).catch(() => null) : null
      plano.push({ id: r.id, base, pecas: base ? r.pecas.filter((p) => String(p.baixado_em ?? '') > pronto!.em) : r.pecas })
    }
    const estimado = plano.reduce((n, r) => n + r.pecas.length, 0) * PRECO_POR_PECA
    if (estimado > this.o.limiteReais) {
      throw new ErroAutos('ACIMA_DO_LIMITE', `Baixar estes autos custaria cerca de R$ ${reais(estimado)}, acima do limite de R$ ${reais(this.o.limiteReais)} por processo.`)
    }
    for (const r of plano) {
      if (r.base) s.pdfs.push(r.base, ...await this.avulsas(r.pecas, s))
      else {
        const pedido = await this.pedir('POST', 'lawsuit/case-files/download/request', { idprocessos: r.id })
        if (pedido.status === 429) { s.pdfs.push(...await this.avulsas(r.pecas, s)); continue }
        if (pedido.status !== 200 && pedido.status !== 409) throw new ErroAutos('INDISPONIVEL', `O Legalmail não aceitou o pedido dos autos (${pedido.status}).`)
        s.custo += Number(no(pedido.corpo).custo) || 0
        const job = no(pedido.corpo).job_id
        s.pdfs.push(await this.arquivo(await this.aguardar(r.id, typeof job === 'string' ? job : null)))
      }
    }
    return s
  }

  /** Peças uma a uma, da mais antiga para a mais nova, dentro do ritmo que a API aceita. */
  private async avulsas(pecas: No[], s: AutosLegalmail): Promise<Buffer[]> {
    const saida: Buffer[] = []
    for (const p of [...pecas].sort((a, b) => String(a.data_movimentacao ?? '').localeCompare(String(b.data_movimentacao ?? '')) || Number(a.idmovimentacoes) - Number(b.idmovimentacoes))) {
      // Peça avulsa é cobrada de novo a cada tentativa: se já gastou, a queda encerra (INCOMPLETO não repete sozinho).
      try {
        const r = await this.pedir('GET', `lawsuit/docket-entry/url?idmovimentacoes=${Number(p.idmovimentacoes)}`)
        const url = no(r.corpo).s3_url
        if (r.status !== 200 || typeof url !== 'string') throw new ErroAutos('INCOMPLETO', 'O Legalmail não entregou uma das peças do processo.')
        s.custo += PRECO_POR_PECA
        saida.push(await this.arquivo(url))
      } catch (e) {
        if (!s.custo) throw e
        throw new ErroAutos('INCOMPLETO', `${e instanceof ErroAutos ? e.message : 'Erro ao baixar uma peça.'} Já foram gastos R$ ${reais(s.custo)}.`)
      }
      // Ritmo pedido na documentação: cerca de uma chamada por segundo.
      await this.esperar(1_000)
    }
    return saida
  }

  private async situacao(id: number, job: string | null = null): Promise<{ url: string; em: string } | null> {
    const r = await this.pedir('GET', `lawsuit/case-files/download/status?idprocessos=${id}${job ? `&job_id=${encodeURIComponent(job)}` : ''}`)
    const url = no(r.corpo).output_url
    return r.status === 200 && typeof url === 'string' && url ? { url, em: String(no(r.corpo).last_merge_at ?? '') } : null
  }

  private async aguardar(id: number, job: string | null): Promise<string> {
    for (let i = 0; i < (this.o.consultas ?? 20); i++) {
      await this.esperar(15_000)
      const p = await this.situacao(id, job)
      if (p) return p.url
    }
    throw new ErroAutos('AGUARDE', 'O Legalmail ainda está montando o PDF. Repita o comando daqui a pouco: ele não cobra de novo.')
  }

  /** O link é da Amazon: a chave do Legalmail não vai junto. */
  private async arquivo(url: string): Promise<Buffer> {
    if (!url.startsWith('https://')) throw new ErroAutos('INDISPONIVEL', 'O Legalmail devolveu um link sem https.')
    let b: Buffer
    try {
      const r = await this.f(url, { signal: AbortSignal.timeout(300_000) })
      if (!r.ok) throw new Error(String(r.status))
      b = Buffer.from(await r.arrayBuffer())
    } catch {
      throw new ErroAutos('INDISPONIVEL', 'O PDF do Legalmail ficou pronto, mas o download falhou. Repita o comando: ele não cobra de novo.')
    }
    if (!b.subarray(0, 1024).includes('%PDF-')) throw new ErroAutos('PDF', 'O arquivo do Legalmail não é um PDF.')
    return b
  }

  private async atualizar(id: number): Promise<void> {
    const r = await this.pedir('POST', 'lawsuit/case-files/update', { idprocessos: id })
    // Já há uma em andamento (409) ou houve outra nos últimos 3 dias (429): serve a que já foi pedida.
    if (r.status === 200 || r.status === 409 || r.status === 429) return
    throw new ErroAutos('FORA_DO_LEGALMAIL', `O Legalmail não aceitou atualizar os autos: ${String(no(r.corpo).message ?? no(r.corpo).error ?? r.status).slice(0, 250)}`)
  }

  /** O pedido mais recente deste processo (importação ou atualização), de qualquer origem. */
  private async ultimoPedido(cnj: Cnj): Promise<No | undefined> {
    return lista(no((await this.pedir('GET', `uploads/status?numero=${encodeURIComponent(cnj.formatado)}`)).corpo).pedidos)[0]
  }

  private motivo(p: No): string {
    return `O Legalmail não conseguiu os autos no tribunal: ${String(p.motivo_falha ?? p.status).slice(0, 250)}`
  }

  private async importar(cnj: Cnj, autorizado: boolean): Promise<void> {
    const ultimo = await this.ultimoPedido(cnj)
    if (ultimo && andando(ultimo)) throw new ErroAutos('AGUARDE', 'O Legalmail ainda está importando este processo. Repita o comando mais tarde.')
    if (!autorizado) {
      if (ultimo?.motivo_falha) throw new ErroAutos('FORA_DO_LEGALMAIL', this.motivo(ultimo))
      throw new ErroAutos('FORA_DO_LEGALMAIL', 'O processo não está no Legalmail. Repita com --importar para trazê-lo (R$ 0,25 a R$ 1,00).')
    }

    const permitido = no((await this.pedir('GET', `uploads/allowed-systems?numero=${encodeURIComponent(cnj.formatado)}`)).corpo)
    const sistemas = lista(permitido.sistemas_permitidos).map((x) => String(x.value)).filter(Boolean)
    if (!sistemas.length) throw new ErroAutos('FORA_DO_LEGALMAIL', 'O Legalmail não atende o tribunal deste processo.')
    const { sistema, classe } = await this.dadosDoDatajud(cnj, sistemas)
    const classes = lista((await this.pedir('GET', `uploads/classes?term=${encodeURIComponent(classe)}`)).corpo)
    const exata = classes.find((c) => igual(c.nome) === igual(classe))
    if (!exata) throw new ErroAutos('FORA_DO_LEGALMAIL', `O Legalmail não tem a classe "${classe}". Importe este processo pela tela do Legalmail.`)

    let certificado = this.o.certificadoId
    if (!certificado) {
      const todos = await this.certificados()
      if (todos.length !== 1) throw new ErroAutos('CONFIG', 'O Legalmail tem mais de um certificado (ou nenhum): escolha qual usar em DG Brasil → Integrações.')
      certificado = todos[0].id
    }
    const r = await this.pedir('POST', 'uploads/request', {
      pedidos: [{ numero: cnj.formatado, tribunal: String(permitido.tribunal), sistema, classe_id: String(exata.id), certificado_id: certificado, importar_autos: true }],
    })
    const item = lista(no(r.corpo).resultados)[0]
    // 200 não basta: a recusa vem no item.
    if (!item || item.status === 'error') {
      throw new ErroAutos('FORA_DO_LEGALMAIL', `O Legalmail recusou a importação: ${String(item?.message ?? 'sem motivo').slice(0, 200)}`)
    }
  }

  /** A importação exige a classe do processo e o sistema: o DataJud (CNJ, público) informa os dois. */
  private async dadosDoDatajud(cnj: Cnj, sistemas: string[]): Promise<{ sistema: string; classe: string }> {
    const tribunal = DATAJUD_INDICE[cnj.segmento]
    let fonte: No = {}
    if (tribunal) {
      try {
        const r = await this.f(`https://api-publica.datajud.cnj.jus.br/api_publica_${tribunal}/_search`, {
          method: 'POST', signal: AbortSignal.timeout(120_000),
          headers: { authorization: `APIKey ${process.env.DATAJUD_API_KEY || DATAJUD_CHAVE}`, 'content-type': 'application/json' },
          body: JSON.stringify({ query: { match: { numeroProcesso: cnj.digitos } }, _source: ['classe', 'sistema', 'grau'], size: 10 }),
        })
        const achados = lista(no(no(await r.json()).hits).hits).map((h) => no(h._source))
        fonte = achados.find((a) => a.grau === 'G1' || a.grau === 'JE') ?? achados[0] ?? {}
      } catch { fonte = {} }
    }
    const classe = String(no(fonte.classe).nome ?? '').trim()
    if (!classe) throw new ErroAutos('FORA_DO_LEGALMAIL', 'Não deu para descobrir a classe do processo no DataJud. Importe este processo pela tela do Legalmail.')
    const nome = igual(no(fonte.sistema).nome).replace(/[^a-z]/g, '')
    const sistema = sistemas.find((x) => igual(x).replace(/[^a-z]/g, '') === nome) ?? (sistemas.length === 1 ? sistemas[0] : null)
    if (!sistema) throw new ErroAutos('FORA_DO_LEGALMAIL', 'Não deu para saber em qual sistema o processo está. Importe este processo pela tela do Legalmail.')
    return { sistema, classe }
  }
}

/** Índice do DataJud por segmento do CNJ: justiça estadual e federal. */
const UFS = ['ac', 'al', 'ap', 'am', 'ba', 'ce', 'dft', 'es', 'go', 'ma', 'mt', 'ms', 'mg', 'pa', 'pb', 'pr', 'pe', 'pi', 'rj', 'rn', 'rs', 'ro', 'rr', 'sc', 'se', 'sp', 'to']
const DATAJUD_INDICE: Record<string, string> = {
  ...Object.fromEntries(UFS.map((uf, i) => [`8.${String(i + 1).padStart(2, '0')}`, `tj${uf}`])),
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`4.0${n}`, `trf${n}`])),
}
