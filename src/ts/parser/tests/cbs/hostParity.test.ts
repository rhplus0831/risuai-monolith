import { readFileSync } from "node:fs";
import { createNodeCbsHost } from "../../../../../server/src/tests/cbsHost";
import type { Database } from "../../../../../shared/database";
import * as chatStore from "../../../storage/chatStore.svelte";
import { chatWindowFixture } from "../../../storage/tests/chatWindowFixture";
import { settings, activePreset } from "../../../storage/settingsViews.svelte";
import { createCbsEvaluator } from "../../../../../shared/cbs/evaluator";
import { pickHashRand } from "../../../../../shared/hashRand";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// The client half of the host-parity test: the cases of `server/src/tests/fixtures/cbs-parity.json`
// through the client wrapper (`risuChatParser` with the live-database host of `parser.svelte.ts`:
// the selection, `CurrentTriggerIdStore`, `window`, `navigator`, the chat variables).
// `server/src/tests/cbs.test.ts` answers the same cases from a Node host; the expected values are
// hand-derived and pin the legacy quirks.

vi.mock(import("../../../stores.svelte"), async () => {
    const { writable } = await vi.importActual<typeof import("svelte/store")>("svelte/store");
    return (await import("src/ts/tests/storesMock")).createStoresMock({
        CurrentTriggerIdStore: writable<string | null>(null),
        CharEmotion: writable({}),
    });
});

vi.mock(import("../../../storage/database.svelte"), () => {
    return {
        appVer: "1234.5.67",
        // `findCharacterbyId` builds a blank character for an unknown speaker.
        defaultSdDataFunc: () => [],
    } as unknown as typeof import("../../../storage/database.svelte");
});

vi.mock(import("../../../globalApi.svelte"), async () =>
    (await import("../../../tests/globalApiMock")).createGlobalApiMock({ getFileSrc: () => Promise.resolve("") }),
);

import {
    ParseMarkdown,
    trimMarkdown,
    risuChatParserForDisplay,
    isDisplayCbsHistoryFree,
    risuChatParser,
} from "../../parser.svelte";
import { CurrentTriggerIdStore } from "../../../stores.svelte";
import { characterList } from "../../../storage/characterStore.svelte";
import {
    forgetCharacter,
    appendMessage,
    removeMessages,
    setChatMeta,
    chatWindow,
    initializeChats,
} from "../../../storage/chatStore.svelte";
import { selectCharacter, selectedIndex } from "../../../storage/selection.svelte";
import { installFlatDatabaseWithChats } from "../../../storage/tests/installFlatDatabase";

type ParityCase = {
    name: string;
    input: string;
    expected: string;
    triggerId?: string;
    arg?: {
        chatID?: number;
        chatRef?: { chaId: string; chatId: string };
        charaId?: string;
        chara?: string;
        rmVar?: boolean;
        consistantChar?: boolean;
    };
};

const parity = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, "../../../../../server/src/tests/fixtures/cbs-parity.json"), "utf8"),
) as {
    fixedTime: string;
    viewport: { width: number; height: number };
    browserLanguage: string;
    selectedCharID: number;
    database: unknown;
    cases: ParityCase[];
};

const previousTz = process.env.TZ;

beforeAll(() => {
    process.env.TZ = "UTC";
    expect(new Date(parity.fixedTime).getHours()).toBe(12);
    Object.defineProperty(window, "innerWidth", { value: parity.viewport.width, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: parity.viewport.height, configurable: true });
    Object.defineProperty(navigator, "language", { value: parity.browserLanguage, configurable: true });
});

afterAll(() => {
    if (previousTz === undefined) {
        delete process.env.TZ;
    } else {
        process.env.TZ = previousTz;
    }
});

