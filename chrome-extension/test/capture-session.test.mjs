import assert from "node:assert/strict";
import { test } from "node:test";

import { CaptureSession } from "../capture-session.js";
import { Refused } from "../program.js";
import { clock, FakeProgram, fakeBrowser, settle, turn } from "./fake-program.mjs";

const OFFLINE = new Error("does not answer");

async function recording({ start = {}, ...options } = {}) {
  const program = new FakeProgram(), browser = fakeBrowser(), time = clock(), published = [], ended = [], states = [];
  let now = 0;
  const session = new CaptureSession({
    createCapturedStream: async () => browser.tab.stream,
    createSoundInput: browser.createSoundInput,
    createMicrophoneStream: async () => browser.microphone.stream,
    createProgram: () => program,
    publish: (update) => published.push(update),
    onState: (state) => states.push(state),
    onEnded: async (transcript) => ended.push(transcript),
    now: () => now,
    ...time,
    ...options,
  });
  await session.start({ streamId: "s", address: "http://127.0.0.1:47610", sourceTabId: 7, title: "Plan", ...start });
  await settle();
  program.calls.splice(1); // The first sign of life and the first empty text.
  return { session, program, browser, published, ended, states, ...time, later: (ms) => { now += ms; } };
}

test("the sound of the tab reaches the program in order, each piece with its place", async () => {
  const { session, program, browser } = await recording();
  assert.deepEqual(program.calls[0], ["start", { title: "Plan", microphone: false }]);
  assert.equal(browser.input.on, true);
  browser.input.play(4000);
  browser.input.play(4000);
  await settle();
  assert.deepEqual(program.calls.slice(1), [["sound", 0, 4000, false], ["sound", 4000, 4000, false]]);
  assert.equal(session.snapshot.state, "recording");
  assert.equal(session.snapshot.diagnostics.tabHeard, true);
});

test("the text of the program is shown, corrected and marked final", async () => {
  const { session, program, beat, ended } = await recording();
  program.say([turn("Hello", 1, 2.5)], { them: "and", me: "yes" });
  await beat(); // The answer brings the number of the new text.
  await beat();
  assert.deepEqual(session.snapshot.transcript.lines, [{ start: "0:00:01.000", end: "0:00:02.500", speaker: "1", text: "Hello" }]);
  assert.equal(session.snapshot.transcript.bufferTranscription, "and yes");
  const asked = () => program.calls.filter(([kind]) => kind === "text").length;
  const before = asked();
  await beat();
  assert.equal(asked(), before, "a text that did not change is not asked for again");

  await session.stop();
  assert.equal(session.snapshot.state, "stopping");
  assert.equal(session.snapshot.transcript.finalized, false);
  program.ready([turn("Hello, world", 1, 2.5)]);
  await beat();
  assert.equal(session.snapshot.state, "idle");
  assert.deepEqual([ended.length, ended[0].finalized, ended[0].lines[0].text, ended[0].bufferTranscription], [1, true, "Hello, world", ""]);
});

test("sound waits for a program that is busy and then goes in large portions", async () => {
  const { session, program, browser, beat, later } = await recording();
  program.error = OFFLINE;
  for (let i = 0; i < 25; i += 1) browser.input.play(4000);
  await settle();
  assert.match(session.status, /does not answer/);
  later(20_000);
  program.error = null;
  await beat();
  assert.deepEqual(program.calls.slice(1), [["sound", 0, 80_000, false], ["sound", 80_000, 20_000, false]]);
  assert.match(session.status, /^Recording/);
  assert.equal(session.diagnostics.waitingSince, null);
});

test("a program that stays away ends the recording and leaves the text so far", async () => {
  const { session, program, browser, beat, later, ended } = await recording();
  program.say([turn("Hello")]);
  await beat();
  await beat();
  program.error = new Error("Start the program.");
  browser.input.play(4000);
  await settle();
  later(29_999);
  await beat();
  assert.equal(session.state, "recording");
  later(1);
  await beat();
  assert.equal(session.state, "idle");
  assert.equal(session.status, "Start the program.");
  assert.deepEqual([ended.length, ended[0].finalized, ended[0].lines.length], [1, false, 1]);
  assert.equal(browser.tab.stopped, 1);
});

test("a silent recording shows signs of life", async () => {
  const { program, beat } = await recording();
  await beat();
  await beat();
  assert.deepEqual(program.calls.slice(1), [["alive"], ["alive"]]);
});

