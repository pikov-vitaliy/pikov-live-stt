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

async function createBackgroundHarness({ state = null, tabFree = false, refusal = null } = {}) {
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
        return message.type === "get-state" && state ? { snapshot: { state, diagnostics: { tabFree } } } : undefined;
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
        if (refusal) throw new Error(refusal);
        return `stream-${targetTabId}`;
      },
    },
    tabs: {
      get: async (id) => ({ id, title: "Weekly" }),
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

async function createSidePanelHarness(saved = {}, { lastTranscript = null, stored = [], live = null, loading = null } = {}) {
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
      setAttribute() {},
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
    "programAddress",
    "programKey",
    "saveConnectionButton",
    "connectionStatus",
    "keyField",
    "keyHint",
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
    "recordButton",
    "pauseButton",
    "resumeButton",
    "clearScreenButton",
    "microphoneToggle",
    "microphoneStatus",
    "languageButton",
    "themeButton",
  ]) {
    elements.set(id, makeElement());
  }

  const sessionStorage = lastTranscript ? { lastTranscript } : {};
  const harnessState = {};
  const copied = [];
  const messages = [];

  const chrome = {
    tabs: { query: async (which) => { messages.push({ type: "query", which }); return [{ id: 42 }]; } },
    permissions: { request: async ({ origins }) => { messages.push({ type: "permission", origins }); return !origins[0].includes("refused"); } },
    runtime: {
      onMessage: { addListener(handler) { panelMessageHandler = handler; } },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === "get-state") return live;
        return message.type === "list-saved-transcripts" ? { sessions: stored } : undefined;
      },
    },
    storage: {
      onChanged: { addListener(handler) { harnessState.storageChanged = handler; } },
      local: {
        get: async (defaults) => { await loading; return { ...defaults, ...localStorage }; },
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
    body: { dataset: {}, append() {} },
    documentElement: {
      dataset: {},
      style: {
        setProperty(name, value) { rootStyleValues.set(name, value); },
      },
    },
    getElementById: (id) => elements.get(id),
    createElement: makeElement,
    createElementNS: makeElement,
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
    storageChanged: (...change) => harnessState.storageChanged(...change),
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

/** Press Record in the panel of this tab. */
const record = (harness, tabId) => new Promise((resolve) => {
  assert.equal(harness.getRuntimeMessageHandler()({ target: "background", type: "record", tabId }, {}, resolve), true);
});
const starts = ({ calls }) => calls.filter(({ message }) => message?.type === "start").map(({ message }) => message);

test("a click on the icon opens the panel and records nothing", async () => {
  const harness = await createBackgroundHarness();
  try {
    await harness.getActionClickHandler()({ id: 42, windowId: 7 });
    assert.deepEqual(plain(harness.calls), [
      { type: "open-side-panel", options: { tabId: 42 } },
      { type: "set-side-panel", options: { tabId: 42, path: "sidepanel.html", enabled: true } },
      { type: "message", message: { target: "ui", type: "tab-opened" } },
    ]);
  } finally {
    harness.restore();
  }
});

test("Record captures the tab of the panel", async () => {
  const harness = await createBackgroundHarness();
  try {
    await Promise.all([record(harness, 42), record(harness, 42)]);
    const sessionId = harness.sessionStorage.activeCaptureId;
    assert.match(sessionId, /^session-\d+$/);
    assert.deepEqual(plain(harness.calls.find((call) => call.type === "create-offscreen")?.options), {
      url: "offscreen.html",
      reasons: ["USER_MEDIA"],
      justification: "Capture the selected conference tab for local transcription.",
    });
    assert.deepEqual(plain(starts(harness)), [{
      target: "offscreen",
      title: "Weekly",
      language: "en",
      type: "start",
      withMicrophone: false,
      streamId: "stream-42",
      sourceTabId: 42,
      sessionId,
      address: "http://127.0.0.1:47610",
      access: "",
    }], "two quick presses are one recording");
    assert.equal(harness.sessionStorage.activeCaptureTabId, 42);
  } finally {
    harness.restore();
  }
});

test("Record starts nothing while a recording runs, and starts the next one while the last text is made", async () => {
  for (const [state, tabFree, started] of [["recording", false, 0], ["stopping", false, 0], ["stopping", true, 1], ["idle", true, 1]]) {
    const harness = await createBackgroundHarness({ state, tabFree });
    try {
      await record(harness, 7);
      assert.equal(starts(harness).length, started, `${state} ${tabFree}`);
    } finally {
      harness.restore();
    }
  }
});

test("a tab that Chrome does not give is explained", async () => {
  for (const [refusal, told] of [
    ["Extension has not been invoked for the current page (see activeTab permission).", /Click the Pikov LiveSTT icon on the tab/],
    ["Cannot capture a tab with an active stream.", /active stream/],
  ]) {
    const harness = await createBackgroundHarness({ refusal });
    try {
      await record(harness, 7);
      assert.deepEqual(starts(harness), []);
      assert.equal(harness.sessionStorage.activeCaptureTabId, undefined);
      assert.match(harness.calls.find(({ message }) => message?.type === "error").message.error, told);
      assert.ok(harness.calls.some(({ message }) => message?.type === "close-when-done"), "a document opened for nothing closes");
      await record(harness, 7);
      assert.equal(harness.calls.filter(({ type }) => type === "get-stream-id").length, 2, "it can be tried again");
    } finally {
      harness.restore();
    }
  }
});

test("the panel shows one main button: Record, Pause or Resume", async () => {
  const harness = await createSidePanelHarness();
  try {
    const shown = () => ["recordButton", "pauseButton", "resumeButton"].filter((id) => !harness.elements.get(id).hidden);
    await settleRender();
    assert.deepEqual(shown(), ["recordButton"]);
    for (const [state, button, finish, tabFree = false] of [["connecting", "pauseButton", true], ["recording", "pauseButton", true], ["paused", "resumeButton", true], ["stopping", "pauseButton", false], ["stopping", "recordButton", false, true], ["idle", "recordButton", false]]) {
      harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state, status: "", diagnostics: { tabFree } } });
      assert.deepEqual([shown(), !harness.elements.get("stopButton").disabled], [[button], finish], state);
    }
    await harness.elements.get("recordButton").trigger("click");
    assert.deepEqual(harness.messages.slice(-2), [
      { type: "query", which: { active: true, currentWindow: true } },
      { target: "background", type: "record", tabId: 42 },
    ]);
    assert.equal(harness.elements.get("recordButton").disabled, false);
  } finally {
    harness.restore();
  }
});

