#requires -Version 5.1

[CmdletBinding()]
param(
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$AndroidSdk = $env:ANDROID_HOME,
    [string]$SigningKeystore = (Join-Path $env:USERPROFILE ".android\debug.keystore"),
    [switch]$AllowSigningCertificateMismatch
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$project = Join-Path $repository "android-manager"
$gradle = Join-Path $project "gradlew.bat"
$prepareRuntime = Join-Path $project "scripts\prepare-embedded-runtime.ps1"
$generateIcons = Join-Path $project "scripts\generate-launcher-icons.ps1"

if ([string]::IsNullOrWhiteSpace($JavaHome)) {
    $javaCandidates = @(Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory -Filter "jdk-21*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
    if ($javaCandidates.Count -gt 0) { $JavaHome = $javaCandidates[0].FullName }
}
if ([string]::IsNullOrWhiteSpace($AndroidSdk)) {
    $AndroidSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
}
if (-not (Test-Path -LiteralPath (Join-Path $JavaHome "bin\java.exe") -PathType Leaf)) {
    throw "JDK 21 was not found. Pass -JavaHome or set JAVA_HOME."
}
if (-not (Test-Path -LiteralPath (Join-Path $AndroidSdk "platforms\android-35") -PathType Container)) {
    throw "Android SDK platform 35 was not found. Pass -AndroidSdk or set ANDROID_HOME."
}
if (-not (Test-Path -LiteralPath (Join-Path $AndroidSdk "ndk\27.0.12077973") -PathType Container)) {
    throw "Android NDK 27.0.12077973 was not found. Install it from Android Studio's SDK Tools screen."
}
if (-not (Test-Path -LiteralPath (Join-Path $AndroidSdk "cmake\3.22.1") -PathType Container)) {
    throw "CMake 3.22.1 was not found. Install it from Android Studio's SDK Tools screen."
}
if (-not (Test-Path -LiteralPath $gradle -PathType Leaf)) {
    throw "Gradle wrapper is missing: $gradle"
}

$env:JAVA_HOME = [IO.Path]::GetFullPath($JavaHome)
$env:ANDROID_HOME = [IO.Path]::GetFullPath($AndroidSdk)

& $generateIcons
& $prepareRuntime
if ($LASTEXITCODE -ne 0) { throw "Embedded runtime preparation failed with exit code $LASTEXITCODE." }

Push-Location $project
try {
    foreach ($cache in @("app\.cxx", "app\.externalNativeBuild", "app\build\intermediates\cxx")) {
        $path = Join-Path $project $cache
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
    & $gradle --no-daemon --max-workers=2 clean lintDebug packageManagerDebug
    if ($LASTEXITCODE -ne 0) { throw "Android manager build failed with exit code $LASTEXITCODE." }
}
finally {
    Pop-Location
}

$version = [string](Select-String -LiteralPath (Join-Path $project "app\build.gradle") -Pattern 'versionName\s+"([^"]+)"').Matches[0].Groups[1].Value
$apk = Join-Path $project "app\build\distributions\RobloxMcpManager-Android-v$version.apk"
if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) { throw "Expected APK was not produced: $apk" }
[System.Reflection.Assembly]::LoadWithPartialName("System.IO.Compression.FileSystem") | Out-Null
$archive = [System.IO.Compression.ZipFile]::OpenRead($apk)
try {
    $entries = @($archive.Entries | ForEach-Object { $_.FullName })
    foreach ($requiredLibrary in @(
        "lib/arm64-v8a/libnode.so",
        "lib/arm64-v8a/libnative-node.so",
        "lib/arm64-v8a/libc++_shared.so",
        "lib/arm64-v8a/libtunnel-client.so"
    )) {
        if ($entries -notcontains $requiredLibrary) {
            throw "APK is missing required native library: $requiredLibrary"
        }
    }
}
finally {
    $archive.Dispose()
}
$buildTools = @(Get-ChildItem (Join-Path $AndroidSdk "build-tools") -Directory -ErrorAction SilentlyContinue | Sort-Object { [version]$_.Name } -Descending)
if ($buildTools.Count -eq 0) { throw "Android SDK build-tools were not found under $AndroidSdk." }
$apkSigner = Join-Path $buildTools[0].FullName "apksigner.bat"
if (-not (Test-Path -LiteralPath $apkSigner -PathType Leaf)) { throw "apksigner was not found: $apkSigner" }
$certOutput = (& $apkSigner verify --print-certs $apk 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed:`n$certOutput" }
$certMatch = [regex]::Match($certOutput, 'certificate SHA-256 digest:\s*([0-9a-fA-F]{64})')
if (-not $certMatch.Success) { throw "Could not read the APK signing certificate SHA-256 digest.`n$certOutput" }
$certSha256 = $certMatch.Groups[1].Value.ToLowerInvariant()
if (-not (Test-Path -LiteralPath $SigningKeystore -PathType Leaf)) {
    throw "Android signing keystore was not found. Refusing to build a publishable APK."
}
$keytool = Join-Path $env:JAVA_HOME "bin\keytool.exe"
if (-not (Test-Path -LiteralPath $keytool -PathType Leaf)) { throw "keytool was not found in JAVA_HOME." }
$tempCert = Join-Path ([IO.Path]::GetTempPath()) ("roblox-mcp-signing-" + [Guid]::NewGuid().ToString("N") + ".der")
try {
    $priorErrorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $exportOutput = & $keytool -exportcert -keystore $SigningKeystore -storepass android -alias androiddebugkey -file $tempCert 2>&1
        $exportExitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $priorErrorPreference
    }
    if ($exportExitCode -ne 0 -or -not (Test-Path -LiteralPath $tempCert -PathType Leaf)) {
        throw "Could not read the configured Android signing identity."
    }
    $expectedCertSha256 = (Get-FileHash -LiteralPath $tempCert -Algorithm SHA256).Hash.ToLowerInvariant()
}
finally {
    Remove-Item -LiteralPath $tempCert -Force -ErrorAction SilentlyContinue
}
if ($certSha256 -ne $expectedCertSha256) {
    if (-not $AllowSigningCertificateMismatch) {
        throw "APK signing certificate does not match the configured signing keystore. Refusing to publish an incompatible update."
    }
    Write-Warning "APK signing certificate mismatch allowed for this build. Existing installs must use the manager's Force update reinstall flow."
}

$hash = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "Android manager APK built:" -ForegroundColor Green
Write-Host "  $apk"
Write-Host "SHA-256: $hash"
Write-Host "Upload this file as an asset on the repository's GitHub Release; do not commit the APK to the repository." -ForegroundColor Cyan
if ($certSha256 -eq $expectedCertSha256) {
    Write-Host "The APK signing certificate was verified against the established Android release identity." -ForegroundColor Green
} else {
    Write-Host "This APK uses a different signing certificate and requires the Force update reinstall flow." -ForegroundColor Yellow
}
