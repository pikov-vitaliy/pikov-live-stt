<#
.SYNOPSIS
Checks what the Windows program needs, and with -Download installs what is missing.

.DESCRIPTION
Without -Download nothing is changed: the script says what is there, what is
missing and how much would be downloaded. With -Download it creates two Python
environments and fetches two models into -Folder, then writes their places to
settings.json. If Python or ffmpeg is missing, winget installs it for you.
Settings that already work are left as they are.

.EXAMPLE
.\setup.ps1
.\setup.ps1 -Download
#>
[CmdletBinding()]
param(
    [switch] $Download,
    # Also replaces a recognition model that works with the newer one.
    [switch] $Update,
    # Environments and models go here: about 5.5 GB with an NVIDIA card, 2 GB without.
    [string] $Folder = (Join-Path $env:LOCALAPPDATA 'Pikov LiveSTT\engine-data')
)
$ErrorActionPreference = 'Stop'
# Invoke-WebRequest and pip are much slower with a progress bar in Windows PowerShell.
$ProgressPreference = 'SilentlyContinue'

$Home_ = if ($env:LIVE_STT_HOME) { $env:LIVE_STT_HOME } else { Join-Path $env:LOCALAPPDATA 'Pikov LiveSTT' }
# The program starts its engine from another folder, so the places it is given must be complete.
$Folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Folder)
$Home_ = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Home_)
$SettingsFile = Join-Path $Home_ 'settings.json'
# Python looks for modules in the current folder first, so it must be one that is known.
Set-Location -LiteralPath $PSScriptRoot
$Engine = Join-Path $PSScriptRoot 'engine'

# The versions the program was tested with.
$Recognition = 'onnx-asr==0.14.0', 'onnxruntime==1.32.0', 'numpy==2.4.6'
$Torch = 'torch==2.11.0'
$Speakers = 'transformers==5.25.1', 'numpy'
$SpeakerModel = 'nvidia/Nemotron-3-Diarization'
$GigaAM = 'https://huggingface.co/istupakov/gigaam-v4-onnx/resolve/8dc5855a691fb7f77081a46bf74c33980647c137'
$GigaAMFiles = [ordered]@{
    'LICENSE.txt'                   = 'd02ed0afc408cb4ed5eb34b233096ad8c3db8b6751cd9385276a6725dbf92925'
    'config.json'                   = '90a6eaf3b2c8de5b64cd42cebd7b7816a0cec6d75cc175b6647b84b1a0649b7d'
    'v4_rnnt_e2e_vocab.txt'         = '4af4f59269ff664ea6a55838b12fa0cb5e07bd5e019202b4d38b3fbc9275e923'
    'v4_rnnt_e2e_joint.int8.onnx'   = 'b8a9206d22d64530a1ec8171f5a346da40da12f7af5d3a02d49c6fd0e4b19d03'
    'v4_rnnt_e2e_decoder.int8.onnx' = '8a2c5bda3f593e74edca88a63fc1fc29925a78f37ca31ec4a1183ba6449d6612'
    'v4_rnnt_encoder.int8.onnx'     = '2709bd3955d33d3f966e2ede092f957bf629010f48fbc120e3773343d8c7f922'
}

# Runs a program and returns its exit code; its messages go to the screen only when asked.
function Invoke-Program([string] $Program, [string[]] $Arguments, [switch] $Show) {
    # Windows PowerShell turns every line of stderr into an error that would stop the script.
    $ErrorActionPreference = 'Continue'
    if ($Show) {
        # An empty line of stderr would be shown as the name of its type.
        & $Program @Arguments 2>&1 | ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { @($_.TargetObject, $_.Exception.Message | Where-Object { $_ })[0] } else { $_ } } |
            Where-Object { "$_".Trim() } | ForEach-Object { Write-Host "    $_" }
    }
    else { & $Program @Arguments 2>&1 | Out-Null }
    $LASTEXITCODE
}

# Runs a few lines of Python and returns '' or the last line of the error.
function Test-Python([string] $Python, [string] $Code, [string[]] $Arguments, [string] $Cache) {
    if (-not $Python -or -not (Get-Command $Python -ErrorAction Ignore)) { return "$Python was not found" }
    $ErrorActionPreference = 'Continue'
    $before = $env:HF_HOME, $env:HF_HUB_OFFLINE
    # The program works without the network, so the check does too.
    $env:HF_HUB_OFFLINE = '1'
    if ($Cache) { $env:HF_HOME = $Cache }
    try {
        $said = @(& $Python -X utf8 -c $Code @Arguments 2>&1 | ForEach-Object { "$_" } | Where-Object { $_.Trim() })
        if ($LASTEXITCODE -eq 0) { return '' }
        if ($said) { $said[-1] } else { "exit code $LASTEXITCODE" }
    }
    finally { $env:HF_HOME, $env:HF_HUB_OFFLINE = $before }
}

