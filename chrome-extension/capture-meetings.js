/**
 * One recording at a time, and every meeting to its own end.
 *
 * Starting on another tab stops the meeting that was running, but the server
 * may still be working through its last words. That meeting keeps its own
 * session and its own file until they arrive, while the new one records.
 */
export class CaptureMeetings {
    constructor({ createSession, createWriter, forgetHandle, format, publish, notify }) {
        this.createSession = createSession;
        this.createWriter = createWriter;
        this.forgetHandle = forgetHandle;
        this.format = format;
        this.publish = publish;
        this.notify = notify;
        /** Meetings the user has left that still wait for their last words. */
        this.finishing = new Set();
        /** Set once a transcript could not be stored: this copy is the last one. */
        this.unsaved = false;
        this.current = this.open();
    }

    open() {
        const meeting = { writer: this.createWriter(), file: { attached: false, error: null } };
        meeting.session = this.createSession({
            publish: (update) => {
                // The panel shows the current meeting, and failures of any.
                if (meeting === this.current || update.type === "background-failure") {
                    this.publish(update);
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
        const previous = this.current;
        if (previous.session.state !== "idle") {
            this.finishing.add(previous);
            this.current = this.open();
            // Its file stays with it. The next meeting starts without one.
            void this.forget();
            const transcript = previous.session.exportSnapshot();
            if (transcript.lines.length || transcript.bufferTranscription) {
                void this.notify({ type: "transcript-preempted", completedTranscript: transcript });
            }
            void previous.session.stop();
        }
        return this.current.session.start(request);
    }

    async ended(meeting, transcript) {
        // Last write first, then release the file: it belongs to this meeting
        // and must not be inherited, and rewritten, by the next one.
        await this.write(meeting, transcript);
        meeting.writer.detach();

        if (meeting === this.current) {
            meeting.file = { attached: false, error: null };
            await this.forget();
            const answer = await this.notify({
                type: "session-ended",
                completedTranscript: transcript,
                keepOffscreen: this.finishing.size > 0,
            });
            this.unsaved ||= answer?.saved === false;
            return;
        }

        if (transcript.lines.length) {
            const answer = await this.notify({ type: "meeting-finished", completedTranscript: transcript });
            this.unsaved ||= answer?.saved === false;
        }
        this.finishing.delete(meeting);
        if (!this.finishing.size && !this.unsaved && this.current.session.state === "idle") {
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

    async attachFile() {
        const meeting = this.current;
        try {
            const attached = await meeting.writer.attach();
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
            this.publish({ type: "background-failure", what: "live file", error: meeting.file.error });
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
