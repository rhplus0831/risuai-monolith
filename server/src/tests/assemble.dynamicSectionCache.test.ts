// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    markedIndexes,
    SECTION_BEFORE_LAST_MESSAGE,
    SECTION_BEHIND_FIXED_HISTORY,
    SECTION_WITH_CACHE_CARD,
    type SectionSend,
    sendSectionTurns,
} from "./dynamicSectionCacheSends.ts";

// What automatic cache points mark around the `dynamic` card's section, over the five sends of
// `dynamicSectionCacheSends.ts`. A provider allows four markers a request.

const bare = (formated: readonly OpenAIChat[]) => formated.map(({ role, content }) => ({ role, content }));

/** The index of the first entry whose role or text is not `before`'s. */
function firstDifference(before: readonly OpenAIChat[], next: readonly OpenAIChat[]): number {
    const [a, b] = [bare(before), bare(next)];
    const at = a.findIndex((entry, index) => entry.role !== b[index]?.role || entry.content !== b[index]?.content);
    return at === -1 ? a.length : at;
}

/**
 * The entries with a hint for the request layer: `blocks` keep one form in a request whether marked or not,
 * and `yields` are the markers that give way first where a request has fewer than four places.
 */
const hints = (formated: readonly OpenAIChat[]) => ({
    blocks: formated.flatMap((entry, index) => (entry.cacheBlock ? [index] : [])),
    yields: formated.flatMap((entry, index) => (entry.cacheYield ? [index] : [])),
});
const NO_HINTS = { blocks: [], yields: [] };
const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, at) => start + at);

/** The text of each marked entry, cut to where a test can name it. */
const markedTexts = ({ formated }: SectionSend) =>
    markedIndexes(formated).map((index) => formated[index].content.split("\n")[0]);

