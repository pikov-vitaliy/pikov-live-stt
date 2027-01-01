<#
.SYNOPSIS
    Checks that the local transcription service really recognises speech.

.DESCRIPTION
    /health answers "ready=true" as soon as the model is in memory, and it keeps
    doing so after transcription has broken. That happened on 2026-08-16: an
    NVIDIA driver update invalidated the CUDA context of a running container, the
    service looked healthy, and every attempt to transcribe anything failed with
    "CUDA failed with error unknown error".

    So asking /health is not enough. The script sends a real speech file through
    the service and searches the container log for failed inference.

.EXAMPLE
    pwsh -File scripts\check-conference-service.ps1
#>

[CmdletBinding()]
param(
    [string]$BaseUrl = "http://127.0.0.1:8001",
    [string]$ComposeFile = "compose.conference.local.yml",
    [string]$ContainerName = "whisperlivekit-conference",
    [int]$LogLines = 400
)

$ErrorActionPreference = "Stop"
$problems = [System.Collections.Generic.List[string]]::new()
$sampleUri = "https://raw.githubusercontent.com/ggerganov/whisper.cpp/1fe009caeda75f69bc864d6370b10674e45a92bd/samples/jfk.wav"
$sampleSha256 = "59DFB9A4ACB36FE2A2AFFC14BACBEE2920FF435CB13CC314A08C13F66BA7860E"

function Write-Step {
    param([string]$Text)
    Write-Host ""
    Write-Host "== $Text" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Text)
    Write-Host "   OK   $Text" -ForegroundColor Green
}

function Write-Bad {
    param([string]$Text, [string]$Advice)
    Write-Host "  FAIL  $Text" -ForegroundColor Red
    if ($Advice) { Write-Host "        -> $Advice" -ForegroundColor Yellow }
    $script:problems.Add($Text)
}

# The length of the sample is compared with the time it takes to transcribe:
# on a CPU the service also "works", it just cannot keep up with live speech.
function Get-WavDurationSeconds {
    param([string]$Path)
    try {
        $bytes = [System.IO.File]::ReadAllBytes($Path)
        if ($bytes.Length -lt 44) { return $null }
        if ([System.Text.Encoding]::ASCII.GetString($bytes, 0, 4) -ne 'RIFF') { return $null }
        $byteRate = [BitConverter]::ToUInt32($bytes, 28)
        if ($byteRate -le 0) { return $null }
        return [math]::Round(($bytes.Length - 44) / $byteRate, 2)
    } catch {
        return $null
    }
}

# --- 1. Docker -------------------------------------------------------------

Write-Step "Docker"
try {
    $serverVersion = docker version --format '{{.Server.Version}}' 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $serverVersion) { throw "engine unreachable" }
    Write-Ok "engine answers (version $serverVersion)"
} catch {
    Write-Bad "Docker does not answer." "Start Docker Desktop and wait until it says Running."
    Write-Host ""
    Write-Host "Result: the service is not working." -ForegroundColor Red
    exit 1
}

# --- 2. Container ----------------------------------------------------------

Write-Step "Container"
$containerRunning = $false
$status = docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $ContainerName 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Bad "Container $ContainerName does not exist." "docker compose -f $ComposeFile up -d --wait"
} else {
    $state, $health = $status -split '\|'
    $containerRunning = ($state -eq "running")
    if ($state -ne "running") {
        # The reason for a failed start is in the state of the container, not in
        # its log: without it "created" explains nothing.
        $startError = docker inspect --format '{{.State.Error}}' $ContainerName 2>$null
        if ($startError -match 'no adapters were found') {
            Write-Bad "The container does not start: WSL cannot see the GPU." `
                "This happens after an NVIDIA driver update. Run wsl --shutdown, wait for Docker Desktop, then: docker compose -f $ComposeFile up -d --wait"
        } elseif ($startError -match 'nvidia|cuda|gpu') {
            Write-Bad "The container does not start because of the GPU: $startError" `
                "Restart Windows and try again."
        } elseif ($startError) {
            Write-Bad "The container is in state '$state': $startError" "docker compose -f $ComposeFile up -d --force-recreate --wait"
        } else {
            Write-Bad "The container is in state '$state'." "docker compose -f $ComposeFile up -d --force-recreate --wait"
        }
    } elseif ($health -eq "unhealthy") {
        Write-Bad "The container is running but its health check fails." "docker compose -f $ComposeFile logs --tail 100"
    } else {
        Write-Ok "running, health check: $health"
    }

    # The port must stay on loopback.
    $ports = docker port $ContainerName 2>$null
    if ($ports -and ($ports -notmatch '127\.0\.0\.1')) {
        Write-Bad "The port is published beyond 127.0.0.1: $ports" "Check the ports section of $ComposeFile."
    } elseif ($ports) {
        Write-Ok "port on loopback only: $($ports -join ', ')"
    }

    # Without a restart policy the service stays down after Docker or WSL
    # restarts. On 2026-08-16 the WSL virtual machine restarted, every other
    # container came back, and this one was found stopped just before a meeting.
    $policy = docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' $ContainerName 2>$null
    if ($policy -in @('unless-stopped', 'always')) {
        Write-Ok "automatic restart is on (restart=$policy)"
    } else {
        Write-Bad "Automatic restart is off (restart=$policy): the service will not come back after Docker or WSL restarts." `
            "Make sure $ComposeFile has 'restart: unless-stopped', then: docker compose -f $ComposeFile up -d --wait"
    }
}

# --- 3. GPU ----------------------------------------------------------------

Write-Step "GPU"
if (-not $containerRunning) {
    Write-Host "        the container is not running, check skipped" -ForegroundColor DarkGray
} else {
    $gpuName = (docker exec $ContainerName nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($gpuName)) {
        Write-Bad "The container cannot see the GPU, so transcription will run on the CPU." `
            "The backend picks the device itself, so the model still loads and /health stays green, but the service cannot keep up with speech. Run wsl --shutdown, wait for Docker Desktop, then: docker compose -f $ComposeFile up -d --force-recreate --wait"
    } else {
        Write-Ok "GPU found: $gpuName"
    }
}

