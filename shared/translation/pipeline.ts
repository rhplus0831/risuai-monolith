import type { TranslatorStep, TranslatorStepModel } from "../settings.ts";
import { defaultTranslatorPrompt } from "../translatorPresets.ts";
import { type TranslatorHistory, type TranslatorHistorySlot, translatorHistoryCount } from "./historySlots.ts";

/**
 * The translator pipeline: a preset's steps run in order, each one a request whose prompt can name
 * the source, the previous step's output, and earlier named outputs. Pure: the caller sends each
 * step's request (`runTranslatorPipeline`'s `runStep`). CBS is not evaluated anywhere in a
 * translator prompt. The history slots fill in from the caller's `history`, empty without one.
 */

export interface TranslatorChatMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

export interface TranslatorStepRequest {
    messages: TranslatorChatMessage[];
    maxResponse: number;
    model: TranslatorStepModel;
    /** Which of the steps that run this is: `index` from 1 of `total`. */
    step: { index: number; total: number };
}

/** A step's answer that a token limit cut off, and the error that ends a run in need of all of it. */
export interface CutOffAnswer {
    text: string;
    error: Error;
}

/** Paragraphs that share one request, each between its anchors `<<TAG_i>>` and `<</TAG_i>>`. */
export interface TranslationGroup {
    tag: string;
    /** How many of them, from the first, the run still translates: an answer that was cut off lowers it. */
    size: number;
}

/** What one step's prompt is filled with. */
export interface TranslatorSlotValues {
    /** The text to translate: `{{slot::content}}` (and its `{{solt::content}}` misspelling). */
    sourceText: string;
    /** The previous step's output, the source text for the first step: `{{slot::prev}}`. */
    prevOutput: string;
    /** The outputs of earlier steps with an `outputKey`: `{{slot::out::KEY}}` (empty when none). */
    outputsByKey: ReadonlyMap<string, string>;
    /** The target language: `{{slot}}`. */
    to: string;
    /** The source language: `{{slot::from}}`. */
    from: string;
    /** The character's translator note: `{{slot::tnote}}`. */
    translatorNote: string;
    /**
     * The history slots (`{{slot::history::N}}`, `{{slot::historytrans::N}}`, N from 1 to 50,
     * `historySlots.ts`): only the server runner builds them; without it, and for an invalid N, they
     * fill in empty.
     */
    history?: TranslatorHistory;
}

/**
 * Every slot, matched in one pass so a filled-in value is never read for slots again. Groups: 1 the
 * slot, 2 an output key, 3 a history slot and 4 its count (any text; an invalid one fills in empty).
 * A key or count ends at the first closing brace or end of input. If the closing pair is missing,
 * no opener inside the span can close either. Consume the span once and leave it literal.
 */
const SLOT_PATTERN =
    /{{(slot|slot::from|slot::content|solt::content|slot::prev|slot::tnote|slot::out::([^}]+)|slot::(history|historytrans)::([^}]*))(?:}}|(?=}|$))/g;

/** The slots that carry the input: a prompt holding one sends no separate user message. */
const INPUT_SLOTS = new Set(["slot::content", "solt::content", "slot::prev"]);

/**
 * Whether `template` holds an input slot (`INPUT_SLOTS` or an output slot), read from the same
 * one-pass match as `fillTranslatorSlots`: an input slot inside another slot (a malformed history
 * slot such as `{{slot::history::{{slot::content}}}}`) is not filled, so it does not count.
 */
function holdsInputSlot(template: string): boolean {
    for (const match of template.matchAll(SLOT_PATTERN)) {
        if (!match[0].endsWith("}}")) continue;
        if (match[2] !== undefined || INPUT_SLOTS.has(match[1])) {
            return true;
        }
    }
    return false;
}

/** The steps that run: the enabled ones, else the first step alone. */
export function translatorStepsToRun<T extends { readonly enabled: boolean }>(steps: readonly T[]): T[] {
    const enabled = steps.filter((step) => step.enabled);
    if (enabled.length > 0) {
        return enabled;
    }
    return steps.length > 0 ? [steps[0]] : [];
}

