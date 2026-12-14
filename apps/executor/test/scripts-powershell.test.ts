import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * Os scripts PowerShell do setup e do conector, lidos pelo próprio parser do PowerShell.
 *
 * No PowerShell, $raiz e $Raiz são a MESMA variável. Em 2026-12-14 a busca do Drive
 * compartilhado usou $raiz num laço solto do instalador dos agentes e trocou a pasta dos
 * agentes (C:\DGBrasil\agentes) pela raiz do Google Drive (G:\): o setup criou G:\scripts e
 * parou. Aqui, a mesma variável escrita com grafias diferentes no mesmo script reprova.
 */

const raizRepo = fileURLToPath(new URL('../../../', import.meta.url))
const SCRIPTS = [
  'apps/executor/scripts/instalar-agentes-bancario.ps1',
  'apps/executor/scripts/publicar-setup.ps1',
  'apps/frontend/public/executor/instalar.ps1',
  'apps/frontend/public/executor/setup.ps1',
]

// Lido como UTF-8 (é como o site entrega e como o setup grava): o ParseFile do Windows
// PowerShell 5.1 leria um arquivo sem BOM como ANSI e estragaria os acentos.
const ANALISAR = `
$ErrorActionPreference = 'Stop'
$automaticas = @('true','false','null','_','args','input','psscriptroot','lastexitcode','erroractionpreference','progresspreference','matches','error','host','home','pwd','this')
$texto = [IO.File]::ReadAllText($env:DG_SCRIPT_PS1, [Text.Encoding]::UTF8)
$erros = $null; $tokens = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($texto, [ref]$tokens, [ref]$erros)
foreach ($e in $erros) { "ERRO|linha $($e.Extent.StartLineNumber): $($e.Message)" }
$vars = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.VariableExpressionAst] }, $true) |
  Where-Object { -not $_.VariablePath.IsDriveQualified -and ($automaticas -notcontains $_.VariablePath.UserPath.ToLower()) }
foreach ($g in ($vars | Group-Object { $_.VariablePath.UserPath.ToLower() })) {
  $grafias = @($g.Group | ForEach-Object { $_.VariablePath.UserPath } | Sort-Object -Unique -CaseSensitive)
  if ($grafias.Count -gt 1) { "COLISAO|$($grafias -join ' / ')" }
}
`

function analisar(arquivo: string): string[] {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ANALISAR], {
    env: { ...process.env, DG_SCRIPT_PS1: arquivo },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  })
  if (r.status !== 0) throw new Error(`PowerShell falhou em ${arquivo}: ${r.stderr}`)
  return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
}

const pastas: string[] = []
afterEach(() => { for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true }) })

describe.runIf(process.platform === 'win32')('scripts PowerShell do setup e do conector', () => {
  it('a análise acusa a mesma variável com grafias diferentes (o erro de 2026-12-14)', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'ps1-colisao-'))
    pastas.push(pasta)
    const arquivo = join(pasta, 'colisao.ps1')
    writeFileSync(arquivo, "$Raiz = 'C:\\DGBrasil\\agentes'\r\nforeach ($raiz in @('G:\\')) { }\r\nNew-Item (Join-Path $Raiz 'scripts')\r\n", 'utf8')
    const achados = analisar(arquivo)
    expect(achados).toHaveLength(1)
    expect(achados[0]).toMatch(/^COLISAO\|(raiz \/ Raiz|Raiz \/ raiz)$/)
  })

  it.each(SCRIPTS)('%s: sem erro de sintaxe e sem variável com duas grafias', (relativo) => {
    expect(analisar(join(raizRepo, relativo))).toEqual([])
  })
})
