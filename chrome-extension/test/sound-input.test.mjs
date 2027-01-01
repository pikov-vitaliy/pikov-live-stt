import assert from "node:assert/strict";
import { test } from "node:test";

import { createSoundInput } from "../sound-input.js";

test("the recording does not depend on the speakers, which only play the tab", async () => {
  const contexts = [];
  class AudioContext {
    constructor(options) {
      Object.assign(this, { options, state: "running", destination: { of: this }, links: [], audioWorklet: { addModule: async () => {} } });
      contexts.push(this);
    }

    createMediaStreamSource(stream) { return { connect: (to) => this.links.push([stream, to]), disconnect() {} }; }

    async close() { this.state = "closed"; }
  }
  class AudioWorkletNode { port = { postMessage() {} }; connect() {} }
  Object.assign(globalThis, { AudioContext, AudioWorkletNode });
  try {
    const input = await createSoundInput("tab", () => {});
    const [playing, heard] = contexts;
    assert.deepEqual(playing.links, [["tab", playing.destination]], "the user still hears the tab");
    assert.deepEqual(heard.options, { sampleRate: 16_000, latencyHint: 0.1, sinkId: { type: "none" } });
    input.setMicrophone("microphone");
    assert.deepEqual(playing.links.length, 1, "and never their own microphone");
    await input.close();
    assert.deepEqual(contexts.map(({ state }) => state), ["closed", "closed"]);
  } finally {
    delete globalThis.AudioContext;
    delete globalThis.AudioWorkletNode;
  }
});