/**
 * A ChatML prompt (`<|im_start|>role<|im_sep|>content<|im_end|>`, or the role followed by a space or
 * a newline) as messages; null when `text` does not start with `<|im_start|>`. A part without a known
 * role is a user message.
 */
export function parseTranslatorChatML(text: string): TranslatorChatMessage[] | null {
    const starter = "<|im_start|>";
    const separator = "<|im_sep|>";
    const ender = "<|im_end|>";
    const trimmed = text.trim();
    if (!trimmed.startsWith(starter)) {
        return null;
    }

    return trimmed
        .split(starter)
        .filter((part) => part !== "")
        .map((part) => {
            let role: TranslatorChatMessage["role"] = "user";
            let content = part;
            for (const candidate of ["system", "user", "assistant"] as const) {
                if (content.startsWith(`${candidate}${separator}`)) {
                    role = candidate;
                    content = content.slice(candidate.length + separator.length);
                    break;
                }
                if (content.startsWith(`${candidate} `) || content.startsWith(`${candidate}\n`)) {
                    role = candidate;
                    content = content.slice(candidate.length + 1);
                    break;
                }
            }
            content = content.trim();
            if (content.endsWith(ender)) {
                content = content.slice(0, -ender.length);
            }
            return { role, content: content.trim() };
        });
}

/** `template` with its slots filled in; an unknown `{{...}}` is left as it is. */
export function fillTranslatorSlots(template: string, values: TranslatorSlotValues): string {
    return template.replace(
        SLOT_PATTERN,
        (
            match,
            slot: string,
            outputKey: string | undefined,
            historySlot: TranslatorHistorySlot | undefined,
            rawCount: string | undefined,
        ) => {
            if (!match.endsWith("}}")) return match;
            if (outputKey !== undefined) {
                return values.outputsByKey.get(outputKey) ?? "";
            }
            if (historySlot !== undefined) {
                const count = translatorHistoryCount(rawCount ?? "");
                return count === null ? "" : (values.history?.(historySlot, count) ?? "");
            }
            switch (slot) {
                case "slot":
                    return values.to;
                case "slot::from":
                    return values.from;
                case "slot::content":
                case "solt::content":
                    return values.sourceText;
                case "slot::prev":
                    return values.prevOutput;
                default:
                    return values.translatorNote;
            }
        },
    );
}

/**
 * The valid history slot counts (`{{slot::history::N}}`, `{{slot::historytrans::N}}`) in the prompts
 * of the steps that run (a blank prompt is `defaultTranslatorPrompt`), each once. Read with the same
 * one-pass match as `fillTranslatorSlots`, so a history slot inside another slot is not counted.
 */
export function translatorHistorySlotCounts(steps: readonly TranslatorStep[]): number[] {
    const counts = new Set<number>();
    for (const step of translatorStepsToRun(steps)) {
        for (const match of (step.prompt || defaultTranslatorPrompt).matchAll(SLOT_PATTERN)) {
            if (!match[0].endsWith("}}")) continue;
            const count = match[3] === undefined ? null : translatorHistoryCount(match[4]);
            if (count !== null) {
                counts.add(count);
            }
        }
    }
    return [...counts];
}

/**
 * One step's request messages. The prompt (blank: `defaultTranslatorPrompt`) with its slots filled
 * in is parsed as ChatML when it is ChatML. Otherwise it is the system message, followed by the
 * previous output as the user message unless the prompt holds an input slot (`{{slot::content}}`,
 * `{{solt::content}}`, `{{slot::prev}}`, or `{{slot::out::KEY}}`, even one that fills in empty).
 */
export function buildTranslatorStepMessages(
    step: Pick<TranslatorStep, "prompt">,
    values: TranslatorSlotValues,
): TranslatorChatMessage[] {
    const template = step.prompt || defaultTranslatorPrompt;
    const prompt = fillTranslatorSlots(template, values);
    const parsed = parseTranslatorChatML(prompt);
    if (parsed) {
        return parsed;
    }
    if (holdsInputSlot(template)) {
        return [{ role: "system", content: prompt }];
    }
    return [
        { role: "system", content: prompt },
        { role: "user", content: values.prevOutput },
    ];
}

