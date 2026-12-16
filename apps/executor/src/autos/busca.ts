import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import { ErroApi, type BuscaDeAutos, type DgApi, type FimDosAutos } from '../api.js'
import { enviar } from '../arquivos.js'
import type { Log } from '../log.js'
import { chavePublica, decifrar, gerarChave } from './cifra.js'
import type { Cofre, Credenciais } from './credenciais.js'
import { lerCnj, type Cnj } from './cnj.js'
import { ErroAutos } from './erros.js'
import { Legalmail, type AutosLegalmail, type OpcoesLegalmail } from './legalmail.js'
import { unirEmPartes } from './pdf.js'

/**
 * Os autos dos processos, pela API do Legalmail (104). Enquanto a janela da
 * Vigia (ou a Sessão) está aberta, este computador pergunta ao DG Brasil uma
 * vez por minuto se alguém pediu em "Baixar processo" e faz UMA busca por vez.
 * Nada começa sozinho: cada busca é paga e só existe porque uma pessoa pediu.
 * Não usa o Claude: é o próprio conector.
 */

interface SituacaoLegalmail {
  state: 'SEM_CHAVE' | 'OK' | 'RECUSADA' | 'INDISPONIVEL'
  balance: number | null
  certificates: Array<{ id: number; name: string; expires: string }>
  checked_at: string | null
}
const SEM_CHAVE: SituacaoLegalmail = { state: 'SEM_CHAVE', balance: null, certificates: [], checked_at: null }
const SEIS_HORAS = 6 * 60 * 60 * 1000

type Api = Pick<DgApi, 'autosSync' | 'autosBatimento' | 'autosPreparar' | 'autosTerminar'>

export interface OpcoesAutos {
  api: Api
  cofre: Cofre
  log: Log
  criarLegalmail?: (o: OpcoesLegalmail) => Pick<Legalmail, 'baixar' | 'saldo' | 'certificados'>
  fetchFn?: typeof fetch
  intervaloMs?: number
  batimentoMs?: number
  /** Nome do canal local que garante um laço só por computador. Vazio: sem trava (testes). */
  trava?: string
}

/** Motivos que valem repetir sem gastar nada. Os outros encerram a busca. */
const REPETE = new Set(['INDISPONIVEL', 'LIMITE_DE_CHAMADAS'])
const agora = () => new Date().toISOString()

export class BuscaAutos {
  private timer: NodeJS.Timeout | null = null
  private dono: Server | null = null
  private parado = false
  private legalmail: SituacaoLegalmail = SEM_CHAVE
  private legalmailVistoEm = 0
  private aviso: string | null = null
  private readonly pausa = { ate: 0 }
  private ultimaFalha = ''

  constructor(private readonly o: OpcoesAutos) {}

  iniciar(): void {
    this.agendar(3_000)
  }

  parar(): void {
    this.parado = true
    if (this.timer) clearTimeout(this.timer)
    this.dono?.close()
  }

  private agendar(ms: number) {
    if (this.parado) return
    this.timer = setTimeout(() => {
      void this.passo()
        .catch((e) => { this.registrarFalha(e); return false })
        .then((fez) => this.agendar(fez ? 2_000 : this.o.intervaloMs ?? 60_000))
    }, ms)
    this.timer.unref()
  }

  /** A mesma falha a cada minuto encheria o log: só a primeira vez. */
  private registrarFalha(e: unknown) {
    const codigo = e instanceof ErroApi || e instanceof ErroAutos ? e.codigo : e instanceof Error ? e.name : 'erro'
    if (codigo !== this.ultimaFalha) this.o.log.warn('autos_passo_falhou', { codigo })
    this.ultimaFalha = codigo
  }

  /**
   * Vigia e Sessão abertas juntas são dois processos: só um faz o laço. Quem
   * abre o canal local primeiro é o dono; se ele fechar, o Windows libera e o
   * outro assume no minuto seguinte.
   */
  private async souEu(): Promise<boolean> {
    if (!this.o.trava || this.dono) return true
    return new Promise((ok) => {
      const s = createServer((c) => c.destroy())
      s.once('error', () => ok(false))
      s.listen(this.o.trava, () => { this.dono = s; s.unref(); ok(true) })
    })
  }

