# Run the WhisperLiveKit server in Docker

The Windows program and its Chrome extension do not need this server. Before
version 1.4.0 the extension did. Use the server if you want its
[HTTP and WebSocket API](API.md) or its own web page for speech recognition
with Whisper models on your computer.

You need Docker Desktop, an NVIDIA GPU with about 10 GB of free memory, and
about 25 GB of disk space. Replace `<repository>` in the PowerShell examples
with the path to your checkout.

> Keep the service on `127.0.0.1:8001`. Don't publish the port on `0.0.0.0`
> or a LAN address, even with an API token. This profile runs speech
> recognition locally and doesn't use a cloud transcription API.

## Start the service

The container uses `restart: unless-stopped`. Docker Desktop normally brings
it back after a reboot unless you stopped it manually. Run these checks either
way. The Compose command also starts the service if it's down.

1. Open **Docker Desktop** from the Windows Start menu and wait for **Running**.
2. In PowerShell, run the following commands.

   ```powershell
   Set-Location -LiteralPath '<repository>'
   docker version
   docker compose -f compose.conference.local.yml up -d --wait
   docker compose -f compose.conference.local.yml ps
   Invoke-RestMethod http://127.0.0.1:8001/health
   ```

3. Look for a **Server** section in `docker version` and a `healthy`
   `whisperlivekit-conference` container in `ps`. With the default profile,
   `/health` should return `"status":"ok"`, `"backend":"faster-whisper"`,
   and `"ready":true`.
4. Test speech recognition before relying on it.

   ```powershell
   pwsh -File scripts\check-conference-service.ps1
   ```

   The [check script](../scripts/check-conference-service.ps1) checks Docker,
   the port binding, restart policy, and GPU visibility. It submits a speech
   sample to `/v1/audio/transcriptions`, checks for text, times a second request
   when it can determine the sample duration, and scans the last 400 log lines
   by default. If the cached sample is missing or fails SHA-256 verification,
   the script downloads a pinned WAV from GitHub. Run it once while online
   before you need to work offline.

   **If the script exits with a nonzero code, fix the reported problems and
   rerun it.** Check that it printed recognized speech.
   Docker's health check requests `/`, and `ready=true` only means the
   server has initialized its transcription engine. Both checks can pass
   while every transcription request fails.

## Manage the service

Run these commands from the repository root.

```powershell
Set-Location -LiteralPath '<repository>'
```

| Task | PowerShell command |
|---|---|
| Start and wait for the health check | `docker compose -f compose.conference.local.yml up -d --wait` |
| Check container status | `docker compose -f compose.conference.local.yml ps` |
| Check HTTP readiness | `Invoke-RestMethod http://127.0.0.1:8001/health` |
| Read recent logs | `docker compose -f compose.conference.local.yml logs --tail 200` |
| Follow the log | `docker compose -f compose.conference.local.yml logs -f --tail 100` |
| Stop and keep the container | `docker compose -f compose.conference.local.yml stop` |
| Apply configuration changes | `docker compose -f compose.conference.local.yml up -d --force-recreate --wait` |
| Rebuild after Dockerfile or dependency changes | `docker compose -f compose.conference.local.yml up -d --build --force-recreate --wait` |
| Remove the container and keep the model cache | `docker compose -f compose.conference.local.yml down` |
| Remove the container and the downloaded models | `docker compose -f compose.conference.local.yml down -v` |
| Remove everything, also the image | `docker compose -f compose.conference.local.yml down -v --rmi all` |

To verify the host binding, run `docker port whisperlivekit-conference`.
Port `8000/tcp` should be published only on `127.0.0.1:8001` with the defaults.

Compose stores the weights in the named volume `wlk-hf-cache`, prefixed
with the Compose project name. For example, a project named `whisperlivekit`
uses `whisperlivekit_wlk-hf-cache`. To keep downloaded models, avoid
`docker compose down -v`, `docker volume rm whisperlivekit_wlk-hf-cache`,
and Docker cleanup commands that remove volumes.

## Change the model, language, or port

The [conference profile](../compose.conference.local.yml) runs
`faster-whisper` with `localagreement`, Russian (`ru`), and `large-v3`.
Allow about 10 GiB of free GPU memory for this model. The profile
retains 300 seconds of server history.

Open `notepad .env` in the repository root. Git ignores this file.

```dotenv
WLK_PORT=8001
WLK_MODEL=large-v3
WLK_LANGUAGE=ru
# Enable only after the selected model has downloaded successfully.
# WLK_OFFLINE=1
```

Save the file and recreate the container.

```powershell
docker compose -f compose.conference.local.yml up -d --force-recreate --wait
```

- `WLK_OFFLINE=1` disables Hugging Face Hub downloads in the container.
  Leave it off for the first download and when switching to an uncached
  model. It doesn't control the PowerShell script's sample download.
- If memory is tight or the transcript falls behind, try
  `WLK_MODEL=large-v3-turbo`. Check accuracy and latency on an approved,
  nonsensitive recording.
- If you change `WLK_PORT`, update the HTTP URL and pass the matching
  `-BaseUrl` to the check script.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `docker version` has no Server section | Wait for Docker Desktop to report **Running**, then try again. |
| `/health` doesn't respond | Check `docker compose -f compose.conference.local.yml logs --tail 200` and confirm the published port. The default is `8001`. |

### The service looks healthy but CUDA fails

On August 16, 2026, an NVIDIA driver update left a running container with
a stale CUDA context. Requests failed with `CUDA failed with error unknown error`
even though `/health` returned `ready=true`. Starting a new container could
also fail with `nvidia-container-cli: initialization error: WSL environment detected but no adapters were found`.

**Save your work in all WSL distributions first.** In that incident,
`wsl --terminate docker-desktop` left the WSL virtual machine running with
the old driver libraries. Shutting down the entire VM let Windows load the
updated libraries on the next start.

```powershell
wsl --shutdown
# Wait for Docker Desktop to restart its engine, usually 30 to 60 seconds.
Set-Location -LiteralPath '<repository>'
docker compose -f compose.conference.local.yml up -d --wait
pwsh -File scripts\check-conference-service.ps1
```

If the problem persists and your system uses `LxssManager`, the next
fallback is `Restart-Service LxssManager -Force`. If necessary, restart
Windows and repeat the service checks.
