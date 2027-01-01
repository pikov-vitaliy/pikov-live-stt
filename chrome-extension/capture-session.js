// Modified in 2026 by Vitaly Pikov for Pikov LiveSTT; based on WhisperLiveKit.
import { isElsewhere, Refused } from "./program.js";
import { TranscriptArchive, toTimestamp } from "./transcript-archive.js";

/** What goes to the program at once after it did not answer for a while. */
const MOST_PIECES = 20;
/** Below this loudest sample a tab plays nothing. The same limit as in the program. */
const QUIET = 50;
const RATE = 16_000;
/** The longest stretch that the browser holds back; see sound-worklet.js. */
const PIECE_SECONDS = 0.25;

const RECORDING = "Recording the tab. Pikov LiveSTT writes the text.";
const PAUSED = "Paused. The microphone is off. Click Resume to continue.";
const COMPLETE = "The recording is complete. Pikov LiveSTT is making the final text…";
const NO_ANSWER = "Pikov LiveSTT does not answer. The sound waits here for up to 30 seconds.";
const HANDING_OVER = "Handing the last of the sound over…";
const NO_SOUND = "The browser hands over no sound of the tab. Finish and start again.";
/** Seconds without a piece of sound: when to say so, and when to end the recording. */
const WORRY = 5;
/** Seconds of sound that may be missing before it is said during the recording: pieces may just be late. */
const MISSING = 2;
/** Up to this many seconds a stretch is always shorter than the time between its two clicks. */
const ALWAYS_SHORTER = 0.5;
const PATIENCE = 30;
const SKIPPED = "Some of the sound is missing: the browser could not keep up. Close the programs you do not need.";
const CLOSED_WHILE_WAITING = "The program was closed. It makes the final text after its next start.";

/**
 * Owns the capture of one meeting.  It deliberately has no UI lifecycle:
 * a side panel may be opened or closed without changing this session.
 * Moving on to another tab takes another session; see capture-meetings.js.
 *
 * The sound and the orders of the user go to the program one after another, so
 * a pause takes effect exactly where the user asked for it.
 */
export class CaptureSession {
    constructor({
        createCapturedStream,
        createSoundInput,
        createProgram,
        // Optional: the user's own microphone. Tab capture only carries what
        // the page plays back.
        createMicrophoneStream = async () => null,
        publish,
        onState = () => {},
        onEnded = () => {},
        onAutosave = () => {},
        autosaveIntervalMs = 15_000,
        tickMs = 1_000,
        retryMs = 500,
        /** The program ends a recording after the same time without a word from here. */
        patienceMs = 30_000,
        // Not the time of day, which can be set back during a meeting.
        now = () => performance.now(),
        // Wrapped rather than passed by reference: storing a native function on
        // an object and calling it as `this.schedule(...)` hands it the wrong
        // receiver, and the browser answers with "Illegal invocation".
        schedule = (callback, delay) => setTimeout(callback, delay),
        cancelSchedule = (handle) => clearTimeout(handle),
    }) {
        Object.assign(this, {
            createCapturedStream, createSoundInput, createProgram, createMicrophoneStream, publish, onState, onEnded, onAutosave,
            autosaveIntervalMs, tickMs, retryMs, patienceMs, now, schedule, cancelSchedule,
        });
        this.state = "idle";
        this.status = "Ready. Press Record to record this tab.";
        this.archive = new TranscriptArchive();
        this.stream = null;
        this.microphoneStream = null;
        this.input = null;
        this.program = null;
        this.timer = null;
        this.run = 0;
        this.reset({});
    }