beforeEach(() => {
    vi.useFakeTimers({ now: new Date(parity.fixedTime), toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    // The capture installed in the records (as the removed `setDatabaseLite` installed a database;
    // there is no whole-database object), since the parser reads the settings through the record
    // views and the characters through the character store. It is the flat shape the Node host
    // reads: its root preset fields become the one preset's. The records hold no chats: the
    // capture's chats are held in the chat
    // module, as boot assembles them, and each character's chat page selected (every chat page of
    // the capture is 0, its first chat, which `initializeChats` selects).
    forgetCharacter("char-sel", { discard: true });
    const database = JSON.parse(JSON.stringify(parity.database));
    installFlatDatabaseWithChats(database, "parity-preset");
    initializeChats();
    selectCharacter(characterList()[parity.selectedCharID].chaId);
    CurrentTriggerIdStore.set(null);
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("the client wrapper answers the host-parity cases", () => {
    test("the window and navigator stand in for the capture's viewport and locale", () => {
        expect([window.innerWidth, window.innerHeight, navigator.language]).toEqual([1280, 720, "en-US"]);
        expect(selectedIndex()).toBe(0);
    });

    for (const entry of parity.cases) {
        test(entry.name, () => {
            CurrentTriggerIdStore.set(entry.triggerId ?? null);
            const { charaId, ...rest } = entry.arg ?? {};
            const arg: Parameters<typeof risuChatParser>[1] = { ...rest };
            if (charaId) {
                arg.chara = characterList().find((candidate) => candidate.chaId === charaId);
            }
            expect(risuChatParser(entry.input, arg)).toBe(entry.expected);
        });
    }
});

const windowRef = { chaId: "char-sel", chatId: "chat-sel-1" };

test("only CBS calls that need whole-chat coordinates subscribe to them, including nested calls", () => {
    const reads = vi.spyOn(chatStore, "chatCoordinates");
    const arg = { chatID: 1, chatRef: windowRef };
    expect(risuChatParser("{{upper::abc}}", arg)).toBe("ABC");
    expect(risuChatParser("{{#func f}}{{upper::xyz}}{{/func}}{{call::f}}", arg)).toBe("XYZ");
    expect(
        risuChatParser("{{chatindex}}|{{lastmessageid}}", { ...arg, absoluteChatIndex: 20, totalMessages: 22 }),
    ).toBe("20|21");
    expect(reads).not.toHaveBeenCalled();
    reads.mockClear();
    activePreset.mainPrompt = "{{#func f}}{{lastmessageid}}{{/func}}{{call::f}}";
    const expected = chatStore.findChat(windowRef)!.message.length - 1;
    expect(risuChatParser("{{mainprompt}}|{{chatindex}}|{{lastmessageid}}", arg)).toBe(`${expected}|1|${expected}`);
    expect(reads).toHaveBeenCalledExactlyOnceWith(windowRef);
});

test("reading card fields never requests its compatibility view of held chats", () => {
    const readChats = vi.fn(() => []);
    const chara = Object.create(characterList()[0], {
        desc: { value: "Card description" },
        chats: { get: readChats },
    });
    expect(risuChatParser("{{description}}", { chara })).toBe("Card description");
    expect(isDisplayCbsHistoryFree("{{description}}", { chara })).toBe(true);
    expect(risuChatParser("plain", { chara })).toBe("plain");
    expect(readChats).not.toHaveBeenCalled();
});

test("window offsets and older-page prepends preserve whole-chat indices and seeded choices without hydration", async () => {
    const database = structuredClone(parity.database) as Database;
    (database.characters[0].chats[0] as unknown as { message: unknown[] }).message = Array.from(
        { length: 6 },
        (_, i) => ({
            chatId: `row-${i}`,
            role: "user",
            data: `line ${i}`,
        }),
    );
    installFlatDatabaseWithChats(structuredClone(database), "parity-preset");
    initializeChats();
    selectCharacter(windowRef.chaId);
    // The legacy server host gets neither absoluteChatIndex nor totalMessages.
    const server = createCbsEvaluator({
        ...createNodeCbsHost(database, { selectedCharID: 0 }),
        pickHashRand,
    }).risuChatParser;
    const source = "{{chatindex}}|{{lastmessageid}}|{{pick::a::b::c::d::e::f::g::h}}|{{rollp::3d100000}}";
    const fullAnswer = server(source, { chatID: 5, chatRef: windowRef });
    expect(fullAnswer.split("|").slice(0, 2)).toEqual(["5", "5"]);
    expect(risuChatParser(source, { chatID: 5, chatRef: windowRef })).toBe(fullAnswer);
    const fixture = chatWindowFixture(windowRef);
    await fixture.page(4, 2);
    for (const parse of [risuChatParser, risuChatParserForDisplay]) {
        expect(parse(source, { chatID: 1, chatRef: windowRef })).toBe(fullAnswer);
        expect(parse("{{chatindex}}", { chatID: -1, chatRef: windowRef })).toBe("-1");
    }
    await fixture.page(2, 2, true);
    expect(risuChatParserForDisplay(source, { chatID: 3, chatRef: windowRef })).toBe(fullAnswer);
    const appended = { chatId: "optimistic", role: "user" as const, data: "New line" };
    appendMessage(windowRef, appended);
    (database.characters[0].chats[0].message as unknown[]).push(appended);
    const appendedAnswer = server(source, { chatID: 5, chatRef: windowRef });
    expect(appendedAnswer.split("|").slice(0, 2)).toEqual(["5", "6"]);
    expect(risuChatParserForDisplay(source, { chatID: 3, chatRef: windowRef })).toBe(appendedAnswer);
    removeMessages(windowRef, ["optimistic"]);
    expect(risuChatParserForDisplay(source, { chatID: 3, chatRef: windowRef })).toBe(fullAnswer);
    expect(chatWindow(windowRef)?.hasOlder).toBe(true);
    expect(fixture.fullReads()).toBe(0);
});

test("proving scalar calls does not subscribe to transcript windows", () => {
    const read = vi.spyOn(chatStore, "chatWindow");
    expect(isDisplayCbsHistoryFree("{{chatindex}} {{user}} {{lastmessageid}}", { chatRef: windowRef })).toBe(true);
    expect(read).not.toHaveBeenCalled();
});

test("the history proof admits scalars and safe nested arguments but rejects transcript readers and runtime-built calls", () => {
    for (const source of [
        "ordinary text",
        "{{user}} / {{chat_index}} / {{lastmessageid}}",
        "{{upper::{{user}}}}",
        "{{pick::a::b}} {{rollp::1d6}}",
    ])
        expect(isDisplayCbsHistoryFree(source), source).toBe(true);
    for (const source of [
        "{{previouschatlog::0}}",
        "{{previous_chat_log::0}}",
        "{{history}}",
        "{{messages}}",
        "{{userhistory}}",
        "{{charhistory}}",
        "{{lastmessage}}",
        "{{previouscharchat}}",
        "{{previoususerchat}}",
        "{{messageidleduration}}",
        "{{idleduration}}",
        "{{messageunixtimearray}}",
        "{{upper::{{previouschatlog::0}}}}",
        "{{bkspc::1}}",
        "{{erase::1}}",
        "{{#each a b}}{{slot}}{{/each}}",
        "{{call::reader}}",
        "{{#if 1}}safe{{/if}}",
        "{{previous{{blank}}chatlog::0}}",
        "{{future_unknown_function}}",
    ])
        expect(isDisplayCbsHistoryFree(source), source).toBe(false);
});

test("the history proof follows persona, author note and prompt text recursively", () => {
    settings.personas[0].personaPrompt = "Safe {{user}}";
    activePreset.mainPrompt = "Safe {{chatindex}}";
    expect(isDisplayCbsHistoryFree("{{persona}} {{authornote}} {{mainprompt}}", { chatRef: windowRef })).toBe(true);
    settings.personas[0].personaPrompt = "{{previous_chat_log::0}}";
    expect(isDisplayCbsHistoryFree("{{persona}}", { chatRef: windowRef })).toBe(false);
    setChatMeta(windowRef, { note: "{{previouschatlog::0}}" });
    expect(isDisplayCbsHistoryFree("{{authornote}}", { chatRef: windowRef })).toBe(false);
    activePreset.mainPrompt = "{{persona}}";
    expect(isDisplayCbsHistoryFree("{{mainprompt}}", { chatRef: windowRef })).toBe(false);
});

test("ordinary and hex styles hydrate before immediate or deferred trim reads selected-chat history", async () => {
    const fixture = chatWindowFixture(windowRef);
    settings.personas[0].personaPrompt = "{{previous_chat_log::0}}";
    fixture.stored.note = "{{upper::{{previouschatlog::0}}}}";
    for (const mode of ["normal", "notrim"] as const) {
        for (const encoded of [false, true]) {
            await fixture.page(1, 1);
            const css =
                '.proof { --first: "{{previous_chat_log::0}}"; --persona: "{{persona}}"; --note: "{{authornote}}"; }';
            const source = encoded
                ? `<risu-style>${Buffer.from(css).toString("hex")}</risu-style>`
                : `<style>${css}</style>`;
            const html = await ParseMarkdown(source, null, mode, 0, undefined, null);
            const trimmed = mode === "notrim" ? trimMarkdown(html) : html;
            expect(trimmed).toContain('"first user line"');
            expect(trimmed).toContain('"FIRST USER LINE"');
            expect(trimmed).not.toContain("Sel answers");
            expect(chatWindow(windowRef)).toBeUndefined();
        }
    }
    expect(fixture.fullReads()).toBe(4);
});

test("plain markup and history-free styles leave the transcript windowed", async () => {
    const fixture = chatWindowFixture(windowRef);
    await fixture.page(1, 1);
    const output = document.createElement("div");
    output.innerHTML = await ParseMarkdown("Plain paragraph", null, "normal", 0, undefined, null);
    expect(output.querySelector("p")?.textContent).toBe("Plain paragraph");

    const css = '.proof { --user: "{{user}}"; }';
    for (const source of [`<style>${css}</style>`, `<risu-style>${Buffer.from(css).toString("hex")}</risu-style>`]) {
        output.innerHTML = await ParseMarkdown(source, null, "normal", 0, undefined, null);
        expect(output.querySelector("style")?.textContent ?? "", source).toMatch(/--user:\s*"User"/);
    }
    expect(fixture.fullReads()).toBe(0);
    expect(chatWindow(windowRef)?.hasOlder).toBe(true);
});
