// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.
import {
    TranscriptArchive,
    TRANSCRIPT_FORMATS,
    formatLineForCopy,
    formatLinesForCopy,
    formatTranscriptMarkdown,
    makeTranscriptFilename,
    toSeconds,
} from "./transcript-archive.js";
import { getLanguage, setLanguage, t, translatePage } from "./language.js";
import { DEFAULT_ADDRESS, isElsewhere, Program, programAddress } from "./program.js";
import { otherTheme, themeAt } from "./theme.js";
import { copyMarkdownToClipboard, downloadMarkdown } from "./transcript-actions.js";
import { TranscriptView, isPinnedToBottom } from "./transcript-view.js";
import {
    forgetFileHandle,
    isFileWritingSupported,
    pickTranscriptFile,
    requestWritePermission,
    storeFileHandle,
    writeTranscriptFile,
} from "./transcript-file-writer.js";

const MAX_RENDERED_LINES = 300;
const DEFAULT_TRANSCRIPT_FONT_SIZE = 18;
const MIN_TRANSCRIPT_FONT_SIZE = 14;
const MAX_TRANSCRIPT_FONT_SIZE = 28;
const TRANSCRIPT_FONT_STEP = 2;

// Captured once: the module keeps working from timers even if the host page
// tears the global down (which is exactly what the test harness does).
const doc = document;
const element = (id) => doc.getElementById(id);

const statusElement = element("status");
const transcriptElement = element("transcript");
const addressInput = element("programAddress");
const keyInput = element("programKey");
const saveConnectionButton = element("saveConnectionButton");
const stopButton = element("stopButton");
const copyMarkdownButton = element("copyMarkdownButton");
const saveMarkdownButton = element("saveMarkdownButton");
const decreaseFontButton = element("decreaseFontButton");
const increaseFontButton = element("increaseFontButton");
const transcriptFontSizeLabel = element("transcriptFontSizeLabel");
const formatSelect = element("formatSelect");
const followButton = element("followButton");
const selectionBar = element("selectionBar");
const selectionCount = element("selectionCount");
const copySelectedButton = element("copySelectedButton");
const clearSelectionButton = element("clearSelectionButton");
const linkFileButton = element("linkFileButton");
const unlinkFileButton = element("unlinkFileButton");
const fileStatusElement = element("fileStatus");
const recoveryElement = element("recovery");
const recoveryTextElement = element("recoveryText");
const restoreButton = element("restoreButton");
const discardButton = element("discardButton");
const sessionClockElement = element("sessionClock");
const pauseButton = element("pauseButton");
const recordButton = element("recordButton");
const resumeButton = element("resumeButton");
const clearScreenButton = element("clearScreenButton");
const microphoneToggle = element("microphoneToggle");
const microphoneStatusElement = element("microphoneStatus");
const emptyHintElement = element("emptyHint");
const languageButton = element("languageButton");

const scheduleFrame = typeof globalThis.requestAnimationFrame === "function"
    ? globalThis.requestAnimationFrame.bind(globalThis)
    : (callback) => setTimeout(callback, 16);

let sessionState = "idle";
/** The message of a recording that could not be started. */
let refusal = "";
/** The address, the key and the state are known, so the buttons may be used. */
let initialized = false;
let transcriptFontSize = DEFAULT_TRANSCRIPT_FONT_SIZE;
let exportFormat = "dialogue";
let followTail = true;
let renderQueued = false;
let recoveryCandidate = null;
let fileHandle = null;
let offscreenWritesFile = false;
let lastFileError = null;
let diagnostics = null;
// "Clear screen": up to which moment the text is hidden, and how much of the line
// that was being spoken. The archive and the file are never touched — the screen
// is a viewport, not the store.
let cleared = null;

const archive = new TranscriptArchive();
const selectedKeys = new Set();

let transcriptMetadata = {
    schemaVersion: 1,
    sessionId: null,
    title: "",
    startedAt: null,
    endedAt: null,
    finalized: false,
    segments: [],
    bufferTranscription: "",
};

const view = new TranscriptView({
    container: transcriptElement,
    documentObject: doc,
    maxLines: MAX_RENDERED_LINES,
    onCopyLine: (key) => copySingleLine(key),
    onToggleLine: (key) => toggleSelection(key),
});

