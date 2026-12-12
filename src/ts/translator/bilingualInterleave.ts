import { insertSentenceParagraphBreaks } from "../parser/sentenceBreaks";

/**
 * Bilingual display pairs source and stored translation by position before the display transform
 * in `src/lib/ChatScreens/ChatBody.svelte`, then prunes empty pairs after rendering. Sentence
 * grouping uses `src/ts/parser/sentenceBreaks.ts`; styling lives under `.chattext` in `src/styles.css`.
 * Wrapper classes must retain the sanitizer's `x-risu-` prefix so they survive rendering.
 */

/** Marks the translated side independently of emphasis, for post-render pruning. */
export const BILINGUAL_TRANSLATION_CLASS = "x-risu-bilingual-translation";
/** Pair boundary shared by pre-render wrapping and post-render pruning. */
export const BILINGUAL_PAIR_CLASS = "x-risu-bilingual-pair";
/** De-emphasized side; visual-only pair collapse removes it from the surviving side. */
export const BILINGUAL_MUTED_CLASS = "x-risu-bilingual-muted";

const BILINGUAL_SIDE_SELECTOR = `.${BILINGUAL_TRANSLATION_CLASS}, .${BILINGUAL_MUTED_CLASS}`;
const VISUAL_CONTENT_SELECTOR =
    'img, svg, video, audio, iframe, canvas, embed, object, picture, hr, [style*="background"]';

/**
 * Emphasis changes side order as well as muting (default original); sentence grouping is applied
 * independently to both texts before positional pairing, without semantic alignment.
 */
export interface BilingualInterleaveOptions {
    emphasize?: "original" | "translation";
    sentenceBreaks?: {
        sentencesPerParagraph: number;
    };
}

interface BilingualUnit {
    content: string;
    blank: boolean;
}

function tableColumns(header: string, delimiter: string | undefined): number {
    if (!delimiter || !header.includes("|") || !delimiter.includes("-")) return 0;
    // Optional outer pipes, optional column alignment, and escaped pipes inside header cells.
    const cells = (line: string) =>
        line
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|");
    const headings = header.replaceAll("\\|", "_");
    if (!headings.includes("|")) return 0;
    const columns = cells(delimiter);
    if (columns.length !== cells(headings).length || columns.some((column) => !/^:?-+:?$/.test(column.trim())))
        return 0;
    return columns.length;
}

function openingFence(line: string): string | undefined {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker?.startsWith("`") && line.trimStart().slice(marker.length).includes("`")) return;
    return marker;
}

