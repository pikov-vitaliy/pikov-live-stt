import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { setLanguage } from "../language.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const extensionDirectory = dirname(testDirectory);

function readExtensionFile(name) {
  return readFileSync(join(extensionDirectory, name), "utf8");
}

/** The side panel coalesces renders into one animation frame. */
function settleRender() {
  return new Promise((resolve) => setTimeout(resolve, 40));
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

async function createBackgroundHarness() {
  let actionClickHandler;
  let runtimeMessageHandler;
  const calls = [];
  const sessionStorage = {};
  const localStorage = {};

  const chrome = {
    action: {
      onClicked: {
        addListener(handler) {
          actionClickHandler = handler;
        },
      },
      setBadgeText: (options) => { calls.push({ type: "badge", ...options }); },
      setBadgeBackgroundColor: () => {},
    },
    runtime: {
      getURL(path) {
        return `chrome-extension://test/${path}`;
      },
      getContexts: async () => [],
      onInstalled: { addListener() {} },
      onMessage: {
        addListener(handler) {
          runtimeMessageHandler = handler;
        },
      },
      sendMessage: async (message) => {
        calls.push({ type: "message", message });
      },
    },
    offscreen: {
      createDocument: async (options) => {
        calls.push({ type: "create-offscreen", options });
      },
      closeDocument: async () => {
        calls.push({ type: "close-offscreen" });
      },
    },
    sidePanel: {
      setOptions: async (options) => {
        calls.push({ type: "set-side-panel", options });
      },
      open: async (options) => {
        calls.push({ type: "open-side-panel", options });
      },
    },
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...localStorage }),
        set: async (values) => Object.assign(localStorage, values),
        remove: async (key) => { delete localStorage[key]; },
      },
      session: {
        get: async (defaults) => ({ ...defaults, ...sessionStorage }),
        set: async (values) => Object.assign(sessionStorage, values),
        remove: async (key) => { delete sessionStorage[key]; },
      },
    },
    tabCapture: {
      getMediaStreamId: async ({ targetTabId }) => {
        calls.push({ type: "get-stream-id", targetTabId });
        return `stream-${targetTabId}`;
      },
    },
    tabs: {
      create: async (options) => {
        calls.push({ type: "create-tab", options });
      },
    },
  };

  // background.js is an ES module (it imports the transcript store), so it is
  // loaded as one with the extension globals injected, the same way the side
  // panel harness does it.
  // The global stays installed after import: the module's listeners resolve
  // `chrome` when they run, which is during the test, not at import time.
  const previousChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: chrome });
  await import(`${pathToFileURL(join(extensionDirectory, "background.js")).href}?test=${Date.now()}${Math.random()}`);

  return {
    calls,
    localStorage,
    sessionStorage,
    getActionClickHandler: () => actionClickHandler,
    getRuntimeMessageHandler: () => runtimeMessageHandler,
    restore() {
      if (previousChrome) {
        Object.defineProperty(globalThis, "chrome", previousChrome);
      } else {
        delete globalThis.chrome;
      }
    },
  };
}

async function createSidePanelHarness(saved = {}, { lastTranscript = null, stored = [], live = null } = {}) {
  let panelMessageHandler;
  const elements = new Map();
  const downloads = [];
  const rootStyleValues = new Map();
  const localStorage = { ...saved };
  const makeElement = () => {
    const listeners = new Map();
    return {
      textContent: "",
      value: "",
      checked: false,
      hidden: false,
      disabled: false,
      className: "",
      children: [],
      addEventListener(type, handler) { listeners.set(type, handler); },
      async trigger(type) { return listeners.get(type)?.({ target: this }); },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      click() { downloads.push({ href: this.href, download: this.download }); },
      remove() {},
      scrollTop: 0,
      scrollHeight: 0,
    };
  };
  for (const id of [
    "status",
    "transcript",
    "websocketUrl",
    "stopButton",
    "copyMarkdownButton",
    "saveMarkdownButton",
    "decreaseFontButton",
    "increaseFontButton",
    "transcriptFontSizeLabel",
    "formatSelect",
    "followButton",
    "selectionBar",
    "selectionCount",
    "copySelectedButton",
    "clearSelectionButton",
    "linkFileButton",
    "unlinkFileButton",
    "fileStatus",
    "recovery",
    "recoveryText",
    "restoreButton",
    "discardButton",
    "sessionClock",
    "emptyHint",
    "pauseButton",
    "resumeButton",
    "clearScreenButton",
    "microphoneToggle",
    "microphoneStatus",
    "languageButton",
  ]) {
    elements.set(id, makeElement());
  }

  const sessionStorage = lastTranscript ? { lastTranscript } : {};
  const copied = [];
  const messages = [];

  const chrome = {
    runtime: {
      onMessage: { addListener(handler) { panelMessageHandler = handler; } },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === "get-state") return live;
        return message.type === "list-saved-transcripts" ? { sessions: stored } : undefined;
      },
    },
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...localStorage }),
        set: async (values) => Object.assign(localStorage, values),
      },
      session: {
        get: async (defaults) => ({ ...defaults, ...sessionStorage }),
        set: async (values) => Object.assign(sessionStorage, values),
        remove: async (key) => { delete sessionStorage[key]; },
      },
    },
  };
  const document = {
    body: { append() {} },
    documentElement: {
      style: {
        setProperty(name, value) { rootStyleValues.set(name, value); },
      },
    },
    getElementById: (id) => elements.get(id),
    createElement: makeElement,
    createTextNode: (text) => ({ textContent: text }),
    createTreeWalker: () => ({ nextNode: () => null }),
    querySelectorAll: () => [],
  };
  const previous = {
    chrome: Object.getOwnPropertyDescriptor(globalThis, "chrome"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    URL: Object.getOwnPropertyDescriptor(globalThis, "URL"),
  };
  const NativeURL = globalThis.URL;
  class TestURL extends NativeURL {}
  TestURL.createObjectURL = () => "blob:test";
  TestURL.revokeObjectURL = () => {};
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: chrome });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value) => copied.push(value) } } });
  Object.defineProperty(globalThis, "URL", { configurable: true, value: TestURL });

  await import(`${pathToFileURL(join(extensionDirectory, "sidepanel.js")).href}?test=${Date.now()}`);
  await Promise.resolve();

  return {
    chrome,
    copied,
    downloads,
    elements,
    localStorage,
    messages,
    panelMessageHandler: () => panelMessageHandler,
    rootStyleValues,
    restore() {
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) {
          Object.defineProperty(globalThis, key, descriptor);
        } else {
          delete globalThis[key];
        }
      }
    },
  };
}

