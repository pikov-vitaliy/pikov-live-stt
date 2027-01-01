import { TranscriptArchive } from "./transcript-archive.js";

const SOCKET_OPEN = 1;

/**
 * Owns the capture of one meeting.  It deliberately has no UI lifecycle:
 * a side panel may be opened or closed without changing this session.
 * Moving on to another tab takes another session; see capture-meetings.js.
 */
export class CaptureSession {
    constructor({
        createCapturedStream,
        createAudioOutput,
        createRecorder,
        createWebSocket,
        // Optional: the user's own microphone. Tab capture only carries what
        // the page plays back, so without this the user is the one participant
        // missing from every transcript.
        createMicrophoneStream = async () => null,
        publish,
        onEnded = () => {},
        onAutosave = () => {},
        chunkDuration = 100,
        finalizationTimeoutMs = 15_000,
        recorderFlushTimeoutMs = 1_000,
        autosaveIntervalMs = 15_000,
        // Long enough for the server to call it real silence and close the open
        // line (its threshold is 5 s of audio time), short enough to be over
        // before the user presses Resume.
        silenceBeforePauseMs = 6_500,
        now = () => Date.now(),
        // Wrapped rather than passed by reference: storing a native function on
        // an object and calling it as `this.schedule(...)` hands it the wrong
        // receiver, and the browser answers with "Illegal invocation".
        schedule = (callback, delay) => setTimeout(callback, delay),
        cancelSchedule = (handle) => clearTimeout(handle),
    }) {
        this.createCapturedStream = createCapturedStream;
        this.createAudioOutput = createAudioOutput;
        this.createRecorder = createRecorder;
        this.createWebSocket = createWebSocket;
        this.createMicrophoneStream = createMicrophoneStream;
        this.publish = publish;
        this.onEnded = onEnded;
        this.onAutosave = onAutosave;
        this.chunkDuration = chunkDuration;
        this.finalizationTimeoutMs = finalizationTimeoutMs;
        this.recorderFlushTimeoutMs = recorderFlushTimeoutMs;
        this.autosaveIntervalMs = autosaveIntervalMs;
        this.silenceBeforePauseMs = silenceBeforePauseMs;
        this.pauseTimer = null;
        this.now = now;
        this.schedule = schedule;
        this.cancelSchedule = cancelSchedule;

        this.sessionId = null;
        this.title = "";
        this.lastAutosaveAt = 0;
        this.lastAutosaveSignature = null;

        // Diagnostics: without these an empty transcript is indistinguishable
        // from a silent tab, a dead socket and a broken renderer.
        this.chunksSent = 0;
        this.bytesSent = 0;
        this.updatesReceived = 0;
        this.serverStatus = "";
        this.segments = [];

        this.state = "idle";
        this.status = "Ready. Click the extension icon in the conference tab to start.";
        this.sourceTabId = null;
        this.lastData = null;
        this.archive = new TranscriptArchive();
        this.startedAt = null;
        this.endedAt = null;
        this.finalized = false;
        this.stream = null;
        this.microphoneStream = null;
        this.microphoneActive = false;
        this.audioOutput = null;
        this.recorder = null;
        this.socket = null;
        this.finalizationTimer = null;
        this.finalizationProgress = null;
        this.finalizationBacklog = Infinity;
        this.tailMissing = false;
        this.run = 0;
    }

    get snapshot() {
        return {
            state: this.state,
            status: this.status,
            sourceTabId: this.sourceTabId,
            lastData: this.lastData,
            transcript: this.exportSnapshot(),
            diagnostics: {
                chunksSent: this.chunksSent,
                bytesSent: this.bytesSent,
                updatesReceived: this.updatesReceived,
                serverStatus: this.serverStatus,
                socketOpen: this.socket?.readyState === SOCKET_OPEN,
                recording: Boolean(this.recorder),
                microphoneActive: this.microphoneActive,
            },
        };
    }