function setStatus(status, error) {
    statusElement.textContent = error ? t("Error: {0}", t(error)) : t(status);
    statusElement.className = error ? "bad" : "";
}

function normalizeTranscriptFontSize(value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
        return DEFAULT_TRANSCRIPT_FONT_SIZE;
    }

    const roundedValue = Math.round(numericValue / TRANSCRIPT_FONT_STEP) * TRANSCRIPT_FONT_STEP;
    return Math.min(MAX_TRANSCRIPT_FONT_SIZE, Math.max(MIN_TRANSCRIPT_FONT_SIZE, roundedValue));
}

function applyTheme(theme) {
    doc.documentElement.dataset.theme = theme;
}

element("themeButton").addEventListener("click", async () => {
    const theme = otherTheme(doc.documentElement.dataset.theme);
    applyTheme(theme.value);
    await chrome.storage.local.set({ theme });
});

function applyTranscriptFontSize(value) {
    transcriptFontSize = normalizeTranscriptFontSize(value);
    doc.documentElement.style.setProperty("--transcript-font-size", `${transcriptFontSize}px`);
    transcriptFontSizeLabel.textContent = t("Text size: {0} px", transcriptFontSize);
    decreaseFontButton.disabled = transcriptFontSize <= MIN_TRANSCRIPT_FONT_SIZE;
    increaseFontButton.disabled = transcriptFontSize >= MAX_TRANSCRIPT_FONT_SIZE;
    if (followTail) {
        transcriptElement.scrollTop = transcriptElement.scrollHeight;
    }
}

async function saveTranscriptFontSize(value) {
    applyTranscriptFontSize(value);
    try {
        await chrome.storage.local.set({ transcriptFontSize });
    } catch (error) {
        setStatus("", error instanceof Error ? error.message : String(error));
    }
}

function isCapturing() {
    return sessionState === "connecting" || sessionState === "recording" || sessionState === "stopping";
}

function formatDuration(fromIso) {
    if (!fromIso) {
        return "";
    }
    const started = new Date(fromIso).getTime();
    if (Number.isNaN(started)) {
        return "";
    }
    const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
    const pad = (number) => String(number).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    const rest = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
    return hours ? `${hours}:${rest}` : rest;
}

function isPaused() {
    return sessionState === "paused";
}

function updateControls() {
    const live = isCapturing() || isPaused();
    doc.body.dataset.state = sessionState;
    stopButton.disabled = !live || sessionState === "stopping";
    addressInput.disabled = live;
    keyInput.disabled = live;
    saveConnectionButton.disabled = live || !initialized;
    // Switching reloads the panel, which would drop its link to the live file,
    // and one meeting must be written in one language.
    languageButton.disabled = live || Boolean(fileHandle) || offscreenWritesFile;

    // Record, Pause and Resume share one place: exactly one of them is shown.
    // The final text of a recording takes its time. The next one need not wait.
    recordButton.hidden = live && !(sessionState === "stopping" && diagnostics?.tabFree);
    recordButton.disabled = !initialized;
    pauseButton.hidden = !recordButton.hidden || isPaused();
    resumeButton.hidden = !isPaused();
    pauseButton.disabled = sessionState !== "recording";
    resumeButton.disabled = !isPaused();
    clearScreenButton.disabled = archive.size === 0;

    const canExport = archive.size > 0 || Boolean(transcriptMetadata.bufferTranscription.trim());
    copyMarkdownButton.disabled = !canExport;
    saveMarkdownButton.disabled = !canExport;

    selectionBar.hidden = selectedKeys.size === 0;
    selectionCount.textContent = t("Lines selected: {0}", selectedKeys.size);

    const duration = formatDuration(transcriptMetadata.startedAt);
    sessionClockElement.textContent = archive.size || duration
        ? [duration, archive.size ? t("Lines: {0}", archive.size) : ""].filter(Boolean).join(" · ")
        : "";

    linkFileButton.hidden = Boolean(fileHandle);
    unlinkFileButton.hidden = !fileHandle && !offscreenWritesFile;
    emptyHintElement.textContent = describeEmptyTranscript();
}

/**
 * An empty transcript has several very different causes — a silent tab, a
 * program that is gone, a recogniser that did not start. Say which.
 */
