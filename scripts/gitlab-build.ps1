#requires -Version 5.1
[CmdletBinding()]
param([ValidateSet("windows", "android")][string]$Target)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
Set-Location $repo

if ($Target -eq "android" -and [string]::IsNullOrWhiteSpace($env:ANDROID_SIGNING_KEYSTORE_B64)) {
    throw "Set the masked GitLab CI variable ANDROID_SIGNING_KEYSTORE_B64 to the established Android keystore. Refusing to generate a different signing identity."
}

$nodeRoot = Join-Path $env:TEMP "bridge-node24"
New-Item -ItemType Directory -Path $nodeRoot -Force | Out-Null
$sums = (Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt").Content
$nodeMatch = [regex]::Match($sums, '(?m)^([0-9a-f]{64})\s+(node-v24\.[0-9]+\.[0-9]+-win-x64\.zip)\s*$')
if (-not $nodeMatch.Success) { throw "Could not find the official Node.js 24 Windows archive checksum." }
$nodeZip = Join-Path $nodeRoot "node.zip"
Invoke-WebRequest -UseBasicParsing -Uri ("https://nodejs.org/dist/latest-v24.x/" + $nodeMatch.Groups[2].Value) -OutFile $nodeZip
if ((Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash -ine $nodeMatch.Groups[1].Value) { throw "Node.js archive checksum mismatch." }
Expand-Archive -LiteralPath $nodeZip -DestinationPath $nodeRoot -Force
$nodeDir = Join-Path $nodeRoot ([IO.Path]::GetFileNameWithoutExtension($nodeMatch.Groups[2].Value))
$env:PATH = "$nodeDir;$env:PATH"
& node.exe (Join-Path $nodeDir "node_modules\npm\bin\npm-cli.js") ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }

if ($Target -eq "windows") {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo "tests\windows-update.test.ps1")
    if ($LASTEXITCODE -ne 0) { throw "Windows updater verification failed." }
    & (Join-Path $PSScriptRoot "build-manager-release.ps1")
    exit 0
}

$java = @(Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory -Filter "jdk-21*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
if ($java.Count -eq 0) {
    & choco.exe install temurin21 -y --no-progress
    if ($LASTEXITCODE -ne 0) { throw "JDK 21 installation failed." }
    $java = @(Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory -Filter "jdk-21*" | Sort-Object Name -Descending)
}
if ($java.Count -eq 0) { throw "JDK 21 was not found." }
$env:JAVA_HOME = $java[0].FullName
$env:PATH = "$(Join-Path $env:JAVA_HOME 'bin');$env:PATH"
$env:ANDROID_HOME = Join-Path $env:TEMP "bridge-android-sdk"
$sdkZip = Join-Path $env:TEMP "android-tools.zip"
Invoke-WebRequest -UseBasicParsing -Uri "https://dl.google.com/android/repository/commandlinetools-win-15859902_latest.zip" -OutFile $sdkZip
if ((Get-FileHash -LiteralPath $sdkZip -Algorithm SHA256).Hash -ine "90ae805d20434428bffcb699c290860f19bb5f66a67e6b330067e3de801fb04a") { throw "Android SDK tools checksum mismatch." }
$sdkTemp = Join-Path $env:TEMP "android-tools"
Expand-Archive -LiteralPath $sdkZip -DestinationPath $sdkTemp -Force
$tools = Join-Path $env:ANDROID_HOME "cmdline-tools"
New-Item -ItemType Directory -Path $tools -Force | Out-Null
Move-Item -LiteralPath (Join-Path $sdkTemp "cmdline-tools") -Destination (Join-Path $tools "latest")
$sdkManager = Join-Path $tools "latest\bin\sdkmanager.bat"
1..80 | ForEach-Object { "y" } | & $sdkManager "--sdk_root=$env:ANDROID_HOME" --licenses | Out-Null
& $sdkManager "--sdk_root=$env:ANDROID_HOME" "platforms;android-35" "build-tools;35.0.0" "ndk;27.0.12077973" "cmake;3.22.1"
if ($LASTEXITCODE -ne 0) { throw "Android SDK component installation failed." }

$signDir = Join-Path $env:USERPROFILE ".android"
New-Item -ItemType Directory -Path $signDir -Force | Out-Null
$keystore = Join-Path $signDir "debug.keystore"
try {
    [IO.File]::WriteAllBytes($keystore, [Convert]::FromBase64String($env:ANDROID_SIGNING_KEYSTORE_B64))
    $env:ANDROID_SIGNING_KEYSTORE_B64 = ""
    & (Join-Path $PSScriptRoot "build-android-manager.ps1") -JavaHome $env:JAVA_HOME -AndroidSdk $env:ANDROID_HOME -SigningKeystore $keystore
    & node.exe --test tests/connector-loader.test.mjs
    if ($LASTEXITCODE -ne 0) { throw "Android loader verification failed." }
    New-Item -ItemType Directory -Path (Join-Path $repo "release") -Force | Out-Null
    Copy-Item -Path (Join-Path $repo "android-manager\app\build\distributions\*.apk") -Destination (Join-Path $repo "release")
} finally {
    $env:ANDROID_SIGNING_KEYSTORE_B64 = ""
    Remove-Item -LiteralPath $keystore -Force -ErrorAction SilentlyContinue
}
