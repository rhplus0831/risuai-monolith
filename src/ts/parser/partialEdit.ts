import { boundedDistance } from "./assetSearch";

/**
 * Maps text selected in a rendered message back to ranges of its source markdown, for partial editing
 * (`src/lib/ChatScreens/PartialEditController.svelte`).
 * - Both texts are normalized with a map from every normalized character to a source offset: `{{ruby::A::B}}`
 *   reads as `A(B)`; CR and CRLF become LF; typographic quotes and dashes, NBSP, and the ideographic space become
 *   ASCII; U+200B to U+200D and U+FEFF go; runs of spaces and tabs collapse; leading and trailing spaces are
 *   trimmed (newlines stay). A typographic ellipsis becomes three dots that all map to the ellipsis, so a range
 *   ending in one includes it. A source or selection that normalizes to nothing has no match.
 * - The stages run in order (exact, anchor, fuzzy, bigram), and the first that finds a range answers. Each stage
 *   caps its results at ten. Exact matching skips occurrences overlapping an earlier one, and the fuzzy and
 *   bigram stages drop a candidate starting near one already taken.
 * - Anchor matching scores the spans between occurrences of the selection's first and last characters. It scores
 *   every span that fits, unless that exceeds a fixed number of spans or of source characters in them, as on a
 *   repetitive message. Then the spans closest in length to the selection are scored, earlier ones first among
 *   equals. The limits count work, not time, so the answer is the same on every run.
 * - Fuzzy matching accepts selections of up to 500 normalized UTF-16 units and bigram matching up to 2,000.
 *   In "delete" mode, for a whole block, a fuzzy or bigram range is extended to include nearby line boundaries.
 * - The answer is sorted by confidence, then position. The final deduplication removes identical source ranges
 *   only, so two non-overlapping exact occurrences on one line both come back and the controller shows its chooser.
 */

/**
 * Epsilon threshold for confidence comparison
 * Ignores differences smaller than this value to handle floating-point errors
 */
const CONFIDENCE_EPSILON = 0.001;

export interface RangeResult {
    start: number;
    end: number;
    method: "exact" | "anchor" | "fuzzy" | "fuzzy+eol+snap" | "bigram";
    confidence: number;
}

export interface RangeResultWithContext extends RangeResult {
    lineNumber: number;
    contextBefore: string;
    contextAfter: string;
}

export type MatchingMode = "edit" | "delete";

const MAX_RESULTS = 10;
const MIN_CONFIDENCE = 0.3;
const CONTEXT_LINES = 1;
const CONTEXT_MAX_CHARS = 200;
const ANCH = 12;
const ANCHOR_MAX_SPANS = 4000;
const ANCHOR_MAX_SPAN_CHARS = 1_000_000;
const FUZZY_MAX = 500;
const CUTOFF = 20;
const EXTEND_MAX = 5000;
const SNAP_BACK = 4;
const BIGRAM_THRESHOLD = 0.35;
const BIGRAM_MAX = 2000;

// Read rendered text in place. Cloning or reparsing a block can start loading its media again.
function blockText(root: Element, selector: string, replacement?: (element: Element) => string): string {
    if (!root.querySelector(selector)) return root.textContent ?? "";

    let text = "";
    const nodes = Array.from(root.childNodes).reverse();
    while (nodes.length) {
        const node = nodes.pop()!;
        if (node.nodeType === Node.TEXT_NODE) {
            text += node.textContent;
        } else if (node.nodeType === Node.ELEMENT_NODE) {
            const element = node as Element;
            if (element.matches(selector)) {
                text += replacement?.(element) ?? "";
                continue;
            }
            for (let child = element.lastChild; child; child = child.previousSibling) nodes.push(child);
        }
    }
    return text;
}

/**
 * Stage 1: Transform CBS patterns {{ruby::A::B}} → A(B) with position map
 * Maps each character back to its original position in input string
 */
/**
 * @example
 * Input:  "Hello {{ruby::漢字::かんじ}} world"
 * Output: { processed: "Hello 漢字(かんじ) world", positionMap: [0,1,2,3,4,5,6,6,7,8,9,10,...] }
 */