function Find-Python {
    foreach ($version in '3.13', '3.12', '3.11', '3.14') {
        if ((Get-Command py -ErrorAction Ignore) -and (Invoke-Program 'py' @("-$version", '-c', 'pass')) -eq 0) {
            return 'py', "-$version"
        }
    }
    if ((Get-Command python -ErrorAction Ignore) -and
        (Invoke-Program 'python' @('-c', 'import sys; sys.exit(not (3, 11) <= sys.version_info[:2] <= (3, 14))')) -eq 0) {
        return , 'python'
    }
}

# This window may have been opened before an installation and then knows only the old PATH.
function Update-Path {
    $env:PATH = (@($env:PATH) + @('Machine', 'User' | ForEach-Object { [Environment]::GetEnvironmentVariable('PATH', $_) })) -join ';'
}

# Installs a program with the package manager of Windows and makes it visible here.
function Install-Package([string] $Id) {
    $code = if (Get-Command winget -ErrorAction Ignore) {
        Invoke-Program 'winget' @('install', '--id', $Id, '--exact', '--source', 'winget', '--disable-interactivity') -Show
    } else { 'winget was not found' }
    Update-Path
    $code
}

# A new environment, or the one from an earlier start with the missing packages added.
function Install-Environment([string] $Path, [object[]] $Steps) {
    $python = Join-Path $Path 'Scripts\python.exe'
    # Without pip it was cut off while being made, and nothing in it can be used.
    if (-not (Test-Path -LiteralPath $python) -or (Invoke-Program $python @('-m', 'pip', '--version')) -ne 0) {
        # Only an environment may be made again: a folder with other files is not ours to empty.
        if ((Get-ChildItem -LiteralPath $Path -Force -ErrorAction Ignore) -and -not (Test-Path -LiteralPath (Join-Path $Path 'pyvenv.cfg'))) {
            throw "$Path holds other files. Choose another place with -Folder."
        }
        $base = @(Find-Python)
        if (-not $base) {
            Write-Host '    Python 3.13'
            $null = Install-Package 'Python.Python.3.13'
            $base = @(Find-Python)
        }
        if (-not $base) { throw 'Python 3.11 to 3.14 was not found. Install it from https://www.python.org/downloads/windows/ and start this script again.' }
        $arguments = @($base | Select-Object -Skip 1) + @('-m', 'venv', '--clear', $Path)
        if ((Invoke-Program $base[0] $arguments -Show) -ne 0) { throw "The environment $Path could not be created." }
    }
    foreach ($step in $Steps) {
        $arguments = @('-m', 'pip', 'install', '--disable-pip-version-check', '--progress-bar', 'off') + $step
        if ((Invoke-Program $python $arguments -Show) -ne 0) { throw "pip could not install: $step. Start the script again to continue." }
    }
    $python
}

# Get-FileHash is missing when Windows PowerShell is started from PowerShell 7.
function Get-Sha256([string] $Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-' } finally { $stream.Dispose(); $sha.Dispose() }
}

# Continues a file that was cut off, and keeps it only when it is the right one.
function Save-Verified([string] $Url, [string] $Target, [string] $Sha256) {
    if ((Test-Path -LiteralPath $Target) -and (Get-Sha256 $Target) -eq $Sha256) { return }
    $part = "$Target.part"
    Write-Host "    $(Split-Path $Target -Leaf)"
    foreach ($attempt in 1, 2) {
        $code = Invoke-Program 'curl.exe' @('--silent', '--show-error', '--fail', '--location', '--retry', '3', '--continue-at', '-', '--output', $part, $Url) -Show
        $hash = if (Test-Path -LiteralPath $part) { Get-Sha256 $part } else { 'none' }
        if ($hash -eq $Sha256) { break }
        # 0: complete but wrong. 33 and 36: the server cannot continue. Once more from the beginning.
        if ($code -in 0, 33, 36 -and $hash -ne 'none') { Remove-Item -LiteralPath $part } else { break }
    }
    if ($hash -ne $Sha256) { throw "$Url was not downloaded (curl: $code, SHA-256: $hash). Start the script again to continue." }
    Move-Item -LiteralPath $part -Destination $Target -Force
}