test("a pause comes after the sound that was heard before it, and nothing follows", async () => {
  const { session, program, browser, states } = await recording({ start: { withMicrophone: true } });
  browser.input.rest = 1200;
  assert.equal(await session.pause(), true);
  await settle();
  assert.deepEqual(program.calls.slice(1), [["sound", 0, 1200, true], ["order", { order: "pause", on: true }]]);
  assert.equal(browser.microphone.enabled, false, "on a pause nothing of the user may be heard");
  assert.equal(browser.tab.stopped, 0);
  browser.input.play(4000);
  await settle();
  assert.equal(program.calls.length, 3);
  assert.equal(await session.pause(), false);

  program.now.seconds = 65;
  session.seconds = 65;
  assert.equal(await session.resume({ title: "Questions" }), true);
  await settle();
  assert.deepEqual(program.orders.at(-1), { order: "pause", on: false });
  assert.equal(browser.microphone.enabled, true);
  assert.equal(browser.input.on, true);
  assert.deepEqual(session.segments.map(({ title, fromServerTime }) => [title, fromServerTime]), [["Plan", "0:00:00.000"], ["Questions", "0:01:05.000"]]);
  assert.deepEqual(states, ["connecting", "recording", "paused", "recording"]);
  assert.equal(await session.resume(), false);
});

test("what is clicked in the window of the program happens here too", async () => {
  const { session, program, browser, beat } = await recording();
  program.now.paused = true;
  await beat();
  assert.equal(session.state, "paused");
  assert.equal(browser.input.on, false);
  program.now.paused = false;
  await beat();
  assert.equal(session.state, "recording");
  assert.deepEqual(program.orders, [], "the program knows what it did itself");

  program.now.on = [false, true];
  await beat();
  assert.equal(session.diagnostics.microphoneActive, true);
  await beat();
  assert.equal(session.diagnostics.tabOn, false);

  program.now = { phase: "ending" };
  browser.input.rest = 800;
  await beat();
  assert.deepEqual(program.calls.slice(-2), [["sound", 0, 800, true], ["order", { order: "finish", lost: 0 }]]);
  assert.equal(session.state, "stopping");
});

test("the program hears when a sound was heard that had to wait, on its own clock", async () => {
  const { program, browser, beat, later } = await recording();
  later(1000);
  program.error = OFFLINE;
  browser.input.play(4000);
  await settle();
  later(3000);
  program.error = null;
  await beat();
  assert.equal(program.at, 6000, "five seconds at the start, one more since");
});

test("the program switches the microphone off while the browser is still opening it", async () => {
  let open;
  const { session, program, browser, beat } = await recording({ createMicrophoneStream: () => new Promise((resolve) => { open = resolve; }) });
  // Switched on in the program, and off again before the device is there.
  program.now.on[1] = true;
  await beat();
  assert.equal(typeof open, "function");
  program.now.on[1] = false;
  await beat();
  open(browser.microphone.stream);
  await settle();
  assert.equal(session.diagnostics.microphoneActive, false);
  assert.equal(browser.microphone.stopped, 1);
  assert.equal(browser.input.microphone, null);
  assert.deepEqual(program.orders, [], "it was its own click");
});

test("what the microphone heard before it was switched off is kept", async () => {
  const { session, program, browser } = await recording({ start: { withMicrophone: true } });
  browser.input.rest = 1000;
  await session.setMicrophone(false);
  await settle();
  assert.deepEqual(program.calls.slice(-2), [["sound", 0, 1000, true], ["order", { order: "microphone", on: false }]]);
});

test("a microphone that is pulled out is shown as off", async () => {
  const { session, program, browser, published } = await recording({ start: { withMicrophone: true } });
  browser.microphone.ended();
  await settle();
  assert.equal(session.diagnostics.microphoneActive, false);
  assert.deepEqual(program.orders, [{ order: "microphone", on: false }]);
  assert.ok(published.some(({ type, error }) => type === "background-failure" && /disconnected/.test(error)));
});

test("a browser that hands over no sound does not look like a recording", async () => {
  const { session, program, browser, beat } = await recording();
  for (let second = 0; second < 6; second += 1) await beat();
  assert.match(session.snapshot.status, /no sound of the tab/);
  const alive = () => program.calls.filter(([kind]) => kind === "alive").length;
  const before = alive();
  await beat();
  assert.equal(alive(), before, "the program is not told that all is well");
  browser.input.play(4000);
  await settle();
  assert.match(session.snapshot.status, /^Recording/);
  for (let second = 0; second < 31; second += 1) await beat();
  assert.deepEqual(program.orders, [{ order: "finish", lost: 0 }]);
});