function transformCBSPatterns(s: string): { processed: string; positionMap: number[] } {
    let processed = "";
    const positionMap: number[] = [];
    const rubyRegex = /\{\{ruby::([^:}]+)::([^}]+)\}\}/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = rubyRegex.exec(s)) !== null) {
        const matchStart = match.index;
        const matchEnd = matchStart + match[0].length;
        const baseText = match[1];
        const rubyText = match[2];

        for (let j = lastIndex; j < matchStart; j++) {
            processed += s[j];
            positionMap.push(j);
        }

        const baseStart = matchStart + 8;
        for (let j = 0; j < baseText.length; j++) {
            processed += baseText[j];
            positionMap.push(j === 0 ? matchStart : baseStart + j);
        }

        processed += "(";
        positionMap.push(baseStart + baseText.length);

        const rubyStart = baseStart + baseText.length + 2;
        for (let j = 0; j < rubyText.length; j++) {
            processed += rubyText[j];
            positionMap.push(rubyStart + j);
        }

        processed += ")";
        positionMap.push(matchEnd - 1);

        lastIndex = matchEnd;
    }

    for (let j = lastIndex; j < s.length; j++) {
        processed += s[j];
        positionMap.push(j);
    }

    return { processed, positionMap };
}

/**
 * Stage 2: Normalize text (CRLF, typographic chars, zero-width chars, whitespace)
 * Maps final result back to original string positions via sourceMap
 * All three dots expanded from an ellipsis map to the ellipsis character itself
 */
function normalizeText(text: string, sourceMap: number[]): { norm: string; map: number[] } {
    const out: string[] = [];
    const map: number[] = [];
    let i = 0;
    const len = text.length;

    const typomap: Record<string, string> = {
        "\u2018": "'", // '
        "\u2019": "'", // '
        "\u201C": '"', // "
        "\u201D": '"', // "
        "\u2013": "-", // –
        "\u2014": "-", // —
        "\u3000": " ",
    };

    while (i < len) {
        const ch = text[i];

        if (ch === "\r") {
            const next = text[i + 1];
            out.push("\n");
            map.push(sourceMap[i]);
            i += next === "\n" ? 2 : 1;
            continue;
        }

        if ((ch >= "\u200B" && ch <= "\u200D") || ch === "\uFEFF") {
            i++;
            continue;
        }

        if (ch === "\u00A0") {
            out.push(" ");
            map.push(sourceMap[i]);
            i++;
            continue;
        }

        if (typomap[ch]) {
            out.push(typomap[ch]);
            map.push(sourceMap[i]);
            i++;
            continue;
        }

        if (ch === "\u2026") {
            const basePos = sourceMap[i];
            out.push(".", ".", ".");
            map.push(basePos, basePos, basePos);
            i++;
            continue;
        }

        if (ch === " " || ch === "\t") {
            if (out.length > 0 && out[out.length - 1] === " ") {
                i++;
                continue;
            }
            out.push(" ");
            map.push(sourceMap[i]);
            i++;
            continue;
        }

        out.push(ch);
        map.push(sourceMap[i]);
        i++;
    }

    while (out.length && out[0] === " ") {
        out.shift();
        map.shift();
    }
    while (out.length && out[out.length - 1] === " ") {
        out.pop();
        map.pop();
    }

    return { norm: out.join(""), map };
}

/**
 * Two-stage normalization pipeline:
 * 1. Stage 1: Transform CBS patterns + create positionMap
 * 2. Stage 2: Normalize text + create final map to original positions
 */
function normalizeWithMap(s: string): { norm: string; map: number[] } {
    const stage1 = transformCBSPatterns(s);
    return normalizeText(stage1.processed, stage1.positionMap);
}

interface BigramProfile {
    counts: Map<number, number>;
    total: number;
}

function buildBigramProfile(s: string): BigramProfile {
    const counts = new Map<number, number>();
    const len = s.length;

    for (let i = 0; i < len - 1; i++) {
        const k = (s.charCodeAt(i) << 16) | s.charCodeAt(i + 1);
        counts.set(k, (counts.get(k) ?? 0) + 1);
    }

    return { counts, total: Math.max(0, len - 1) };
}

// Bigram similarity using Dice coefficient
function diceFromProfiles(a: BigramProfile, b: BigramProfile): number {
    if (a.total === 0 || b.total === 0) return 0;

    let small = a,
        large = b;
    if (a.counts.size > b.counts.size) {
        small = b;
        large = a;
    }

    let inter = 0;
    for (const [k, ca] of small.counts) {
        const cb = large.counts.get(k);
        if (cb) inter += Math.min(ca, cb);
    }

    return (2 * inter) / (a.total + b.total);
}