    exportSnapshot() {
        return {
            schemaVersion: 1,
            sessionId: this.sessionId,
            title: this.title,
            startedAt: this.startedAt,
            endedAt: this.endedAt,
            finalized: this.finalized,
            segments: this.segments.map((segment) => ({ ...segment })),
            lines: this.archive.lines,
            bufferTranscription: this.finalized ? "" : String(this.lastData?.buffer_transcription || ""),
        };
    }

    /**
     * Hand the running transcript over for durable storage. Throttled, because
     * the server pushes an update about twenty times a second, and skipped
     * entirely when nothing new has been committed since the last save.
     */
    maybeAutosave({ force = false } = {}) {
        const signature = `${this.archive.size}:${this.archive.entries[this.archive.entries.length - 1]?.text?.length || 0}`;
        const due = this.now() - this.lastAutosaveAt >= this.autosaveIntervalMs;

        if (!force && (!due || signature === this.lastAutosaveSignature)) {
            return false;
        }
        if (!this.archive.size) {
            return false;
        }

        this.lastAutosaveAt = this.now();
        this.lastAutosaveSignature = signature;
        try {
            // Autosave must never interrupt the capture it is protecting — but
            // it must not fail silently either, or a browser-specific failure
            // surfaces only as an anonymous uncaught rejection in the console.
            const pending = this.onAutosave(this.exportSnapshot());
            if (pending && typeof pending.catch === "function") {
                pending.catch((error) => this.reportBackgroundFailure("autosave", error));
            }
        } catch (error) {
            this.reportBackgroundFailure("autosave", error);
        }
        return true;
    }

    reportBackgroundFailure(what, error) {
        const detail = error instanceof Error ? error.message : String(error);
        try {
            this.publish({ type: "background-failure", what, error: detail });
        } catch {
            // Reporting a failure must not itself take the session down.
        }
    }

    async start({ streamId, websocketUrl, sourceTabId, title = "", sessionId = null, withMicrophone = false }) {
        if (this.state !== "idle") {
            throw new Error("This session is already recording.");
        }

        // Stop may arrive while the browser is still handing out the streams.
        const run = ++this.run;
        const wanted = () => this.run === run && this.state === "connecting";

        this.sourceTabId = sourceTabId;
        this.title = String(title || "");
        this.sessionId = sessionId || `session-${this.now()}`;
        this.lastData = null;
        this.archive.clear();
        this.startedAt = new Date().toISOString();
        this.endedAt = null;
        this.finalized = false;
        this.tailMissing = false;
        this.lastAutosaveAt = 0;
        this.lastAutosaveSignature = null;
        this.chunksSent = 0;
        this.bytesSent = 0;
        this.updatesReceived = 0;
        this.serverStatus = "";
        this.segments = [];
        this.microphoneActive = false;
        this.state = "connecting";
        this.status = "Capturing conference tab audio…";
        this.publishState();

        try {
            const stream = await this.createCapturedStream(streamId);
            if (!wanted()) {
                stream.getTracks().forEach((track) => track.stop());
                return;
            }
            this.stream = stream;
            this.watchCapturedTracks(stream);

            if (withMicrophone) {
                try {
                    const microphone = await this.createMicrophoneStream();
                    if (!wanted()) {
                        microphone?.getTracks?.().forEach((track) => track.stop());
                        return;
                    }
                    this.microphoneStream = microphone;
                    this.microphoneActive = Boolean(microphone);
                } catch (error) {
                    if (!wanted()) {
                        return;
                    }
                    // A refused or unavailable microphone must not cost the
                    // meeting: carry on with tab audio and report it.
                    this.microphoneStream = null;
                    this.microphoneActive = false;
                    this.reportBackgroundFailure("microphone", error);
                }
            }

            // The output bundle mixes tab audio with the microphone for the
            // recorder while sending only tab audio to the speakers — routing
            // the microphone there would play the user back to themselves.
            const audioOutput = await this.createAudioOutput(this.stream, this.microphoneStream);
            if (!wanted()) {
                await audioOutput?.close();
                return;
            }
            this.audioOutput = audioOutput;
            this.openSegment(this.title, { fallbackToSessionTitle: true });
            const socket = this.createWebSocket(websocketUrl);
            this.socket = socket;
            socket.binaryType = "arraybuffer";
            socket.onopen = () => {
                if (this.socket !== socket) {
                    return;
                }
                this.status = "Connected. Waiting for the transcription server…";
                this.publishState();
            };
            socket.onmessage = (event) => {
                if (this.socket === socket) {
                    this.handleServerMessage(event);
                }
            };
            socket.onerror = () => {
                if (this.socket === socket && this.state !== "stopping") {
                    void this.finish("The local transcription server connection failed.");
                }
            };
            socket.onclose = () => {
                if (this.socket === socket) {
                    void this.finish(
                        this.state === "stopping"
                            ? "Transcription stopped."
                            : "The local transcription server disconnected.",
                    );
                }
            };
        } catch (error) {
            if (!wanted()) {
                return;
            }
            await this.finish(
                error instanceof Error ? error.message : "Could not capture conference tab audio.",
            );
            throw error;
        }
    }

