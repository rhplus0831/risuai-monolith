import { describe, expect, it } from "vitest";
import { findAllOriginalRangesFromHtml, findAllOriginalRangesFromText, replaceRange } from "../partialEdit";

/*
 * The partial-edit matcher's source targeting: every distinct occurrence of the selection comes
 * back, on one source line too, so the controller can ask which one; a selection ending in a
 * typographic ellipsis maps to the ellipsis character only, never to the character after it.
 */
const spans = (original: string, matches: { start: number; end: number }[]) =>
    matches.map((match) => [match.start, match.end, original.slice(match.start, match.end)]);

describe("findAllOriginalRangesFromText occurrences", () => {
    it("answers both identical occurrences on one source line, in position order", () => {
        const original = "one apple; two apple";
        const matches = findAllOriginalRangesFromText(original, "apple");
        expect(spans(original, matches)).toEqual([
            [4, 9, "apple"],
            [15, 20, "apple"],
        ]);
        expect(matches.map((match) => [match.method, match.confidence, match.lineNumber])).toEqual([
            ["exact", 1, 1],
            ["exact", 1, 1],
        ]);
        expect(replaceRange(original, matches[1], "EDIT")).toBe("one apple; two EDIT");
    });

    it("still answers both when the occurrences sit on different lines", () => {
        const original = "one apple\ntwo apple";
        expect(spans(original, findAllOriginalRangesFromText(original, "apple"))).toEqual([
            [4, 9, "apple"],
            [14, 19, "apple"],
        ]);
    });

    it("answers two identical rendered blocks on one line from the block's HTML", () => {
        const original = "<p>Hello</p><p>Hello</p>";
        const block = document.createElement("p");
        block.textContent = "Hello";
        const matches = findAllOriginalRangesFromHtml(original, block);
        expect(spans(original, matches)).toEqual([
            [3, 8, "Hello"],
            [15, 20, "Hello"],
        ]);
        expect(replaceRange(original, matches[1], "EDIT")).toBe("<p>Hello</p><p>EDIT</p>");
    });

    it("matches ruby and media blocks to their source", () => {
        const block = document.createElement("p");
        block.innerHTML = "Hi <ruby><em>漢</em>字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby><audio></audio>!";
        const source = "Hi {{ruby::漢字::かんじ}}!";
        const matches = findAllOriginalRangesFromHtml(source, block);
        expect(spans(source, matches)).toEqual([[0, source.length, source]]);
        expect(matches[0].method).toBe("exact");
    });

    it("caps the answer at ten occurrences from the start of the line", () => {
        const original = Array.from({ length: 12 }, (_, i) => `w${i} apple`).join(" ");
        const matches = findAllOriginalRangesFromText(original, "apple");
        expect(matches).toHaveLength(10);
        expect(matches.map((match) => match.start)).toEqual(
            [...matches.map((match) => match.start)].sort((a, b) => a - b),
        );
        expect(matches[0].start).toBe(original.indexOf("apple"));
    });
});

describe("findAllOriginalRangesFromText ellipsis", () => {
    it.each([
        ["before text", "Wait…Next", "Wait…", [0, 5], "EDITNext"],
        ["before a space", "Wait… Next", "Wait…", [0, 5], "EDIT Next"],
        ["before a paragraph break", "Hello…\n\nNext", "Hello…", [0, 6], "EDIT\n\nNext"],
        ["before another ellipsis", "Wait……Next", "Wait…", [0, 5], "EDIT…Next"],
        ["at the end of the message", "Wait…", "Wait…", [0, 5], "EDIT"],
        ["selected as three ASCII dots", "Wait…Next", "Wait...", [0, 5], "EDITNext"],
    ])("maps a selection ending in an ellipsis %s to the ellipsis only", (_, original, selection, span, edited) => {
        const matches = findAllOriginalRangesFromText(original, selection);
        expect(spans(original, matches)).toEqual([[span[0], span[1], original.slice(span[0], span[1])]]);
        expect(matches[0].method).toBe("exact");
        expect(replaceRange(original, matches[0], "EDIT")).toBe(edited);
    });

    it("keeps three ASCII dots in the source as three characters, for either spelling of the selection", () => {
        const original = "Wait...Next";
        for (const selection of ["Wait...", "Wait…"]) {
            const matches = findAllOriginalRangesFromText(original, selection);
            expect(spans(original, matches)).toEqual([[0, 7, "Wait..."]]);
            expect(replaceRange(original, matches[0], "EDIT")).toBe("EDITNext");
        }
    });

    it("keeps the whole ruby source for its rendered text", () => {
        const original = "{{ruby::漢字::かんじ}}";
        const matches = findAllOriginalRangesFromText(original, "漢字(かんじ)");
        expect(spans(original, matches)).toEqual([[0, 17, original]]);
    });
});

