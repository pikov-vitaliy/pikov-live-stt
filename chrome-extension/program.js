// Copyright 2026 Vitaly Pikov. SPDX-License-Identifier: Apache-2.0.

/** Where Pikov LiveSTT listens for this extension. The same number stands in its settings. */
export const DEFAULT_ADDRESS = "http://127.0.0.1:47610";
/** Grows together with the one in the program when the two would not understand each other. */
export const PROTOCOL = 1;

const ANSWER_TIMEOUT_MS = 10_000;
const NOT_RUNNING = "Pikov LiveSTT does not answer. Start the program and try again.";

/** What the program answered: it is there, but it said no. */
export class Refused extends Error {}

export function programAddress(value) {
    let parsed = null;
    try {
        parsed = new URL(String(value).trim());
    } catch {
        // Told below.
    }
    if (parsed?.protocol !== "http:" || parsed.username || parsed.pathname !== "/" || parsed.search || parsed.hash) {
        throw new Error("Enter an address such as http://127.0.0.1:47610.");
    }
    return parsed.origin;
}

/** Another computer wants the key and a permission of its own in Chrome. */
export function isElsewhere(address) {
    return !["127.0.0.1", "localhost"].includes(new URL(address).hostname);
}

/** One recording in the program. */
export class Program {
    constructor({ address = DEFAULT_ADDRESS, access = "", fetch = (...request) => globalThis.fetch(...request) } = {}) {
        this.address = programAddress(address);
        this.access = access;
        this.fetch = fetch;
        this.key = "";
    }

    async ask(path, body = "{}", headers = {}) {
        let response;
        try {
            response = await this.fetch(this.address + path, {
                method: "POST",
                body,
                headers: { "X-Key": this.key, ...(this.access ? { "X-Access": this.access } : {}), ...headers },
                cache: "no-store",
                signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
            });
        } catch {
            throw new Error(NOT_RUNNING);
        }
        // A broken answer says nothing about the sound, so it must not count as "stored".
        const answer = await response.json().catch(() => null);
        if (!response.ok) {
            throw new Refused(answer?.error || `HTTP ${response.status}`);
        }
        if (!answer || typeof answer !== "object") {
            throw new Error(NOT_RUNNING);
        }
        return answer;
    }

    /** Where the recording is now. */
    async askState(...request) {
        const state = await this.ask(...request);
        const { phase, on, paused, seconds, clock } = state;
        const complete = phase === "recording"
            ? Array.isArray(on) && on.length === 2 && [...on, paused].every((value) => typeof value === "boolean")
                && Number.isFinite(seconds) && seconds >= 0 && Number.isFinite(clock)
            : ["ending", "working", "ready", "failed", "gone"].includes(phase);
        if (!complete) {
            throw new Error(NOT_RUNNING);
        }
        return state;
    }

    /** Is the right program there, and does it take the key? Returns its version. */
    async hello() {
        const { protocol, version } = await this.ask("/hello");
        if (protocol !== PROTOCOL) {
            throw new Refused(protocol > PROTOCOL
                ? "This extension is older than the program. Press the round arrow on its card on chrome://extensions."
                : "This program is older than the extension. Update Pikov LiveSTT.");
        }
        return String(version ?? "");
    }

    /** `asking` is called right before the question that the clock in the answer belongs to. */
    async start({ title, microphone }, asking = () => {}) {
        await this.hello();
        asking();
        const state = await this.askState("/start", JSON.stringify({ title, system: true, microphone }));
        if (!state.key) {
            throw new Error(NOT_RUNNING);
        }
        this.key = state.key;
        return state;
    }

    /**
     * `pieces` follow one another; all of them have a microphone, or none has.
     * `at` is when the end of the last one was heard, on the clock of the program:
     * what the user has switched there since does not concern it.
     */
    sound(pieces, at) {
        const { from, microphone } = pieces[0];
        const samples = [...pieces.map((piece) => piece.tab), ...(microphone ? pieces.map((piece) => piece.microphone) : [])];
        return this.askState("/sound", new Blob(samples), { "X-From": String(from), "X-At": String(at), ...(microphone ? { "X-Microphone": "1" } : {}) });
    }

    order(order, at) {
        return this.askState("/order", JSON.stringify(order), { "X-At": String(at) });
    }

    alive() {
        return this.askState("/alive");
    }

    async text() {
        const text = await this.ask("/text");
        const whole = (turn) => typeof turn?.text === "string" && Number.isFinite(turn.start) && Number.isFinite(turn.end);
        if (!Array.isArray(text.turns) || !text.turns.every(whole)) {
            throw new Error(NOT_RUNNING);
        }
        return { ...text, ready: text.ready === true };
    }
}
