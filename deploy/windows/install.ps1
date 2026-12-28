<#
Install rdesk-agent as a Windows service. Run it from the unzipped package
folder, in PowerShell as Administrator (or run `rdesk-agent.exe install`):

  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Token rdt_...
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall          # keeps the device id and key
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall -Purge   # deletes them too
  # a service on a private network with its own CA (install-server.sh --lan):
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -CaFile .\rdesk-ca.crt

What it does:
  - copies the agent to %ProgramFiles%\rdesk
  - keeps the device id, key and account in %ProgramData%\rdesk\prod.json
    (readable by SYSTEM and Administrators only), creating them on first
    install, or taking them over from an earlier per-user install
  - registers the service "rdesk-agent" (starts with Windows, restarts if it
    stops), which runs the agent as SYSTEM in the console session: the login
    and lock screens, UAC prompts and every signed-in user's desktop are
    reachable, and Ctrl+Alt+Del works (the SoftwareSASGeneration policy)
  - starts the tray icon (rdesk-agent.exe tray) at every user's login, and
    now; -NoTray leaves it out (the service runs either way)
  - prints the connect link

Updates: the agent fetches signed updates from its server and keeps them in
%ProgramData%\rdesk\updates; the service then runs the newest from there.

Logs: %ProgramData%\rdesk\agent.log and service.log
#>
#Requires -RunAsAdministrator
param(
    [switch]$Uninstall,
    # With -Uninstall: also delete the device id, key, account and logs.
    [switch]$Purge,
    # Service URL, if the package was built without one (wss://rdesk.example.com).
    [string]$SignalUrl = '',
    # The service's own CA root certificate (PEM), trusted next to the public CAs.
    [string]$CaFile = '',
    # One-time token from the dashboard ("Add desktop"): joins that account.
    [string]$Token = '',
    # Don't start the tray icon at login; only the service.
    [switch]$NoTray
)
$ErrorActionPreference = 'Stop'
$Service = 'rdesk-agent'
$Dest = Join-Path $env:ProgramFiles 'rdesk'
$Exe = Join-Path $Dest 'rdesk-agent.exe'
$Data = Join-Path $env:ProgramData 'rdesk'
$Config = Join-Path $Data 'prod.json'
$RunKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
$TrayValue = 'rdesk-tray'

function Stop-Agent {
    if (Get-Service $Service -ErrorAction SilentlyContinue) {
        Stop-Service $Service -Force -ErrorAction SilentlyContinue
    }
    # The per-user logon task of earlier versions.
    if (Get-ScheduledTask -TaskName $Service -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $Service -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $Service -Confirm:$false
    }
    # Tray icons too (they use the files being replaced).
    Get-Process rdesk-agent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
}

if ($Uninstall) {
    Stop-Agent
    # The Virtual Display Driver, if the agent installed it ("virtual display" setting).
    if (Test-Path $Exe) { & $Exe virtual-display remove }
    if (Get-Service $Service -ErrorAction SilentlyContinue) { sc.exe delete $Service | Out-Null }
    Remove-ItemProperty -Path $RunKey -Name $TrayValue -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName 'rdesk-agent' -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $Dest -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force (Join-Path $Data 'updates') -ErrorAction SilentlyContinue
    if ($Purge) {
        Remove-Item -Recurse -Force $Data -ErrorAction SilentlyContinue
        Write-Host 'Removed, with the device id and key.'
    } else {
        Write-Host "Removed. The device id and key are kept in $Data, for installing again (-Purge deletes them)."
    }
    Write-Host 'The desktop stays in your dashboard, offline, until you remove it there.'
    return
}

if (-not (Test-Path (Join-Path $PSScriptRoot 'rdesk-agent.exe'))) {
    throw "Run this from the unzipped rdesk-agent package (rdesk-agent.exe not found next to it)"
}
Stop-Agent
# Updates the agent staged itself: the package installed now replaces them
# (and the service starts from Program Files again, below).
Remove-Item -Recurse -Force (Join-Path $Data 'updates') -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $Dest | Out-Null
if ((Resolve-Path $PSScriptRoot).Path -ne (Resolve-Path $Dest).Path) {
    Copy-Item -Recurse -Force (Join-Path $PSScriptRoot '*') $Dest
}