test("a new capture snapshot clears the previous meeting text from the side panel", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    panelMessageHandler({
      target: "ui",
      type: "transcript",
      transcript: {
        lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: "1", text: "прошлая встреча" }],
      },
    });
    // Live updates are coalesced into one frame instead of redrawing 20x/s.
    await settleRender();
    assert.equal(harness.elements.get("transcript").children.length, 1);

    panelMessageHandler({
      target: "ui",
      type: "session-state",
      snapshot: { state: "connecting", status: "Новая встреча" },
    });

    assert.equal(harness.elements.get("transcript").children.length, 0);
  } finally {
    harness.restore();
  }
});

test("a screen cleared in one meeting hides nothing of the next", async () => {
  const harness = await createSidePanelHarness();
  try {
    const show = async (sessionId) => {
      const transcript = { sessionId, lines: [{ start: "0:00:01.000", end: "0:00:09.000", speaker: "1", text: "Hello" }] };
      harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state: "recording", status: "", transcript } });
      await settleRender();
      return harness.elements.get("transcript").children.length;
    };
    assert.equal(await show("one"), 1);
    await harness.elements.get("clearScreenButton").trigger("click");
    await settleRender();
    assert.equal(await show("one"), 0);
    assert.equal(await show("two"), 1);
  } finally {
    harness.restore();
  }
});

