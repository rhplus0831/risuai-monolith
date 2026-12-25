import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeModelProfiles } from "../../shared/presets.ts";
import { language } from "src/lang";
import { createHypaV3Preset } from "../../shared/hypaV3Presets.ts";
import type { Chat, Message } from "../../shared/database.ts";
import {
    MEMORY_RESTORE_BODY_BYTES,
    sealHypaV3Data,
    type StructuredMemoryFileRecords,
} from "../../shared/structuredMemory.ts";
import { deferred } from "./storage/tests/fakeResourceServer";
import { bootMutations, mutationSync, plain } from "./storage/tests/mutationStoresHarness";

// `importChat` writes the character selected when the dialog opened, captured by id,
// over the real save adapter and the real server store (`storeBackedServer.ts`). A `jsonl` chat and a
// `risuChat` v2 file with folders land in that character after the selection moved, after the list
// was reordered, and after the record was replaced under the same id (the name substitution and the
// folder collision check read the record as it is when the file arrives). The folders are written
// with `updateCharacter` and reach the server with the chats. `changeChatTo(0)` runs only while that
// character is still selected, so another character's chat selection never moves. A target deleted
// while the dialog was open answers `errors.importTargetGone` and writes nothing.

const { server, alerts, picker } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        error: vi.fn(),
        select: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        confirm: vi.fn(async () => true),
        store: { set: vi.fn(), subscribe: vi.fn() },
    },
    /** What the next `selectSingleFile` answers with; a test's answer runs its "while the dialog is open" step first. */
    picker: { answer: async (): Promise<{ name: string; data: Uint8Array } | null> => null },
}));

vi.mock("./storage/serverAuth", () => ({
    ensureAuth: async () => {},
    authFetch: (path: string, init?: RequestInit) => server.current.fetch(path, init),
    getNodeServerProxyAuth: async () => "signed-token",
}));
vi.mock("./alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertSelect: alerts.select,
        alertNormal: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertConfirm: alerts.confirm,
        alertStore: alerts.store,
    }),
);
vi.mock("./parser/parser.svelte", () => ({
    hasher: vi.fn(async () => ""),
    risuChatParser: vi.fn((text: string) => text),
    parseMarkdownSafe: vi.fn((text: string) => text),
}));
vi.mock("./process/index.svelte", () => ({}));
vi.mock("./translator/translator", () => ({ translateHTML: vi.fn() }));
vi.mock("./process/inlayScreen", () => ({ updateInlayScreen: vi.fn() }));
vi.mock("./process/files/inlays", () => ({
    reencodeImage: vi.fn(async (img: Uint8Array) => img),
    getInlayAsset: vi.fn(),
    writeInlayImage: vi.fn(),
}));
vi.mock("./tokenizer", () => ({ tokenize: vi.fn(async () => 0) }));

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const jsonl = () => ({
    name: "chat.jsonl",
    data: new TextEncoder().encode(
        [
            JSON.stringify({ user_name: "u", character_name: "c" }),
            JSON.stringify({ name: "u", is_user: true, mes: "hello {{char}}, I am {{user}}" }),
            JSON.stringify({ name: "c", is_user: false, mes: "<char> answers" }),
        ].join("\n"),
    ),
});
const chatV2 = (name: string, folderId: string | null, text: string) => ({
    name,
    message: [{ role: "user", data: text }],
    note: "",
    localLore: [],
    folderId,
    fmIndex: -1,
});
/** A `risuChat` v2 export with two folders: `f1` collides with Alpha's folder, `f2` is new. */
const v2 = () => ({
    name: "chats.json",
    data: encode({
        type: "risuChat",
        ver: 2,
        folders: [
            { id: "f1", name: "Dup", color: "", folded: false },
            { id: "f2", name: "New", color: "", folded: false },
        ],
        data: [chatV2("In f1", "f1", "one"), chatV2("In f2", "f2", "two"), chatV2("Loose", null, "three")],
    }),
});
const folder = (id: string, name: string) => ({ id, name, color: "", folded: false });
const memoImportFormats = ["risuChat v2", "risuAllChats v2", "HTML .idat"] as const;
function memoImportFile(format: (typeof memoImportFormats)[number], chat: unknown) {
    if (format === "HTML .idat") {
        const embedded = document.createElement("div");
        embedded.className = "idat";
        embedded.textContent = JSON.stringify(chat);
        return { name: "chat.html", data: new TextEncoder().encode(embedded.outerHTML) };
    }
    const single = format === "risuChat v2";
    return {
        name: "chat.json",
        data: encode({
            type: single ? "risuChat" : "risuAllChats",
            ver: 2,
            folders: [folder("memo-folder", "Memo import")],
            data: single ? chat : [chat],
        }),
    };
}

/**
 * Boots the harness with Alpha (one chat `a1`, a folder `f1`) selected and Beta (chats `b1`, `b2`, the
 * second one selected), and loads `characters.ts` on that graph. `alphaFields` goes into Alpha's
 * creation: its version list, say, which an ordinary edit does not change.
 */
async function boot(alphaFields: Record<string, unknown> = {}) {
    vi.resetModules();
    const booted = await bootMutations((fake) => {
        server.current = fake;
    });
    const { characterStore, chat, selectionModule, characterList, sync, fake } = booted;
    const index = (chaId: string) => characterList().findIndex((entry: any) => entry?.chaId === chaId);
    const alpha = characterStore.addCharacter({
        type: "character",
        name: "Alpha",
        chatFolders: [folder("f1", "Alpha folder")],
        chats: [{ id: "a1", name: "A1", message: [], note: "", localLore: [] }],
        ...alphaFields,
    });
    const beta = characterStore.addCharacter({
        type: "character",
        name: "Beta",
        chats: [
            { id: "b1", name: "B1", message: [], note: "", localLore: [] },
            { id: "b2", name: "B2", message: [], note: "", localLore: [] },
        ],
    });
    chat.selectChat(beta, "b2");
    selectionModule.selectCharacter(alpha);
    await sync.flushResources();
    fake.requests.length = 0;
    // `globalApi` and `util` stay real (a `vi.mock` wrapper would outlive `vi.resetModules` and keep
    // the first graph's records, so `changeChatTo` would look at a stale selection); the file dialog
    // is spied on this graph's `util`.
    const util = await import("./util");
    vi.spyOn(util, "sleep").mockResolvedValue(undefined);
    vi.spyOn(util, "selectSingleFile").mockImplementation(() => picker.answer() as any);
    const globalApi = await import("./globalApi.svelte");
    const downloads: { name: string; data: string }[] = [];
    vi.spyOn(globalApi, "downloadFile").mockImplementation(async (name, data) => {
        downloads.push({
            name,
            data: typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString("utf8"),
        });
    });
    const characters = await import("./characters");
    const binding = await import("./storage/chatBinding.svelte");
    const select = (chaId: string) => selectionModule.selectCharacter(chaId);
    const chatsOf = (chaId: string) => plain(booted.character(chaId).chats) as any[];
    const texts = (chaId: string, at: number) => chatsOf(chaId)[at].message.map((message: any) => message.data);
    /** Runs `importChat` with `file`, after `during` ran while the dialog was open. */
    const run = async (
        file: { name: string; data: Uint8Array } | null,
        during: () => Promise<void> | void = () => {},
    ) => {
        picker.answer = async () => {
            await during();
            return file;
        };
        await characters.importChat();
    };
    return { ...booted, characters, binding, alpha, beta, index, select, chatsOf, texts, run, downloads };
}

// The first boot compiles the module graph; done once here so no test pays for it, in the
// harness's order (the stores before the modules that reach back into them at load).
beforeAll(async () => {
    await import("./stores.svelte");
    await import("./storage/database.svelte");
    await import("./characters");
}, 60_000);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.stubGlobal("location", { reload: vi.fn() });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    mutationSync.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    server.current?.close();
});

