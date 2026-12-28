<#
Install tabdoor-agent as a Windows service. Run it from the unzipped package
folder, in PowerShell as Administrator (or run `tabdoor-agent.exe install`):

  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Token rdt_...
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall          # keeps the device id and key
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall -Purge   # deletes them too
  # a service on a private network with its own CA (install-server.sh --lan):
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -CaFile .\rdesk-ca.crt

What it does:
  - copies the agent to %ProgramFiles%\tabdoor
  - keeps the device id, key and account in %ProgramData%\tabdoor\prod.json
    (readable by SYSTEM and Administrators only), creating them on first
    install, or taking them over from an earlier per-user install
  - registers the service "tabdoor-agent" (starts with Windows, restarts if it
    stops), which runs the agent as SYSTEM in the console session: the login
    and lock screens, UAC prompts and every signed-in user's desktop are
    reachable, and Ctrl+Alt+Del works (the SoftwareSASGeneration policy)
  - starts the tray icon (tabdoor-agent.exe tray) at every user's login, and
    now; -NoTray leaves it out (the service runs either way)
  - prints the connect link

Updates: the agent fetches signed updates from its server and keeps them in
%ProgramData%\tabdoor\updates; the service then runs the newest from there.

Logs: %ProgramData%\tabdoor\agent.log and service.log
#>
#Requires -RunAsAdministrator
param(
    [switch]$Uninstall,
    # With -Uninstall: also delete the device id, key, account and logs.
    [switch]$Purge,
    # Service URL, if the package was built without one (wss://tabdoor.example.com).
    [string]$SignalUrl = '',
    # The service's own CA root certificate (PEM), trusted next to the public CAs.
    [string]$CaFile = '',
    # One-time token from the dashboard ("Add desktop"): joins that account.
    [string]$Token = '',
    # Don't start the tray icon at login; only the service.
    [switch]$NoTray
)
$ErrorActionPreference = 'Stop'
$Service = 'tabdoor-agent'
$Dest = Join-Path $env:ProgramFiles 'tabdoor'
$Exe = Join-Path $Dest 'tabdoor-agent.exe'
$Data = Join-Path $env:ProgramData 'tabdoor'
$Config = Join-Path $Data 'prod.json'
$RunKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
$TrayValue = 'tabdoor-tray'
# The names from before the rename to Tabdoor. Installing moves such an
# install over, keeping its device id and key; uninstalling removes either.
$OldService = 'rdesk-agent'
$OldDest = Join-Path $env:ProgramFiles 'rdesk'
$OldData = Join-Path $env:ProgramData 'rdesk'
$OldTrayValue = 'rdesk-tray'

function Stop-Agent {
    foreach ($s in $Service, $OldService) {
        if (Get-Service $s -ErrorAction SilentlyContinue) {
            Stop-Service $s -Force -ErrorAction SilentlyContinue
        }
    }
    # The per-user logon task of earlier versions.
    if (Get-ScheduledTask -TaskName $OldService -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $OldService -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $OldService -Confirm:$false
    }
    # Tray icons too (they use the files being replaced).
    Get-Process tabdoor-agent, rdesk-agent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
}

# Remove what an install under the old names left, except its settings folder.
function Remove-OldInstall {
    if (Get-Service $OldService -ErrorAction SilentlyContinue) { sc.exe delete $OldService | Out-Null }
    Remove-ItemProperty -Path $RunKey -Name $OldTrayValue -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName 'rdesk-agent' -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $OldDest -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force (Join-Path $OldData 'updates') -ErrorAction SilentlyContinue
}

if ($Uninstall) {
    Stop-Agent
    # The Virtual Display Driver, if the agent installed it ("virtual display" setting).
    $any = @($Exe, (Join-Path $OldDest 'rdesk-agent.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($any) { & $any virtual-display remove }
    if (Get-Service $Service -ErrorAction SilentlyContinue) { sc.exe delete $Service | Out-Null }
    Remove-ItemProperty -Path $RunKey -Name $TrayValue -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName 'tabdoor-agent' -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $Dest -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force (Join-Path $Data 'updates') -ErrorAction SilentlyContinue
    Remove-OldInstall
    if ($Purge) {
        Remove-Item -Recurse -Force $Data, $OldData -ErrorAction SilentlyContinue
        Write-Host 'Removed, with the device id and key.'
    } else {
        $kept = @($Data, $OldData) | Where-Object { Test-Path (Join-Path $_ 'prod.json') }
        Write-Host "Removed. The device id and key are kept in $($kept -join ', '), for installing again (-Purge deletes them)."
    }
    Write-Host 'The desktop stays in your dashboard, offline, until you remove it there.'
    return
}

if (-not (Test-Path (Join-Path $PSScriptRoot 'tabdoor-agent.exe'))) {
    throw "Run this from the unzipped tabdoor-agent package (tabdoor-agent.exe not found next to it)"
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
# Any user can create folders in ProgramData, and whoever wrote the settings
# knows the key: only take over what an administrator or SYSTEM put there.
function Test-OldSettings {
    $file = Join-Path $OldData 'prod.json'
    if (-not (Test-Path $file)) { return $false }
    foreach ($p in $OldData, $file) {
        $owner = (Get-Acl $p).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
        if ($owner -notin 'S-1-5-18', 'S-1-5-32-544' -and -not (Test-Path (Join-Path $OldDest 'rdesk-agent.exe'))) {
            Write-Warning "Not using $file`: it wasn't written by an administrator. This computer gets a new device id."
            return $false
        }
    }
    return $true
}
if (-not (Test-Path $Config) -and (Test-OldSettings)) {
    # An install from before the rename: its settings and logs. Errors stop the
    # script here, before anything old is deleted.
    foreach ($f in 'prod.json', 'agent.log', 'service.log') {
        $from = Join-Path $OldData $f
        if (Test-Path $from) { Copy-Item $from (Join-Path $Data $f) }
    }
    Remove-Item -Recurse -Force $OldData -ErrorAction SilentlyContinue
    Write-Host "Took over the device id and key from $OldData"
}
Remove-OldInstall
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
    if ($LASTEXITCODE) { throw "tabdoor-agent init failed" }
} else {
    if ($CaFile) {
        & $Exe --config $Config trust-ca $CaFile | Out-Null
        if ($LASTEXITCODE) { throw "tabdoor-agent trust-ca failed" }
    }
    if ($Token) {
        & $Exe --config $Config enroll $Token | Out-Null
        if ($LASTEXITCODE) { throw "tabdoor-agent enroll failed" }
    }
}

# WebRTC listens on UDP for the browser's direct connection; allow it up front.
Remove-NetFirewallRule -DisplayName 'tabdoor-agent' -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'tabdoor-agent' -Program $Exe -Direction Inbound -Protocol UDP -Action Allow | Out-Null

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
        $task = 'tabdoor-tray-now'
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
