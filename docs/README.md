# Pikov LiveSTT documentation

| Guide | What it covers |
|---|---|
| **[Pikov LiveSTT for Windows](windows-program.md)** ([Russian](windows-program.ru.md)) | Install, first recording, live text, minutes, search, files, problems. The same guide is the Help inside the program |
| [Windows program for developers](../desktop/README.md) | Build, settings file, parts of the source, limits |

## Browser extension and server

The extension sends the sound of one Chromium tab and, optionally, your microphone to WhisperLiveKit on the same computer.

| Guide | What it covers |
|---|---|
| [Transcribe a browser tab on Windows](browser-transcription.md) | First run, startup after a reboot, service checks, meeting controls, and export |
| [Browser architecture](browser-architecture.md) | How capture, transcription, and recovery work, design decisions, and open questions |
| [Changes from upstream](changes-from-upstream.md) | How the browser workflow differs from WhisperLiveKit `v0.2.25` |
| [Dependency audit and VEX decisions](SECURITY-AUDIT-2026-08-16.md) | Publication candidate, build dependency update, and the PyTorch false positive |
| [Browser extension](../chrome-extension/README.md) | Installation, side panel controls, microphone access, and file formats |

If the panel stays blank even though `/health` reports `ready=true`, run
`pwsh -File scripts\check-conference-service.ps1` from the repository root.
The script sends a speech sample through the recognizer. The health endpoint
only checks whether the server has initialized the transcription engine.