// Only a slash starts another whitespace run. Consume an unfinished tag through the end once.
const REASONING_TAG_PATTERN = /<\s*(?:(\/)\s*)?(?:Thoughts|think)\b[^>]*>?/giu;

/**
 * `text` without its `<Thoughts>` and `<think>` blocks (any case, attributes allowed, nested blocks
 * counted, an unclosed block hidden to the end; a closing tag outside any block is kept as text),
 * trimmed. Text with no opening tag is returned unchanged.
 */
export function stripTranslatorReasoning(text: string): string {
    let visible = "";
    let visibleFrom = 0;
    let depth = 0;
    let foundOpening = false;

    for (const match of text.matchAll(REASONING_TAG_PATTERN)) {
        if (!match[0].endsWith(">")) break;
        const index = match.index;
        if (match[1] !== "/") {
            foundOpening = true;
            if (depth === 0) {
                visible += text.slice(visibleFrom, index);
            }
            depth += 1;
            continue;
        }
        if (depth === 0) {
            continue;
        }
        depth -= 1;
        if (depth === 0) {
            visibleFrom = index + match[0].length;
        }
    }

    if (!foundOpening) {
        return text;
    }
    if (depth === 0) {
        visible += text.slice(visibleFrom);
    }
    return visible.trim();
}

/**
 * Where `text` holds reasoning of its own: its outermost complete `<Thoughts>` and `<think>` blocks, with the
 * tags paired as the message row pairs them (`parseThoughtsAndTools` in `src/ts/parser/parser.svelte.ts`), and
 * the tag alone where a block is never closed, so the text after it is still translated.
 */
export function reasoningSpans(text: string): { start: number; end: number }[] {
    const opened: { start: number; end: number }[] = [];
    const blocks: { start: number; end: number }[] = [];
    for (const match of text.matchAll(REASONING_TAG_PATTERN)) {
        if (!match[0].endsWith(">")) break;
        const end = match.index + match[0].length;
        if (match[1] !== "/") {
            opened.push({ start: match.index, end });
            continue;
        }
        const opening = opened.pop();
        if (!opening) continue;
        while (blocks.length && blocks[blocks.length - 1].start > opening.start) blocks.pop();
        blocks.push({ start: opening.start, end });
    }
    return [...blocks, ...opened].sort((a, b) => a.start - b.start);
}

/**
 * Whether a source line is kept out of translation when a preset does not send its text as is
 * (`translateProtectingLines`): an exactly empty line, or an asset line (`{{img`, `{{raw`, `{{video` at
 * its start, or `{{audio` … `}}` as the whole line). Case-sensitive, as the tab's `runTranslator`.
 */
export function isProtectedTranslationLine(line: string): boolean {
    return (
        line.startsWith("{{img") ||
        line.startsWith("{{raw") ||
        line.startsWith("{{video") ||
        (line.startsWith("{{audio") && line.endsWith("}}")) ||
        line.length === 0
    );
}

/** The complete paragraphs at the start of a group's text, in order up to its size, and where the last one ends. */
function readGroup(text: string, { tag, size }: TranslationGroup): { segments: string[]; end: number } {
    const anchors = [...text.matchAll(new RegExp(`^<<(/?)${tag}_(\\d+)>>[ \t]*\\r?$`, "gm"))];
    const segments: string[] = [];
    let end = 0;
    for (let i = 0; i < size && anchors.length >= i * 2 + 2; i++) {
        const open = anchors[i * 2];
        const close = anchors[i * 2 + 1];
        if (
            open[1] !== "" ||
            close[1] !== "/" ||
            open[2] !== String(i) ||
            close[2] !== String(i) ||
            text.slice(end, open.index).trim()
        )
            break;
        const segment = text.slice(open.index! + open[0].length, close.index).trim();
        if (!segment || segment.includes(`<<${tag}_`) || segment.includes(`<</${tag}_`)) break;
        segments.push(segment);
        end = close.index! + close[0].length;
    }
    return { segments, end };
}

