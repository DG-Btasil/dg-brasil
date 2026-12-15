#!/usr/bin/env node
import { dirname } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { DgApi } from './api.js'
import { AutosAutomaticos, travaDoComputador } from './autos/automatico.js'
// Import normal, nunca `await import`: a carga tardia quebra o pacote do esbuild (zod fora de ordem).
import { comandoAutos } from './autos/comando.js'
import { abrirCofre } from './autos/credenciais.js'
import { criarClienteMni } from './autos/mni.js'
import { ErroConfig, lerConfig, VERSAO } from './config.js'
import { diagnostico } from './doctor.js'
import { esperar, LINHA, processosDaSessao, situacao } from './esperar.js'
import { criarLog } from './log.js'
import { criarServidor } from './servidor.js'
import { Trabalhos } from './trabalhos.js'

/**
 * dg-executor mcp                  servidor MCP stdio (o Claude Code inicia este processo)
 * dg-executor doctor               confere se o computador está pronto
 * dg-executor esperar              (Vigia, em segundo plano) termina quando pedirem "Verificar agora"
 * dg-executor esperar --situacao   (Vigia, no fim da rodada) diz se é para iniciar a espera
 * dg-executor esperar --fila       também termina quando entra trabalho novo na fila
 * dg-executor autos ...            baixa os autos de um processo (MNI e, se autorizado, Legalmail)
 */

/** A pasta da sessão (C:\DGBrasil\sessao): a de cima da pasta dos trabalhos. */
const pastaDaSessao = (pastaTrabalhos: string) => dirname(pastaTrabalhos)

async function comandoEsperar(args: string[]): Promise<number> {
  let cfg
  try {
    cfg = await lerConfig()
  } catch (e) {
    const motivo = e instanceof ErroConfig ? e.message : 'não foi possível ler a configuração.'
    console.log(`${LINHA.parada}: ${motivo} Rode o instalador de novo. Não inicie a espera; a Vigia segue no horário normal do /loop.`)
    return 2
  }
  const api = new DgApi(cfg.url, cfg.token, cfg.versaoCliente, fetch, 15_000)
  const pasta = pastaDaSessao(cfg.pastaTrabalhos)
  if (args.includes('--situacao')) {
    await situacao({ api, pasta })
    return 0
  }
  return esperar({ api, pasta, fila: args.includes('--fila') || cfg.esperarFila, vigiar: processosDaSessao() })
}

async function mcp() {
  const log = criarLog()
  let cfg
  try {
    cfg = await lerConfig()
  } catch (e) {
    log.error('configuracao_invalida', { motivo: e instanceof ErroConfig ? e.message : 'erro ao ler' })
    process.exit(1)
  }
  const api = new DgApi(cfg.url, cfg.token, cfg.versaoCliente)
  const trabalhos = new Trabalhos(api, cfg.pastaTrabalhos, log)
  const sobras = await trabalhos.limparSobras()
  if (sobras) log.info('pastas_antigas_apagadas', { quantidade: sobras })

  try {
    const eu = await api.eu()
    log.info('conectado', { executor_id: eu.executor_id, ligado: eu.execution_enabled })
  } catch (e) {
    // Sobe mesmo assim: as ferramentas devolvem o motivo ao Claude Code.
    log.warn('dg_brasil_indisponivel_ao_iniciar', { tipo: e instanceof Error ? e.name : typeof e })
  }

  // Presença: o DG Brasil mostra "computador conectado" enquanto a sessão está aberta.
  const presenca = setInterval(() => { api.eu().catch(() => undefined) }, 60_000)
  presenca.unref()

  // Autos automáticos (103): este processo busca os autos enquanto a janela está aberta, sem usar o Claude.
  const autos = new AutosAutomaticos({ api, cofre: abrirCofre(), mni: criarClienteMni(), log, trava: travaDoComputador() })
  if (process.platform === 'win32') autos.iniciar()

  const servidor = criarServidor(trabalhos, cfg.versaoCliente, log)
  let saindo = false
  const sair = async () => {
    if (saindo) return
    saindo = true
    clearInterval(presenca)
    autos.parar()
    await trabalhos.liberarTodos().catch(() => undefined)
    await servidor.close().catch(() => undefined)
    process.exit(0)
  }
  process.stdin.on('end', () => void sair())
  process.on('SIGINT', () => void sair())
  process.on('SIGTERM', () => void sair())

  await servidor.connect(new StdioServerTransport())
  log.info('mcp_pronto', { versao: VERSAO })
}

const comando = process.argv[2]
if (comando === 'mcp') {
  await mcp()
} else if (comando === 'esperar') {
  process.exit(await comandoEsperar(process.argv.slice(3)))
} else if (comando === 'doctor') {
  process.exit((await diagnostico()) ? 0 : 1)
} else if (comando === 'autos') {
  process.exit(await comandoAutos(process.argv.slice(3)))
} else if (comando === '--version' || comando === '-v') {
  console.log(VERSAO)
} else if (comando !== undefined || process.argv[1]?.endsWith('index.js')) {
  console.log('Uso: dg-executor mcp | doctor | esperar [--situacao | --fila] | autos | --version')
  process.exit(comando ? 1 : 0)
}