// Prefix/Suffix matching score
function prefixSuffixScore(a: string, b: string): number {
    const la = a.length;
    const lb = b.length;
    const minLen = Math.min(la, lb);
    if (!minLen) return la === lb ? 1 : 0;

    let prefix = 0;
    while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;

    let suffix = 0;
    while (suffix + prefix < minLen && a.charCodeAt(la - 1 - suffix) === b.charCodeAt(lb - 1 - suffix)) {
        suffix++;
    }

    const maxLen = Math.max(la, lb);
    const edgeMatchCount = prefix + suffix;
    const sMax = edgeMatchCount / maxLen;
    const sMin = edgeMatchCount / minLen;
    const lengthRatio = minLen / maxLen;
    const boosted = sMax + (sMin - sMax) * lengthRatio;
    return boosted;
}

// Blended similarity: Prefix/Suffix + Bigram Dice coefficient
const PS_WEIGHT = 0.4;
const DICE_WEIGHT = 0.6;

function bigramSimilarity(a: string, b: string, dice: number): number {
    if (a === b) return 1;
    if (!a.length || !b.length) return 0;

    return PS_WEIGHT * prefixSuffixScore(a, b) + DICE_WEIGHT * dice;
}

/**
 * Strips inline Markdown and HTML markup in linear time for interior anchor comparisons.
 * Preserves CBS `{{...}}` macros so `computeCbsPrecision` can score literal text around them.
 */
function stripInlineMarkup(s: string): string {
    const len = s.length;
    if (len === 0) return s;

    const bracketMatch = new Map<number, number>();
    const parenMatch = new Map<number, number>();
    const tagMatch = new Map<number, number>();

    if (s.includes("[") && s.includes("]")) {
        const bracketStack: number[] = [];
        const parenStack: number[] = [];
        for (let k = 0; k < len; k++) {
            const ch = s[k];
            if (ch === "\\" && k + 1 < len) {
                k++;
                continue;
            }
            if (ch === "\n") {
                bracketStack.length = 0;
                parenStack.length = 0;
                continue;
            }
            if (ch === "[") {
                bracketStack.push(k);
            } else if (ch === "]") {
                const open = bracketStack.pop();
                if (open !== undefined) bracketMatch.set(open, k);
            } else if (ch === "(") {
                parenStack.push(k);
            } else if (ch === ")") {
                const open = parenStack.pop();
                if (open !== undefined) parenMatch.set(open, k);
            }
        }
    }

    if (s.includes("<") && s.includes(">")) {
        let tagOpen = -1;
        for (let k = 0; k < len; k++) {
            const ch = s[k];
            if (ch === "\n") {
                tagOpen = -1;
                continue;
            }
            if (ch === "<") {
                const next = s[k + 1] ?? "";
                if ((next >= "a" && next <= "z") || (next >= "A" && next <= "Z") || next === "/" || next === "!") {
                    tagOpen = k;
                } else {
                    tagOpen = -1;
                }
            } else if (ch === ">" && tagOpen >= 0) {
                tagMatch.set(tagOpen, k);
                tagOpen = -1;
            }
        }
    }

    const skipAfterBracket = new Map<number, number>();
    const out: string[] = [];

    for (let i = 0; i < len; i++) {
        const jumpTo = skipAfterBracket.get(i);
        if (jumpTo !== undefined) {
            i = jumpTo - 1;
            continue;
        }

        const ch = s[i];

        if (ch === "\\" && i + 1 < len) {
            const next = s[i + 1];
            if ("*_~`[]()\\!".includes(next)) {
                out.push(next);
                i++;
                continue;
            }
        }

        if (ch === "!" && s[i + 1] === "[") {
            const closeBracket = bracketMatch.get(i + 1);
            if (closeBracket !== undefined && s[closeBracket + 1] === "(") {
                const closeParen = parenMatch.get(closeBracket + 1);
                if (closeParen !== undefined) {
                    skipAfterBracket.set(closeBracket, closeParen + 1);
                    i++;
                    continue;
                }
            }
        }

        if (ch === "[") {
            const closeBracket = bracketMatch.get(i);
            if (closeBracket !== undefined && s[closeBracket + 1] === "(") {
                const closeParen = parenMatch.get(closeBracket + 1);
                if (closeParen !== undefined) {
                    skipAfterBracket.set(closeBracket, closeParen + 1);
                    continue;
                }
            }
        }

        if (ch === "<") {
            const closeTag = tagMatch.get(i);
            if (closeTag !== undefined) {
                i = closeTag;
                continue;
            }
        }

        if (ch === "`") {
            continue;
        }

        if (ch === "~" && s[i + 1] === "~") {
            i++;
            continue;
        }

        if (ch === "*") {
            const prev = i > 0 ? s[i - 1] : " ";
            const next = i + 1 < len ? s[i + 1] : " ";
            if (prev === " " && next === " ") {
                out.push(ch);
            }
            continue;
        }

        if (ch === "_") {
            const prev = i > 0 ? s[i - 1] : "";
            const next = i + 1 < len ? s[i + 1] : "";
            const isAlnum = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9");
            if (isAlnum(prev) && isAlnum(next)) {
                out.push(ch);
            }
            continue;
        }

        out.push(ch);
    }

    return out.join("");
}

