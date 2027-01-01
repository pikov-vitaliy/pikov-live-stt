import { setLanguage } from "./language.js";
import { CaptureMeetings } from "./capture-meetings.js";
import { CaptureSession } from "./capture-session.js";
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

async function createMicrophoneStream(overrides = {}) {
    return navigator.mediaDevices.getUserMedia({
        audio: { ...MICROPHONE_CONSTRAINTS, ...overrides },
        video: false,
    });
}

/**
 * Build what the recorder listens to.
 *
 * Two different destinations, and the difference is the whole point:
 *  - the speakers get the tab only, so the user hears the meeting as usual and
 *    is NOT played back to themselves;
 *  - the recorder gets tab + microphone mixed, so the transcript finally
 *    contains the user's own half of the conversation.
 */
async function createAudioOutput(tabStream, microphoneStream) {
    const audioContext = new AudioContext();
    const mixed = audioContext.createMediaStreamDestination();
    const sources = [];

    const tabSource = audioContext.createMediaStreamSource(tabStream);
    sources.push(tabSource);
    tabSource.connect(audioContext.destination);

    // One master gain on the RECORDER leg only. Muting it feeds the server
    // digital silence while the speakers keep playing the tab as usual — that
    // is what makes a pause both inaudible to the server and invisible to the
    // person watching.
    const captureGain = audioContext.createGain();
    captureGain.gain.value = 1;
    captureGain.connect(mixed);

    // Gain staging. Two sources summed at unity clip the moment both are loud,
    // and clipped audio wrecks recognition: the recogniser's hypotheses stop
    // agreeing, so nothing is ever committed and the text just churns in the
    // buffer. With one source, leave the level exactly as it was before.
    const level = microphoneStream ? 0.7 : 1;

    const tabGain = audioContext.createGain();
    tabGain.gain.value = level;
    tabSource.connect(tabGain).connect(captureGain);

    let microphoneGain = null;
    if (microphoneStream) {
        const microphoneSource = audioContext.createMediaStreamSource(microphoneStream);
        sources.push(microphoneSource);
        microphoneGain = audioContext.createGain();
        microphoneGain.gain.value = level;
        microphoneSource.connect(microphoneGain).connect(captureGain);
    }

    // A limiter behind them catches whatever still peaks, so a loud moment is
    // squeezed rather than squared off.
    const limiter = audioContext.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;
    captureGain.disconnect();
    captureGain.connect(limiter).connect(mixed);

    return {
        stream: mixed.stream,
        setCaptureMuted(muted) {
            captureGain.gain.value = muted ? 0 : 1;
        },
        setMicrophoneGain(value) {
            if (microphoneGain) {
                microphoneGain.gain.value = value;
            }
        },
        async close() {
            for (const source of sources) {
                try {
                    source.disconnect();
                } catch {
                    // Already detached.
                }
            }
            if (audioContext.state !== "closed") {
                await audioContext.close();
            }
        },
    };
}

function createRecorder(stream) {
    try {
        return new MediaRecorder(stream, { mimeType: "audio/webm" });
    } catch {
        return new MediaRecorder(stream);
    }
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
        createAudioOutput,
        createRecorder,
        createMicrophoneStream,
        createWebSocket: (url) => new WebSocket(url),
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
        void meetings.start(message)
            .then(() => notifyBackground({ type: "session-started" }))
            .catch(() => {});
    } else if (message.type === "stop") {
        void meetings.current.session.stop();
    } else if (message.type === "pause") {
        meetings.current.session.pause();
    } else if (message.type === "resume") {
        meetings.current.session.resume({ title: message.title || "" });
    } else if (message.type === "get-state") {
        // Answer over the response channel so the panel can tell an absent
        // offscreen document from a live one, instead of guessing from whether
        // sendMessage rejected.
        const { session, file } = meetings.current;
        sendResponse({ snapshot: session.snapshot, file: { ...file }, unsaved: [...meetings.unsaved.values()] });
        return true;
    } else if (message.type === "file-attached") {
        void meetings.attachFile();
    } else if (message.type === "discard-unsaved") {
        meetings.unsaved.delete(message.id);
        void meetings.closeWhenDone();
    } else if (message.type === "file-detached") {
        void meetings.detachFile();
    }
    return undefined;
});
