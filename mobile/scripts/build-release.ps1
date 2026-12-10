# Build de release versionado: gera vault{versão}.apk e arquiva em versions/
# (o assembleRelease limpa outputs/apk/release a cada build — a pasta versions/
# preserva cada versão gerada). Versão vem do package.json.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

$packageJson = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $packageJson.version
Write-Host "==> Build release VAULT v$version" -ForegroundColor Yellow

Push-Location (Join-Path $root 'android')
try {
    & .\gradlew.bat assembleRelease
    if ($LASTEXITCODE -ne 0) { throw "gradlew assembleRelease falhou (exit $LASTEXITCODE)" }
} finally {
    Pop-Location
}

$apk = Join-Path $root "android\app\build\outputs\apk\release\vault$version.apk"
if (-not (Test-Path $apk)) { throw "APK não encontrado: $apk" }

$versionsDir = Join-Path (Split-Path -Parent $root) 'versions\mobile'
if (-not (Test-Path $versionsDir)) { New-Item -ItemType Directory $versionsDir | Out-Null }
Copy-Item $apk (Join-Path $versionsDir "vault$version.apk") -Force

Write-Host "==> OK: versions\vault$version.apk" -ForegroundColor Green
