import { setLanguage } from "./language.js";
import { CaptureMeetings } from "./capture-meetings.js";
import { CaptureSession } from "./capture-session.js";
import { Program } from "./program.js";
import { createSoundInput } from "./sound-input.js";
import { formatTranscriptMarkdown } from "./transcript-archive.js";
import { TranscriptFileWriter, forgetFileHandle } from "./transcript-file-writer.js";

function createCapturedStream(streamId) {
    return navigator.mediaDevices.getUserMedia({
        audio: {
            mandatory: {
                chromeMediaSource: "tab",
                chromeMediaSourceId: streamId,
            },
        },
        video: false,
    });
}

/**
 * Echo cancellation matters when the meeting is played through speakers: the
 * microphone would otherwise pick the other participants up a second time and
 * their words would land in the transcript twice. On headphones it costs
 * nothing.
 */
const MICROPHONE_CONSTRAINTS = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
};

function createMicrophoneStream() {
    return navigator.mediaDevices.getUserMedia({ audio: MICROPHONE_CONSTRAINTS, video: false });
}

/**
 * Send a runtime message without ever letting the result escape as an uncaught
 * rejection. Browsers differ here: a missing receiver rejects in Chrome, and a
 * hardened build can throw synchronously or hand back something that is not a
 * promise at all. None of that should be able to take a capture down.
 */
async function send(message) {
    try {
        const result = chrome.runtime.sendMessage(message);
        return result && typeof result.then === "function" ? await result : result;
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
    }
}

function publishToPanel(update) {
    void send({ target: "ui", ...update });
}

function notifyBackground(message) {
    return send({ target: "background", ...message });
}

const meetings = new CaptureMeetings({
    createSession: (hooks) => new CaptureSession({
        createCapturedStream,
        createSoundInput,
        createMicrophoneStream,
        createProgram: (address, access) => new Program({ address, access }),
        ...hooks,
    }),
    createWriter: () => new TranscriptFileWriter(),
    forgetHandle: forgetFileHandle,
    format: (transcript) => formatTranscriptMarkdown({
        ...transcript,
        exportedAt: new Date(),
        format: "dialogue",
        preMerged: true,
    }),
    publish: publishToPanel,
    notify: notifyBackground,
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.target !== "offscreen") {
        return undefined;
    }

    if (message.type === "start") {
        // The live file is written here, in the language of the panel.
        setLanguage(message.language);
        // Deliberately NOT re-attaching a stored handle here. The handle is
        // scoped to the meeting it was chosen for; picking it up automatically
        // meant the next meeting truncated the previous meeting's .md, because
        // every flush rewrites the file in full. A new meeting starts unlinked
        // until the user picks a file for it.
        void meetings.start(message).catch(() => {});
    } else if (message.type === "stop") {
        void meetings.current.session.stop();
    } else if (message.type === "pause") {
        void meetings.current.session.pause();
    } else if (message.type === "resume") {
        void meetings.current.session.resume({ title: message.title || "" });
    } else if (message.type === "microphone") {
        const { session } = meetings.current;
        // A permission that was asked for an earlier meeting comes too late.
        if (!message.sessionId || message.sessionId === session.sessionId) {
            void session.setMicrophone(Boolean(message.on));
        }
    } else if (message.type === "get-state") {
        // Answer over the response channel so the panel can tell an absent
        // offscreen document from a live one, instead of guessing from whether
        // sendMessage rejected.
        const { session, file } = meetings.current;
        sendResponse({ snapshot: session.snapshot, file: { ...file }, ...meetings.earlier });
        return true;
    } else if (message.type === "file-attached") {
        void meetings.attachFile(message.sessionId);
    } else if (message.type === "discard-unsaved") {
        meetings.unsaved.delete(message.id);
        void meetings.closeWhenDone();
    } else if (message.type === "close-when-done") {
        void meetings.closeWhenDone();
    } else if (message.type === "file-detached") {
        void meetings.detachFile();
    }
    return undefined;
});
