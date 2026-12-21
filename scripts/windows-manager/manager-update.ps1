[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$PlanPath)

$ErrorActionPreference = 'Stop'
$plan = Get-Content -LiteralPath $PlanPath -Raw | ConvertFrom-Json
$target = [IO.Path]::GetFullPath([string]$plan.target)
$download = [IO.Path]::GetFullPath([string]$plan.download)
$backup = [IO.Path]::GetFullPath([string]$plan.backup)
$report = [IO.Path]::GetFullPath([string]$plan.report)
$stage = Join-Path ([IO.Path]::GetDirectoryName($target)) ('.manager-stage-' + [Guid]::NewGuid().ToString('N') + '.exe')
$replaced = $false
$success = $false
$child = $null
$startupReady = if ($plan.startupReady) { [IO.Path]::GetFullPath([string]$plan.startupReady) } else { $null }

function Test-UpdateFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path
    if ($item.Length -lt 50000 -or ([long]$plan.size -gt 0 -and $item.Length -ne [long]$plan.size)) { throw 'The manager update size is invalid.' }
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ine [string]$plan.sha256) { throw 'The manager update checksum is invalid.' }
    $stream = [IO.File]::OpenRead($Path)
    try { if ($stream.ReadByte() -ne 0x4D -or $stream.ReadByte() -ne 0x5A) { throw 'The manager update is not a Windows executable.' } }
    finally { $stream.Dispose() }
}

try {
    if ([string]$plan.sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'The update plan has no valid checksum.' }
    Test-UpdateFile $download
    Copy-Item -LiteralPath $download -Destination $stage
    Test-UpdateFile $stage
    foreach ($procId in @([int]$plan.hostPid, [int]$plan.parentPid)) {
        if ($procId -le 0 -or $procId -eq $PID) { continue }
        $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($proc -and -not $proc.WaitForExit(60000)) { throw 'The previous manager did not close; its executable was left untouched.' }
    }
    $until = [DateTime]::UtcNow.AddSeconds(20)
    while ($true) {
        try {
            if (Test-Path -LiteralPath $target) { [IO.File]::Replace($stage, $target, $backup, $true) }
            else { [IO.File]::Move($stage, $target) }
            $replaced = $true
            break
        } catch { if ([DateTime]::UtcNow -ge $until) { throw }; Start-Sleep -Milliseconds 300 }
    }
    Test-UpdateFile $target
    [ordered]@{ success = $true; version = $plan.version; message = 'Manager update installed.'; backup = $backup } | ConvertTo-Json | Set-Content -LiteralPath $report -Encoding UTF8
    if ($startupReady) { [Environment]::SetEnvironmentVariable('ROBLOX_MCP_MANAGER_STARTUP_READY',$startupReady,'Process') }
    $child = Start-Process -FilePath $target -PassThru
    if ($startupReady) {
        $readyUntil = [DateTime]::UtcNow.AddSeconds(20)
        while (-not (Test-Path -LiteralPath $startupReady)) {
            if ($child.HasExited) { throw 'The updated manager closed before its UI became ready.' }
            if ([DateTime]::UtcNow -ge $readyUntil) { throw 'The updated manager did not report a ready UI.' }
            Start-Sleep -Milliseconds 200
        }
    } else {
        Start-Sleep -Milliseconds 1200
        if ($child.HasExited -and $child.ExitCode -ne 0) { throw 'The updated manager could not start.' }
    }
    $success = $true
} catch {
    $message = $_.Exception.Message
    if ($child -and -not $child.HasExited) { & taskkill.exe /PID $child.Id /T /F 2>&1 | Out-Null; $child.WaitForExit(5000) | Out-Null }
    [Environment]::SetEnvironmentVariable('ROBLOX_MCP_MANAGER_STARTUP_READY',$null,'Process')
    if ($replaced -and (Test-Path -LiteralPath $backup)) {
        try { [IO.File]::Copy($backup, $target, $true); $message += ' The previous manager was restored.' } catch { $message += ' Restore the backup at ' + $backup + '.' }
    }
    [ordered]@{ success = $false; message = $message; backup = $backup } | ConvertTo-Json | Set-Content -LiteralPath $report -Encoding UTF8
    if (Test-Path -LiteralPath $target) { try { Start-Process -FilePath $target } catch { } }
} finally {
    foreach ($file in @($stage, $download, $PlanPath, $startupReady)) { if ($file -and (Test-Path -LiteralPath $file)) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue } }
}
if (-not $success) { exit 1 }