    watchCapturedTracks(stream) {
        const tracks = typeof stream.getAudioTracks === "function"
            ? stream.getAudioTracks()
            : stream.getTracks();

        for (const track of tracks) {
            if (typeof track.addEventListener !== "function") {
                continue;
            }
            track.addEventListener("ended", () => {
                if (this.stream === stream && this.state !== "idle" && this.state !== "stopping") {
                    void this.stop();
                }
            }, { once: true });
        }
    }

    handleServerMessage(event) {
        let data;
        try {
            data = JSON.parse(event.data);
        } catch {
            this.status = "The local transcription server sent an invalid response.";
            this.publishState();
            return;
        }

        if (data.type === "config") {
            if (data.useAudioWorklet) {
                void this.finish("This extension supports the WebM server mode only.");
                return;
            }
            this.startRecorder();
            return;
        }

        if (data.type === "ready_to_stop") {
            // Without its last chunk the text may lack an ending: keep it
            // available for recovery instead of calling it complete.
            this.finalized = !this.tailMissing;
            void this.finish(
                this.tailMissing
                    ? "Finished, but the last second of audio may be missing."
                    : "Finished processing audio.",
            );
            return;
        }

        this.updatesReceived += 1;
        this.serverStatus = String(data.status || "");
        this.archive.merge(data);
        this.lastData = data;
        this.publish({ type: "transcript", data, diagnostics: this.snapshot.diagnostics });
        this.maybeAutosave();
        if (this.state === "stopping") {
            this.extendFinalization(data);
        }
    }

    /**
     * Wait for the tail of the meeting for as long as the server is still
     * working through it. A fixed deadline cut off whatever was left when the
     * server was behind. Only new text or a shrinking backlog counts: the plain
     * lag grows by itself while a stuck server does nothing.
     */
    extendFinalization(data = null) {
        const progress = JSON.stringify([
            data?.lines ?? null,
            data?.buffer_transcription ?? null,
        ]);
        const backlog = data?.remaining_time_transcription_processing ?? Infinity;
        const moved =
            progress !== this.finalizationProgress || backlog < this.finalizationBacklog;
        if (this.finalizationTimer && !moved) {
            return;
        }
        this.finalizationBacklog = backlog;
        this.finalizationProgress = progress;
        if (this.finalizationTimer) {
            this.cancelSchedule(this.finalizationTimer);
        }
        this.finalizationTimer = this.schedule(() => {
            void this.finish("Stopped while waiting for final transcription.");
        }, this.finalizationTimeoutMs);
    }

