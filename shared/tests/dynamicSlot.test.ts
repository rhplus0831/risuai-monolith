// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    canInsertDynamicSlotBeforeLastTurn,
    checkDynamicSlotPreference,
    dynamicSlotBeforeChat,
    dynamicSlotBeforeMemory,
    hasDynamicSlot,
    insertDynamicSlotBeforeLastTurn,
    loreCacheApplies,
    type PromptItem,
} from "../prompt.ts";
import { templateCheck } from "../prompt/templateCheck.ts";

const lore: PromptItem = { type: "lorebook" };
const dynamic: PromptItem = { type: "dynamic" };
const fullChat: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: "end" };
const beforeLast: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: -1 };
const lastTurn: PromptItem = { type: "chat", rangeStart: -1, rangeEnd: "end" };

describe("dynamic slot helpers", () => {
    it("detects presence, before-memory warning, and before-chat placement of dynamic slots", () => {
        const memory: PromptItem = { type: "memory" };
        expect(hasDynamicSlot(undefined)).toBe(false);
        expect(hasDynamicSlot([lore, fullChat])).toBe(false);
        expect(hasDynamicSlot([lore, beforeLast, dynamic, lastTurn])).toBe(true);

        expect(dynamicSlotBeforeChat([lore, beforeLast, dynamic, lastTurn])).toBe(false);
        expect(dynamicSlotBeforeChat([lore, dynamic, fullChat])).toBe(true);
        expect(dynamicSlotBeforeChat([lore, dynamic])).toBe(false);

        expect(dynamicSlotBeforeMemory(undefined)).toBe(false);
        expect(dynamicSlotBeforeMemory([memory, lore, dynamic, fullChat])).toBe(false);
        expect(dynamicSlotBeforeMemory([dynamic, memory, lore, fullChat])).toBe(true);
        expect(dynamicSlotBeforeMemory([memory, dynamic, memory, fullChat])).toBe(true);
        expect(dynamicSlotBeforeMemory([lore, dynamic, fullChat])).toBe(false);
    });

    it("enforces dynamic slot preference symmetrically unless opted out or unused", () => {
        expect(
            checkDynamicSlotPreference({
                preferDynamicSlot: true,
                promptTemplate: [lore, fullChat],
                usesDynamicContent: true,
            }),
        ).toBe("missing");

        expect(
            checkDynamicSlotPreference({
                preferDynamicSlot: false,
                promptTemplate: [lore, beforeLast, dynamic, lastTurn],
                usesDynamicContent: true,
            }),
        ).toBe("unexpected");

        expect(
            checkDynamicSlotPreference({
                preferDynamicSlot: true,
                promptTemplate: [lore, beforeLast, dynamic, lastTurn],
                usesDynamicContent: true,
            }),
        ).toBeNull();

        expect(
            checkDynamicSlotPreference({
                preferDynamicSlot: false,
                promptTemplate: [lore, fullChat],
                usesDynamicContent: true,
            }),
        ).toBeNull();

        expect(
            checkDynamicSlotPreference({
                preferDynamicSlot: true,
                promptTemplate: [lore, fullChat],
                ignoreDynamicSlotPreference: true,
                usesDynamicContent: true,
            }),
        ).toBeNull();

        expect(
            checkDynamicSlotPreference({
                preferDynamicSlot: true,
                promptTemplate: [lore, fullChat],
                usesDynamicContent: false,
            }),
        ).toBeNull();
    });

    it("inserts a dynamic slot before the final turn across common chat range shapes", () => {
        expect(insertDynamicSlotBeforeLastTurn([lore, fullChat])).toEqual([lore, beforeLast, dynamic, lastTurn]);
        expect(insertDynamicSlotBeforeLastTurn([lore, { type: "chat", rangeStart: -1000, rangeEnd: "end" }])).toEqual([
            lore,
            beforeLast,
            dynamic,
            lastTurn,
        ]);
        expect(
            insertDynamicSlotBeforeLastTurn([
                lore,
                { type: "chat", rangeStart: 0, rangeEnd: -2 },
                { type: "chat", rangeStart: -2, rangeEnd: "end" },
            ]),
        ).toEqual([
            lore,
            { type: "chat", rangeStart: 0, rangeEnd: -2 },
            { type: "chat", rangeStart: -2, rangeEnd: -1 },
            dynamic,
            lastTurn,
        ]);
        expect(insertDynamicSlotBeforeLastTurn([lore, beforeLast, lastTurn])).toEqual([
            lore,
            beforeLast,
            dynamic,
            lastTurn,
        ]);
        expect(insertDynamicSlotBeforeLastTurn([lore, beforeLast, dynamic, lastTurn])).toEqual([
            lore,
            beforeLast,
            dynamic,
            lastTurn,
        ]);

        // Positive rangeStart or templates without an end-covering chat card decline unsafe auto-insertion.
        const positiveSplit: PromptItem[] = [
            lore,
            { type: "chat", rangeStart: 0, rangeEnd: 1 },
            { type: "chat", rangeStart: 1, rangeEnd: "end" },
        ];
        expect(canInsertDynamicSlotBeforeLastTurn(positiveSplit)).toBe(false);
        expect(insertDynamicSlotBeforeLastTurn(positiveSplit)).toEqual(positiveSplit);

        const noEndChat: PromptItem[] = [lore, { type: "chat", rangeStart: 0, rangeEnd: 2 }];
        expect(canInsertDynamicSlotBeforeLastTurn(noEndChat)).toBe(false);
        expect(insertDynamicSlotBeforeLastTurn(noEndChat)).toEqual(noEndChat);

        expect(canInsertDynamicSlotBeforeLastTurn([lore, fullChat])).toBe(true);
        expect(canInsertDynamicSlotBeforeLastTurn([lore, beforeLast, dynamic, lastTurn])).toBe(false);
    });

    it("tolerates malformed null or non-object template entries without throwing", () => {
        const malformed = [null, undefined, 42, lore, fullChat] as unknown as PromptItem[];
        expect(hasDynamicSlot(malformed)).toBe(false);
        expect(dynamicSlotBeforeChat(malformed)).toBe(false);
        expect(loreCacheApplies(malformed)).toBe(false);
        expect(canInsertDynamicSlotBeforeLastTurn(malformed)).toBe(true);
        expect(insertDynamicSlotBeforeLastTurn(malformed)).toEqual([
            null,
            undefined,
            42,
            lore,
            beforeLast,
            dynamic,
            lastTurn,
        ]);
    });

    it("requires an explicit dynamic slot in loreCacheApplies and warns in templateCheck when dynamic precedes memory or chat", () => {
        expect(loreCacheApplies([lore, fullChat])).toBe(false);
        expect(loreCacheApplies([lore, beforeLast, dynamic, lastTurn])).toBe(true);
        expect(loreCacheApplies([{ type: "memory" }, lore, dynamic, fullChat])).toBe(true);
        expect(loreCacheApplies([dynamic, lore, fullChat])).toBe(false);

        const beforeChatWarnings = templateCheck({
            promptTemplate: [
                { type: "plain", type2: "main", role: "system", text: "Main" },
                { type: "plain", type2: "globalNote", role: "system", text: "Note" },
                { type: "description" },
                { type: "memory" },
                lore,
                dynamic,
                fullChat,
            ],
        });
        expect(beforeChatWarnings).toContain(
            "Dynamic content entry is placed before chat history; chat messages after it will not reuse prompt cache when dynamic content changes",
        );
        expect(beforeChatWarnings).not.toContain(
            "Dynamic content entry is placed before a memory entry, which prevents long-term memory from reusing prompt cache",
        );

        const beforeMemoryWarnings = templateCheck({
            promptTemplate: [
                { type: "plain", type2: "main", role: "system", text: "Main" },
                { type: "plain", type2: "globalNote", role: "system", text: "Note" },
                { type: "description" },
                lore,
                beforeLast,
                dynamic,
                { type: "memory" },
                lastTurn,
            ],
        });
        expect(beforeMemoryWarnings).toContain(
            "Dynamic content entry is placed before a memory entry, which prevents long-term memory from reusing prompt cache",
        );
    });
});