describe("findAllOriginalRangesFromText anchor pairing and fuzzy cutoff", () => {
    it("targets only paragraph 3 when three paragraphs share an opening", () => {
        const p1 = "She stepped quietly into the old library and checked the shelves.";
        const p2 = "She stepped quietly into the sunlit garden and counted the roses.";
        const p3 = "She stepped quietly into the *hidden* cellar and lit a small lantern.";
        const original = `${p1}\n\n${p2}\n\n${p3}`;
        const matches = findAllOriginalRangesFromText(
            original,
            "She stepped quietly into the hidden cellar and lit a small lantern.",
        );
        expect(spans(original, matches)).toEqual([[p1.length + 2 + p2.length + 2, original.length, p3]]);
        expect(matches[0].method).toBe("anchor");
        expect(matches[0].confidence).toBeLessThan(0.95);
    });

    it("resolves the inner span when a single line shares an opening", () => {
        const first = "She walked slowly down the hall.";
        const second = "She walked slowly into the *quiet* wooden room.";
        const original = `${first} ${second}`;
        const matches = findAllOriginalRangesFromText(original, "She walked slowly into the quiet wooden room.");
        expect(spans(original, matches)).toEqual([[first.length + 1, original.length, second]]);
        expect(matches[0].method).toBe("anchor");
    });

    it("falls through to fuzzy matching instead of over-spanning when an earlier opening matches and the target starts with emphasis", () => {
        const first = "She walked into the bright room and opened the window.";
        const second = "*She* walked into the dark room and closed the door.";
        const original = `${first} ${second}`;
        const matches = findAllOriginalRangesFromText(original, "She walked into the dark room and closed the door.");
        expect(matches).toHaveLength(1);
        expect(matches[0].method).toBe("fuzzy");
        expect(matches[0].start).toBeGreaterThanOrEqual(first.length + 1);
    });

    it("returns an empty list when head and tail match around unrelated interior text", () => {
        const original =
            "Once upon a time there was a sleepy village tucked behind tall granite mountains, winding silver rivers, ancient pine forests, deep stone quarries, wooden bridges, terraced orchards, and quiet cobblestone lanes where lanterns glowed faintly every evening until night fell.";
        const unrelated = "Once upon a time 48291-KXJ-73049-ZMV-61920-PWQ-85412-BNR-30764-TYL-92815 until night fell.";
        expect(findAllOriginalRangesFromText(original, unrelated)).toEqual([]);
    });

    it("matches long Markdown links and CBS macros via anchor", () => {
        const mdLink =
            "Please open the [detailed documentation page](https://example.com/docs/v2/reference/architecture/overview?section=rendering&tab=markdown&mode=full) before editing.";
        const linkMatches = findAllOriginalRangesFromText(
            mdLink,
            "Please open the detailed documentation page before editing.",
        );
        expect(spans(mdLink, linkMatches)).toEqual([[0, mdLink.length, mdLink]]);
        expect(linkMatches[0].method).toBe("anchor");
        expect(linkMatches[0].confidence).toBeLessThan(0.95);

        const cbsMulti = "She greeted {{char}} and {{user}} warmly inside the hall.";
        const cbsMultiMatches = findAllOriginalRangesFromText(
            cbsMulti,
            "She greeted Alice and Bob warmly inside the hall.",
        );
        expect(spans(cbsMulti, cbsMultiMatches)).toEqual([[0, cbsMulti.length, cbsMulti]]);
        expect(cbsMultiMatches[0].method).toBe("anchor");
    });

    it("handles unclosed brackets and repeated emphasis markers without stalling", () => {
        const prefix = "She opened the door and saw ";
        const suffix = " waiting in the quiet hall.";
        const noisy = "[".repeat(4000) + "*".repeat(2000) + "something";
        const original = `${prefix}${noisy}${suffix}`;
        const matches = findAllOriginalRangesFromText(original, `${prefix}${"[".repeat(4000)}something${suffix}`);
        expect(spans(original, matches)).toEqual([[0, original.length, original]]);
        expect(matches[0].method).toBe("anchor");
    });

    it("selects the full span when the tail appears repeatedly", () => {
        const original = "She walked quickly to the door. *Then* she paused and walked to the door.";
        const matches = findAllOriginalRangesFromText(
            original,
            "She walked quickly to the door. Then she paused and walked to the door.",
        );
        expect(spans(original, matches)).toEqual([[0, original.length, original]]);
        expect(matches[0].method).toBe("anchor");
    });

    it("returns both ranges below 0.95 confidence for two identical emphasis paragraphs", () => {
        const line = "She walked *quietly* into the room.";
        const original = `${line}\n\n${line}`;
        const matches = findAllOriginalRangesFromText(original, "She walked quietly into the room.");
        expect(spans(original, matches)).toEqual([
            [0, line.length, line],
            [line.length + 2, original.length, line],
        ]);
        expect(matches.every((m) => m.method === "anchor" && m.confidence < 0.95)).toBe(true);

        const shortLine = "Greeting<span></span>friends!";
        const shortOriginal = `${shortLine}\n\n${shortLine}`;
        const shortMatches = findAllOriginalRangesFromText(shortOriginal, "Greetingfriends!");
        expect(shortMatches).toHaveLength(2);
        expect(shortMatches.every((m) => m.method === "anchor" && m.confidence < 0.95)).toBe(true);
    });

    it("returns an empty list for an unmatched 220-char selection instead of accepting pruned edit distances", () => {
        const original =
            "The quick brown fox jumps over the lazy dog repeatedly throughout the quiet afternoon while birds sing in the tall oak trees near the shimmering river bank where travelers rest before continuing their long journey across the misty valley under pale stars.";
        const unmatched =
            "A completely different passage describing astronauts repairing solar panels aboard an orbital station above blue oceans while mission control monitors telemetry signals across distant ground antennas at dawn.";
        expect(unmatched.length).toBeGreaterThanOrEqual(200);
        expect(unmatched.length).toBeLessThanOrEqual(240);
        expect(findAllOriginalRangesFromText(original, unmatched)).toEqual([]);
    });
});