    reset({ sourceTabId = null, title = "", sessionId = null }) {
        this.sourceTabId = sourceTabId;
        this.title = String(title || "");
        this.sessionId = sessionId;
        this.archive.clear();
        this.bufferTranscription = "";
        this.startedAt = null;
        this.endedAt = null;
        this.finalized = false;
        this.segments = [];
        this.lastAutosaveAt = -Infinity;
        this.lastAutosaveVersion = 0;
        /** Grows with every change of the text. */
        this.version = 0;
        /** Pieces of sound and orders on their way to the program. */
        this.queue = [];
        this.sending = false;
        /** How many samples were handed over, to name the place of the next ones. */
        this.sent = 0;
        this.failingSince = null;
        /** Length of the recording in the program. */
        this.seconds = 0;
        this.shownText = null;
        this.readingText = false;
        this.microphoneActive = false;
        this.switching = false;
        this.microphoneWanted = false;
        /** What the program knew last. Another value there is a click of the user. */
        this.microphoneThere = false;
        /** The next piece does not follow the previous one: there was a pause in between. */
        this.apart = false;
        /** Seconds of sound that the browser did not hand over, up to this stretch. */
        this.lost = 0;
        /** Since when this stretch is recorded, how many samples of it have come, and seconds that may not have. */
        this.stretch = { since: null, came: 0, unsure: 0 };
        /** Seconds since the last piece from the browser. */
        this.soundless = 0;
        this.textRefused = 0;
        /** Ended, but the program may still have to be told. */
        this.letting = null;
        /** What the clock of the program shows when ours shows 0, and how sure that is. */
        this.shift = 0;
        this.roundTrip = Infinity;
        /** When the user clicked the microphone here, and whether the program has yet to hear of it. */
        this.microphoneAt = null;
        this.microphoneClicked = false;
        // Without these an empty transcript looks the same for a silent tab, a
        // closed program and a recogniser that did not start.
        this.tabHeard = false;
        this.tabOn = true;
        this.live = true;
        this.problem = "";
        this.free = null;
        this.opening = null;
        this.accepted = new Promise((resolve) => { this.accept = resolve; });
    }

    get snapshot() {
        return {
            state: this.state,
            status: this.status,
            sourceTabId: this.sourceTabId,
            transcript: this.exportSnapshot(),
            diagnostics: this.diagnostics,
        };
    }

    get diagnostics() {
        return {
            tabHeard: this.tabHeard,
            tabOn: this.tabOn,
            live: this.live,
            problem: this.problem,
            waitingSince: this.failingSince,
            microphoneActive: this.microphoneActive,
            /** The sound is recorded and the tab is let go; at most the final text is missing. */
            tabFree: this.stream === null && (this.state === "stopping" || this.state === "idle"),
        };
    }

    exportSnapshot() {
        return {
            schemaVersion: 2,
            sessionId: this.sessionId,
            title: this.title,
            startedAt: this.startedAt,
            endedAt: this.endedAt,
            finalized: this.finalized,
            segments: this.segments.map((segment) => ({ ...segment })),
            lines: this.archive.lines,
            bufferTranscription: this.bufferTranscription,
        };
    }