function describeEmptyTranscript() {
    if (archive.size > 0 || transcriptMetadata.bufferTranscription || !isCapturing() || !diagnostics) {
        return "";
    }
    if (diagnostics.problem) {
        return t("There is no live text: {0}", diagnostics.problem);
    }
    if (!diagnostics.live) {
        return t("The live text is off in the settings of Pikov LiveSTT. The final text appears after Finish.");
    }
    if (!diagnostics.tabOn) {
        return t("The sound of the computer is off in Pikov LiveSTT. Only the microphone is recorded.");
    }
    if (!diagnostics.tabHeard) {
        return t("No sound has come from the tab yet. Make sure it is playing.");
    }
    return t("The first words appear a few seconds after someone starts speaking.");
}

/**
 * What the screen should show, honouring "Clear screen": what was said after
 * it. Of a line that was being spoken at that moment, the part that was not
 * on the screen yet.
 */
function visibleLines() {
    const lines = archive.tail(MAX_RENDERED_LINES);
    if (!cleared) {
        return lines;
    }
    return lines.filter((line) => toSeconds(line.end) > cleared.until).map((line) => {
        const text = line.start === cleared.start ? line.text.slice(cleared.length).trimStart() : line.text;
        return { ...line, text };
    }).filter((line) => line.text);
}

function renderNow() {
    const pinned = followTail && isPinnedToBottom(transcriptElement);
    view.sync(visibleLines(), transcriptMetadata.bufferTranscription);
    if (pinned) {
        transcriptElement.scrollTop = transcriptElement.scrollHeight;
    }
    followButton.hidden = followTail;
    updateControls();
}

/**
 * Postpone redrawing only while the reader is actively dragging out a
 * selection. Deferring for as long as any selection merely EXISTS starves the
 * transcript forever — including after this panel's own double-click-to-copy,
 * which leaves one behind. The deferral is bounded as a second safeguard, and
 * a static selection is safe anyway: the view patches only the lines that
 * changed.
 */
const MAX_RENDER_DEFERRAL_MS = 1500;
let selectionDragActive = false;
let deferringSince = 0;

function requestRender() {
    if (renderQueued) {
        return;
    }
    renderQueued = true;
    scheduleFrame(() => {
        renderQueued = false;
        if (selectionDragActive) {
            if (!deferringSince) {
                deferringSince = Date.now();
            }
            if (Date.now() - deferringSince < MAX_RENDER_DEFERRAL_MS) {
                requestRender();
                return;
            }
        }
        deferringSince = 0;
        renderNow();
    });
}

function resetTranscript() {
    archive.clear();
    selectedKeys.clear();
    view.clear();
    view.setSelected(selectedKeys);
    transcriptMetadata = {
        schemaVersion: 1,
        sessionId: null,
        title: "",
        startedAt: null,
        endedAt: null,
        finalized: false,
        segments: [],
        bufferTranscription: "",
    };
    cleared = null;
    panelLastWritten = null;
    followTail = true;
}

function restoreTranscript(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
        return false;
    }

    archive.replace(snapshot.lines);
    if ((snapshot.sessionId || null) !== transcriptMetadata.sessionId) {
        selectedKeys.clear();
        cleared = null;
        if (fileHandle && fileSession) {
            releaseFileLink(t("This meeting’s file is closed. Choose a file again for the next one."));
        }
        fileSession = snapshot.sessionId || null;
    }
    // The program may have corrected a selected line away.
    const there = new Set(archive.lines.map((line) => line.start));
    for (const key of selectedKeys) {
        if (!there.has(key)) {
            selectedKeys.delete(key);
        }
    }
    view.setSelected(selectedKeys);
    if (snapshot.finalized) {
        cleared = null;
    }
    transcriptMetadata = {
        schemaVersion: Number(snapshot.schemaVersion) || 1,
        sessionId: snapshot.sessionId || null,
        title: String(snapshot.title || ""),
        startedAt: snapshot.startedAt || null,
        endedAt: snapshot.endedAt || null,
        finalized: Boolean(snapshot.finalized),
        segments: Array.isArray(snapshot.segments) ? snapshot.segments : [],
        bufferTranscription: String(snapshot.bufferTranscription || ""),
    };
    return true;
}

function markdownForExport(format = exportFormat) {
    return formatTranscriptMarkdown({
        ...transcriptMetadata,
        lines: archive.lines,
        format,
        preMerged: true,
    });
}