describe("importChat writes the character selected when the dialog opened", () => {
    it("imports a v2 chat file without folders without rewriting the character record", async () => {
        const { run, beta, select, chatsOf, sync, fake } = await boot();
        select(beta);
        const before = plain(fake.record("characters", beta));
        expect(before.data).not.toHaveProperty("chatFolders");
        await run({
            name: "without-folders.json",
            data: encode({ type: "risuChat", ver: 2, folders: [], data: chatV2("No folders", null, "Imported reply") }),
        });
        await sync.flushResources();
        const imported = chatsOf(beta)[0];
        expect(imported).toMatchObject({ name: "No folders", message: [{ role: "user", data: "Imported reply" }] });
        expect(fake.chat(beta, imported.id)?.data.name).toBe("No folders");
        expect(fake.record("characters", beta)).toEqual(before);
        expect(alerts.normal).toHaveBeenCalledWith(language.successImport);
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("refuses a JSON chat with numeric message data through the error alert and adds no chat", async () => {
        const { run, alpha, chatsOf, sync, serverText } = await boot();
        const before = chatsOf(alpha);
        const serverBefore = serverText();

        await run({
            name: "invalid-data.json",
            data: encode({
                type: "risuChat",
                ver: 1,
                data: {
                    name: "Invalid message data",
                    note: "",
                    localLore: [],
                    message: [{ role: "user", data: 123 }],
                },
            }),
        });

        expect(alerts.error).toHaveBeenCalledExactlyOnceWith(new Error("message.data must be a string"));
        expect(alerts.error.mock.calls[0][0].constructor).toBe(Error);
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(chatsOf(alpha)).toEqual(before);
        await sync.flushResources();
        expect(serverText()).toBe(serverBefore);
    });

    it("refuses a risuChat v2 file with an invalid OOC log before writing a folder or chat", async () => {
        const { run, alpha, chatsOf, character, sync, serverText } = await boot();
        const chatsBefore = chatsOf(alpha);
        const foldersBefore = plain(character(alpha).chatFolders);
        const serverBefore = serverText();

        await run(
            memoImportFile("risuChat v2", {
                ...chatV2("Invalid OOC log", "memo-folder", "Hello"),
                memos: null,
                oocLog: { q: null },
            }),
        );

        expect(alerts.error).toHaveBeenCalledExactlyOnceWith(new Error("a chat.oocLog entry must be a plain object"));
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(chatsOf(alpha)).toEqual(chatsBefore);
        expect(plain(character(alpha).chatFolders)).toEqual(foldersBefore);
        await sync.flushResources();
        expect(serverText()).toBe(serverBefore);
    });

    it("a jsonl chat lands at the top of that character, substitutes its name, and selects it while it is still on screen", async () => {
        const { run, alpha, chatsOf, texts, character, sync, fake, activePersona } = await boot();
        await run(jsonl());
        expect(chatsOf(alpha).map((chat: any) => chat.name)).toEqual(["Imported Chat", "A1"]);
        expect(texts(alpha, 0)).toEqual([`hello Alpha, I am ${activePersona.name}`, "Alpha answers"]);
        expect(chatsOf(alpha)[0].id).toMatch(UUID_V4);
        expect(chatsOf(alpha)[0].folderId).toBeNull();
        // Still selected: the imported chat is the current one.
        expect(character(alpha).chatPage).toBe(0);
        expect(alerts.normal).toHaveBeenCalledWith(language.successImport);
        expect(alerts.error).not.toHaveBeenCalled();
        await sync.flushResources();
        expect(fake.texts(alpha, chatsOf(alpha)[0].id)).toEqual(texts(alpha, 0));
        expect(fake.order(alpha)).not.toBeNull();
    });

    it("after the selection moved to another character, the chat still lands in the captured one and no selection moves", async () => {
        const { run, alpha, beta, select, chatsOf, texts, character, selectionModule, index, sync, fake } =
            await boot();
        await run(jsonl(), () => select(beta));
        expect(chatsOf(alpha).map((chat: any) => chat.name)).toEqual(["Imported Chat", "A1"]);
        expect(texts(alpha, 0)[1]).toBe("Alpha answers");
        expect(chatsOf(beta).map((chat: any) => chat.name)).toEqual(["B1", "B2"]);
        // Beta keeps its second chat selected; Alpha (not on screen) keeps its old chat, now at index 1.
        expect(character(beta).chatPage).toBe(1);
        expect(character(alpha).chatPage).toBe(1);
        expect(selectionModule.selectedIndex()).toBe(index(beta));
        expect(alerts.normal).toHaveBeenCalledWith(language.successImport);
        await sync.flushResources();
        expect(fake.texts(alpha, chatsOf(alpha)[0].id)).toEqual(texts(alpha, 0));
        expect(fake.chat(beta, "b1")).not.toBeNull();
        expect(fake.chat(beta, "b2")).not.toBeNull();
    });

    it("a v2 file with folders: a colliding folder is re-keyed, a new one kept, the folders are written through updateCharacter and saved with the chats", async () => {
        const { run, alpha, beta, select, chatsOf, character, sync, fake, record } = await boot();
        await run(v2(), () => select(beta));
        const folders = plain(character(alpha).chatFolders) as any[];
        expect(folders.map((entry) => entry.name)).toEqual(["Alpha folder", "Dup", "New"]);
        expect(folders[0].id).toBe("f1");
        expect(folders[1].id).toMatch(UUID_V4);
        expect(folders[2].id).toBe("f2");
        const chats = chatsOf(alpha);
        expect(chats.map((chat: any) => chat.name)).toEqual(["In f1", "In f2", "Loose", "A1"]);
        expect(chats[0].folderId).toBe(folders[1].id);
        expect(chats[1].folderId).toBe("f2");
        expect(chats[2].folderId).toBeNull();
        expect(chats.slice(0, 3).every((chat: any) => UUID_V4.test(chat.id))).toBe(true);
        expect(character(beta).chatFolders).toBeUndefined();
        expect(alerts.normal).toHaveBeenCalledWith(language.successImport);
        await sync.flushResources();
        // Alpha is not selected: the folder write reaches the server as its record's own write.
        expect(record("characters", alpha).chatFolders).toEqual(folders);
        for (const chat of chats) {
            expect(fake.chat(alpha, chat.id)?.data.name).toBe(chat.name);
        }
        expect(record("characters", beta).chatFolders).toBeUndefined();
    });

    it.each([
        ["message.data", { message: [{ role: "user", data: 42 }] }, "message.data must be a string"],
        ["message.role", { message: [{ role: "assistant", data: "two" }] }, "message.role must be user or char"],
        ["fmIndex", { fmIndex: "0" }, "chat.fmIndex must be a number"],
    ] as const)("rejects a bad %s in chat 2 before writing v2 folders or chats", async (_, fields, error) => {
        const { run, alpha, chatsOf, character, sync, serverText } = await boot();
        const chatsBefore = chatsOf(alpha);
        const foldersBefore = plain(character(alpha).chatFolders);
        const serverBefore = serverText();
        await run({
            name: "invalid-chats.json",
            data: encode({
                type: "risuAllChats",
                ver: 2,
                folders: [folder("new-folder", "New folder")],
                data: [
                    { ...chatV2("Valid after dropping memos", "new-folder", "one"), memos: null },
                    { ...chatV2("Invalid", "new-folder", "two"), ...fields },
                ],
            }),
        });
        expect(alerts.error).toHaveBeenCalledExactlyOnceWith(new Error(error));
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(chatsOf(alpha)).toEqual(chatsBefore);
        expect(plain(character(alpha).chatFolders)).toEqual(foldersBefore);
        await sync.flushResources();
        expect(serverText()).toBe(serverBefore);
    });

    it("a character list changed around the target (an earlier character removed) does not redirect the write", async () => {
        const { run, alpha, beta, characterStore, chatsOf, characterList, index } = await boot();
        const opened = index(alpha);
        await run(jsonl(), () => {
            // The list is in creation order and changes only through the character module: the
            // harness's `c`, before Alpha, is removed, so the index Alpha had when the dialog opened
            // now names Beta.
            characterStore.removeCharacter("c");
        });
        expect(index(alpha)).toBe(opened - 1);
        expect(characterList()[opened].chaId).toBe(beta);
        expect(chatsOf(alpha).map((chat: any) => chat.name)).toEqual(["Imported Chat", "A1"]);
        for (const entry of characterList() as any[]) {
            if (entry.chaId !== alpha) {
                expect(plain(entry.chats).some((chat: any) => chat.name === "Imported Chat")).toBe(false);
            }
        }
    });

    it("a record replaced under the same id while the dialog was open: the name and the folders are read from the replacement", async () => {
        const { run, alpha, characterStore, chatsOf, texts, character } = await boot();
        await run(jsonl(), () => {
            characterStore.replaceCharacterFields({ chaId: alpha, type: "character", name: "Renamed" });
        });
        expect(texts(alpha, 0)[1]).toBe("Renamed answers");

        await run(v2(), () => {
            // Now `f2` is the folder Alpha has and `f1` is free.
            characterStore.updateCharacter(alpha, { chatFolders: [folder("f2", "Taken")] });
        });
        const folders = plain(character(alpha).chatFolders) as any[];
        expect(folders.map((entry) => entry.name)).toEqual(["Taken", "Dup", "New"]);
        expect(folders[1].id).toBe("f1");
        expect(folders[2].id).toMatch(UUID_V4);
        expect(folders[2].id).not.toBe("f2");
        const chats = chatsOf(alpha);
        expect(chats[0].folderId).toBe("f1");
        expect(chats[1].folderId).toBe(folders[2].id);
    });

    it("a target deleted while the dialog was open answers importTargetGone and writes nothing", async () => {
        const { run, alpha, characterStore, sync, mirrorText, serverText, fake, characterList } = await boot();
        let mirror = "";
        let serverBefore = "";
        let batches = 0;
        await run(v2(), async () => {
            expect(characterStore.removeCharacter(alpha)).toBe(true);
            await sync.flushResources();
            mirror = mirrorText();
            serverBefore = serverText();
            batches = fake.batchCount();
        });
        expect(alerts.error).toHaveBeenCalledWith(language.errors.importTargetGone);
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(mirrorText()).toBe(mirror);
        await sync.flushResources();
        expect(serverText()).toBe(serverBefore);
        expect(fake.batchCount()).toBe(batches);
        expect(characterList().some((entry: any) => entry.chaId === alpha)).toBe(false);
        expect(fake.record("characters", alpha)).toBeNull();
    });

    it("with no character selected the dialog does not open", async () => {
        const { characters, selectionModule } = await boot();
        selectionModule.selectCharacter(null);
        const opened = vi.fn(async () => null);
        picker.answer = opened;
        await characters.importChat();
        expect(opened).not.toHaveBeenCalled();
        expect(alerts.error).not.toHaveBeenCalled();
    });
});

describe("importing chat memos", () => {
    const message = { role: "user", data: "Hello", chatId: "source-message" };
    const chat = {
        ...chatV2("Memo chat", "memo-folder", message.data),
        message: [message],
    };
    const memos = {
        "private-note": {
            text: "Keep this private",
            messageIds: ["source-message", "deleted-message"],
            createdAt: 10,
            updatedAt: 20,
            pinned: true,
        },
    } satisfies Chat["memos"];

    it.each(memoImportFormats)("preserves the memo map and its source IDs from %s", async (format) => {
        const { run, alpha, chatsOf, sync, fake } = await boot();

        await run(memoImportFile(format, { ...chat, memos }));

        const chats = chatsOf(alpha);
        expect(chats.map(({ name }) => name)).toEqual(["Memo chat", "A1"]);
        expect(chats[0].message).toEqual([message]);
        expect(chats[0].memos).toEqual(memos);
        expect(alerts.error).not.toHaveBeenCalled();
        await sync.flushResources();
        expect(fake.chat(alpha, chats[0].id)?.data.memos).toEqual(memos);
    });

    it.each(memoImportFormats)(
        "repairs legacy memo timestamps and drops corrupt entries without losing valid neighbors from %s",
        async (format) => {
            const { run, alpha, chatsOf, sync, fake } = await boot();
            const malformedMemos = {
                ...memos,
                "broken-note": { text: "Broken timestamp", createdAt: 10, updatedAt: "yesterday" },
                legacy: { text: "No timestamps" },
                updatedOnly: { text: "Updated only", updatedAt: 20 },
                corrupt: { text: 42 },
                scalar: "not a memo",
                array: [],
                empty: null,
            };

            await run(memoImportFile(format, { ...chat, memos: malformedMemos }));

            const chats = chatsOf(alpha);
            expect(chats.map(({ name }) => name)).toEqual(["Memo chat", "A1"]);
            expect(chats[0].message).toEqual([message]);
            expect(chats[0].memos).toEqual({
                ...memos,
                "broken-note": { text: "Broken timestamp", createdAt: 10, updatedAt: 10 },
                legacy: { text: "No timestamps", createdAt: 0, updatedAt: 0 },
                updatedOnly: { text: "Updated only", createdAt: 20, updatedAt: 20 },
            });
            expect(alerts.error).not.toHaveBeenCalled();
            await sync.flushResources();
            const saved = fake.chat(alpha, chats[0].id)?.data;
            expect(saved?.name).toBe("Memo chat");
            expect(saved?.memos).toEqual(chats[0].memos);
        },
    );
});

// Every import format passes `importChat`'s `addChats`, which prepares each chat's binding
// (`importedChatBinding`) before `createChat`: the ids that name a prompt preset, model preset, or
// persona here are kept, the others (gone, padded, blank, not a string) dropped, and
// `bindingReview: true` set (an imported `false` overwritten), so the chat is blocked until the
// user confirms it. The saved chat on the server carries the same fields.
describe("importChat prepares each imported chat's binding", () => {
    it("saves imported toggle preset links only when they exist locally, preserving each chat's toggle values", async () => {
        const { run, alpha, chatsOf, settings, sync, fake } = await boot();
        settings.togglePresets = [
            { id: "local-toggle", name: "Local", values: {}, kinds: {}, createdAt: 0, updatedAt: 0 },
        ];
        const inputs = ["local-toggle", "missing-toggle", null, 7, undefined].map((togglePresetId, index) => ({
            ...chatV2(`Imported ${index}`, null, `Message ${index}`),
            togglePresetId,
            GLGlobalVariables: { toggle_title: `Imported text ${index}`, toggle_flag: "0" },
        }));
        await run({ name: "chats.json", data: encode({ type: "risuAllChats", ver: 2, folders: [], data: inputs }) });
        const imported = chatsOf(alpha).slice(0, inputs.length);
        expect(imported).toHaveLength(inputs.length);
        await sync.flushResources();
        for (const [index, chat] of imported.entries()) {
            const stored = fake.chat(alpha, chat.id)!.data;
            for (const copy of [chat, stored]) {
                expect(copy.GLGlobalVariables).toEqual(inputs[index].GLGlobalVariables);
                if (index === 0) expect(copy.togglePresetId).toBe("local-toggle");
                else expect(copy).not.toHaveProperty("togglePresetId");
            }
        }
    });

    /** The ids of the records the harness holds: the first prompt preset, model preset, and persona. */
    const existing = (booted: Awaited<ReturnType<typeof boot>>) => ({
        promptPresetId: booted.settings.presets[0].id as string,
        modelPresetId: booted.settings.modelPresets[0].id as string,
        bindedPersona: booted.activePersona.id as string,
    });
    const chatWith = (name: string, fields: Record<string, unknown>) => ({
        name,
        message: [{ role: "user", data: `${name} text` }],
        note: "a note",
        localLore: [],
        fmIndex: -1,
        ...fields,
    });
    const file = (name: string, value: unknown) => ({ name, data: encode(value) });
    /** The binding fields of a chat as the mirror and the server hold them. */
    const fieldsOf = (chat: Record<string, unknown>) => {
        const picked: Record<string, unknown> = {};
        for (const key of ["modelPresetId", "promptPresetId", "bindedPersona", "bindingReview"]) {
            if (key in chat) {
                picked[key] = chat[key];
            }
        }
        return picked;
    };
    /** The imported chats' fields, in the mirror and on the server after a flush (the top `count` chats). */
    const saved = async (booted: Awaited<ReturnType<typeof boot>>, count: number) => {
        const chats = booted.chatsOf(booted.alpha).slice(0, count);
        await booted.sync.flushResources();
        return chats.map((chat: any) => {
            const stored = booted.fake.chat(booted.alpha, chat.id)!.data as unknown as Record<string, unknown>;
            expect(fieldsOf(stored)).toEqual(fieldsOf(chat));
            expect(booted.binding.chatBinding({ chaId: booted.alpha, chatId: chat.id })).toMatchObject({ ok: false });
            return fieldsOf(chat);
        });
    };

    it("a jsonl chat (no ids) waits for the confirmation", async () => {
        const booted = await boot();
        await booted.run(jsonl());
        expect(await saved(booted, 1)).toEqual([{ bindingReview: true }]);
        expect(booted.binding.chatBinding({ chaId: booted.alpha, chatId: booted.chatsOf(booted.alpha)[0].id })).toEqual(
            {
                ok: false,
                problems: [
                    { field: "modelPresetId", reason: "unset" },
                    { field: "promptPresetId", reason: "unset" },
                    { field: "personaId", reason: "unset" },
                    { field: "review" },
                ],
            },
        );
    });

    it("a risuAllChats v2 file: existing ids kept with an imported false overwritten, gone, padded, blank, and non-string ids dropped", async () => {
        const booted = await boot();
        const ids = existing(booted);
        await booted.run(
            file("chats.json", {
                type: "risuAllChats",
                ver: 2,
                folders: [],
                data: [
                    chatWith("Full", { ...ids, bindingReview: false }),
                    chatWith("Gone", {
                        modelPresetId: "m-gone",
                        promptPresetId: ` ${ids.promptPresetId} `,
                        bindedPersona: "",
                    }),
                    chatWith("Odd", { modelPresetId: 7, promptPresetId: ids.promptPresetId, bindedPersona: null }),
                    chatWith("Bare", {}),
                ],
            }),
        );
        expect(booted.chatsOf(booted.alpha).map((chat: any) => chat.name)).toEqual([
            "Full",
            "Gone",
            "Odd",
            "Bare",
            "A1",
        ]);
        expect(await saved(booted, 4)).toEqual([
            { ...ids, bindingReview: true },
            { bindingReview: true },
            { promptPresetId: ids.promptPresetId, bindingReview: true },
            { bindingReview: true },
        ]);
        expect(alerts.normal).toHaveBeenCalledWith(language.successImport);
        // Confirmed by the user, the fully bound one sends.
        const full = booted.chatsOf(booted.alpha)[0].id;
        booted.binding.chatBindingPatch({ chaId: booted.alpha, chatId: full }, { review: false });
        expect(booted.binding.chatBinding({ chaId: booted.alpha, chatId: full })).toMatchObject({ ok: true });
    });

    it("a risuChat v2 file with one chat", async () => {
        const booted = await boot();
        const ids = existing(booted);
        await booted.run(
            file("chat.json", {
                type: "risuChat",
                ver: 2,
                data: chatWith("One", { modelPresetId: ids.modelPresetId, bindedPersona: "u-gone" }),
            }),
        );
        expect(await saved(booted, 1)).toEqual([{ modelPresetId: ids.modelPresetId, bindingReview: true }]);
    });

    it("a risuAllChats v1 file", async () => {
        const booted = await boot();
        const ids = existing(booted);
        await booted.run(
            file("all.json", {
                type: "risuAllChats",
                ver: 1,
                data: [
                    chatWith("V1 full", { ...ids, bindingReview: false }),
                    chatWith("V1 gone", { modelPresetId: "m-gone", promptPresetId: "p-gone", bindedPersona: "u-gone" }),
                ],
            }),
        );
        expect(booted.chatsOf(booted.alpha).map((chat: any) => chat.name)).toEqual(["V1 full", "V1 gone", "A1"]);
        expect(await saved(booted, 2)).toEqual([{ ...ids, bindingReview: true }, { bindingReview: true }]);
    });

    it("a risuChat v1 file", async () => {
        const booted = await boot();
        const ids = existing(booted);
        await booted.run(
            file("one.json", {
                type: "risuChat",
                ver: 1,
                data: chatWith("Single", { promptPresetId: ids.promptPresetId, bindedPersona: ids.bindedPersona }),
            }),
        );
        expect(await saved(booted, 1)).toEqual([
            { promptPresetId: ids.promptPresetId, bindedPersona: ids.bindedPersona, bindingReview: true },
        ]);
    });

    it("a legacy HTML export", async () => {
        const booted = await boot();
        const ids = existing(booted);
        const chat = chatWith("Html", {
            ...ids,
            promptPresetId: "p-gone",
            bindingReview: false,
            message: [{ role: "user", data: "<tag> & text" }],
        });
        const payload = JSON.stringify(chat).replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const html = `<html><body><div class="idat">${payload}</div></body></html>`;
        await booted.run({ name: "chat.html", data: new TextEncoder().encode(html) });
        expect(booted.chatsOf(booted.alpha)[0]).toMatchObject({ name: "Html", note: "a note" });
        expect(booted.texts(booted.alpha, 0)).toEqual(["<tag> & text"]);
        expect(await saved(booted, 1)).toEqual([
            { modelPresetId: ids.modelPresetId, bindedPersona: ids.bindedPersona, bindingReview: true },
        ]);
    });
});

it("reports no chat data when importing a transcript without an embedded chat", async () => {
    const { run, alpha, chatsOf } = await boot();
    await run({ name: "chat.html", data: new TextEncoder().encode('<div class="chat">Hello, ×××!</div>') });
    expect(alerts.error).toHaveBeenCalledExactlyOnceWith(language.errors.noData);
    expect(chatsOf(alpha)).toHaveLength(1);
});

it.each([
    { description: "an empty note", note: "" },
    { description: "a note that stays out of the file", note: "Not for others" },
])("round-trips an HTML chat with $description and literal character references", async ({ note }) => {
    const { alpha, beta, chat, characters, chatsOf, downloads, run, select, sync, texts } = await boot();
    const message = "&lt;tag&gt; &amp; &#65;";
    const source = chat.createChat(alpha, {
        name: "HTML chat",
        note,
        localLore: [],
        fmIndex: -1,
        message: [{ role: "user", data: message }],
    });
    await sync.flushResources();
    alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");

    await characters.exportChat(source.id!);
    expect(downloads).toHaveLength(1);
    const [{ name, data }] = downloads;
    select(beta);
    await run({ name, data: new TextEncoder().encode(data) });

    expect(alerts.error).not.toHaveBeenCalled();
    expect(alerts.normal).toHaveBeenCalledWith(language.successImport);
    expect(chatsOf(beta)[0]).toMatchObject({ name: "HTML chat", note: "" });
    expect(texts(beta, 0)).toEqual([message]);
});

it("puts into an HTML file only the chat the page shows, and imports it again", async () => {
    const { alpha, beta, chat, characters, chatsOf, downloads, run, select, sync } = await boot();
    const translation = { text: "Private translation", sourceHash: "h", targetLanguage: "ko", translatedAt: 1 };
    const source = chat.createChat(alpha, {
        name: "Shared chat",
        note: "Private note",
        localLore: [
            {
                key: "Private key",
                comment: "Private lore",
                content: "Private lore text",
                mode: "normal",
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
            },
        ],
        memos: { memo: { text: "Private memo", createdAt: 1, updatedAt: 1 } },
        oocLog: {
            ooc: {
                id: "ooc",
                segment: "segment",
                anchorMessageId: "asked",
                question: "Private question",
                answer: "Private answer",
                time: 1,
            },
        },
        oocToggles: { flag: "Private OOC toggle" },
        supaMemoryData: "Private old memory",
        hypaV3Data: { summaries: [{ text: "Private summary", chatMemos: ["asked"], isImportant: false }] },
        scriptstate: { $mood: "Private variable" },
        GLGlobalVariables: { toggle_flag: "Private toggle" },
        sdData: "Private image prompt",
        bookmarks: ["asked"],
        bookmarkNames: { asked: "Private bookmark" },
        fmIndex: -1,
        firstMessageDisabled: true,
        message: [
            { chatId: "asked", role: "user", data: "Question", time: 11, translation },
            {
                chatId: "answered",
                role: "char",
                saying: alpha,
                data: "Kept reply",
                time: 12,
                selected: 1,
                candidates: [
                    { id: "rejected", data: "Private rejected reply" },
                    { id: "kept", data: "Kept reply" },
                ],
                generationInfo: { model: "Private model" },
                promptInfo: {
                    promptName: "Private preset",
                    promptText: [{ role: "system", content: "Private prompt" }],
                },
            },
            { chatId: "aside", role: "user", data: "Aside", time: 13, name: "Private name", isComment: true },
            { chatId: "off", role: "char", saying: alpha, data: "Left out", time: 14, disabled: true },
        ],
    });
    await sync.flushResources();
    alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");

    await characters.exportChat(source.id!);

    const [{ name, data }] = downloads;
    expect(data).not.toContain("Private");
    const message = [
        { chatId: "asked", role: "user", data: "Question", time: 11 },
        { chatId: "answered", role: "char", saying: alpha, data: "Kept reply", time: 12 },
        { chatId: "aside", role: "user", data: "Aside", time: 13, isComment: true },
        { chatId: "off", role: "char", saying: alpha, data: "Left out", time: 14, disabled: true },
    ];
    const embedded = JSON.parse(
        new DOMParser().parseFromString(data, "text/html").querySelector(".idat")!.textContent!,
    );
    expect(embedded).toEqual({
        id: source.id,
        name: "Shared chat",
        note: expect.any(String),
        localLore: [],
        fmIndex: -1,
        firstMessageDisabled: true,
        message,
    });
    // RisuAI's import refuses a chat whose name, note, lore list or messages are missing or empty text.
    expect([embedded.message, embedded.note, embedded.name, embedded.localLore].every(Boolean)).toBe(true);

    select(beta);
    await run({ name, data: new TextEncoder().encode(data) });
    expect(alerts.error).not.toHaveBeenCalled();
    const [imported] = chatsOf(beta);
    expect(imported).toMatchObject({ name: "Shared chat", note: "", localLore: [], firstMessageDisabled: true });
    expect(imported.message.map(({ chatId, saying, ...rest }: any) => rest)).toEqual(
        message.map(({ chatId, saying, ...rest }) => rest),
    );
});

/** Memory HTTP is scripted only in these tests; the real save adapter and server chat store remain in use. */
function serveMemory(
    booted: Awaited<ReturnType<typeof boot>>,
    answer: (chatId: string, route: string, init?: RequestInit) => Response | Promise<Response>,
) {
    const requests: { chatId: string; route: string; body: unknown; saved: unknown }[] = [];
    server.current = {
        close: () => booted.fake.close(),
        fetch: (path: string, init?: RequestInit) => {
            const match = new URL(path, "http://test").pathname.match(
                /^\/api\/memory\/structured\/([^/]+)\/([^/]+)(?:\/(.*))?$/,
            );
            if (!match) return booted.fake.fetch(path, init);
            const chatId = decodeURIComponent(match[2]);
            const route = match[3] ?? "";
            requests.push({
                chatId,
                route,
                body: init?.body ? JSON.parse(init.body as string) : null,
                saved: plain(booted.fake.chat(decodeURIComponent(match[1]), chatId)),
            });
            return answer(chatId, route, init);
        },
    };
    return requests;
}

function fileRecords(id: string): StructuredMemoryFileRecords {
    return {
        pages: [
            {
                id: `page-${id}`,
                type: "location",
                title: `Place ${id}`,
                aliases: [],
                contextMode: "auto",
                sections: [
                    {
                        heading: "Facts",
                        body: `Body ${id}`,
                        provenance: [`event-${id}`],
                        sources: [],
                        locked: false,
                        updatedAt: 1,
                    },
                ],
                links: [],
                history: [],
            },
        ],
        events: [
            {
                id: `event-${id}`,
                title: `Event ${id}`,
                summary: `Summary ${id}`,
                status: "active",
                participants: [],
                storyTime: { text: "Morning" },
                keyLines: [],
                stateChanges: [],
                knowledge: [],
                relationshipShifts: [],
                openThreads: { add: [], close: [], transitions: [] },
                sources: [],
                writerRun: "private-run",
                createdRevision: 7,
            },
        ],
        threads: [{ id: `thread-${id}`, title: `Return ${id}`, who: [], state: "open" }],
    };
}
const pausedChat = (id: string): Chat => ({
    id,
    name: id,
    note: "",
    localLore: [],
    fmIndex: -1,
    hypaV3Data: { summaries: [{ text: "Real HypaV3 summary", chatMemos: ["m0"], isImportant: false }] },
    message: [0, 1].map((i) => ({
        chatId: `${id}-m${i}`,
        role: "char",
        data: `Message ${i}`,
        generationInfo: {
            model: "story-model",
            generationId: `generation-${i}`,
            memory: { state: "skipped", reason: "writerPaused", pages: [], refused: [], unverified: [], warnings: [] },
        },
    })),
});
function pausedRerollChat(id: string): Chat {
    const chat = pausedChat(id);
    chat.message[0].selected = 0;
    chat.message[0].candidates = [
        {
            id: "selected",
            data: "Message 0",
            generationInfo: { ...chat.message[0].generationInfo!, inputTokens: 12 },
        },
        {
            id: "paused",
            data: "Another reply",
            generationInfo: {
                model: "reroll-model",
                generationId: "reroll-generation",
                outputTokens: 34,
                memory: {
                    state: "skipped",
                    reason: "writerPaused",
                    pages: [],
                    refused: [],
                    unverified: [],
                    warnings: [],
                },
            },
            scriptstateAfter: { $mood: "calm" },
        },
    ];
    return chat;
}
function memoryRead(records: StructuredMemoryFileRecords, route: string, runs: unknown[] = []) {
    return Response.json(
        route === "package"
            ? { revision: "r", pages: records.pages, events: records.events, next: null }
            : route === "threads"
              ? { revision: "r", threads: records.threads, next: null }
              : route === "facts"
                ? { revision: "r", facts: records.facts ?? [], next: null }
                : { revision: "r", facts: [], ...records, runs },
    );
}

/** A read's projection in the mirror and in the detached HTTP collection read used by exportAllChats. */
function installReadProjection(b: Awaited<ReturnType<typeof boot>>, input: Chat) {
    const remote = b.fake.chat(b.alpha, input.id!)!;
    const projection = sealHypaV3Data(input.hypaV3Data!);
    b.chat.acceptRemoteChat({ ...remote, data: { ...remote.data, hypaV3Data: projection } });
    const fetch = b.fake.fetch;
    vi.spyOn(b.fake, "fetch").mockImplementation(async (path, init) => {
        const response = await fetch(path, init);
        if (new URL(path, "http://test").pathname !== "/api/resources/read") return response;
        const body = await response.json();
        for (const collection of body.chatCollections ?? []) {
            const chat = collection.chats.find((chat: { id: string }) => chat.id === input.id);
            if (chat) chat.data.hypaV3Data = projection;
        }
        return Response.json(body);
    });
}

it.each([
    { mode: "0", format: "JSON" },
    { mode: "2", format: "HTML .idat" },
    { mode: "all", format: "all chats" },
])(
    "exports $format without a sealed projection after switching memory modes, with records available",
    async ({ mode }) => {
        const b = await boot();
        const input = { ...pausedChat("projected"), memoryMode: "structuredMemory" as const };
        b.chat.createChat(b.alpha, input);
        await b.sync.flushResources();
        installReadProjection(b, input);
        b.chat.setChatMeta({ chaId: b.alpha, chatId: input.id! }, { memoryMode: "hypaV3" });
        serveMemory(b, (chatId, route) => memoryRead(fileRecords(chatId), route));
        if (mode === "all") await b.characters.exportAllChats();
        else {
            alerts.select.mockResolvedValueOnce(mode);
            if (mode === "2") alerts.select.mockResolvedValueOnce("1").mockResolvedValueOnce("0");
            await b.characters.exportChat(input.id!);
        }
        expect(b.downloads).toHaveLength(1);
        const text = b.downloads[0].data;
        const file = mode === "2" ? null : JSON.parse(text);
        const exported = file
            ? mode === "all"
                ? file.data.find((chat: Chat) => chat.id === input.id)
                : file.data
            : JSON.parse(new DOMParser().parseFromString(text, "text/html").querySelector(".idat")!.textContent!);
        if (file) expect(file.structuredMemory).toContainEqual({ chatId: input.id, ...fileRecords(input.id!) });
        expect(exported).not.toHaveProperty("hypaV3Data");
        expect(text).not.toContain("structuredMemoryProjection");
    },
);

it.each(["structuredMemory", "hypaV3"] as const)(
    "exports JSON, HTML and all chats under %s with threads offline, dropping sealed projections and keeping real summaries in JSON",
    async (memoryMode) => {
        const b = await boot();
        const projected = { ...pausedChat("projected"), memoryMode };
        const real = { ...pausedChat("real"), memoryMode };
        for (const input of [projected, real]) b.chat.createChat(b.alpha, input);
        await b.sync.flushResources();
        installReadProjection(b, projected);
        serveMemory(b, (chatId, route) =>
            route === "threads"
                ? Response.json({ error: "Offline" }, { status: 503 })
                : memoryRead(fileRecords(chatId), route),
        );
        for (const input of [projected, real]) {
            for (const mode of ["0", "2"]) {
                alerts.select.mockResolvedValueOnce(mode);
                if (mode === "2") alerts.select.mockResolvedValueOnce("1").mockResolvedValueOnce("0");
                const count = b.downloads.length;
                await b.characters.exportChat(input.id!);
                expect(b.downloads).toHaveLength(count + 1);
                const text = b.downloads.at(-1)!.data;
                const file = mode === "0" ? JSON.parse(text) : null;
                const exported = file
                    ? file.data
                    : JSON.parse(
                          new DOMParser().parseFromString(text, "text/html").querySelector(".idat")!.textContent!,
                      );
                if (file) expect(file).not.toHaveProperty("structuredMemory");
                expect(exported).not.toHaveProperty("structuredMemory");
                if (input === projected || !file) expect(exported).not.toHaveProperty("hypaV3Data");
                else expect(exported.hypaV3Data).toEqual(real.hypaV3Data);
                expect(text).not.toContain("structuredMemoryProjection");
            }
        }
        await b.characters.exportAllChats();
        expect(b.downloads).toHaveLength(5);
        const text = b.downloads.at(-1)!.data;
        const file = JSON.parse(text);
        expect(file).not.toHaveProperty("structuredMemory");
        expect(file.data.find((chat: Chat) => chat.id === projected.id)).not.toHaveProperty("hypaV3Data");
        expect(file.data.find((chat: Chat) => chat.id === real.id).hypaV3Data).toEqual(real.hypaV3Data);
        expect(text).not.toContain("structuredMemoryProjection");
    },
);

it.each(["structuredMemory", "hypaV3"] as const)(
    "exports JSON under %s with real summaries kept and only the receipts removed, and HTML with neither",
    async (memoryMode) => {
        const b = await boot();
        const input = { ...pausedChat("exported"), memoryMode };
        b.chat.createChat(b.alpha, input);
        await b.sync.flushResources();
        const records = fileRecords(input.id!);
        serveMemory(b, (_chatId, route) =>
            memoryRead(records, route, [{ id: "private-run", input: "PRIVATE PROMPT" }]),
        );
        for (const mode of ["0", "2"]) {
            alerts.select.mockResolvedValueOnce(mode);
            if (mode === "2") alerts.select.mockResolvedValueOnce("1").mockResolvedValueOnce("0");
            await b.characters.exportChat(input.id!);
            expect(b.downloads).toHaveLength(mode === "0" ? 1 : 2);
            const text = b.downloads.at(-1)!.data;
            const envelope = mode === "0" ? JSON.parse(text) : null;
            const exported = envelope
                ? envelope.data
                : JSON.parse(new DOMParser().parseFromString(text, "text/html").querySelector(".idat")!.textContent!);
            if (envelope) {
                expect(envelope).toMatchObject({
                    type: "risuChat",
                    ver: 2,
                    structuredMemory: [{ chatId: input.id, ...records }],
                });
                expect(envelope.data).not.toHaveProperty("structuredMemory");
                expect(envelope.structuredMemory[0]).not.toHaveProperty("runs");
            }
            expect(exported.hypaV3Data).toEqual(envelope ? input.hypaV3Data : undefined);
            expect(exported.message.map((message: any) => message.generationInfo)).toEqual(
                envelope
                    ? [
                          { model: "story-model", generationId: "generation-0" },
                          { model: "story-model", generationId: "generation-1" },
                      ]
                    : [undefined, undefined],
            );
            expect(text).not.toContain("PRIVATE PROMPT");
        }
        expect(plain(b.chat.findChat({ chaId: b.alpha, chatId: input.id! }))).toMatchObject(input);
        expect(b.fake.chat(b.alpha, input.id!)!.data).toMatchObject(input);
    },
);

it("exports a chat without message or reroll memory receipts while keeping their other metadata", async () => {
    const b = await boot();
    const input = { ...pausedRerollChat("rerolls"), memoryMode: "structuredMemory" as const };
    b.chat.createChat(b.alpha, input);
    await b.sync.flushResources();
    serveMemory(b, (chatId, route) => memoryRead(fileRecords(chatId), route));

    alerts.select.mockResolvedValueOnce("0");
    await b.characters.exportChat(input.id!);

    expect(b.downloads).toHaveLength(1);
    const exported = JSON.parse(b.downloads[0].data).data as Chat;
    expect(exported.message[0]).toEqual({
        chatId: "rerolls-m0",
        role: "char",
        data: "Message 0",
        selected: 0,
        generationInfo: { model: "story-model", generationId: "generation-0" },
        candidates: [
            {
                id: "selected",
                data: "Message 0",
                generationInfo: { model: "story-model", generationId: "generation-0", inputTokens: 12 },
            },
            {
                id: "paused",
                data: "Another reply",
                generationInfo: { model: "reroll-model", generationId: "reroll-generation", outputTokens: 34 },
                scriptstateAfter: { $mood: "calm" },
            },
        ],
    });
    expect(plain(b.chat.findChat({ chaId: b.alpha, chatId: input.id! }))).toMatchObject(input);
    expect(b.fake.chat(b.alpha, input.id!)!.data).toMatchObject(input);
});

it("exports all chats with an entry for pages, events or threads, stripping receipts even from run-only chats", async () => {
    const b = await boot();
    const kinds = ["pages", "events", "threads", "runs", "empty"] as const;
    const inputs = kinds.map((kind) => ({ ...pausedChat(kind), memoryMode: "structuredMemory" as const }));
    for (const input of inputs) b.chat.createChat(b.alpha, input);
    await b.sync.flushResources();
    const entries = kinds.slice(0, 3).map((kind) => ({
        chatId: kind,
        pages: [],
        events: [],
        threads: [],
        [kind]: fileRecords(kind)[kind as keyof StructuredMemoryFileRecords],
    }));
    serveMemory(b, (chatId, route) =>
        memoryRead(
            entries.find((entry) => entry.chatId === chatId) ?? { pages: [], events: [], threads: [], facts: [] },
            route,
            chatId === "runs" ? [{ id: "private-run", input: "PRIVATE PROMPT" }] : [],
        ),
    );
    await b.characters.exportAllChats();
    expect(b.downloads).toHaveLength(1);
    const file = JSON.parse(b.downloads[0].data);
    expect(file).toMatchObject({ type: "risuAllChats", ver: 2 });
    expect(file.structuredMemory).toHaveLength(3);
    expect(file.structuredMemory).toEqual(expect.arrayContaining(entries));
    for (const input of inputs) {
        const exported = file.data.find((chat: Chat) => chat.id === input.id);
        expect(exported).not.toHaveProperty("structuredMemory");
        expect(exported.hypaV3Data).toEqual(input.hypaV3Data);
        expect(exported.message.map((message: any) => message.generationInfo)).toEqual(
            input.id === "empty"
                ? input.message.map((message) => message.generationInfo)
                : [
                      { model: "story-model", generationId: "generation-0" },
                      { model: "story-model", generationId: "generation-1" },
                  ],
        );
    }
    expect(b.downloads[0].data).not.toContain("PRIVATE PROMPT");
    expect(alerts.normal).toHaveBeenCalledWith(language.successExport);
    expect(alerts.error).not.toHaveBeenCalled();
});

it("leaves what discarded replies had cost out of both chat files and the dataset", async () => {
    const b = await boot();
    const cost = { totalUsd: 1, inputUsd: 1, cacheReadUsd: 0, outputUsd: 0, pricingSource: "catalog" as const };
    const message = { chatId: "paid-m0", role: "char" as const, data: "Reply" };
    const input = { ...pausedChat("paid"), message: [{ ...message, discarded: { cost } }] };
    b.chat.createChat(b.alpha, input);
    await b.sync.flushResources();
    serveMemory(b, (_chatId, route) => memoryRead({ pages: [], events: [], threads: [], facts: [] }, route));
    alerts.select.mockResolvedValueOnce("0");
    await b.characters.exportChat(input.id!);
    await b.characters.exportAllChats();
    const { exportAsDataset } = await import("./storage/exportAsDataset");
    await exportAsDataset();
    const [one, all, dataset] = b.downloads.map(({ data }) => JSON.parse(data));
    expect(one.data.message).toEqual([message]);
    expect(all.data.find((chat: Chat) => chat.id === input.id).message).toEqual([message]);
    expect(dataset.flatMap((row: { chats: Message[] }) => row.chats)).toContainEqual(message);
    expect(b.fake.chat(b.alpha, input.id!)!.data.message).toEqual(input.message);
});

it("downloads chats after a partial memory read fails and replaces the success notice while other chats still export", async () => {
    const b = await boot();
    const input = { ...pausedRerollChat("failed"), memoryMode: "structuredMemory" as const };
    b.chat.createChat(b.alpha, input);
    await b.sync.flushResources();
    serveMemory(b, (chatId, route) =>
        chatId === "failed" && route === "threads"
            ? Response.json({ error: "Offline" }, { status: 503 })
            : memoryRead(fileRecords(chatId), route),
    );
    alerts.select.mockResolvedValueOnce("0");
    await b.characters.exportChat(input.id!);
    expect(b.downloads).toHaveLength(1);
    const single = JSON.parse(b.downloads[0].data);
    expect(single.data).toMatchObject(input);
    expect(single).not.toHaveProperty("structuredMemory");
    expect(alerts.error).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.memoryFile.exportedWithoutRecords);
    expect(alerts.normal).not.toHaveBeenCalled();
    alerts.error.mockClear();
    await b.characters.exportAllChats();
    expect(b.downloads).toHaveLength(2);
    const all = JSON.parse(b.downloads[1].data);
    expect(all.data.find((chat: Chat) => chat.id === "failed")).toMatchObject(input);
    expect(all.structuredMemory).toEqual([{ chatId: "a1", ...fileRecords("a1") }]);
    expect(alerts.error).toHaveBeenCalledExactlyOnceWith(
        language.structuredMemory.memoryFile.allExportedWithoutRecords(1),
    );
    expect(alerts.normal).not.toHaveBeenCalled();
});

it("imports each file entry by its old chat id after saving new chats, regardless of algorithm, and skips legacy files", async () => {
    const b = await boot();
    const requests = serveMemory(b, () => Response.json({ revision: "restored", restored: true }));
    const inputs = ["first", "second"].map((id) => ({
        ...chatV2(id, null, id),
        id,
        message: [{ chatId: `${id}-message`, role: "char", data: id }],
    }));
    await b.run({
        name: "memory.json",
        data: encode({
            type: "risuAllChats",
            ver: 2,
            data: inputs,
            structuredMemory: [
                { chatId: "second", ...fileRecords("second") },
                { chatId: "first", ...fileRecords("first") },
            ],
        }),
    });
    await b.sync.flushResources();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(2);
    for (const [index, input] of inputs.entries()) {
        const imported = b.chatsOf(b.alpha)[index];
        expect(imported.id).toMatch(UUID_V4);
        expect(imported.id).not.toBe(input.id);
        expect(imported.message).toEqual(input.message);
        expect(requests[index]).toMatchObject({
            chatId: imported.id,
            route: "restore",
            body: fileRecords(input.id),
            saved: { data: { id: imported.id, message: input.message } },
        });
        expect(b.fake.chat(b.alpha, imported.id)!.data).not.toHaveProperty("structuredMemory");
    }
    expect(alerts.error).not.toHaveBeenCalled();
    await b.run({
        name: "old.json",
        data: encode({ type: "risuChat", ver: 2, data: { ...inputs[0], id: "legacy", name: "Legacy" } }),
    });
    await b.sync.flushResources();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(2);
    expect(b.chatsOf(b.alpha)[0].name).toBe("Legacy");
});

it("keeps all imported chats and reports refused, unrestored and oversized records once without stopping later restores", async () => {
    const b = await boot();
    const inputs = ["Refused", "Not restored", "Oversized", "Healthy"].map((id) => ({ ...chatV2(id, null, id), id }));
    const responses = [
        () => Response.json({ reason: "fenced" }, { status: 409 }),
        () => Response.json({ revision: "busy", restored: false }),
        () => Response.json({ error: "Body too large" }, { status: 413 }),
        () => Response.json({ revision: "restored", restored: true }),
    ];
    const requests = serveMemory(b, () => responses.shift()!());
    await b.run({
        name: "memory.json",
        data: encode({
            type: "risuAllChats",
            ver: 2,
            data: inputs,
            structuredMemory: inputs.map(({ id }) => ({ chatId: id, ...fileRecords(id) })),
        }),
    });
    await b.sync.flushResources();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(4);
    expect(requests.at(-1)!.body).toEqual({ ...fileRecords("Healthy"), facts: [] });
    const imported = b.chatsOf(b.alpha).slice(0, 4);
    expect(imported.map((chat) => chat.name)).toEqual(inputs.map((chat) => chat.name));
    for (const chat of imported) expect(b.fake.chat(b.alpha, chat.id)!.data.name).toBe(chat.name);
    expect(alerts.error).toHaveBeenCalledExactlyOnceWith(
        [
            language.structuredMemory.memoryFile.restoreFailed("Refused, Not restored"),
            language.structuredMemory.memoryFile.restoreTooLarge(
                "Oversized",
                MEMORY_RESTORE_BODY_BYTES / (1024 * 1024),
            ),
        ].join("\n\n"),
    );
    expect(alerts.normal).not.toHaveBeenCalledWith(language.successImport);
});

it("keeps imported memory preset ids that exist locally and drops ids of missing presets", async () => {
    const { run, alpha, chatsOf, settings, sync, fake } = await boot();
    settings.hypaV3Presets.items = [createHypaV3Preset("Local", {}, "local-memory")];
    settings.hypaV3Presets.selectedId = "local-memory";
    const inputs = ["local-memory", "missing-memory"].map((memoryPresetId) => ({
        ...chatV2(memoryPresetId, null, "Imported message"),
        memoryPresetId,
    }));
    await run({ name: "chats.json", data: encode({ type: "risuAllChats", ver: 2, folders: [], data: inputs }) });
    const imported = chatsOf(alpha).slice(0, 2);
    expect(imported).toHaveLength(2);
    await sync.flushResources();
    for (const chat of imported) {
        for (const copy of [chat, fake.chat(alpha, chat.id)!.data]) {
            if (chat.name === "local-memory") expect(copy).toHaveProperty("memoryPresetId", "local-memory");
            else {
                expect(chat.name).toBe("missing-memory");
                expect(copy).not.toHaveProperty("memoryPresetId");
            }
        }
    }
    expect(settings.hypaV3Presets.selectedId).toBe("local-memory");
});

it("keeps imported memory connection ids that exist locally and drops ids of missing connections", async () => {
    const { run, alpha, chatsOf, settings, sync, fake } = await boot();
    settings.modelProfiles = normalizeModelProfiles([
        { id: "local-memory", name: "Local memory", modelId: "gpt-4o-mini" },
    ]);
    const inputs = ["local-memory", "missing-memory"].map((memoryProfileId) => ({
        ...chatV2(memoryProfileId, null, "Imported message"),
        memoryProfileId,
    }));
    await run({ name: "chats.json", data: encode({ type: "risuAllChats", ver: 2, folders: [], data: inputs }) });
    const imported = chatsOf(alpha).slice(0, 2);
    expect(imported).toHaveLength(2);
    await sync.flushResources();
    for (const chat of imported) {
        for (const copy of [chat, fake.chat(alpha, chat.id)!.data]) {
            if (chat.name === "local-memory") expect(copy).toHaveProperty("memoryProfileId", "local-memory");
            else {
                expect(chat.name).toBe("missing-memory");
                expect(copy).not.toHaveProperty("memoryProfileId");
            }
        }
    }
});

describe("exports after a remote trash", () => {
    it("omits the marked transcript and its memory from the chat archive and dataset", async () => {
        const b = await boot();
        b.select(b.beta);
        b.chat.appendMessage(
            { chaId: b.beta, chatId: "b1" },
            { role: "user", chatId: "keep", data: "keep this transcript" },
        );
        b.chat.appendMessage(
            { chaId: b.beta, chatId: "b2" },
            { role: "user", chatId: "hidden", data: "trashed transcript" },
        );
        await b.sync.flushResources();
        const { store } = b.fake;
        const result = store.changeChatTrash(
            "trash",
            {
                characterId: b.beta,
                chatId: "b2",
                revision: b.fake.chat(b.beta, "b2")!.revision,
            },
            store.epoch(),
            b.fake.chatHeld,
        );
        expect(result).not.toHaveProperty("error");
        // Only the detached server read knows about the mark.
        const memoryRequests = serveMemory(b, (id, route) => memoryRead(fileRecords(id), route));
        await b.characters.exportAllChats();
        const { exportAsDataset } = await import("./storage/exportAsDataset");
        await exportAsDataset();
        expect(b.downloads).toHaveLength(2);
        const archive = JSON.parse(b.downloads[0].data);
        expect(archive.data.map((entry: Chat) => entry.id)).toEqual(["b1"]);
        expect(memoryRequests.map((request) => request.chatId)).not.toContain("b2");
        expect(JSON.parse(b.downloads[1].data).filter((row: { name: string }) => row.name === "Beta")).toMatchObject([
            { chats: [{ data: "keep this transcript" }] },
        ]);
    });
});

it.each(["success", "failed", "tooLarge", "rejected"] as const)(
    "awaits an import restore with unload protection before reporting %s",
    async (end) => {
        const listeners = vi.spyOn(window, "addEventListener");
        const b = await boot();
        const onUnload = listeners.mock.calls.find(([type]) => type === "beforeunload")![1] as EventListener;
        const warns = () => {
            const event = new Event("beforeunload", { cancelable: true });
            onUnload.call(window, event);
            return event.defaultPrevented;
        };
        expect(warns()).toBe(false);
        const arrived = deferred();
        const answer = deferred();
        serveMemory(b, async () => {
            arrived.resolve();
            await answer.promise;
            if (end === "rejected") throw new Error("Restore disconnected");
            return end === "tooLarge"
                ? Response.json({ error: "Too large" }, { status: 413 })
                : Response.json({ revision: "r", restored: end === "success" });
        });
        const finished = vi.fn();
        const pending = b
            .run({
                name: "memory.json",
                data: encode({
                    type: "risuChat",
                    ver: 2,
                    data: { ...chatV2("Imported", null, "Reply"), id: "old" },
                    structuredMemory: [{ chatId: "old", ...fileRecords("old") }],
                }),
            })
            .then(finished);
        await arrived.promise;
        await b.sync.flushResources();
        expect(finished).not.toHaveBeenCalled();
        expect(alerts.normal).not.toHaveBeenCalledWith(language.successImport);
        expect(warns()).toBe(true);
        answer.resolve();
        await pending;
        expect(warns()).toBe(false);
        if (end === "success") {
            expect(alerts.normal).toHaveBeenCalledExactlyOnceWith(language.successImport);
            expect(alerts.error).not.toHaveBeenCalled();
        } else {
            expect(alerts.normal).not.toHaveBeenCalledWith(language.successImport);
            expect(alerts.error).toHaveBeenCalledExactlyOnceWith(
                end === "tooLarge"
                    ? language.structuredMemory.memoryFile.restoreTooLarge(
                          "Imported",
                          MEMORY_RESTORE_BODY_BYTES / (1024 * 1024),
                      )
                    : language.structuredMemory.memoryFile.restoreFailed("Imported"),
            );
        }
        b.sync.stopResourceSync();
    },
);

it("exports a trash-only chat in JSON and warns that HTML omits its Structured Memory", async () => {
    const b = await boot();
    const trash = { ...fileRecords("a1").pages[0], trashedAt: 123 };
    const requests = serveMemory(b, (_id, route) =>
        Response.json(
            route === "package"
                ? { revision: "r", pages: [trash], events: [], next: null }
                : route === "threads"
                  ? { revision: "r", threads: [], next: null }
                  : route === "facts"
                    ? { revision: "r", facts: [], next: null }
                    : {
                          revision: "r",
                          pages: [],
                          trash: [{ id: trash.id }],
                          events: [],
                          threads: [],
                          facts: [],
                          runs: [],
                      },
        ),
    );
    alerts.select.mockResolvedValueOnce("0");
    await b.characters.exportChat("a1");
    expect(JSON.parse(b.downloads[0].data).structuredMemory).toEqual([
        { chatId: "a1", pages: [trash], events: [], threads: [] },
    ]);
    alerts.normal.mockClear();
    requests.length = 0;
    alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");
    await b.characters.exportChat("a1");
    expect(requests.map(({ route }) => route)).toEqual([""]);
    expect(b.downloads[1].data).not.toContain(trash.sections[0].body);
    expect(alerts.normal).toHaveBeenCalledExactlyOnceWith(
        `${language.successExport}\n\nThe HTML file does not include Structured Memory records. Export as JSON to preserve them.`,
    );
});

it("warns and still embeds the chat's messages if the HTML memory summary fails", async () => {
    const b = await boot();
    const input = pausedRerollChat("failed");
    b.chat.createChat(b.alpha, input);
    await b.sync.flushResources();
    installReadProjection(b, input);
    serveMemory(b, () => Response.json({ error: "Offline" }, { status: 503 }));
    alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");
    await b.characters.exportChat(input.id!);
    const doc = new DOMParser().parseFromString(b.downloads[0].data, "text/html");
    const embedded = JSON.parse(doc.querySelector(".idat")!.textContent!);
    expect(embedded.message).toEqual(input.message.map(({ chatId, role, data }) => ({ chatId, role, data })));
    expect(embedded).not.toHaveProperty("hypaV3Data");
    expect(alerts.normal).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(language.structuredMemory.memoryFile.htmlWithoutRecords),
    );
});

