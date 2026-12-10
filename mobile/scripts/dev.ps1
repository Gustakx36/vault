# ── Ambiente de desenvolvimento VAULT ────────────────────────────────────────────
# Uso (via npm):
#   npm run dev:phone      → só sobe o emulador de celular (Pixel 5)
#   npm run dev:tv         → só sobe o emulador 1920x1080 (layout de TV, setas = D-pad)
#   npm run dev:phonefull  → sobe o emulador E compila/instala/abre o app (+ Metro)
#   npm run dev:tvfull     → idem para a TV
#   npm run dev:device     → compila/instala em dispositivo real via adb (USB/Wi-Fi)
#   npm run dev:resize     → AVD "resizable" com janelas freeform: o app abre numa
#                            JANELA que se arrasta/redimensiona com o mouse (igual
#                            encolher a aba do navegador). Pra achar o breakpoint
#                            que quebra o layout antes de testar no HY320 de verdade.
#   npm run dev:resizehy320 → mesmo AVD, mas travado nas métricas do projetor HY320
#                            (1280x720 @213dpi = 962x541dp) e em TELA CHEIA: é o
#                            aparelho real simulado, não uma janela.
#
# O script cuida de: achar o SDK, criar o AVD se não existir, subir o emulador,
# esperar o boot e (no modo full) compilar, instalar e abrir o app com Metro.

param(
  [ValidateSet('phone', 'tv', 'device', 'resize', 'hy320')]
  [string]$Target = 'phone',

  # 'start' = só deixa o emulador pronto; 'full' = também instala e abre o app
  [ValidateSet('start', 'full')]
  [string]$Mode = 'start'
)

# 'Continue' (não 'Stop'): adb escreve no stderr enquanto o emulador ainda está
# subindo ("error: closed") e no PS 5.1 isso viraria exceção fatal com 'Stop'.
$ErrorActionPreference = 'Continue'

# ── SDK / ferramentas ─────────────────────────────────────────────────────────────
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$adb = Join-Path $sdk 'platform-tools\adb.exe'
$emulator = Join-Path $sdk 'emulator\emulator.exe'
$avdmanager = Join-Path $sdk 'cmdline-tools\latest\bin\avdmanager.bat'

if (-not (Test-Path $adb)) { Write-Error "Android SDK não encontrado em '$sdk' (defina ANDROID_HOME)."; exit 1 }

# react-native run-android chama "adb" pelo PATH — garante que ele exista
$env:ANDROID_HOME = $sdk
$env:Path = "$sdk\platform-tools;$sdk\emulator;$env:Path"

# avdmanager/gradle precisam de JDK moderno → usa o JBR do Android Studio se existir
$jbr = 'C:\Program Files\Android\Android Studio\jbr'
if (Test-Path $jbr) { $env:JAVA_HOME = $jbr }

$projectRoot = Split-Path -Parent $PSScriptRoot

function Get-EmulatorSerialForAvd([string]$avdName) {
  $lines = & $adb devices | Select-String -Pattern '^emulator-\d+\s+device'
  foreach ($line in $lines) {
    $serial = ($line -split '\s+')[0]
    $name = (& $adb -s $serial emu avd name 2>$null | Select-Object -First 1)
    if ($name -and $name.Trim() -eq $avdName) { return $serial }
  }
  return $null
}

function Wait-ForBoot([string]$serial) {
  Write-Host "Aguardando o emulador iniciar ($serial)..." -ForegroundColor Cyan
  & $adb -s $serial wait-for-device
  $deadline = (Get-Date).AddMinutes(4)
  while ((Get-Date) -lt $deadline) {
    $booted = (& $adb -s $serial shell getprop sys.boot_completed 2>$null | Select-Object -First 1)
    if ($booted -and $booted.Trim() -eq '1') { return }
    Start-Sleep -Seconds 2
  }
  Write-Error 'Timeout esperando o boot do emulador.'
  exit 1
}