test("manifest moves tab capture out of the transient action popup", () => {
  const manifest = JSON.parse(readExtensionFile("manifest.json"));
  const sidePanelHtml = readExtensionFile("sidepanel.html");

  assert.equal(
    manifest.action.default_popup,
    undefined,
    "persistent transcription must not be hosted in a Chrome action popup",
  );
  assert.equal(manifest.background?.service_worker, "background.js");
  assert.equal(manifest.side_panel?.default_path, "sidepanel.html");
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.ok(manifest.permissions.includes("clipboardWrite"));
  assert.ok(!manifest.permissions.includes("downloads"));
  assert.equal(manifest.minimum_chrome_version, "116");
  assert.match(sidePanelHtml, /id="copyMarkdownButton"/);
  assert.match(sidePanelHtml, /id="saveMarkdownButton"/);
});

test("installing the unpacked extension does not open a missing welcome page", () => {
  assert.doesNotMatch(readExtensionFile("background.js"), /welcome\.html/);
});

test("clicking the action starts capture for the clicked conference tab", async () => {
  const { calls, getActionClickHandler } = await createBackgroundHarness();
  const actionClickHandler = getActionClickHandler();

  assert.equal(
    typeof actionClickHandler,
    "function",
    "background worker must register chrome.action.onClicked",
  );

  await actionClickHandler({ id: 42, windowId: 7 });

  assert.deepEqual(plain(calls.find((call) => call.type === "get-stream-id")), {
    type: "get-stream-id",
    targetTabId: 42,
  });
  assert.deepEqual(plain(calls.find((call) => call.type === "create-offscreen")?.options), {
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture the selected conference tab for local transcription.",
  });
  assert.deepEqual(plain(calls.find((call) => call.type === "message")?.message), {
    target: "offscreen",
    title: "",
    language: "en",
    type: "start",
    withMicrophone: false,
    streamId: "stream-42",
    sourceTabId: 42,
    websocketUrl: "ws://127.0.0.1:8001/asr",
  });
  assert.deepEqual(plain(calls.find((call) => call.type === "set-side-panel")?.options), {
    tabId: 42,
    path: "sidepanel.html",
    enabled: true,
  });
  assert.deepEqual(plain(calls.find((call) => call.type === "open-side-panel")?.options), {
    tabId: 42,
  });
  assert.ok(
    calls.findIndex((call) => call.type === "open-side-panel") < calls.findIndex((call) => call.type === "get-stream-id"),
    "opening the side panel must happen in the original action-click gesture",
  );

  const streamIdCallsAfterFirstClick = calls.filter((call) => call.type === "get-stream-id").length;
  await actionClickHandler({ id: 42, windowId: 7 });
  assert.equal(
    calls.filter((call) => call.type === "get-stream-id").length,
    streamIdCallsAfterFirstClick,
    "clicking the action again for the same tab must reopen the UI without restarting capture",
  );
});

