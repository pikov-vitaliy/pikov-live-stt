# Pikov LiveSTT documentation

| Guide | What it covers |
|---|---|
| **[Pikov LiveSTT for Windows](windows-program.md)** ([Russian](windows-program.ru.md)) | Install, first recording, live text, minutes, search, files, problems. The same guide is the Help inside the program |
| [Windows program for developers](../desktop/README.md) | Build, settings file, parts of the source, limits |

## Browser extension

The extension sends the sound of one browser tab and, optionally, your microphone to the Windows program.

| Guide | What it covers |
|---|---|
| [The Chrome extension](windows-program.md#the-chrome-extension) | Installation with pictures, recording, updating |
| [How the extension works](browser-architecture.md) | Parts of the extension, the requests to the program, limits |
| [Browser extension for developers](../chrome-extension/README.md) | Files, tests, what the panel keeps |

## WhisperLiveKit server

The program and the extension do not use it.

| Guide | What it covers |
|---|---|
| [Run the server in Docker](docker-server.md) | Start, service checks, model, removal, CUDA problems |
| [Changes from upstream](changes-from-upstream.md) | How the browser workflow differs from WhisperLiveKit `v0.2.25` |
| [Dependency audit and VEX decisions](SECURITY-AUDIT-2026-08-16.md) | Publication candidate, build dependency update, and the PyTorch false positive |

If the server recognizes nothing even though `/health` reports `ready=true`, run
`pwsh -File scripts\check-conference-service.ps1` from the repository root.
The script sends a speech sample through the recognizer. The health endpoint
only checks whether the server has initialized the transcription engine.