function applySnapshot(snapshot, error) {
    sessionState = snapshot?.state || "idle";
    diagnostics = snapshot?.diagnostics || diagnostics;
    if (!restoreTranscript(snapshot?.transcript) && sessionState === "connecting") {
        resetTranscript();
    }
    if (isCapturing() || isPaused()) {
        // An offer to restore an older meeting has no place on screen while a
        // new one is being recorded — accepting it would replace live text.
        hideRecovery();
    }
    if (sessionState === "recording" || isPaused()) {
        // It can be switched in the program too.
        showMicrophone(Boolean(diagnostics?.microphoneActive));
    }
    setStatus(snapshot?.status || t("Ready to transcribe."), error);
    renderNow();
}

async function copyText(text, confirmation) {
    if (!text) {
        setStatus("", t("There is no text to copy."));
        return;
    }
    try {
        await copyMarkdownToClipboard(text);
        setStatus(confirmation);
    } catch (error) {
        setStatus("", error instanceof Error ? error.message : String(error));
    }
}

function copySingleLine(key) {
    const line = view.lineAt(key);
    if (!line) {
        return;
    }
    // A double click leaves the word selected; the text is already copied, so
    // clear it rather than let it sit there blocking redraws.
    doc.getSelection?.()?.removeAllRanges?.();
    selectionDragActive = false;
    void copyText(formatLineForCopy(line), t("Line copied."));
}

function toggleSelection(key) {
    if (selectedKeys.has(key)) {
        selectedKeys.delete(key);
    } else {
        selectedKeys.add(key);
    }
    view.setSelected(selectedKeys);
    updateControls();
}

function selectedLines() {
    return archive.lines.filter((line) => selectedKeys.has(String(line.start)));
}

// ---------------------------------------------------------------------------
// Live file on disk
// ---------------------------------------------------------------------------

function setFileStatus(text) {
    fileStatusElement.textContent = text;
}

function showMicrophone(on) {
    microphoneToggle.checked = on;
    setMicrophoneStatus(on
        ? t("The microphone is recorded together with the tab.")
        : t("The microphone is not recorded. Only the other participants will be in the transcript."));
}

function setMicrophoneStatus(text) {
    microphoneStatusElement.textContent = text;
}

/** Has the extension origin already been granted the microphone? */
async function microphoneGranted() {
    try {
        const status = await navigator.permissions?.query?.({ name: "microphone" });
        return status?.state === "granted";
    } catch {
        // Some builds do not expose the query; assume not granted and let the
        // one-off request page decide.
        return false;
    }
}

/**
 * Writes the file from the panel. Used only when the offscreen document cannot
 * write it itself, in which case the file stops updating while the panel is
 * closed — and the status line says so rather than pretending otherwise.
 */
let panelWriteQueue = Promise.resolve();
let panelLastWritten = null;
/** The meeting that the chosen file belongs to; null before the first one. */
let fileSession = null;

async function writeFileFromPanel() {
    if (!fileHandle || offscreenWritesFile) {
        return;
    }

    // Serialised and deduplicated, exactly like TranscriptFileWriter. Firing
    // this straight from the transcript handler means up to twenty calls a
    // second, and each one truncates the file before rewriting it — overlapping
    // writes on one handle would leave it empty or half-written.
    panelWriteQueue = panelWriteQueue.then(async () => {
        if (!fileHandle || offscreenWritesFile) {
            return;
        }
        const contents = markdownForExport("dialogue");
        if (contents === panelLastWritten) {
            return;
        }
        try {
            await writeTranscriptFile(fileHandle, contents);
            panelLastWritten = contents;
            lastFileError = null;
        } catch (error) {
            lastFileError = error instanceof Error ? error.message : String(error);
            setFileStatus(t("Could not write to the file: {0}", t(lastFileError)));
        }
    });
    return panelWriteQueue;
}

/** The meeting the file belonged to is over: stop holding its handle. */
function releaseFileLink(reason) {
    const wasLinked = Boolean(fileHandle);
    fileHandle = null;
    panelLastWritten = null;
    offscreenWritesFile = false;
    // Always clear the status: leaving "the file keeps updating" on screen after the
    // file has been released is exactly the false claim this fix is about.
    setFileStatus(wasLinked ? reason : "");
    updateControls();
}