/**
 * Measures what fraction of literal non-CBS bigrams in `mdClean` appear in `plClean`.
 * Used when CBS `{{...}}` macros expand into text whose length differs from the macro syntax.
 */
function computeCbsPrecision(
    mdClean: string,
    plProfile: BigramProfile,
    plClean: string,
): { hasCbs: boolean; precision: number } {
    if (!mdClean.includes("{{")) {
        return { hasCbs: false, precision: 0 };
    }

    const cbsMatch = new Map<number, number>();
    const stack: number[] = [];
    for (let k = 0; k < mdClean.length - 1; k++) {
        if (mdClean[k] === "{" && mdClean[k + 1] === "{") {
            stack.push(k);
            k++;
        } else if (mdClean[k] === "}" && mdClean[k + 1] === "}" && stack.length > 0) {
            const open = stack.pop()!;
            cbsMatch.set(open, k + 1);
            k++;
        }
    }

    if (cbsMatch.size === 0) {
        return { hasCbs: false, precision: 0 };
    }

    const segments: string[] = [];
    let segStart = 0;
    for (let i = 0; i < mdClean.length; i++) {
        const closeEnd = cbsMatch.get(i);
        if (closeEnd !== undefined) {
            if (i > segStart) {
                segments.push(mdClean.slice(segStart, i));
            }
            i = closeEnd;
            segStart = closeEnd + 1;
        }
    }
    if (segStart < mdClean.length) {
        segments.push(mdClean.slice(segStart));
    }

    const counts = new Map<number, number>();
    let total = 0;
    for (const seg of segments) {
        for (let i = 0; i < seg.length - 1; i++) {
            const k = (seg.charCodeAt(i) << 16) | seg.charCodeAt(i + 1);
            counts.set(k, (counts.get(k) ?? 0) + 1);
            total++;
        }
    }

    if (total === 0) {
        let cursor = 0;
        for (const seg of segments) {
            const trimmed = seg.trim();
            if (!trimmed) continue;
            const found = plClean.indexOf(trimmed, cursor);
            if (found < 0) return { hasCbs: true, precision: 0 };
            cursor = found + trimmed.length;
        }
        return { hasCbs: true, precision: 1 };
    }

    let inter = 0;
    for (const [k, ca] of counts) {
        const cb = plProfile.counts.get(k);
        if (cb) inter += Math.min(ca, cb);
    }

    return { hasCbs: true, precision: inter / total };
}

/**
 * Find all matching ranges in original markdown for given plain text
 * Tries multiple strategies: exact, anchor, fuzzy, and bigram matching
 */