test("a capture session remains active while a transcript view reads its snapshot", async () => {
  const sessionPath = join(extensionDirectory, "capture-session.js");
  assert.ok(
    existsSync(sessionPath),
    "the offscreen document must own a separately testable capture session",
  );

  const { CaptureSession } = await import(`${pathToFileURL(sessionPath).href}?test=${Date.now()}`);
  const calls = { recorderStops: 0, trackStops: 0, outputCloses: 0 };
  const stream = {
    getTracks: () => [{ stop: () => { calls.trackStops += 1; } }],
  };
  const recorder = {
    start(milliseconds) { calls.chunkDuration = milliseconds; },
    stop() { calls.recorderStops += 1; },
  };
  const socket = {
    readyState: 1,
    sent: [],
    send(value) { this.sent.push(value); },
    close() { calls.socketCloses = (calls.socketCloses || 0) + 1; },
  };
  const updates = [];
  const session = new CaptureSession({
    createCapturedStream: async (streamId) => {
      assert.equal(streamId, "stream-42");
      return stream;
    },
    createAudioOutput: async () => ({ close: async () => { calls.outputCloses += 1; } }),
    createRecorder: () => recorder,
    createWebSocket: (url) => {
      assert.equal(url, "ws://127.0.0.1:8001/asr");
      return socket;
    },
    publish: (update) => updates.push(update),
  });

  await session.start({
    streamId: "stream-42",
    websocketUrl: "ws://127.0.0.1:8001/asr",
    sourceTabId: 42,
  });
  socket.onmessage({ data: JSON.stringify({ type: "config", useAudioWorklet: false }) });

  assert.equal(session.snapshot.state, "recording");
  assert.equal(calls.chunkDuration, 100);
  assert.equal(calls.recorderStops, 0, "reading a snapshot for a reopened panel must not stop capture");

  socket.onmessage({ data: JSON.stringify({ lines: [{ text: "тест" }] }) });
  assert.equal(session.snapshot.lastData.lines[0].text, "тест");
  assert.equal(calls.recorderStops, 0, "publishing transcript updates must not stop capture");

  await session.stop();
  assert.equal(calls.recorderStops, 1, "only an explicit Stop command stops the recorder");
  assert.equal(session.snapshot.state, "stopping");

  socket.onmessage({ data: JSON.stringify({ type: "ready_to_stop" }) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.snapshot.state, "idle");
  assert.equal(calls.trackStops, 1);
  assert.equal(calls.outputCloses, 1);
  assert.ok(updates.some((update) => update.type === "transcript"));
});

test("Stop waits for the tail while the server makes progress, and only then gives up", async () => {
  const sessionPath = join(extensionDirectory, "capture-session.js");
  const { CaptureSession } = await import(`${pathToFileURL(sessionPath).href}?tail-test=${Date.now()}`);
  let clock = 0;
  const timers = new Map();
  let nextTimer = 1;
  const advance = async (ms) => {
    clock += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= clock) {
        timers.delete(id);
        timer.callback();
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  const sent = [];
  const socket = { readyState: 1, send(data) { sent.push(data.size); }, close() {} };
  const ended = [];
  // Like the browser's MediaRecorder: the last chunk arrives after stop().
  const recorder = {
    start() {},
    stop() {
      setImmediate(() => {
        this.ondataavailable({ data: { size: 7 } });
        this.onstop();
      });
    },
  };
  const session = new CaptureSession({
    createCapturedStream: async () => ({ getTracks: () => [{ stop() {} }] }),
    createAudioOutput: async () => ({ close: async () => {} }),
    createRecorder: () => recorder,
    createWebSocket: () => socket,
    publish: () => {},
    onEnded: (transcript) => { ended.push(transcript); },
    now: () => clock,
    schedule: (callback, delay) => {
      timers.set(nextTimer, { at: clock + delay, callback });
      return nextTimer++;
    },
    cancelSchedule: (id) => timers.delete(id),
  });
  const update = (text, remaining) => socket.onmessage({
    data: JSON.stringify({
      lines: [{ speaker: 1, start: "0:00:00", end: "0:05:00", text }],
      // The plain lag keeps growing while the server waits for anything.
      remaining_time_transcription: clock / 1000,
      remaining_time_transcription_processing: remaining,
    }),
  });

  await session.start({ streamId: "s", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 1 });
  socket.onmessage({ data: JSON.stringify({ type: "config", useAudioWorklet: false }) });
  await session.stop();
  assert.deepEqual(sent, [7, 0], "the last audio must precede the empty end-of-stream message");

  // Three minutes of backlog, far beyond one 15-second deadline.
  for (let remaining = 170; remaining >= 0; remaining -= 10) {
    await advance(10_000);
    update(`tail ${170 - remaining}`, remaining);
    assert.equal(session.snapshot.state, "stopping");
  }

  // Identical updates are not progress: the session must still be released.
  await advance(10_000);
  update("tail 170", 0);
  assert.equal(session.snapshot.state, "stopping");
  await advance(5_000);
  assert.equal(session.snapshot.state, "idle");
  assert.equal(ended.length, 1);
  assert.equal(ended[0].lines.at(-1).text, "tail 170");
  assert.equal(ended[0].finalized, false, "a server that went quiet has not confirmed the end");
});

test("a shrinking backlog counts as progress even while the text stays the same", async () => {
  const { session, sent, advance, sockets, recorders } = await startedSession();
  const stopping = session.stop();
  recorders[0].finish(5);
  await stopping;
  assert.deepEqual(sent[0], [5, 0]);
  for (let backlog = 60; backlog > 0; backlog -= 10) {
    sockets[0].message({ lines: [], remaining_time_transcription_processing: backlog });
    await advance(10_000);
    assert.equal(session.snapshot.state, "stopping");
  }
  await advance(5_000);
  assert.equal(session.snapshot.state, "idle");
});

test("a text without its last audio chunk is not called complete", async () => {
  for (const [late, complete] of [[true, false], [false, true]]) {
    const { session, advance, sockets, recorders, ended } = await startedSession();
    const stopping = session.stop();
    if (late) {
      await advance(1_000);
    } else {
      recorders[0].finish(5);
    }
    await stopping;
    sockets[0].message({ type: "ready_to_stop" });
    await advance(0);
    assert.equal(ended.length, 1);
    assert.equal(ended[0].finalized, complete);
  }
});

test("a recorder that fails to stop leaves the text marked incomplete", async () => {
  const { session, advance, sockets, recorders, ended } = await startedSession();
  recorders[0].stop = () => { throw new Error("already stopped"); };
  await session.stop();
  sockets[0].message({ type: "ready_to_stop" });
  await advance(0);
  assert.equal(ended[0].finalized, false);
});

test("a late chunk goes to its own meeting and not to the next tab", async () => {
  const { session, sent, sockets, recorders, ended } = await startedSession();
  const first = recorders[0];
  const stopping = session.stop();
  await session.finish("Interrupted.");
  await session.start({ streamId: "t", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 2 });
  sockets[1].message({ type: "config", useAudioWorklet: false });
  first.finish(9);
  await stopping;
  recorders[1].chunk(3);
  assert.deepEqual(sent[1], [3]);
  assert.equal(ended[0].finalized, false, "the first text has no confirmed ending");
  assert.equal(session.snapshot.state, "recording");
});

/** A recording session whose clock, recorders and sockets the test controls. */
async function startedSession() {
  const sessionPath = join(extensionDirectory, "capture-session.js");
  const { CaptureSession } = await import(pathToFileURL(sessionPath).href);
  const timers = new Map();
  const sent = [], sockets = [], recorders = [], ended = [];
  let clock = 0, nextTimer = 1;
  const session = new CaptureSession({
    createCapturedStream: async () => ({ getTracks: () => [{ stop() {} }] }),
    createAudioOutput: async () => ({ close: async () => {} }),
    createRecorder: () => {
      const recorder = {
        start() {},
        stop() {},
        chunk(size) { this.ondataavailable({ data: { size } }); },
        finish(size) { this.chunk(size); this.onstop(); },
      };
      recorders.push(recorder);
      return recorder;
    },
    createWebSocket: () => {
      const own = [];
      const socket = {
        readyState: 1,
        send: (data) => own.push(data.size),
        close() { this.readyState = 3; },
        message(data) { this.onmessage({ data: JSON.stringify(data) }); },
      };
      sent.push(own);
      sockets.push(socket);
      return socket;
    },
    publish: () => {},
    onEnded: (transcript) => { ended.push(transcript); },
    now: () => clock,
    schedule: (callback, delay) => {
      timers.set(nextTimer, { at: clock + delay, callback });
      return nextTimer++;
    },
    cancelSchedule: (id) => timers.delete(id),
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const advance = async (milliseconds) => {
    clock += milliseconds;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= clock && timers.delete(id)) {
        timer.callback();
      }
    }
    await settle();
  };
  await session.start({ streamId: "s", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 1 });
  sockets[0].message({ type: "config", useAudioWorklet: false });
  return { session, sent, sockets, recorders, ended, advance };
}

test("a failed final audio signal releases tab capture instead of leaving a stuck session", async () => {
  const sessionPath = join(extensionDirectory, "capture-session.js");
  const { CaptureSession } = await import(`${pathToFileURL(sessionPath).href}?stop-test=${Date.now()}`);
  const calls = { recorderStops: 0, trackStops: 0, outputCloses: 0 };
  const stream = {
    getTracks: () => [{ stop: () => { calls.trackStops += 1; } }],
  };
  const recorder = {
    start() {},
    stop() { calls.recorderStops += 1; },
  };
  const socket = {
    readyState: 1,
    send() { throw new Error("connection closed"); },
    close() {},
  };
  const session = new CaptureSession({
    createCapturedStream: async () => stream,
    createAudioOutput: async () => ({ close: async () => { calls.outputCloses += 1; } }),
    createRecorder: () => recorder,
    createWebSocket: () => socket,
    publish: () => {},
  });

  await session.start({ streamId: "stream-42", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 42 });
  socket.onmessage({ data: JSON.stringify({ type: "config", useAudioWorklet: false }) });

  await session.stop();

  assert.equal(session.snapshot.state, "idle");
  assert.equal(calls.recorderStops, 1);
  assert.equal(calls.trackStops, 1);
  assert.equal(calls.outputCloses, 1);
});

test("a new capture snapshot clears the previous meeting text from the side panel", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    panelMessageHandler({
      target: "ui",
      type: "transcript",
      data: {
        lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "прошлая встреча" }],
      },
    });
    // Live updates are coalesced into one frame instead of redrawing 20x/s.
    await settleRender();
    assert.equal(harness.elements.get("transcript").children.length, 1);

    panelMessageHandler({
      target: "ui",
      type: "session-state",
      snapshot: { state: "connecting", status: "Новая встреча", lastData: null },
    });

    assert.equal(harness.elements.get("transcript").children.length, 0);
  } finally {
    harness.restore();
  }
});