async function linkLiveFile() {
    if (!isFileWritingSupported()) {
        // Brave ships the File System Access API disabled by default; Chrome and
        // Edge have it on. Say what to do rather than just what is missing.
        setFileStatus(
            t("Writing to files is turned off in this browser. In Brave, open brave://flags, find “File System Access API”, ")
            + t("enable it and restart the browser. Or use Save .md, Chrome or Edge."),
        );
        return;
    }

    try {
        const meeting = transcriptMetadata.sessionId;
        const suggestedName = makeTranscriptFilename(new Date(), transcriptMetadata.title);
        const handle = await pickTranscriptFile({ suggestedName });
        if (!(await requestWritePermission(handle))) {
            setFileStatus(t("Permission to write was not granted."));
            return;
        }

        await storeFileHandle(handle);
        if (meeting && meeting !== transcriptMetadata.sessionId) {
            setFileStatus(t("This meeting’s file is closed. Choose a file again for the next one."));
            return;
        }
        fileHandle = handle;
        fileSession = transcriptMetadata.sessionId;

        // Probe once from here, then hand writing to the offscreen document so
        // the file keeps growing after this panel is closed.
        await writeTranscriptFile(handle, markdownForExport("dialogue"));
        if (fileHandle !== handle) {
            return; // The next meeting began meanwhile, and the file was let go.
        }
        await chrome.runtime.sendMessage({ target: "offscreen", type: "file-attached", sessionId: fileSession }).catch(() => {});
        setFileStatus(t("Writing to {0}. A .crswap file appears next to it for a moment during each save. That is normal.", handle.name));
    } catch (error) {
        if (error?.name === "AbortError") {
            return;
        }
        setFileStatus(t("Could not open the file: {0}", t(error instanceof Error ? error.message : String(error))));
    }
    updateControls();
}

async function unlinkLiveFile() {
    fileHandle = null;
    offscreenWritesFile = false;
    try {
        await forgetFileHandle();
    } catch {
        // Nothing to clean up if the store was never created.
    }
    await chrome.runtime.sendMessage({ target: "offscreen", type: "file-detached" }).catch(() => {});
    setFileStatus(t("Live saving to a file is off."));
    updateControls();
}

// ---------------------------------------------------------------------------
// Recovery of an interrupted meeting
// ---------------------------------------------------------------------------

function describeSaved(session) {
    const when = session?.savedAt ? new Date(session.savedAt) : null;
    const stamp = when && !Number.isNaN(when.getTime())
        ? when.toLocaleString(getLanguage(), { dateStyle: "medium", timeStyle: "short" })
        : t("date unknown");
    const name = session?.title ? `“${session.title}”` : t("untitled meeting");
    const count = session?.summary?.lineCount ?? 0;
    const preview = String(session?.summary?.preview || "").trim();
    const head = t("{0}, {1}. Lines: {2}.", name, stamp, count);
    return preview ? t("{0} It begins: “{1}…”", head, preview.slice(0, 100)) : head;
}

function showRecovery(session) {
    recoveryCandidate = session;
    recoveryTextElement.textContent = describeSaved(session);
    recoveryElement.hidden = false;
}

function hideRecovery() {
    recoveryCandidate = null;
    recoveryElement.hidden = true;
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message) => {
    if (message?.target !== "ui") {
        return;
    }

    if (message.type === "session-state") {
        applySnapshot(message.snapshot, message.error);
    } else if (message.type === "transcript") {
        diagnostics = message.diagnostics || diagnostics;
        restoreTranscript(message.transcript);
        requestRender();
        void writeFileFromPanel();
    } else if (message.type === "tab-opened") {
        // The icon was clicked: a refusal from before no longer holds.
        if (refusal && statusElement.textContent === refusal) {
            setStatus(t("Ready. Press Record to record this tab."));
        }
    } else if (message.type === "error") {
        // Show the failure without touching session state: the capture the
        // panel is attached to may well still be running.
        setStatus("", message.error || t("Could not start transcription."));
        refusal = statusElement.textContent;
    } else if (message.type === "file-released") {
        releaseFileLink(t("This meeting’s file is closed. Choose a file again for the next one."));
    } else if (message.type === "file-status") {
        offscreenWritesFile = Boolean(message.status?.attached);
        lastFileError = message.status?.error || null;
        if (lastFileError) {
            setFileStatus(t("Could not write to the file: {0}", t(lastFileError)));
        } else if (offscreenWritesFile) {
            setFileStatus(t("The file keeps updating even when this panel is closed."));
        } else if (fileHandle) {
            setFileStatus(t("The file updates only while this panel is open."));
        } else {
            setFileStatus("");
        }
        updateControls();
    } else if (message.type === "background-failure") {
        // A failure in autosave or file writing must be readable here rather
        // than only as an anonymous rejection in the extension's error log.
        setStatus("", t("Background task “{0}” failed: {1}", t(message.what), t(message.error)));
    } else if (message.type === "persistence-error") {
        setStatus("", message.error || t("Could not keep a copy of the transcript. Save the .md before you start another meeting."));
    }
});

