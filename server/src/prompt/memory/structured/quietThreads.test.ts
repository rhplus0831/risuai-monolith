// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { MemoryEvent, MemoryThread, ReadEntry } from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { quietThreads } from "./quietThreads.ts";

const reply = (messageId: string): ReadEntry => ({ messageId, role: "char", text: messageId });
const greeting = {
    messageId: undefined,
    role: "char",
    text: "Welcome",
    greeting: { fmIndex: -1, hash: "welcome" },
} satisfies ReadEntry;
const thread = (id: string, patch: Partial<MemoryThread> = {}): MemoryThread => ({
    id,
    title: id,
    who: [],
    state: "open",
    ...patch,
});
const event = (id: string, sources: string[], patch: Partial<MemoryEvent> = {}): MemoryEvent => ({
    ...memoryRecords([id]).events[0],
    createdRevision: 1,
    sources: sources.map((messageId) => ({ messageId, index: null, hash: null })),
    ...patch,
});

describe("quietThreads", () => {
    it("counts from the latest opening, writer mention or reminder message in chat order", () => {
        const ids = ["r1", "r2", "r3", "r4", "r5", "r6", "r7"];
        const events = [
            event("journal", ids),
            event("welcome", [], { greeting: greeting.greeting }),
            event("meeting", ["r1", "r4", "r2"]),
            event("pledge", ["r3"], {
                suppressed: true,
                openThreads: {
                    add: [],
                    close: [],
                    transitions: ["promise", "letter"].map((threadId) => ({ threadId, to: "progress" })),
                },
            }),
            event("search", ["r2"], {
                status: "stale",
                openThreads: { add: [], close: ["gate", "map", "promise"], transitions: [] },
            }),
            event("withdrawn", ["r7"], {
                status: "retracted",
                openThreads: { add: [], close: ["gate"], transitions: [] },
            }),
        ];
        const threads = [
            thread("letter", { openedBy: "welcome", state: "partial", reminder: { from: "r5" } }),
            thread("map", { openedBy: "meeting", reminder: { from: "r1" } }),
            thread("promise", { openedBy: "welcome", state: "progress" }),
            thread("gate", { openedBy: "welcome", reminder: { from: "deleted" } }),
            thread("visitor", { openedBy: "welcome" }),
        ];
        expect(quietThreads(events, threads, [greeting, ...ids.map(reply)], new Set(ids), 1)).toEqual({
            listed: [
                { id: "visitor", turns: 7 },
                { id: "gate", turns: 5 },
                { id: "promise", turns: 4 },
                { id: "map", turns: 3 },
                { id: "letter", turns: 2 },
            ],
            total: 5,
        });
    });

    it.each([
        { problem: "a missing block", block: undefined },
        { problem: "a malformed transition", block: { add: [], close: ["named"], transitions: [null] } },
        {
            problem: "a malformed addition",
            block: { add: [{ title: "Missing who" }], close: ["named"], transitions: [] },
        },
    ])("anchors only the thread opened by an event with $problem", ({ block }) => {
        // Stored event bodies can predate the current schema or contain partial data.
        const opening = event("opening", ["first"], { openThreads: block as unknown as MemoryEvent["openThreads"] });
        const events = [opening, event("later", ["next"])];
        const threads = [thread("opened", { openedBy: "opening" }), thread("named")];
        expect(quietThreads(events, threads, [reply("first"), reply("next")], new Set(["first", "next"]), 1)).toEqual({
            listed: [{ id: "opened", turns: 1 }],
            total: 1,
        });
    });

    it.each([
        {
            threshold: 2,
            behavior: "counts only recorded nonblank character replies toward the threshold",
            listed: [{ id: "key", turns: 2 }],
        },
        { threshold: 3, behavior: "omits a thread one recorded reply short of the threshold", listed: [] },
        { threshold: 0, behavior: "omits every thread when the threshold is zero", listed: [] },
    ])("$behavior", ({ threshold, listed }) => {
        const entries: ReadEntry[] = [
            reply("anchor"),
            // Give the marked greeting a recorded id to isolate its exclusion from the other turn filters.
            { ...greeting, messageId: "welcome" },
            reply("first"),
            { ...reply("question"), role: "user" },
            { ...reply("blank"), text: " \t\n" },
            reply("unrecorded"),
            reply("second"),
        ];
        const recorded = new Set(["anchor", "welcome", "first", "question", "blank", "second"]);
        const events = [event("journal", [...recorded])];
        const threads = [thread("key", { reminder: { from: "anchor" } })];
        expect(quietThreads(events, threads, entries, recorded, threshold)).toEqual({ listed, total: listed.length });
    });

    it("lists only unresolved threads with a position and reminders enabled", () => {
        const threads = [
            thread("due", { reminder: { from: "first" } }),
            thread("muted", { openedBy: "start", reminder: "never" }),
            ...(["paused", "done", "cancelled"] as const).map((state) => thread(state, { openedBy: "start", state })),
            thread("unplaced", { openedBy: "gone", reminder: { from: "deleted" } }),
            thread("withdrawn", { openedBy: "retracted" }),
        ];
        const events = [
            event("start", ["first"]),
            event("later", ["next"]),
            event("gone", ["deleted"]),
            event("retracted", ["first"], { status: "retracted" }),
        ];
        expect(quietThreads(events, threads, [reply("first"), reply("next")], new Set(["first", "next"]), 1)).toEqual({
            listed: [{ id: "due", turns: 1 }],
            total: 1,
        });
    });

    it("lists the 20 quietest threads and counts every due thread", () => {
        const ids = Array.from({ length: 22 }, (_, i) => `r${i}`);
        // The 21 threads arrive least quiet first. After r0 there are 21 recorded replies, after r1 there are 20, etc.
        const threads = ids
            .slice(0, -1)
            .reverse()
            .map((from) => thread(`after-${from}`, { reminder: { from } }));
        expect(quietThreads([event("journal", ids)], threads, ids.map(reply), new Set(ids), 1)).toEqual({
            listed: Array.from({ length: 20 }, (_, i) => ({ id: `after-r${i}`, turns: 21 - i })),
            total: 21,
        });
    });
});
