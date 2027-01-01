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
    # Environments and models go here: about 6 GB with an NVIDIA card, 2.5 GB without.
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
$GigaAM = 'https://huggingface.co/istupakov/gigaam-v3-onnx/resolve/7f6d12bba540bd0b3bb1c198ad18d7e5b0f043c2'
$GigaAMFiles = [ordered]@{
    'LICENSE.txt'               = 'f00de6715714c7a63d08639cdbfaa40224eefc407302614bd19f1a8b98c875aa'
    'config.json'               = 'a1f7fafb2f1c5ebc540390e9236370bbb2cdf38eb3b680c6981f10fd35bd2899'
    'v3_e2e_rnnt.yaml'          = 'd23270a1f327e365ebc4554b7ceee69ac12898e21092c18085151516aa58f91b'
    'v3_e2e_rnnt_vocab.txt'     = '39abae20e692998290c574e606f11a9edef2902a1995463fcff63d1490cf22b7'
    'v3_e2e_rnnt_joint.onnx'    = '602ff7017a93311aad34df1437c8d7f49911353c13d6eae7a6ee7b041339465c'
    'v3_e2e_rnnt_decoder.onnx'  = '7b0a16d67fd2cb37061decc93c69e364a9ab27afee3c57495d55b1c974cf7231'
    'v3_e2e_rnnt_encoder.onnx'  = 'cd60b3764a832e8560ae6d3ad0b10adc1a42ffae412b9476f25620aae4f4a508'
}

