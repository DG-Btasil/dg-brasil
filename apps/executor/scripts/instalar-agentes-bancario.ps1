# Instala no computador do escritório os AGENTES CLONADOS do DG Brasil (esteira
# bancária) e os scripts deles. Regras: docs/agentes/clonagem/contrato-dos-clones.md.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps\executor\scripts\instalar-agentes-bancario.ps1
#   ... -Simular     mostra o que faria, sem gravar nada
#
# O que faz:
#   1. copia agentes\bancario\*-dg.md e os agentes da ponte (Porteiro, Arquivista,
#      Mensageiro, orquestrador) para %USERPROFILE%\.claude\agents;
#   2. copia agentes\scripts para C:\DGBrasil\agentes\scripts;
#   3. cria C:\DGBrasil\agentes\trabalho e, no Drive, DG BRASIL\BASE DE CONHECIMENTO.
#      Desde 30/11/2026 a pasta DG BRASIL é um Drive compartilhado do Google
#      Workspace, achado só dentro da unidade do Google Drive para computador
#      (qualquer letra; -PastaDG ou DG_BRASIL_PASTA_DRIVE com mais de uma conta):
#      ela é criada no Google, não aqui. A pasta dos clientes fica em
#      DG BRASIL\<ORIGEM>\CLIENTE BANCÁRIO\<NOME DO CLIENTE> (decisão de 13/11/2026):
#      <ORIGEM> é o escritório de origem do cliente (o próprio escritório ou o
#      parceiro), e quem cria essa pasta é o conector, no primeiro cliente de cada
#      origem. O instalador não cria nem move pasta de cliente;
#   4. cria C:\DGBrasil\agentes\escritorio.json a partir do exemplo, se não existir
#      (quem assina: preencher com os dados reais);
#   5. acrescenta os clones ao %APPDATA%\DGBrasil\ponte.json (guarda o anterior);
#   6. libera, na sessão do DG Brasil (C:\DGBrasil\sessao), as pastas dos clones
#      (guarda o settings.json anterior);
#   7. confere se a tabela do orquestrador está igual ao kit
#      (conferir-orquestrador.mjs); se não estiver, só avisa, não aborta.
#
# NUNCA altera os agentes do escritório: só grava arquivos terminados em -dg.md e
# os quatro agentes da ponte. Não mexe em tarefas agendadas.
param(
  [string]$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path,
  [string]$Sessao = 'C:\DGBrasil\sessao',
  # Vazio: procura o Drive compartilhado DG BRASIL na unidade do Google Drive (ver "Onde está o Drive").
  # Herda $env:DG_BRASIL_PASTA_DRIVE, a mesma variável do instalador do conector.
  [string]$PastaDG = "$env:DG_BRASIL_PASTA_DRIVE",
  [switch]$Simular
)
$ErrorActionPreference = 'Stop'
# Endereços de antes da migração para o Drive compartilhado (30/11/2026): saem do
# ponte.json e das permissões da sessão quando o instalador roda de novo.
$RaizAntiga = 'G:\Meu Drive\DG BRASIL'
$RegrasAntigas = @('Read(//g/Meu Drive/DG BRASIL/**)', 'Edit(//g/Meu Drive/DG BRASIL/**)')
# Caminho do Windows no formato das regras do Claude Code: H:\A\B -> //h/A/B
function Regra($caminho) { $c = $caminho.TrimEnd('\'); '//' + $c.Substring(0, 1).ToLower() + ($c.Substring(2) -replace '\\', '/') }

function Passo($t) { Write-Host ''; Write-Host "== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  OK  $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "  !   $t" -ForegroundColor Yellow }
function Faria($t) { Write-Host "  (simulação) $t" -ForegroundColor DarkGray }
function GravarTexto($caminho, $texto) {
  if ($Simular) { Faria "gravar $caminho"; return }
  [IO.File]::WriteAllText($caminho, $texto, (New-Object Text.UTF8Encoding($false)))
}
function CriarPasta($caminho) {
  if (Test-Path -LiteralPath $caminho) { return }
  if ($Simular) { Faria "criar a pasta $caminho"; return }
  New-Item -ItemType Directory -Force -Path $caminho | Out-Null
  Ok "Pasta criada: $caminho"
}

$Agentes = Join-Path $Repo 'agentes\bancario'
$Scripts = Join-Path $Repo 'agentes\scripts'
$DaPonte = Join-Path $Repo 'docs\mcp\pilotos\agentes'
if (-not (Test-Path $Agentes)) { throw "Não achei $Agentes. Rode de dentro do repositório dg-brasil." }

$Raiz = 'C:\DGBrasil\agentes'

# ── Onde está o Drive ────────────────────────────────────────────────────────
# Só vale a pasta que está DENTRO da unidade do Google Drive para computador, em
# "Drives compartilhados" (ou "Shared drives", com o Windows em inglês). Uma pasta comum
# chamada DG BRASIL em outro disco, pendrive ou unidade de rede nunca é escolhida.
# A unidade do Google é reconhecida por três coisas juntas: o programa GoogleDriveFS
# rodando, o volume aparecer no Win32_Volume (que não lista unidade de rede nem subst)
# e o rótulo "Google Drive" que o programa põe nele. A letra (G:, H:...) não importa.
# Mesma regra no apps/frontend/public/executor/instalar.ps1 (instalador do conector).
# Sem o Drive confirmado, para aqui: o setup devolve o anterior e nada aponta para pasta errada.
$PastasDoDrive = @('Drives compartilhados', 'Shared drives')
function UnidadesDoGoogleDrive {
  if (-not (Get-Process -Name GoogleDriveFS -ErrorAction SilentlyContinue)) { return @() }
  @(Get-CimInstance Win32_Volume -ErrorAction SilentlyContinue | Where-Object { $_.Label -eq 'Google Drive' -and $_.DriveLetter } | ForEach-Object { "$($_.DriveLetter)\" })
}
function DriveCompartilhadoDG($caminho) {
  # $true só se $caminho for <unidade do Google Drive>\Drives compartilhados\<nome> e existir.
  $c = "$caminho".TrimEnd('\')
  foreach ($unidade in UnidadesDoGoogleDrive) {
    foreach ($pasta in $PastasDoDrive) {
      $prefixo = [IO.Path]::Combine($unidade, $pasta) + '\'
      $resto = if ($c.StartsWith($prefixo, [StringComparison]::OrdinalIgnoreCase)) { $c.Substring($prefixo.Length) } else { '' }
      if ($resto -and $resto -notmatch '\\' -and (Test-Path -LiteralPath $c -PathType Container)) { return $true }
    }
  }
  return $false
}
# A busca fica DENTRO de função de propósito: no PowerShell $raiz e $Raiz são a MESMA
# variável, e um laço solto aqui trocava a pasta dos agentes (C:\DGBrasil\agentes) pela
# raiz do Google Drive (G:\), criando G:\scripts e G:\trabalho (setup de 2026-12-14).
function AcharDriveDG {
  $achadas = @()
  foreach ($unidade in UnidadesDoGoogleDrive) {
    foreach ($pasta in $PastasDoDrive) {
      $candidata = [IO.Path]::Combine($unidade, $pasta, 'DG BRASIL')
      if (Test-Path -LiteralPath $candidata -PathType Container) { $achadas += $candidata }
    }
  }
  return ,$achadas
}
Passo 'Drive compartilhado DG BRASIL'
if ($PastaDG) {
  $PastaDG = $PastaDG.TrimEnd('\')
  if (-not (DriveCompartilhadoDG $PastaDG)) { throw "$PastaDG não é um Drive compartilhado do Google Drive para computador. Confira o caminho (-PastaDG ou DG_BRASIL_PASTA_DRIVE)." }
} else {
  $achadas = AcharDriveDG
  if ($achadas.Count -gt 1) { throw "Achei o Drive compartilhado DG BRASIL em mais de uma conta do Google Drive ($($achadas -join '; ')). Defina qual usar em DG_BRASIL_PASTA_DRIVE e rode de novo." }
  if (-not $achadas.Count) { throw 'Não achei o Drive compartilhado DG BRASIL. Abra o Google Drive para computador, entre com a conta do Workspace do DG Brasil e rode de novo.' }
  $PastaDG = $achadas[0]
}
Ok "No Google Drive: $PastaDG"
$RaizDrive = $PastaDG
# Caminhos do Drive montados com [IO.Path]::Combine, não Join-Path: no Windows PowerShell
# 5.1 o Join-Path para com "não existe uma unidade com o nome 'H'" quando o Drive não está
# montado neste computador, e o instalador inteiro caía em vez de só avisar no passo 3.
# {origem}: o conector (1.3.4 em diante) troca pelo nome do escritório de origem do cliente, em MAIÚSCULAS e sem acento.
$Clientes = [IO.Path]::Combine($RaizDrive, '{origem}', 'CLIENTE BANCÁRIO')
$Base = [IO.Path]::Combine($RaizDrive, 'BASE DE CONHECIMENTO')

# ── 1. agentes ───────────────────────────────────────────────────────────────
Passo 'Agentes clonados'
$Destino = Join-Path $env:USERPROFILE '.claude\agents'
CriarPasta $Destino
$clones = @(Get-ChildItem -Path $Agentes -Filter '*-dg.md' -File | Sort-Object Name)
if (-not $clones.Count) { throw "Nenhum agente em $Agentes." }
$nomes = @()
foreach ($f in $clones) {
  $m = Select-String -Path $f.FullName -Pattern '^name:\s*([a-z0-9-]+)\s*$' -List
  if (-not $m) { throw "$($f.Name) sem 'name:' no cabeçalho." }
  $nome = $m.Matches[0].Groups[1].Value
  if ("$nome.md" -ne $f.Name -or -not $nome.EndsWith('-dg')) { throw "$($f.Name): o 'name:' ($nome) tem de ser o nome do arquivo e terminar em -dg." }
  $nomes += $nome
  if ($Simular) { Faria "copiar $($f.Name)" } else { Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $Destino $f.Name) -Force }
}
Ok "$($clones.Count) agentes: $($nomes -join ', ')"
# Agentes do kit que NÃO passam pela ponte (trabalham só com o pedido, sem pasta do cliente), como o de
# prazos das publicações: são instalados e liberados na sessão, mas não entram no ponte.json.
$Gerais = Join-Path $Repo 'agentes\geral'
$nomesGerais = @()
if (Test-Path $Gerais) {
  foreach ($f in @(Get-ChildItem -Path $Gerais -Filter '*-dg.md' -File | Sort-Object Name)) {
    $m = Select-String -Path $f.FullName -Pattern '^name:\s*([a-z0-9-]+)\s*$' -List
    if (-not $m -or "$($m.Matches[0].Groups[1].Value).md" -ne $f.Name) { throw "$($f.Name): o 'name:' tem de ser o nome do arquivo." }
    $nomesGerais += $m.Matches[0].Groups[1].Value
    if ($Simular) { Faria "copiar $($f.Name)" } else { Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $Destino $f.Name) -Force }
  }
  if ($nomesGerais.Count) { Ok "Fora da ponte: $($nomesGerais -join ', ')" }
}
foreach ($a in @('porteiro-dg', 'arquivista-dg', 'mensageiro-dg', 'orquestrador')) {
  $origem = Join-Path $DaPonte "$a.md"
  if (-not (Test-Path $origem)) { Aviso "Não achei $origem"; continue }
  if ($Simular) { Faria "copiar $a.md" } else { Copy-Item -LiteralPath $origem -Destination (Join-Path $Destino "$a.md") -Force }
}
Ok 'Agentes da ponte atualizados (Porteiro, Arquivista, Mensageiro, orquestrador)'

# ── 2. scripts ───────────────────────────────────────────────────────────────
Passo 'Scripts dos agentes'
CriarPasta $Raiz
CriarPasta (Join-Path $Raiz 'scripts')
CriarPasta (Join-Path $Raiz 'trabalho')
if (Test-Path $Scripts) {
  $arquivos = @(Get-ChildItem -Path $Scripts -File -Recurse | Where-Object { $_.FullName -notmatch '\\__pycache__\\' })
  foreach ($f in $arquivos) {
    $rel = $f.FullName.Substring($Scripts.Length).TrimStart('\')
    $para = Join-Path (Join-Path $Raiz 'scripts') $rel
    if ($Simular) { continue }
    New-Item -ItemType Directory -Force -Path (Split-Path $para) | Out-Null
    Copy-Item -LiteralPath $f.FullName -Destination $para -Force
  }
  if ($Simular) { Faria "copiar $($arquivos.Count) arquivos para $Raiz\scripts" } else { Ok "$($arquivos.Count) arquivos em $Raiz\scripts" }
} else { Aviso "Não achei ${Scripts}: os agentes vão falhar ao chamar os scripts." }

# ── 3. pastas do Drive ───────────────────────────────────────────────────────
Passo 'Pastas no Drive'
if (Test-Path -LiteralPath $RaizDrive) {
  CriarPasta $Base
  Ok "Clientes em: $Clientes ({origem} = escritório de origem do cliente; o conector cria no primeiro cliente de cada origem)"
} else { Aviso "A pasta $RaizDrive não está acessível. Confira o Drive compartilhado DG BRASIL no Google Drive para computador (ou passe -PastaDG) e rode de novo." }

# ── 4. quem assina ───────────────────────────────────────────────────────────
Passo 'Dados do escritório (quem assina)'
$Escritorio = Join-Path $Raiz 'escritorio.json'
if (Test-Path $Escritorio) {
  Ok "Mantido o $Escritorio que já existe"
} else {
  $exemplo = Join-Path $Repo 'agentes\escritorio.exemplo.json'
  if ($Simular) { Faria "criar $Escritorio a partir do exemplo" }
  elseif (Test-Path $exemplo) { Copy-Item -LiteralPath $exemplo -Destination $Escritorio; Aviso "Criado $Escritorio com dados FICTÍCIOS. Preencha com os dados reais do escritório antes de gerar peça ou kit." }
}

# ── 5. ponte.json ────────────────────────────────────────────────────────────
Passo 'Ponte (ponte.json)'
$Ponte = Join-Path $env:APPDATA 'DGBrasil\ponte.json'
$ficha = 'FICHA_REVISAO_*.md'
$minuta = @('MINUTA_*.docx', 'MINUTA_*.pdf', 'Memoria_Calculo_*.xlsx', 'MEMORIA_CALCULO_*.xlsx', $ficha)
$trazer = @{
  # DANO_MATERIAL_*.json (17/12/2026): o conector lê e anexa à análise, só para consulta (o "cabe ação?" é da Clara rápida, 110); não vira documento.
  # TRIAGEM_HISCON_*.json (17/12/2026): a resposta da Clara rápida; o conector lê e anexa à análise, não vira documento.
  'clara-rapida-dg'     = @('TRIAGEM_HISCON_*.json')
  'clara-hiscon-dg'     = @('ROTEIRO_CONSIGNADO_*.html', 'ROTEIRO_CONSIGNADO_*.pdf', 'TETO_NORMATIVO_*.html', 'TETO_NORMATIVO_*.pdf', 'DANO_MATERIAL_*.json', $ficha)
  'lucas-procuracao-dg' = @('Procuracao_*.pdf', 'Declaracao_Hipossuficiencia_*.pdf', 'Contrato_Honorarios_*.pdf', 'Declaracao_Residencia_*.pdf', $ficha)
  'alice-inicial-dg'    = $minuta + @('PARECER_*.docx', 'TABELA_*.docx', 'TABELA_*.xlsx')
  'vera-viabilidade-dg' = @('PARECER_VIABILIDADE_*.html', 'PARECER_VIABILIDADE_*.pdf', $ficha)
}
if (Test-Path $Ponte) {
  $cfg = Get-Content -Raw -Encoding UTF8 $Ponte | ConvertFrom-Json
} else {
  CriarPasta (Split-Path $Ponte)
  $cfg = [pscustomobject]@{ raizes_permitidas = @(); pasta_pelo_nome = $false; antivirus = $true; agentes = [pscustomobject]@{} }
}
$raizes = @()
if ($cfg.PSObject.Properties['raiz_permitida'] -and $cfg.raiz_permitida) { $raizes += $cfg.raiz_permitida; $cfg.PSObject.Properties.Remove('raiz_permitida') }
if ($cfg.PSObject.Properties['raizes_permitidas']) { $raizes += @($cfg.raizes_permitidas) }
if ($RaizDrive -ne $RaizAntiga) { $raizes = @($raizes | Where-Object { $_ -ne $RaizAntiga }) }
if ($raizes -notcontains $RaizDrive) { $raizes += $RaizDrive }
$cfg | Add-Member -NotePropertyName raizes_permitidas -NotePropertyValue @($raizes) -Force
if (-not $cfg.PSObject.Properties['agentes']) { $cfg | Add-Member -NotePropertyName agentes -NotePropertyValue ([pscustomobject]@{}) }
foreach ($nome in $nomes) {
  $padroes = if ($trazer.ContainsKey($nome)) { $trazer[$nome] } else { $minuta }
  $entrada = [ordered]@{ pasta = @($Clientes); nome_da_pasta = 'cliente'; trazer = @($padroes); profundidade = 1; dados_do_cadastro = $true; criar_pasta = $true }
  $cfg.agentes | Add-Member -NotePropertyName $nome -NotePropertyValue $entrada -Force
}
if ((Test-Path $Ponte) -and -not $Simular) { Copy-Item -LiteralPath $Ponte -Destination "$Ponte.anterior" -Force }
GravarTexto $Ponte ($cfg | ConvertTo-Json -Depth 8)
Ok "$($nomes.Count) clones no ponte.json, na pasta $Clientes (o anterior ficou em ponte.json.anterior)"
Aviso 'A pasta dos clientes leva a origem: o DG Brasil precisa da migration 060 e o conector, da versão 1.3.4 ou mais nova. Sem isso, o trabalho para com o aviso, sem criar pasta.'

# ── 6. permissões da sessão do DG Brasil ─────────────────────────────────────
Passo 'Sessão do DG Brasil'
$Settings = Join-Path $Sessao '.claude\settings.json'
if (-not (Test-Path $Settings)) {
  Aviso "Não achei $Settings. Instale o conector do DG Brasil neste computador (docs/mcp/instalacao.md) e rode de novo."
} else {
  $s = Get-Content -Raw -Encoding UTF8 $Settings | ConvertFrom-Json
  $novas = @(
    "Read($(Regra $RaizDrive)/**)", "Edit($(Regra $RaizDrive)/**)",
    'Read(//c/DGBrasil/agentes/**)', 'Edit(//c/DGBrasil/agentes/trabalho/**)',
    # modelos de recurso que o Rafael lê (só leitura; não é pasta de cliente)
    'Read(//g/Meu Drive/BASE DE CONHECIMENTO CLAUDE/**)',
    # o orquestrador pede a análise do caso como outro trabalho (081, conector 1.4.0)
    'mcp__dg-brasil__pedir_analise'
  )
  $allow = @($s.permissions.allow)
  if ($novas -notcontains $RegrasAntigas[0]) { $allow = @($allow | Where-Object { $RegrasAntigas -notcontains $_ }) }
  foreach ($r in $novas) { if ($allow -notcontains $r) { $allow += $r } }
  # A Vigia tira da lista os agentes que não chama: os clones precisam ficar.
  $liberar = @(($nomes + $nomesGerais) | ForEach-Object { "Agent($_)" }) + @('Agent(orquestrador)')
  $deny = @(@($s.permissions.deny) | Where-Object { $liberar -notcontains $_ })
  $s.permissions.allow = $allow
  $s.permissions.deny = $deny
  if (-not $Simular) { Copy-Item -LiteralPath $Settings -Destination "$Settings.anterior" -Force }
  GravarTexto $Settings ($s | ConvertTo-Json -Depth 8)
  Ok 'Pastas dos clones liberadas na sessão (o anterior ficou em settings.json.anterior)'
}

# ── 7. conferência do orquestrador ───────────────────────────────────────────
# Só lê: confere se a tabela do orquestrador está igual ao kit instalado. Nunca aborta a instalação.
Passo 'Conferência do orquestrador'
$Conferir = Join-Path $PSScriptRoot 'conferir-orquestrador.mjs'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Aviso 'Node não encontrado: a conferência do orquestrador não rodou. Instale o Node 22 ou mais novo e rode de novo.'
} elseif (-not (Test-Path $Conferir)) {
  Aviso "Não achei ${Conferir}: a conferência do orquestrador não rodou."
} else {
  if ($Simular) { Faria 'a conferência olha os agentes já instalados, não os que esta simulação copiaria' }
  try {
    & node $Conferir (Join-Path $DaPonte 'orquestrador.md') --repo $Repo
    if ($LASTEXITCODE -eq 0) { Ok 'Orquestrador igual ao kit' }
    else { Aviso "A conferência do orquestrador achou problemas (acima, código $LASTEXITCODE). A instalação seguiu: acerte a tabela do orquestrador ou o kit e rode de novo." }
  } catch {
    Aviso "A conferência do orquestrador falhou: $($_.Exception.Message). A instalação seguiu."
  }
}

Write-Host ''
Write-Host 'Pronto.' -ForegroundColor Green
Write-Host '  - No DG Brasil (Agentes), o campo "Agente no Claude Code" de cada agente passa a ser o nome com -dg (ex.: clara-hiscon-dg).'
Write-Host '  - Feche e abra de novo a janela "DG Brasil - Vigia" para ela enxergar os agentes novos.'
Write-Host "  - Confira o $Escritorio (quem assina)."