test("a permission that comes late switches on only the microphone it was asked for", async () => {
  const source = readFileSync(new URL("../requestPermissions.js", import.meta.url), "utf8").replace(/^import .*$/gm, "");
  for (const [wanted, search, sent] of [[true, "?for=s1", [["microphone", "s1"]]], [false, "?for=s1", []], [true, "?for=", []]]) {
    const messages = [], element = { addEventListener() {} };
    const chrome = {
      storage: { local: { get: async (defaults) => ({ ...defaults, recordMicrophone: wanted }) } },
      runtime: { sendMessage: async ({ type, sessionId }) => { messages.push([type, sessionId]); } },
    };
    const navigator = { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } };
    new Function("chrome", "navigator", "document", "location", "setTimeout", "setLanguage", "translatePage", "themeAt", "t", source)(
      chrome, navigator, { getElementById: () => element, documentElement: { dataset: {} } }, { search }, () => {}, () => {}, () => {}, () => "dark", (text) => text,
    );
    await settleRender();
    assert.deepEqual(messages, sent);
  }
});

test("clearing the screen drops what was said and keeps only what follows", async () => {
  const harness = await createSidePanelHarness();
  try {
    const panelMessageHandler = harness.panelMessageHandler();
    const transcript = harness.elements.get("transcript");
    const textOf = (row) => row.children[1].textContent;

    // A line grows while someone speaks. Its start does not move.
    panelMessageHandler({
      target: "ui",
      type: "transcript",
      transcript: { lines: [{ start: "0:00:00.00", end: "0:00:04.00", speaker: "1", text: "Первая часть." }] },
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
      transcript: { lines: [{ start: "0:00:00.00", end: "0:00:10.00", speaker: "1", text: "Первая часть. Вторая часть." }] },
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
      transcript: { lines: [{ start: "0:00:00.00", end: "0:00:04.00", speaker: "1", text: "Старое." }] },
    });
    await settleRender();
    await harness.elements.get("clearScreenButton").trigger("click");
    await settleRender();

    panelMessageHandler({
      target: "ui",
      type: "transcript",
      transcript: {
        lines: [
          { start: "0:00:00.00", end: "0:00:04.00", speaker: "1", text: "Старое." },
          { start: "0:00:20.00", end: "0:00:24.00", speaker: "1", text: "Новое после очистки." },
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
    // scratch on every update.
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
      snapshot: { state: "recording", status: "Идёт запись" },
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

    toggle.checked = false;
    await toggle.trigger("change");
    assert.deepEqual(harness.messages.at(-1), { target: "offscreen", type: "microphone", on: false }, "the running recording follows at once");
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
      snapshot: { state: "recording", status: "Recording the tab. Pikov LiveSTT writes the text." },
    });
    assert.equal(harness.elements.get("status").textContent, "Идёт запись вкладки. Текст пишет Pikov LiveSTT.");
    const button = harness.elements.get("languageButton");
    assert.equal(button.textContent, "English");
    assert.equal(button.disabled, true, "one meeting is written in one language");
    harness.panelMessageHandler()({ target: "ui", type: "file-status", status: { attached: true, error: null } });
    harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state: "idle", status: "" } });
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
    const snapshot = { sessionId: id, title: id, finalized, lines: [{ start: "0:00:01", end: "0:00:02", speaker: "1", text: `text of ${id}` }] };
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
  const transcript = (id) => ({ sessionId: id, title: id, finalized: true, endedAt: "2026-08-16T12:00:00Z", lines: [{ start: "0:00:01", end: "0:00:02", speaker: "1", text: `text of ${id}` }] });
  const live = { snapshot: { state: "idle", status: "", transcript: transcript("shown") }, file: { attached: false }, unsaved: [transcript("only copy")] };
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
            { start: "00:00:01.00", end: "00:00:02.00", speaker: "1", text: "Начало встречи" },
            { start: "01:00:01.00", end: "01:00:02.00", speaker: "2", text: "Итог встречи" },
          ],
        },
      },
    });

    await harness.elements.get("copyMarkdownButton").trigger("click");

    assert.equal(harness.copied.length, 1);
    assert.match(harness.copied[0], /# Meeting transcript/);
    assert.match(harness.copied[0], /Начало встречи/);
    assert.match(harness.copied[0], /Итог встречи/);
    assert.match(harness.copied[0], /Final text/);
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
          lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: "1", text: "Сохранить меня" }],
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