test("sound lost before a pause is told at the end", async () => {
  const { session, program, browser } = await recording();
  browser.input.complete = false;
  await session.pause();
  browser.input.complete = true;
  await session.stop();
  assert.deepEqual(program.orders.at(-1), { order: "finish", lost: 0.25 });
});

test("a new section begins after the sound that is still on its way", async () => {
  const { session, program, browser, beat } = await recording();
  browser.input.play(4000);
  await settle();
  program.now.seconds = 10;
  await beat();
  program.error = OFFLINE;
  browser.input.play(16_000);
  await session.pause();
  await session.resume({ title: "Next" });
  assert.equal(session.snapshot.transcript.segments[1].fromServerTime, "0:00:11.000");
  // Half of that second was a pause in the program.
  program.error = null;
  program.now.seconds = 10.5;
  await beat();
  assert.equal(session.snapshot.transcript.segments[1].fromServerTime, "0:00:10.500");
});

test("a final text that cannot be read ends the session and keeps the draft", async () => {
  const { session, program, beat, ended } = await recording();
  program.say([turn("Hello")]);
  await beat();
  await beat();
  await session.stop();
  program.now = { phase: "ready" };
  program.text = async () => { throw new Error("a broken answer"); };
  for (let second = 0; second < 4; second += 1) await beat();
  assert.equal(session.snapshot.state, "idle");
  assert.match(session.snapshot.status, /could not be read/);
  assert.deepEqual([ended.length, ended[0].finalized, ended[0].lines[0].text], [1, false, "Hello"]);
});

test("a start that was called off is called off in the program before the session ends", async () => {
  let answer;
  const program = new FakeProgram(), ended = [];
  const start = program.start.bind(program);
  program.start = (request) => new Promise((resolve) => { answer = async () => resolve(await start(request)); });
  const browser = fakeBrowser();
  const session = new CaptureSession({
    createCapturedStream: async () => browser.tab.stream, createSoundInput: browser.createSoundInput, createProgram: () => program,
    publish: () => {}, onEnded: async () => { ended.push(program.orders.length); }, ...clock(),
  });
  void session.start({ streamId: "s", address: "http://127.0.0.1:47610" });
  await settle();
  void session.stop();
  await settle();
  assert.deepEqual([ended, Boolean(session.letting)], [[], true]);
  await answer();
  await settle();
  assert.deepEqual([ended, Boolean(session.letting)], [[1], false]);
});

test("a click on the microphone counts from the click, not from the opened device", async () => {
  let open;
  const { session, program, browser, later } = await recording({ createMicrophoneStream: () => new Promise((resolve) => { open = resolve; }) });
  void session.setMicrophone(true);
  await settle();
  later(4000);
  open(browser.microphone.stream);
  await settle();
  assert.deepEqual([program.orders, program.orderedAt], [[{ order: "microphone", on: true }], 5000]);
});

test("a microphone switched on there and off here at the same time stays off", async () => {
  let open;
  const { session, program, browser, beat } = await recording({ createMicrophoneStream: () => new Promise((resolve) => { open = () => resolve(browser.microphone.stream); }) });
  program.now.on[1] = true;
  void session.setMicrophone(true);
  void session.setMicrophone(false);
  await beat();
  assert.equal(session.diagnostics.microphoneActive, false, "the answer came while the device was opening");
  open();
  await settle();
  await beat();
  assert.deepEqual(program.orders, [{ order: "microphone", on: false }]);
  assert.deepEqual([program.now.on[1], session.diagnostics.microphoneActive], [false, false]);
});

test("a click that is undone while the recording starts is still told", async () => {
  let open, run;
  const program = new FakeProgram(), browser = fakeBrowser(), time = clock();
  const session = new CaptureSession({
    createCapturedStream: async () => browser.tab.stream,
    createSoundInput: async (...given) => Object.assign(await browser.createSoundInput(...given), { run: () => new Promise((resolve) => { run = () => resolve(true); }) }),
    createMicrophoneStream: () => new Promise((resolve) => { open = () => resolve(browser.microphone.stream); }),
    createProgram: () => program,
    publish: () => {},
    ...time,
  });
  const begun = session.start({ streamId: "x", address: "http://127.0.0.1:47610", title: "T" });
  await settle();
  void session.setMicrophone(true);
  void session.setMicrophone(false);
  run();
  await begun;
  program.now.on[1] = true;
  await time.beat();
  open();
  await settle();
  assert.deepEqual([program.orders, session.diagnostics.microphoneActive], [[{ order: "microphone", on: false }], false]);
});

