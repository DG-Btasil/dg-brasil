# DG Brasil — conectar este computador do escritório (Roadmap 2.0)
#
# Uso (PowerShell, como a pessoa que vai usar o Claude Code):
#   irm https://app.dgbrasil.adv.br/executor/instalar.ps1 | iex
#
# O que faz, nesta ordem:
#   1. confere o Node.js (22 ou mais novo) e o Claude Code, e instala o leitor de
#      PDF (Poppler, pelo winget) e os pacotes do Python dos agentes se faltarem;
#   2. baixa o conector do DG Brasil para C:\DGBrasil\executor;
#   3. pede o TOKEN gerado no DG Brasil (DG Brasil → Computador do escritório)
#      e grava em %APPDATA%\DGBrasil\executor.json (só esta conta do Windows lê);
#   4. prepara a pasta de sessão C:\DGBrasil\sessao com as permissões seguras;
#   5. ponte com os agentes da máquina (docs/ponte.md): ponte.json, permissões
#      das pastas dos clientes e os agentes Porteiro, Arquivista e Mensageiro;
#   6. prepara a configuração própria do Claude Code para o DG Brasil
#      (C:\DGBrasil\claude-team), que entra com a conta do plano comercial;
#   7. cria os atalhos na área de trabalho: "DG Brasil - Vigia" (processa a fila
#      sozinha a cada 30 minutos enquanto estiver aberta, e na hora quando alguém
#      clica em "Verificar agora" no DG Brasil), "DG Brasil - Sessão" e
#      "DG Brasil - Entrar no Claude" (login, uma vez);
#   8. roda o diagnóstico.
# Nada aqui mexe em outras pastas, nos agendamentos atuais nem no Claude Code
# fora da pasta de sessão. Pode rodar de novo para atualizar.
# Pasta dos clientes no computador: o Drive compartilhado DG BRASIL, achado dentro da
# unidade do Google Drive para computador (qualquer letra). Com mais de uma conta:
# $env:DG_BRASIL_PASTA_DRIVE, que também tem de ser um Drive compartilhado do Google Drive.

$ErrorActionPreference = 'Stop'
$Base = if ($env:DG_BRASIL_URL) { $env:DG_BRASIL_URL.TrimEnd('/') } else { 'https://app.dgbrasil.adv.br' }
$Root = 'C:\DGBrasil'
$ExeDir = Join-Path $Root 'executor'
$Exe = Join-Path $ExeDir 'dg-executor.mjs'
$Sessao = Join-Path $Root 'sessao'
$Trabalhos = Join-Path $Sessao 'trabalhos'
$CfgDir = Join-Path $env:APPDATA 'DGBrasil'
$Cfg = Join-Path $CfgDir 'executor.json'
# Configuração própria do Claude Code para as sessões do DG Brasil (LGPD, política
# de privacidade 1.0, seção 6): dado de cliente só vai ao provedor de IA sob
# contrato comercial. Os atalhos abrem com CLAUDE_CONFIG_DIR apontando para cá,
# logada na conta do plano comercial (Team ou Enterprise); o resto do Claude Code
# deste computador continua na conta de sempre.
$ContaDG = Join-Path $Root 'claude-team'
$Utf8 = New-Object System.Text.UTF8Encoding $false

