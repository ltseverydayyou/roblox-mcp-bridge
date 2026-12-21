$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
$vswhere=Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft Visual Studio\Installer\vswhere.exe'
$compiler=& $vswhere -latest -products '*' -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\Roslyn\csc.exe' | Select-Object -First 1
if(-not $compiler){throw 'A Roslyn C# compiler is required for the Windows lifecycle checks.'}
$temp=Join-Path ([IO.Path]::GetTempPath()) ('BridgeLifecycleChecks-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
try{
 $exe=Join-Path $temp 'BridgeLifecycleHarness.exe'
 & $compiler /nologo /target:exe /reference:System.dll /reference:System.Core.dll /reference:System.Web.Extensions.dll "/out:$exe" (Join-Path $repo 'scripts\windows-manager\BridgeControl.cs') (Join-Path $PSScriptRoot 'BridgeLifecycleHarness.cs')
 if($LASTEXITCODE -ne 0){throw 'Lifecycle test harness did not compile.'}
 & $exe (Join-Path $PSScriptRoot 'fixtures\bridge-lifecycle.cjs')
 if($LASTEXITCODE -ne 0){throw 'Windows bridge lifecycle checks failed.'}
}finally{Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue}
