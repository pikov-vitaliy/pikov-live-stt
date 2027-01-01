import assert from "node:assert/strict";
import { test } from "node:test";

import { CaptureMeetings } from "../capture-meetings.js";
import { CaptureSession } from "../capture-session.js";

const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const request = (tab) => ({ streamId: `tab-${tab}`, websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: tab, title: `Tab ${tab}`, sessionId: `s${tab}` });
const said = (text, start = "0:00:01", end = "0:00:02") => ({ lines: [{ start, end, speaker: 1, text }] });

/** Real sessions over a fake browser and a fake server. */
function setup({ saved = () => true, openTab = async () => {}, answer = async () => {} } = {}) {
  const published = [], notified = [], sockets = [], recorders = [], files = {}, tabs = {};
  let handle = null;
  const meetings = new CaptureMeetings({
    createSession: (hooks) => new CaptureSession({
      createCapturedStream: async (id) => {
        await openTab(id);
        tabs[id] = "captured";
        return { getTracks: () => [{ stop() { tabs[id] = "free"; } }] };
      },
      createAudioOutput: async () => ({ close: async () => {} }),
      createRecorder: () => {
        const recorder = { start() {}, stop() { this.stopped = true; queueMicrotask(() => this.onstop?.()); } };
        recorders.push(recorder);
        return recorder;
      },
      createWebSocket: () => {
        const socket = {
          readyState: 1,
          sent: [],
          send(data) { this.sent.push(data.size); },
          close() { this.readyState = 3; },
          message(data) { this.onmessage?.({ data: JSON.stringify(data) }); },
        };
        sockets.push(socket);
        return socket;
      },
      ...hooks,
    }),
    createWriter: () => ({
      handle: null,
      lastError: null,
      async attach() {
        this.handle = handle && Object.assign(new String(handle), { isSameEntry: async (other) => String(other) === handle });
        return Boolean(handle);
      },
      detach() { this.handle = null; },
      get isAttached() { return Boolean(this.handle); },
      async flush(text) {
        if (text === this.lastWritten) return false;
        files[this.handle] = this.lastWritten = text;
        return true;
      },
    }),
    forgetHandle: async () => { handle = null; },
    format: (transcript) => transcript.lines.map(({ text }) => text).join(" "),
    publish: (update) => published.push(update),
    notify: async (message) => { notified.push(message); await answer(message); return saved(message) === "lost" ? { error: "no receiver" } : { saved: saved(message) }; },
  });
  return {
    meetings, published, notified, sockets, recorders, files, tabs,
    choose: async (name, ...id) => { handle = name; await meetings.attachFile(...id); },
    types: () => notified.map(({ type }) => type).filter((type) => type !== "autosave"),
    begin: async (tab) => {
      await meetings.start(request(tab));
      sockets.at(-1).message({ type: "config", useAudioWorklet: false });
    },
  };
}

test("a meeting left for another tab still gets its last words, in its own file", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("first.md");
  room.sockets[0].message(said("Hello"));
  await room.begin(2);
  await settle();
  assert.ok(room.published.some(({ type }) => type === "file-released"), "the panel lets go of the first file");
  await room.meetings.attachFile();
  assert.equal(room.meetings.current.file.attached, false, "the new meeting does not inherit it");
  await room.choose("second.md");

  assert.equal(room.recorders[0].stopped, true);
  assert.equal(room.sockets[0].sent.at(-1), 0, "the server is told that no more audio follows");
  assert.equal(room.sockets[0].readyState, 1, "its connection stays open for the rest");
  assert.deepEqual(room.tabs, { "tab-1": "free", "tab-2": "captured" });
  assert.equal(room.meetings.current.session.snapshot.transcript.sessionId, "s2");

  const shown = room.published.length;
  room.sockets[0].message(said("Hello and goodbye"));
  assert.equal(room.published.length, shown, "the panel shows the new meeting only");
  room.sockets[1].message(said("Second"));
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();

  const finished = room.notified.find(({ type }) => type === "meeting-finished").completedTranscript;
  assert.deepEqual([finished.sessionId, finished.finalized, finished.lines[0].text], ["s1", true, "Hello and goodbye"]);
  assert.equal(room.files["first.md"], "Hello and goodbye");
  assert.equal(room.meetings.current.session.state, "recording");
  assert.equal(room.meetings.current.file.attached, true, "the new meeting keeps its own file");
  assert.ok(!room.types().includes("close-offscreen"));

  void room.meetings.current.session.stop();
  await settle();
  room.sockets[1].message({ type: "ready_to_stop" });
  await settle();
  assert.equal(room.files["second.md"], "Second");
  assert.equal(room.files["first.md"], "Hello and goodbye");
  assert.deepEqual(room.types().slice(-2), ["session-ended", "close-offscreen"]);
  assert.equal(room.meetings.current.writer.isAttached, false, "a finished meeting holds no file");
});

