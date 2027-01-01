// Copyright 2026 Vitaly Pikov. SPDX-License-Identifier: Apache-2.0.

/** A quarter of a second at 16 kHz. */
const PIECE = 4000;

/**
 * Cuts the tab (input 0) and the microphone (input 1) into pieces of 16-bit
 * sound. Both cover the same moments, so the program can keep them in step.
 */
class Sound extends AudioWorkletProcessor {
    constructor() {
        super();
        this.on = false;
        this.clear();
        this.port.onmessage = ({ data }) => {
            // What was heard up to this moment goes first, then the answer.
            this.send();
            this.on = data.on ?? this.on;
            this.port.postMessage({ answer: data.number });
        };
    }

    clear() {
        this.sides = [new Int16Array(PIECE), new Int16Array(PIECE)];
        this.length = 0;
    }

    send() {
        if (this.length) {
            const [tab, microphone] = this.sides.map((side) => side.slice(0, this.length));
            this.port.postMessage({ tab, microphone }, [tab.buffer, microphone.buffer]);
            this.clear();
        }
    }

    process(inputs, [[output]]) {
        if (this.on) {
            for (let i = 0; i < output.length; i += 1) {
                for (let side = 0; side < 2; side += 1) {
                    const sample = inputs[side]?.[0]?.[i] ?? 0;
                    this.sides[side][this.length] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
                }
                this.length += 1;
                if (this.length === PIECE) {
                    this.send();
                }
            }
        }
        return true;
    }
}

registerProcessor("sound", Sound);
