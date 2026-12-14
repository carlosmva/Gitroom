[CmdletBinding()]
param(
    [switch]$Release,
    [string]$Target = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root "..\backend"
$binaries = Join-Path $root "src-tauri\binaries"
$profile = if ($Release) { "release" } else { "debug" }

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw "cargo is required to build the Gitroom backend sidecar"
}

if ([string]::IsNullOrWhiteSpace($Target)) {
    $Target = $env:TAURI_ENV_TARGET_TRIPLE
}
if ([string]::IsNullOrWhiteSpace($Target)) {
    $hostLine = rustc -vV | Select-String '^host: '
    if ($LASTEXITCODE -ne 0 -or $null -eq $hostLine) {
        throw "Could not determine the Rust target triple"
    }
    $Target = ($hostLine.ToString() -split '\s+', 2)[1]
}

$cargoArgs = @(
    "build",
    "--manifest-path", (Join-Path $backend "Cargo.toml"),
    "--target", $Target
)
if ($Release) {
    $cargoArgs += "--release"
}

Push-Location $root
try {
    & cargo @cargoArgs
    if ($LASTEXITCODE -ne 0) {
        throw "cargo failed with exit code $LASTEXITCODE"
    }

    Get-ChildItem -LiteralPath $binaries -Filter "git-repo-manager-*" -File -ErrorAction SilentlyContinue |
        Remove-Item -Force

    $binary = Join-Path $backend "target\$Target\$profile\git-repo-manager.exe"
    if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
        throw "Backend binary was not produced at $binary"
    }

    $sidecar = Join-Path $binaries "git-repo-manager-$Target.exe"
    Copy-Item -LiteralPath $binary -Destination $sidecar -Force
    Write-Host "Prepared: $sidecar"
}
finally {
    Pop-Location
}