test("the document stays open until the earlier meeting is complete too", async () => {
  for (const saved of [true, false, "lost"]) {
    const room = setup({ saved: ({ completedTranscript }) => (completedTranscript?.sessionId === "s1" ? saved : true) });
    await room.begin(1);
    room.sockets[0].message(said("One"));
    await room.begin(2);
    room.sockets[1].message(said("Two"));
    await settle();
    void room.meetings.current.session.stop();
    await settle();
    room.sockets[1].message({ type: "ready_to_stop" });
    await settle();
    assert.equal(room.types().at(-1), "session-ended");
    room.sockets[0].message({ type: "ready_to_stop" });
    await settle();
    assert.equal(room.types().includes("close-offscreen"), saved === true, "a transcript that was not stored must not be thrown away");
    assert.deepEqual([...room.meetings.unsaved.keys()], saved === true ? [] : ["s1"]);
  }
});

test("a transcript that could not be stored is tried again before the document closes", async () => {
  let full = true;
  const room = setup({ saved: ({ completedTranscript }) => !(full && completedTranscript?.sessionId === "s1") });
  await room.begin(1);
  room.sockets[0].message(said("One"));
  await room.begin(2);
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();
  assert.deepEqual([...room.meetings.unsaved.keys()], ["s1"]);
  full = false;
  void room.meetings.current.session.stop();
  await settle();
  room.sockets[1].message({ type: "ready_to_stop" });
  await settle();
  assert.deepEqual(room.types().slice(-3), ["session-ended", "meeting-finished", "close-offscreen"]);
  assert.equal(room.meetings.unsaved.size, 0);
});

test("the end of a recording is told again with its tab when the first message was lost", async () => {
  for (const text of ["One", ""]) {
    let tries = 0;
    const room = setup({ saved: ({ type }) => (type === "session-ended" && tries++ === 0 ? "lost" : true) });
    await room.begin(1);
    if (text) room.sockets[0].message(said(text));
    room.sockets[0].message({ type: "ready_to_stop" });
    await settle();
    assert.deepEqual(room.types().slice(-3), ["session-ended", "session-ended", "close-offscreen"]);
    assert.equal(room.notified.at(-2).sourceTabId, 1);
  }
});

test("a recording without words does not hold the document when storage is full", async () => {
  const room = setup({ saved: () => false });
  await room.begin(1);
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();
  assert.deepEqual(room.types().slice(-2), ["session-ended", "close-offscreen"]);
});

test("a meeting stored late does not take the place of the latest one", async () => {
  let full = true;
  const room = setup({ saved: () => !full });
  for (const tab of [1, 2]) {
    await room.begin(tab);
    room.sockets.at(-1).message(said(`Text ${tab}`));
    full = tab === 1;
    room.sockets.at(-1).message({ type: "ready_to_stop" });
    await settle();
  }
  assert.deepEqual(room.types().slice(-3), ["session-ended", "meeting-finished", "close-offscreen"]);
  assert.equal(room.notified.at(-2).completedTranscript.sessionId, "s1");
});

test("a file chosen for a reopened transcript is left to the panel", async () => {
  const room = setup();
  await room.begin(1);
  room.sockets[0].message(said("Shown elsewhere"));
  await settle();
  await room.choose("older.md", "an older one");
  assert.equal(room.meetings.current.writer.isAttached, false);
  assert.deepEqual(room.files, {});
  assert.deepEqual(room.meetings.earlier, { unsaved: [], finishing: [] });
  await room.begin(2);
  assert.deepEqual(room.meetings.earlier.finishing, ["s1"]);
});