test("a transcript handed over on tab switch is stored without ending the new session", async () => {
  const { calls, getRuntimeMessageHandler, sessionStorage } = await createBackgroundHarness();
  const runtimeMessageHandler = getRuntimeMessageHandler();
  const carried = {
    schemaVersion: 1,
    finalized: false,
    lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: "1", text: "Час работы" }],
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
  const starting = record(harness, 9);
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
  const failing = record(harness, 9);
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
  // The same tab, recorded once more.
  Object.assign(harness.sessionStorage, { activeCaptureTabId: 2, activeCaptureId: "second" });
  const end = (sessionId) => new Promise((resolve) => {
    harness.getRuntimeMessageHandler()({ target: "background", type: "session-ended", completedTranscript: { sessionId, lines: [] }, keepOffscreen: true }, {}, resolve);
  });
  assert.deepEqual(await end("first"), { saved: true });
  assert.equal(harness.sessionStorage.activeCaptureTabId, 2);
  await end("second");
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
    sessionId: "a",
    lines: [{ start: "00:00:01.00", end: "00:00:02.00", speaker: "1", text: "Итог встречи" }],
  };
  Object.assign(sessionStorage, { activeCaptureTabId: 42, activeCaptureId: "a" });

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

test("the badge follows a recording that is paused or stopped in the program", async () => {
  const harness = await createBackgroundHarness();
  const told = async (state, sessionId) => {
    harness.getRuntimeMessageHandler()({ target: "background", type: "capture-state", state, sessionId });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return harness.calls.filter(({ type }) => type === "badge").at(-1)?.text;
  };
  Object.assign(harness.sessionStorage, { activeCaptureTabId: 7, activeCaptureId: "b" });
  assert.equal(await told("recording", "b"), "REC");
  assert.equal(await told("paused", "b"), "II");
  assert.equal(await told("idle", "a"), "II", "an earlier meeting does not touch it");
  assert.equal(harness.sessionStorage.activeCaptureTabId, 7);
  assert.equal(await told("stopping", "b"), "");
  assert.equal(harness.sessionStorage.activeCaptureTabId, undefined, "the tab can be recorded again");
  harness.restore();
});

test("an empty transcript says what is missing", async () => {
  for (const [diagnostics, pattern] of [
    [{ live: true, tabOn: true, tabHeard: false }, /No sound has come from the tab/],
    [{ live: true, tabOn: true, tabHeard: true }, /first words appear/],
    [{ live: true, tabOn: false, tabHeard: true }, /Only the microphone/],
    [{ live: false, tabOn: true, tabHeard: true }, /live text is off/],
    [{ live: false, tabOn: true, tabHeard: true, problem: "no model" }, /no model/],
  ]) {
    const harness = await createSidePanelHarness();
    try {
      harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state: "recording", status: "", diagnostics, transcript: { sessionId: "a", lines: [] } } });
      await settleRender();
      assert.match(harness.elements.get("emptyHint").textContent, pattern);
    } finally {
      harness.restore();
    }
  }
});

test("a cleared screen stays clear when the program corrects what was said, and the final text is shown whole", async () => {
  const harness = await createSidePanelHarness();
  try {
    const rows = () => harness.elements.get("transcript").children.map((row) => row.children[1].textContent);
    const show = async (texts, finalized = false) => {
      const lines = texts.map((text, index) => ({ start: `0:00:0${index * 2}.000`, end: `0:00:0${index * 2 + 2}.000`, speaker: "1", text }));
      harness.panelMessageHandler()({ target: "ui", type: "transcript", transcript: { sessionId: "a", finalized, lines } });
      await settleRender();
    };
    await show(["one", "two"]);
    await harness.elements.get("clearScreenButton").trigger("click");
    await settleRender();
    await show(["One, corrected", "two", "three"]);
    assert.deepEqual(rows(), ["three"]);
    await show(["One", "two", "three"], true);
    assert.deepEqual(rows(), ["One", "two", "three"]);
  } finally {
    harness.restore();
  }
});

