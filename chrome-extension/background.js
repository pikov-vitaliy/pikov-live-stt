// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.
import { DEFAULT_ADDRESS, isElsewhere, programAddress } from "./program.js";
import { TranscriptStore } from "./transcript-store.js";

const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
const SIDEPANEL_PATH = "sidepanel.html";
const NOT_THIS_TAB = "Chrome has not opened this tab to the extension yet. Click the Pikov LiveSTT icon on the tab, then press Record. Chrome’s own pages cannot be recorded.";

let creatingOffscreenDocument;
/** A capture is on its way to the offscreen document, which must not close now. */
let startingCapture = false;
let closeAsked = false;

const store = new TranscriptStore({ storage: chrome.storage.local });

async function ensureOffscreenDocument() {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
    const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [offscreenUrl],
    });

    if (existingContexts.length > 0) {
        return;
    }

    if (!creatingOffscreenDocument) {
        creatingOffscreenDocument = chrome.offscreen.createDocument({
            url: OFFSCREEN_DOCUMENT_PATH,
            reasons: ["USER_MEDIA"],
            justification: "Capture the selected conference tab for local transcription.",
        }).finally(() => {
            creatingOffscreenDocument = undefined;
        });
    }

    await creatingOffscreenDocument;
}

/** A running capture is visible from every tab, not only from the panel. */
function showRecordingBadge(active, pausedLabel = "") {
    try {
        chrome.action.setBadgeText({ text: active ? "REC" : pausedLabel });
        chrome.action.setBadgeBackgroundColor({ color: active ? "#c0392b" : "#7f8c8d" });
    } catch {
        // Badges are cosmetic; never let them break a capture.
    }
}

/**
 * The click on the icon opens the panel and records nothing. It also gives the
 * extension this tab: without the click Chrome does not hand its sound over.
 */
async function openPanel(tab) {
    if (!tab?.id) {
        return;
    }
    // Before any await: Chrome opens the panel only as a part of the click.
    const opened = chrome.sidePanel.open({ tabId: tab.id });
    await chrome.sidePanel.setOptions({ tabId: tab.id, path: SIDEPANEL_PATH, enabled: true });
    await opened;
    await chrome.runtime.sendMessage({ target: "ui", type: "tab-opened" }).catch(() => {});
}

/** Record pressed in the panel of this tab. */
async function startCapture(tabId) {
    const running = await chrome.runtime.sendMessage({ target: "offscreen", type: "get-state" }).catch(() => null);
    if (running?.snapshot && !running.snapshot.diagnostics.tabFree) {
        return;
    }

    const settings = await chrome.storage.local.get({
        programAddress: DEFAULT_ADDRESS,
        programKey: "",
        recordMicrophone: false,
        language: "en",
    });
    const address = programAddress(settings.programAddress);

    await ensureOffscreenDocument();
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }).catch((error) => {
        throw /invoked/.test(error?.message) ? new Error(NOT_THIS_TAB) : error;
    });
    const { title } = await chrome.tabs.get(tabId);

    const sessionId = `session-${Date.now()}`;
    await chrome.storage.session.set({ activeCaptureTabId: tabId, activeCaptureId: sessionId });
    try {
        await chrome.runtime.sendMessage({
            target: "offscreen",
            type: "start",
            streamId,
            sourceTabId: tabId,
            sessionId,
            // The tab title names the meeting in the export and the filename.
            title: title || "",
            withMicrophone: Boolean(settings.recordMicrophone),
            address,
            // This computer needs no key, and none is sent there.
            access: isElsewhere(address) ? settings.programKey : "",
            language: settings.language,
        });
    } catch (error) {
        await chrome.storage.session.remove("activeCaptureTabId");
        throw error;
    }
}

/** The same tab can be recorded twice, so its number does not tell which recording is meant. */
async function isActive(sessionId) {
    const { activeCaptureTabId, activeCaptureId } = await chrome.storage.session.get({ activeCaptureTabId: null, activeCaptureId: null });
    return activeCaptureTabId !== null && sessionId === activeCaptureId;
}

/** The capture may also be paused or stopped in the program, without a click here. */
async function followCapture({ state, sessionId }) {
    if (!await isActive(sessionId)) {
        return;
    }
    showRecordingBadge(state === "recording", state === "paused" ? "II" : "");
    if (state === "stopping") {
        // Only the final text is missing: the tab can be recorded again.
        await chrome.storage.session.remove("activeCaptureTabId");
    }
}

function publishError(message) {
    // Report the failure only. Fabricating a session-state snapshot here would
    // tell the panel the session is idle while the offscreen document is still
    // capturing, leaving "Stop" disabled with no way back.
    void chrome.runtime.sendMessage({
        target: "ui",
        type: "error",
        error: message,
    }).catch(() => {});
}

function publishPersistenceError(error) {
    const detail = error instanceof Error ? error.message : String(error);
    void chrome.runtime.sendMessage({
        target: "ui",
        type: "persistence-error",
        error: `Could not keep a copy of the transcript: ${detail}`,
    }).catch(() => {});
}

/** Durable copy first, then the in-memory session copy the panel reads. */
async function retainTranscript(snapshot, { finalized = false, offered = false } = {}) {
    if (!snapshot) {
        return;
    }
    await store.save(snapshot.sessionId || "current", snapshot, {
        title: snapshot.title || "",
        finalized,
        offered,
    });
}