test("clearing the screen drops what was said and keeps only what follows", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    const transcript = harness.elements.get("transcript");
    const textOf = (row) => row.children[1].textContent;

    // The server keeps ONE line open until it hears a five-second pause and
    // appends everything said afterwards to it, so its start never moves.
    panelMessageHandler({
      target: "ui",
      type: "transcript",
      data: { lines: [{ start: "0:00:00.00", end: "0:00:04.00", speaker: 1, text: "Первая часть." }] },
    });
    await settleRender();
    assert.equal(transcript.children.length, 1);

    await harness.elements.get("clearScreenButton").trigger("click");
    await settleRender();
    assert.equal(transcript.children.length, 0, "clearing empties the screen");

    // Same line, now longer: the user carried on talking.
    panelMessageHandler({
      target: "ui",
      type: "transcript",
      data: { lines: [{ start: "0:00:00.00", end: "0:00:10.00", speaker: 1, text: "Первая часть. Вторая часть." }] },
    });
    await settleRender();

    assert.equal(transcript.children.length, 1, "speech that continues must still reach the screen");
    assert.equal(textOf(transcript.children[0]), "Вторая часть.", "cleared text must not come back with it");
  } finally {
    harness.restore();
  }
});

test("a brand new line after clearing is shown in full", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    const transcript = harness.elements.get("transcript");

    panelMessageHandler({
      target: "ui",
      type: "transcript",
      data: { lines: [{ start: "0:00:00.00", end: "0:00:04.00", speaker: 1, text: "Старое." }] },
    });
    await settleRender();
    await harness.elements.get("clearScreenButton").trigger("click");
    await settleRender();

    panelMessageHandler({
      target: "ui",
      type: "transcript",
      data: {
        lines: [
          { start: "0:00:00.00", end: "0:00:04.00", speaker: 1, text: "Старое." },
          { start: "0:00:20.00", end: "0:00:24.00", speaker: 1, text: "Новое после очистки." },
        ],
      },
    });
    await settleRender();

    assert.equal(transcript.children.length, 1, "only the new line belongs on screen");
    assert.equal(transcript.children[0].children[1].textContent, "Новое после очистки.");
  } finally {
    harness.restore();
  }
});

