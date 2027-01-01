import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const extensionDirectory = dirname(testDirectory);
const archivePath = join(extensionDirectory, "transcript-archive.js");

async function loadTranscriptArchive() {
  assert.ok(existsSync(archivePath), "the extension needs a transcript archive of its own");
  return import(`${pathToFileURL(archivePath).href}?test=${Date.now()}`);
}

function line(startSeconds, endSeconds, text, speaker = 1) {
  const format = (seconds) => {
    const centiseconds = Math.round(seconds * 100) % 100;
    const whole = Math.floor(seconds);
    return `${Math.floor(whole / 3600)}:${String(Math.floor(whole / 60) % 60).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
  };
  return { start: format(startSeconds), end: format(endSeconds), speaker, text };
}

test("tail returns the most recent lines without cloning the whole archive", async () => {
  const { TranscriptArchive } = await loadTranscriptArchive();
  const archive = new TranscriptArchive();
  archive.replace(Array.from({ length: 10 }, (_, index) => line(index * 4, index * 4 + 4, `Реплика ${index}`)));

  assert.deepEqual(archive.tail(3).map((entry) => entry.text), ["Реплика 7", "Реплика 8", "Реплика 9"]);
  assert.equal(archive.tail(50).length, 10, "asking for more lines than exist returns everything");
  assert.equal(archive.tail(0).length, 0);
});

test("Markdown export contains the complete archive and marks an unfinished tail", async () => {
  const { formatTranscriptMarkdown, makeTranscriptFilename } = await loadTranscriptArchive();
  const lines = Array.from({ length: 301 }, (_, index) => {
    const totalSeconds = 300 + index;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return {
      start: `00:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.00`,
      end: `00:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.50`,
      speaker: 1,
      text: index === 0 ? "# <script>alert(1)</script> **не разметка**" : `Реплика ${index}`,
    };
  });

  const markdown = formatTranscriptMarkdown({
    startedAt: "2026-08-16T10:00:00.000Z",
    endedAt: null,
    exportedAt: new Date("2026-08-16T10:05:00.000Z"),
    finalized: false,
    lines,
    bufferTranscription: "Незавершённая реплика",
  });

  assert.match(markdown, /# Meeting transcript/);
  assert.match(markdown, /Draft: Pikov LiveSTT has not made the final text yet/);
  assert.match(markdown, /Реплика 300/);
  assert.match(markdown, /&lt;script&gt;/);
  assert.doesNotMatch(markdown, /<script>/i);
  assert.match(markdown, /## Unconfirmed text/);
  assert.match(markdown, /Незавершённая реплика/);
});

test("ordinary speech punctuation survives the export unescaped", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const markdown = formatTranscriptMarkdown({
    lines: [line(0, 4, "IT-отдел (3 человека) отвечает за 1С — согласуем до 15.09.")],
  });

  assert.match(markdown, /IT-отдел \(3 человека\) отвечает за 1С — согласуем до 15\.09\./);
  assert.doesNotMatch(markdown, /\\\(/, "parentheses must not be backslash-escaped");
  assert.doesNotMatch(markdown, /\\-/, "dashes must not be backslash-escaped");
});

test("a single-speaker transcript is not labelled Speaker 1 on every paragraph", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const markdown = formatTranscriptMarkdown({
    lines: [line(0, 4, "Первая мысль."), line(4, 8, "Вторая мысль.")],
  });

  assert.doesNotMatch(markdown, /Speaker 1/, "one speaker means the label carries no information");
});

test("two speakers are labelled and each change opens a new block", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const markdown = formatTranscriptMarkdown({
    lines: [line(0, 4, "Вопрос.", 1), line(4, 8, "Ответ.", 2), line(8, 12, "Уточнение.", 1)],
  });

  assert.match(markdown, /\*\*Speaker 1 · 0:00\*\*/);
  assert.match(markdown, /\*\*Speaker 2 · 0:04\*\*/);
  assert.equal(markdown.match(/\*\*Speaker 1/g).length, 2, "returning to a speaker opens a new block");
});

test("an hour of uninterrupted speech is broken into readable paragraphs", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const sentence = "Обсудили распределение задач между командами на следующий квартал. ";
  const markdown = formatTranscriptMarkdown({ lines: [line(0, 3600, sentence.repeat(80).trim())] });

  const body = markdown.split("## Text")[1];
  const paragraphs = body.split("\n\n").filter((block) => block.trim());
  assert.ok(paragraphs.length > 5, `one archive entry must not become one wall of text (got ${paragraphs.length})`);
  assert.ok(
    paragraphs.every((block) => block.length < 1200),
    "no paragraph should be unreadably long",
  );
});

test("recorded stretches become named headings in the export", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const at = (hour, minute) => new Date(2026, 7, 16, hour, minute).toISOString();

  const markdown = formatTranscriptMarkdown({
    finalized: true,
    segments: [
      { index: 1, startedAt: at(20, 10), title: "Разбор инцидента", fromServerTime: "" },
      { index: 2, startedAt: at(20, 41), title: "Настройка SIEM", fromServerTime: "0:04:00.00" },
    ],
    lines: [line(0, 120, "Первый ролик."), line(240, 360, "Второй ролик.")],
  });

  assert.match(markdown, /### 20:10 — Разбор инцидента/);
  assert.match(markdown, /### 20:41 — Настройка SIEM/);
  assert.ok(
    markdown.indexOf("Первый ролик.") < markdown.indexOf("### 20:41"),
    "each line must sit under the stretch it was recorded in",
  );
});

test("a single stretch adds no heading at all", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const markdown = formatTranscriptMarkdown({
    segments: [{ index: 1, startedAt: new Date().toISOString(), title: "Встреча", fromServerTime: "" }],
    lines: [line(0, 4, "Единственный фрагмент.")],
  });

  assert.doesNotMatch(markdown, /^### /m, "one uninterrupted recording needs no sub-headings");
});

test("the plain-text format carries no Markdown decoration", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const markdown = formatTranscriptMarkdown({
    lines: [line(0, 4, "Текст со * звёздочкой и _подчёркиванием_.")],
    format: "plain",
  });

  assert.doesNotMatch(markdown, /^#/m);
  assert.doesNotMatch(markdown, /\\/, "plain text must not contain escape backslashes");
  assert.match(markdown, /Текст со \* звёздочкой и _подчёркиванием_\./);
});

test("the timestamped format is still available for those who want it", async () => {
  const { formatTranscriptMarkdown } = await loadTranscriptArchive();
  const markdown = formatTranscriptMarkdown({
    lines: [line(65, 70, "Реплика с меткой.")],
    format: "timestamps",
  });

  assert.match(markdown, /- \*\*\[1:05–1:10 · Speaker 1\]:\*\* Реплика с меткой\./);
});

test("the filename uses local time and the meeting name", async () => {
  const { makeTranscriptFilename, sanitizeFilenamePart } = await loadTranscriptArchive();

  // Built from local components, so the expectation holds in any timezone.
  const at = new Date(2026, 7, 16, 14, 5, 0);
  assert.equal(makeTranscriptFilename(at, "Контур.Толк — планёрка"), "2026-08-16 14-05 Контур.Толк — планёрка.md");
  assert.equal(makeTranscriptFilename(at, ""), "2026-08-16 14-05 transcript.md");

  assert.equal(sanitizeFilenamePart('отчёт: "итоги"/2026?'), "отчёт итоги 2026");
  assert.equal(sanitizeFilenamePart("CON"), "CON_", "Windows reserved device names must not be produced");
  assert.equal(sanitizeFilenamePart("имя."), "имя", "Windows rejects trailing dots");
  assert.ok(sanitizeFilenamePart("я".repeat(200)).length <= 60);
});

test("single phrases and selections copy cleanly", async () => {
  const { formatLineForCopy, formatLinesForCopy } = await loadTranscriptArchive();
  const first = line(65, 70, "Первая реплика.");
  const second = line(70, 75, "Вторая реплика.");

  assert.equal(formatLineForCopy(first), "Первая реплика.");
  assert.equal(formatLineForCopy(first, { withTimestamp: true }), "[1:05] Первая реплика.");
  assert.equal(
    formatLinesForCopy([first, second], { markdown: false }),
    "[1:05] Первая реплика.\n[1:10] Вторая реплика.",
  );
  // Individually picked phrases stay individually labelled, even when they sit
  // next to each other: the reader chose them as separate items.
  const selection = formatLinesForCopy([first, second]);
  assert.match(selection, /\*\*1:05\*\*/);
  assert.match(selection, /\*\*1:10\*\*/);
  assert.doesNotMatch(selection, /Первая реплика\. Вторая реплика\./);
  assert.equal(formatLinesForCopy([]), "");
});

test("the text of the program replaces the one before, and lines that begin together both stay", async () => {
  const { TranscriptArchive, toTimestamp } = await loadTranscriptArchive();
  const archive = new TranscriptArchive();
  const said = (start, speaker, text) => ({ start: toTimestamp(start), end: toTimestamp(start + 1), speaker, text });
  archive.replace([said(1, "?", "one"), said(3, "?", "two")]);
  archive.replace([said(1, "1", "One"), said(1, "me", "yes"), said(5, "2", " ")]);
  assert.deepEqual(archive.lines.map(({ start, speaker, text }) => [start, speaker, text]), [["0:00:01.000", "1", "One"], ["0:00:01.001", "me", "yes"]]);
  assert.equal(toTimestamp(3723.4567), "1:02:03.457");
});

test("the microphone and a voice that is not known yet have names of their own", async () => {
  const { speakerName } = await loadTranscriptArchive();
  assert.deepEqual(["me", "?", "2", 1].map(speakerName), ["Me", "Unknown speaker", "Speaker 2", "Speaker 1"]);
});
