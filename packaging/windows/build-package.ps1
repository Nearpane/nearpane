<#
Build the Windows agent package: dist\tabdoor-agent-windows-x86_64.zip

  $env:RDESK_PROD_SIGNAL_URL = "wss://tabdoor.example.com"
  packaging\windows\build-package.ps1

The zip holds tabdoor-agent.exe, the GStreamer DLLs it and its plugins need
(found by walking the PE import tables), the plugins in lib\gstreamer-1.0,
install.ps1, and the Virtual Display Driver in vdd\. Users need nothing else
installed.

Needs on the build machine: Rust (MSVC toolchain), the GStreamer 1.22+ MSVC
x86_64 runtime and development installers (complete install, which includes
x264), and pkg-config on PATH. See .github/workflows/windows.yml.
#>
param(
    # GStreamer install root; the installer sets this variable.
    [string]$GstRoot = $env:GSTREAMER_1_0_ROOT_MSVC_X86_64
)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Out = Join-Path $Root 'dist\tabdoor-agent-windows-x86_64.zip'
if (-not $GstRoot -or -not (Test-Path (Join-Path $GstRoot 'bin\gstreamer-1.0-0.dll'))) {
    throw "GStreamer not found; install the MSVC x86_64 runtime + devel packages or pass -GstRoot"
}
$GstBin = Join-Path $GstRoot 'bin'
$GstPlugins = Join-Path $GstRoot 'lib\gstreamer-1.0'

# GStreamer plugins (gst<name>.dll) the agent's pipeline uses.
$Plugins = @(
    'coreelements'      # queue, capsfilter
    'd3d11'             # d3d11screencapturesrc, d3d11convert, d3d11download
    'videoconvertscale' # videoconvert
    'x264'              # x264enc (default encoder)
    'openh264'          # openh264enc (fallback)
    'videoparsersbad'   # h264parse
    'rtp'               # rtph264pay, ULPFEC/RED
    'rtpmanager'        # rtpbin, retransmission
    'webrtc'            # webrtcbin
    'app'               # appsrc/appsink, used inside webrtcbin's data channels
    'nice'              # ICE
    'dtls', 'srtp', 'sctp'
    'wasapi2'           # wasapi2src: the machine's sound (loopback)
    'audioconvert', 'audioresample', 'opus'
)
# GPU encoders, packaged when this GStreamer has them (the agent tries them
# and falls back to x264): NVIDIA, Intel Quick Sync, AMD, and Media
# Foundation (whatever encoder Windows offers).
$OptionalPlugins = @('nvcodec', 'qsv', 'amfcodec', 'mediafoundation')
# Every element the pipeline and webrtcbin create.
$Elements = @(
    'queue', 'capsfilter', 'd3d11screencapturesrc', 'd3d11convert', 'd3d11download', 'videoconvert', 'x264enc',
    'h264parse', 'rtph264pay', 'webrtcbin', 'appsrc', 'appsink', 'nicesrc', 'nicesink',
    'dtlssrtpenc', 'dtlssrtpdec', 'srtpenc', 'srtpdec', 'sctpenc', 'sctpdec', 'rtpbin',
    'rtpfunnel', 'rtprtxsend', 'rtpstorage', 'rtpulpfecenc', 'rtpredenc',
    'wasapi2src', 'audioconvert', 'audioresample', 'valve', 'opusenc', 'rtpopuspay'
)

# The Virtual Display Driver (github.com/VirtualDrivers/Virtual-Display-Driver,
# MIT, signed by the SignPath Foundation), for the "virtual display" setting:
# screens of the browser's exact size. The agent installs it only when that
# setting is turned on (agent/src/platform/windows/vdd.rs). Downloaded here, not
# at install time, since many machines can't reach GitHub.
$VddUrl = 'https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/25.5.2/Signed-Driver-v24.12.24-x64.zip'
$VddSha256 = 'f93e7ce3d640c83c419b1b72d2c83b2d8e34d83e8b7ba11f3328a40d2da82fa4'
$VddSigner = '*O=SignPath Foundation*'

# Names of the DLLs a PE file imports (normal and delay-loaded).
function Get-PeImports([string]$Path) {
    $b = [IO.File]::ReadAllBytes($Path)
    $pe = [BitConverter]::ToInt32($b, 0x3C)
    $nsec = [BitConverter]::ToUInt16($b, $pe + 6)
    $optSize = [BitConverter]::ToUInt16($b, $pe + 20)
    $opt = $pe + 24
    $dirs = if ([BitConverter]::ToUInt16($b, $opt) -eq 0x20b) { $opt + 112 } else { $opt + 96 }
    $sections = $opt + $optSize
    $toOffset = {
        param([long]$rva)
        for ($i = 0; $i -lt $nsec; $i++) {
            $s = $sections + 40 * $i
            $va = [BitConverter]::ToUInt32($b, $s + 12)
            $size = [Math]::Max([BitConverter]::ToUInt32($b, $s + 8), [BitConverter]::ToUInt32($b, $s + 16))
            if ($rva -ge $va -and $rva -lt $va + $size) { return $rva - $va + [BitConverter]::ToUInt32($b, $s + 20) }
        }
        return -1
    }
    $names = @()
    # (directory index, descriptor size, offset of the DLL name RVA)
    foreach ($d in @(@(1, 20, 12), @(13, 32, 4))) {
        $rva = [BitConverter]::ToUInt32($b, $dirs + 8 * $d[0])
        if ($rva -eq 0) { continue }
        $off = & $toOffset $rva
        while ($off -ge 0) {
            $nameRva = [BitConverter]::ToUInt32($b, $off + $d[2])
            if ($nameRva -eq 0) { break }
            $n = & $toOffset $nameRva
            $e = $n
            while ($b[$e] -ne 0) { $e++ }
            $names += [Text.Encoding]::ASCII.GetString($b, $n, $e - $n)
            $off += $d[1]
        }
    }
    $names
}