# --- 4. HTTP ---------------------------------------------------------------

Write-Step "HTTP"
try {
    $health = Invoke-RestMethod "$BaseUrl/health" -TimeoutSec 10
    if ($health.ready) {
        Write-Ok "/health: status=$($health.status), backend=$($health.backend), ready=true"
        Write-Host "        (this alone proves nothing, see the next step)" -ForegroundColor DarkGray
    } else {
        Write-Bad "/health answers, but ready=false." "The model is still loading. Wait and try again."
    }
} catch {
    Write-Bad "$BaseUrl/health cannot be reached." "Check that the container is running and the port matches."
}

# --- 5. Real transcription -------------------------------------------

Write-Step "Real transcription"
$sample = Join-Path $env:TEMP "whisper_warmup_jfk.wav"
$sampleIsValid = (Test-Path -LiteralPath $sample) -and
    ((Get-FileHash -LiteralPath $sample -Algorithm SHA256).Hash -eq $sampleSha256)
if (-not $sampleIsValid) {
    try {
        Write-Host "        downloading the speech sample..." -ForegroundColor DarkGray
        Invoke-WebRequest -Uri $sampleUri -OutFile $sample -TimeoutSec 30
        $downloadedHash = (Get-FileHash -LiteralPath $sample -Algorithm SHA256).Hash
        if ($downloadedHash -ne $sampleSha256) {
            Remove-Item -LiteralPath $sample -Force
            throw "SHA-256 mismatch: expected $sampleSha256, received $downloadedHash"
        }
    } catch {
        Write-Bad "The verified speech sample is not available, so transcription was NOT checked." `
            "Check the network and run again. The script accepts only the pinned file with the expected SHA-256."
    }
}

function Invoke-Transcription {
    curl.exe -s -X POST "$BaseUrl/v1/audio/transcriptions" `
        -F "file=@$sample" -F "language=en" -F "response_format=json" --max-time 180
}

$recognised = $null
if (Test-Path $sample) {
    try {
        $recognised = (Invoke-Transcription | ConvertFrom-Json).text
    } catch {
        Write-Bad "The transcription request failed." "See the log: docker compose -f $ComposeFile logs --tail 100"
    }

    if ($null -ne $recognised) {
        if ([string]::IsNullOrWhiteSpace($recognised)) {
            Write-Bad "The service accepted the file but recognised NOT A SINGLE word." `
                "This is exactly the fault that /health does not show. Usually it is the GPU. See steps 3 and 6."
        } else {
            Write-Ok "recognised: '$($recognised.Trim())'"

            # The SECOND request is timed: during the first one after a start the CUDA
            # kernels are still being compiled, so it does not show the working speed.
            $duration = Get-WavDurationSeconds $sample
            if ($null -eq $duration) {
                Write-Host "        the length of the sample is unknown, speed not checked" -ForegroundColor DarkGray
            } else {
                $sw = [System.Diagnostics.Stopwatch]::StartNew()
                $null = Invoke-Transcription
                $sw.Stop()
                $elapsed = [math]::Round($sw.Elapsed.TotalSeconds, 1)
                if ($elapsed -ge $duration) {
                    Write-Bad "Transcription is slower than real time: ${elapsed} s for ${duration} s of speech." `
                        "In a live meeting the delay will only grow. The usual cause is a model running on the CPU: the device is picked automatically, and without a GPU the service silently works two to five times slower. See step 3."
                } else {
                    $margin = [math]::Round($duration / [math]::Max($elapsed, 0.1), 1)
                    Write-Ok "speed: ${elapsed} s for ${duration} s of speech (x$margin real time)"
                }
            }
        }
    }
}

# --- 6. Log -------------------------------------------------------------

Write-Step "Container log"
$log = docker logs --tail $LogLines $ContainerName 2>&1 | Out-String

$signatures = @(
    @{ Pattern = 'CUDA failed with error'; Advice = 'The container cannot use the GPU. After an NVIDIA driver update run wsl --shutdown; restarting a single distribution does not help. Wait for Docker Desktop, then: docker compose -f ' + $ComposeFile + ' up -d --force-recreate --wait' },
    @{ Pattern = 'no adapters were found';  Advice = 'WSL cannot see the GPU. Run wsl --shutdown and start Docker Desktop again; restart Windows only if that does not help.' },
    @{ Pattern = 'out of memory';           Advice = 'Not enough GPU memory. Use a lighter model: WLK_MODEL=large-v3-turbo in .env, then recreate the container.' },
    @{ Pattern = 'Exception in transcription_processor'; Advice = 'Transcription crashes. Full text: docker compose -f ' + $ComposeFile + ' logs --tail 200' }
)

$found = $false
foreach ($s in $signatures) {
    if ($log -match $s.Pattern) {
        Write-Bad "found in the log: '$($s.Pattern)'" $s.Advice
        $found = $true
    }
}
if (-not $found) { Write-Ok "no traces of failed transcription" }

# --- Result ------------------------------------------------------------------

Write-Host ""
if ($problems.Count -eq 0) {
    Write-Host "Result: the service really recognises speech. You can start the meeting." -ForegroundColor Green
    exit 0
}

Write-Host "Result: problems found: $($problems.Count). Do not start the meeting yet." -ForegroundColor Red
foreach ($p in $problems) { Write-Host "  - $p" -ForegroundColor Red }
exit 1