test("a stop in the program keeps the place of the section that waits for it", async () => {
  const { session, program, browser, beat } = await recording();
  program.error = OFFLINE;
  browser.input.play(16_000);
  await session.pause();
  await session.resume({ title: "Next" });
  program.error = null;
  program.now = { phase: "ending", seconds: 0.5 };
  await beat();
  assert.equal(session.snapshot.transcript.segments[1].fromServerTime, "0:00:00.500");
  program.now = { phase: "working", seconds: 0 };
  await beat();
  assert.equal(session.seconds, 0.5, "the program has not counted it yet");
});

test("another computer can switch the microphone off but not on", async () => {
  const { session, program, browser, beat } = await recording({ start: { address: "http://192.168.5.1:47611" } });
  program.now.on[1] = true;
  await beat();
  assert.equal(browser.input.microphone, null);
  assert.deepEqual(program.orders, [{ order: "microphone", on: false }], "the program shows what is really there");
  await session.setMicrophone(true);
  await settle();
  program.now.on[1] = false;
  await beat();
  assert.equal(session.diagnostics.microphoneActive, false);
});

test("the microphone is switched during a recording and sound of both kinds is not mixed", async () => {
  const { session, program, browser } = await recording();
  let answer;
  const { sound } = program;
  program.sound = (pieces) => new Promise((resolve) => { answer = () => resolve(sound.call(program, pieces)); });
  browser.input.play(4000);
  browser.input.play(4000);
  await session.setMicrophone(true);
  browser.input.play(4000);
  browser.input.play(4000);
  for (let i = 0; i < 3; i += 1) { answer(); await settle(); }
  assert.deepEqual(program.calls.slice(1), [
    ["sound", 0, 4000, false],
    ["sound", 4000, 4000, false],
    ["order", { order: "microphone", on: true }],
    ["sound", 8000, 8000, true],
  ]);
  await session.setMicrophone(false);
  assert.equal(browser.microphone.stopped, 1, "its indicator goes out");
  assert.equal(browser.input.microphone, null);
});

test("a microphone that is refused does not cost the meeting", async () => {
  const { session, program, published } = await recording({
    start: { withMicrophone: true },
    createMicrophoneStream: async () => { throw new Error("NotAllowedError"); },
  });
  assert.equal(session.state, "recording");
  assert.equal(program.calls[0][1].microphone, false);
  assert.ok(published.some(({ type, what }) => type === "background-failure" && what === "microphone"));
  await session.setMicrophone(true);
  await settle();
  assert.deepEqual(program.orders, [{ order: "microphone", on: false }], "the program shows what is really there");
});

test("a microphone switched off while it is still opening stays off", async () => {
  let open;
  const { session, browser, program } = await recording({ createMicrophoneStream: () => new Promise((resolve) => { open = () => resolve(browser.microphone.stream); }) });
  const on = session.setMicrophone(true);
  await session.setMicrophone(false);
  open();
  await on;
  await settle();
  assert.equal(session.diagnostics.microphoneActive, false);
  assert.equal(browser.microphone.stopped, 1);
  assert.deepEqual(program.orders, [{ order: "microphone", on: false }], "it may have been switched on there since");
});

test("a microphone switched off while the recording starts is not recorded", async () => {
  const program = new FakeProgram(), browser = fakeBrowser();
  const session = new CaptureSession({
    createCapturedStream: async () => browser.tab.stream,
    createSoundInput: browser.createSoundInput,
    createMicrophoneStream: async () => browser.microphone.stream,
    createProgram: () => program,
    publish: () => {},
    ...clock(),
  });
  const { start } = program;
  program.start = async (request) => { void session.setMicrophone(false); return start.call(program, request); };
  await session.start({ streamId: "s", sourceTabId: 1, withMicrophone: true });
  await settle();
  assert.equal(browser.microphone.stopped, 1);
  assert.deepEqual(program.orders, [{ order: "microphone", on: false }]);
  assert.equal(session.diagnostics.microphoneActive, false);
});

test("Stop hands the rest of the sound over and lets the tab go at once", async () => {
  const told = [];
  const { session, program, browser } = await recording({
    start: { withMicrophone: true },
    publish: ({ snapshot }) => { if (snapshot?.state === "stopping") told.push([snapshot.diagnostics.tabFree, browser.tab.stopped]); },
  });
  browser.input.rest = 1600;
  await session.stop();
  assert.deepEqual([told[0], told.at(-1)], [[false, 0], [true, 1]], "the next recording is offered once the tab is free");
  assert.deepEqual(program.calls.slice(1), [["sound", 0, 1600, true], ["order", { order: "finish", lost: 0 }]]);
  assert.deepEqual([browser.tab.stopped, browser.microphone.stopped, browser.input.closed], [1, 1, 1]);
  assert.equal(session.state, "stopping");
});

