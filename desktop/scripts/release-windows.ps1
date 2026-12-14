[CmdletBinding()]
param(
    [ValidateSet("all", "nsis", "msi")]
    [string]$Bundles = "all",
    [string]$Target = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$prepare = Join-Path $PSScriptRoot "prepare-sidecar.ps1"
$bundleList = if ($Bundles -eq "all") { "nsis,msi" } else { $Bundles }
$targetName = if ([string]::IsNullOrWhiteSpace($Target)) {
    (rustc -vV | Select-String '^host: ').ToString().Split(':', 2)[1].Trim()
} else {
    $Target
}

$prepareArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $prepare, "-Release", "-Target", $targetName)
& powershell @prepareArgs
if ($LASTEXITCODE -ne 0) {
    throw "Sidecar preparation failed with exit code $LASTEXITCODE"
}

Push-Location $root
try {
    $tauriArgs = @("tauri", "build", "--target", $targetName, "--bundles", $bundleList)
    & npx @tauriArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri build failed with exit code $LASTEXITCODE"
    }

    $bundleRoot = Join-Path $root "src-tauri\target\$targetName\release\bundle"
    Write-Host "Windows installers are under $bundleRoot"
}
finally {
    Pop-Location
}