test("the panel lets go of the file when the meeting that owned it ends", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();

    // The offscreen document reports the file attached during the meeting...
    panelMessageHandler({ target: "ui", type: "file-status", status: { attached: true, error: null } });
    await settleRender();

    // ...and then releases it when the session ends. If the panel kept its own
    // handle here, the NEXT capture would rewrite this meeting's .md from
    // scratch on every server update.
    panelMessageHandler({ target: "ui", type: "file-released" });
    await settleRender();

    assert.equal(
      harness.elements.get("linkFileButton").hidden,
      false,
      "with no file linked, the panel must offer to link one again",
    );
    assert.equal(harness.elements.get("unlinkFileButton").hidden, true);
    assert.doesNotMatch(
      harness.elements.get("fileStatus").textContent,
      /keeps updating/i,
      "the panel must stop claiming a released file is still being written",
    );
  } finally {
    harness.restore();
  }
});

test("the microphone can be asked for while a capture is already running", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    panelMessageHandler({
      target: "ui",
      type: "session-state",
      snapshot: { state: "recording", status: "Идёт запись", lastData: null },
    });

    const toggle = harness.elements.get("microphoneToggle");
    assert.equal(toggle.disabled, false, "a running capture must not lock the user out of the microphone");

    toggle.checked = true;
    await toggle.trigger("change");
    await settleRender();

    assert.equal(harness.localStorage.recordMicrophone, true, "the preference must be remembered");
    assert.ok(
      harness.messages.some((message) => message.type === "request-microphone"),
      "ticking the box must open the one-off permission page",
    );
  } finally {
    harness.restore();
  }
});

test("the panel speaks the saved language and its button switches it", async () => {
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");
  let reloads = 0;
  Object.defineProperty(globalThis, "location", { configurable: true, value: { reload: () => { reloads += 1; } } });
  const harness = await createSidePanelHarness({ language: "ru" });
  try {
    await settleRender();
    assert.equal(globalThis.document.documentElement.lang, "ru", "the fixed words are translated too");
    harness.panelMessageHandler()({
      target: "ui",
      type: "session-state",
      snapshot: { state: "recording", status: "Transcribing tab audio locally.", lastData: null },
    });
    assert.equal(harness.elements.get("status").textContent, "Распознаю звук вкладки на этом компьютере.");
    const button = harness.elements.get("languageButton");
    assert.equal(button.textContent, "English");
    assert.equal(button.disabled, true, "one meeting is written in one language");
    harness.panelMessageHandler()({ target: "ui", type: "file-status", status: { attached: true, error: null } });
    harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state: "idle", status: "", lastData: null } });
    assert.equal(button.disabled, true, "a reload would drop the linked file");
    assert.equal(harness.elements.get("unlinkFileButton").hidden, false, "the file can be disconnected after the panel was reopened");
    harness.panelMessageHandler()({ target: "ui", type: "file-released" });
    assert.equal(button.disabled, false);
    await button.trigger("click");
    assert.equal(harness.localStorage.language, "en");
    setLanguage("en");
    await button.trigger("click");
    assert.equal(harness.localStorage.language, "ru");
    assert.equal(reloads, 2);
  } finally {
    setLanguage("en");
    harness.restore();
    if (location) Object.defineProperty(globalThis, "location", location);
    else delete globalThis.location;
  }
});

