[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+\.\d+\.0$')]
    [string]$Version = '1.4.0.0',
    [ValidatePattern('^[A-Za-z0-9.-]{3,50}$')]
    [string]$IdentityName = 'NortheasternSoftwareServi.Gitroom',
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = 'x86_64-pc-windows-msvc'
$sdkRoot = 'C:\Program Files (x86)\Windows Kits\10\bin'
$sdkVersion = Get-ChildItem -LiteralPath $sdkRoot -Directory |
    Where-Object Name -match '^10\.0\.\d+\.0$' |
    Sort-Object Name -Descending |
    Select-Object -First 1
if ($null -eq $sdkVersion) {
    throw "Windows SDK not found under $sdkRoot"
}

$makeAppx = Join-Path $sdkVersion.FullName 'x64\makeappx.exe'
$makePri = Join-Path $sdkVersion.FullName 'x64\makepri.exe'
foreach ($tool in @($makeAppx, $makePri)) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) {
        throw "Windows SDK packaging tool not found: $tool"
    }
}

$prepareSidecar = Join-Path $PSScriptRoot 'prepare-sidecar.ps1'
$manifestTemplate = Join-Path $root 'package\msix\AppxManifest.xml'
$icons = Join-Path $root 'src-tauri\icons'
$outputRoot = Join-Path $root "src-tauri\target\$target\release\bundle\msix"
$stagingRoot = Join-Path $outputRoot 'staging'
$packagePath = Join-Path $outputRoot "Gitroom_$Version`_x64.msix"
$mainBinary = Join-Path $root "src-tauri\target\$target\release\gitroom.exe"
$sidecarBinary = Join-Path $root "src-tauri\binaries\git-repo-manager-$target.exe"

if (-not $SkipBuild) {
    Push-Location $root
    try {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $prepareSidecar -Release -Target $target
        if ($LASTEXITCODE -ne 0) {
            throw "Sidecar build failed with exit code $LASTEXITCODE"
        }

        & npx tauri build --target $target --no-bundle
        if ($LASTEXITCODE -ne 0) {
            throw "Gitroom build failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }
}

foreach ($path in @($mainBinary, $sidecarBinary, $manifestTemplate)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Required MSIX input not found: $path"
    }
}

$assetNames = @('StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png', 'Square310x310Logo.png')
$packageAssetNames = @('Wide310x150Logo.png')
foreach ($assetName in $assetNames) {
    $assetPath = Join-Path $icons $assetName
    if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf)) {
        throw "Required MSIX asset not found: $assetPath"
    }
}
$packageAssets = Join-Path $root 'package\msix\Assets'
foreach ($assetName in $packageAssetNames) {
    $assetPath = Join-Path $packageAssets $assetName
    if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf)) {
        throw "Required MSIX asset not found: $assetPath"
    }
}

New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
Remove-Item -LiteralPath $stagingRoot -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $packagePath -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path (Join-Path $stagingRoot 'Assets') | Out-Null

Copy-Item -LiteralPath $mainBinary -Destination (Join-Path $stagingRoot 'gitroom.exe')
Copy-Item -LiteralPath $sidecarBinary -Destination (Join-Path $stagingRoot 'git-repo-manager.exe')
foreach ($assetName in $assetNames) {
    Copy-Item -LiteralPath (Join-Path $icons $assetName) -Destination (Join-Path $stagingRoot "Assets\$assetName")
}
foreach ($assetName in $packageAssetNames) {
    Copy-Item -LiteralPath (Join-Path $packageAssets $assetName) -Destination (Join-Path $stagingRoot "Assets\$assetName")
}

$manifest = Get-Content -LiteralPath $manifestTemplate -Raw
$manifest = $manifest.Replace('__IDENTITY_NAME__', $IdentityName).Replace('__VERSION__', $Version)
Set-Content -LiteralPath (Join-Path $stagingRoot 'AppxManifest.xml') -Value $manifest -Encoding utf8

Push-Location $stagingRoot
try {
    & $makePri createconfig /cf (Join-Path $stagingRoot 'priconfig.xml') /dq en-US
    if ($LASTEXITCODE -ne 0) {
        throw "MakePri createconfig failed with exit code $LASTEXITCODE"
    }

    & $makePri new /pr $stagingRoot /cf (Join-Path $stagingRoot 'priconfig.xml') /mn (Join-Path $stagingRoot 'AppxManifest.xml') /of (Join-Path $stagingRoot 'resources.pri') /o
    if ($LASTEXITCODE -ne 0) {
        throw "MakePri new failed with exit code $LASTEXITCODE"
    }
    Remove-Item -LiteralPath (Join-Path $stagingRoot 'priconfig.xml') -Force

    & $makeAppx pack /d $stagingRoot /p $packagePath /o
    if ($LASTEXITCODE -ne 0) {
        throw "MakeAppx pack failed with exit code $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}

$validationRoot = Join-Path $outputRoot 'validation'
Remove-Item -LiteralPath $validationRoot -Recurse -Force -ErrorAction SilentlyContinue
& $makeAppx unpack /p $packagePath /d $validationRoot
if ($LASTEXITCODE -ne 0) {
    throw "MakeAppx unpack validation failed with exit code $LASTEXITCODE"
}
if (-not (Test-Path -LiteralPath (Join-Path $validationRoot 'AppxManifest.xml') -PathType Leaf)) {
    throw 'MakeAppx unpack validation did not produce AppxManifest.xml'
}
Remove-Item -LiteralPath $validationRoot -Recurse -Force

Write-Host "Created unsigned Microsoft Store package: $packagePath"
Write-Host 'Package creation and unpack validation succeeded.'
Write-Host 'The Microsoft Store signs MSIX packages after certification.'