    /**
     * Hand the running transcript over for durable storage. Throttled, and
     * skipped entirely when the text is the one that was saved last.
     */
    maybeAutosave() {
        const due = this.now() - this.lastAutosaveAt >= this.autosaveIntervalMs;
        if (!due || this.version === this.lastAutosaveVersion || !this.archive.size) {
            return false;
        }

        this.lastAutosaveAt = this.now();
        this.lastAutosaveVersion = this.version;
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

    /** `free` resolves when the program has finished with the previous meeting. */
    async start({ streamId, address, access = "", sourceTabId, title = "", sessionId = null, withMicrophone = false, free = null }) {
        if (this.state !== "idle") {
            throw new Error("This session is already recording.");
        }

        // Stop may arrive while the browser is still handing out the streams.
        const run = ++this.run;
        const wanted = () => this.run === run && this.state === "connecting";

        this.reset({ sourceTabId, title, sessionId: sessionId || `session-${Date.now()}` });
        this.startedAt = new Date().toISOString();
        this.free = free;
        this.elsewhere = Boolean(address) && isElsewhere(address);
        this.microphoneWanted = withMicrophone;
        this.setState("connecting", "Connecting to Pikov LiveSTT…");

        try {
            const program = this.createProgram(address, access);
            const stream = await this.createCapturedStream(streamId);
            if (!wanted()) {
                stream.getTracks().forEach((track) => track.stop());
                return;
            }
            this.stream = stream;
            this.watchCapturedTracks(stream);

            const input = await this.createSoundInput(stream, (piece) => this.hear(piece));
            if (!wanted()) {
                await input.close();
                return;
            }
            this.input = input;
            if (withMicrophone) {
                await this.openMicrophone();
                if (!wanted()) {
                    return;
                }
            }

            // The browser gives a tab out at once or not at all, so the wait comes here.
            this.opening = this.open(program, wanted);
            const state = await this.opening;
            if (!state) {
                return;
            }
            this.program = program;
            this.microphoneThere = state.on[1];
            this.openSegment(this.title);
            // From here on Stop has something to tell the program.
            this.setState("recording", RECORDING);
            // Before anything can be clicked: an old answer must not undo it.
            this.follow(state);
            await this.beginStretch();
            if (this.microphoneWanted !== this.microphoneActive && withMicrophone !== this.microphoneWanted) {
                void this.setMicrophone(this.microphoneWanted, { at: this.microphoneAt });
            } else if (!this.switching) {
                this.microphoneClicked = false;
            }
            this.tick();
        } catch (error) {
            if (!wanted()) {
                return;
            }
            await this.finish(error instanceof Error ? error.message : "Could not capture conference tab audio.");
            throw error;
        }
    }

    async open(program, wanted) {
        await this.free;
        if (!wanted()) {
            return null;
        }
        let asked = this.now();
        const state = await program.start({ title: this.title, microphone: this.microphoneActive }, () => { asked = this.now(); });
        if (!wanted()) {
            // The program must not wait for the sound of a tab that was let go.
            await program.order({ order: "finish", lost: 0 }).catch(() => {});
            return null;
        }
        this.compareClocks(state, asked);
        return state;
    }

    watchCapturedTracks(stream) {
        const tracks = typeof stream.getAudioTracks === "function"
            ? stream.getAudioTracks()
            : stream.getTracks();

        for (const track of tracks) {
            track.addEventListener?.("ended", () => {
                if (this.stream === stream && this.state !== "idle" && this.state !== "stopping") {
                    void this.stop();
                }
            }, { once: true });
        }
    }

    /** Returns whether the microphone is there. A refusal must not cost the meeting. */
    async openMicrophone() {
        const input = this.input;
        try {
            const microphone = await this.createMicrophoneStream();
            if (this.input !== input || !microphone) {
                microphone?.getTracks().forEach((track) => track.stop());
                return false;
            }
            this.microphoneStream = microphone;
            for (const track of microphone.getTracks()) {
                track.addEventListener?.("ended", () => {
                    if (this.microphoneStream === microphone) {
                        this.reportBackgroundFailure("microphone", new Error("The microphone was disconnected."));
                        void this.setMicrophone(false);
                    }
                }, { once: true });
            }
            input.setMicrophone(microphone);
            this.microphoneActive = true;
        } catch (error) {
            this.reportBackgroundFailure("microphone", error);
        }
        return this.microphoneActive;
    }

    closeMicrophone() {
        // A live track keeps the browser's recording indicator on and the
        // device busy.
        this.microphoneStream?.getTracks().forEach((track) => track.stop());
        this.microphoneStream = null;
        this.microphoneActive = false;
        this.input?.setMicrophone(null);
    }

    /**
     * Switch the microphone of the running recording. The last word of the user counts.
     * `told`: it was the program that switched, so it need not hear of it.
     */
    async setMicrophone(on, { at = this.now(), told = false } = {}) {
        this.microphoneWanted = on;
        this.microphoneAt = at;
        this.microphoneClicked ||= !told;
        const running = () => this.state === "recording" || this.state === "paused";
        if (!running() || this.switching) {
            return;
        }
        this.switching = true;
        while (running() && this.microphoneWanted !== this.microphoneActive) {
            if (!this.microphoneWanted) {
                // Nothing is heard from this instant. What was heard before goes first.
                this.silenceMicrophone(true);
                this.stretch.unsure += await this.input?.flush() ? 0 : PIECE_SECONDS;
                this.closeMicrophone();
            } else if (await this.openMicrophone()) {
                this.silenceMicrophone(this.state !== "recording");
            } else {
                this.microphoneWanted = false;
                this.microphoneAt = this.now();
            }
        }
        this.switching = false;
        if (running()) {
            // What the program shows is what is really there. A click here is told in any
            // case: the program may have been switched since its last answer.
            if (this.microphoneClicked || this.microphoneThere !== this.microphoneActive) {
                this.microphoneClicked = false;
                this.microphoneThere = this.microphoneActive;
                this.order({ order: "microphone", on: this.microphoneActive }, this.microphoneAt);
            }
            this.publishState();
        }
    }

    /** A piece from the browser: the tab and the same moments of the microphone. */
    hear({ tab, microphone }) {
        if (this.state !== "recording" && this.state !== "stopping") {
            return;
        }
        if (this.soundless >= WORRY && this.status === NO_SOUND) {
            this.status = RECORDING;
            this.publishState();
        }
        this.soundless = 0;
        this.tabHeard ||= tab.some((sample) => Math.abs(sample) > QUIET);
        this.queue.push({ from: this.sent, tab, microphone: this.microphoneActive ? microphone : null, at: this.now(), apart: this.apart });
        this.apart = false;
        this.sent += tab.length;
        this.stretch.came += tab.length;
        void this.send();
    }

    beginStretch() {
        this.stretch = { since: this.now(), came: 0, unsure: 0 };
        return this.input.run(true);
    }

    /** Seconds of this stretch that the browser skipped up to this moment without a word. */
    missing(at = this.now()) {
        const { since, came } = this.stretch;
        const seconds = since === null ? 0 : (at - since) / 1000 - came / RATE;
        return seconds > ALWAYS_SHORTER ? seconds : 0;
    }

    /** `complete`: its last piece has come. */
    endStretch(at, complete) {
        const unsure = this.stretch.unsure + (complete ? 0 : PIECE_SECONDS);
        this.lost += this.missing(at) || unsure;
        this.stretch = { since: null, came: 0, unsure: 0 };
    }

    /** `at`: when the user clicked. */
    order(order, at = this.now()) {
        this.queue.push({ order, at });
        void this.send();
    }

    /** What can go together: pieces of the same kind, or one order. */
    nextPieces() {
        const [first] = this.queue;
        const other = this.queue.findIndex((item, index) => item.order || item.segment || (index && item.apart)
            || Boolean(item.microphone) !== Boolean(first.microphone));
        return this.queue.slice(0, Math.min(other < 0 ? this.queue.length : other, MOST_PIECES));
    }

    /**
     * A click in the program and a sound here are put in order by time, so our clock
     * is compared with its clock. The quicker the answer, the better the comparison.
     */
    compareClocks({ clock }, asked) {
        const now = this.now();
        if (Number.isFinite(clock) && now - asked <= this.roundTrip + 5) {
            this.roundTrip = Math.min(this.roundTrip, now - asked);
            this.shift = clock - (asked + now) / 2;
        }
    }

    async send() {
        if (this.sending) {
            return;
        }
        this.sending = true;
        const { program, queue } = this;
        while (program && this.queue === queue && queue.length) {
            const { order, segment } = queue[0];
            if (segment) {
                // All the sound before it is stored, so its place is known.
                segment.fromServerTime = toTimestamp(this.seconds);
                queue.shift();
                continue;
            }
            const pieces = order ? [] : this.nextPieces();
            let state;
            try {
                const at = Math.max(0, Math.round((order ? queue[0] : pieces.at(-1)).at + this.shift));
                const asked = this.now();
                state = await (order ? program.order(order, at) : program.sound(pieces, at));
                this.compareClocks(state, asked);
            } catch (error) {
                if (this.queue === queue && await this.wait(error)) {
                    continue;
                }
                return;
            }
            if (this.queue !== queue) {
                return;
            }
            queue.splice(0, order ? 1 : pieces.length);
            this.answered();
            if (order?.order === "finish") {
                this.accept();
            }
            this.follow(state);
        }
        if (this.queue === queue) {
            this.sending = false;
        }
    }

    /** The program did not take something. Returns whether to try once more. */
    async wait(error) {
        this.failingSince ??= this.now();
        if (this.now() - this.failingSince >= this.patienceMs) {
            const closed = this.state === "stopping" && !this.queue.length;
            await this.finish(closed ? CLOSED_WHILE_WAITING : error.message);
            return false;
        }
        const { queue } = this;
        this.status = error instanceof Refused ? error.message : NO_ANSWER;
        this.publishState();
        await new Promise((resolve) => { this.schedule(resolve, this.retryMs); });
        return this.queue === queue;
    }

    /** The program took something. If it had not for a while, say that all is well again. */
    answered() {
        if (this.failingSince !== null) {
            this.failingSince = null;
            this.status = { recording: RECORDING, paused: PAUSED, stopping: HANDING_OVER }[this.state] ?? this.status;
            this.publishState();
        }
    }

    /** Do what the answer of the program says: the user may have clicked there. */
    follow(state) {
        const ours = this.queue.some((item) => item.order);
        // Right after the end the program may not have counted it yet.
        this.seconds = Math.max(this.seconds, state.seconds ?? 0);
        switch (state.phase) {
        case "recording":
            this.newestText = state.text;
            if (ours || (this.state !== "recording" && this.state !== "paused")) {
                return;
            }
            if (state.paused !== (this.state === "paused")) {
                if (state.paused) {
                    void this.pause({ told: true });
                } else {
                    void this.resume({ told: true });
                }
            } else if (state.on[1] !== this.microphoneThere && !this.microphoneClicked) {
                this.microphoneThere = state.on[1];
                if (state.on[1] === (this.switching ? this.microphoneWanted : this.microphoneActive)) {
                    return;
                }
                // An answer from the network is not proof enough to open the microphone.
                // The order tells the program that it stays off.
                void this.setMicrophone(state.on[1] && !this.elsewhere, { told: true });
            } else if (state.on[0] !== this.tabOn) {
                this.tabOn = state.on[0];
                this.publishState();
            }
            break;
        case "ending":
            void this.stop();
            break;
        case "working":
            if (this.state !== "stopping") {
                void this.stop();
            } else if (!ours && this.status !== COMPLETE) {
                this.status = COMPLETE;
                this.publishState();
            }
            break;
        case "ready":
            void this.takeFinalText();
            break;
        case "failed":
            void this.finish(state.note || "The program could not make the final text.");
            break;
        default:
            void this.finish("Pikov LiveSTT was started again. What was recorded before is in its library.");
        }
    }

    /** Once a second: a sign of life when there is no sound to send, and the newest text. */
    tick() {
        const { program } = this;
        if (!program) {
            return;
        }
        this.timer = this.schedule(() => this.tick(), this.tickMs);
        if (this.state === "recording") {
            this.soundless += 1;
            if (this.soundless === WORRY) {
                this.status = NO_SOUND;
                this.publishState();
            } else if (this.soundless === PATIENCE) {
                void this.stop();
            } else {
                // Pieces that only came late take the message back.
                const skipped = this.missing() > MISSING;
                if (this.status === (skipped ? RECORDING : SKIPPED)) {
                    this.status = skipped ? SKIPPED : RECORDING;
                    this.publishState();
                }
            }
        }
        // Without sound the program is not told that all is well: it warns as well.
        if (!this.sending && !this.queue.length && (this.state !== "recording" || this.soundless <= WORRY)) {
            this.sending = true;
            void this.signal(program);
        }
        if (this.newestText !== this.shownText) {
            void this.readText(program);
        }
    }

    async signal(program) {
        const { queue } = this;
        let state = null;
        try {
            const asked = this.now();
            state = await program.alive();
            this.compareClocks(state, asked);
        } catch (error) {
            if (this.queue !== queue || !(await this.wait(error))) {
                return;
            }
        }
        if (this.queue !== queue) {
            return;
        }
        this.sending = false;
        if (state) {
            this.answered();
            this.follow(state);
        }
        void this.send();
    }

    async readText(program) {
        if (this.readingText) {
            return;
        }
        this.readingText = true;
        const wanted = this.newestText;
        try {
            const text = await program.text();
            if (this.program === program && this.state !== "idle") {
                this.shownText = wanted;
                this.show(text);
            }
        } catch {
            // The sound comes first; the text is asked for again in a second.
        }
        this.readingText = false;
    }

    /** Take over the whole text of the program, as it is now. */
    show({ ready = false, on = true, turns = [], soon = null, problem = null }) {
        this.live = ready || on || turns.length > 0;
        this.problem = problem || "";
        this.finalized = ready;
        this.archive.replace(turns.map((turn) => ({ ...turn, start: toTimestamp(turn.start), end: toTimestamp(turn.end) })));
        this.bufferTranscription = [soon?.them, soon?.me].filter(Boolean).join(" ");
        this.version += 1;
        this.publish({ type: "transcript", transcript: this.exportSnapshot(), diagnostics: this.diagnostics });
        this.maybeAutosave();
    }

    async takeFinalText() {
        const { program } = this;
        if (!program || this.taking) {
            return;
        }
        this.taking = true;
        try {
            const text = await program.text();
            if (!text.ready) {
                throw new Refused("the file is missing");
            }
            if (this.program === program) {
                this.show(text);
                await this.finish("The final text is ready. The recording is in the library of Pikov LiveSTT.");
            }
        } catch (error) {
            // The next sign of life asks again, but not for ever.
            this.textRefused += 1;
            if (this.textRefused >= 3 && this.program === program) {
                this.reportBackgroundFailure("final text", error);
                await this.finish("The final text could not be read. Look for the recording in the library of Pikov LiveSTT.");
            }
        }
        this.taking = false;
    }

    silenceMicrophone(silent) {
        for (const track of this.microphoneStream?.getAudioTracks?.() || []) {
            track.enabled = !silent;
        }
    }

    /** `told`: it was the program that paused, so it need not hear of it. */
    async pause({ told = false } = {}) {
        if (this.state !== "recording") {
            return false;
        }
        const { input } = this;
        const at = this.now();
        // Nothing of the user's is heard from this instant.
        this.silenceMicrophone(true);
        const flushed = input.run(false);
        // The rest of the sound up to now still belongs to the recording.
        const complete = await flushed;
        if (this.input !== input || this.state !== "recording") {
            return false;
        }
        this.endStretch(at, complete);
        this.setState("paused", PAUSED);
        if (!told) {
            this.order({ order: "pause", on: true }, at);
        }
        return true;
    }

    /** Resume, opening a new segment so the export shows where it restarted. */
    async resume({ title = "", told = false } = {}) {
        if (this.state !== "paused") {
            return false;
        }
        if (!told) {
            this.order({ order: "pause", on: false });
        }
        this.apart = true;
        this.soundless = 0;
        this.openSegment(title);
        this.silenceMicrophone(false);
        this.setState("recording", RECORDING);
        await (this.input && this.beginStretch());
        return true;
    }

    /**
     * Mark the start of a recorded stretch. A line belongs to it by its time in
     * the recording, which stands still during a pause.
     */
    openSegment(title) {
        const onTheWay = this.queue.reduce((sum, { tab }) => sum + (tab?.length ?? 0), 0) / RATE;
        const segment = {
            index: this.segments.length + 1,
            startedAt: new Date().toISOString(),
            title: String(title || ""),
            fromServerTime: toTimestamp(this.seconds + onTheWay),
        };
        this.segments.push(segment);
        if (this.queue.length) {
            this.queue.push({ segment });
        }
    }

    /** Resolves when the program is free for the next recording. The final text comes later. */
    async stop() {
        if (this.state === "idle") {
            await this.letting;
            return;
        }
        if (this.state === "connecting") {
            await this.finish("Transcription stopped.");
            await this.free;
            return;
        }
        if (this.state !== "stopping") {
            const { input, queue } = this;
            const running = this.state === "recording";
            const at = this.now();
            this.endedAt = new Date().toISOString();
            this.setState("stopping", HANDING_OVER);
            const complete = !running || await input.run(false);
            if (this.queue !== queue || this.state !== "stopping") {
                return;
            }
            if (running) {
                this.endStretch(at, complete);
            }
            // Everything is recorded: the tab and the microphone are free again.
            await this.releaseInputs();
            if (this.queue !== queue || this.state !== "stopping") {
                return;
            }
            this.order({ order: "finish", lost: this.lost });
            // The tab can be recorded again.
            this.publishState();
        }
        await this.accepted;
    }

    /** Let go of the tab, the microphone and the audio graph behind them. */
    async releaseInputs() {
        this.closeMicrophone();
        const { stream, input } = this;
        this.stream = null;
        this.input = null;
        stream?.getTracks().forEach((track) => track.stop());
        try {
            await input?.close();
        } catch {
            // Releasing audio output should not prevent the session from ending.
        }
    }

    async finish(status) {
        if (this.state === "idle") {
            return;
        }
        this.cancelSchedule(this.timer);
        this.timer = null;
        this.program = null;
        this.queue = [];
        this.sending = false;
        this.endedAt = this.endedAt || new Date().toISOString();
        const { opening } = this;
        // A recording that the program is just starting has to be called off first.
        this.letting = this.releaseInputs().then(() => Promise.allSettled([opening]));
        this.setState("idle", status);
        this.accept();
        await this.letting;
        this.letting = null;
        await this.onEnded(this.exportSnapshot());
    }

    setState(state, status) {
        this.state = state;
        this.status = status;
        this.publishState();
        this.onState(state);
    }

    publishState() {
        this.publish({ type: "session-state", snapshot: this.snapshot });
    }
}