test("the panel offers an earlier meeting next to the latest one, and opens it", async () => {
  const meeting = (id, finalized, offered) => {
    const snapshot = { sessionId: id, title: id, finalized, lines: [{ start: "0:00:01", end: "0:00:02", speaker: 1, text: `text of ${id}` }] };
    return { id, title: id, finalized, offered, savedAt: 1, snapshot, summary: { lineCount: 1, preview: "" } };
  };
  const latest = meeting("latest", false, false);
  const seen = meeting("seen", true, false);
  const left = meeting("left", true, true);
  const coming = { snapshot: { state: "idle", status: "", transcript: latest.snapshot }, unsaved: [], finishing: ["left"] };
  for (const [stored, offered, live] of [[[latest, seen], null], [[latest, seen, left], "left"], [[latest, seen, left], null, coming]]) {
    const harness = await createSidePanelHarness({}, { lastTranscript: latest.snapshot, stored, live });
    try {
      await settleRender();
      assert.equal(harness.elements.get("recoveryText").textContent.includes("left"), Boolean(offered));
      assert.equal(harness.elements.get("recoveryText").textContent.includes("latest"), false, "it is on the screen already");
      if (offered) {
        await harness.elements.get("restoreButton").trigger("click");
        await harness.elements.get("copyMarkdownButton").trigger("click");
        await settleRender();
        assert.match(harness.copied[0], /text of left/);
      }
    } finally {
      harness.restore();
    }
  }
});

test("a transcript that could not be stored is offered from the offscreen document", async () => {
  const transcript = (id) => ({ sessionId: id, title: id, finalized: true, endedAt: "2026-08-16T12:00:00Z", lines: [{ start: "0:00:01", end: "0:00:02", speaker: 1, text: `text of ${id}` }] });
  const live = { snapshot: { state: "idle", status: "Finished processing audio.", transcript: transcript("shown") }, file: { attached: false }, unsaved: [transcript("only copy")] };
  const harness = await createSidePanelHarness({}, { live });
  try {
    await settleRender();
    assert.match(harness.elements.get("recoveryText").textContent, /only copy/);
    const rows = () => JSON.stringify(harness.elements.get("transcript").children.map((row) => row.children?.map((part) => part.textContent)));
    await harness.elements.get("clearScreenButton").trigger("click");
    await settleRender();
    assert.doesNotMatch(rows(), /text of shown/);
    await harness.elements.get("restoreButton").trigger("click");
    await settleRender();
    assert.match(rows(), /text of only copy/, "clearing the screen concerned the other meeting");
  } finally {
    harness.restore();
  }
});

test("the offscreen document writes the live file in the language of the panel", () => {
  const source = readExtensionFile("offscreen.js").replaceAll("\r\n", "\n");
  assert.match(source, /if \(message\.type === "start"\) \{\n(?:\s*\/\/.*\n)*\s*setLanguage\(message\.language\);/);
});

test("the side panel copies the complete local meeting archive as Markdown", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    panelMessageHandler({
      target: "ui",
      type: "session-state",
      snapshot: {
        state: "idle",
        status: "Встреча завершена",
        lastData: null,
        transcript: {
          schemaVersion: 1,
          startedAt: "2026-08-16T09:00:00.000Z",
          endedAt: "2026-08-16T10:00:00.000Z",
          finalized: true,
          bufferTranscription: "",
          lines: [
            { start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "Начало встречи" },
            { start: "01:00:01.00", end: "01:00:02.00", speaker: 2, text: "Итог встречи" },
          ],
        },
      },
    });

    await harness.elements.get("copyMarkdownButton").trigger("click");

    assert.equal(harness.copied.length, 1);
    assert.match(harness.copied[0], /# Meeting transcript/);
    assert.match(harness.copied[0], /Начало встречи/);
    assert.match(harness.copied[0], /Итог встречи/);
    assert.match(harness.copied[0], /Completed by the server/);
  } finally {
    harness.restore();
  }
});

test("the side panel saves the local archive as a Markdown download", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    panelMessageHandler({
      target: "ui",
      type: "session-state",
      snapshot: {
        state: "idle",
        status: "Встреча завершена",
        lastData: null,
        transcript: {
          schemaVersion: 1,
          startedAt: "2026-08-16T09:00:00.000Z",
          endedAt: "2026-08-16T10:00:00.000Z",
          finalized: true,
          bufferTranscription: "",
          lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "Сохранить меня" }],
        },
      },
    });

    await harness.elements.get("saveMarkdownButton").trigger("click");

    // The name is built from local wall-clock time, so derive the expectation
    // the same way rather than hard-coding one timezone's answer.
    const endedAt = new Date("2026-08-16T10:00:00.000Z");
    const pad = (number) => String(number).padStart(2, "0");
    const expected = `${endedAt.getFullYear()}-${pad(endedAt.getMonth() + 1)}-${pad(endedAt.getDate())}`
      + ` ${pad(endedAt.getHours())}-${pad(endedAt.getMinutes())} transcript.md`;

    assert.deepEqual(harness.downloads, [{ href: "blob:test", download: expected }]);
  } finally {
    harness.restore();
  }
});