export function findAllOriginalRangesFromText(
    originalMd: string,
    plainText: string,
    mode: MatchingMode = "edit",
): RangeResultWithContext[] {
    if (!plainText) return [];

    const { norm: mdN, map: mdMap } = normalizeWithMap(originalMd);
    const { norm: plN } = normalizeWithMap(plainText);
    if (!mdN || !plN) return [];

    /** The source range of a normalized one, or null when it is not a finite, nonempty range. */
    function mapBack(
        nStart: number,
        nEnd: number,
        method: RangeResult["method"],
        confidence: number,
    ): RangeResult | null {
        const start = mdMap[nStart];
        const end = nEnd - 1 < mdMap.length ? mdMap[nEnd - 1] + 1 : originalMd.length;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
        return { start, end, method, confidence };
    }

    function addContext(range: RangeResult): RangeResultWithContext {
        const lineNumber = calculateLineNumber(originalMd, range.start);
        const context = extractContext(
            originalMd,
            range.start,
            range.end,
            CONTEXT_LINES,
            CONTEXT_LINES,
            CONTEXT_MAX_CHARS,
        );
        return {
            ...range,
            lineNumber,
            contextBefore: context.before,
            contextAfter: context.after,
        };
    }

    /**
     * Deduplicate identical source ranges, keeping the highest confidence match
     * Preserves the existing sorted order and distinct matches on the same line
     */
    function deduplicateByRange(matches: RangeResultWithContext[]): RangeResultWithContext[] {
        const byRange = new Map<string, RangeResultWithContext>();
        for (const match of matches) {
            const key = `${match.start}:${match.end}`;
            const existing = byRange.get(key);
            if (!existing || match.confidence > existing.confidence) {
                byRange.set(key, match);
            }
        }
        return Array.from(byRange.values());
    }

    const results: RangeResultWithContext[] = [];

    // Stage 1: Exact match
    let searchPos = 0;
    while (results.length < MAX_RESULTS && searchPos <= mdN.length - plN.length) {
        const idx = mdN.indexOf(plN, searchPos);
        if (idx < 0) break;
        const range = mapBack(idx, idx + plN.length, "exact", 1.0);
        if (range) results.push(addContext(range));
        searchPos = idx + plN.length;
    }

    if (results.length > 0) {
        // Sort by confidence descending, then position ascending
        results.sort((a, b) => {
            if (Math.abs(a.confidence - b.confidence) > CONFIDENCE_EPSILON) {
                return b.confidence - a.confidence;
            }
            return a.start - b.start;
        });
        const deduplicated = deduplicateByRange(results);
        return deduplicated.slice(0, MAX_RESULTS);
    }

    // Stage 2: Anchor (head/tail) matching
    const N = Math.max(8, Math.min(ANCH, Math.floor(plN.length / 3)));
    if (plN.length >= N * 2) {
        const head = plN.slice(0, N);
        const tail = plN.slice(-N);
        const MAX_ANCHOR_POSITIONS = 500;
        const maxSpanLen = Math.max(Math.ceil(plN.length * 2.5), plN.length + 300);

        const headPositions: number[] = [];
        let pos = 0;
        while (headPositions.length < MAX_ANCHOR_POSITIONS && (pos = mdN.indexOf(head, pos)) >= 0) {
            headPositions.push(pos);
            pos += 1;
        }

        const tailPositions: number[] = [];
        pos = 0;
        while (tailPositions.length < MAX_ANCHOR_POSITIONS && (pos = mdN.indexOf(tail, pos)) >= 0) {
            tailPositions.push(pos);
            pos += 1;
        }

        if (headPositions.length > 0 && tailPositions.length > 0) {
            const plMiddle = plN.slice(N, plN.length - N);
            const plClean = stripInlineMarkup(plMiddle);
            const plProfile = buildBigramProfile(plClean);
            const allowBlankLine = plN.includes("\n");

            interface AnchorSpan {
                headPos: number;
                tailPos: number;
                lenDelta: number;
            }

            let spans: AnchorSpan[] = [];
            let spanChars = 0;
            let tailStartIdx = 0;
            // The first blank line at or after the head: a selection without a line break does not cross it.
            const blankLine = /\n[ \t]*\n/g;
            let blankStart = allowBlankLine ? Infinity : -1;
            let blankEnd = Infinity;

            for (const headPos of headPositions) {
                const minTailPos = headPos + N;
                const maxTailPos = headPos + maxSpanLen - N;
                while (tailStartIdx < tailPositions.length && tailPositions[tailStartIdx] < minTailPos) {
                    tailStartIdx++;
                }
                if (blankStart < headPos) {
                    blankLine.lastIndex = headPos;
                    const blank = blankLine.exec(mdN);
                    blankStart = blank ? blank.index : Infinity;
                    blankEnd = blank ? blankLine.lastIndex : Infinity;
                }

                for (let j = tailStartIdx; j < tailPositions.length; j++) {
                    const tailPos = tailPositions[j];
                    if (tailPos > maxTailPos || tailPos + N >= blankEnd) break;

                    const spanLen = tailPos + N - headPos;
                    spans.push({ headPos, tailPos, lenDelta: Math.abs(spanLen - plN.length) });
                    spanChars += spanLen;
                }
            }

            if (spans.length > ANCHOR_MAX_SPANS || spanChars > ANCHOR_MAX_SPAN_CHARS) {
                spans.sort((a, b) => a.lenDelta - b.lenDelta || a.headPos - b.headPos);
                let count = 0;
                let chars = 0;
                while (count < spans.length && count < ANCHOR_MAX_SPANS) {
                    chars += spans[count].tailPos + N - spans[count].headPos;
                    // One span is scored however long it is.
                    if (count > 0 && chars > ANCHOR_MAX_SPAN_CHARS) break;
                    count++;
                }
                spans = spans.slice(0, count);
            }

            interface AnchorCandidate {
                headPos: number;
                tailEnd: number;
                confidence: number;
                lenDelta: number;
            }

            const candidates: AnchorCandidate[] = [];

            for (const { headPos, tailPos, lenDelta } of spans) {
                const mdMiddle = mdN.slice(headPos + N, tailPos);
                const mdClean = stripInlineMarkup(mdMiddle);
                const middleDice = plProfile.total ? diceFromProfiles(buildBigramProfile(mdClean), plProfile) : 0;
                const sim = bigramSimilarity(mdClean, plClean, middleDice);

                let accepted = false;
                let effectiveSim = sim;

                if (plMiddle.length < 2) {
                    if (sim >= 0.7) {
                        accepted = true;
                    } else {
                        const cbs = computeCbsPrecision(mdClean, plProfile, plClean);
                        if (cbs.hasCbs && cbs.precision >= 0.8) {
                            accepted = true;
                            effectiveSim = Math.max(sim, cbs.precision * 0.9);
                        }
                    }
                } else {
                    if (sim >= 0.65 && middleDice >= 0.5) {
                        accepted = true;
                    } else {
                        const cbs = computeCbsPrecision(mdClean, plProfile, plClean);
                        if (cbs.hasCbs && cbs.precision >= 0.8) {
                            accepted = true;
                            effectiveSim = Math.max(sim, cbs.precision * 0.9);
                        }
                    }
                }

                if (!accepted) continue;

                const confidence = Math.min(0.94, Math.max(0.7, 0.7 + effectiveSim * 0.24));
                if (confidence >= MIN_CONFIDENCE) {
                    candidates.push({
                        headPos,
                        tailEnd: tailPos + N,
                        confidence,
                        lenDelta,
                    });
                }
            }

            candidates.sort((a, b) => {
                if (Math.abs(a.confidence - b.confidence) > CONFIDENCE_EPSILON) {
                    return b.confidence - a.confidence;
                }
                if (a.lenDelta !== b.lenDelta) {
                    return a.lenDelta - b.lenDelta;
                }
                return a.headPos - b.headPos;
            });

            const acceptedSpans: { start: number; end: number }[] = [];
            for (const cand of candidates) {
                if (results.length >= MAX_RESULTS) break;
                const overlaps = acceptedSpans.some((s) => cand.headPos < s.end && s.start < cand.tailEnd);
                if (overlaps) continue;
                const range = mapBack(cand.headPos, cand.tailEnd, "anchor", cand.confidence);
                if (!range) continue;
                acceptedSpans.push({ start: cand.headPos, end: cand.tailEnd });
                results.push(addContext(range));
            }
        }
    }

    if (results.length > 0) {
        results.sort((a, b) => {
            if (Math.abs(a.confidence - b.confidence) > CONFIDENCE_EPSILON) {
                return b.confidence - a.confidence;
            }
            return a.start - b.start;
        });
        const deduplicated = deduplicateByRange(results);
        return deduplicated.slice(0, MAX_RESULTS);
    }

    function addApproximateMatch(pos: number, method: "fuzzy" | "bigram", confidence: number) {
        let start = pos;
        let end = pos + plN.length;

        if (mode === "delete") {
            const nl = mdN.indexOf("\n", end);
            end = Math.min(nl === -1 ? mdN.length : nl, end + EXTEND_MAX);

            const scanStart = Math.max(0, start - SNAP_BACK);
            const previous = mdN.slice(scanStart, start).lastIndexOf("\n");
            if (previous !== -1) {
                start = scanStart + previous + 1;
                while (start < pos && (mdN[start] === " " || mdN[start] === "\t")) start++;
            }
        }

        const label = method === "fuzzy" && mode === "delete" ? "fuzzy+eol+snap" : method;
        const range = mapBack(start, end, label, confidence);
        if (!range) return;
        const hasOverlap = results.some((existing) => Math.abs(existing.start - range.start) < plN.length * 0.3);
        if (!hasOverlap) results.push(addContext(range));
    }

    // Stage 3: Fuzzy matching
    if (plN.length <= FUZZY_MAX) {
        const step = Math.max(1, Math.min(8, Math.floor(plN.length / 20)));
        const threshold = Math.max(5, Math.floor(plN.length * 0.15));
        const maxDist = Math.min(CUTOFF, threshold);
        const uniqueCandidates = new Map<number, number>();

        for (let i = 0; i + plN.length <= mdN.length; i += step) {
            const seg = mdN.slice(i, i + plN.length);
            const d = boundedDistance(plN, seg, maxDist);
            if (d <= maxDist) {
                uniqueCandidates.set(i, d);

                const confidence = 1 - d / threshold;
                if (confidence >= 0.9 && uniqueCandidates.size >= MAX_RESULTS) {
                    break;
                }
            }
        }

        const refinedPositions = new Set<number>();
        for (const [candPos] of Array.from(uniqueCandidates.entries())) {
            const refineStart = Math.max(0, candPos - Math.floor(step / 2));
            const refineEnd = Math.min(mdN.length - plN.length, candPos + Math.floor(step / 2));

            for (let i = refineStart; i <= refineEnd; i++) {
                if (refinedPositions.has(i) || uniqueCandidates.has(i)) continue;
                refinedPositions.add(i);

                const seg = mdN.slice(i, i + plN.length);
                const d = boundedDistance(plN, seg, maxDist);
                if (d <= maxDist) {
                    const existing = uniqueCandidates.get(i);
                    if (existing === undefined || d < existing) {
                        uniqueCandidates.set(i, d);
                    }
                }
            }
        }

        const sortedCandidates = Array.from(uniqueCandidates.entries())
            .map(([pos, dist]) => ({
                pos,
                dist,
                confidence: Math.max(0, 1 - dist / threshold),
            }))
            .filter((c) => c.confidence >= MIN_CONFIDENCE)
            .sort((a, b) => b.confidence - a.confidence)
            .slice(0, MAX_RESULTS);

        for (const { pos, confidence } of sortedCandidates) {
            addApproximateMatch(pos, "fuzzy", confidence);
        }
    }

    if (results.length > 0) {
        results.sort((a, b) => {
            if (Math.abs(a.confidence - b.confidence) > CONFIDENCE_EPSILON) {
                return b.confidence - a.confidence;
            }
            return a.start - b.start;
        });
        const deduplicated = deduplicateByRange(results);
        return deduplicated.slice(0, MAX_RESULTS);
    }

    // Stage 4: Bigram similarity matching
    if (plN.length <= BIGRAM_MAX && plN.length <= mdN.length) {
        const selection = buildBigramProfile(plN);
        const scoreAt = (pos: number) => {
            const segment = mdN.slice(pos, pos + plN.length);
            return bigramSimilarity(plN, segment, diceFromProfiles(selection, buildBigramProfile(segment)));
        };
        const step = Math.max(1, Math.floor(plN.length / 10));
        const uniqueCandidates = new Map<number, number>();

        for (let i = 0; i + plN.length <= mdN.length; i += step) {
            const score = scoreAt(i);
            if (score >= BIGRAM_THRESHOLD) {
                uniqueCandidates.set(i, score);

                if (score >= 0.9 && uniqueCandidates.size >= MAX_RESULTS) {
                    break;
                }
            }
        }

        const refinedPositions = new Set<number>();
        for (const [candPos] of Array.from(uniqueCandidates.entries())) {
            const refineStart = Math.max(0, candPos - Math.floor(step / 2));
            const refineEnd = Math.min(mdN.length - plN.length, candPos + Math.floor(step / 2));

            for (let i = refineStart; i <= refineEnd; i++) {
                if (refinedPositions.has(i) || uniqueCandidates.has(i)) continue;
                refinedPositions.add(i);

                const score = scoreAt(i);
                if (score >= BIGRAM_THRESHOLD) {
                    const existing = uniqueCandidates.get(i);
                    if (!existing || score > existing) {
                        uniqueCandidates.set(i, score);
                    }
                }
            }
        }

        const sortedCandidates = Array.from(uniqueCandidates.entries())
            .map(([pos, score]) => ({ pos, score }))
            .filter((c) => c.score >= MIN_CONFIDENCE)
            .sort((a, b) => b.score - a.score)
            .slice(0, MAX_RESULTS);

        for (const { pos, score } of sortedCandidates) {
            addApproximateMatch(pos, "bigram", score);
        }
    }

    results.sort((a, b) => {
        if (Math.abs(a.confidence - b.confidence) > CONFIDENCE_EPSILON) {
            return b.confidence - a.confidence;
        }
        return a.start - b.start;
    });
    const deduplicated = deduplicateByRange(results);
    return deduplicated.slice(0, MAX_RESULTS);
}