describe("partial edit fallback bounds", () => {
    it("accepts distance 20 and leaves distance 21 to the bigram fallback", () => {
        const selection = "x".repeat(21) + "a".repeat(199);
        const source = (distance: number) => "b".repeat(distance) + selection.slice(distance);
        const fuzzy = findAllOriginalRangesFromText(source(20), selection);
        expect(fuzzy).toMatchObject([{ start: 0, end: 220, method: "fuzzy" }]);
        expect(fuzzy[0].confidence).toBeGreaterThan(0.3);
        expect(fuzzy[0].confidence).toBeLessThan(0.95);
        expect(findAllOriginalRangesFromText(source(21), selection)).toMatchObject([
            { start: 0, end: 220, method: "bigram" },
        ]);
    });

    it("refines a bigram window at 2,000 characters and limits only the fallback beyond it", () => {
        const selection = "x" + "a".repeat(1999);
        const source = ".".repeat(31) + "b" + selection.slice(1) + ".";
        const bigram = findAllOriginalRangesFromText(source, selection);
        expect(bigram).toMatchObject([{ start: 31, end: 2031, method: "bigram" }]);
        expect(bigram[0].confidence).toBeGreaterThan(0.3);
        expect(bigram[0].confidence).toBeLessThanOrEqual(1);
        expect(findAllOriginalRangesFromText(source + "a", selection + "a")).toEqual([]);
        expect(findAllOriginalRangesFromText(selection + "a", selection + "a")).toMatchObject([
            { start: 0, end: 2001, method: "exact" },
        ]);
    });

    it("snaps fuzzy deletions back to the first marker and extends them to the line end", () => {
        const source = "first\n  *Xbcdefghijklmnopq* rest\nend";
        const selection = "abcdefghijklmnopq";
        expect(findAllOriginalRangesFromText(source, selection)).toMatchObject([
            { start: 9, end: 26, method: "fuzzy", confidence: 0.8 },
        ]);
        expect(findAllOriginalRangesFromText(source, selection, "delete")).toMatchObject([
            { start: 8, end: 32, method: "fuzzy+eol+snap", confidence: 0.8 },
        ]);
    });
});