Write-Host '==> Building agent (release)'
Push-Location (Join-Path $Root 'agent')
cargo build --release --quiet
if ($LASTEXITCODE) { throw 'cargo build failed' }
Pop-Location

$Stage = Join-Path ([IO.Path]::GetTempPath()) ("tabdoor-pkg-" + [Guid]::NewGuid())
$StagePlugins = Join-Path $Stage 'lib\gstreamer-1.0'
New-Item -ItemType Directory -Force $StagePlugins | Out-Null
try {
    Copy-Item (Join-Path $Root 'agent\target\release\tabdoor-agent.exe') $Stage
    # Agents from before the rename to Tabdoor accept an update only if it has
    # this name (OLD_EXE in agent/src/update.rs).
    Copy-Item (Join-Path $Root 'agent\target\release\tabdoor-agent.exe') (Join-Path $Stage 'rdesk-agent.exe')
    Copy-Item (Join-Path $Root 'deploy\windows\install.ps1') $Stage

    Write-Host '==> Virtual Display Driver'
    $vdd = Join-Path $Stage 'vdd'
    $vddZip = Join-Path $Stage 'vdd.zip'
    Invoke-WebRequest -UseBasicParsing $VddUrl -OutFile $vddZip
    if ((Get-FileHash -Algorithm SHA256 $vddZip).Hash -ne $VddSha256) { throw "the Virtual Display Driver download doesn't match its SHA-256" }
    Expand-Archive $vddZip $vdd
    Remove-Item $vddZip
    $sig = Get-AuthenticodeSignature (Join-Path $vdd 'mttvdd.cat')
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike $VddSigner) {
        throw "the Virtual Display Driver's catalog isn't validly signed by the SignPath Foundation ($($sig.Status), $($sig.SignerCertificate.Subject))"
    }
    # The agent trusts this publisher only while it installs the driver.
    [IO.File]::WriteAllBytes((Join-Path $vdd 'signer.cer'), $sig.SignerCertificate.RawData)
    Copy-Item (Join-Path $Root 'packaging\windows\vdd\LICENSE.txt') $vdd

    Write-Host "==> Plugins from $GstPlugins"
    foreach ($p in $Plugins) {
        $f = Join-Path $GstPlugins "gst$p.dll"
        if (-not (Test-Path $f)) { throw "missing GStreamer plugin: $f" }
        Copy-Item $f $StagePlugins
    }
    foreach ($p in $OptionalPlugins) {
        $f = Join-Path $GstPlugins "gst$p.dll"
        if (Test-Path $f) { Copy-Item $f $StagePlugins } else { Write-Host "    (no $p plugin here: left out)" }
    }

    Write-Host '==> Libraries'
    # Walk the imports from the agent and the plugins. Take DLLs from the
    # GStreamer folder, and the Visual C++ runtime from System32 (an app-local
    # copy is allowed and spares users installing the redistributable).
    # Everything else is part of Windows.
    $System32 = [Environment]::GetFolderPath('System')
    $seen = @{}
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue((Join-Path $Stage 'tabdoor-agent.exe'))
    Get-ChildItem $StagePlugins -Filter *.dll | ForEach-Object { $queue.Enqueue($_.FullName) }
    while ($queue.Count) {
        foreach ($dll in Get-PeImports $queue.Dequeue()) {
            $key = $dll.ToLowerInvariant()
            if ($seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            $src = Join-Path $GstBin $dll
            if (-not (Test-Path $src) -and $key -match '^(vcruntime|msvcp|concrt)140') { $src = Join-Path $System32 $dll }
            if (-not (Test-Path $src)) { continue }
            Copy-Item $src $Stage
            $queue.Enqueue((Join-Path $Stage $dll))
        }
    }
    $count = (Get-ChildItem $Stage -Filter *.dll).Count
    Write-Host "    $count libraries, $($Plugins.Count) plugins"

    # Check the elements load from the staged files alone: run gst-inspect
    # from inside the stage so its DLL lookups land there too.
    $inspect = Join-Path $Stage 'gst-inspect-1.0.exe'
    Copy-Item (Join-Path $GstBin 'gst-inspect-1.0.exe') $inspect
    $env:GST_PLUGIN_SYSTEM_PATH_1_0 = $StagePlugins
    $env:GST_PLUGIN_PATH_1_0 = ''
    $env:GST_REGISTRY_1_0 = Join-Path $Stage 'check-registry.bin'
    $env:GST_REGISTRY_FORK = 'no'
    $savedPath = $env:PATH
    $env:PATH = "$Stage;$System32;$env:SystemRoot"
    try {
        foreach ($e in $Elements) {
            & $inspect --exists $e
            if ($LASTEXITCODE) { throw "package lacks element $e (add its plugin to `$Plugins)" }
        }
    } finally {
        $env:PATH = $savedPath
        Remove-Item $inspect, $env:GST_REGISTRY_1_0 -ErrorAction SilentlyContinue
    }
    Write-Host "    all $($Elements.Count) required elements present"

    Write-Host '==> Packing'
    New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
    if (Test-Path $Out) { Remove-Item $Out }
    Compress-Archive -Path (Join-Path $Stage '*') -DestinationPath $Out
} finally {
    Remove-Item -Recurse -Force $Stage -ErrorAction SilentlyContinue
}
$mb = [Math]::Round((Get-Item $Out).Length / 1MB, 1)
Write-Host ""
Write-Host "Built $Out ($mb MB)"
if (-not $env:RDESK_PROD_SIGNAL_URL) { Write-Host 'Note: built without RDESK_PROD_SIGNAL_URL; `init` will need --signal-url.' }
