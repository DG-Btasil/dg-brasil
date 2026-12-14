# Setup do DG Brasil (migration 072): os agentes do kit (clones -dg), os scripts
# deles e os dados de quem assina, no computador do escritório.
#
# Quem chama é o comando que a dona do escritório copia em Sua conta e sessões →
# Setup → Autorizar e cola no PowerShell. Ele traz só um código de uso único
# (15 minutos, uma vez), em $env:DG_SETUP_CODE. Este arquivo é público e não tem segredo: sem o
# código, não baixa nada.
#
# O que faz:
#   1. troca o código pelo pacote (/api/setup/v1/baixar) e confere o SHA-256;
#   2. remove o setup anterior: os agentes que ele instalou em
#      %USERPROFILE%\.claude\agents e a pasta C:\DGBrasil\agentes\scripts.
#      NUNCA toca em C:\DGBrasil\agentes\trabalho nem nos agentes do escritório
#      (só arquivos terminados em -dg.md e o orquestrador.md);
#   3. grava o escritorio.json do pacote (o anterior fica em .anterior);
#   4. roda o instalador dos agentes que veio no pacote
#      (apps\executor\scripts\instalar-agentes-bancario.ps1);
#   5. anota a versão em C:\DGBrasil\agentes\setup.json.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Passo($texto) { Write-Host "`n==> $texto" -ForegroundColor Cyan }
function Ok($texto) { Write-Host "    OK  $texto" -ForegroundColor Green }
function Aviso($texto) { Write-Host "    AVISO  $texto" -ForegroundColor Yellow }
function Falha($texto) { Write-Host "`n    ERRO  $texto" -ForegroundColor Red; throw $texto }

$Codigo = "$env:DG_SETUP_CODE".Trim()
$Base = "$env:DG_BRASIL_URL".Trim().TrimEnd('/')
Remove-Item Env:DG_SETUP_CODE -ErrorAction SilentlyContinue
$Raiz = 'C:\DGBrasil\agentes'
$Agentes = Join-Path $env:USERPROFILE '.claude\agents'
$Manifesto = Join-Path $Raiz 'setup.json'
$Utf8 = New-Object System.Text.UTF8Encoding $false

Write-Host 'Setup do DG Brasil' -ForegroundColor White
if ($Codigo -notmatch '^dgs_[A-Za-z0-9_-]{40,60}$') { Falha 'Copie o comando em Sua conta e sessões > Setup > Autorizar e cole aqui.' }
if ($Base -notmatch '^https?://[a-z0-9.-]+(:\d+)?$') { Falha 'Endereço do DG Brasil inválido. Copie o comando de novo.' }

