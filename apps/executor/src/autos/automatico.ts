import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import { ErroApi, type BuscaDeAutos, type DgApi, type FimDosAutos } from '../api.js'
import { enviar } from '../arquivos.js'
import type { Log } from '../log.js'
import type { HtmlParaPdf } from '../ponte.js'
import { pecasDoMniEmCascata } from './cascata.js'
import { chavePublica, decifrar, gerarChave } from './cifra.js'
import type { Cofre, Credenciais } from './credenciais.js'
import { ErroAutos } from './erros.js'
import { Legalmail, type OpcoesLegalmail } from './legalmail.js'
import type { ClienteMni, CredencialMni } from './mni.js'
import { unirEmPartes, type PecaParaUnir } from './pdf.js'
import { cnjDeTeste, lerCnj, todosOsPontos, type Cnj, type PontoMni } from './tribunais.js'

/**
 * Os autos automáticos (103). Enquanto a janela da Vigia (ou a Sessão) está
 * aberta, este computador fala com o DG Brasil uma vez por minuto: conta o que
 * sabe baixar, grava as senhas que chegaram cifradas e faz UMA busca por vez.
 * Não usa o Claude: é o próprio conector, no MNI e no Legalmail (API). Quem
 * decide por onde ir é o banco: o Legalmail só vem quando o MNI não deu e
 * alguém precisa dos autos.
 */

type SituacaoTribunal = 'SEM_SENHA' | 'NOVA' | 'OK' | 'RECUSADA'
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
  mni: ClienteMni
  log: Log
  converter?: HtmlParaPdf
  criarLegalmail?: (o: OpcoesLegalmail) => Pick<Legalmail, 'baixar' | 'saldo' | 'certificados'>
  fetchFn?: typeof fetch
  intervaloMs?: number
  batimentoMs?: number
  /** Nome do canal local que garante um laço só por computador. Vazio: sem trava (testes). */
  trava?: string
}

/** Motivos que valem repetir sem gastar nada. Os outros encerram a busca. */
const REPETE_MNI = new Set(['INDISPONIVEL', 'INCOMPLETO'])
const REPETE_LEGALMAIL = new Set(['INDISPONIVEL', 'LIMITE_DE_CHAMADAS'])
const agora = () => new Date().toISOString()