function Ensure-Avd([string]$avdName, [string]$deviceProfile, [hashtable]$configPatch) {
  $existing = & $emulator -list-avds 2>$null
  if ($existing -contains $avdName) { return }
  if (-not (Test-Path $avdmanager)) {
    Write-Error "AVD '$avdName' não existe e o avdmanager não foi encontrado. Crie o AVD pelo Android Studio."
    exit 1
  }
  Write-Host "Criando AVD '$avdName' ($deviceProfile)..." -ForegroundColor Cyan
  echo no | & $avdmanager create avd -n $avdName -k 'system-images;android-34;google_apis;x86_64' -d $deviceProfile --force
  $cfg = "$env:USERPROFILE\.android\avd\$avdName.avd\config.ini"
  if ((Test-Path $cfg) -and $configPatch) {
    $content = Get-Content $cfg
    foreach ($key in $configPatch.Keys) {
      $pattern = '^' + [regex]::Escape($key) + '=.*$'
      if ($content -match $pattern) { $content = $content -replace $pattern, "$key=$($configPatch[$key])" }
      else { $content += "$key=$($configPatch[$key])" }
    }
    Set-Content -Path $cfg -Value $content -Encoding ascii
  }
}

# Compila (debug), instala no serial escolhido, liga o Metro e abre o app.
# Não usa "react-native run-android": o CLI não aceita serial de emulador no
# --device e invoca o gradlew de um jeito que quebra no PowerShell.
function Install-AndLaunch([string]$serial, [bool]$Freeform = $false) {
  # Metro em outra janela (se ainda não estiver escutando na 8081)
  $metroUp = $false
  try {
    $probe = New-Object Net.Sockets.TcpClient
    $probe.Connect('127.0.0.1', 8081)
    $metroUp = $probe.Connected
    $probe.Close()
  } catch {}
  if (-not $metroUp) {
    Write-Host 'Iniciando o Metro em outra janela...' -ForegroundColor Cyan
    Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$projectRoot'; npm start"
  }

  Write-Host "Compilando e instalando (debug) em $serial..." -ForegroundColor Green
  $env:ANDROID_SERIAL = $serial
  Set-Location (Join-Path $projectRoot 'android')
  .\gradlew.bat app:installDebug -PreactNativeDevServerPort=8081
  if ($LASTEXITCODE -ne 0) { Write-Error 'Falha no build/instalação.'; exit $LASTEXITCODE }

  & $adb -s $serial reverse tcp:8081 tcp:8081 | Out-Null
  # windowingMode 5 = FREEFORM: abre em janela solta, redimensionável com o mouse
  if ($Freeform) {
    & $adb -s $serial shell am start -n com.vaulttv/.MainActivity --windowingMode 5 | Out-Null
  } else {
    & $adb -s $serial shell am start -n com.vaulttv/.MainActivity | Out-Null
  }
  Write-Host 'App instalado e iniciado. (R R recarrega o JS; Ctrl+M abre o menu de dev)' -ForegroundColor Green
}

# Resolução/densidade que o APP enxerga (o AVD é o mesmo; muda só o que o
# WindowManager reporta). Densidade importa mais que resolução: o layout é em dp.
# 'reset' devolve o AVD ao tamanho nativo — sem isso o dev:resize herdaria os
# 720p do dev:resizehy320 da vez anterior (wm size persiste até no reboot).
function Set-DisplayMetrics([string]$serial, [string]$size, [string]$density) {
  if ($size -eq 'reset') {
    & $adb -s $serial shell wm size reset | Out-Null
    & $adb -s $serial shell wm density reset | Out-Null
    return
  }
  Write-Host "Aplicando métricas $size @ ${density}dpi..." -ForegroundColor Cyan
  & $adb -s $serial shell wm size $size | Out-Null
  & $adb -s $serial shell wm density $density | Out-Null
}

# Liga o suporte a janelas freeform (precisa de reboot na primeira vez).
function Enable-Freeform([string]$serial) {
  $already = (& $adb -s $serial shell settings get global enable_freeform_support 2>$null | Select-Object -First 1)
  if ($already -and $already.Trim() -eq '1') { return }
  Write-Host 'Ligando janelas freeform (o emulador vai reiniciar uma vez)...' -ForegroundColor Cyan
  & $adb -s $serial shell settings put global enable_freeform_support 1 | Out-Null
  & $adb -s $serial shell settings put global force_resizable_activities 1 | Out-Null
  & $adb -s $serial shell settings put global enable_sizecompat_freeform 1 | Out-Null
  & $adb -s $serial reboot | Out-Null
  Start-Sleep -Seconds 5
  Wait-ForBoot $serial
}

