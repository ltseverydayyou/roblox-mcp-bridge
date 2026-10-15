$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$checks = 0
function Check([bool]$Condition, [string]$Message) { $script:checks++; if (-not $Condition) { throw $Message } }
$source = Get-Content -LiteralPath (Join-Path $root 'scripts\windows-manager\ManagerUpdate.cs') -Raw
$source += @'
namespace RobloxMcpWebManager {
public static class UpdateTest {
 public static int Compare(string a,string b) { return ManagerUpdate.CompareVersions(a,b); }
 public static string Normalize(string a) { return ManagerUpdate.NormalizeVersion(a); }
 public static string Validate(string a,string b) { return ManagerUpdate.ValidateAssetUrl(a,b); }
 public static bool Asset(string tag,bool draft,bool pre,string name) {
  var a=new System.Collections.Generic.Dictionary<string,object>{{"name",name}};
  var r=new System.Collections.Generic.Dictionary<string,object>{{"tag_name",tag},{"draft",draft},{"prerelease",pre},{"assets",new System.Collections.Generic.Dictionary<string,object>{{"links",new System.Collections.ArrayList{a}}}}};
  return ManagerUpdate.SelectAsset(r)!=null;
 }
}}
'@
Add-Type -TypeDefinition $source
Check ([RobloxMcpWebManager.UpdateTest]::Compare('2.6.0','2.5.9') -gt 0) 'Upgrade comparison failed'
Check ([RobloxMcpWebManager.UpdateTest]::Compare('2.6.0','2.7.0') -lt 0) 'Downgrade comparison failed'
Check ([RobloxMcpWebManager.UpdateTest]::Compare('2.6.0-beta.10','2.6.0-beta.2') -gt 0) 'Numeric prerelease comparison failed'
Check ([RobloxMcpWebManager.UpdateTest]::Compare('2.6.0-beta','2.6.0') -lt 0) 'Stable release comparison failed'
Check ([RobloxMcpWebManager.UpdateTest]::Compare('2.6.0+one','2.6.0+two') -eq 0) 'Build metadata comparison failed'
Check ([RobloxMcpWebManager.UpdateTest]::Normalize('v2.6.0.0') -eq '2.6.0') 'EXE file version normalization failed'
Check ([RobloxMcpWebManager.UpdateTest]::Asset('v2.6.0',$false,$false,'RobloxMcpManager-v2.6.0.exe')) 'Matching stable EXE was not selected'
Check (-not [RobloxMcpWebManager.UpdateTest]::Asset('v2.6.0',$true,$false,'RobloxMcpManager-v2.6.0.exe')) 'Draft asset was selected'
Check (-not [RobloxMcpWebManager.UpdateTest]::Asset('v2.6.0',$false,$true,'RobloxMcpManager-v2.6.0.exe')) 'Prerelease asset was selected'
Check (-not [RobloxMcpWebManager.UpdateTest]::Asset('v2.6.0',$false,$false,'RobloxMcpManager-Android-v2.6.0.apk')) 'Android asset was selected for Windows'
Check (-not [RobloxMcpWebManager.UpdateTest]::Asset('v2.6.0',$false,$false,'RobloxMcpManager-v2.5.0.exe')) 'Mismatched version asset was selected'
$url = 'https://gitlab.com/ltseverydayyou/roblox-mcp-bridge/-/releases/v2.6.0/downloads/RobloxMcpManager-v2.6.0.exe'
Check ([RobloxMcpWebManager.UpdateTest]::Validate($url,'2.6.0') -eq $url) 'Release URL validation failed'
foreach ($bad in @($url.Replace('https:','http:'),$url.Replace('gitlab.com','gitlab.com.evil.invalid'),$url.Replace('v2.6.0.exe','v2.5.0.exe'),($url+'?redirect=elsewhere'))) {
    $rejected = $false
    try { [RobloxMcpWebManager.UpdateTest]::Validate($bad,'2.6.0') | Out-Null } catch { $rejected = $true }
    Check $rejected 'Invalid release URL was accepted'
}