test("Save and check keeps the address and the key and says whether the program answers", async () => {
  const harness = await createSidePanelHarness({ programAddress: "http://127.0.0.1:47610" });
  const asked = [];
  const { fetch } = globalThis;
  let answer = async () => Response.json({ protocol: 1, version: "1.4.1" });
  globalThis.fetch = async (url, { headers }) => { asked.push([url, headers["X-Access"]]); return answer(); };
  try {
    await settleRender();
    const [address, key, field, button, line] = ["programAddress", "programKey", "keyField", "saveConnectionButton", "connectionStatus"].map((id) => harness.elements.get(id));
    const press = async () => { await button.trigger("click"); return line.textContent; };
    assert.match(await press(), /^Saved\. Pikov LiveSTT 1\.4\.1 answers/);
    assert.deepEqual(asked.pop(), ["http://127.0.0.1:47610/hello", undefined]);
    assert.equal(harness.messages.some(({ type }) => type === "permission"), false, "this computer needs no permission");
    assert.equal(field.hidden, true);

    address.value = "http://192.168.5.1:47611/";
    await address.trigger("input");
    assert.deepEqual([field.hidden, line.textContent], [false, ""], "the key is asked for before anything is saved");
    assert.equal(harness.localStorage.programAddress, "http://127.0.0.1:47610");
    assert.match(await press(), /key is missing/);
    assert.deepEqual(harness.messages.at(-1), { type: "permission", origins: ["http://192.168.5.1/*"] });
    assert.equal(asked.length, 0);
    key.value = " secret ";
    assert.match(await press(), /^Saved/);
    assert.deepEqual(asked.pop(), ["http://192.168.5.1:47611/hello", "secret"]);
    assert.deepEqual([harness.localStorage.programAddress, harness.localStorage.programKey], ["http://192.168.5.1:47611", "secret"]);

    answer = async () => Response.json({ error: "The key does not match." }, { status: 403 });
    assert.equal(await press(), "Error: The key does not match.");
    answer = async () => { throw new TypeError("Failed to fetch"); };
    assert.match(await press(), /does not answer/);
    assert.equal(button.disabled, false);

    for (const [wrong, told] of [["http://refused:47611", /not allowed/], ["192.168.5.1", /Enter an address/]]) {
      address.value = wrong;
      await address.trigger("input");
      assert.match(await press(), told);
      assert.deepEqual([address.value, harness.localStorage.programAddress], [wrong, "http://192.168.5.1:47611"], "what was typed stays to be corrected");
    }
    const before = harness.messages.length;
    await harness.elements.get("recordButton").trigger("click");
    assert.equal(harness.messages.slice(before).some(({ type }) => type === "record"), false, "nothing is recorded into the wrong program");
    address.value = "http://localhost:47610";
    await address.trigger("input");
    await harness.elements.get("recordButton").trigger("click");
    assert.equal(harness.messages.at(-1).type, "record");
    assert.equal(harness.localStorage.programAddress, "http://localhost:47610", "Record saves what stands in the fields");
  } finally {
    globalThis.fetch = fetch;
    harness.restore();
  }
});

test("an address saved in the panel of one tab holds in the others", async () => {
  const harness = await createSidePanelHarness({ programAddress: "http://127.0.0.1:47610" });
  try {
    await settleRender();
    const [address, key, field, record, status] = ["programAddress", "programKey", "keyField", "recordButton", "status"].map((id) => harness.elements.get(id));
    const saved = { programAddress: "http://192.168.5.1:47611", programKey: "secret" };
    Object.assign(harness.localStorage, saved);
    harness.storageChanged({ programAddress: { newValue: "http://ignored" } }, "session");
    assert.equal(address.value, "http://127.0.0.1:47610");
    harness.storageChanged({ programAddress: { newValue: saved.programAddress }, programKey: { newValue: saved.programKey } }, "local");
    assert.deepEqual([address.value, key.value, field.hidden], [saved.programAddress, "secret", false]);
    await record.trigger("click");
    assert.deepEqual({ ...harness.localStorage }, saved, "Record does not bring the former address back");
    key.value = "typing";
    await key.trigger("input");
    harness.storageChanged({ programKey: { newValue: "other" } }, "local");
    assert.equal(key.value, "typing", "what is being typed is not replaced");

    harness.panelMessageHandler()({ target: "ui", type: "error", error: "refused" });
    harness.panelMessageHandler()({ target: "ui", type: "tab-opened" });
    assert.match(status.textContent, /^Ready/);
    harness.panelMessageHandler()({ target: "ui", type: "persistence-error", error: "quota" });
    harness.panelMessageHandler()({ target: "ui", type: "tab-opened" });
    assert.equal(status.textContent, "Error: quota", "another message stays");
  } finally {
    harness.restore();
  }
});