# ── Alvo: dispositivo real ────────────────────────────────────────────────────────
if ($Target -eq 'device') {
  $physical = & $adb devices | Select-String -Pattern '^(?!emulator-)\S+\s+device$'
  if (-not $physical) {
    Write-Error 'Nenhum dispositivo conectado (USB/Wi-Fi). Use "adb connect <ip-da-tv>:5555" para TVs na rede.'
    exit 1
  }
  $serial = (($physical | Select-Object -First 1) -split '\s+')[0]
  Install-AndLaunch $serial
  exit 0
}

# ── Alvo: emulador (phone/tv) ─────────────────────────────────────────────────────
# GPU host + cold boot: com 'auto'/snapshot o emulador abria em tela preta e o
# adb ficava instável (installDebug pendurado)
$stableEmulatorConfig = @{
  'hw.keyboard' = 'yes'                          # teclado do PC (na TV: setas = D-pad)
  'hw.gpu.enabled' = 'yes'
  'hw.gpu.mode' = 'host'
  'fastboot.forceColdBoot' = 'yes'
  'fastboot.forceFastBoot' = 'no'
  'firstboot.bootFromDownloadableSnapshot' = 'no'
  'firstboot.bootFromLocalSnapshot' = 'no'
  'firstboot.saveToLocalSnapshot' = 'no'
}

if ($Target -eq 'tv') {
  $avdName = 'vault_tv'
  Ensure-Avd $avdName 'tv_1080p' ($stableEmulatorConfig + @{
    'hw.lcd.density' = '213'       # densidade de TV real (tvdpi) → layout de TV
    'hw.initialOrientation' = 'landscape'
    'hw.ramSize' = '2048M'
    'disk.dataPartition.size' = '2048M'
  })
} elseif ($Target -eq 'resize' -or $Target -eq 'hy320') {
  # Device profile 'resizable' (experimental): sobe em modo desktop 1920x1200 e,
  # com freeform ligado, cada app vira uma janela arrastável/redimensionável.
  # O alvo hy320 usa o MESMO AVD, só que preso nas métricas do projetor.
  $avdName = 'vault_resize'
  Ensure-Avd $avdName 'resizable' ($stableEmulatorConfig + @{
    'hw.ramSize' = '2048M'
    'disk.dataPartition.size' = '4096M'
  })
} else {
  # usa o AVD de celular já existente na máquina; senão cria um Pixel 5
  $avdName = if ((& $emulator -list-avds 2>$null) -contains 'vault_test') { 'vault_test' } else { 'vault_phone' }
  Ensure-Avd $avdName 'pixel_5' $stableEmulatorConfig
}

$serial = Get-EmulatorSerialForAvd $avdName
if (-not $serial) {
  Write-Host "Iniciando emulador '$avdName'..." -ForegroundColor Cyan
  Start-Process -FilePath $emulator -ArgumentList @('-avd', $avdName, '-no-boot-anim') | Out-Null
  # espera o emulador aparecer no adb
  $deadline = (Get-Date).AddMinutes(2)
  while (-not $serial -and (Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    $serial = Get-EmulatorSerialForAvd $avdName
  }
  if (-not $serial) { Write-Error 'Emulador não apareceu no adb.'; exit 1 }
}

Wait-ForBoot $serial
if ($Target -eq 'resize') { Enable-Freeform $serial }
# métricas ANTES de instalar/abrir: o app já nasce com a configuração certa
if ($Target -eq 'hy320') {
  # projetor HY320: 720p @ tvdpi → 962x541dp (2/3 da altura útil do emulador 1080p)
  Set-DisplayMetrics $serial '1280x720' '213'
} elseif ($Target -eq 'resize') {
  Set-DisplayMetrics $serial 'reset' 'reset'
}
if ($Mode -eq 'full') {
  # hy320 abre em TELA CHEIA (é o aparelho simulado); resize abre em janela
  Install-AndLaunch $serial ($Target -eq 'resize')
  if ($Target -eq 'hy320') {
    Write-Host 'Métricas do HY320 aplicadas. Para voltar: npm run dev:resize (ou "adb shell wm size reset" + "adb shell wm density reset").' -ForegroundColor Cyan
  }
} else {
  Write-Host "Emulador '$avdName' pronto ($serial)." -ForegroundColor Green
  # resize/hy320 não têm variante "start": o npm script deles já roda em full
  $fullCommand = if ($Target -eq 'hy320') { 'npm run dev:resizehy320' }
                 elseif ($Target -eq 'resize') { 'npm run dev:resize' }
                 else { "npm run dev:${Target}full" }
  Write-Host "Para compilar/instalar o app: $fullCommand" -ForegroundColor Cyan
}
exit 0