/** Something was typed here that is not saved yet. */
let connectionEdited = false;
/** Grows with every check and every change, so a late answer does not speak for other values. */
let connectionVersion = 0;

// Every tab has a panel of its own. What is saved in one holds for all.
chrome.storage.onChanged.addListener(({ programAddress: address, programKey: key }, area) => {
    if (area !== "local" || connectionEdited) {
        return;
    }
    if ((address?.newValue ?? addressInput.value) !== addressInput.value || (key && (key.newValue ?? "") !== keyInput.value)) {
        // What was checked here are other values.
        connectionVersion += 1;
        setConnectionStatus("");
    }
    if (address?.newValue) {
        showAddress(address.newValue);
    }
    if (key) {
        keyInput.value = key.newValue ?? "";
    }
});

/** Keep the address and the key as they stand in the fields. Returns both for the program. */
async function saveConnection() {
    const address = programAddress(addressInput.value), key = keyInput.value.trim(), version = connectionVersion;
    const elsewhere = isElsewhere(address);
    // Chrome asks the user, and only right after a click. Allowed once, it does not ask again.
    if (elsewhere && !await chrome.permissions.request({ origins: [`http://${new URL(address).hostname}/*`] })) {
        throw new Error("Chrome was not allowed to reach that address.");
    }
    await chrome.storage.local.set({ programAddress: address, programKey: key });
    if (version === connectionVersion) {
        // Nothing was typed meanwhile.
        showAddress(address);
        connectionEdited = false;
    }
    if (elsewhere && !key) {
        throw new Error("Saved. The key is missing: copy it from the settings of Pikov LiveSTT on the other computer.");
    }
    return { address, access: elsewhere ? key : "" };
}

/** Says in the line under the button, where the user is looking. */
function setConnectionStatus(text, error = "") {
    const line = element("connectionStatus");
    line.textContent = error ? t("Error: {0}", t(error)) : text;
    line.className = error ? "hint bad" : "hint good";
    if (line.textContent) {
        line.scrollIntoView?.({ block: "nearest" });
    }
}

saveConnectionButton.addEventListener("click", async () => {
    saveConnectionButton.disabled = true;
    connectionVersion += 1;
    const asked = connectionVersion;
    setConnectionStatus(t("Checking…"));
    let answer;
    try {
        answer = [t("Saved. Pikov LiveSTT {0} answers. You can press Record.", await new Program(await saveConnection()).hello())];
    } catch (error) {
        answer = ["", error instanceof Error ? error.message : String(error)];
    }
    if (asked === connectionVersion) {
        setConnectionStatus(...answer);
    }
    updateControls();
});

// The key is wanted as soon as the address is one of another computer.
function connectionTyped() {
    connectionEdited = true;
    connectionVersion += 1;
    setConnectionStatus("");
}

addressInput.addEventListener("input", () => {
    connectionTyped();
    try {
        showKeyField(programAddress(addressInput.value));
    } catch {
        // Not a whole address yet.
    }
});

keyInput.addEventListener("input", connectionTyped);

function showKeyField(address) {
    element("keyField").hidden = element("keyHint").hidden = !isElsewhere(address);
}

function showAddress(address) {
    addressInput.value = address;
    showKeyField(address);
}

formatSelect.addEventListener("change", async () => {
    exportFormat = TRANSCRIPT_FORMATS.includes(formatSelect.value) ? formatSelect.value : "dialogue";
    try {
        await chrome.storage.local.set({ exportFormat });
    } catch {
        // A remembered preference is a convenience, not a requirement.
    }
});