it("explains in Korean that an HTML export omits Structured Memory records", async () => {
    const b = await boot();
    const { changeLanguage } = await import("src/lang");
    await changeLanguage("ko");
    try {
        const records = fileRecords("a1");
        serveMemory(b, (_id, route) =>
            Response.json(
                route === "package"
                    ? { revision: "r", pages: records.pages, events: records.events, next: null }
                    : route === "threads"
                      ? { revision: "r", threads: [], next: null }
                      : route === "facts"
                        ? { revision: "r", facts: [], next: null }
                        : {
                              revision: "r",
                              pages: records.pages.map(({ id }) => ({ id })),
                              events: [],
                              threads: [],
                              facts: [],
                              runs: [],
                          },
            ),
        );
        alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");
        await b.characters.exportChat("a1");
        expect(b.downloads).toHaveLength(1);
        expect(alerts.normal).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining(
                "HTML 파일에는 구조화 메모리 기록이 포함되지 않습니다. 기록을 보존하려면 JSON으로 내보내 주세요.",
            ),
        );
        expect(alerts.normal.mock.calls[0][0]).not.toContain("The HTML file does not include");
    } finally {
        await changeLanguage("en");
    }
});

describe("version-pinned chat files", () => {
    it("keeps only version pins listed by the import target, in both the tab and saved chat", async () => {
        const b = await boot({ versions: [{ id: "listed", label: "v1", characterVersion: "1", createdAt: 1 }] });
        const result = b.characters.importChatEnvelope(b.alpha, {
            type: "risuAllChats",
            ver: 2,
            folders: [],
            data: [
                { ...chatV2("Known snapshot", null, "known"), characterVersionId: "listed" },
                { ...chatV2("Other owner's snapshot", null, "unknown"), characterVersionId: "foreign" },
            ],
        } as any);
        expect(result.outcome).toBe("imported");
        await b.sync.flushResources();
        for (const entry of b.chatsOf(b.alpha).filter((chat) => chat.name !== "A1")) {
            const saved = b.fake.chat(b.alpha, entry.id)!.data;
            if (entry.name === "Known snapshot") {
                expect(entry.characterVersionId).toBe("listed");
                expect(saved.characterVersionId).toBe("listed");
            } else {
                expect(entry.name).toBe("Other owner's snapshot");
                expect(entry).not.toHaveProperty("characterVersionId");
                expect(saved).not.toHaveProperty("characterVersionId");
            }
        }
        expect(b.chatsOf(b.alpha)).toHaveLength(3);
    });

    it.each([
        ["TXT", "1"],
        ["HTML", "2"],
        ["HTML Embed", "3"],
    ])(
        "exports %s with the snapshot's greeting and speaker name, and refuses a gone snapshot",
        async (_format, mode) => {
            const b = await boot({ versions: [{ id: "v1", label: "v1", characterVersion: "1", createdAt: 1 }] });
            const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
            b.characterStore.updateCharacter(b.alpha, { name: "Head name", firstMessage: "Head greeting" });
            b.fake.set("characterVersions", "v1", {
                id: "v1",
                characterId: b.alpha,
                label: "v1",
                createdAt: 1,
                card: { name: "Snapshot name", firstMessage: "Snapshot greeting" },
            });
            const ref = { chaId: b.alpha, chatId: "a1" };
            b.chat.setChatMeta(ref, { characterVersionId: "v1", fmIndex: -1 });
            b.chat.appendMessage(ref, { chatId: "reply", role: "char", saying: b.alpha, data: "My reply" });
            b.chat.appendMessage(ref, { chatId: "guest", role: "char", saying: b.beta, data: "Guest reply" });
            await b.sync.flushResources();
            const choose = () => {
                alerts.select.mockResolvedValueOnce(mode);
                if (mode !== "1") alerts.select.mockResolvedValueOnce("1").mockResolvedValueOnce("0");
            };
            choose();
            await b.characters.exportChat("a1");
            if (mode !== "3") expect(b.downloads[0].name).toContain("Snapshot name");
            const data =
                mode === "3"
                    ? await (await write.mock.calls[0][0][0].getType("text/html")).text()
                    : b.downloads[0].data;
            const speakers =
                mode === "1"
                    ? [...data.matchAll(/^--(.+)$/gm)].map((match) => match[1])
                    : [
                          ...new DOMParser().parseFromString(data, "text/html").querySelectorAll("h2, td:first-child"),
                      ].map((el) => el.textContent);
            expect(speakers).toEqual(["Snapshot name", "Snapshot name", "Beta"]);
            expect(data).toContain("Snapshot greeting");
            expect(data).not.toContain("Head greeting");
            const versions = await import("./storage/characterVersions.svelte");
            versions.noteRemoteCharacterVersion("v1", null);
            choose();
            await b.characters.exportChat("a1");
            expect(b.downloads).toHaveLength(mode === "3" ? 0 : 1);
            expect(write).toHaveBeenCalledTimes(mode === "3" ? 1 : 0);
            expect(alerts.error).toHaveBeenLastCalledWith(language.characterVersions.gone);
        },
    );
});