export class AutosAutomaticos {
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
    const situacao = (p: PontoMni): SituacaoTribunal => {
      const k = c.mni[p.id]
      return !k ? 'SEM_SENHA' : k.recusada_em ? 'RECUSADA' : k.ok_em ? 'OK' : 'NOVA'
    }
    const pontos = todosOsPontos()
    return this.o.api.autosSync({
      public_key: chavePublica(c.chave_privada!),
      segments: [...new Set(pontos.filter((p) => ['OK', 'NOVA'].includes(situacao(p))).map((p) => p.segmento))],
      legalmail: !!c.legalmail && this.legalmail.state !== 'RECUSADA',
      received,
      info: {
        mni: pontos.map((p) => ({ id: p.id, court: p.tribunal, system: p.sistema, state: situacao(p) })),
        legalmail: this.legalmail,
        notice: this.aviso,
      },
      claim,
    })
  }

  /** Saldo e certificados para a tela: consultas grátis, a cada 6 horas (e logo que a chave muda). */
  private async olharLegalmail(c: Credenciais) {
    if (!c.legalmail) { this.legalmail = SEM_CHAVE; this.legalmailVistoEm = 0; return }
    if (c.legalmail.recusada_em) { this.legalmail = { ...SEM_CHAVE, state: 'RECUSADA' }; return }
    if (Date.now() - this.legalmailVistoEm < SEIS_HORAS) return
    const l = this.criarLegalmail({ chave: c.legalmail.chave, limiteReais: c.legalmail.limite_reais })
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
      const alvo = k.target.replace(/^MNI:/, '')
      const ponto = todosOsPontos().find((p) => p.id === alvo)
      try {
        const v = decifrar(c.chave_privada!, k.target, k.ciphertext)
        if (k.target === 'LEGALMAIL') {
          this.legalmailVistoEm = 0
          if ('remover' in v) delete c.legalmail
          else if ('chave' in v) c.legalmail = { chave: v.chave, limite_reais: 5 }
        } else if ('remover' in v) delete c.mni[alvo]
        else if (ponto && 'usuario' in v) c.mni[alvo] = await this.conferir(ponto, v)
      } catch {
        this.aviso = `A senha enviada para ${alvo} não pôde ser aberta. Envie de novo.`
      }
      this.o.log.info('autos_credencial_recebida', { alvo })
    }
    await this.o.cofre.gravar(c)
    return lista.map((k) => k.id)
  }

  /**
   * Testa a senha na hora, com um número que não existe: o tribunal confere o
   * login antes de procurar o processo. O eproc aceita a senha de um de dois
   * jeitos, conforme o tribunal; duas tentativas no máximo (insistir bloqueia a conta).
   */
  private async conferir(ponto: PontoMni, v: { usuario: string; senha: string }): Promise<Credenciais['mni'][string]> {
    // CPF com pontos vira só números; usuário com letras (eproc) fica como está.
    const usuario = /^[\d.\-\s]+$/.test(v.usuario) ? v.usuario.replace(/\D/g, '') : v.usuario
    const modos = ponto.sistema === 'eproc' ? ['direta', 'sha256-data'] as const : ['direta'] as const
    for (const modo of modos) {
      const cred: CredencialMni = { usuario, senha: v.senha, modo }
      try {
        await this.o.mni.listar(ponto, cred, cnjDeTeste(ponto.segmento))
        return { ...cred, ok_em: agora() }
      } catch (e) {
        const codigo = e instanceof ErroAutos ? e.codigo : 'INDISPONIVEL'
        if (codigo === 'SEM_ACESSO') return { ...cred, ok_em: agora() }
        if (codigo !== 'CREDENCIAL_RECUSADA') return cred
      }
    }
    return { usuario, senha: v.senha, modo: 'direta', recusada_em: agora() }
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
        const b = busca.mode === 'MNI' ? await this.peloMni(cnj) : await this.peloLegalmail(cnj, busca)
        gasto = b.custo
        const { partes, paginas } = await unirEmPartes(b.pecas, this.o.converter)
        if (perdida) return
        fim = {
          ok: true, source: b.fonte, pieces: b.total, pages: paginas, cost: Math.round(b.custo * 100) / 100,
          files: await this.subir(busca.process_id, cnj, partes),
        }
      } catch (e) {
        const codigo = e instanceof ErroAutos ? e.codigo : 'INDISPONIVEL'
        fim = {
          ok: false, code: codigo,
          message: (e instanceof ErroAutos || e instanceof ErroApi ? e.message : 'Erro inesperado ao baixar os autos.').slice(0, 500),
          // Já pagou nesta tentativa: repetir sozinho pagaria de novo.
          retry: !gasto && (busca.mode === 'MNI' ? REPETE_MNI : REPETE_LEGALMAIL).has(codigo),
          ...(e instanceof ErroAutos && e.pecas !== undefined ? { pieces: e.pecas } : {}),
        }
      }
      if (perdida) return
      await this.o.api.autosTerminar(busca.process_id, fim)
      // O saldo mudou: confere na próxima volta.
      if (busca.mode === 'LEGALMAIL') this.legalmailVistoEm = 0
      this.o.log.info('autos_busca_terminou', {
        processo_id: busca.process_id, modo: busca.mode, ok: fim.ok, codigo: fim.ok ? null : fim.code, duracao_ms: Date.now() - inicio,
      })
    } finally {
      clearInterval(batimento)
    }
  }

  private async peloMni(cnj: Cnj): Promise<{ fonte: string; pecas: PecaParaUnir[]; total: number; custo: number }> {
    const c = await this.o.cofre.ler()
    const r = await pecasDoMniEmCascata(cnj, c, this.o.mni)
    const { achado } = r
    if (r.recusadas.length || (achado && !c.mni[achado.ponto.id].ok_em)) {
      await this.marcar((x) => {
        for (const id of r.recusadas) if (x.mni[id]) x.mni[id].recusada_em = agora()
        if (achado && x.mni[achado.ponto.id]) x.mni[achado.ponto.id].ok_em = agora()
      })
    }
    if (achado) {
      return { fonte: `MNI (${achado.ponto.tribunal} ${achado.ponto.sistema})`, pecas: achado.pecas, total: achado.pecas.length, custo: 0 }
    }
    // Um sistema fora do ar pode ser justamente o do processo: vale repetir antes de desistir do MNI.
    const principal = r.tentativas.find((t) => REPETE_MNI.has(t.codigo)) ?? r.tentativas[r.tentativas.length - 1]
    throw new ErroAutos(principal.codigo, r.tentativas.map((t) => `${t.fonte}: ${t.motivo}`).join(' '))
  }

  private async peloLegalmail(cnj: Cnj, busca: BuscaDeAutos): Promise<{ fonte: string; pecas: PecaParaUnir[]; total: number; custo: number }> {
    const l = (await this.o.cofre.ler()).legalmail
    if (!l || l.recusada_em) throw new ErroAutos('SEM_CREDENCIAL', 'Sem a chave do Legalmail neste computador. Cadastre em DG Brasil → Integrações.')
    const primeira = busca.last_pieces === null
    const r = await this.criarLegalmail({ chave: l.chave, certificadoId: busca.certificate_id ?? l.certificado_id, limiteReais: Number(busca.limit) })
      .baixar(cnj, { importar: primeira, atualizar: primeira, anterior: busca.last_pieces ?? undefined })
    return {
      fonte: 'Legalmail', total: r.pecas, custo: r.custo,
      pecas: r.pdfs.map((conteudo) => ({ titulo: 'Autos (Legalmail)', dataHora: '', mimetype: 'application/pdf', conteudo })),
    }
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
