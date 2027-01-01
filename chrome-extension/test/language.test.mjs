import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { getLanguage, setLanguage, t, translatePage } from "../language.js";
import { formatTranscriptMarkdown, makeTranscriptFilename } from "../transcript-archive.js";

const extensionDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(extensionDirectory, name), "utf8").replaceAll("\r\n", "\n");
const CYRILLIC = /[А-Яа-яЁё]/;
const holes = (text) => (text.match(/\{\d\}/g) || []).sort().join();

/** Every English text the interface can show in Russian. */
function shownTexts() {
  const texts = new Set();
  for (const name of ["sidepanel.js", "requestPermissions.js", "transcript-archive.js", "transcript-view.js"]) {
    for (const [, literal] of read(name).matchAll(/\bt\(\s*("(?:[^"\\]|\\.)*")/g)) {
      texts.add(JSON.parse(literal));
    }
  }
  for (const name of ["sidepanel.html", "requestPermissions.html"]) {
    const page = read(name).replace(/<(script|style)[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, "");
    for (const [, text] of page.matchAll(/>([^<]+)</g)) texts.add(text.replace(/\s+/g, " ").trim());
    for (const [, text] of page.matchAll(/(?:aria-label|title)="([^"]+)"/g)) texts.add(text);
  }
  // What the capture and the background worker report; the panel translates it.
  for (const [, literal] of read("capture-session.js").matchAll(/(?:status = |finish\(|\? |: )("[A-Z][^"]+[.…]")/g)) {
    texts.add(JSON.parse(literal));
  }
  for (const text of ["", ".", "Русский", "Pikov LiveSTT", ".md", "ws://", "A−", "A+"]) texts.delete(text);
  return texts;
}

test("every text on the panel has a Russian counterpart with the same placeholders", () => {
  const texts = shownTexts();
  assert.ok(texts.size > 100, `only ${texts.size} texts found`);
  setLanguage("ru");
  const wrong = [...texts].filter((text) => !CYRILLIC.test(t(text)) || holes(t(text)) !== holes(text));
  setLanguage("en");
  assert.deepEqual(wrong, []);
});

test("Russian lives in the dictionary and on the language button only", () => {
  const files = readdirSync(extensionDirectory).filter((name) => /\.(js|html|json)$/.test(name) && name !== "language.js");
  assert.ok(files.length > 10);
  const found = files.flatMap((name) => read(name).split("\n").filter((line) => CYRILLIC.test(line)).map((line) => `${name}: ${line.trim()}`));
  assert.equal(found.length, 2, found.join("\n"));
  assert.ok(found.every((line) => line.includes("Русский")));
});

test("English is the default and an unknown language falls back to it", () => {
  assert.equal(getLanguage(), "en");
  assert.equal(t("Lines copied: {0}.", 3), "Lines copied: 3.");
  assert.equal(t("Transcribing: {0} chunks sent, {1} updates received.", 7, 2), "Transcribing: 7 chunks sent, 2 updates received.");
  setLanguage("de");
  assert.equal(getLanguage(), "en");
});

test("the detail of an error survives the translation", () => {
  setLanguage("ru");
  assert.equal(t("Could not open the file: {0}", "$& {0}"), "Не удалось подключить файл: $& {0}");
  assert.equal(t("Could not keep a copy of the transcript: disk $& full"), "Не удалось временно сохранить стенограмму: disk $& full");
  assert.equal(t("Some words: nobody translated"), "Some words: nobody translated");
  setLanguage("en");
});

test("the exported transcript follows the language of the panel", () => {
  const transcript = { title: "Plan", lines: [{ start: "0:00:01", end: "0:00:02", speaker: 1, text: "Hello." }], finalized: true };
  setLanguage("ru");
  const russian = formatTranscriptMarkdown(transcript);
  const name = makeTranscriptFilename(new Date(2026, 7, 16, 14, 5), "");
  setLanguage("en");
  assert.match(russian, /^# Стенограмма: Plan/);
  assert.match(russian, /## Текст/);
  assert.equal(name, "2026-08-16 14-05 стенограмма.md");
  assert.match(formatTranscriptMarkdown(transcript), /^# Transcript: Plan/);
});

test("fixed words of a page are replaced and the spacing around tags is kept", () => {
  const speech = { data: "Microphone", parentElement: { closest: (selector) => selector === ".line-text" } };
  const nodes = [speech, { data: "\n  Only a " }, { data: "ws://" }, { data: " address on localhost is allowed. A change applies to the next meeting.\n" }];
  const attributes = { "aria-label": "Microphone" };
  const button = { getAttribute: (key) => attributes[key], setAttribute: (key, value) => { attributes[key] = value; } };
  const page = {
    documentElement: { lang: "en" },
    createTreeWalker: () => { let index = 0; return { nextNode: () => nodes[index++] }; },
    querySelectorAll: (selector) => (selector === "[aria-label]" ? [button] : []),
  };
  translatePage(page);
  assert.equal(nodes[1].data, "\n  Only a ");
  setLanguage("ru");
  translatePage(page);
  setLanguage("en");
  assert.equal(nodes.slice(1).map((node) => node.data).join(""), " Разрешён только адрес ws:// на localhost. Изменение применяется к следующей встрече. ");
  assert.equal(speech.data, "Microphone", "what was said is not translated");
  assert.equal(page.documentElement.lang, "ru");
  assert.equal(attributes["aria-label"], "Микрофон");
});