$Tmp = Join-Path $env:TEMP ('dg-setup-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
try {
  # ── 1. pacote ─────────────────────────────────────────────────────────────
  Passo 'Baixando o setup'
  try {
    $r = Invoke-RestMethod -Method Post -Uri "$Base/api/setup/v1/baixar" -ContentType 'application/json' -Body (@{ code = $Codigo } | ConvertTo-Json)
  } catch {
    $msg = $null
    try {
      # No Windows PowerShell 5.1 o ErrorDetails vem vazio no 401: o motivo ("venceu ou já
      # foi usado") só está no corpo da resposta.
      $corpo = "$($_.ErrorDetails.Message)"
      if (-not $corpo -and $_.Exception.Response) {
        $corpo = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream(), [Text.Encoding]::UTF8)).ReadToEnd()
      }
      if ($corpo) { $msg = ($corpo | ConvertFrom-Json).error.message }
    } catch { }
    if (-not $msg) { $msg = 'Não foi possível falar com o DG Brasil. Confira a internet e copie o comando de novo.' }
    Falha $msg
  }
  $Zip = Join-Path $Tmp 'setup.zip'
  Invoke-WebRequest -UseBasicParsing -Uri $r.url -OutFile $Zip
  $hash = (Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hash -ne $r.sha256) { Falha 'O arquivo baixado não confere com o DG Brasil. Nada foi instalado; copie o comando de novo.' }
  $Pacote = Join-Path $Tmp 'pacote'
  Expand-Archive -LiteralPath $Zip -DestinationPath $Pacote -Force
  $Instalador = Join-Path $Pacote 'apps\executor\scripts\instalar-agentes-bancario.ps1'
  $EscritorioNovo = Join-Path $Pacote 'escritorio.json'
  if (-not (Test-Path -LiteralPath $Instalador) -or -not (Test-Path -LiteralPath $EscritorioNovo)) { Falha 'O pacote do setup está incompleto. Nada foi instalado.' }
  Ok "Versão $($r.version)"

  # ── 2. setup anterior ─────────────────────────────────────────────────────
  # O anterior vai para a pasta temporária (não é apagado de vez): se a instalação
  # falhar no meio, ele volta e o computador continua como estava.
  Passo 'Removendo o setup anterior'
  $Guardado = Join-Path $Tmp 'anterior'
  New-Item -ItemType Directory -Force -Path (Join-Path $Guardado 'agents') | Out-Null
  $removidos = @()
  if (Test-Path -LiteralPath $Agentes) {
    foreach ($f in @(Get-ChildItem -LiteralPath $Agentes -File | Where-Object { $_.Name -like '*-dg.md' -or $_.Name -eq 'orquestrador.md' })) {
      Move-Item -LiteralPath $f.FullName -Destination (Join-Path $Guardado 'agents') -Force
      $removidos += $f.Name
    }
  }
  $Scripts = Join-Path $Raiz 'scripts'
  $tinhaScripts = Test-Path -LiteralPath $Scripts
  if ($tinhaScripts) { Move-Item -LiteralPath $Scripts -Destination (Join-Path $Guardado 'scripts') -Force }
  New-Item -ItemType Directory -Force -Path $Raiz | Out-Null
  $Escritorio = Join-Path $Raiz 'escritorio.json'
  $tinhaEscritorio = Test-Path -LiteralPath $Escritorio
  if ($tinhaEscritorio) { Copy-Item -LiteralPath $Escritorio -Destination (Join-Path $Guardado 'escritorio.json') -Force }
  Ok "$($removidos.Count) agentes e a pasta de scripts removidos (a pasta de trabalho continua)"

  try {
    # ── 3. quem assina ──────────────────────────────────────────────────────
    if ($tinhaEscritorio) { Copy-Item -LiteralPath $Escritorio -Destination "$Escritorio.anterior" -Force }
    Copy-Item -LiteralPath $EscritorioNovo -Destination $Escritorio -Force

    # ── 4. agentes ──────────────────────────────────────────────────────────
    Passo 'Instalando a versão mais recente'
    # Processo próprio com -ExecutionPolicy Bypass: colado no PowerShell, este
    # setup roda sob a política padrão do Windows, que não deixa executar .ps1.
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Instalador -Repo $Pacote
    if ($LASTEXITCODE -ne 0) { throw "o instalador dos agentes parou (código $LASTEXITCODE)" }
  } catch {
    Aviso 'A instalação falhou. Voltando o setup anterior.'
    foreach ($nome in $removidos) { Copy-Item -LiteralPath (Join-Path (Join-Path $Guardado 'agents') $nome) -Destination (Join-Path $Agentes $nome) -Force }
    if (Test-Path -LiteralPath $Scripts) { Remove-Item -LiteralPath $Scripts -Recurse -Force }
    if ($tinhaScripts) { Move-Item -LiteralPath (Join-Path $Guardado 'scripts') -Destination $Scripts -Force }
    if ($tinhaEscritorio) { Copy-Item -LiteralPath (Join-Path $Guardado 'escritorio.json') -Destination $Escritorio -Force }
    Falha "$($_.Exception.Message)"
  }

  # ── 4b. cópia da pasta agentes\ do pacote ─────────────────────────────────
  # TEMPORÁRIO (2026-12-12): o Miguel quer a pasta agentes\ inteira do repositório
  # também no computador principal. Fica em C:\DGBrasil\agentes-fonte (pasta
  # separada: em C:\DGBrasil\agentes ficam a pasta de trabalho e o escritorio.json, e o
  # setup recria os scripts de lá). Só roda se a instalação acima deu certo; se ela
  # falhou, o catch já parou tudo e esta pasta não é tocada. Depois, REMOVER este bloco.
  $Fonte = 'C:\DGBrasil\agentes-fonte'
  $FonteNova = Join-Path $Pacote 'agentes'
  if (Test-Path -LiteralPath $FonteNova) {
    if (Test-Path -LiteralPath $Fonte) { Remove-Item -LiteralPath $Fonte -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $Fonte | Out-Null
    foreach ($item in @(Get-ChildItem -LiteralPath $FonteNova -Force)) {
      Copy-Item -LiteralPath $item.FullName -Destination $Fonte -Recurse -Force
    }
    Ok "Pasta agentes\ copiada para $Fonte"
  } else {
    Aviso 'O pacote não trouxe a pasta agentes\; a cópia em agentes-fonte não foi feita.'
  }

  # ── 5. versão ─────────────────────────────────────────────────────────────
  $instalados = @()
  if (Test-Path -LiteralPath $Agentes) {
    $instalados = @(Get-ChildItem -LiteralPath $Agentes -File | Where-Object { $_.Name -like '*-dg.md' -or $_.Name -eq 'orquestrador.md' } | ForEach-Object { $_.BaseName } | Sort-Object)
  }
  $m = [ordered]@{ versao = $r.version; instalado_em = (Get-Date).ToString('s'); agentes = $instalados }
  [IO.File]::WriteAllText($Manifesto, ($m | ConvertTo-Json -Depth 4), $Utf8)

  if (-not (Test-Path -LiteralPath (Join-Path $env:APPDATA 'DGBrasil\executor.json'))) {
    Aviso 'Este computador ainda não está conectado ao DG Brasil. Autorize em DG Brasil > Computador do escritório e rode o comando que aparece lá.'
  }
  Write-Host "`nSetup instalado (versão $($r.version))." -ForegroundColor Green
  Write-Host '  Feche e abra de novo a janela "DG Brasil - Vigia".'
} finally {
  Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}