/**
 * `text` translated chunk by chunk around its protected lines (`isProtectedTranslationLine`), the
 * Fastify fork's rule (a preset without Send Text As-Is; the server runner and the tab's
 * `runTranslator`): the lines between two protected lines are one chunk (joined with `\n`),
 * translated trimmed by `translateChunk` and trimmed again; a protected line is kept as it is, and
 * each one is followed by an empty chunk, so the parts joined with `\n` put an extra blank line
 * between two protected lines in a row (`{{img::a}}\n{{img::b}}` gets one, three newlines become
 * four). A blank or whitespace-only chunk is kept without a call. The whole result is trimmed.
 * The text's own reasoning (`reasoningSpans`) is kept as it is too, with the whitespace around it:
 * when a model gives its tags back, the strip of the model's reasoning would take the chunk with it.
 * `stripped`: the caller removed the reasoning already (Exclude Chain-of-Thought), and that is done
 * once, so whatever still looks like it is text.
 * Bounded groups use indexed anchors to share a request. Invalid framing falls back to individual
 * chunks. An answer that a token limit cut off keeps the chunks before the cut (`group.size`), and only
 * the others are requested individually. Transport errors end the run, as does an individual chunk that
 * was cut off. The batches are planned before the first request, and `onBatch` hears each one's position
 * (`index` from 1) right before its first request; a batch's per-chunk fallback requests belong to that
 * batch.
 */
export async function translateProtectingLines(
    text: string,
    translateChunk: (chunk: string, group?: TranslationGroup) => Promise<string>,
    onBatch?: (index: number, total: number) => void,
    stripped = false,
): Promise<string> {
    /** `joint`: what stands between the chunk and the one before it. */
    const chunks: { text: string; translatable: boolean; joint: "" | "\n" }[] = [];
    const addLines = (lines: string) => {
        chunks.push({ text: "", translatable: true, joint: "" });
        for (const line of lines.split("\n")) {
            if (isProtectedTranslationLine(line)) {
                chunks.push(
                    { text: line, translatable: false, joint: "\n" },
                    { text: "", translatable: true, joint: "\n" },
                );
                continue;
            }
            const current = chunks[chunks.length - 1];
            current.text += current.text.length === 0 ? line : `\n${line}`;
        }
    };
    let from = 0;
    for (const { start, end } of stripped ? [] : reasoningSpans(text)) {
        const before = text.slice(from, start).trimEnd();
        const next = text.length - text.slice(end).trimStart().length;
        addLines(before);
        chunks.push({ text: text.slice(from + before.length, next), translatable: false, joint: "" });
        from = next;
    }
    addLines(text.slice(from));

    const translated = chunks.map((chunk) => chunk.text);
    const pending = chunks.flatMap((chunk, index) => {
        const trimmed = chunk.text.trim();
        return chunk.translatable && trimmed ? [{ index, trimmed }] : [];
    });
    const translateBatch = async (batch: typeof pending) => {
        let segments: string[] = [];
        if (batch.length >= 2) {
            let tag = "SEG";
            for (
                let suffix = 1;
                batch.some(({ trimmed }) => trimmed.includes(`<<${tag}_`) || trimmed.includes(`<</${tag}_`));
                suffix++
            ) {
                tag = `SEG${suffix}`;
            }
            const marked = batch.map(({ trimmed }, i) => `<<${tag}_${i}>>\n${trimmed}\n<</${tag}_${i}>>`).join("\n\n");
            const group: TranslationGroup = { tag, size: batch.length };
            try {
                const output = await translateChunk(marked, group);
                const read = readGroup(output, group);
                if (read.segments.length === group.size && !output.slice(read.end).trim()) segments = read.segments;
            } catch (error) {
                if (!(error instanceof EmptyTranslationError)) throw error;
            }
        }
        for (let i = 0; i < batch.length; i++) {
            translated[batch[i].index] = segments[i] ?? (await translateChunk(batch[i].trimmed)).trim();
        }
    };
    // Chunks are grouped in order until the next one would take a group past 6000 characters; a
    // chunk over 6000 characters is a batch of its own.
    const batches: (typeof pending)[] = [];
    let batch: typeof pending = [];
    let size = 0;
    for (const chunk of pending) {
        if (size + chunk.trimmed.length > 6000 && batch.length) {
            batches.push(batch);
            batch = [];
            size = 0;
        }
        if (chunk.trimmed.length > 6000) {
            batches.push([chunk]);
        } else {
            batch.push(chunk);
            size += chunk.trimmed.length;
        }
    }
    if (batch.length) batches.push(batch);
    for (const [index, planned] of batches.entries()) {
        onBatch?.(index + 1, batches.length);
        await translateBatch(planned);
    }
    return translated
        .map((part, index) => chunks[index].joint + part)
        .join("")
        .trim();
}