function Read-Settings {
    if (Test-Path -LiteralPath $SettingsFile) { Get-Content -LiteralPath $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{} }
}
$settings = Read-Settings
function Get-Setting([string] $Name, [string] $Default) {
    if ($settings.PSObject.Properties[$Name]) { [string] $settings.$Name } else { $Default }
}
# Every finished part is written at once, so a stop later loses nothing.
function Set-Setting([Collections.IDictionary] $Values) {
    # Read again: the file may have been edited during a long download.
    $script:settings = Read-Settings
    # Without the file the program means the newer model, with one that names none the older.
    if (-not (Test-Path -LiteralPath $SettingsFile) -and -not $Values.Contains('model')) { $Values['model'] = $model }
    foreach ($name in $Values.Keys) { $settings | Add-Member -NotePropertyName $name -NotePropertyValue ([string] $Values[$name]) -Force }
    # Through a file next to it: a cut-off write must not damage the settings. No byte order mark, the program does not expect one.
    [IO.File]::WriteAllText("$SettingsFile.new", ($settings | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Move-Item -LiteralPath "$SettingsFile.new" -Destination $SettingsFile -Force
}
$missing = 0
$better = $false
# Says how one part is, and with -Download puts it right. $Test returns '' or what is wrong.
function Resolve-Part([string] $Name, [scriptblock] $Test, [string] $Need, [scriptblock] $Install) {
    $problem = . $Test
    if (-not $problem) { Write-Host "[ok]      $Name"; return }
    if (-not $Download -or -not $Install) {
        Write-Host "[missing] $Name - $Need`n          ($problem)"
        $script:missing++
        return
    }
    Write-Host "[install] $Name - $Need"
    . $Install
    $problem = . $Test
    if ($problem) { throw "$Name was installed but does not work: $problem" }
    Write-Host "[ok]      $Name"
}

Update-Path
$nvidia = [bool](Get-Command nvidia-smi -ErrorAction Ignore)
if ($Download) { New-Item -ItemType Directory -Force $Folder, $Home_ | Out-Null }

Resolve-Part 'ffmpeg' { if (-not (Get-Command ffmpeg -ErrorAction Ignore)) { 'ffmpeg was not found in PATH' } } 'about 100 MB, with winget' {
    $code = Install-Package 'Gyan.FFmpeg'
    if (-not (Get-Command ffmpeg -ErrorAction Ignore)) { throw "ffmpeg was not installed ($code). Get it from https://ffmpeg.org/download.html, add its folder to PATH, open a new window and start again." }
}

# As in the program: settings that do not name the model are from the time when v3 was the only one.
$model = Get-Setting 'model' $(if (Test-Path -LiteralPath $SettingsFile) { 'gigaam-v3' } else { 'gigaam-v4' })
$modelFolder = { @(Get-Setting 'model_folder' '') | Where-Object { $_ } }
# The engine compares the name the same way: small letters.
if ($model -clike 'gigaam*') {
    Resolve-Part 'Recognition libraries' { Test-Python (Get-Setting 'python' 'python') 'import onnx_asr, onnxruntime, numpy' } 'about 40 MB' {
        Set-Setting @{ python = Install-Environment (Join-Path $Folder 'recognition') (, $Recognition); model = $model }
    }
    $load = "import sys; sys.path.insert(0, sys.argv[1]); import gigaam; gigaam.load(sys.argv[2], ''.join(sys.argv[3:]))"
    $getModel = {
        $target = Join-Path $Folder 'gigaam-v4'
        New-Item -ItemType Directory -Force $target | Out-Null
        foreach ($file in $GigaAMFiles.Keys) { Save-Verified "$GigaAM/$file" (Join-Path $target $file) $GigaAMFiles[$file] }
        # The former model stays in use until the new one is known to work here.
        $python = Get-Setting 'python' 'python'
        $problem = Test-Python $python $load @($Engine, 'gigaam-v4', $target)
        $own = Join-Path $Folder 'recognition'
        if ($problem -and -not $python.StartsWith($own, 'OrdinalIgnoreCase')) {
            # Libraries of the user's own may be too old for it.
            $python = Install-Environment $own (, $Recognition)
            $problem = Test-Python $python $load @($Engine, 'gigaam-v4', $target)
        }
        if ($problem) { throw "GigaAM-v4 was downloaded but does not work: $problem. The settings are as before." }
        Set-Setting @{ python = $python; model = 'gigaam-v4'; model_folder = $target }
        $script:model = 'gigaam-v4'
    }
    $former = Get-Setting 'model_folder' ''
    $works = -not (Test-Python (Get-Setting 'python' 'python') $load (@($Engine, $model) + @(& $modelFolder)))
    if ($works -and $model -ceq 'gigaam-v3') {
        Write-Host '[ok]      Recognition model GigaAM-v3'
        if ($Download -and $Update) {
            Write-Host '[install] Recognition model GigaAM-v4 - 250 MB'
            . $getModel
            Write-Host '[ok]      Recognition model GigaAM-v4'
            $own = Join-Path $Folder 'gigaam-v3'
            if ($former -eq $own) { Write-Host "          The former model is not needed any more: you may delete $own" }
        }
        else {
            Write-Host '[update]  Recognition model GigaAM-v4 - 250 MB, faster and also for English'
            $better = $true
        }
    }
    else {
        Resolve-Part 'Recognition model GigaAM-v4' { Test-Python (Get-Setting 'python' 'python') $load (@($Engine, $model) + @(& $modelFolder)) } '250 MB' $getModel
    }
}
else {
    $see = 'this script installs only GigaAM-v4; see "Another language" in the Help of the program'
    Resolve-Part 'Recognition libraries for Whisper' { Test-Python (Get-Setting 'python' 'python') 'import faster_whisper, numpy' } $see
    $load = "import sys; from faster_whisper import WhisperModel; WhisperModel(sys.argv[1], device='cpu', compute_type='int8', local_files_only=True)"
    Resolve-Part "Recognition model $model" { Test-Python (Get-Setting 'python' 'python') $load @(@(& $modelFolder) + $model)[0] } $see
}

$index = if ($nvidia) { 'https://download.pytorch.org/whl/cu128' } else { 'https://download.pytorch.org/whl/cpu' }
$size = if ($nvidia) { 'about 3 GB, for the NVIDIA card' } else { 'about 200 MB, for the processor' }
$classes = 'from transformers import AutoModelForAudioFrameClassification as Model, AutoProcessor as Processor'
Resolve-Part 'Speaker libraries' { Test-Python (Get-Setting 'speakers_python' 'python') "import torch, numpy; $classes; from transformers.models.auto.configuration_auto import CONFIG_MAPPING_NAMES as known; known['nemotron3_diarization']" } $size {
    Set-Setting @{ speakers_python = Install-Environment (Join-Path $Folder 'speakers') @(@($Torch, '--index-url', $index), $Speakers) }
}
$load = "$classes; [kind.from_pretrained('$SpeakerModel') for kind in (Processor, Model)]"
Resolve-Part 'Speaker model' { Test-Python (Get-Setting 'speakers_python' 'python') $load @() (Get-Setting 'speakers_cache' '') } '400 MB' {
    $cache = Join-Path $Folder 'models'
    $before = $env:HF_HOME
    $env:HF_HOME = $cache
    $env:HF_HUB_DISABLE_SYMLINKS_WARNING = '1'
    $env:HF_HUB_DISABLE_PROGRESS_BARS = '1'
    try {
        $code = "from huggingface_hub import snapshot_download as get; get('$SpeakerModel', allow_patterns=['config.json', 'processor_config.json', 'model.safetensors'])"
        if ((Invoke-Program (Get-Setting 'speakers_python' 'python') @('-c', $code) -Show) -ne 0) { throw 'The speaker model was not downloaded. Start the script again to continue.' }
    }
    finally { $env:HF_HOME = $before }
    Set-Setting @{ speakers_cache = $cache }
}

Write-Host '[extra]   Meeting minutes - turn them on in the Settings of the program'

if ($missing) {
    Write-Host ''
    Write-Host "Missing parts: $missing."
    if (-not $Download) { Write-Host "To install them into $Folder start: .\setup.ps1 -Download" }
    exit 2
}
if ($better) {
    Write-Host ''
    Write-Host 'Everything works. To get the better model too start: .\setup.ps1 -Download -Update'
    exit 3
}
Write-Host ''
Write-Host 'Everything is in place. Start pikov-live-stt.exe, or restart it if it is open.'
