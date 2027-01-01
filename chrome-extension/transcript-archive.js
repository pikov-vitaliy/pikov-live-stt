import { t } from "./language.js";

function parseTimestamp(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    if (typeof value !== "string") {
        return Number.NaN;
    }

    const match = value.trim().match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
    if (!match) {
        return Number.NaN;
    }
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/** Seconds for a wire timestamp, or NaN. Exposed for callers that filter by time. */
export function toSeconds(value) {
    return parseTimestamp(value);
}

function normalizeText(value) {
    return String(value ?? "")
        .replace(/[\u0000-\u001F\u007F]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeLine(line) {
    if (!line || typeof line !== "object") {
        return null;
    }

    const speaker = String(line.speaker ?? "?");
    const text = normalizeText(line.text);
    if (!text) {
        return null;
    }

    return {
        start: String(line.start ?? ""),
        end: String(line.end ?? ""),
        speaker,
        text,
    };
}

/** Seconds as the archive keeps them: "1:02:03.450". */
export function toTimestamp(seconds) {
    const thousandths = Math.max(0, Math.round(Number(seconds) * 1000)) || 0;
    const pad = (number, length = 2) => String(number).padStart(length, "0");
    const whole = Math.floor(thousandths / 1000);
    return `${Math.floor(whole / 3600)}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}.${pad(thousandths % 1000, 3)}`;
}

/**
 * The text of one meeting as the program has sent it last. The program corrects
 * earlier lines, so the whole text is replaced every time.
 */
export class TranscriptArchive {
    constructor(lines = []) {
        this.replace(lines);
    }

    get lines() {
        return this.entries.map((line) => ({ ...line }));
    }

    get size() {
        return this.entries.length;
    }

    /** The last `count` lines, without copying the whole archive to get them. */
    tail(count) {
        return count > 0 ? this.entries.slice(-count).map((line) => ({ ...line })) : [];
    }

    clear() {
        this.entries = [];
    }

    replace(lines) {
        const taken = new Set();
        this.entries = (Array.isArray(lines) ? lines : []).map(normalizeLine).filter(Boolean);
        for (const line of this.entries) {
            // A line is known by its start. Two people can begin together.
            while (taken.has(line.start)) {
                line.start = toTimestamp((parseTimestamp(line.start) || 0) + 0.001);
            }
            taken.add(line.start);
        }
    }
}

/** Who spoke: "me" is the microphone, "?" is not known yet. */
export function speakerName(speaker) {
    if (speaker === "me") {
        return t("Me");
    }
    return speaker === "?" ? t("Unknown speaker") : t("Speaker {0}", speaker);
}

/**
 * Escape only what would otherwise change how the text renders. Speech is full
 * of parentheses, dashes and quotes; backslash-escaping all of them turns
 * "IT (3 people)" into "IT \(3 people\)" and makes the export
 * unpleasant to read and to paste anywhere that is not a Markdown renderer.
 * Angle brackets and ampersands stay escaped because an exported transcript may
 * well be rendered as HTML.
 */
function escapeMarkdownText(value) {
    return normalizeText(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/([\\`*_[\]])/g, "\\$1");
}

/** Markers only have meaning at the start of a line, so only neutralise them there. */
function escapeMarkdownBlock(value) {
    return escapeMarkdownText(value).replace(/^(\s*)([-+#>]|\d+\.)/, "$1\\$2");
}

function toDate(value) {
    if (!value) {
        return null;
    }
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function toIsoString(value) {
    const date = toDate(value);
    return date ? date.toISOString() : "—";
}

/** Local wall-clock time, which is what the reader actually thinks in. */
function toLocalString(value) {
    const date = toDate(value);
    if (!date) {
        return "—";
    }
    const pad = (number) => String(number).padStart(2, "0");
    const offsetMinutes = -date.getTimezoneOffset();
    const sign = offsetMinutes < 0 ? "-" : "+";
    const offset = `UTC${sign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`;
    return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())} (${offset})`;
}

/** Drop centiseconds: nobody reads a transcript to hundredths of a second. */
function toClock(timestamp) {
    const seconds = parseTimestamp(timestamp);
    if (!Number.isFinite(seconds)) {
        return String(timestamp || "");
    }
    const pad = (number) => String(number).padStart(2, "0");
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor(whole / 60) % 60;
    return hours
        ? `${hours}:${pad(minutes)}:${pad(whole % 60)}`
        : `${minutes}:${pad(whole % 60)}`;
}

const PARAGRAPH_TARGET_CHARS = 700;
/** A pause longer than this opens a new, freshly timestamped block. */
const BLOCK_GAP_SECONDS = 20;

/**
 * One archive entry can hold an hour of uninterrupted speech, so split it into
 * paragraphs on sentence boundaries instead of emitting a single wall of text.
 */
function toParagraphs(text) {
    if (!text) {
        return [];
    }

    // Split only at sentence ends: punctuation followed by a space. A period
    // between digits is a date or a number ("15.09."), never a boundary. The
    // paragraph is sliced out of the original string so that no character is
    // added, dropped or moved.
    const boundary = /(?<!\d)[.!?…]+(?=\s)/g;
    const paragraphs = [];
    let from = 0;
    let match;

    while ((match = boundary.exec(text)) !== null) {
        const cut = match.index + match[0].length;
        if (cut - from >= PARAGRAPH_TARGET_CHARS) {
            paragraphs.push(text.slice(from, cut).trim());
            from = cut;
        }
    }

    const remainder = text.slice(from).trim();
    if (remainder) {
        paragraphs.push(remainder);
    }
    return paragraphs.length ? paragraphs : [text];
}

const WINDOWS_RESERVED_NAMES = new Set([
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

/** Make a browser tab title usable as a Windows filename fragment. */
export function sanitizeFilenamePart(value, maxLength = 60) {
    let cleaned = String(value ?? "")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLength)
        .replace(/[. ]+$/, "");

    if (WINDOWS_RESERVED_NAMES.has(cleaned.toUpperCase())) {
        cleaned = `${cleaned}_`;
    }
    return cleaned;
}

export function makeTranscriptFilename(date = new Date(), title = "") {
    const value = toDate(date) || new Date();
    const pad = (number) => String(number).padStart(2, "0");
    const stamp = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}-${pad(value.getMinutes())}`;
    const name = sanitizeFilenamePart(title);
    return `${stamp} ${name || t("transcript")}.md`;
}

export const TRANSCRIPT_FORMATS = ["dialogue", "timestamps", "plain"];

function renderTimestamped(lines) {
    return lines.map((line) => {
        const span = line.start && line.end
            ? `${toClock(line.start)}–${toClock(line.end)}`
            : toClock(line.start || line.end) || t("no time");
        return `- **[${span} · ${speakerName(line.speaker)}]:** ${escapeMarkdownText(line.text)}`;
    });
}

/**
 * Consecutive lines from one speaker become one block, headed by the moment it
 * started. When only one person speaks, the label is dropped rather than
 * repeated on every paragraph.
 */
function renderDialogue(lines, { markdown = true, groupTurns = true } = {}) {
    const speakers = new Set(lines.map((line) => line.speaker));
    const labelSpeakers = speakers.size > 1;
    const escape = markdown ? escapeMarkdownBlock : (value) => normalizeText(value);

    // A block is an uninterrupted turn: same speaker, no long gap. Its lines are
    // joined back into prose and only then split into paragraphs, so the export
    // reads as speech rather than as a list of recogniser outputs.
    const blocks = [];
    for (const line of lines) {
        const open = blocks[blocks.length - 1];
        const gap = open ? parseTimestamp(line.start) - parseTimestamp(open.end) : Number.NaN;
        const continues = groupTurns
            && open
            && open.speaker === line.speaker
            && (!Number.isFinite(gap) || gap <= BLOCK_GAP_SECONDS);

        if (continues) {
            open.text = `${open.text} ${line.text}`;
            open.end = line.end;
        } else {
            blocks.push({ speaker: line.speaker, start: line.start, end: line.end, text: line.text });
        }
    }

    const output = [];
    for (const block of blocks) {
        if (output.length) {
            output.push("");
        }
        const label = [labelSpeakers ? speakerName(block.speaker) : "", toClock(block.start)]
            .filter(Boolean)
            .join(" · ");
        output.push(markdown ? `**${label}**` : `[${label}]`, "");

        const paragraphs = toParagraphs(block.text);
        for (let i = 0; i < paragraphs.length; i += 1) {
            output.push(escape(paragraphs[i]));
            if (i < paragraphs.length - 1) {
                output.push("");
            }
        }
    }
    return output;
}

/** Local HH:MM, for naming a segment by when it was recorded. */
function toLocalClock(value) {
    const date = toDate(value);
    if (!date) {
        return "";
    }
    const pad = (number) => String(number).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Split the lines into the recorded stretches they belong to.
 *
 * A stretch opens every time the user presses "Resume", by which point
 * they are usually watching something else — so each one is headed by the tab
 * title captured at that moment. A line belongs to the last stretch that had
 * opened by the time it started.
 */
function groupBySegment(lines, segments) {
    const usable = (segments || [])
        .map((segment) => ({ ...segment, at: parseTimestamp(segment.fromServerTime) }))
        .map((segment) => ({ ...segment, at: Number.isFinite(segment.at) ? segment.at : 0 }));

    if (usable.length < 2) {
        return [{ segment: null, lines }];
    }

    const groups = usable.map((segment) => ({ segment, lines: [] }));
    for (const line of lines) {
        const start = parseTimestamp(line.start);
        let index = 0;
        for (let i = 0; i < usable.length; i += 1) {
            if (Number.isFinite(start) && start >= usable[i].at) {
                index = i;
            }
        }
        groups[index].lines.push(line);
    }
    return groups.filter((group) => group.lines.length);
}

export function formatTranscriptMarkdown({
    startedAt = null,
    endedAt = null,
    exportedAt = new Date(),
    finalized = false,
    lines = [],
    segments = [],
    bufferTranscription = "",
    title = "",
    format = "dialogue",
    preMerged = false,
} = {}) {
    // Lines taken straight from an archive are normalised already.
    const entries = preMerged ? lines : new TranscriptArchive(lines).lines;
    const chosen = TRANSCRIPT_FORMATS.includes(format) ? format : "dialogue";
    const plain = chosen === "plain";
    const state = finalized
        ? t("Final text")
        : t("Draft: Pikov LiveSTT has not made the final text yet");

    const heading = title ? t("Transcript: {0}", escapeMarkdownText(title)) : t("Meeting transcript");
    const documentLines = plain ? [heading, ""] : [
        `# ${heading}`,
        "",
        t("> Transcribed automatically. Check the text and the speakers before you share it."),
        "",
    ];

    documentLines.push(
        t("- Started: {0}", toLocalString(startedAt)),
        t("- Ended: {0}", toLocalString(endedAt)),
        t("- Exported: {0}", toLocalString(exportedAt)),
        t("- Started (UTC): {0}", toIsoString(startedAt)),
        t("- Status: {0}", state),
        t("- Source: browser tab audio"),
        t("- Lines: {0}", entries.length),
        "",
        plain ? t("Text") : t("## Text"),
        "",
    );

    if (entries.length === 0) {
        documentLines.push(plain ? t("No completed lines yet.") : t("_No completed lines yet._"));
    } else {
        const groups = groupBySegment(entries, segments);
        let first = true;
        for (const group of groups) {
            if (group.segment) {
                if (!first) {
                    documentLines.push("");
                }
                const clock = toLocalClock(group.segment.startedAt);
                const name = group.segment.title ? escapeMarkdownText(group.segment.title) : t("part");
                const heading = [clock, name].filter(Boolean).join(" — ");
                documentLines.push(plain ? heading : `### ${heading}`, "");
            }
            first = false;

            documentLines.push(...(chosen === "timestamps"
                ? renderTimestamped(group.lines)
                : renderDialogue(group.lines, { markdown: !plain })));
        }
    }

    const unfinished = normalizeText(bufferTranscription);
    if (!finalized && unfinished) {
        documentLines.push(
            "",
            plain ? t("Unconfirmed text") : t("## Unconfirmed text"),
            "",
        );
        if (!plain) {
            documentLines.push(t("> The program may still change this part."), "");
        }
        documentLines.push(plain ? unfinished : escapeMarkdownBlock(unfinished));
    }

    return `${documentLines.join("\n")}\n`;
}

/** A single phrase, for the per-line copy buttons in the side panel. */
export function formatLineForCopy(line, { withTimestamp = false } = {}) {
    const text = normalizeText(line?.text);
    if (!withTimestamp) {
        return text;
    }
    const clock = toClock(line?.start);
    return clock ? `[${clock}] ${text}` : text;
}

/** Several selected phrases, as a Markdown quote block with timestamps. */
export function formatLinesForCopy(lines, { withTimestamps = true, markdown = true } = {}) {
    const usable = (lines || []).filter((line) => normalizeText(line?.text));
    if (!usable.length) {
        return "";
    }
    if (!markdown) {
        return usable.map((line) => formatLineForCopy(line, { withTimestamp: withTimestamps })).join("\n");
    }
    // The reader picked these phrases individually, so each stays its own
    // block — merging neighbours back into one paragraph would undo the choice.
    return renderDialogue(usable, { markdown: true, groupTurns: false }).join("\n");
}
