import type { Database } from "../database.ts";
import type { ModelModeExtended } from "./request.ts";

/**
 * The checks of a completed (buffered) answer that the provider returned as a success: the banned scripts
 * (`Database.banCharacterset`) and the minimum length of the request's kind. Both outer request loops
 * (`server/src/llm/outer.ts` `requestChatDataOuter`, `src/ts/process/request/request.ts` `requestChatData`) call
 * `responseRejection` and treat a message as a failed attempt, so the tab and a server job reject the same answers
 * with the same text.
 */

/** The settings field holding each request kind's minimum answer length (0: no minimum). */
export const MIN_RESPONSE_LENGTH_FIELDS = {
    model: "minResponseLengthModel",
    submodel: "minResponseLengthSubmodel",
    memory: "minResponseLengthMemory",
    emotion: "minResponseLengthEmotion",
    otherAx: "minResponseLengthOtherAx",
    translate: "minResponseLengthTranslate",
} as const satisfies Record<ModelModeExtended, keyof Database>;

export type MinResponseLengthField = (typeof MIN_RESPONSE_LENGTH_FIELDS)[ModelModeExtended];

/** The largest minimum a field can hold. */
export const MAX_MIN_RESPONSE_LENGTH = 100_000;

/**
 * A stored or typed minimum as the whole number that is enforced: 0 (off) for anything that is not a finite number
 * or is below 1, else the value without its fraction, at most `MAX_MIN_RESPONSE_LENGTH`. The server normalizer and
 * `responseRejection` both apply it, so a value that was never normalized is enforced as the stored one would be.
 */
export function normalizeMinResponseLength(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
        return 0;
    }
    return Math.min(Math.trunc(value), MAX_MIN_RESPONSE_LENGTH);
}

/** Compile only a Unicode Script name or alias supported by this runtime, never arbitrary regexp syntax. */
function scriptPattern(value: unknown): RegExp | null {
    if (typeof value !== "string" || !/^[A-Za-z_]+$/.test(value)) return null;
    try {
        return new RegExp(`\\p{Script=${value}}`, "u");
    } catch {
        return null;
    }
}

/** Invalid imported entries are dropped independently, preserving the valid bans and their order. */
export function normalizeBannedScripts(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => scriptPattern(entry) !== null) : [];
}

/** The settings `responseRejection` reads. */
export type ResponseCheckSettings = Pick<Database, "banCharacterset" | MinResponseLengthField>;

const THOUGHTS_TAG = /<\/?Thoughts>/g;
const THOUGHTS_OPEN = "<Thoughts>";
const THOUGHTS_CLOSE = "</Thoughts>";
const TOOL_CALL_OPEN = "<tool_call>";
const TOOL_CALL_CLOSE = "</tool_call>";

/**
 * An inlay marker, with literal braces or with the braces `risuEscape` writes (`{` as U+E9B8, `}` as U+E9B9). An
 * escaped answer has every brace escaped, so a marker never mixes the two spellings.
 */
const INLAY_MARKER =
    /\{\{(?:inlay|inlayed|inlayeddata)::.+?\}\}|\uE9B8\uE9B8(?:inlay|inlayed|inlayeddata)::.+?\uE9B9\uE9B9/g;

/**
 * `text` without its `<Thoughts>…</Thoughts>` blocks, and what each held. Every closing tag takes the nearest opening
 * tag that still waits, as in the tab renderer (`parseThoughtsAndTools` in `src/ts/parser/parser.svelte.ts`): a nested
 * block leaves with its outer block, two blocks in a row leave separately (the text between them stays), and a tag
 * without a partner stays as text.
 *
 * Reasoning that only names a tag ("the preset wants <Thoughts> first") takes the partner of a real one that way. Every
 * provider adapter ends the line after both tags of a block, so what stands between an opening tag at a line's end and
 * the next closing tag at a line's end is reasoning, and such a block is put back together. It is left as paired where
 * each of its two tags has a partner that explains it: one inside (a quoted block, two blocks that the model wrote
 * itself), or one farther away that ends its line too and belongs to no such block (the outer block of a quoted one).
 */