function Passo($texto) { Write-Host "`n==> $texto" -ForegroundColor Cyan }
function Ok($texto) { Write-Host "    OK  $texto" -ForegroundColor Green }
function Aviso($texto) { Write-Host "    AVISO  $texto" -ForegroundColor Yellow }
function Falha($texto) { Write-Host "    ERRO  $texto" -ForegroundColor Red; throw $texto }
function Gravar($caminho, $conteudo) { [System.IO.File]::WriteAllText($caminho, $conteudo, $Utf8) }
# Caminho do Windows no formato das regras do Claude Code: H:\A\B -> //h/A/B
function Regra($caminho) { $c = $caminho.TrimEnd('\'); '//' + $c.Substring(0, 1).ToLower() + ($c.Substring(2) -replace '\\', '/') }

# ── Drive compartilhado DG BRASIL ────────────────────────────────────────────
# Só vale a pasta que está DENTRO da unidade do Google Drive para computador, em
# "Drives compartilhados" (ou "Shared drives", com o Windows em inglês). Uma pasta comum
# chamada DG BRASIL em outro disco, pendrive ou unidade de rede nunca é escolhida.
# A unidade do Google é reconhecida por três coisas juntas: o programa GoogleDriveFS
# rodando, o volume aparecer no Win32_Volume (que não lista unidade de rede nem subst)
# e o rótulo "Google Drive" que o programa põe nele. Mesma regra no
# apps/executor/scripts/instalar-agentes-bancario.ps1.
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

Write-Host "DG Brasil — conectar o computador do escritório ($Base)" -ForegroundColor White

Passo 'Conferindo o Node.js e o Claude Code'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Falha 'Node.js não encontrado. Instale a versão LTS em https://nodejs.org e rode este comando de novo.' }
$versao = (& node --version).TrimStart('v')
if ([int]($versao.Split('.')[0]) -lt 22) { Falha "Node.js $versao é antigo. Instale a versão 22 ou mais nova (https://nodejs.org)." }
Ok "Node.js $versao"
if (Get-Command claude -ErrorAction SilentlyContinue) { Ok 'Claude Code instalado' } else { Aviso 'Claude Code não encontrado neste terminal. Instale e faça login antes de processar os trabalhos.' }

# Leitor de PDF (Poppler): o Claude Code usa o pdftoppm para abrir PDF. Sem ele, os
# agentes não leem o HISCON (rodada de 14/12/2026). Instala pelo winget, só para esta conta.
Passo 'Leitor de PDF (Poppler)'
function RecarregarPath { $env:Path = @([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User')) -join ';' }
if (Get-Command pdftoppm -ErrorAction SilentlyContinue) { Ok 'pdftoppm encontrado' }
elseif (Get-Command winget -ErrorAction SilentlyContinue) {
  & winget install --id oschwartz10612.Poppler --exact --silent --accept-package-agreements --accept-source-agreements | Out-Null
  RecarregarPath
  if (Get-Command pdftoppm -ErrorAction SilentlyContinue) { Ok 'Poppler instalado (feche e abra as janelas do DG Brasil para elas enxergarem)' }
  else { Aviso 'Não consegui instalar o Poppler pelo winget. Rode: winget install oschwartz10612.Poppler. Sem ele, os agentes não abrem PDF.' }
}
else { Aviso 'Sem o winget para instalar o Poppler. Instale o "App Installer" da Microsoft Store e rode este comando de novo. Sem ele, os agentes não abrem PDF.' }

# Pacotes do Python dos scripts dos agentes (C:\DGBrasil\agentes\scripts): roteiro em
# PDF (reportlab), páginas do PDF em imagem (pypdfium2), PDF em texto, planilha, Word e
# gráfico. Sem eles a Clara não gera o roteiro (rodada de 14/12/2026). Os agentes chamam
# "python": os pacotes vão para esse mesmo Python, só para esta conta (--user).
Passo 'Pacotes do Python dos agentes'
$PyCmd = Get-Command python -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch '\\WindowsApps\\' } | Select-Object -First 1
# @( ) por fora: um if que devolve um item só viraria texto, e $PyBase[0] seria a letra C.
$PyBase = @(if ($PyCmd) { $PyCmd.Source } elseif (Get-Command py -ErrorAction SilentlyContinue) { 'py', '-3' })
function RodarPython([string[]]$Argumentos) {
  $PyExe = $PyBase[0]; $PyAntes = @($PyBase | Select-Object -Skip 1)
  try { & $PyExe @($PyAntes + $Argumentos) 2>$null } catch { }
}
# Imprime, um por linha, os módulos que não estão instalados (sem aspas: o PowerShell 5.1 as perde).
$PyCodigoFaltam = 'import importlib.util as u, sys; [print(m) for m in sys.argv[1:] if not u.find_spec(m)]'
$PyModulos = @('reportlab', 'pypdfium2', 'pdfplumber', 'openpyxl', 'docx', 'matplotlib')
if ($PyBase.Count -eq 0) {
  Aviso 'Python não encontrado. Instale o Python 3.12 ou mais novo (https://www.python.org, marcando "Add python.exe to PATH") e rode este comando de novo. Sem ele, a Clara não gera o roteiro.'
} else {
  $PyFaltam = @(RodarPython (@('-c', $PyCodigoFaltam) + $PyModulos) | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
  if ($PyFaltam.Count -eq 0) { Ok "Pacotes do Python presentes ($($PyBase -join ' '))" }
  else {
    $PyPip = @($PyFaltam | ForEach-Object { if ($_ -eq 'docx') { 'python-docx' } else { $_ } })
    # Duas tentativas: o pip às vezes falha na primeira (download ou arquivo em uso) e passa na segunda.
    $PyAinda = $PyFaltam
    foreach ($PyTentativa in 1..2) {
      $PyPipAinda = @($PyAinda | ForEach-Object { if ($_ -eq 'docx') { 'python-docx' } else { $_ } })
      RodarPython (@('-m', 'pip', 'install', '--user', '--quiet', '--disable-pip-version-check') + $PyPipAinda) | Out-Null
      $PyAinda = @(RodarPython (@('-c', $PyCodigoFaltam) + $PyFaltam) | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
      if ($PyAinda.Count -eq 0) { break }
    }
    if ($PyAinda.Count -eq 0) { Ok "Pacotes do Python instalados: $($PyPip -join ', ')" }
    else { Aviso "Não consegui instalar: $($PyAinda -join ', '). Rode: python -m pip install --user $($PyPip -join ' '). Sem eles, a Clara não gera o roteiro." }
  }
}

Passo 'Procurando o Drive compartilhado DG BRASIL no Google Drive'
$PastaDG = $null
if ($env:DG_BRASIL_PASTA_DRIVE) {
  $PastaDG = $env:DG_BRASIL_PASTA_DRIVE.TrimEnd('\')
  if (-not (DriveCompartilhadoDG $PastaDG)) { Falha "$PastaDG (DG_BRASIL_PASTA_DRIVE) não é um Drive compartilhado do Google Drive para computador. Confira o caminho ou apague a variável." }
  Ok $PastaDG
} else {
  $achadas = AcharDriveDG
  if ($achadas.Count -eq 1) { $PastaDG = $achadas[0]; Ok $PastaDG }
  elseif ($achadas.Count -gt 1) { Falha "Achei o Drive compartilhado DG BRASIL em mais de uma conta do Google Drive ($($achadas -join '; ')). Defina qual usar em `$env:DG_BRASIL_PASTA_DRIVE e rode de novo." }
  else { Aviso 'Não achei o Drive compartilhado DG BRASIL. Abra o Google Drive para computador, entre com a conta do Workspace do DG Brasil e rode este comando de novo. Até lá, os agentes não acessam a pasta dos clientes.' }
}

Passo 'Baixando o conector do DG Brasil'
New-Item -ItemType Directory -Force -Path $ExeDir, $Trabalhos, (Join-Path $Sessao '.claude'), $CfgDir | Out-Null
Invoke-WebRequest -UseBasicParsing -Uri "$Base/executor/dg-executor.mjs" -OutFile $Exe
Ok $Exe

Passo 'Token deste computador'
$token = $env:DG_BRASIL_TOKEN
# Reinstalação: se este computador já tem um token para este endereço, a pessoa
# escolhe entre MANTER e TROCAR. O site de teste e o de uso real ficam no mesmo
# endereço: sem a pergunta, o token do teste era reaproveitado em silêncio depois
# da virada e o computador parava de conectar sem ninguém saber por quê.
# Sem ninguém para responder: $env:DG_BRASIL_MANTER_TOKEN = '1' mantém sem
# perguntar; $env:DG_BRASIL_TOKEN = 'dgx_...' troca sem perguntar.
# As frases novas abaixo não têm acento de propósito: o script chega por
# "irm | iex" e o PowerShell 5.1 pode estragar os acentos na tela.
if (-not $token -and (Test-Path $Cfg)) {
  $tokenAnterior = $null
  try {
    $anteriorCfg = Get-Content -Raw -Encoding UTF8 $Cfg | ConvertFrom-Json
    if ($anteriorCfg.token -and "$($anteriorCfg.token)".StartsWith('dgx_') -and "$($anteriorCfg.url)".TrimEnd('/') -eq $Base) {
      $tokenAnterior = "$($anteriorCfg.token)"
    }
  } catch { Aviso 'Não deu para ler a configuração anterior; o token será pedido.' }
  Remove-Variable anteriorCfg -ErrorAction SilentlyContinue
  if ($tokenAnterior) {
    $manter = $env:DG_BRASIL_MANTER_TOKEN -eq '1'
    if (-not $manter) {
      $inicio = $tokenAnterior.Substring(0, [Math]::Min(8, $tokenAnterior.Length))
      Write-Host "    Este computador tem um token guardado ($inicio...)."
      Write-Host '    Se o DG Brasil saiu do teste e entrou em uso real, o token de antes deixou de valer: escolha T.'
      $resposta = ''
      try { $resposta = Read-Host '    Tecle M para manter o token atual ou T para trocar por um novo [M]' } catch { $resposta = '' }
      $manter = -not ("$resposta".Trim().ToUpper().StartsWith('T'))
      Remove-Variable inicio, resposta -ErrorAction SilentlyContinue
    }
    if ($manter) {
      $token = $tokenAnterior
      Ok 'Token deste computador mantido'
    } else {
      Aviso 'O token guardado vai ser trocado pelo que for colado agora.'
    }
  }
  Remove-Variable tokenAnterior, manter -ErrorAction SilentlyContinue
}
if (-not $token) {
  Write-Host '    No DG Brasil: DG Brasil → Computador do escritório → Autorizar computador → Gerar token.'
  $seguro = Read-Host '    Cole o token (dgx_...) e tecle Enter' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
  try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
$token = $token.Trim()
if (-not $token.StartsWith('dgx_')) { Falha 'O token começa com "dgx_". Gere de novo no DG Brasil e cole o texto inteiro.' }
# "Verificar agora": com $env:DG_BRASIL_ESPERAR_FILA = '1', a Vigia também acorda
# sozinha quando entra trabalho novo na fila (padrão: só o botão e os 30 min).
# Sem a variável, vale o que já estava neste computador.
$esperarFila = $false
if ($env:DG_BRASIL_ESPERAR_FILA) { $esperarFila = $env:DG_BRASIL_ESPERAR_FILA -eq '1' }
elseif (Test-Path $Cfg) {
  try { $esperarFila = ((Get-Content -Raw -Encoding UTF8 $Cfg | ConvertFrom-Json).esperar_fila -eq $true) } catch { }
}
$config = [ordered]@{ url = $Base; token = $token; pasta_trabalhos = $Trabalhos; esperar_fila = $esperarFila } | ConvertTo-Json
Gravar $Cfg $config
try {
  # Só a conta atual do Windows lê o arquivo do token.
  & icacls $Cfg /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
} catch { Aviso 'Não foi possível restringir as permissões do arquivo do token.' }
Ok $Cfg
Remove-Variable token, config -ErrorAction SilentlyContinue

Passo 'Preparando a pasta de sessão (permissões seguras)'
$mcp = [ordered]@{ mcpServers = [ordered]@{ 'dg-brasil' = [ordered]@{ type = 'stdio'; command = 'node'; args = @($Exe, 'mcp') } } } | ConvertTo-Json -Depth 6
Gravar (Join-Path $Sessao '.mcp.json') $mcp
# Isolamento da sessão (QA máquina principal, MP-05): uma lista de conectores
# proibidos não basta, porque cada conector novo do claude.ai entraria liberado.
# Por isso, três camadas:
#   1. "disableClaudeAiConnectors": nenhum conector do claude.ai carrega nesta pasta;
#   2. os atalhos abrem o Claude Code com --strict-mcp-config, que só carrega o
#      servidor dg-brasil (nem os servidores MCP do usuário, como o "djen");
#   3. o "deny" continua, como reserva, e é MESCLADO: regras que alguém
#      acrescentou à mão neste computador não se perdem ao rodar o instalador.
$Settings = Join-Path $Sessao '.claude\settings.json'
$allow = @(
  'mcp__dg-brasil__listar_trabalhos', 'mcp__dg-brasil__ver_trabalho', 'mcp__dg-brasil__ver_caso',
  'mcp__dg-brasil__ver_processo', 'mcp__dg-brasil__listar_documentos', 'mcp__dg-brasil__baixar_documentos',
  'mcp__dg-brasil__consultar_teses', 'mcp__dg-brasil__listar_referencias', 'mcp__dg-brasil__abrir_referencia',
  'mcp__dg-brasil__informar_progresso', 'mcp__dg-brasil__entregar_analise', 'mcp__dg-brasil__entregar_minuta',
  'mcp__dg-brasil__pedir_analise',
  'mcp__dg-brasil__propor', 'mcp__dg-brasil__concluir_trabalho', 'mcp__dg-brasil__informar_falha',
  'mcp__dg-brasil__devolver_trabalho', 'mcp__dg-brasil__reservar_trabalho', 'mcp__dg-brasil__roteiro_vigia',
  'Read(./trabalhos/**)', 'Edit(./trabalhos/**)',
  # "Verificar agora" (docs/mcp/instalacao.md, seção 6): no fim de cada rodada a
  # Vigia pergunta se já há espera e deixa o "esperar" em segundo plano. SÓ estas
  # duas linhas exatas (nada de Bash(node *)): o Claude Code compara o comando
  # inteiro, com barras normais, como o roteiro_vigia manda escrever.
  'Bash(node C:/DGBrasil/executor/dg-executor.mjs esperar --situacao)',
  'Bash(node C:/DGBrasil/executor/dg-executor.mjs esperar)',
  'PowerShell(node C:/DGBrasil/executor/dg-executor.mjs esperar --situacao)',
  'PowerShell(node C:/DGBrasil/executor/dg-executor.mjs esperar)'
)
# Ponte com os agentes da máquina (docs/ponte.md). Os agentes do escritório
# trabalham na pasta do cliente no G:, na pasta de trabalho deles e com os
# scripts deles. Para pular (só o fluxo entrada/saida): $env:DG_BRASIL_PONTE = '0'.
$ComPonte = $env:DG_BRASIL_PONTE -ne '0'
$Ponte = Join-Path $CfgDir 'ponte.json'
# Nomes com acento montados por código: o script chega por "irm | iex" e o
# PowerShell 5.1 pode ler o texto numa codificação que estraga os acentos.
$Trav = [char]0x2014; $Cced = [char]0x00C7; $Atil = [char]0x00C3; $Otil = [char]0x00D5; $Oagudo = [char]0x00D3; $cMin = [char]0x00E7; $aMin = [char]0x00E3
$Novos = '000. PASTA CLIENTES NOVOS'
$ComProcesso = "01. ADVOCACIA $Trav CLIENTES"
if ($ComPonte) {
  $allow += @(
    'mcp__dg-brasil__ver_ponte', 'mcp__dg-brasil__verificar_arquivos',
    'mcp__dg-brasil__copiar_para_pasta_do_cliente', 'mcp__dg-brasil__trazer_da_pasta_do_cliente',
    # pastas dos clientes (as raízes do ponte.json)
    # Caminho absoluto no Windows: "//g/..." (letra minúscula, sem dois-pontos). Gravar
    # é a regra Edit (Write(...) não vale para nada). code.claude.com/docs/en/permissions
    "Read(//g/Meu Drive/$Novos/**)", "Edit(//g/Meu Drive/$Novos/**)",
    "Read(//g/Meu Drive/$ComProcesso/**)", "Edit(//g/Meu Drive/$ComProcesso/**)",
    # agentes clonados do DG Brasil (docs/agentes/clonagem): pasta dos clientes, base de
    # conhecimento, scripts e pasta de trabalho. Quem instala os clones e os põe no
    # ponte.json é o apps/executor/scripts/instalar-agentes-bancario.ps1.
    # Desde 30/11/2026 a pasta fica no Drive compartilhado do Workspace ($PastaDG, logo abaixo).
    'Read(//c/DGBrasil/agentes/**)', 'Edit(//c/DGBrasil/agentes/trabalho/**)',
    'Read(//g/Meu Drive/BASE DE CONHECIMENTO CLAUDE/**)',
    # modelos e bases que os redatores leem (só leitura)
    "Read(//g/Meu Drive/Modelos - Peti$cMin$($aMin)o Inicial Fraude Consignado INSS/**)",
    "Read(//g/Meu Drive/05. FORMA$Cced$($Atil)O E PROJETOS/LIVES SECRETAS/**)",
    'Read(//g/Meu Drive/**/FLUXOGRAMA AGENTES/**)',
    "Read(//g/Meu Drive/02. ADVOCACIA $Trav MODELOS E PETI$Cced$($Otil)ES/**)",
    # jurisprudência já conferida (os redatores acrescentam)
    'Read(//g/Meu Drive/**/JURISPRUDENCIAS_VERIFICADAS_*.md)', 'Edit(//g/Meu Drive/**/JURISPRUDENCIAS_VERIFICADAS_*.md)',
    # arquivos e scripts dos agentes neste computador
    'Read(~/.claude/agents/**)', 'Read(~/.claude/scripts/**)', 'Read(~/.claude/docs/**)', 'Read(~/.claude/skills/**)',
    # pasta de trabalho dos agentes e registro_pecas.csv (trava contra peça repetida)
    'Read(~/agentes-juridicos/**)', 'Edit(~/agentes-juridicos/**)',
    # o que os agentes rodam: Python e os .ps1 do escritório (o Word por COM sai daqui)
    'Bash(python *)', 'Bash(py *)', 'Bash(powershell -NoProfile -ExecutionPolicy Bypass -File *)', 'Bash(powershell -File *)',
    'PowerShell(python *)', 'PowerShell(py *)', 'PowerShell(powershell -NoProfile -ExecutionPolicy Bypass -File *)',
    'PowerShell(Get-ChildItem *)', 'PowerShell(Test-Path *)', 'PowerShell(Copy-Item *)', 'PowerShell(Get-Item *)', 'PowerShell(New-Item *)'
  )
  # Sem o Drive compartilhado confirmado, nenhuma pasta "DG BRASIL" é liberada.
  if ($PastaDG) { $allow += @("Read($(Regra $PastaDG)/**)", "Edit($(Regra $PastaDG)/**)") }
}
$deny = @(
  'Read(~/AppData/Roaming/DGBrasil/**)',
  'WebFetch', 'WebSearch',
  'mcp__claude_ai_*',
  'mcp__claude_ai_Gmail__*', 'mcp__claude_ai_Chat_Juridico_MCP__*', 'mcp__claude_ai_ADVBOX__*',
  'mcp__claude_ai_Google_Drive__*', 'mcp__claude_ai_Notion__*', 'mcp__claude_ai_APOGEU_DJEN__*',
  'mcp__claude_ai_Calendly__*', 'mcp__claude_ai_Claude_Docs__*', 'mcp__claude_ai_Google_Calendar__*',
  'mcp__claude_ai_Metricool_Social_Media_Management__*', 'mcp__claude_ai_Supermetrics_Marketing_Analytics__*',
  'mcp__claude_ai_TikTok_for_Business__*', 'mcp__djen'
)
# Internet (decisão de Barbara, 10/11/2026): com a ponte, os agentes conferem a
# jurisprudência no portal oficial e o BACEN. WebFetch e WebSearch saem do
# bloqueio (no Claude Code o bloqueio vence a liberação) e entram como liberados,
# para a vigia não parar pedindo confirmação. A regra do roteiro continua: nunca
# pôr dado do cliente numa busca ou num endereço.
$Internet = @('WebFetch', 'WebSearch')
if ($ComPonte) {
  $deny = @($deny | Where-Object { $Internet -notcontains $_ })
  $allow += $Internet
}
# Economia de assinatura (11/11/2026): a sessão relê a lista de TODOS os agentes
# de ~/.claude/agents em cada pedido ao modelo (medido: 95 mil tokens por pedido,
# metade só dessa lista). Nesta pasta, os agentes que a Vigia não chama ficam no
# "deny", o que os tira da lista: 48 mil tokens por pedido. Ficam os da ponte
# (ponte.json, ou a lista padrão abaixo), Porteiro, Arquivista, Mensageiro e os de
# teste. Outro agente local para o DG Brasil chamar: ponha no ponte.json ou em
# $env:DG_BRASIL_AGENTES_EXTRA = 'nome1,nome2' e rode o instalador de novo.
$Redatores = @('alice-inicial', 'atlas-revisional', 'vicente-agregados', 'murilo-replica', 'pedro-provas', 'laura-emenda',
               'gabriel-embargos', 'rafael-recurso', 'paulo-agravo', 'beatriz-cumprimento', 'teresa-audiencia')
$ManterAgentes = @('porteiro-dg', 'arquivista-dg', 'mensageiro-dg', 'orquestrador', 'intimacao-dg', 'analista-teste', 'kit-cliente-teste', 'orquestrador-teste')
if ($ComPonte) {
  $daPonte = @('clara-hiscon', 'lucas-procuracao') + $Redatores
  if (Test-Path $Ponte) {
    try { $daPonte = @((Get-Content -Raw -Encoding UTF8 $Ponte | ConvertFrom-Json).agentes.PSObject.Properties.Name) }
    catch { Aviso 'Não deu para ler o ponte.json; a Vigia mantém a lista padrão de agentes.' }
  }
  $ManterAgentes += $daPonte
}
if ($env:DG_BRASIL_AGENTES_EXTRA) { $ManterAgentes += @($env:DG_BRASIL_AGENTES_EXTRA.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
$negarAgentes = @()
$PastaAgentes = Join-Path $env:USERPROFILE '.claude\agents'
if (Test-Path $PastaAgentes) {
  foreach ($f in Get-ChildItem -Path $PastaAgentes -Filter '*.md' -File) {
    $m = Select-String -Path $f.FullName -Pattern '^name:\s*[''"]?([A-Za-z0-9_.-]+)' -List
    if ($m) {
      $nome = $m.Matches[0].Groups[1].Value
      if ($ManterAgentes -notcontains $nome) { $negarAgentes += "Agent($nome)" }
    }
  }
}
# Agentes internos do Claude Code que a Vigia não usa (e que não devem substituir um agente local que falte).
$negarAgentes += @('Agent(general-purpose)', 'Agent(Explore)', 'Agent(Plan)', 'Agent(claude)', 'Agent(statusline-setup)', 'Agent(claude-code-guide)')
$deny += $negarAgentes
Ok "$(@($negarAgentes).Count) agentes fora da lista da Vigia (economia de assinatura); $(@($ManterAgentes | Sort-Object -Unique).Count) mantidos"
if (Test-Path $Settings) {
  try {
    $anterior = Get-Content -Raw -Encoding UTF8 $Settings | ConvertFrom-Json
    # Regras Agent(...) são refeitas a cada instalação (um agente que entrou na ponte volta).
    $extra = @($anterior.permissions.deny) | Where-Object { $_ -and ($deny -notcontains $_) -and -not ($ComPonte -and $Internet -contains $_) -and -not "$_".StartsWith('Agent(') }
    if ($extra) { $deny += $extra; Ok "Mantidas $(@($extra).Count) regra(s) de bloqueio acrescentadas neste computador" }
    Copy-Item $Settings "$Settings.anterior" -Force
  } catch { Aviso "Não deu para ler o settings.json anterior; ele foi guardado como settings.json.anterior." ; Copy-Item $Settings "$Settings.anterior" -Force }
}
$permissoes = [ordered]@{
  disableClaudeAiConnectors = $true
  # O servidor dg-brasil do .mcp.json desta pasta já vem aprovado: sem isso, a vigia
  # (aberta minimizada) fica parada no "aprovar servidor MCP?" e nunca conecta.
  enabledMcpjsonServers = @('dg-brasil')
  permissions = [ordered]@{ allow = $allow; deny = @($deny) }
} | ConvertTo-Json -Depth 6
Gravar $Settings $permissoes
Ok $Sessao

if ($ComPonte) {
  Passo 'Ponte com os agentes da máquina'
  if (Test-Path $Ponte) {
    Ok "Mantido o $Ponte que já existe (não é sobrescrito)"
  } elseif ($PastaDG) {
    # Computador novo: a ponte nasce só com o Drive compartilhado DG BRASIL e sem agentes.
    # Quem põe os agentes (os clones -dg, com a pasta de cada um) é o Setup em Sua conta e
    # sessões (instalar-agentes-bancario.ps1). Até 2026-12-14 ela nascia com as pastas
    # G:\Meu Drive\... e os agentes antigos do escritório (clara-hiscon, alice-inicial...),
    # que só existem no computador do escritório: em qualquer outro, o diagnóstico dava FALHA.
    $conteudo = [ordered]@{
      raizes_permitidas = @($PastaDG)
      pasta_pelo_nome = $false
      antivirus = $true
      agentes = [ordered]@{}
    } | ConvertTo-Json -Depth 8
    Gravar $Ponte $conteudo
    Ok "$Ponte (pasta $PastaDG; os agentes entram pelo Setup em Sua conta e sessões)"
  } else {
    # O ponte.json exige ao menos uma pasta: sem o Drive compartilhado, não é criado.
    Aviso "Sem o Drive compartilhado DG BRASIL, o $Ponte não foi criado. Abra o Google Drive para computador e rode este comando de novo."
  }
  # Os três agentes da ponte (Porteiro, Arquivista, Mensageiro): atualizados a cada instalação.
  New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE '.claude\agents') | Out-Null
  $faltam = @('porteiro-dg', 'arquivista-dg', 'mensageiro-dg')
  foreach ($a in $faltam) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$Base/executor/agentes/$a.md" -OutFile (Join-Path $env:USERPROFILE ".claude\agents\$a.md")
      Ok "Agente $a instalado em $env:USERPROFILE\.claude\agents"
    } catch { Aviso "Não deu para baixar o agente $a. Copie de docs/mcp/pilotos/agentes/$a.md para $env:USERPROFILE\.claude\agents." }
  }
}

Passo 'Conta do Claude do DG Brasil (plano comercial)'
# A pasta agents desta configuração é uma junção para a do usuário: a Vigia vê os
# mesmos agentes, e o que o instalador grava em ~/.claude/agents vale para os dois.
# Frases sem acento de propósito (o script chega por "irm | iex").
New-Item -ItemType Directory -Force -Path $ContaDG, $PastaAgentes | Out-Null
$AgentesConta = Join-Path $ContaDG 'agents'
if (-not (Test-Path $AgentesConta)) { & cmd /c mklink /J "$AgentesConta" "$PastaAgentes" | Out-Null }
if (Test-Path $AgentesConta) { Ok "$ContaDG (agentes de $PastaAgentes)" } else { Aviso "Nao deu para ligar $AgentesConta a $PastaAgentes." }
if (Test-Path (Join-Path $ContaDG '.credentials.json')) {
  Ok 'Login feito nesta configuracao (confira a conta com /status na Vigia)'
} else {
  Aviso 'Falta o login: abra o atalho "DG Brasil - Entrar no Claude" e entre com a conta do plano comercial (Team ou Enterprise). Nunca com conta pessoal.'
}

Passo 'Atalhos na área de trabalho'
# "DG Brasil - Sessão": modo assistido (a pessoa digita /mcp__dg-brasil__trabalhos).
# "DG Brasil - Vigia": processa a fila sozinha a cada 30 minutos enquanto estiver
# aberta (uma pessoa abre de manhã e fecha no fim do dia), e na hora quando
# alguém clica em "Verificar agora" no DG Brasil. Tudo continua indo para
# Revisões: só a aprovação de um advogado produz efeito.
# Os dois abrem com --strict-mcp-config: só o servidor dg-brasil carrega.
$Isolado = 'claude --strict-mcp-config --mcp-config .mcp.json'
$Loop = '/loop 30m Use a ferramenta roteiro_vigia do servidor dg-brasil e siga exatamente o roteiro que ela devolver.'
try {
  $desktop = [Environment]::GetFolderPath('Desktop')
  $shell = New-Object -ComObject WScript.Shell
  foreach ($a in @(
      @{ nome = 'DG Brasil - Sessão'; cmd = $Isolado; desc = 'Abre o Claude Code para processar a fila do DG Brasil (modo assistido)' },
      # O prompt vem ANTES das opções: --mcp-config aceita vários arquivos e, depois
      # dele, o texto do /loop era lido como outro arquivo de configuração ("MCP
      # config file not found") e o Claude Code saía na hora (Frente B, 10/11/2026).
      @{ nome = 'DG Brasil - Vigia'; cmd = "claude '$Loop' --strict-mcp-config --mcp-config .mcp.json"; desc = 'Abre o Claude Code processando a fila do DG Brasil a cada 30 minutos' },
      # Login na conta do plano comercial (uma vez; para trocar de conta, /login).
      @{ nome = 'DG Brasil - Entrar no Claude'; cmd = 'claude'; desc = 'Login do DG Brasil na conta do plano comercial do Claude (uma vez)' })) {
    $atalho = $shell.CreateShortcut((Join-Path $desktop "$($a.nome).lnk"))
    $atalho.TargetPath = (Get-Command powershell.exe).Source
    # Todos abrem com a configuração própria do DG Brasil (conta do plano comercial).
    $atalho.Arguments = "-NoExit -Command `"`$env:CLAUDE_CONFIG_DIR='$ContaDG'; Set-Location '$Sessao'; $($a.cmd)`""
    $atalho.WorkingDirectory = $Sessao
    $atalho.Description = $a.desc
    $atalho.Save()
    Ok (Join-Path $desktop "$($a.nome).lnk")
  }
} catch { Aviso "Não foi possível criar os atalhos. Abra manualmente: `$env:CLAUDE_CONFIG_DIR='$ContaDG'; cd $Sessao; $Isolado" }

Passo 'Diagnóstico'
& node $Exe doctor

Write-Host "`nPronto. Para processar os trabalhos:" -ForegroundColor Green
Write-Host '  - Primeira vez: abra "DG Brasil - Entrar no Claude" e entre com a conta do plano comercial (Team ou Enterprise).'
Write-Host '  - Modo assistido: abra o atalho "DG Brasil - Sessão" e digite /mcp__dg-brasil__trabalhos'
Write-Host '  - Sozinho, a cada 30 minutos: abra o atalho "DG Brasil - Vigia" (feche no fim do dia)'
Write-Host '    Com a Vigia aberta, "Verificar agora" no DG Brasil (Computador do escritório) faz ela rodar na hora.'
Write-Host 'Abra sempre pelos atalhos: eles carregam só o DG Brasil, sem os conectores do claude.ai.'
Write-Host 'Os atalhos usam a conta do plano comercial. Abrir o claude direto na pasta da sessao usa a conta pessoal, que nao pode receber caso real.' -ForegroundColor Yellow
Write-Host 'Nunca autorize um conector (link de login) pedido nessa janela.' -ForegroundColor Yellow
Write-Host 'No DG Brasil, a aba Conexões mostra este computador como conectado.'