languageButton.addEventListener("click", async () => {
    await chrome.storage.local.set({ language: getLanguage() === "ru" ? "en" : "ru" });
    // Everything on the panel is rebuilt from the saved state.
    globalThis.location.reload();
});

recordButton.addEventListener("click", async () => {
    recordButton.disabled = true;
    try {
        if (connectionEdited) {
            // What was typed counts, also when it was not saved by the button.
            await saveConnection();
        }
        // The panel stands next to the tab that is recorded.
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.runtime.sendMessage({ target: "background", type: "record", tabId: tab.id });
    } catch (error) {
        setStatus("", error?.message || String(error));
    }
    updateControls();
});

stopButton.addEventListener("click", () => {
    void chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch((error) => {
        setStatus("", error.message);
    });
});

pauseButton.addEventListener("click", () => {
    void chrome.runtime.sendMessage({ target: "offscreen", type: "pause" }).catch(() => {});
});

resumeButton.addEventListener("click", () => {
    // Routed through the worker: it reads the tab's current title so the new
    // segment is named after whatever is playing now.
    void chrome.runtime.sendMessage({ target: "background", type: "resume-capture" })
        .then((reply) => {
            if (reply?.ok === false) {
                throw new Error(reply.error);
            }
            setStatus(reply?.title
                ? t("Recording: {0}", reply.title)
                : t("Recording resumed."));
        })
        .catch((error) => setStatus("", error?.message || String(error)));
});

clearScreenButton.addEventListener("click", () => {
    // Only the viewport is cleared. The archive, the .md and the autosave keep
    // everything — otherwise a stray click would destroy the evening's notes.
    const [last] = archive.tail(1);
    const until = Math.max(...archive.lines.map((line) => toSeconds(line.end)).filter(Number.isFinite), 0);
    cleared = { until, start: last?.start, length: last?.text.length ?? 0 };
    selectedKeys.clear();
    view.clear();
    followTail = true;
    renderNow();
    setStatus(t("Screen cleared. Everything is still being saved."));
});

microphoneToggle.addEventListener("change", async () => {
    const wanted = Boolean(microphoneToggle.checked);
    try {
        await chrome.storage.local.set({ recordMicrophone: wanted });
    } catch {
        // A remembered preference is a convenience, not a requirement.
    }

    if (!wanted || await microphoneGranted()) {
        showMicrophone(wanted);
        // The running recording follows at once.
        await chrome.runtime.sendMessage({ target: "offscreen", type: "microphone", on: wanted }).catch(() => {});
        return;
    }

    setMicrophoneStatus(t("Access has to be granted once. Opening the request page."));
    await chrome.runtime.sendMessage({ target: "background", type: "request-microphone", sessionId: transcriptMetadata.sessionId }).catch(() => {});
});

copyMarkdownButton.addEventListener("click", () => {
    void copyText(markdownForExport(), t("Transcript copied."));
});

copySelectedButton.addEventListener("click", () => {
    const lines = selectedLines();
    const asMarkdown = exportFormat !== "plain";
    void copyText(
        formatLinesForCopy(lines, { markdown: asMarkdown }),
        t("Lines copied: {0}.", lines.length),
    );
});

clearSelectionButton.addEventListener("click", () => {
    selectedKeys.clear();
    view.setSelected(selectedKeys);
    updateControls();
});

saveMarkdownButton.addEventListener("click", () => {
    try {
        const filename = downloadMarkdown(
            markdownForExport(),
            makeTranscriptFilename(transcriptMetadata.endedAt || new Date(), transcriptMetadata.title),
        );
        setStatus(t("{0} is saved in the browser’s downloads folder.", filename));
    } catch (error) {
        setStatus("", error instanceof Error ? error.message : String(error));
    }
});

followButton.addEventListener("click", () => {
    followTail = true;
    transcriptElement.scrollTop = transcriptElement.scrollHeight;
    followButton.hidden = true;
});

transcriptElement.addEventListener("pointerdown", () => {
    selectionDragActive = true;
});

doc.addEventListener?.("pointerup", () => {
    if (selectionDragActive) {
        selectionDragActive = false;
        requestRender();
    }
});

transcriptElement.addEventListener("scroll", () => {
    const pinned = isPinnedToBottom(transcriptElement);
    if (pinned !== followTail) {
        followTail = pinned;
        followButton.hidden = pinned;
    }
});

