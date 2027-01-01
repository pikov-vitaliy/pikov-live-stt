/** The program as the extension sees it: what it was told, and what it answers. */
export class FakeProgram {
  constructor() {
    this.calls = [];
    this.error = null;
    this.said = { on: true, turns: [], soon: {}, problem: null };
    this.now = null;
  }

  answer(call, state) {
    if (this.error) throw this.error;
    this.calls.push(call);
    return structuredClone(state ?? this.now);
  }

  async start(request) {
    this.now = { phase: "recording", seconds: 0, paused: false, on: [true, request.microphone], text: 0, clock: 5000 };
    return this.answer(["start", request]);
  }

  async sound(pieces, at) {
    this.at = at;
    const answer = this.answer(["sound", pieces[0].from, pieces.reduce((sum, { tab }) => sum + tab.length, 0), Boolean(pieces[0].microphone)]);
    return answer;
  }

  async order(order, at) {
    this.orderedAt = at;
    const answer = this.answer(["order", order], null);
    if (order.order === "pause") this.now.paused = order.on;
    if (order.order === "microphone") this.now.on[1] = order.on;
    if (order.order === "finish") this.now = { phase: "working" };
    return answer.phase === "recording" ? structuredClone(this.now) : answer;
  }

  async alive() {
    return this.answer(["alive"]);
  }

  async text() {
    return this.answer(["text"], this.said);
  }

  /** What was said so far. */
  say(turns, soon = {}) {
    this.said = { ...this.said, turns, soon };
    if (this.now.phase === "recording") this.now.text += 1;
  }

  /** The final text. */
  ready(turns = this.said.turns) {
    this.said = { ready: true, turns };
    this.now = { phase: "ready" };
  }

  get orders() {
    return this.calls.filter(([kind]) => kind === "order").map(([, order]) => order);
  }
}

export const turn = (text, start = 1, end = 2, speaker = "1") => ({ speaker, start, end, text });

export const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Timers that go off when the test says so. */
export function clock() {
  let waiting = [];
  return {
    schedule: (callback) => { waiting.push(callback); return callback; },
    cancelSchedule: (callback) => { waiting = waiting.filter((other) => other !== callback); },
    /** A second passes. */
    beat: async () => {
      const due = waiting;
      waiting = [];
      due.forEach((callback) => callback());
      await settle();
    },
  };
}

/** A track, a stream and the sound of a tab, without a browser. */
export function fakeBrowser() {
  const track = (name) => {
    const made = { name, enabled: true, stopped: 0, stop() { this.stopped += 1; }, addEventListener(_, ended) { this.ended = ended; } };
    made.stream = { getTracks: () => [made], getAudioTracks: () => [made] };
    return made;
  };
  const browser = { tab: track("tab"), microphone: track("microphone"), input: null };
  browser.createSoundInput = async (_, onSound) => {
    browser.input = {
      on: false,
      closed: 0,
      microphone: null,
      /** What the browser has not handed over when it is switched off. */
      rest: 0,
      complete: true,
      play(length, level = 1000) {
        onSound({ tab: new Int16Array(length).fill(level), microphone: new Int16Array(length).fill(1) });
      },
      async run(on) {
        if (this.rest) this.play(this.rest);
        this.rest = 0;
        this.on = on;
        return this.complete;
      },
      async flush() {
        if (this.rest) this.play(this.rest);
        this.rest = 0;
        return this.complete;
      },
      setMicrophone(stream) { this.microphone = stream; },
      async close() { this.closed += 1; },
    };
    return browser.input;
  };
  return browser;
}
