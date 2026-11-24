<#
Install rdesk-agent for the signed-in Windows user. Run it from the unzipped
package folder, in PowerShell (as Administrator for full control, see below):

  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
  # a service on a private network with its own CA (install-server.sh --lan):
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -CaFile .\rdesk-ca.crt

What it does:
  - copies the agent to %LOCALAPPDATA%\Programs\rdesk
  - creates the device id and key (%APPDATA%\rdesk\prod.json) on first install
  - registers a logon task "rdesk-agent" that starts the agent whenever this
    user signs in (and restarts it if it stops), then starts it now
  - prints the connect link

The agent has to run inside the user's desktop session, so it is a logon
task rather than a service. For an unattended machine, set up automatic
sign-in for this user. Run as Administrator, the task gets the user's full
token, so the agent can also control elevated windows (Task Manager,
installers); otherwise Windows blocks input to them.
Logs: %LOCALAPPDATA%\rdesk\agent.log
#>
param(
    [switch]$Uninstall,
    [string]$AgentProfile = 'prod',
    # Service URL, if the package was built without one (wss://rdesk.example.com).
    [string]$SignalUrl = '',
    # The service's own CA root certificate (PEM), trusted next to the public CAs.
    [string]$CaFile = '',
    # One-time token from the dashboard ("Add desktop"): joins that account.
    [string]$Token = ''
)
$ErrorActionPreference = 'Stop'
$Dest = Join-Path $env:LOCALAPPDATA 'Programs\rdesk'
$Exe = Join-Path $Dest 'rdesk-agent.exe'
$Log = Join-Path $env:LOCALAPPDATA 'rdesk\agent.log'
$Task = 'rdesk-agent'
$Me = [Security.Principal.WindowsIdentity]::GetCurrent()
$IsAdmin = ([Security.Principal.WindowsPrincipal]$Me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

function Stop-Agent {
    if (Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $Task }
    Get-Process rdesk-agent -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Exe } | Stop-Process -Force
    Start-Sleep -Milliseconds 500
}

if ($Uninstall) {
    Stop-Agent
    if (Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $Task -Confirm:$false }
    if ($IsAdmin) { Remove-NetFirewallRule -DisplayName 'rdesk-agent' -ErrorAction SilentlyContinue }
    Remove-Item -Recurse -Force $Dest -ErrorAction SilentlyContinue
    Write-Host "Removed. Device id and key are kept in $env:APPDATA\rdesk (delete it to forget them)."
    return
}

if (-not (Test-Path (Join-Path $PSScriptRoot 'rdesk-agent.exe'))) {
    throw "Run this from the unzipped rdesk-agent package (rdesk-agent.exe not found next to it)"
}
Stop-Agent
New-Item -ItemType Directory -Force $Dest | Out-Null
if ((Resolve-Path $PSScriptRoot).Path -ne (Resolve-Path $Dest).Path) {
    Copy-Item -Recurse -Force (Join-Path $PSScriptRoot '*') $Dest
}

if ($CaFile) { $CaFile = (Resolve-Path $CaFile).Path }
$Config = Join-Path $env:APPDATA "rdesk\$AgentProfile.json"
if (-not (Test-Path $Config)) {
    $initArgs = @('--profile', $AgentProfile, 'init')
    if ($SignalUrl) { $initArgs += @('--signal-url', $SignalUrl) }
    if ($CaFile) { $initArgs += @('--ca-file', $CaFile) }
    if ($Token) { $initArgs += @('--token', $Token) }
    & $Exe @initArgs | Out-Null
    if ($LASTEXITCODE) { throw "rdesk-agent init failed" }
} else {
    if ($CaFile) {
        & $Exe --profile $AgentProfile trust-ca $CaFile | Out-Null
        if ($LASTEXITCODE) { throw "rdesk-agent trust-ca failed" }
    }
    if ($Token) {
        & $Exe --profile $AgentProfile enroll $Token | Out-Null
        if ($LASTEXITCODE) { throw "rdesk-agent enroll failed" }
    }
}

if ($IsAdmin) {
    # WebRTC listens on UDP for the browser's direct connection; allow it
    # up front instead of Windows asking on the first session.
    Remove-NetFirewallRule -DisplayName 'rdesk-agent' -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'rdesk-agent' -Program $Exe -Direction Inbound -Protocol UDP -Action Allow | Out-Null
}

$action = New-ScheduledTaskAction -Execute $Exe -WorkingDirectory $Dest `
    -Argument "--profile $AgentProfile --log-file `"$Log`" run --no-console"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $Me.Name
$level = if ($IsAdmin) { 'Highest' } else { 'Limited' }
$principal = New-ScheduledTaskPrincipal -UserId $Me.Name -LogonType Interactive -RunLevel $level
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $Task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $Task

Write-Host "Installed to $Dest; starts at every sign-in of $($Me.Name)."
if (-not $IsAdmin) { Write-Host "Not run as Administrator: elevated windows won't accept remote input." }
Write-Host "Logs: $Log"
Write-Host ""
Write-Host "Connect link (keep it secret, it grants full access):"
Write-Host ""
& $Exe --profile $AgentProfile link