# Settings: only SYSTEM and Administrators may read them (they hold the key).
New-Item -ItemType Directory -Force $Data | Out-Null
icacls $Data /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if (-not (Test-Path $Config)) {
    # Keep the device, key and account of an earlier per-user install.
    $old = Get-ChildItem -Path 'C:\Users\*\AppData\Roaming\rdesk\prod.json' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($old) {
        Copy-Item $old.FullName $Config
        Write-Host "Took over the device id and key from $($old.FullName)"
    }
}

if ($CaFile) { $CaFile = (Resolve-Path $CaFile).Path }
if (-not (Test-Path $Config)) {
    $initArgs = @('--config', $Config, 'init')
    if ($SignalUrl) { $initArgs += @('--signal-url', $SignalUrl) }
    if ($CaFile) { $initArgs += @('--ca-file', $CaFile) }
    if ($Token) { $initArgs += @('--token', $Token) }
    & $Exe @initArgs | Out-Null
    if ($LASTEXITCODE) { throw "rdesk-agent init failed" }
} else {
    if ($CaFile) {
        & $Exe --config $Config trust-ca $CaFile | Out-Null
        if ($LASTEXITCODE) { throw "rdesk-agent trust-ca failed" }
    }
    if ($Token) {
        & $Exe --config $Config enroll $Token | Out-Null
        if ($LASTEXITCODE) { throw "rdesk-agent enroll failed" }
    }
}

# WebRTC listens on UDP for the browser's direct connection; allow it up front.
Remove-NetFirewallRule -DisplayName 'rdesk-agent' -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'rdesk-agent' -Program $Exe -Direction Inbound -Protocol UDP -Action Allow | Out-Null

# Let services send Ctrl+Alt+Del (1 = services, 3 = services and Ease of Access).
$policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
New-ItemProperty -Path $policy -Name SoftwareSASGeneration -PropertyType DWord -Value 3 -Force | Out-Null

$bin = "`"$Exe`" --log-file `"$(Join-Path $Data 'service.log')`" service"
if (Get-Service $Service -ErrorAction SilentlyContinue) {
    sc.exe config $Service binPath= $bin start= auto | Out-Null
} else {
    New-Service -Name $Service -BinaryPathName $bin -DisplayName 'Tabdoor agent' -StartupType Automatic `
        -Description 'Remote desktop agent: shares this computer''s screen with the browsers you allow.' | Out-Null
}
# Restart after 5 s if it stops (counter resets daily).
sc.exe failure $Service reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null
Start-Service $Service

# The tray icon, for every user at login; and now for whoever is signed in
# (a scheduled task is how an elevated script starts a program as them).
if ($NoTray) {
    Remove-ItemProperty -Path $RunKey -Name $TrayValue -ErrorAction SilentlyContinue
} else {
    New-ItemProperty -Path $RunKey -Name $TrayValue -PropertyType String -Value "`"$Exe`" tray" -Force | Out-Null
    $user = (Get-CimInstance Win32_ComputerSystem).UserName
    if ($user) {
        $task = 'rdesk-tray-now'
        $action = New-ScheduledTaskAction -Execute $Exe -Argument 'tray'
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
        Register-ScheduledTask -TaskName $task -Action $action -Principal $principal -Force | Out-Null
        Start-ScheduledTask -TaskName $task
        Start-Sleep -Seconds 1
        Unregister-ScheduledTask -TaskName $task -Confirm:$false
    }
}

Write-Host "Installed to $Dest as the service '$Service' (starts with Windows)."
Write-Host "How it's doing:  & `"$Exe`" status"
Write-Host "Remove it:       & `"$Exe`" uninstall"
Write-Host "Logs:            $Data\agent.log, $Data\service.log"
Write-Host ""
Write-Host "Connect link (keep it secret, it grants full access):"
Write-Host ""
& $Exe --config $Config link
