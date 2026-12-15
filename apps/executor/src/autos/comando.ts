import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { baixarAutos, ErroCascata } from './cascata.js'
import { abrirCofre } from './credenciais.js'
import { ErroAutos } from './erros.js'
import { Legalmail } from './legalmail.js'
import { criarClienteMni } from './mni.js'
import { lerCnj, pontosDoProcesso, todosOsPontos } from './tribunais.js'

/**
 * dg-executor autos configurar mni | legalmail   grava senha ou chave (digitada no terminal, sem aparecer)
 * dg-executor autos testar <CNJ>                 só lista as peças pelo MNI e confere o saldo do Legalmail; não gasta
 * dg-executor autos baixar <CNJ> [--legalmail] [--importar] [--atualizar]
 */
const USO = `Uso: dg-executor autos configurar mni | legalmail
     dg-executor autos testar <número CNJ>
     dg-executor autos baixar <número CNJ> [--legalmail] [--importar] [--atualizar]
  --legalmail  usa o Legalmail se o tribunal não entregar (gasta créditos)
  --importar   autoriza trazer para o Legalmail o processo que não está lá
  --atualizar  pede ao Legalmail as peças novas antes de baixar`

export const pastaAutos = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'DGBrasil', 'autos') : join(homedir(), '.dg-brasil', 'autos'))

async function perguntar(texto: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try { return (await rl.question(texto)).trim() } finally { rl.close() }
}

/** Lê sem mostrar na tela. Exige um terminal de verdade: senha não entra por redirecionamento. */
function perguntarSegredo(texto: string): Promise<string> {
  const entrada = process.stdin
  if (!entrada.isTTY) throw new ErroAutos('CONFIG', 'Abra o PowerShell e rode este comando lá: a senha precisa ser digitada no terminal.')
  process.stdout.write(texto)
  return new Promise((ok, falha) => {
    let valor = ''
    const fim = () => { entrada.setRawMode(false); entrada.pause(); entrada.off('data', ler); process.stdout.write('\n') }
    const ler = (b: Buffer) => {
      for (const c of b.toString('utf8')) {
        if (c === '\r' || c === '\n') { fim(); return ok(valor.trim()) }
        if (c === '\u0003') { fim(); return falha(new ErroAutos('CONFIG', 'Cancelado.')) }
        if (c === '\b' || c === '\u007f') valor = valor.slice(0, -1)
        else if (c >= ' ') valor += c
      }
    }
    entrada.setRawMode(true)
    entrada.resume()
    entrada.on('data', ler)
  })
}

async function configurar(alvo: string | undefined): Promise<number> {
  const cofre = abrirCofre()
  const c = await cofre.ler()
  if (alvo === 'mni') {
    const pontos = todosOsPontos()
    pontos.forEach((p, i) => console.log(`  ${i + 1}. ${p.tribunal} (${p.sistema})${c.mni[p.id] ? '  [já gravado]' : ''}`))
    const ponto = pontos[Number(await perguntar('Número do tribunal: ')) - 1]
    if (!ponto) { console.log('Opção inválida.'); return 1 }
    const digitado = await perguntar('CPF ou usuário do advogado nesse sistema: ')
    // CPF com pontos vira só números; usuário com letras (eproc) fica como está.
    const usuario = /^[\d.\-\s]+$/.test(digitado) ? digitado.replace(/\D/g, '') : digitado
    const senha = await perguntarSegredo('Senha (não aparece ao digitar): ')
    if (!usuario || !senha) { console.log('Usuário e senha são obrigatórios.'); return 1 }
    const modo = ponto.sistema === 'eproc' && /^s/i.test(await perguntar('Este eproc exige a senha em SHA-256 com a data? Na dúvida, responda não [s/N]: ')) ? 'sha256-data' as const : 'direta' as const
    c.mni[ponto.id] = { usuario, senha, modo }
  } else if (alvo === 'legalmail') {
    const chave = await perguntarSegredo('Chave da API do Legalmail (não aparece ao digitar): ')
    if (!chave) { console.log('A chave é obrigatória.'); return 1 }
    const l = new Legalmail({ chave, limiteReais: 1 })
    const saldo = await l.saldo()
    console.log(`Chave aceita. Saldo: ${saldo === null ? 'não informado' : `R$ ${saldo.toFixed(2)}`}`)
    const certificados = await l.certificados()
    certificados.forEach((x) => console.log(`  ${x.id}. ${x.titular} (vence em ${x.vencimento})`))
    const id = certificados.length === 1 ? certificados[0].id : Number(await perguntar('Número do certificado para importar processos (vazio = nenhum): '))
    const limite = Number((await perguntar('Limite de gasto por processo, em reais [5]: ') || '5').replace(',', '.'))
    if (!(limite > 0)) { console.log('Limite inválido.'); return 1 }
    c.legalmail = { chave, limite_reais: limite, ...(certificados.some((x) => x.id === id) ? { certificado_id: id } : {}) }
  } else {
    console.log(USO)
    return 1
  }
  await cofre.gravar(c)
  console.log('Gravado neste computador, criptografado pelo Windows.')
  return 0
}