describe("automatic cache points and the dynamic section", () => {
    it("mark the section's end behind the three markers of the front, on every send", async () => {
        const sends = await sendSectionTurns();
        expect(sends.map(({ name, report }) => [name, report?.action, report?.patches])).toEqual([
            ["initial", "compose", 0],
            ["relationship", "append", 1],
            ["lorebook", "append", 2],
            ["unchanged", "reuse", 2],
            ["compacted", "rebuild", 0],
        ]);
        for (const { formated, start, end } of sends) {
            // The rules, long-term memory and the lorebook card, as without a section; then the section's end.
            expect(markedIndexes(formated)).toEqual([0, 1, 2, end]);
            expect(start).toBe(3);
            expect(formated.slice(0, 3).map(({ content }) => content)).toEqual([
                "Rules",
                expect.stringContaining("Current facts:\nAda | identity: Lighthouse keeper"),
                "Mist",
            ]);
            // What changes every turn stands behind the last marker: the current point, then the history.
            expect(formated[end + 1].content).toMatch(/^Current point: Turn \d+\.$/);
            expect(formated.slice(end + 2).every(({ role }) => role !== "system")).toBe(true);
            // The whole section keeps one form, and the rules give way first: long-term memory covers them.
            expect(hints(formated)).toEqual({ blocks: range(start, end), yields: [0] });
        }
        expect(sends.map(markedTexts).map((texts) => texts.at(-1))).toEqual([
            "Ongoing details:",
            expect.stringContaining("Updates to the entries above follow"),
            "<Update 2>",
            "<Update 2>",
            "<Active Lorebook Entries>",
        ]);
    });

    it("leave everything up to the last send's marker as it was sent, until the section is compacted", async () => {
        const sends = await sendSectionTurns();
        for (const [index, send] of sends.entries()) {
            if (index === 0) continue;
            const before = sends[index - 1];
            const differs = firstDifference(before.formated, send.formated);
            if (send.name === "compacted") {
                // A new base: the first difference is the section's first entry, behind the front's markers.
                expect(differs).toBe(before.start);
                expect(bare(send.formated).slice(0, 3)).toEqual(bare(before.formated).slice(0, 3));
                continue;
            }
            expect(differs).toBe(before.end + 1);
            // One update is one entry more, and a send that changed nothing marks the same entry.
            expect(send.end - before.end).toBe(send.name === "unchanged" ? 0 : 1);
            expect(send.entries.slice(0, before.entries.length)).toEqual(before.entries);
        }
    });

    it("stay with the history where history in front of the card grows, since each send composes the section anew", async () => {
        const [withSection, without] = await Promise.all([
            sendSectionTurns({ template: SECTION_BEFORE_LAST_MESSAGE }),
            sendSectionTurns({ template: SECTION_BEFORE_LAST_MESSAGE, section: undefined }),
        ]);
        expect(withSection.map(({ report }) => [report?.action, report?.reason, report?.patches])).toEqual([
            ["compose", "initial", 0],
            ["rebuild", "prefixChanged", 0],
            ["rebuild", "prefixChanged", 0],
            // A base that says what the last one said is sent as it is, behind history no send had there.
            ["reuse", undefined, 0],
            ["rebuild", "compact", 0],
        ]);
        for (const [index, { formated, start }] of withSection.entries()) {
            // The front's three, then the newest history entry in front of the card.
            expect(markedIndexes(formated)).toEqual([0, 1, 2, start - 1]);
            expect(formated[start - 1].role).not.toBe("system");
            expect(markedIndexes(formated)).toEqual(markedIndexes(without[index].formated));
            expect(hints(formated)).toEqual(NO_HINTS);
        }
    });

    it("give the section's end its marker before a fixed range of history in front of it gets the rest", async () => {
        const withMemory = await sendSectionTurns({ template: SECTION_BEHIND_FIXED_HISTORY });
        for (const { formated, start, end } of withMemory) {
            expect(start).toBe(5);
            expect(markedIndexes(formated)).toEqual([0, 1, 2, end]);
            expect(hints(formated)).toEqual({ blocks: range(start, end), yields: [0] });
        }
        expect(withMemory.map(({ report }) => report?.action)).toEqual([
            "compose",
            "append",
            "append",
            "reuse",
            "rebuild",
        ]);

        // Without memory the rules and the card are one entry of fixed text with one marker, and the two
        // history entries take two of those left beside the section's.
        const loreOnly = await sendSectionTurns({ template: SECTION_BEHIND_FIXED_HISTORY, memory: false });
        expect(loreOnly.map(({ start }) => start)).toEqual([-1, -1, 3, 3, 3]);
        for (const { formated, end } of loreOnly) {
            expect(formated.slice(0, 3).map(({ content }) => content)).toEqual(["Rules\n\nMist", "Hi!", "first"]);
            expect(markedIndexes(formated)).toEqual(end === -1 ? [0, 1, 2] : [0, 1, 2, end]);
            // The history gives way first, the later entry before the earlier. The fixed text is the front's
            // one marker, so it keeps its place.
            expect(hints(formated)).toEqual(end === -1 ? NO_HINTS : { blocks: range(3, end), yields: [1, 2] });
        }
    });

    it("mark nothing with the setting off", async () => {
        const sends = await sendSectionTurns({}, (h) => {
            h.host.db.automaticCachePoint = false;
        });
        expect(sends.map(({ report }) => report?.action)).toEqual(["compose", "append", "append", "reuse", "rebuild"]);
        for (const { formated } of sends) {
            expect(markedIndexes(formated)).toEqual([]);
            expect(hints(formated)).toEqual(NO_HINTS);
        }
    });

    it("add none of their own beside a template's cache card", async () => {
        const sends = await sendSectionTurns({ template: SECTION_WITH_CACHE_CARD });
        for (const { formated, start } of sends) {
            // The card marks the entry in front of its own place, which the section's text is put behind.
            expect(start).toBe(3);
            expect(markedIndexes(formated)).toEqual([2]);
            expect(formated[2].content).toMatch(/Mist$/);
            expect(hints(formated)).toEqual(NO_HINTS);
        }
    });

    it("mark nothing from the card on where it sends the memory card's own text", async () => {
        const sends = await sendSectionTurns({ section: undefined });
        for (const { formated, report, start } of sends) {
            expect(report).toBeUndefined();
            expect(start).toBe(-1);
            expect(markedIndexes(formated)).toEqual([0, 1, 2]);
            expect(formated[3].content).toMatch(/^Ongoing details:/);
            expect(hints(formated)).toEqual(NO_HINTS);
        }
    });

    it("leave a section a hook changed unmarked, as no later send continues it", async () => {
        const editRequest = (formated: OpenAIChat[]) =>
            formated.map((chat) =>
                chat.content.startsWith("Ongoing details:") ? { ...chat, content: `${chat.content}\n(noted)` } : chat,
            );
        const sends = await sendSectionTurns({}, undefined, { editRequest });
        for (const { formated, start } of sends) {
            // The send hands over no section, so the next one composes a new base.
            expect(start).toBe(-1);
            expect(formated[3].content).toMatch(/^Ongoing details:[^]*\(noted\)$/);
            expect(markedIndexes(formated)).toEqual([0, 1, 2]);
            expect(hints(formated)).toEqual(NO_HINTS);
        }
    });
});