test("Record waits for the saved address and the state", async () => {
  let loaded;
  const harness = await createSidePanelHarness({}, { loading: new Promise((resolve) => { loaded = resolve; }) });
  try {
    await settleRender();
    const buttons = ["recordButton", "saveConnectionButton"].map((id) => harness.elements.get(id));
    harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state: "idle", status: "" } });
    assert.deepEqual(buttons.map(({ disabled }) => disabled), [true, true]);
    loaded();
    await settleRender();
    assert.deepEqual(buttons.map(({ disabled }) => disabled), [false, false]);
  } finally {
    harness.restore();
  }

  let fail;
  const broken = await createSidePanelHarness({}, { loading: new Promise((_, reject) => { fail = reject; }) });
  try {
    fail(new Error("storage is broken"));
    await settleRender();
    assert.deepEqual([broken.elements.get("status").textContent, broken.elements.get("status").className], ["Error: storage is broken", "bad"]);
  } finally {
    broken.restore();
  }
});

test("the panel is dark at night, and a choice is kept", async () => {
  const night = { value: "dark", until: Date.now() + 60_000 };
  const harness = await createSidePanelHarness({ theme: night });
  try {
    await settleRender();
    const { dataset } = globalThis.document.documentElement;
    assert.equal(dataset.theme, "dark");
    await harness.elements.get("themeButton").trigger("click");
    assert.deepEqual([dataset.theme, harness.localStorage.theme.value], ["light", "light"]);
    harness.panelMessageHandler()({ target: "ui", type: "session-state", snapshot: { state: "paused", status: "" } });
    assert.equal(globalThis.document.body.dataset.state, "paused");
  } finally {
    harness.restore();
  }
});

test("a late answer does not speak for an address typed since", async () => {
  const harness = await createSidePanelHarness();
  const { fetch } = globalThis;
  let answer;
  globalThis.fetch = () => new Promise((resolve) => { answer = () => resolve(Response.json({ protocol: 1, version: "1.4.1" })); });
  try {
    const [address, button, line, record] = ["programAddress", "saveConnectionButton", "connectionStatus", "recordButton"].map((id) => harness.elements.get(id));
    await settleRender();
    assert.deepEqual([button.disabled, record.disabled], [false, false]);
    const checking = button.trigger("click");
    await settleRender();
    assert.match(line.textContent, /^Checking/);
    address.value = "http://localhost:1";
    await address.trigger("input");
    answer();
    await checking;
    assert.equal(line.textContent, "");

    // The same for an address saved in the panel of another tab, and not for the one saved here.
    for (const [port, told] of [["2", ""], ["1", "Saved. Pikov LiveSTT 1.4.1 answers. You can press Record."]]) {
      address.value = "http://localhost:1";
      const again = button.trigger("click");
      await settleRender();
      harness.storageChanged({ programAddress: { newValue: `http://localhost:${port}` } }, "local");
      answer();
      await again;
      assert.equal(line.textContent, told);
    }

    // Typed while Chrome asks for its permission: kept, and still to be saved.
    let allow;
    harness.chrome.permissions.request = () => new Promise((resolve) => { allow = resolve; });
    address.value = "http://192.168.5.1:47611";
    await address.trigger("input");
    const saving = button.trigger("click");
    await settleRender();
    address.value = "http://localhost:3";
    await address.trigger("input");
    allow(true);
    await saving;
    assert.equal(address.value, "http://localhost:3");
    await record.trigger("click");
    assert.equal(harness.localStorage.programAddress, "http://localhost:3");
  } finally {
    globalThis.fetch = fetch;
    harness.restore();
  }
});