test("two meetings that end together still close the document", async () => {
  let release;
  const room = setup({ answer: ({ type }) => (type === "session-ended" ? new Promise((resolve) => { release = resolve; }) : undefined) });
  await room.begin(1);
  await room.begin(2);
  void room.meetings.current.session.stop();
  await settle();
  room.sockets[1].message({ type: "ready_to_stop" });
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();
  release();
  await settle();
  assert.equal(room.types().at(-1), "close-offscreen");
});

test("a file chosen after a meeting ended is not handed to the next one", async () => {
  const room = setup();
  await room.begin(1);
  await room.begin(2);
  room.sockets[1].message(said("Two"));
  void room.meetings.current.session.stop();
  await settle();
  room.sockets[1].message({ type: "ready_to_stop" });
  await settle();
  await room.choose("two.md");
  await room.begin(3);
  room.sockets[2].message(said("Three"));
  await settle();
  assert.equal(room.files["two.md"], "Two");
  assert.equal(room.meetings.current.file.attached, false);
});

test("a file replaced by the new meeting is not written by the earlier one again", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("same.md");
  room.sockets[0].message(said("One"));
  await room.begin(2);
  room.sockets[1].message(said("Two"));
  let release;
  room.meetings.finishing.values().next().value.writer.queue = new Promise((resolve) => { release = resolve; });
  const choosing = room.choose("same.md");
  await settle();
  room.files["same.md"] = "One";
  release();
  await choosing;
  assert.equal(room.files["same.md"], "Two", "a write on its way must not land last");
  room.sockets[0].message(said("One and its end"));
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();
  assert.equal(room.files["same.md"], "Two");
});

test("the document waits for a transcript that is still being written", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("slow.md");
  room.sockets[0].message(said("One"));
  await settle();
  let release;
  room.meetings.current.writer.flush = () => new Promise((resolve) => { release = () => resolve(true); });
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();
  await room.begin(2);
  room.sockets[1].message({ type: "ready_to_stop" });
  await settle();
  assert.ok(!room.types().includes("close-offscreen"));
  release();
  await settle();
  assert.deepEqual(room.types().slice(-2), ["meeting-finished", "close-offscreen"]);
});

test("words the server had not confirmed are kept when the connection breaks", async () => {
  const room = setup();
  await room.begin(1);
  await room.begin(2);
  room.sockets[0].message({ lines: [], buffer_transcription: "nearly said" });
  room.sockets[0].onclose();
  await settle();
  const message = room.notified.find(({ type }) => type === "meeting-finished");
  assert.equal(message.completedTranscript.bufferTranscription, "nearly said");
  assert.equal(message.completedTranscript.finalized, false);
});

test("the text so far is stored at once when the user moves on", async () => {
  const room = setup();
  await room.begin(1);
  room.sockets[0].message(said("Hello"));
  const moving = room.meetings.start(request(2));
  assert.equal(room.types().at(-1), "transcript-preempted");
  assert.equal(room.notified.at(-1).completedTranscript.lines[0].text, "Hello");
  await moving;
});

test("a tab that is still opening is let go when the user moves on", async () => {
  let open;
  const room = setup({ openTab: (id) => (id === "tab-1" ? new Promise((resolve) => { open = resolve; }) : undefined) });
  const first = room.meetings.start(request(1));
  await room.begin(2);
  open();
  await first;
  await settle();
  assert.equal(room.tabs["tab-1"], "free");
  assert.equal(room.sockets.length, 1, "nothing connects for the abandoned tab");
  assert.equal(room.meetings.current.session.state, "recording");
  assert.ok(!room.types().includes("close-offscreen"));
});

test("a failed write is reported once and names the earlier meeting", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("first.md");
  const earlier = room.meetings.current;
  earlier.writer.flush = async () => false;
  earlier.writer.lastError = "disk full";
  room.sockets[0].message(said("Hello"));
  await settle();
  const reports = () => room.published.filter((update) => update.status?.error || update.type === "background-failure");
  assert.deepEqual(reports().map(({ type }) => type), ["file-status"]);
  await room.begin(2);
  earlier.writer.lastError = "disk gone";
  room.sockets[0].message({ type: "ready_to_stop" });
  await settle();
  assert.deepEqual(reports().slice(1), [{ type: "background-failure", what: "live file", error: "Tab 1: disk gone" }]);
});