  /** Uma volta. Devolve true se trabalhou (a próxima vem logo). */
  async passo(): Promise<boolean> {
    if (!(await this.souEu())) return false
    const r = await this.sincronizar(await this.cofreComChave(), [], true)
    this.ultimaFalha = ''
    if (r.credentials.length) {
      const recebidas = await this.receber(r.credentials)
      await this.sincronizar(await this.o.cofre.ler(), recebidas, false)
    }
    if (!r.fetch) return r.credentials.length > 0
    await this.executar(r.fetch)
    return true
  }

  private async cofreComChave(): Promise<Credenciais> {
    const c = await this.o.cofre.ler()
    if (c.chave_privada) return c
    await this.o.cofre.gravar({ ...c, chave_privada: gerarChave() })
    return this.o.cofre.ler()
  }

  private async sincronizar(c: Credenciais, received: string[], claim: boolean) {
    await this.olharLegalmail(c)
    return this.o.api.autosSync({
      public_key: chavePublica(c.chave_privada!),
      legalmail: !!c.legalmail && this.legalmail.state !== 'RECUSADA',
      received,
      info: { legalmail: this.legalmail, notice: this.aviso },
      claim,
    })
  }

  /** Saldo e certificados para a tela: consultas grátis, a cada 6 horas (e logo que a chave muda). */
  private async olharLegalmail(c: Credenciais) {
    if (!c.legalmail) { this.legalmail = SEM_CHAVE; this.legalmailVistoEm = 0; return }
    if (c.legalmail.recusada_em) { this.legalmail = { ...SEM_CHAVE, state: 'RECUSADA' }; return }
    if (Date.now() - this.legalmailVistoEm < SEIS_HORAS) return
    const l = this.criarLegalmail({ chave: c.legalmail.chave, limiteReais: 0 })
    try {
      const balance = await l.saldo()
      const certificates = (await l.certificados()).map((x) => ({ id: x.id, name: x.titular, expires: x.vencimento }))
      this.legalmail = { state: 'OK', balance, certificates, checked_at: agora() }
      this.legalmailVistoEm = Date.now()
    } catch (e) {
      if (e instanceof ErroAutos && e.codigo === 'CREDENCIAL_RECUSADA') {
        this.legalmail = { ...SEM_CHAVE, state: 'RECUSADA' }
        await this.marcar((x) => { if (x.legalmail) x.legalmail.recusada_em = agora() })
      } else {
        // Fora do ar: mostra, e tenta de novo em meia hora.
        this.legalmail = { ...this.legalmail, state: 'INDISPONIVEL' }
        this.legalmailVistoEm = Date.now() - SEIS_HORAS + 30 * 60_000
      }
    }
  }

  private criarLegalmail(op: OpcoesLegalmail) {
    return (this.o.criarLegalmail ?? ((x: OpcoesLegalmail) => new Legalmail(x)))({ ...op, pausa: this.pausa })
  }

  private async marcar(mudar: (c: Credenciais) => void) {
    const c = await this.o.cofre.ler()
    mudar(c)
    await this.o.cofre.gravar(c)
  }

  private async receber(lista: Array<{ id: string; target: string; ciphertext: string }>): Promise<string[]> {
    const c = await this.o.cofre.ler()
    this.aviso = null
    for (const k of lista) {
      // Alvo de tribunal (MNI, que saiu): confirma o recebimento e ignora.
      if (k.target !== 'LEGALMAIL') continue
      try {
        const v = decifrar(c.chave_privada!, k.target, k.ciphertext)
        this.legalmailVistoEm = 0
        if ('remover' in v) delete c.legalmail
        else c.legalmail = { chave: v.chave }
      } catch {
        this.aviso = 'O token do Legalmail não pôde ser aberto neste computador. Envie de novo.'
      }
      this.o.log.info('autos_credencial_recebida', { alvo: k.target })
    }
    await this.o.cofre.gravar(c)
    return lista.map((k) => k.id)
  }