test("ending the conference tab audio finalizes the offscreen capture session", async () => {
  const sessionPath = join(extensionDirectory, "capture-session.js");
  const { CaptureSession } = await import(`${pathToFileURL(sessionPath).href}?ended-track-test=${Date.now()}`);
  let endedHandler;
  const calls = { recorderStops: 0, trackStops: 0, outputCloses: 0 };
  const audioTrack = {
    addEventListener(event, handler) {
      if (event === "ended") {
        endedHandler = handler;
      }
    },
    stop() { calls.trackStops += 1; },
  };
  const stream = {
    getTracks: () => [audioTrack],
    getAudioTracks: () => [audioTrack],
  };
  const recorder = { start() {}, stop() { calls.recorderStops += 1; } };
  const socket = { readyState: 1, send() {}, close() {} };
  const session = new CaptureSession({
    createCapturedStream: async () => stream,
    createAudioOutput: async () => ({ close: async () => { calls.outputCloses += 1; } }),
    createRecorder: () => recorder,
    createWebSocket: () => socket,
    publish: () => {},
  });

  await session.start({ streamId: "stream-42", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 42 });
  socket.onmessage({ data: JSON.stringify({ type: "config", useAudioWorklet: false }) });

  assert.equal(typeof endedHandler, "function", "tab audio tracks must be observed for unexpected end");
  endedHandler();

  assert.equal(calls.recorderStops, 1);
  assert.equal(session.snapshot.state, "stopping");
  socket.onmessage({ data: JSON.stringify({ type: "ready_to_stop" }) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.snapshot.state, "idle");
  assert.equal(calls.outputCloses, 1);
});

test("capture session exposes a full committed archive independently of server retention", async () => {
  const sessionPath = join(extensionDirectory, "capture-session.js");
  const { CaptureSession } = await import(`${pathToFileURL(sessionPath).href}?archive-test=${Date.now()}`);
  const stream = { getTracks: () => [] };
  const recorder = { start() {}, stop() { this.onstop?.(); } };
  const socket = { readyState: 1, send() {}, close() {} };
  const completedSnapshots = [];
  const session = new CaptureSession({
    createCapturedStream: async () => stream,
    createAudioOutput: async () => ({ close: async () => {} }),
    createRecorder: () => recorder,
    createWebSocket: () => socket,
    publish: () => {},
    onEnded: async (snapshot) => completedSnapshots.push(snapshot),
  });

  await session.start({ streamId: "stream-42", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 42 });
  socket.onmessage({ data: JSON.stringify({ type: "config", useAudioWorklet: false }) });
  socket.onmessage({
    data: JSON.stringify({
      lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "Начало встречи" }],
    }),
  });
  socket.onmessage({
    data: JSON.stringify({
      lines: [{ start: "00:05:01.00", end: "00:05:02.00", speaker: 2, text: "Поздняя реплика" }],
    }),
  });

  assert.ok(session.snapshot.transcript, "session snapshot must expose the local export archive");
  assert.deepEqual(session.snapshot.transcript.lines, [
    { start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "Начало встречи" },
    { start: "00:05:01.00", end: "00:05:02.00", speaker: 2, text: "Поздняя реплика" },
  ]);

  await session.stop();
  socket.onmessage({ data: JSON.stringify({ type: "ready_to_stop" }) });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(completedSnapshots.length, 1);
  assert.equal(completedSnapshots[0].finalized, true);
  assert.equal(completedSnapshots[0].lines.length, 2);
});

test("background keeps the retained transcript when a new capture starts", async () => {
  const { getRuntimeMessageHandler, sessionStorage } = await createBackgroundHarness();
  const runtimeMessageHandler = getRuntimeMessageHandler();
  const previous = { lines: [{ text: "Предыдущая встреча" }] };
  sessionStorage.lastTranscript = previous;

  runtimeMessageHandler({ target: "background", type: "session-started" });
  await new Promise((resolve) => setImmediate(resolve));

  // A capture starting is not evidence the previous meeting was exported.
  assert.deepEqual(plain(sessionStorage.lastTranscript), plain(previous));
});

test("a transcript handed over on tab switch is stored without ending the new session", async () => {
  const { calls, getRuntimeMessageHandler, sessionStorage } = await createBackgroundHarness();
  const runtimeMessageHandler = getRuntimeMessageHandler();
  const carried = {
    schemaVersion: 1,
    finalized: false,
    lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "Час работы" }],
  };
  sessionStorage.activeCaptureTabId = 7;

  runtimeMessageHandler({
    target: "background",
    type: "transcript-preempted",
    completedTranscript: carried,
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(plain(sessionStorage.lastTranscript), carried);
  assert.equal(sessionStorage.activeCaptureTabId, 7, "the replacement capture must keep its tab registration");
  assert.ok(
    !calls.some((call) => call.type === "close-offscreen"),
    "the offscreen document the new capture needs must stay open",
  );
});

test("a running session refuses a second start", async () => {
  const { session } = await startedSession();
  await assert.rejects(
    session.start({ streamId: "t", websocketUrl: "ws://127.0.0.1:8001/asr", sourceTabId: 2 }),
    /already recording/,
  );
  assert.equal(session.snapshot.state, "recording");
});

