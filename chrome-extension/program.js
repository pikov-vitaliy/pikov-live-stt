// Copyright 2026 Vitaly Pikov. SPDX-License-Identifier: Apache-2.0.

/** Where Pikov LiveSTT listens for this extension. The same number stands in its settings. */
export const DEFAULT_ADDRESS = "http://127.0.0.1:47610";
/** Grows together with the one in the program when the two would not understand each other. */
export const PROTOCOL = 1;

const ANSWER_TIMEOUT_MS = 10_000;
const NOT_RUNNING = "Pikov LiveSTT does not answer. Start the program and click the extension icon again.";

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
        const answer = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
        if (!response.ok) {
            throw new Refused(answer.error || `HTTP ${response.status}`);
        }
        return answer;
    }

    async start({ title, microphone }) {
        const { protocol } = await this.ask("/hello");
        if (protocol !== PROTOCOL) {
            throw new Refused(protocol > PROTOCOL
                ? "This extension is older than the program. Press the round arrow on its card on chrome://extensions."
                : "This program is older than the extension. Update Pikov LiveSTT.");
        }
        const state = await this.ask("/start", JSON.stringify({ title, system: true, microphone }));
        this.key = state.key;
        return state;
    }

    /** `pieces` follow one another; all of them have a microphone, or none has. */
    sound(pieces) {
        const { from, microphone } = pieces[0];
        const samples = [...pieces.map((piece) => piece.tab), ...(microphone ? pieces.map((piece) => piece.microphone) : [])];
        return this.ask("/sound", new Blob(samples), { "X-From": String(from), ...(microphone ? { "X-Microphone": "1" } : {}) });
    }

    order(order) {
        return this.ask("/order", JSON.stringify(order));
    }

    alive() {
        return this.ask("/alive");
    }

    text() {
        return this.ask("/text");
    }
}