/** What decides a pipeline's result besides its input: the steps that run, by their request fields. */
export function translatorPipelineSignature(steps: readonly TranslatorStep[]) {
    return translatorStepsToRun(steps).map((step) => ({
        prompt: step.prompt,
        maxResponse: step.maxResponse,
        model:
            step.model.mode === "profile" ? { mode: "profile", profileId: step.model.profileId } : { mode: "inherit" },
        outputKey: step.outputKey ?? null,
    }));
}

/**
 * A nonblank source must not publish a translation emptied by output cleaning. Also a group that was cut off
 * before its first paragraph was complete.
 */
export class EmptyTranslationError extends Error {
    constructor() {
        super("Unexpected response type");
        this.name = "EmptyTranslationError";
    }
}

/**
 * Runs the steps that run (`translatorStepsToRun`) in order and returns the last step's output. Each
 * step's output has its reasoning stripped (`stripTranslatorReasoning`) before the next step or a
 * named output sees it. An error from `runStep` or a blank final translation of nonblank input ends the run.
 * So does an answer that a token limit cut off, except for a `group`: it goes on with the paragraphs that
 * came back complete, or with all of them after cut off notes of an earlier step.
 */
export async function runTranslatorPipeline(
    input: {
        steps: readonly TranslatorStep[];
        sourceText: string;
        to: string;
        from: string;
        translatorNote: string;
        /** The history slots' text (the server runner); without it they fill in empty. */
        history?: TranslatorHistory;
        /** Set when `sourceText` holds a group of `translateProtectingLines`. */
        group?: TranslationGroup;
    },
    runStep: (request: TranslatorStepRequest) => Promise<string | CutOffAnswer>,
): Promise<string> {
    const { group } = input;
    let sourceText = input.sourceText;
    let prevOutput = sourceText;
    const outputsByKey = new Map<string, string>();
    const steps = translatorStepsToRun(input.steps);

    for (const [index, step] of steps.entries()) {
        const messages = buildTranslatorStepMessages(step, {
            sourceText,
            prevOutput,
            outputsByKey,
            to: input.to,
            from: input.from,
            translatorNote: input.translatorNote,
            history: input.history,
        });
        const answer = await runStep({
            messages,
            maxResponse: step.maxResponse,
            model: step.model,
            step: { index: index + 1, total: steps.length },
        });
        const cutOff = typeof answer !== "string";
        let output = stripTranslatorReasoning(cutOff ? answer.text : answer);
        // An earlier step's notes on a group hold none of its paragraphs. What the last step gives back decides.
        const notes = group && index < steps.length - 1 && output.trim() && !output.includes(`<<${group.tag}_`);
        if (cutOff && !notes) {
            if (!group) throw answer.error;
            const { segments, end } = readGroup(output, group);
            if (!segments.length) throw new EmptyTranslationError();
            output = output.slice(0, end);
            // The other paragraphs are requested alone. A later step must not see them: it would finish the
            // one the cut went through.
            group.size = segments.length;
            const shorten = (text: string) => {
                const read = readGroup(text, group);
                return read.segments.length === group.size ? text.slice(0, read.end) : text;
            };
            sourceText = shorten(sourceText);
            for (const [key, text] of outputsByKey) outputsByKey.set(key, shorten(text));
        }
        prevOutput = output;
        if (step.outputKey !== undefined) {
            outputsByKey.set(step.outputKey, output);
        }
    }

    if (input.sourceText.trim() !== "" && prevOutput.trim() === "") {
        throw new EmptyTranslationError();
    }
    return prevOutput;
}
