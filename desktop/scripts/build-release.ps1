# Build de release do Vault para Windows: gera vault{versão}.exe em versions\desktop\
# (a loja app.cutwise.site acha a versão pelo nome do arquivo). A versão vem do Cargo.toml.
# Publicar (no WSL): desktop/scripts/publicar.sh <versão> (copia para Appliance-Vault\desktop no SFTPGo).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

$cargoToml = Get-Content (Join-Path $root 'Cargo.toml') -Raw
if ($cargoToml -notmatch '(?m)^version\s*=\s*"([^"]+)"') { throw 'versão não encontrada no Cargo.toml' }
$version = $Matches[1]
Write-Host "==> Build release VAULT desktop v$version" -ForegroundColor Yellow

$cargo = Get-Command cargo -ErrorAction SilentlyContinue
$cargo = if ($cargo) { $cargo.Source } else { Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe' }

Push-Location $root
try {
    # 'Continue': o cargo escreve o progresso no stderr
    $ErrorActionPreference = 'Continue'
    & $cargo build --release
    $cargoExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($cargoExit -ne 0) { throw "cargo build --release falhou (exit $cargoExit)" }
} finally {
    Pop-Location
}

$exe = Join-Path $root 'target\release\vault.exe'
if (-not (Test-Path $exe)) { throw "EXE não encontrado: $exe" }

$out = Join-Path (Split-Path -Parent $root) 'versions\desktop'
New-Item -ItemType Directory $out -Force | Out-Null
$exeOut = Join-Path $out "vault$version.exe"
Copy-Item $exe $exeOut -Force

$hash = (Get-FileHash $exeOut -Algorithm SHA256).Hash.ToLower()
$size = [math]::Round((Get-Item $exeOut).Length / 1MB, 1)
Write-Host "==> OK: $exeOut ($size MB)" -ForegroundColor Green
Write-Host "    SHA-256: $hash"
Write-Host "    Publicar (no WSL): desktop/scripts/publicar.sh $version"