# Runs a program and returns its exit code; its messages go to the screen only when asked.
function Invoke-Program([string] $Program, [string[]] $Arguments, [switch] $Show) {
    # Windows PowerShell turns every line of stderr into an error that would stop the script.
    $ErrorActionPreference = 'Continue'
    if ($Show) { & $Program @Arguments 2>&1 | ForEach-Object { Write-Host "    $_" } }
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

# Installs a program with the package manager of Windows and makes it visible here.
function Install-Package([string] $Id) {
    $code = if (Get-Command winget -ErrorAction Ignore) {
        Invoke-Program 'winget' @('install', '--id', $Id, '--exact', '--source', 'winget', '--disable-interactivity') -Show
    } else { 'winget was not found' }
    # This window was opened before the installation and knows only the old PATH.
    $env:PATH = (@($env:PATH) + @('Machine', 'User' | ForEach-Object { [Environment]::GetEnvironmentVariable('PATH', $_) })) -join ';'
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
function Set-Setting([string] $Name, [string] $Value) {
    # Read again: the file may have been edited during a long download.
    $script:settings = Read-Settings
    $settings | Add-Member -NotePropertyName $Name -NotePropertyValue $Value -Force
    # Through a file next to it: a cut-off write must not damage the settings. No byte order mark, the program does not expect one.
    [IO.File]::WriteAllText("$SettingsFile.new", ($settings | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Move-Item -LiteralPath "$SettingsFile.new" -Destination $SettingsFile -Force
}
$missing = 0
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

$nvidia = [bool](Get-Command nvidia-smi -ErrorAction Ignore)
if ($Download) { New-Item -ItemType Directory -Force $Folder, $Home_ | Out-Null }

Resolve-Part 'ffmpeg' { if (-not (Get-Command ffmpeg -ErrorAction Ignore)) { 'ffmpeg was not found in PATH' } } 'about 100 MB, with winget' {
    $code = Install-Package 'Gyan.FFmpeg'
    if (-not (Get-Command ffmpeg -ErrorAction Ignore)) { throw "ffmpeg was not installed ($code). Get it from https://ffmpeg.org/download.html, add its folder to PATH, open a new window and start again." }
}

$model = Get-Setting 'model' 'gigaam-v3'
$modelFolder = { @(Get-Setting 'model_folder' '') | Where-Object { $_ } }
# The engine compares the name the same way: small letters.
if ($model -clike 'gigaam*') {
    Resolve-Part 'Recognition libraries' { Test-Python (Get-Setting 'python' 'python') 'import onnx_asr, onnxruntime, numpy' } 'about 40 MB' {
        Set-Setting 'python' (Install-Environment (Join-Path $Folder 'recognition') (, $Recognition))
    }
    $load = "import sys; sys.path.insert(0, sys.argv[1]); import gigaam; gigaam.load(''.join(sys.argv[2:]))"
    Resolve-Part 'Recognition model GigaAM-v3' { Test-Python (Get-Setting 'python' 'python') $load (@($Engine) + @(& $modelFolder)) } '890 MB' {
        $target = Join-Path $Folder 'gigaam-v3'
        New-Item -ItemType Directory -Force $target | Out-Null
        foreach ($file in $GigaAMFiles.Keys) { Save-Verified "$GigaAM/$file" (Join-Path $target $file) $GigaAMFiles[$file] }
        Set-Setting 'model_folder' $target
    }
}
else {
    $see = 'this script installs only GigaAM-v3; see docs\windows-program.md, "Another language"'
    Resolve-Part 'Recognition libraries for Whisper' { Test-Python (Get-Setting 'python' 'python') 'import faster_whisper, numpy' } $see
    $load = "import sys; from faster_whisper import WhisperModel; WhisperModel(sys.argv[1], device='cpu', compute_type='int8', local_files_only=True)"
    Resolve-Part "Recognition model $model" { Test-Python (Get-Setting 'python' 'python') $load @(@(& $modelFolder) + $model)[0] } $see
}

$index = if ($nvidia) { 'https://download.pytorch.org/whl/cu128' } else { 'https://download.pytorch.org/whl/cpu' }
$size = if ($nvidia) { 'about 3 GB, for the NVIDIA card' } else { 'about 200 MB, for the processor' }
$classes = 'from transformers import AutoModelForAudioFrameClassification as Model, AutoProcessor as Processor'
Resolve-Part 'Speaker libraries' { Test-Python (Get-Setting 'speakers_python' 'python') "import torch, numpy; $classes; from transformers.models.auto.configuration_auto import CONFIG_MAPPING_NAMES as known; known['nemotron3_diarization']" } $size {
    Set-Setting 'speakers_python' (Install-Environment (Join-Path $Folder 'speakers') @(@($Torch, '--index-url', $index), $Speakers))
}
$load = "$classes; [kind.from_pretrained('$SpeakerModel') for kind in (Processor, Model)]"
Resolve-Part 'Speaker model' { Test-Python (Get-Setting 'speakers_python' 'python') $load @() (Get-Setting 'speakers_cache' '') } '400 MB' {
    $cache = Join-Path $Folder 'models'
    $before = $env:HF_HOME
    $env:HF_HOME = $cache
    try {
        $code = "from huggingface_hub import snapshot_download as get; get('$SpeakerModel', allow_patterns=['config.json', 'processor_config.json', 'model.safetensors'])"
        if ((Invoke-Program (Get-Setting 'speakers_python' 'python') @('-c', $code) -Show) -ne 0) { throw 'The speaker model was not downloaded. Start the script again to continue.' }
    }
    finally { $env:HF_HOME = $before }
    Set-Setting 'speakers_cache' $cache
}

# The minutes are an addition: without them everything else works, so nothing here counts as missing.
$server = Get-Setting 'minutes_server' 'http://127.0.0.1:11434'
$name = Get-Setting 'minutes_model' 'gemma4:12b-it-qat'
$run = "import runpy, sys; del sys.argv[0]; runpy.run_path(sys.argv[0], run_name='__main__')"
$problem = Test-Python (Get-Setting 'python' 'python') $run @((Join-Path $Engine 'minutes.py'), '--server', $server, '--model', $name)
if ($problem) {
    Write-Host "[extra]   Meeting minutes - optional; see docs\windows-program.md, `"Minutes`"`n          ($problem)"
}
else { Write-Host "[ok]      Meeting minutes" }

if ($missing) {
    Write-Host ''
    Write-Host "Missing parts: $missing."
    if (-not $Download) { Write-Host "To install them into $Folder start: .\setup.ps1 -Download" }
    exit 2
}
Write-Host ''
Write-Host 'Everything is in place. Start pikov-live-stt.exe, or restart it if it is open.'