test("the next recording is offered although the program is slow to answer", async () => {
  const { session, program, published } = await recording();
  program.order = () => new Promise(() => {});
  await Promise.race([session.stop(), settle()]);
  assert.equal(published.at(-1).snapshot.diagnostics.tabFree, true);
});

test("sound that the browser did not hand over is reported as lost", async () => {
  const { session, program, browser } = await recording();
  browser.input.complete = false;
  await session.stop();
  assert.deepEqual(program.orders, [{ order: "finish", lost: 0.25 }]);
});

test("sound that the browser skipped is told at once and at the end", async () => {
  const { session, program, browser, beat, later } = await recording();
  const second = (samples) => { later(1000); browser.input.play(samples); return beat(); };
  for (let i = 0; i < 10; i += 1) await second(16_000);
  await second(0);
  await second(0);
  assert.match(session.status, /^Recording/, "a short delay is no loss");
  await second(4000);
  assert.match(session.status, /^Some of the sound is missing/);
  await second(56_000);
  assert.match(session.status, /^Recording/, "the pieces were only late");
  for (let i = 0; i < 4; i += 1) await second(4000);
  await session.pause();
  later(60_000); // Nothing is missing from a pause.
  await session.resume();
  for (let i = 0; i < 5; i += 1) await second(16_000);
  assert.match(session.status, /^Recording/);
  await session.stop();
  assert.deepEqual(program.orders.at(-1), { order: "finish", lost: 3.25 });

  const other = await recording();
  for (let i = 0; i < 4; i += 1) { other.later(1000); other.browser.input.play(4000); }
  await other.session.stop();
  assert.deepEqual(other.program.orders.at(-1), { order: "finish", lost: 3 });
  assert.equal(other.session.diagnostics.tabFree, true);

  // Short losses of every stretch add up, and what was counted by time is not counted twice.
  const many = await recording();
  for (let i = 0; i < 3; i += 1) {
    many.later(2000);
    many.browser.input.play(16_000);
    many.browser.input.complete = false;
    await many.session.pause();
    await many.session.resume();
  }
  await many.session.stop();
  assert.deepEqual(many.program.orders.at(-1), { order: "finish", lost: 3.25 });
});

test("a closed tab ends the recording", async () => {
  const { session, program, browser } = await recording();
  browser.tab.ended();
  await settle();
  assert.equal(session.state, "stopping");
  assert.deepEqual(program.orders, [{ order: "finish", lost: 0 }]);
});

test("a program that was closed, restarted or failed says so", async () => {
  for (const [state, pattern] of [[{ phase: "gone" }, /started again/], [{ phase: "failed", note: "no space" }, /no space/]]) {
    const { session, program, beat, ended } = await recording();
    program.now = state;
    await beat();
    assert.match(session.status, pattern);
    assert.equal(ended[0].finalized, false);
  }
  const { session, program, beat, later } = await recording();
  await session.stop();
  program.error = OFFLINE;
  await beat();
  later(30_000);
  await beat();
  await beat();
  assert.match(session.status, /after its next start/);
});

test("a refused start tells the reason and releases the tab", async () => {
  const program = new FakeProgram(), browser = fakeBrowser();
  program.error = new Refused("already recording");
  const session = new CaptureSession({
    createCapturedStream: async () => browser.tab.stream, createSoundInput: browser.createSoundInput, createProgram: () => program, publish: () => {},
  });
  await assert.rejects(session.start({ streamId: "s", sourceTabId: 1 }), /already recording/);
  assert.equal(session.status, "already recording");
  assert.deepEqual([browser.tab.stopped, browser.input.closed], [1, 1]);
});

test("a second start of the same session is refused", async () => {
  const { session } = await recording();
  await assert.rejects(session.start({ streamId: "t", sourceTabId: 2 }), /already recording/);
  assert.equal(session.state, "recording");
});

test("a failing autosave is reported and does not stop the recording", async () => {
  const { session, program, published, beat } = await recording({ autosaveIntervalMs: 0, onAutosave: async () => { throw new TypeError("quota"); } });
  program.say([turn("Hello")]);
  await beat();
  await beat();
  assert.deepEqual(published.filter(({ type }) => type === "background-failure"), [{ type: "background-failure", what: "autosave", error: "quota" }]);
  assert.equal(session.state, "recording");
});

test("timers are not called with the session as their receiver", () => {
  const session = new CaptureSession({ publish: () => {} });
  assert.notEqual(session.schedule, setTimeout);
  assert.notEqual(session.cancelSchedule, clearTimeout);
});