test("a pause that could not be ended says so", async () => {
  const harness = await createSidePanelHarness();
  try {
    await settleRender();
    const { sendMessage } = harness.chrome.runtime;
    harness.chrome.runtime.sendMessage = async (message) => (message.type === "resume-capture" ? { ok: false, error: "no answer" } : sendMessage(message));
    await harness.elements.get("resumeButton").trigger("click");
    await settleRender();
    assert.equal(harness.elements.get("status").textContent, "Error: no answer");
  } finally {
    harness.restore();
  }
});

test("a file chosen for one meeting is let go when the next one is shown", async () => {
  const harness = await createSidePanelHarness();
  const names = ["showSaveFilePicker", "indexedDB"], before = names.map((name) => globalThis[name]), written = [];
  const handle = {
    name: "one.md", queryPermission: async () => "granted", requestPermission: async () => "granted",
    createWritable: async () => ({ write: async (text) => written.push(text), close: async () => {} }),
  };
  globalThis.showSaveFilePicker = async () => handle;
  // The document that would write the file is gone; only the panel holds it.
  const request = (result) => { const one = { result }; setTimeout(() => { one.onupgradeneeded?.(); one.onsuccess?.(); }, 0); return one; };
  const table = { put: () => request(), delete: () => request(), get: () => request() };
  const transaction = () => { const one = { objectStore: () => table }; setTimeout(() => one.oncomplete?.(), 0); return one; };
  globalThis.indexedDB = { open: () => request({ objectStoreNames: { contains: () => true }, createObjectStore() {}, transaction, close() {} }) };
  try {
    await settleRender();
    const show = async (sessionId, text) => {
      harness.panelMessageHandler()({ target: "ui", type: "transcript", transcript: { sessionId, lines: [{ start: "0:00:01.000", end: "0:00:02.000", speaker: "1", text }] } });
      await settleRender();
    };
    await show("one", "First");
    await harness.elements.get("linkFileButton").trigger("click");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.match(harness.elements.get("fileStatus").textContent, /^Writing to one\.md/);
    await show("one", "First, longer");
    const count = written.length;
    assert.match(written.at(-1), /First, longer/);
    await show("two", "Second");
    assert.equal(written.length, count, "the file of the first meeting stays as it was");
    assert.match(harness.elements.get("fileStatus").textContent, /file is closed/);

    // The next meeting began while the user was choosing the file.
    let choose;
    globalThis.showSaveFilePicker = () => new Promise((resolve) => { choose = () => resolve(handle); });
    const choosing = harness.elements.get("linkFileButton").trigger("click");
    await settleRender();
    await show("three", "Third");
    choose();
    await choosing;
    assert.equal(written.length, count);

    // Or while the first text was being written.
    let finish;
    handle.createWritable = async () => ({ write: async (text) => written.push(text), close: () => new Promise((resolve) => { finish = resolve; }) });
    const writing = harness.elements.get("linkFileButton").trigger("click");
    await new Promise((resolve) => setTimeout(resolve, 20));
    choose();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await show("four", "Fourth");
    finish();
    await writing;
    assert.match(written.at(-1), /Third/);
    assert.ok(!harness.messages.some(({ type, sessionId }) => type === "file-attached" && sessionId !== "one"));
    assert.match(harness.elements.get("fileStatus").textContent, /file is closed/);
  } finally {
    names.forEach((name, i) => { if (before[i] === undefined) delete globalThis[name]; else globalThis[name] = before[i]; });
    harness.restore();
  }
});

test("the key goes only to another computer", async () => {
  for (const [programAddress, access] of [["http://192.168.5.1:47611", "secret"], ["http://localhost:47610", ""]]) {
    const harness = await createBackgroundHarness();
    Object.assign(harness.localStorage, { programAddress, programKey: "secret" });
    await record(harness, 1);
    assert.equal(harness.calls.find(({ message }) => message?.type === "start").message.access, access);
    harness.restore();
  }
});
