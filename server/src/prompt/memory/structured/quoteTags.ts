import type { Message } from "../../../../../shared/database.ts";
import {
    memorySourceText,
    memoryWriterReads,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import type { WriterWindow } from "./window.ts";

/** Inserted marks, including their trailing space; clone before a stateful scan. */
export const QUOTE_TAG_MARK = /\[[qs]\d+\] /g;

const MIN_QUOTE_CHARS = 4;
const MIN_SENTENCE_CHARS = 6;
const QUOTE_CLOSE: Readonly<Record<string, string>> = { '"': '"', "“": "”", "「": "」", "『": "』" };

/** `inlayTokenRegex` of `src/ts/util/inlayTokens.ts`. */
const INLAY_TOKEN_REGEX = /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g;

/**
 * A message's text as the prompt shows it: `memorySourceText`, the text a v3 source hash reads and
 * quotes are checked against, with inlays as `[Image]`.
 */
export const shownText = (message: Pick<Message, "data">): string =>
    memorySourceText(message.data).replace(INLAY_TOKEN_REGEX, "[Image]");

/** Tagged shown text in window order; an unread message has no entry. Values contain source text only. */
export type QuoteTags = {
    greeting: string | undefined;
    messages: (string | undefined)[];
    values: ReadonlyMap<string, string>;
};

/**
 * Tag disjoint speech and sentence segments, greeting first. Only inserted marks change the shown text.
 * Closing marks are located per line before scanning it, so unmatched openers never rescan its suffix.
 * Evidence is searched in source order with a moving cursor, not from the start for every segment.
 */
export function quoteTags(window: WriterWindow, settings: { omitUserMessages?: boolean } = {}): QuoteTags {
    const values = new Map<string, string>();
    const counts = { q: 0, s: 0 };
    const tagText = (data: string): string => {
        const source = memorySourceText(data);
        const shown = source.replace(INLAY_TOKEN_REGEX, "[Image]");
        const parts: string[] = [];
        let copied = 0;
        let sourceCursor = 0;
        const tag = (kind: "q" | "s", start: number, end: number) => {
            const segment = shown.slice(start + (kind === "q" ? 1 : 0), end);
            const value = segment.trim();
            const minimum = kind === "q" ? MIN_QUOTE_CHARS : MIN_SENTENCE_CHARS;
            if (value.length < minimum || value.length > LIMITS.keyLineChars || value.includes("[Image]")) return;
            const found = source.indexOf(value, sourceCursor);
            if (found < 0) return;
            sourceCursor = found + value.length;
            const at = kind === "q" ? start : start + segment.length - segment.trimStart().length;
            const key = `${kind}${++counts[kind]}`;
            values.set(key, value);
            parts.push(shown.slice(copied, at), `[${key}] `);
            copied = at;
        };
        const sentences = (start: number, end: number) => {
            let segment = start;
            for (let i = start; i < end; i++) {
                if (/[.!?。！？]/.test(shown[i]) && (i + 1 === end || /\s/.test(shown[i + 1]))) {
                    tag("s", segment, i + 1);
                    segment = i + 1;
                }
            }
            tag("s", segment, end);
        };
        for (const match of shown.matchAll(/[^\r\n]+/g)) {
            const line = match[0];
            const start = match.index;
            const lastClose: Record<string, number> = {};
            for (let i = 0; i < line.length; i++) {
                if ('"”」』'.includes(line[i])) lastClose[line[i]] = i;
            }
            let segment = 0;
            for (let i = 0; i < line.length; i++) {
                const closing = QUOTE_CLOSE[line[i]];
                if (closing === undefined || (lastClose[closing] ?? -1) <= i) continue;
                const close = line.indexOf(closing, i + 1);
                sentences(start + segment, start + i);
                tag("q", start + i, start + close);
                i = close;
                segment = close + 1;
            }
            sentences(start + segment, start + line.length);
        }
        parts.push(shown.slice(copied));
        return parts.join("");
    };
    const greeting = window.greeting ? tagText(window.greeting.text) : undefined;
    const messages = window.messages.map((message) =>
        memoryWriterReads(message, settings) ? tagText(message.data) : undefined,
    );
    return { greeting, messages, values };
}