function pairThoughtsTags(text: string) {
    if (!text.includes(THOUGHTS_CLOSE)) {
        return null;
    }
    const tags = [...text.matchAll(THOUGHTS_TAG)].map((tag) => {
        const end = tag.index + tag[0].length;
        return {
            opens: tag[0] === THOUGHTS_OPEN,
            start: tag.index,
            end,
            endsLine: end === text.length || text[end] === "\n",
        };
    });
    // By index into `tags`: each tag's partner, and the blocks as an adapter writes them.
    const partner = new Map<number, number>();
    const written = new Map<number, number>();
    const waiting: number[] = [];
    let lastAtLineEnd = -1;
    tags.forEach((tag, at) => {
        if (tag.opens) {
            waiting.push(at);
        } else {
            const opening = waiting.pop();
            if (opening !== undefined) partner.set(opening, at).set(at, opening);
        }
        if (!tag.endsLine) return;
        if (!tag.opens && tags[lastAtLineEnd]?.opens) written.set(lastAtLineEnd, at).set(at, lastAtLineEnd);
        lastAtLineEnd = at;
    });
    for (const [opening, closing] of written) {
        if (opening > closing) continue;
        const explained = (at: number | undefined) =>
            at !== undefined && ((at >= opening && at <= closing) || (tags[at].endsLine && !written.has(at)));
        if (explained(partner.get(opening)) && explained(partner.get(closing))) continue;
        for (let at = opening; at <= closing; at++) {
            const other = partner.get(at);
            if (other !== undefined) partner.delete(other);
            partner.delete(at);
        }
        partner.set(opening, closing);
    }
    return { tags, partner };
}

function takeThoughtsBlocks(
    text: string,
    keepEmpty: boolean,
    options?: { stripTrailingNewlines?: boolean },
): { text: string; thoughts: string[] } {
    const paired = pairThoughtsTags(text);
    if (!paired) {
        return { text, thoughts: [] };
    }
    const { tags, partner } = paired;
    const stripTrailingNewlines = options?.stripTrailingNewlines === true;
    const thoughts: string[] = [];
    let kept = "";
    let cursor = 0;
    for (const [at, tag] of tags.entries()) {
        const closing = partner.get(at);
        // A block that starts before the cursor is inside one already removed.
        if (!tag.opens || closing === undefined || tag.start < cursor) {
            continue;
        }
        const thought = text.slice(tag.end, tags[closing].start);
        if (keepEmpty && !thought) {
            continue;
        }
        let end = tags[closing].end;
        if (stripTrailingNewlines) {
            while (end < text.length && text.charCodeAt(end) === 10) end++;
        }
        thoughts.push(thought);
        kept += text.slice(cursor, tag.start);
        cursor = end;
    }
    return { text: kept + text.slice(cursor), thoughts };
}

/** `text` without its `<Thoughts>…</Thoughts>` blocks. */
export function removeThoughtsBlocks(text: string): string {
    return takeThoughtsBlocks(text, false).text;
}

/**
 * Removes balanced `<Thoughts>…</Thoughts>` blocks (including empty blocks) and consumes LF newlines immediately
 * following each closing tag, returning the remaining text and each block's content.
 */
export function extractThoughtsBlocks(text: string): { text: string; thoughts: string[] } {
    return takeThoughtsBlocks(text, false, { stripTrailingNewlines: true });
}

/**
 * Strips leading balanced `<Thoughts>…</Thoughts>` blocks and whitespace after each block. Stops at the first
 * non-thought content or unclosed leading block so literal `<Thoughts>` tags inside JSON values survive.
 */