async function finishCapture(message) {
    let keepOffscreen = Boolean(message.keepOffscreen);
    let saved = true;
    try {
        if (message.completedTranscript) {
            // The session knows whether this is the final text. A lost
            // connection must stay recoverable instead of being marked done.
            await retainTranscript(message.completedTranscript);
            await chrome.storage.session.set({ lastTranscript: message.completedTranscript });
        }
    } catch (error) {
        keepOffscreen = true;
        saved = false;
        publishPersistenceError(error);
    }

    if (await isActive(message.completedTranscript?.sessionId)) {
        showRecordingBadge(false);
        await chrome.storage.session.remove("activeCaptureTabId");
    }
    if (!keepOffscreen) {
        await chrome.offscreen.closeDocument();
    }
    return saved;
}

/** A meeting the user left for another tab has received its last words. */
async function finishEarlierMeeting(transcript) {
    try {
        // Nobody was looking when it ended, so the panel offers it later.
        await retainTranscript(transcript, { offered: true });
        const { lastTranscript } = await chrome.storage.session.get({ lastTranscript: null });
        if (lastTranscript?.sessionId === transcript.sessionId) {
            await chrome.storage.session.set({ lastTranscript: transcript });
        }
        return true;
    } catch (error) {
        publishPersistenceError(error);
        return false;
    }
}

/** Every meeting is complete and nothing was recording when the last one ended. */
async function closeOffscreenIfIdle() {
    const { activeCaptureTabId } = await chrome.storage.session.get({ activeCaptureTabId: null });
    closeAsked = startingCapture;
    if (activeCaptureTabId === null && !closeAsked) {
        await chrome.offscreen.closeDocument();
    }
}

chrome.action.onClicked.addListener((tab) => openPanel(tab));

/** One press, one recording. */
async function record(tabId) {
    if (startingCapture) {
        return;
    }
    startingCapture = true;
    try {
        await startCapture(tabId);
    } catch (error) {
        publishError(error instanceof Error ? error.message : String(error));
        // The document may have been opened for nothing. It knows whether a text is on its way.
        await chrome.runtime.sendMessage({ target: "offscreen", type: "close-when-done" }).catch(() => {});
    } finally {
        startingCapture = false;
        if (closeAsked) {
            await closeOffscreenIfIdle().catch(() => {});
        }
    }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.target !== "background") {
        return undefined;
    }

    if (message.type === "record") {
        void record(message.tabId).then(() => sendResponse({}));
        return true;
    }

    if (message.type === "capture-state") {
        void followCapture(message).catch(() => {});
        return undefined;
    }

    if (message.type === "autosave") {
        void retainTranscript(message.snapshot).catch((error) => publishPersistenceError(error));
        return undefined;
    }

    if (message.type === "transcript-preempted") {
        void (async () => {
            await retainTranscript(message.completedTranscript);
            await chrome.storage.session.set({ lastTranscript: message.completedTranscript });
        })().catch((error) => publishPersistenceError(error));
        return undefined;
    }

    if (message.type === "session-ended") {
        void finishCapture(message)
            .then((saved) => sendResponse?.({ saved }))
            .catch((error) => {
                publishPersistenceError(error);
                sendResponse?.({ saved: true });
            });
        return true;
    }

    if (message.type === "meeting-finished") {
        void finishEarlierMeeting(message.completedTranscript).then((saved) => sendResponse?.({ saved }));
        return true;
    }

    if (message.type === "close-offscreen") {
        void closeOffscreenIfIdle().catch(() => {});
        return undefined;
    }

    if (message.type === "request-microphone") {
        // getUserMedia can run in the offscreen document, but the permission
        // prompt cannot: that context has no UI. A one-off extension page in a
        // real tab is the supported way to obtain the grant, after which the
        // offscreen document inherits it.
        void chrome.tabs.create({ url: `${chrome.runtime.getURL("requestPermissions.html")}?for=${encodeURIComponent(message.sessionId || "")}` })
            .then(() => sendResponse({ ok: true }))
            .catch((error) => sendResponse({ ok: false, error: String(error) }));
        return true;
    }

    if (message.type === "resume-capture") {
        // The tab's title is read here, in the worker: it names the segment
        // after whatever is playing now, and offscreen documents have no
        // access to the tabs API.
        void (async () => {
            const { activeCaptureTabId } = await chrome.storage.session.get({ activeCaptureTabId: null });
            let title = "";
            if (activeCaptureTabId !== null) {
                try {
                    title = (await chrome.tabs.get(activeCaptureTabId))?.title || "";
                } catch {
                    // Tab gone or not readable — an unnamed segment is fine.
                }
            }
            await chrome.runtime.sendMessage({ target: "offscreen", type: "resume", title });
            sendResponse({ ok: true, title });
        })().catch((error) => sendResponse({ ok: false, error: String(error) }));
        return true;
    }

    if (message.type === "list-saved-transcripts") {
        void store.list()
            .then((sessions) => sendResponse({ sessions }))
            .catch(() => sendResponse({ sessions: [] }));
        return true;
    }

    if (message.type === "delete-saved-transcript") {
        void store.remove(message.id)
            .then(() => sendResponse({ ok: true }))
            .catch(() => sendResponse({ ok: false }));
        return true;
    }

    return undefined;
});