    /**
     * Stop feeding the server without taking the session down: the tab stays
     * captured, the socket stays open, the file keeps what it already has.
     *
     * The recorder itself is paused rather than having its chunks discarded.
     * Dropping chunks would punch a hole in the middle of one continuous WebM
     * stream and the server could not decode past it; pausing simply stops
     * producing bytes, which a 30-second live test showed the server handles.
     */
    pause() {
        if (this.state !== "recording") {
            return false;
        }

        // The recorder is deliberately NOT paused here. It must keep encoding
        // for a moment so the silence below actually reaches the server —
        // pausing first produces no bytes at all and defeats the whole point.
        //
        // Silence immediately — both the recorder feed and the microphone
        // itself. From this instant nothing of the user's can be captured.
        this.audioOutput?.setCaptureMuted?.(true);
        this.setMicrophoneEnabled(false);

        // Then keep the encoder running on that silence for a moment before
        // actually pausing it. Chromium ELIDES the paused interval from the
        // container timeline, so the server would never see a gap; its rule for
        // closing a line needs more than five seconds of silence in AUDIO time
        // (audio_processor.py:28,322). Without this the line open at pause
        // swallows the first words of the next segment.
        this.pauseTimer = this.schedule(() => {
            this.pauseTimer = null;
            if (this.state !== "paused") {
                return;
            }
            const paused = this.recorder;
            if (paused && typeof paused.pause === "function") {
                try {
                    paused.pause();
                } catch {
                    // Already inactive; the silence has done its job regardless.
                }
            }
        }, this.silenceBeforePauseMs);

        this.state = "paused";
        this.status = "Paused. The microphone is off. Click Resume to continue.";
        this.publishState();
        return true;
    }

    setMicrophoneEnabled(enabled) {
        for (const track of this.microphoneStream?.getAudioTracks?.() || []) {
            track.enabled = enabled;
        }
        this.microphoneActive = Boolean(this.microphoneStream) && enabled;
    }

    /** Resume, opening a new segment so the export shows where it restarted. */
    resume({ title = "" } = {}) {
        if (this.state !== "paused") {
            return false;
        }

        if (this.pauseTimer) {
            this.cancelSchedule(this.pauseTimer);
            this.pauseTimer = null;
        }

        this.openSegment(title);
        this.setMicrophoneEnabled(true);
        this.audioOutput?.setCaptureMuted?.(false);

        const recorder = this.recorder;
        if (recorder && typeof recorder.resume === "function") {
            try {
                recorder.resume();
            } catch {
                // Nothing to resume; the recorder is restarted below if needed.
            }
        }

        this.state = "recording";
        this.status = "Transcribing tab audio locally.";
        this.publishState();
        return true;
    }

    /**
     * Mark the start of a recorded stretch. Lines are assigned to a segment by
     * the server-side time at which it opened, because the server timeline is
     * what the archive keys on.
     */
    openSegment(title, { fallbackToSessionTitle = false } = {}) {
        const lastKnownEnd = this.archive.entries.length
            ? this.archive.entries[this.archive.entries.length - 1].end
            : "";
        // Only the FIRST segment may borrow the session title. On resume the
        // user has moved on to something else, so falling back would label the
        // new stretch with the first video of the evening — worse than leaving
        // it unnamed.
        const name = String(title || (fallbackToSessionTitle ? this.title : "") || "");
        this.segments.push({
            index: this.segments.length + 1,
            startedAt: new Date().toISOString(),
            title: name,
            fromServerTime: lastKnownEnd,
        });
    }

    startRecorder() {
        if (this.recorder || this.state === "stopping") {
            return;
        }

        try {
            // Record the mixed output when there is one; fall back to the raw
            // tab stream so a caller that supplies no mixer still works.
            const recorder = this.createRecorder(this.audioOutput?.stream || this.stream);
            this.recorder = recorder;
            // A late chunk belongs to the meeting it was recorded in, even if
            // another tab is being transcribed by then.
            const socket = this.socket;
            recorder.ondataavailable = (event) => {
                if (
                    socket?.readyState === SOCKET_OPEN &&
                    event.data &&
                    event.data.size > 0
                ) {
                    socket.send(event.data);
                    if (socket === this.socket) {
                        this.chunksSent += 1;
                        this.bytesSent += event.data.size;
                    }
                }
            };
            recorder.start(this.chunkDuration);
            this.state = "recording";
            this.status = "Transcribing tab audio locally.";
            this.publishState();
        } catch (error) {
            void this.finish(
                error instanceof Error ? error.message : "Could not start tab audio recording.",
            );
        }
    }