function isTableRow(line: string, columns: number): boolean {
    // A one-column row can omit both outer pipes. Keep plain prose after wider tables pairable.
    if (columns > 1 && !line.includes("|")) return false;
    const row = line.trimStart();
    if (!row || line.length - row.length > 3 || openingFence(line)) return false;
    // A new block can itself contain pipes, for example in a disclosure's summary.
    if (/^<\/?(?:details|div|p|table|pre|blockquote)(?=[\s>])/i.test(row)) return false;
    if (/^(?:>|(?:#{1,6}|[-*+]|\d{1,9}[.)])(?:\s|$))/.test(row)) return false;
    return !/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(row);
}

/** A block has to stay on one side of a pair. Only the display copy gets any missing closing markers. */
function readBlock(lines: string[], start: number): { content: string; end: number } | undefined {
    const first = lines[start];
    let end = start;
    let fence: string | undefined;
    let details = 0;
    if (openingFence(first) || /^\s*<details(?=[\s>])/i.test(first)) {
        // A literal closing tag in fenced code must not end the surrounding disclosure.
        do {
            const line = lines[end++];
            if (fence) {
                const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
                if (close?.startsWith(fence)) fence = undefined;
            } else {
                fence = openingFence(line);
                if (fence) continue;
                for (const tag of line.matchAll(/<(\/?)details(?=[\s>])/gi)) {
                    details = tag[1] ? Math.max(0, details - 1) : details + 1;
                }
            }
        } while (end < lines.length && (fence || details));
    } else {
        const columns = tableColumns(first, lines[start + 1]);
        if (!columns) return;
        end += 2;
        while (end < lines.length && isTableRow(lines[end], columns)) end++;
    }
    const content = lines.slice(start, end).join("\n") + (fence ? "\n" + fence : "") + "\n</details>".repeat(details);
    return { content, end };
}

function splitBilingualUnits(text: string, sentencesPerParagraph?: number): BilingualUnit[] {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const units: BilingualUnit[] = [];
    let start = 0;
    const appendProse = (end: number) => {
        if (start === end) return;
        let prose = lines.slice(start, end);
        if (sentencesPerParagraph) {
            prose = insertSentenceParagraphBreaks(prose.join("\n"), sentencesPerParagraph).split("\n");
        }
        for (const content of prose) units.push({ content, blank: !content.trim() });
    };
    for (let index = 0; index < lines.length; index++) {
        const block = readBlock(lines, index);
        if (!block) continue;
        appendProse(index);
        units.push({ content: block.content, blank: false });
        start = block.end;
        index = block.end - 1;
    }
    appendProse(lines.length);
    return units;
}

function wrappedUnit(content: string, classes: readonly string[]): string {
    return `<div class="${classes.join(" ")}">\n\n${content}\n\n</div>`;
}

function pairedUnit(
    original: string | undefined,
    translation: string | undefined,
    emphasize: "original" | "translation",
): string {
    const sides: string[] = [];
    if (emphasize === "translation") {
        if (translation !== undefined) {
            sides.push(wrappedUnit(translation, [BILINGUAL_TRANSLATION_CLASS]));
        }
        if (original !== undefined) {
            sides.push(wrappedUnit(original, [BILINGUAL_MUTED_CLASS]));
        }
    } else {
        if (original !== undefined) sides.push(original);
        if (translation !== undefined) {
            sides.push(wrappedUnit(translation, [BILINGUAL_TRANSLATION_CLASS, BILINGUAL_MUTED_CLASS]));
        }
    }
    return wrappedUnit(sides.join("\n\n"), [BILINGUAL_PAIR_CLASS]);
}

function hasBilingualRenderedContent(element: Element): boolean {
    return (
        (element.textContent ?? "").trim().length > 0 ||
        element.matches(VISUAL_CONTENT_SELECTOR) ||
        element.querySelector(VISUAL_CONTENT_SELECTOR) !== null
    );
}

function collapseVisualOnlyPair(pair: Element): void {
    if ((pair.textContent ?? "").trim().length > 0) return;

    const sides = [...pair.querySelectorAll(BILINGUAL_SIDE_SELECTOR)];
    if (sides.length === 0) return;

    const hasBareOriginal = [...pair.children].some(
        (child) => !child.matches(BILINGUAL_SIDE_SELECTOR) && hasBilingualRenderedContent(child),
    );
    const kept = hasBareOriginal
        ? null
        : (sides.find(
              (side) =>
                  side.classList.contains(BILINGUAL_MUTED_CLASS) &&
                  !side.classList.contains(BILINGUAL_TRANSLATION_CLASS),
          ) ?? sides[0]);

    for (const side of sides) {
        if (side !== kept) side.remove();
    }
    kept?.classList.remove(BILINGUAL_MUTED_CLASS);
}

/**
 * After rendering: drops each side that renders nothing, then each pair that renders nothing; a pair
 * that only shows visual content (an image) keeps one side, unmuted. Untouched without a pair.
 * Parse as a template fragment so a leading `<style>` restored by display scripts is not lost
 * into a document head. Call `pruneEmptyBilingualPairsIn` when the caller already has a tree.
 */
export function pruneEmptyBilingualPairs(html: string): string {
    if (!html.includes(BILINGUAL_PAIR_CLASS)) return html;

    // A fragment, not a document: a document parse would move a leading `<style>` (CSS a display
    // script restored) into its head, and the body alone would drop it.
    const template = document.createElement("template");
    template.innerHTML = html;
    pruneEmptyBilingualPairsIn(template.content);
    return template.innerHTML;
}

/** `pruneEmptyBilingualPairs` on a parsed tree, in place (a chat row's before its styles are taken out). */
export function pruneEmptyBilingualPairsIn(root: ParentNode): void {
    const pairs = root.querySelectorAll(`.${BILINGUAL_PAIR_CLASS}`);

    for (const pair of pairs) {
        for (const side of pair.querySelectorAll(BILINGUAL_SIDE_SELECTOR)) {
            if (!hasBilingualRenderedContent(side)) side.remove();
        }

        if (!hasBilingualRenderedContent(pair)) {
            pair.remove();
            continue;
        }

        collapseVisualOnlyPair(pair);
    }
}

/**
 * Pair non-blank source and translation units by position. Keep the source's blank lines
 * between pairs and append leftover translation units in their own pairs. Fences, tables and
 * disclosures stay intact. Sentence breaks apply only to prose outside those blocks.
 * `emphasize: "original"` shows the source as it is and the translation muted; `"translation"` the
 * translation first and the source muted.
 */
export function bilingualInterleave(
    originalText: string,
    translatedText: string,
    options: BilingualInterleaveOptions = {},
): string {
    const emphasize = options.emphasize ?? "original";
    const count = options.sentenceBreaks?.sentencesPerParagraph;
    const originalUnits = splitBilingualUnits(originalText, count);
    const translatedUnits = splitBilingualUnits(translatedText, count).filter((unit) => !unit.blank);
    const composite: string[] = [];
    let translatedIndex = 0;

    for (const original of originalUnits) {
        if (original.blank) {
            composite.push(original.content);
            continue;
        }
        const translation = translatedUnits[translatedIndex]?.content;
        composite.push(pairedUnit(original.content, translation, emphasize));
        if (translation !== undefined) {
            translatedIndex += 1;
        }
    }

    while (translatedIndex < translatedUnits.length) {
        composite.push(pairedUnit(undefined, translatedUnits[translatedIndex].content, emphasize));
        translatedIndex += 1;
    }

    return composite.join("\n");
}