export function stripLeadingThoughtsBlocks(text: string): string {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith(THOUGHTS_OPEN)) return trimmed;
    const paired = pairThoughtsTags(trimmed);
    if (!paired) return trimmed;
    let cursor = 0;
    let tagIndex = 0;
    while (tagIndex < paired.tags.length && paired.tags[tagIndex].start === cursor) {
        const closing = paired.partner.get(tagIndex);
        if (closing === undefined) break;
        cursor = paired.tags[closing].end;
        while (cursor < trimmed.length && /\s/.test(trimmed[cursor])) cursor++;
        tagIndex = closing + 1;
    }
    return trimmed.slice(cursor);
}

/**
 * A message as the prompt takes it: its text without the `<Thoughts>` blocks, and one capture per block. An empty
 * block holds no reasoning and stays in the text. Prompt assembly, both ChatML parsers and the context meter's
 * estimate share this, so they agree on what is sent.
 */
export function stripThoughtsBlock(text: string): { text: string; thoughts: string[] } {
    return takeThoughtsBlocks(text, true);
}

/** `text` without its `<tool_call>…</tool_call>` records: each runs from an opening tag to the first closing tag. */
function removeToolCallRecords(text: string): string {
    let kept = "";
    let cursor = 0;
    while (true) {
        const start = text.indexOf(TOOL_CALL_OPEN, cursor);
        if (start < 0) {
            break;
        }
        const end = text.indexOf(TOOL_CALL_CLOSE, start + TOOL_CALL_OPEN.length);
        if (end < 0) {
            break;
        }
        kept += text.slice(cursor, start);
        cursor = end + TOOL_CALL_CLOSE.length;
    }
    return kept + text.slice(cursor);
}

/**
 * The text used for minimum response length, HypaV2 summaries and speech. Remove `<Thoughts>` blocks, `<tool_call>`
 * records and inlay markers (`{{inlay::…}}`, `{{inlayed::…}}`, `{{inlayeddata::…}}`) in that order.
 * The answer may already be escaped (`risuEscape`), so a marker is recognized in both spellings; the text is not
 * unescaped as a whole, which would turn other private-use characters into longer text. An answer that is only an
 * image therefore measures 0.
 */
export function visibleResponseText(text: string): string {
    return removeToolCallRecords(removeThoughtsBlocks(text)).replace(INLAY_MARKER, "");
}

/** The visible answer's length in Unicode code points after trimming. */
export function measureResponseLength(text: string): number {
    return [...visibleResponseText(text).trim()].length;
}

/**
 * Why a completed answer is rejected, or `null` when it passes.
 *
 * - Banned scripts, for every request: the first entry of `banCharacterset` with a character of that Unicode script
 *   anywhere in `text` as given (thoughts and markers included). Invalid entries are ignored, including in legacy
 *   or directly supplied settings that have not passed through provider normalization.
 * - The minimum of the request's kind (`MIN_RESPONSE_LENGTH_FIELDS`, read through `normalizeMinResponseLength`),
 *   against `measureResponseLength`. A continue request is not measured: its answer is only the added text, which
 *   may rightly be a few characters.
 *
 * The caller decides which answers are checked at all: a request whose success is not an answer (`previewBody`)
 * does not call this.
 */
export function responseRejection(
    text: string,
    settings: ResponseCheckSettings,
    request: { mode: ModelModeExtended; continue?: boolean },
): string | null {
    for (const set of Array.isArray(settings.banCharacterset) ? settings.banCharacterset : []) {
        if (scriptPattern(set)?.test(text)) {
            return `The model answered in a banned script (${set})`;
        }
    }
    if (request.continue) {
        return null;
    }
    const minimum = normalizeMinResponseLength(settings[MIN_RESPONSE_LENGTH_FIELDS[request.mode]]);
    if (minimum === 0) {
        return null;
    }
    const length = measureResponseLength(text);
    return length < minimum ? `The model's answer was shorter than the minimum (${length} < ${minimum})` : null;
}