export async function comandoAutos(args: string[]): Promise<number> {
  const [acao, alvo] = args
  try {
    if (acao === 'configurar') return await configurar(alvo)
    if (acao !== 'testar' && acao !== 'baixar') { console.log(USO); return 1 }
    const desconhecida = args.slice(2).find((a) => !['--legalmail', '--importar', '--atualizar'].includes(a))
    if (desconhecida) { console.log(`Opção desconhecida: ${desconhecida}\n${USO}`); return 1 }
    const cnj = lerCnj(alvo ?? '')
    if (!cnj) { console.log('Número CNJ inválido. Confira os 20 dígitos.'); return 1 }
    const cofre = abrirCofre()
    const mni = criarClienteMni()

    if (acao === 'testar') {
      const c = await cofre.ler()
      const pontos = pontosDoProcesso(cnj)
      let ok = false
      if (!pontos.length) console.log('MNI: este tribunal ainda não é atendido. O caminho é o Legalmail.')
      for (const p of pontos) {
        const cred = c.mni[p.id]
        const nome = `MNI ${p.tribunal} (${p.sistema})`
        if (!cred) { console.log(`${nome}: sem senha gravada (autos configurar mni).`); continue }
        if (cred.recusada_em) { console.log(`${nome}: senha recusada antes. Grave de novo para tentar.`); continue }
        try {
          const pecas = await mni.listar(p, cred, cnj)
          ok = true
          console.log(`${nome}: OK, ${pecas.length} peça(s) na lista.`)
        } catch (e) {
          if (e instanceof ErroAutos && e.codigo === 'CREDENCIAL_RECUSADA') { cred.recusada_em = new Date().toISOString(); await cofre.gravar(c) }
          console.log(`${nome}: ${e instanceof ErroAutos ? e.message : 'erro inesperado.'}`)
        }
      }
      if (!c.legalmail) console.log('Legalmail: sem chave gravada (autos configurar legalmail).')
      else {
        const saldo = await new Legalmail({ chave: c.legalmail.chave, limiteReais: c.legalmail.limite_reais }).saldo()
        console.log(`Legalmail: chave OK${saldo === null ? '' : `, saldo de R$ ${saldo.toFixed(2)}`}.`)
      }
      return ok ? 0 : 1
    }

    const r = await baixarAutos(cnj, {
      pasta: pastaAutos(), legalmail: args.includes('--legalmail'), importar: args.includes('--importar'), atualizar: args.includes('--atualizar'),
    }, { cofre, mni })
    for (const t of r.tentativas) console.log(`${t.fonte}: ${t.motivo}`)
    console.log(`Autos baixados por ${r.fonte}: ${r.pecas} peça(s), ${r.paginas} página(s)${r.custo ? `, custo de R$ ${r.custo.toFixed(2)}` : ''}.`)
    if (r.atualizadoEm) console.log(`Peças buscadas no tribunal até ${r.atualizadoEm}. Se há peça mais nova, repita com --atualizar.`)
    console.log(r.arquivo)
    return 0
  } catch (e) {
    if (e instanceof ErroCascata) {
      console.log(e.message)
      if (!args.includes('--legalmail')) console.log('Para tentar pelo Legalmail, repita com --legalmail.')
      return e.aguarde ? 3 : 1
    }
    console.log(e instanceof ErroAutos ? e.message : 'Erro inesperado ao baixar os autos.')
    return 1
  }
}