  private async executar(busca: BuscaDeAutos): Promise<void> {
    let gasto = 0
    const inicio = Date.now()
    let perdida = false
    const batimento = setInterval(() => {
      this.o.api.autosBatimento(busca.process_id).catch((e) => { if (e instanceof ErroApi && e.status === 403) perdida = true })
    }, this.o.batimentoMs ?? 60_000)
    batimento.unref()
    try {
      let fim: FimDosAutos
      try {
        const cnj = lerCnj(busca.cnj)
        if (!cnj) throw new ErroAutos('CONFIG', 'O número do processo não passa na conferência do dígito. Corrija o cadastro.')
        const b = await this.baixar(cnj, busca)
        gasto = b.custo
        const { partes, paginas } = await unirEmPartes(b.pdfs)
        if (perdida) return
        fim = {
          ok: true, source: 'Legalmail', pieces: b.pecas, pages: paginas, cost: Math.round(b.custo * 100) / 100,
          files: await this.subir(busca.process_id, cnj, partes),
        }
      } catch (e) {
        const codigo = e instanceof ErroAutos ? e.codigo : 'INDISPONIVEL'
        fim = {
          ok: false, code: codigo,
          message: (e instanceof ErroAutos || e instanceof ErroApi ? e.message : 'Erro inesperado ao baixar os autos.').slice(0, 500),
          // Já pagou nesta tentativa: repetir sozinho pagaria de novo.
          retry: !gasto && REPETE.has(codigo),
          ...(e instanceof ErroAutos && e.pecas !== undefined ? { pieces: e.pecas } : {}),
        }
      }
      if (perdida) return
      await this.o.api.autosTerminar(busca.process_id, fim)
      // O saldo mudou: confere na próxima volta.
      this.legalmailVistoEm = 0
      this.o.log.info('autos_busca_terminou', {
        processo_id: busca.process_id, ok: fim.ok, codigo: fim.ok ? null : fim.code, duracao_ms: Date.now() - inicio,
      })
    } finally {
      clearInterval(batimento)
    }
  }

  private async baixar(cnj: Cnj, busca: BuscaDeAutos): Promise<AutosLegalmail> {
    const l = (await this.o.cofre.ler()).legalmail
    if (!l || l.recusada_em) throw new ErroAutos('SEM_CREDENCIAL', 'Sem o token do Legalmail neste computador. Cadastre em DG Brasil → Integrações.')
    // Só a primeira olhada pede (e paga) a importação ou a atualização; as seguintes conferem se ficou pronto.
    const primeira = busca.last_pieces === null
    return this.criarLegalmail({ chave: l.chave, certificadoId: busca.certificate_id ?? undefined, limiteReais: Number(busca.limit) })
      .baixar(cnj, { importar: primeira, atualizar: primeira, anterior: busca.last_pieces ?? undefined })
  }

  private async subir(processo: string, cnj: Cnj, partes: Buffer[]) {
    const nomes = partes.map((_, i) => `AUTOS ${cnj.formatado}${partes.length > 1 ? ` parte ${i + 1} de ${partes.length}` : ''}.pdf`)
    for (let tentativa = 1; ; tentativa++) {
      try {
        // Cada tentativa reserva caminhos novos: o Storage não aceita gravar duas vezes no mesmo.
        const { files } = await this.o.api.autosPreparar(processo, partes.map((p, i) => ({ filename: nomes[i], size: p.length })))
        const saida = []
        for (const [i, f] of files.entries()) {
          await enviar(f.upload_url, partes[i], 'application/pdf', this.o.fetchFn)
          saida.push({
            document_id: f.document_id, document_version_id: f.document_version_id, storage_object_name: f.storage_object_name,
            filename: nomes[i], size: partes[i].length, checksum_sha256: createHash('sha256').update(partes[i]).digest('hex'),
          })
        }
        return saida
      } catch {
        if (tentativa === 3) throw new ErroAutos('INDISPONIVEL', 'Os autos foram baixados, mas o envio ao DG Brasil falhou.')
      }
    }
  }
}

/** O canal que garante um laço só por usuário deste computador. */
export const travaDoComputador = (): string | undefined =>
  (process.platform === 'win32' ? `\\\\.\\pipe\\dgbrasil-autos-${createHash('sha256').update(process.env.USERNAME ?? '').digest('hex').slice(0, 12)}` : undefined)