linkFileButton.addEventListener("click", linkLiveFile);

unlinkFileButton.addEventListener("click", () => {
    void unlinkLiveFile();
});

restoreButton.addEventListener("click", () => {
    if (!recoveryCandidate?.snapshot) {
        return;
    }
    if (isCapturing() || isPaused()) {
        setStatus("", t("A recording is running. Stop it first, or its transcript would be replaced."));
        return;
    }
    cleared = null;
    restoreTranscript(recoveryCandidate.snapshot);
    hideRecovery();
    setStatus(t("Transcript restored. Save the .md to keep it."));
    renderNow();
});

discardButton.addEventListener("click", () => {
    const id = recoveryCandidate?.id;
    hideRecovery();
    if (id) {
        void chrome.runtime.sendMessage({ target: "background", type: "delete-saved-transcript", id }).catch(() => {});
        void chrome.runtime.sendMessage({ target: "offscreen", type: "discard-unsaved", id }).catch(() => {});
    }
    setStatus(t("Saved transcript deleted."));
});

decreaseFontButton.addEventListener("click", async () => {
    await saveTranscriptFontSize(transcriptFontSize - TRANSCRIPT_FONT_STEP);
});

increaseFontButton.addEventListener("click", async () => {
    await saveTranscriptFontSize(transcriptFontSize + TRANSCRIPT_FONT_STEP);
});

async function initialize() {
    const settings = await chrome.storage.local.get({
        programAddress: DEFAULT_ADDRESS,
        programKey: "",
        transcriptFontSize: DEFAULT_TRANSCRIPT_FONT_SIZE,
        exportFormat: "dialogue",
        recordMicrophone: false,
        language: "en",
        theme: null,
    });
    applyTheme(themeAt(settings.theme));
    setLanguage(settings.language);
    translatePage(doc);
    languageButton.textContent = getLanguage() === "ru" ? "English" : "Русский";
    showMicrophone(Boolean(settings.recordMicrophone));
    applyTranscriptFontSize(settings.transcriptFontSize);
    exportFormat = TRANSCRIPT_FORMATS.includes(settings.exportFormat) ? settings.exportFormat : "dialogue";
    formatSelect.value = exportFormat;

    try {
        showAddress(programAddress(settings.programAddress));
    } catch {
        showAddress(DEFAULT_ADDRESS);
    }
    keyInput.value = settings.programKey;

    // Ask the offscreen document first: only once we know whether a capture is
    // running can we tell a crashed meeting from the one on screen.
    let live = null;
    try {
        live = await chrome.runtime.sendMessage({ target: "offscreen", type: "get-state" });
    } catch {
        live = null;
    }

    initialized = true;
    if (live?.snapshot) {
        applySnapshot(live.snapshot);
        offscreenWritesFile = Boolean(live.file?.attached);
    } else {
        const saved = await chrome.storage.session.get({ lastTranscript: null });
        if (restoreTranscript(saved.lastTranscript)) {
            setStatus(saved.lastTranscript.finalized
                ? t("A finished transcript is available. Save the .md.")
                : t("An unfinished transcript is available. Save the .md."));
        } else {
            setStatus(t("Ready. Press Record to record this tab."));
        }
        renderNow();
    }

    if (!isCapturing() && !isPaused()) {
        const stored = await chrome.runtime
            .sendMessage({ target: "background", type: "list-saved-transcripts" })
            .catch(() => null);
        // Broken off, or left for another tab: the user has not seen its end.
        const unsaved = (live?.unsaved || []).map((snapshot) => ({
            id: snapshot.sessionId,
            title: snapshot.title,
            savedAt: snapshot.endedAt,
            offered: true,
            snapshot,
            summary: { lineCount: snapshot.lines.length, preview: snapshot.lines.map(({ text }) => text).join(" ") },
        }));
        const earlier = [...unsaved, ...(stored?.sessions || [])].find(({ id, finalized, offered, snapshot }) =>
            (offered || !finalized)
            && id !== transcriptMetadata.sessionId
            && !live?.finishing?.includes(id) // Its last words are on their way.
            && (snapshot?.lines?.length || snapshot?.bufferTranscription));
        if (earlier) {
            showRecovery(earlier);
        }
    }

    updateControls();
}

initialize().catch((error) => setStatus("", error instanceof Error ? error.message : String(error)));
