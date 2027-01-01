const hasText = (transcript) => Boolean(transcript.lines.length || transcript.bufferTranscription);

/**
 * One recording at a time, and every meeting to its own end.
 *
 * Starting on another tab stops the meeting that was running, but the program
 * still has to make its final text. That meeting keeps its own session and its
 * own file until the text is there, while the new one records.
 */
export class CaptureMeetings {
    constructor({ createSession, createWriter, forgetHandle, format, publish, notify }) {
        this.createSession = createSession;
        this.createWriter = createWriter;
        this.forgetHandle = forgetHandle;
        this.format = format;
        this.publish = publish;
        this.notify = notify;
        /** Meetings the user has left that still wait for their final text. */
        this.finishing = new Set();
        /** Messages whose transcript could not be stored, by session: the last copies. */
        this.unsaved = new Map();
        /** One start after another: the program makes one recording at a time. */
        this.turn = Promise.resolve();
        this.current = this.open();
    }

    open() {
        const meeting = { used: false, title: "", writer: this.createWriter(), file: { attached: false, error: null } };
        meeting.session = this.createSession({
            publish: (update) => {
                // The panel shows the current meeting, and failures of any.
                if (meeting === this.current || update.type === "background-failure") {
                    this.publish(update);
                }
            },
            onState: (state) => {
                if (meeting === this.current) {
                    void this.notify({ type: "capture-state", state, tabId: meeting.tabId });
                }
            },
            onEnded: (transcript) => this.ended(meeting, transcript),
            onAutosave: async (transcript) => {
                await this.notify({ type: "autosave", snapshot: transcript });
                await this.write(meeting, transcript);
            },
        });
        return meeting;
    }

    start(request) {
        const started = this.turn.then(() => this.begin(request));
        this.turn = started.catch(() => {});
        return started;
    }

    async begin(request) {
        const previous = this.current;
        if (previous.used) {
            this.current = this.open();
            // Its file stays with it. The next meeting starts without one.
            void this.forget();
        }
        if (previous.session.state !== "idle") {
            this.finishing.add(previous);
            const transcript = previous.session.exportSnapshot();
            if (hasText(transcript)) {
                void this.notify({ type: "transcript-preempted", completedTranscript: transcript });
            }
        }
        Object.assign(this.current, { used: true, title: request.title || "", tabId: request.sourceTabId });
        // The program is free again once it has all the sound of the previous meeting.
        await previous.session.stop();
        await this.current.session.start(request);
    }

    async ended(meeting, transcript) {
        this.finishing.add(meeting);
        // Last write first, then release the file: it belongs to this meeting
        // and must not be inherited, and rewritten, by the next one.
        await this.write(meeting, transcript);
        meeting.writer.detach();

        if (meeting === this.current) {
            meeting.file = { attached: false, error: null };
            await this.forget();
            await this.save({
                type: "session-ended",
                completedTranscript: transcript,
                sourceTabId: meeting.tabId,
                // closeWhenDone asks for that once every meeting is complete.
                keepOffscreen: true,
            });
        } else if (hasText(transcript)) {
            await this.save({ type: "meeting-finished", completedTranscript: transcript });
        }
        this.finishing.delete(meeting);
        await this.closeWhenDone();
    }

    async save(message) {
        const transcript = message.completedTranscript;
        const answer = await this.notify(message);
        // Without an answer the message itself may be lost. With one, only a
        // text that was not stored is worth keeping.
        if (answer?.saved === true || (answer?.saved === false && !hasText(transcript))) {
            this.unsaved.delete(transcript.sessionId);
        } else {
            this.unsaved.set(transcript.sessionId, message);
        }
    }

    async closeWhenDone() {
        const busy = () => this.finishing.size > 0 || this.current.session.state !== "idle";
        if (busy()) {
            return;
        }
        for (const [id, message] of [...this.unsaved]) {
            if (id === this.current.session.sessionId) {
                await this.save(message);
            } else if (hasText(message.completedTranscript)) {
                // A later meeting is the latest one by now.
                await this.save({ type: "meeting-finished", completedTranscript: message.completedTranscript });
            } else {
                this.unsaved.delete(id);
            }
        }
        if (!this.unsaved.size && !busy()) {
            await this.notify({ type: "close-offscreen" });
        }
    }

    /** Write the live file, if the meeting has one. Never rejects. */
    async write(meeting, transcript) {
        if (!meeting.writer.isAttached || !transcript) {
            return;
        }
        let error = null;
        try {
            const written = await meeting.writer.flush(this.format(transcript));
            error = written ? null : meeting.writer.lastError;
        } catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
        }
        if (error && error !== meeting.file.error) {
            meeting.file = { attached: meeting.writer.isAttached, error };
            this.publishFile(meeting);
        }
    }

    /** What the panel needs to know besides the current recording. */
    get earlier() {
        return {
            unsaved: [...this.unsaved.values()].map(({ completedTranscript }) => completedTranscript).filter(hasText),
            finishing: [...this.finishing].map(({ session }) => session.sessionId),
        };
    }

    /** `sessionId` is the meeting on the panel, which may be a reopened one. */
    async attachFile(sessionId = this.current.session.sessionId) {
        const meeting = this.current;
        if (sessionId !== meeting.session.sessionId) {
            return; // The panel has written that meeting itself, and it is over.
        }
        try {
            const attached = await meeting.writer.attach();
            for (const earlier of attached ? this.finishing : []) {
                if (earlier !== meeting && earlier.writer.isAttached && await meeting.writer.handle.isSameEntry?.(earlier.writer.handle)) {
                    earlier.writer.detach(); // The user has just replaced that file.
                    await earlier.writer.queue;
                    meeting.writer.lastWritten = null; // Write again over what was on its way.
                }
            }
            meeting.file = { attached, error: attached ? null : "No file is chosen for live saving." };
        } catch (error) {
            // The File System Access API is a web API rather than an extension
            // API, but offscreen documents are a restricted context; if it is
            // unavailable here the side panel takes the writing over while it
            // is open.
            meeting.file = { attached: false, error: error instanceof Error ? error.message : String(error) };
        }
        this.publishFile(meeting);
        if (meeting.file.attached) {
            await this.write(meeting, meeting.session.exportSnapshot());
        }
    }

    async detachFile() {
        this.current.writer.detach();
        this.current.file = { attached: false, error: null };
        await this.forget();
    }

    publishFile(meeting) {
        if (meeting === this.current) {
            this.publish({ type: "file-status", status: { ...meeting.file } });
        } else if (meeting.file.error) {
            this.publish({ type: "background-failure", what: "live file", error: `${meeting.title || "untitled meeting"}: ${meeting.file.error}` });
        }
    }

    /** Drop the stored handle and have the panel drop its copy. */
    async forget() {
        // Told explicitly rather than inferred from `attached: false`, which
        // also means "attaching failed, you write it". The panel must drop its
        // own copy of the handle here, or the next capture rewrites this file.
        this.publish({ type: "file-status", status: { attached: false, error: null } });
        this.publish({ type: "file-released" });
        try {
            await this.forgetHandle();
        } catch {
            // Nothing stored, or storage unavailable. Either way we are detached.
        }
    }
}