$directory = Join-Path $env:TEMP ('manager-update-fixture-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $directory | Out-Null
try {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    foreach ($name in @('old','good','broken')) {
        $exitCode = if ($name -eq 'broken') { 7 } else { 0 }
        $cs = Join-Path $directory ($name+'.cs')
        $readyCode = if ($name -eq 'good') { 'var p=System.Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_STARTUP_READY"); if(!System.String.IsNullOrEmpty(p))System.IO.File.WriteAllText(p,"ready");' } else { '' }
        [IO.File]::WriteAllText($cs, 'public static class Entry { public static int Main() { '+$readyCode+'return '+$exitCode+'; } }')
        $exe = Join-Path $directory ($name+'.exe')
        & $csc /nologo /target:exe /out:$exe $cs
        if ($LASTEXITCODE -ne 0) { throw 'Could not compile updater fixture' }
        $bytes = [IO.File]::ReadAllBytes($exe)
        $padded = New-Object byte[] 60000
        [Array]::Copy($bytes,$padded,$bytes.Length)
        $padded[59999] = if ($name -eq 'old') { 1 } elseif ($name -eq 'good') { 2 } else { 3 }
        [IO.File]::WriteAllBytes($exe,$padded)
    }
    $helper = Join-Path $root 'scripts\windows-manager\manager-update.ps1'
    foreach ($mode in @('success','tampered','rollback','no-ready')) {
        $case = Join-Path $directory $mode
        New-Item -ItemType Directory -Path $case | Out-Null
        $target = Join-Path $case 'manager.exe'
        $download = Join-Path $case 'download.exe'
        $backup = Join-Path $case 'previous.exe'
        $report = Join-Path $case 'result.json'
        $planPath = Join-Path $case 'plan.json'
        $startupReady = Join-Path $case 'startup.ready'
        Copy-Item -LiteralPath (Join-Path $directory 'old.exe') -Destination $target
        $fixture = if ($mode -eq 'rollback') { 'broken.exe' } elseif ($mode -eq 'no-ready') { 'old.exe' } else { 'good.exe' }
        Copy-Item -LiteralPath (Join-Path $directory $fixture) -Destination $download
        $hash = (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash
        if ($mode -eq 'tampered') { $hash = '0' * 64 }
        [ordered]@{ target=$target; download=$download; backup=$backup; report=$report; sha256=$hash; size=60000; startupReady=$startupReady; version='2.6.0'; hostPid=0; parentPid=0 } | ConvertTo-Json | Set-Content -LiteralPath $planPath -Encoding UTF8
        $process = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"'+$helper+'"'),'-PlanPath',('"'+$planPath+'"')) -Wait -PassThru -WindowStyle Hidden
        $result = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
        if ($mode -eq 'success') {
            Check ($process.ExitCode -eq 0 -and $result.success) 'Verified update failed'
            Check ((Get-FileHash -LiteralPath $target).Hash -eq $hash) 'Installed bytes differ from the verified download'
            Check ((Get-FileHash -LiteralPath $backup).Hash -eq (Get-FileHash -LiteralPath (Join-Path $directory 'old.exe')).Hash) 'Atomic replacement did not preserve the previous EXE'
        } else {
            Check ($process.ExitCode -eq 1 -and -not $result.success) 'Invalid update did not report failure'
            Check ((Get-FileHash -LiteralPath $target).Hash -eq (Get-FileHash -LiteralPath (Join-Path $directory 'old.exe')).Hash) 'Failure did not preserve or restore the previous EXE'
        }
        Check (-not (Test-Path -LiteralPath $startupReady)) 'Startup health marker was not removed'
        Check (-not (Test-Path -LiteralPath $planPath) -and -not (Test-Path -LiteralPath $download)) 'Updater did not clean its temporary files'
    }
} finally { Remove-Item -LiteralPath $directory -Recurse -Force }
Write-Output ('Windows update checks passed: ' + $checks)