describe("ranges that do not exist in the source", () => {
    const zeroWidth = "\u200b\u200c\u200d";

    it.each([
        ["a zero-width selection", "Hello there", zeroWidth],
        ["a selection of zero-width characters and spaces", "Hello there", ` \u200b \u200d `],
        ["a zero-width source and selection", zeroWidth, "\u200b"],
    ])("answers no match for %s", (_, original, selection) => {
        const block = document.createElement("p");
        block.textContent = selection;
        for (const mode of ["edit", "delete"] as const) {
            expect(findAllOriginalRangesFromText(original, selection, mode)).toEqual([]);
            expect(findAllOriginalRangesFromHtml(original, block, mode)).toEqual([]);
        }
    });

    it.each([
        ["a NaN end", 0, NaN],
        ["a NaN start", NaN, 3],
        ["an infinite end", 0, Infinity],
        ["a negative start", -2, 3],
        ["an end before its start", 4, 2],
        ["an end past the text", 2, 6],
    ])("replaceRange returns the text unchanged for %s", (_, start, end) => {
        expect(replaceRange("Hello", { start, end, method: "exact", confidence: 1 }, "EDIT")).toBe("Hello");
    });

    it.each([
        ["inserts at the end", 5, 5, "HelloEDIT"],
        ["replaces the whole text", 0, 5, "EDIT"],
    ])("replaceRange %s", (_, start, end, edited) => {
        expect(replaceRange("Hello", { start, end, method: "exact", confidence: 1 }, "EDIT")).toBe(edited);
    });
});

describe("anchor matching on a repetitive message", () => {
    // Every decoy repeats the selection's first and last 12 characters, so each of its openings pairs
    // with each ending in reach (2.5 times the selection, or 300 characters more than it).
    const head = "The old bell";
    const tail = "at midnight.";
    const decoy = `${head} ${tail} `;
    const digits = "0123456789 ";
    it.each([
        // About 4,700 spans, which hold about 850,000 characters.
        {
            limit: "4,000 spans",
            decoys: decoy.repeat(370),
            middle: "rang twice over the harbor",
            markup: 290,
        },
        // About 1,000 spans, which hold over 1,500,000 characters.
        {
            limit: "1,000,000 source characters",
            decoys: (decoy + digits.repeat(25)).repeat(110),
            middle: "sailors slept below deck while waves rolled past the pier ".repeat(20).trim(),
            markup: 1700,
        },
    ])(
        "past $limit, scores the spans closest in length to the selection, wherever they are",
        ({ decoys, middle, markup }) => {
            const selection = `${head} ${middle} ${tail}`;
            const firstWord = middle.split(" ")[0];
            const rest = middle.slice(firstWord.length);

            // Behind every decoy, and two characters longer than the selection.
            const close = `${head} *${firstWord}*${rest} ${tail}`;
            const closeSource = `${decoys}\n\n${close}`;
            const closeMatches = findAllOriginalRangesFromText(closeSource, selection);
            expect(spans(closeSource, closeMatches)).toEqual([[decoys.length + 2, closeSource.length, close]]);
            expect(closeMatches[0].method).toBe("anchor");

            // Markup makes this passage longer than the decoys' spans: it matches alone, and is past the
            // limit behind them.
            const distant = `${head} [${firstWord}](https://example.com/${"z".repeat(markup - 24)})${rest} ${tail}`;
            expect(findAllOriginalRangesFromText(distant, selection)).toMatchObject([
                { start: 0, end: distant.length, method: "anchor" },
            ]);
            const crowded = findAllOriginalRangesFromText(`${decoys}\n\n${distant}`, selection);
            expect(crowded.filter((match) => match.method === "anchor")).toEqual([]);
        },
    );
});