/**
 * Find all matching ranges for rendered HTML block
 * Converts HTML to plain text, then delegates to findAllOriginalRangesFromText
 */
export function findAllOriginalRangesFromHtml(
    originalMd: string,
    block: HTMLElement,
    mode: MatchingMode = "edit",
): RangeResultWithContext[] {
    const plain = blockText(block, "ruby", (ruby) => {
        const base = blockText(ruby, "rt, rp");
        const reading = ruby.querySelector("rt")?.textContent;
        return reading ? `${base}(${reading})` : base;
    });
    return findAllOriginalRangesFromText(originalMd, plain, mode);
}

/** Replaces `range` of `original`; an empty range inserts. Bounds outside the text leave it unchanged. */
export function replaceRange(original: string, range: RangeResult, newText: string): string {
    const { start, end } = range;
    const valid =
        Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start && end <= original.length;
    if (!valid) return original;
    return original.slice(0, start) + newText + original.slice(end);
}

function calculateLineNumber(text: string, position: number): number {
    let line = 1;
    for (let i = 0; i < position && i < text.length; i++) {
        if (text[i] === "\n") line++;
    }
    return line;
}

/**
 * Extract context before/after match position
 * Empty lines are skipped; only lines with content are counted
 */
function extractContext(
    text: string,
    start: number,
    end: number,
    linesBefore: number = 2,
    linesAfter: number = 2,
    maxChars: number = 200,
): { before: string; after: string } {
    function isEmptyLine(lineContent: string): boolean {
        return lineContent.trim().length === 0;
    }

    let beforeStart = start;
    let contentLinesFound = 0;
    let currentLineStart = start;

    for (let i = start - 1; i >= 0; i--) {
        if (text[i] === "\n" || i === 0) {
            const lineStart = i === 0 ? 0 : i + 1;
            const lineContent = text.slice(lineStart, currentLineStart);

            if (!isEmptyLine(lineContent)) {
                contentLinesFound++;
                if (contentLinesFound >= linesBefore) {
                    beforeStart = lineStart;
                    break;
                }
            }

            beforeStart = lineStart;
            currentLineStart = i;

            if (i === 0) break;
        }
    }

    let before = text.slice(beforeStart, start).trim();
    if (before.length > maxChars) {
        before = "..." + before.slice(-maxChars);
    }

    let afterEnd = end;
    contentLinesFound = 0;
    let currentLineEnd = end;

    for (let i = end; i <= text.length; i++) {
        if (text[i] === "\n" || i === text.length) {
            const lineContent = text.slice(currentLineEnd, i);

            if (!isEmptyLine(lineContent)) {
                contentLinesFound++;
                afterEnd = i;
                if (contentLinesFound >= linesAfter) {
                    break;
                }
            } else {
                afterEnd = i;
            }

            currentLineEnd = i + 1;

            if (i === text.length) break;
        }
    }

    let after = text.slice(end, afterEnd).trim();
    if (after.length > maxChars) {
        after = after.slice(0, maxChars) + "...";
    }

    return { before, after };
}

/** The rendered elements the controller offers block editing on (hover), matched as one selector list. */
export const EDITABLE_BLOCK_SELECTORS = [
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "span",
    "ul",
    "ol",
    "blockquote",
    "pre",
    "div",
];
