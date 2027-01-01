import assert from "node:assert/strict";
import { test } from "node:test";

import { CaptureMeetings } from "../capture-meetings.js";
import { CaptureSession } from "../capture-session.js";
import { clock, FakeProgram, fakeBrowser, settle, turn } from "./fake-program.mjs";

const request = (tab) => ({ streamId: `tab-${tab}`, address: "http://127.0.0.1:47610", sourceTabId: tab, title: `Tab ${tab}`, sessionId: `s${tab}` });

/** Real sessions over a fake browser and a fake program. */
function setup({ saved = () => true, openTab = async () => {}, answer = async () => {} } = {}) {
  const published = [], notified = [], programs = [], files = {}, tabs = {}, time = clock();
  let handle = null;
  const meetings = new CaptureMeetings({
    createSession: (hooks) => new CaptureSession({
      createCapturedStream: async (id) => {
        await openTab(id);
        tabs[id] = "captured";
        return { getTracks: () => [{ stop() { tabs[id] = "free"; } }] };
      },
      createSoundInput: fakeBrowser().createSoundInput,
      createProgram: () => { programs.push(new FakeProgram()); return programs.at(-1); },
      ...time,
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
    meetings, published, notified, programs, files, tabs, beat: time.beat,
    choose: async (name, ...id) => { handle = name; await meetings.attachFile(...id); },
    types: () => notified.map(({ type }) => type).filter((type) => type !== "autosave" && type !== "capture-state"),
    begin: async (tab) => { await meetings.start(request(tab)); },
    say: async (index, ...text) => { programs[index].say(...text); await time.beat(); await time.beat(); },
    ready: async (index, turns) => { programs[index].ready(turns); await time.beat(); },
  };
}

test("a meeting left for another tab still gets its last words, in its own file", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("first.md");
  await room.say(0, [turn("Hello")]);
  await room.begin(2);
  await settle();
  assert.ok(room.published.some(({ type }) => type === "file-released"), "the panel lets go of the first file");
  await room.meetings.attachFile();
  assert.equal(room.meetings.current.file.attached, false, "the new meeting does not inherit it");
  await room.choose("second.md");

  assert.deepEqual(room.programs[0].orders, [{ order: "finish", lost: 0 }], "the program is told that no more sound follows");
  assert.equal(room.programs[1].calls[0][0], "start");
  assert.deepEqual(room.tabs, { "tab-1": "free", "tab-2": "captured" });
  assert.equal(room.meetings.current.session.snapshot.transcript.sessionId, "s2");

  const shown = room.published.length;
  await room.say(0, [turn("Hello and goodbye")]);
  assert.equal(room.published.length, shown, "the panel shows the new meeting only");
  await room.say(1, [turn("Second")]);
  await room.ready(0);
  await settle();

  const finished = room.notified.find(({ type }) => type === "meeting-finished").completedTranscript;
  assert.deepEqual([finished.sessionId, finished.finalized, finished.lines[0].text], ["s1", true, "Hello and goodbye"]);
  assert.equal(room.files["first.md"], "Hello and goodbye");
  assert.equal(room.meetings.current.session.state, "recording");
  assert.equal(room.meetings.current.file.attached, true, "the new meeting keeps its own file");
  assert.ok(!room.types().includes("close-offscreen"));

  void room.meetings.current.session.stop();
  await settle();
  await room.ready(1);
  await settle();
  assert.equal(room.files["second.md"], "Second");
  assert.equal(room.files["first.md"], "Hello and goodbye");
  assert.deepEqual(room.types().slice(-2), ["session-ended", "close-offscreen"]);
  assert.equal(room.meetings.current.writer.isAttached, false, "a finished meeting holds no file");
});

test("a start that was called off keeps the document open until the program knows", async () => {
  const room = setup();
  let answer;
  const begun = room.meetings.start(request(1));
  const [program] = room.programs, start = program.start.bind(program);
  program.start = (about) => new Promise((resolve) => { answer = async () => resolve(await start(about)); });
  await settle();
  void room.meetings.current.session.stop();
  await settle();
  const next = room.meetings.start(request(2));
  await settle();
  assert.deepEqual(room.programs[1].calls, [], "one recording at a time");
  void room.meetings.current.session.stop();
  await settle();
  assert.ok(!room.types().includes("close-offscreen"));
  await answer();
  await Promise.allSettled([begun, next]);
  await settle();
  assert.deepEqual(program.orders, [{ order: "finish", lost: 0 }]);
  assert.equal(room.types().at(-1), "close-offscreen");
});

test("the document stays open until the earlier meeting is complete too", async () => {
  for (const saved of [true, false, "lost"]) {
    const room = setup({ saved: ({ completedTranscript }) => (completedTranscript?.sessionId === "s1" ? saved : true) });
    await room.begin(1);
    await room.say(0, [turn("One")]);
    await room.begin(2);
    await room.say(1, [turn("Two")]);
    await settle();
    void room.meetings.current.session.stop();
    await settle();
    await room.ready(1);
    await settle();
    assert.equal(room.types().at(-1), "session-ended");
    await room.ready(0);
    await settle();
    assert.equal(room.types().includes("close-offscreen"), saved === true, "a transcript that was not stored must not be thrown away");
    assert.deepEqual([...room.meetings.unsaved.keys()], saved === true ? [] : ["s1"]);
  }
});

test("a transcript that could not be stored is tried again before the document closes", async () => {
  let full = true;
  const room = setup({ saved: ({ completedTranscript }) => !(full && completedTranscript?.sessionId === "s1") });
  await room.begin(1);
  await room.say(0, [turn("One")]);
  await room.begin(2);
  await room.ready(0);
  await settle();
  assert.deepEqual([...room.meetings.unsaved.keys()], ["s1"]);
  full = false;
  void room.meetings.current.session.stop();
  await settle();
  await room.ready(1);
  await settle();
  assert.deepEqual(room.types().slice(-3), ["session-ended", "meeting-finished", "close-offscreen"]);
  assert.equal(room.meetings.unsaved.size, 0);
});

test("the end of a recording is told again when the first message was lost", async () => {
  for (const text of ["One", ""]) {
    let tries = 0;
    const room = setup({ saved: ({ type }) => (type === "session-ended" && tries++ === 0 ? "lost" : true) });
    await room.begin(1);
    if (text) await room.say(0, [turn(text)]);
    await room.ready(0);
    await settle();
    assert.deepEqual(room.types().slice(-3), ["session-ended", "session-ended", "close-offscreen"]);
    assert.equal(room.notified.at(-2).completedTranscript.sessionId, "s1");
  }
});

test("a recording without words does not hold the document when storage is full", async () => {
  const room = setup({ saved: () => false });
  await room.begin(1);
  await room.ready(0);
  await settle();
  assert.deepEqual(room.types().slice(-2), ["session-ended", "close-offscreen"]);
});

test("a meeting stored late does not take the place of the latest one", async () => {
  let full = true;
  const room = setup({ saved: () => !full });
  for (const tab of [1, 2]) {
    await room.begin(tab);
    await room.say(tab - 1, [turn(`Text ${tab}`)]);
    full = tab === 1;
    await room.ready(tab - 1);
    await settle();
  }
  assert.deepEqual(room.types().slice(-3), ["session-ended", "meeting-finished", "close-offscreen"]);
  assert.equal(room.notified.at(-2).completedTranscript.sessionId, "s1");
});

test("a file chosen for a reopened transcript is left to the panel", async () => {
  const room = setup();
  await room.begin(1);
  await room.say(0, [turn("Shown elsewhere")]);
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
  await room.ready(1);
  await room.ready(0);
  await settle();
  release();
  await settle();
  assert.equal(room.types().at(-1), "close-offscreen");
});

test("a file chosen after a meeting ended is not handed to the next one", async () => {
  const room = setup();
  await room.begin(1);
  await room.begin(2);
  await room.say(1, [turn("Two")]);
  void room.meetings.current.session.stop();
  await settle();
  await room.ready(1);
  await settle();
  await room.choose("two.md");
  await room.begin(3);
  await room.say(2, [turn("Three")]);
  await settle();
  assert.equal(room.files["two.md"], "Two");
  assert.equal(room.meetings.current.file.attached, false);
});

test("a file replaced by the new meeting is not written by the earlier one again", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("same.md");
  await room.say(0, [turn("One")]);
  await room.begin(2);
  await room.say(1, [turn("Two")]);
  let release;
  room.meetings.finishing.values().next().value.writer.queue = new Promise((resolve) => { release = resolve; });
  const choosing = room.choose("same.md");
  await settle();
  room.files["same.md"] = "One";
  release();
  await choosing;
  assert.equal(room.files["same.md"], "Two", "a write on its way must not land last");
  await room.say(0, [turn("One and its end")]);
  await room.ready(0);
  await settle();
  assert.equal(room.files["same.md"], "Two");
});

test("the document waits for a transcript that is still being written", async () => {
  const room = setup();
  await room.begin(1);
  await room.choose("slow.md");
  await room.say(0, [turn("One")]);
  await settle();
  let release;
  room.meetings.current.writer.flush = () => new Promise((resolve) => { release = () => resolve(true); });
  await room.ready(0);
  await settle();
  await room.begin(2);
  await room.ready(1);
  await settle();
  assert.ok(!room.types().includes("close-offscreen"));
  release();
  await settle();
  assert.deepEqual(room.types().slice(-2), ["meeting-finished", "close-offscreen"]);
});

test("words that were not final yet are kept when the program is gone", async () => {
  const room = setup();
  await room.begin(1);
  await room.say(0, [], { them: "nearly said" });
  await room.begin(2);
  room.programs[0].now = { phase: "gone" };
  await room.beat();
  const message = room.notified.find(({ type }) => type === "meeting-finished");
  assert.equal(message.completedTranscript.bufferTranscription, "nearly said");
  assert.equal(message.completedTranscript.finalized, false);
});

test("the text so far is stored at once when the user moves on", async () => {
  const room = setup();
  await room.begin(1);
  await room.say(0, [turn("Hello")]);
  const moving = room.meetings.start(request(2));
  assert.equal(room.types().at(-1), "transcript-preempted");
  assert.equal(room.notified.findLast(({ type }) => type === "transcript-preempted").completedTranscript.lines[0].text, "Hello");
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
  assert.deepEqual(room.programs.map(({ calls }) => calls[0]?.[0]), [undefined, "start"], "nothing starts for the abandoned tab");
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
  await room.say(0, [turn("Hello")]);
  await settle();
  const reports = () => room.published.filter((update) => update.status?.error || update.type === "background-failure");
  assert.deepEqual(reports().map(({ type }) => type), ["file-status"]);
  await room.begin(2);
  earlier.writer.lastError = "disk gone";
  await room.ready(0);
  await settle();
  assert.deepEqual(reports().slice(1), [{ type: "background-failure", what: "live file", error: "Tab 1: disk gone" }]);
});

test("the next recording starts when the program has all the sound of the previous one", async () => {
  const room = setup();
  await room.begin(1);
  const [first] = room.programs;
  const { order } = first;
  let take;
  first.order = (what) => new Promise((resolve) => { take = () => resolve(order.call(first, what)); });
  const moving = room.meetings.start(request(2));
  await settle();
  assert.deepEqual(room.tabs, { "tab-1": "free", "tab-2": "captured" }, "the browser gives the tab out only at once");
  assert.deepEqual(room.programs[1].calls, []);
  take();
  await moving;
  assert.equal(room.programs[1].calls[0][0], "start");
});

test("a tab left while the program was opening its recording is finished there before the next", async () => {
  const room = setup();
  const { start } = FakeProgram.prototype;
  let open;
  FakeProgram.prototype.start = function (what) { return new Promise((resolve) => { open = () => resolve(start.call(this, what)); }); };
  const first = room.meetings.start(request(1));
  await settle();
  FakeProgram.prototype.start = start;
  const second = room.meetings.start(request(2));
  await settle();
  assert.deepEqual(room.programs[1].calls, [], "the program is still busy with the first");
  open();
  await Promise.all([first, second]);
  assert.deepEqual(room.programs[0].orders, [{ order: "finish", lost: 0 }]);
  assert.equal(room.meetings.current.session.state, "recording");
});