    /**
     * Stop the recorder and wait for its last chunk to be sent. Resolves to
     * false when the chunk did not come in time. MediaRecorder
     * delivers that chunk after stop() returns, and the server ignores any
     * audio that arrives behind the end-of-stream signal.
     */
    flushRecorder(recorder) {
        return new Promise((resolve) => {
            const timer = this.schedule(() => resolve(false), this.recorderFlushTimeoutMs);
            const done = (complete = true) => {
                this.cancelSchedule(timer);
                resolve(complete);
            };
            recorder.onstop = () => done();
            try {
                recorder.stop();
            } catch {
                // No further chunk is coming, and nothing proves the last one did.
                done(false);
            }
        });
    }

    async stop() {
        if (this.state === "idle" || this.state === "stopping") {
            return;
        }

        this.state = "stopping";
        this.endedAt = new Date().toISOString();
        this.status = "Stopping transcription and processing final audio…";
        this.publishState();

        const recorder = this.recorder;
        const socket = this.socket;
        this.recorder = null;
        if (recorder) {
            const complete = await this.flushRecorder(recorder);
            if (this.socket !== socket) {
                // The connection ended meanwhile.
                return;
            }
            this.tailMissing = !complete;
        }

        // Everything is recorded. The tab and the microphone are free again
        // while the server works through the rest.
        await this.releaseInputs();
        if (this.socket !== socket) {
            return;
        }

        if (this.socket?.readyState === SOCKET_OPEN) {
            try {
                this.socket.send(new Blob([], { type: "audio/webm" }));
            } catch {
                await this.finish("Transcription stopped.");
                return;
            }
            this.extendFinalization();
            return;
        }

        await this.finish("Transcription stopped.");
    }

    /** Let go of the tab, the microphone and the audio graph behind them. */
    async releaseInputs() {
        const stream = this.stream;
        this.stream = null;
        stream?.getTracks().forEach((track) => track.stop());

        // Release the microphone explicitly: a live track keeps the browser's
        // recording indicator on and the device busy.
        const microphone = this.microphoneStream;
        this.microphoneStream = null;
        this.microphoneActive = false;
        microphone?.getTracks?.().forEach((track) => track.stop());

        const audioOutput = this.audioOutput;
        this.audioOutput = null;
        try {
            await audioOutput?.close();
        } catch {
            // Releasing audio output should not prevent the session from ending.
        }
    }

    async finish(status) {
        if (this.pauseTimer) {
            this.cancelSchedule(this.pauseTimer);
            this.pauseTimer = null;
        }
        if (this.finalizationTimer) {
            this.cancelSchedule(this.finalizationTimer);
            this.finalizationTimer = null;
        }

        const recorder = this.recorder;
        this.recorder = null;
        if (recorder) {
            try {
                recorder.stop();
            } catch {
                // Nothing to do if it has already stopped.
            }
        }

        const socket = this.socket;
        this.socket = null;
        if (socket) {
            socket.onopen = null;
            socket.onmessage = null;
            socket.onerror = null;
            socket.onclose = null;
            try {
                socket.close();
            } catch {
                // A failed WebSocket is already closed.
            }
        }

        await this.releaseInputs();

        this.state = "idle";
        this.status = status;
        this.sourceTabId = null;
        this.endedAt = this.endedAt || new Date().toISOString();
        this.publishState();
        await this.onEnded(this.exportSnapshot());
    }

    publishState() {
        this.publish({ type: "session-state", snapshot: this.snapshot });
    }
}
