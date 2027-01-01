import assert from "node:assert/strict";
import { test } from "node:test";

import { CaptureMeetings } from "../capture-meetings.js";
import { CaptureSession } from "../capture-session.js";

const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const request = (tab) => ({ streamId: `tab-${tab}`, websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: tab, title: `Tab ${tab}`, sessionId: `s${tab}` });
const said = (text, start = "0:00:01", end = "0:00:02") => ({ lines: [{ start, end, speaker: 1, text }] });

/** Real sessions over a fake browser and a fake server. */
function setup({ saved = true, openTab = async () => {} } = {}) {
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
      async attach() { this.handle = handle; return Boolean(handle); },
      detach() { this.handle = null; },
      get isAttached() { return Boolean(this.handle); },
      async flush(text) { files[this.handle] = text; return true; },
    }),
    forgetHandle: async () => { handle = null; },
    format: (transcript) => transcript.lines.map(({ text }) => text).join(" "),
    publish: (update) => published.push(update),
    notify: async (message) => { notified.push(message); return { saved }; },
  });
  return {
    meetings, published, notified, sockets, recorders, files, tabs,
    choose: async (name) => { handle = name; await meetings.attachFile(); },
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
  assert.equal(room.notified.at(-1).type, "session-ended");
  assert.equal(room.notified.at(-1).keepOffscreen, false);
  assert.equal(room.meetings.current.writer.isAttached, false, "a finished meeting holds no file");
});

test("the document stays open until the earlier meeting is complete too", async () => {
  for (const saved of [true, false]) {
    const room = setup({ saved });
    await room.begin(1);
    room.sockets[0].message(said("One"));
    await room.begin(2);
    room.sockets[1].message(said("Two"));
    await settle();
    void room.meetings.current.session.stop();
    await settle();
    room.sockets[1].message({ type: "ready_to_stop" });
    await settle();
    assert.equal(room.notified.at(-1).type, "session-ended");
    assert.equal(room.notified.at(-1).keepOffscreen, true);
    room.sockets[0].message({ type: "ready_to_stop" });
    await settle();
    assert.equal(room.types().includes("close-offscreen"), saved, "a transcript that was not stored must not be thrown away");
  }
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

test("a failed write is reported once and names the earlier meeting's file", async () => {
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
  assert.deepEqual(reports().slice(1), [{ type: "background-failure", what: "live file", error: "disk gone" }]);
});
