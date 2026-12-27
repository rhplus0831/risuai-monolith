// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Chat } from "../../../shared/database.ts";
import { chatSettingsCopy, SETTINGS_COPY_CHAT_FIELDS } from "./chatSettingsCopy";

const lore = { key: "castle", comment: "Castle", content: "A castle.", mode: "normal", insertorder: 100 };

/** A chat with a conversation behind it: every kind of field the copy has to decide. */
const source = {
    id: "source",
    name: "Source",
    pinned: true,
    memos: { note: { text: "Private note", createdAt: 0, updatedAt: 1 } },
    lastDate: 1,
    message: [{ role: "user", data: "hello", chatId: "m1" }],
    note: "Stay in character.",
    localLore: [lore],
    loreOverrides: [{ entry: { id: "l1" }, off: true }],
    modules: ["mod-1"],
    GLGlobalVariables: { toggle_mood: "1", toggle_title: "", score: "7" },
    togglePresetId: "tp-1",
    oocToggles: { mood: "0" },
    bindedPersona: "u1",
    promptPresetId: "p1",
    modelPresetId: "m1",
    bindingReview: true,
    draftHookId: "hook-1",
    translatorPresetId: "tr-1",
    autoTranslate: true,
    bilingualSentences: 2,
    memoryEnabled: false,
    memoryMode: "structuredMemory",
    memoryPresetId: "mp-1",
    memoryProfileId: "prof-1",
    memoryTrimAck: 3,
    loreBudgetWarnOff: true,
    structuredMemoryLanguage: "ko",
    folderId: "f1",
    fmIndex: 2,
    firstMessageDisabled: true,
    onboardingDone: true,
    scriptstate: { $hp: 10 },
    hypaV3Data: { summaries: [] },
    lastMemory: "summary",
    bookmarks: ["m1"],
    bookmarkNames: { m1: "Start" },
    toolCalls: {},
    suggestMessages: ["Go on"],
    oocLog: { exchanges: [] },
    oocSegment: { id: "s1" },
} as unknown as Chat;

describe("chatSettingsCopy", () => {
    it("keeps the setup and leaves out the conversation, its variables, and its memory data", () => {
        expect(chatSettingsCopy(source, "Source (Settings)", "copy")).toEqual({
            id: "copy",
            name: "Source (Settings)",
            message: [],
            note: "Stay in character.",
            localLore: [lore],
            loreOverrides: [{ entry: { id: "l1" }, off: true }],
            modules: ["mod-1"],
            GLGlobalVariables: { toggle_mood: "1", toggle_title: "" },
            togglePresetId: "tp-1",
            oocToggles: { mood: "0" },
            bindedPersona: "u1",
            promptPresetId: "p1",
            modelPresetId: "m1",
            bindingReview: true,
            draftHookId: "hook-1",
            translatorPresetId: "tr-1",
            autoTranslate: true,
            bilingualSentences: 2,
            memoryEnabled: false,
            memoryMode: "structuredMemory",
            memoryPresetId: "mp-1",
            memoryProfileId: "prof-1",
            loreBudgetWarnOff: true,
            structuredMemoryLanguage: "ko",
            folderId: "f1",
            fmIndex: 2,
            firstMessageDisabled: true,
        });
    });

    it("does not read messages, memos or the OOC log from a live chat", () => {
        const reads: string[] = [];
        const live = new Proxy(source, {
            get(target, key, receiver) {
                if (key === "message" || key === "memos" || key === "oocLog") reads.push(key);
                return Reflect.get(target, key, receiver);
            },
        });
        expect(chatSettingsCopy(live, "Settings", "copy").note).toBe(source.note);
        expect(reads).toEqual([]);
    });

    it("leaves a variable map without prompt toggles out, and starts a bare source with an empty note and lore", () => {
        const bare = { name: "Bare", message: [], GLGlobalVariables: { score: "7" } } as unknown as Chat;
        expect(chatSettingsCopy(bare, "Bare (Settings)", "copy")).toEqual({
            id: "copy",
            name: "Bare (Settings)",
            message: [],
            note: "",
            localLore: [],
        });
    });

    it("carries no field the source does not hold, whatever the table says", () => {
        const copy = chatSettingsCopy({ name: "N", note: "", localLore: [], message: [] }, "N (Settings)", "copy");
        const copied = Object.keys(SETTINGS_COPY_CHAT_FIELDS).filter((key) => Object.hasOwn(copy, key));
        expect(copied.sort()).toEqual(["id", "localLore", "name", "note"]);
    });
});

it("copies a chat's version pin into its settings-only copy without changing the source", () => {
    const pinned = { ...source, characterVersionId: "version-1" };
    const before = structuredClone(pinned);
    const copy = chatSettingsCopy(pinned, "Pinned settings", "copy");
    expect(copy).toMatchObject({ id: "copy", name: "Pinned settings", message: [], characterVersionId: "version-1" });
    expect(pinned).toEqual(before);
    expect(chatSettingsCopy(source, "Head settings", "head")).not.toHaveProperty("characterVersionId");
    expect(chatSettingsCopy(source, "Head settings", "head")).not.toHaveProperty("onboardingDone");
});