test("an earlier meeting replaces its own copy and stays offered", async () => {
  const harness = await createBackgroundHarness();
  const ask = (message) => new Promise((resolve) => {
    harness.getRuntimeMessageHandler()({ target: "background", ...message }, {}, resolve);
  });
  const earlier = (text) => ({ sessionId: "a", title: "A", finalized: true, lines: [{ text }] });
  harness.sessionStorage.activeCaptureTabId = 7;
  harness.sessionStorage.lastTranscript = { ...earlier("half"), finalized: false };
  assert.deepEqual(await ask({ type: "meeting-finished", completedTranscript: earlier("whole") }), { saved: true });
  assert.equal(harness.sessionStorage.lastTranscript.lines[0].text, "whole");
  const [saved] = Object.values(harness.localStorage).flat().filter((entry) => entry?.id);
  assert.deepEqual([saved.id, saved.finalized, saved.offered], ["a", true, true]);

  harness.sessionStorage.lastTranscript = { sessionId: "b", lines: [] };
  await ask({ type: "meeting-finished", completedTranscript: earlier("whole") });
  assert.equal(harness.sessionStorage.lastTranscript.sessionId, "b", "a later meeting stays on the panel");

  const closed = () => harness.calls.filter((call) => call.type === "close-offscreen").length;
  const close = async () => {
    harness.getRuntimeMessageHandler()({ target: "background", type: "close-offscreen" });
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  await close();
  assert.equal(closed(), 0, "a recording is running");
  delete harness.sessionStorage.activeCaptureTabId;
  const { chrome } = globalThis;
  const streamId = chrome.tabCapture.getMediaStreamId;
  let release;
  chrome.tabCapture.getMediaStreamId = (options) => new Promise((resolve) => { release = () => resolve(streamId(options)); });
  const starting = harness.getActionClickHandler()({ id: 9, windowId: 7 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await close();
  assert.equal(closed(), 0, "a recording is on its way to the document");
  release();
  await starting;
  assert.equal(closed(), 0, "the recording has started");
  delete harness.sessionStorage.activeCaptureTabId;
  await close();
  assert.equal(closed(), 1);

  let fail;
  chrome.tabCapture.getMediaStreamId = () => new Promise((_, reject) => { fail = () => reject(new Error("refused")); });
  const failing = harness.getActionClickHandler()({ id: 9, windowId: 7 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await close();
  assert.equal(closed(), 1);
  fail();
  await failing;
  assert.equal(closed(), 2, "nothing started, so the document closes after all");

  chrome.storage.local.set = async () => { throw new Error("quota"); };
  assert.deepEqual(await ask({ type: "session-ended", keepOffscreen: true, completedTranscript: earlier("whole") }), { saved: false });
});

test("an ending meeting leaves the registration of the next one alone", async () => {
  const harness = await createBackgroundHarness();
  harness.sessionStorage.activeCaptureTabId = 2;
  const end = (sourceTabId) => new Promise((resolve) => {
    harness.getRuntimeMessageHandler()({ target: "background", type: "session-ended", sourceTabId, keepOffscreen: true }, {}, resolve);
  });
  assert.deepEqual(await end(1), { saved: true });
  assert.equal(harness.sessionStorage.activeCaptureTabId, 2);
  await end(2);
  assert.equal(harness.sessionStorage.activeCaptureTabId, undefined);
});

test("a meeting cut off by a lost connection stays offered for recovery", async () => {
  const harness = await createBackgroundHarness();
  try {
    const finish = (sessionId, finalized) => new Promise((resolve) => {
      const transcript = { sessionId, title: "t", finalized, lines: [{ text: "речь" }] };
      const message = { target: "background", type: "session-ended", completedTranscript: transcript };
      harness.getRuntimeMessageHandler()(message, {}, resolve);
      setTimeout(resolve, 20);
    });
    await finish("lost", false);
    await finish("done", true);
    const saved = Object.values(harness.localStorage).flat().filter((entry) => entry?.id);
    assert.deepEqual(saved.map(({ id, finalized }) => [id, finalized]), [["done", true], ["lost", false]]);
  } finally {
    harness.restore();
  }
});

test("background persists the finalized transcript before closing the offscreen document", async () => {
  const { calls, getRuntimeMessageHandler, sessionStorage } = await createBackgroundHarness();
  const runtimeMessageHandler = getRuntimeMessageHandler();
  const completedTranscript = {
    schemaVersion: 1,
    finalized: true,
    lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: 1, text: "Итог встречи" }],
  };
  sessionStorage.activeCaptureTabId = 42;

  runtimeMessageHandler({
    target: "background",
    type: "session-ended",
    completedTranscript,
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(plain(sessionStorage.lastTranscript), completedTranscript);
  assert.equal(sessionStorage.activeCaptureTabId, undefined);
  assert.ok(calls.some((call) => call.type === "close-offscreen"));
});

test("offscreen delegates lifecycle storage to the background worker", () => {
  const offscreenSource = readExtensionFile("offscreen.js");

  assert.doesNotMatch(offscreenSource, /chrome\.storage\.session/);
  assert.match(offscreenSource, /type: "session-started"/);
  const meetingsSource = readExtensionFile("capture-meetings.js");
  assert.doesNotMatch(meetingsSource, /chrome\./);
  assert.match(meetingsSource, /type: "session-ended"/);
});

test("side panel lets the reader enlarge and reduce the transcript font", async () => {
  const harness = await createSidePanelHarness();
  try {
    const increaseButton = harness.elements.get("increaseFontButton");
    const decreaseButton = harness.elements.get("decreaseFontButton");

    assert.equal(harness.rootStyleValues.get("--transcript-font-size"), "18px");
    assert.equal(increaseButton.disabled, false);
    assert.equal(decreaseButton.disabled, false);

    await increaseButton.trigger("click");
    assert.equal(harness.rootStyleValues.get("--transcript-font-size"), "20px");
    assert.equal(harness.localStorage.transcriptFontSize, 20);
    assert.match(harness.elements.get("transcriptFontSizeLabel").textContent, /20/);

    await decreaseButton.trigger("click");
    assert.equal(harness.rootStyleValues.get("--transcript-font-size"), "18px");
    assert.equal(harness.localStorage.transcriptFontSize, 18);
  } finally {
    harness.restore();
  }
});
