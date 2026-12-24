import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bootMutations, mutationSync, plain } from "../storage/tests/mutationStoresHarness";

// `importLoreBook("global")` appends the file's entries to the character selected when the dialog
// opened, by the id captured before it, through `updateCharacter`, over the real save adapter and
// the real server store (`storeBackedServer.ts`). With the selection moved meanwhile the entries
// land in the captured character (not selected, so the write reaches the server through its mark)
// and the selected one is untouched; a record replaced with newer lore while the dialog was open
// gets the entries appended to its current list; a character deleted meanwhile gets nothing and is
// not recreated. The imported entries are converted as they enter
// (`upgradeLorebook`: these entries have no old syntax, so only
// `bookVersion: 2` is added), as are the harness characters' entries when they are created
// (`addCharacter`); an entry written later through `updateCharacter` is kept as written.

const { server, alerts, picker } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: { error: vi.fn(), normal: vi.fn(), normalWait: vi.fn(async () => undefined) },
    /** What the next `selectSingleFile` answers with; a test's answer runs its "while the dialog is open" step first. */
    picker: { answer: async (): Promise<{ name: string; data: Uint8Array }> => ({ name: "", data: new Uint8Array() }) },
}));

vi.mock("../storage/serverAuth", () => ({
    authFetch: (path: string, init?: RequestInit) => server.current.fetch(path, init),
    getNodeServerProxyAuth: async () => "signed-token",
}));
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertConfirm: vi.fn(async () => true),
    }),
);
vi.mock("src/lang", () => ({
    language: {
        errors: { noData: "invalid data" },
        resourceReloaded: "reloaded",
        resourceRestored: "restored",
        chatGenerating: "generating",
    },
    changeLanguage: vi.fn(),
}));
vi.mock("./modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
    getModuleMcps: vi.fn(() => []),
}));
vi.mock("../parser/parser.svelte", () => ({
    hasher: vi.fn(async () => ""),
    risuChatParser: vi.fn((text: string) => text),
}));
vi.mock("../tokenizer", () => ({ tokenize: vi.fn(async () => 0) }));
vi.mock("../globalApi.svelte", async () => (await import("../tests/globalApiMock")).createGlobalApiMock());

const lore = (comment: string, content: string) => ({
    key: comment.toLowerCase(),
    comment,
    content,
    mode: "normal",
    insertorder: 100,
    alwaysActive: false,
    secondkey: "",
    selective: false,
});
/** An entry as the lorebook conversion leaves it (no old syntax in these entries to convert). */
const upgraded = (entry: ReturnType<typeof lore>) => ({ ...entry, bookVersion: 2 });
/** An entry a chat's lorebook got without an id: the import gives it one. */
const imported = (entry: ReturnType<typeof lore>) => ({ ...upgraded(entry), id: expect.any(String) });
const nativeFile = (entries: unknown[]) => ({
    name: "lore.json",
    data: new TextEncoder().encode(JSON.stringify({ type: "risu", ver: 1, data: entries })),
});

/** Boots the harness with Alpha (one lore entry) selected and Beta (one entry), and loads `lorebook.svelte.ts`. */
async function boot() {
    vi.resetModules();
    const booted = await bootMutations((fake) => {
        server.current = fake;
    });
    const { characterStore, selectionModule, characterList, sync, fake } = booted;
    const index = (chaId: string) => characterList().findIndex((entry: any) => entry?.chaId === chaId);
    const alpha = characterStore.addCharacter({ type: "character", name: "Alpha", globalLore: [lore("A", "a")] });
    const beta = characterStore.addCharacter({ type: "character", name: "Beta", globalLore: [lore("B", "b")] });
    selectionModule.selectCharacter(alpha);
    await sync.flushResources();
    fake.requests.length = 0;
    // `util` stays real (a `vi.mock` wrapper would outlive `vi.resetModules`); the dialog is spied per graph.
    const util = await import("../util");
    vi.spyOn(util, "selectSingleFile").mockImplementation(() => picker.answer() as any);
    const lorebook = await import("./lorebook.svelte");
    const loreOf = (chaId: string) => plain(booted.character(chaId)?.globalLore);
    const run = async (file: { name: string; data: Uint8Array }, during: () => Promise<void> | void = () => {}) => {
        picker.answer = async () => {
            await during();
            return file;
        };
        await lorebook.importLoreBook("global");
    };
    return { ...booted, lorebook, alpha, beta, index, loreOf, run };
}

// The first boot compiles the module graph; done once here so no test pays for it, in the
// harness's order (the stores before the modules that reach back into them at load).
beforeAll(async () => {
    await import("../stores.svelte");
    await import("../storage/database.svelte");
    await import("./lorebook.svelte");
}, 60_000);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.stubGlobal("location", { reload: vi.fn() });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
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

describe("importLoreBook(global) writes the character captured before the dialog", () => {
    it("appends the entries to that character after the selection moved, and the write is saved", async () => {
        const { run, alpha, beta, index, selectionModule, loreOf, sync, record, fake } = await boot();
        await run(nativeFile([lore("New", "n")]), () => selectionModule.selectCharacter(beta));
        expect(loreOf(alpha)).toEqual([upgraded(lore("A", "a")), upgraded(lore("New", "n"))]);
        expect(loreOf(beta)).toEqual([upgraded(lore("B", "b"))]);
        expect(selectionModule.selectedIndex()).toBe(index(beta));
        expect(alerts.error).not.toHaveBeenCalled();
        await sync.flushResources();
        expect(record("characters", alpha).globalLore).toEqual([upgraded(lore("A", "a")), upgraded(lore("New", "n"))]);
        expect(record("characters", beta).globalLore).toEqual([upgraded(lore("B", "b"))]);
        const sent = fake.batchBodies().flatMap((batch: any) => (batch.ops ?? []).map((op: any) => op.id));
        expect(sent).toContain(alpha);
        expect(sent).not.toContain(beta);
    });

    it("appends to the record's current lore when it was replaced while the dialog was open", async () => {
        const { run, alpha, characterStore, loreOf, sync, record } = await boot();
        await run(nativeFile([lore("New", "n")]), () => {
            characterStore.updateCharacter(alpha, { globalLore: [lore("A", "a"), lore("Newer", "x")] });
        });
        expect(loreOf(alpha)).toEqual([lore("A", "a"), lore("Newer", "x"), upgraded(lore("New", "n"))]);
        await sync.flushResources();
        expect(record("characters", alpha).globalLore).toEqual(loreOf(alpha));
    });

    it("a character deleted while the dialog was open gets nothing and is not recreated", async () => {
        const { run, alpha, beta, characterStore, loreOf, sync, mirrorText, serverText, fake, characterList } =
            await boot();
        let mirror = "";
        let serverBefore = "";
        let batches = 0;
        await run(nativeFile([lore("New", "n")]), async () => {
            expect(characterStore.removeCharacter(alpha)).toBe(true);
            await sync.flushResources();
            mirror = mirrorText();
            serverBefore = serverText();
            batches = fake.batchCount();
        });
        expect(alerts.error).not.toHaveBeenCalled();
        expect(mirrorText()).toBe(mirror);
        await sync.flushResources();
        expect(serverText()).toBe(serverBefore);
        expect(fake.batchCount()).toBe(batches);
        expect(characterList().some((entry: any) => entry.chaId === alpha)).toBe(false);
        expect(fake.record("characters", alpha)).toBeNull();
        expect(loreOf(beta)).toEqual([upgraded(lore("B", "b"))]);
    });
});

// Both destinations convert old entries from the file and leave existing entries as written.
// A malformed entry refuses the whole file before any write.
describe("the lorebook conversion of an imported file", () => {
    const old = (comment: string, content: string, extra: Record<string, unknown> = {}) => ({
        ...lore(comment, content),
        ...extra,
    });

    it("converts the file's old entries in the global import and keeps the character's own entries as written", async () => {
        const { run, alpha, characterStore, loreOf, sync, record } = await boot();
        const own = old("Own", "<char> stays", { bookVersion: 1 });
        characterStore.updateCharacter(alpha, { globalLore: [own] });
        await run(
            nativeFile([
                old("Old", "<bot> greets <user>\n@@@end", { activationPercent: 30 }),
                old("Current", "<char> kept", { bookVersion: 2 }),
            ]),
        );
        expect(alerts.error).not.toHaveBeenCalled();
        expect(loreOf(alpha)).toEqual([
            own,
            {
                ...old("Old", "@@probability 30\n{{char}} greets {{user}}\n@@depth 0"),
                activationPercent: null,
                bookVersion: 2,
            },
            old("Current", "<char> kept", { bookVersion: 2 }),
        ]);
        await sync.flushResources();
        expect(record("characters", alpha).globalLore).toEqual(loreOf(alpha));
    });

    it("refuses a file with an entry the conversion cannot read: nothing is imported or sent", async () => {
        const { run, alpha, loreOf, sync, fake, mirrorText } = await boot();
        const before = loreOf(alpha);
        const mirror = mirrorText();
        await run(nativeFile([lore("New", "n"), 5]));
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(loreOf(alpha)).toEqual(before);
        expect(mirrorText()).toBe(mirror);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });

    it("upgrades only incoming legacy chat lore and persists the result", async () => {
        const { alpha, lorebook, chat, character, sync, fake } = await boot();
        const selected = character(alpha);
        const ref = { chaId: alpha, chatId: selected.chats[selected.chatPage].id };
        const own = old("Own", "<bot> stays");
        chat.setChatMeta(ref, { localLore: [own] });
        const current = upgraded(lore("Current", "<char> kept"));
        picker.answer = async () =>
            nativeFile([old("Old", "<char> local\n@@end", { activationPercent: 30, secondkey: undefined }), current]);
        await lorebook.importLoreBook("local");
        expect(alerts.error).not.toHaveBeenCalled();
        const expected = [
            own,
            { ...imported(lore("Old", "@@probability 30\n{{char}} local\n@@depth 0")), activationPercent: null },
            imported(current),
        ];
        expect(plain(chat.findChat(ref)!.localLore)).toEqual(expected);
        await sync.flushResources();
        expect(fake.chat(alpha, ref.chatId)?.data.localLore).toEqual(expected);
    });

    it("gives an entry imported into a chat again a fresh id and keeps the id of a link", async () => {
        const { alpha, lorebook, chat, character } = await boot();
        const selected = character(alpha);
        const ref = { chaId: alpha, chatId: selected.chats[selected.chatPage].id };
        const entry = upgraded(lore("Gate", "g"));
        const link = { ...upgraded(lore("", "")), id: "owner-entry", mode: "child" };
        picker.answer = async () => nativeFile([{ ...entry, id: "gate" }, link]);
        await lorebook.importLoreBook("local");
        await lorebook.importLoreBook("local");
        const ids = plain(chat.findChat(ref)!.localLore).map(({ id }: { id?: string }) => id);
        expect(ids).toEqual(["gate", "owner-entry", expect.any(String), "owner-entry"]);
        expect(ids[2]).not.toBe("gate");
    });

    it.each(["global", "local"] as const)("refuses malformed %s entries before appending any rows", async (mode) => {
        const { alpha, lorebook, chat, character, sync, fake, loreOf } = await boot();
        const selected = character(alpha);
        const ref = { chaId: alpha, chatId: selected.chats[selected.chatPage].id };
        const before = loreOf(alpha);
        const valid = lore("New", "n");
        for (const invalid of [
            null,
            { ...valid, key: ["sword"] },
            { ...valid, secondkey: ["axe"], selective: true },
            { ...valid, content: undefined },
            { ...upgraded(valid), content: 9 },
        ]) {
            alerts.error.mockClear();
            picker.answer = async () => nativeFile([valid, invalid]);
            await lorebook.importLoreBook(mode);
            expect(alerts.error).toHaveBeenCalledExactlyOnceWith("invalid data");
            expect(loreOf(alpha)).toEqual(before);
            expect(plain(chat.findChat(ref)!.localLore)).toEqual([]);
        }
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });
});

// Deleting a folder removes every row that names its key, and a link activates the first entry with
// its id. Rows added to a list that already has their key or id therefore get their own.
describe("importLoreBook into a list that already has the file's folders and ids", () => {
    const row = (comment: string, extra: Record<string, unknown>) => ({ ...upgraded(lore(comment, "")), ...extra });
    const folder = (comment: string, key: string, extra: Record<string, unknown> = {}) =>
        row(comment, { mode: "folder", key, ...extra });

    it("renews the folder keys and ids the list has, with the rows that name them, and nothing else", async () => {
        const { run, alpha, characterStore, loreOf, sync, record } = await boot();
        const own = [
            folder("Outer", "\uf000folder:outer", { id: "outer" }),
            row("Member", { folder: "\uf000folder:outer", id: "member" }),
            folder("Inner", "\uf000folder:inner", { folder: "\uf000folder:outer" }),
            row("Inner member", { folder: "\uf000folder:inner" }),
            row("Root", { id: "root" }),
        ];
        const others = [
            folder("Other", "\uf000folder:other", { id: "other" }),
            row("Other member", { folder: "\uf000folder:other", id: "other-member" }),
        ];
        characterStore.updateCharacter(alpha, { globalLore: own });
        await run(nativeFile([...own, ...others]));

        const list = loreOf(alpha);
        const [outer, member, inner, innerMember, root] = list.slice(own.length);
        const keys: string[] = list.filter((entry: any) => entry.mode === "folder").map((entry: any) => entry.key);
        const ids: string[] = list.map((entry: any) => entry.id).filter(Boolean);
        expect(keys.every((key) => /^\uf000folder:.+/.test(key))).toBe(true);
        expect(new Set(keys).size).toBe(keys.length);
        expect(new Set(ids).size).toBe(ids.length);
        expect(list).toEqual([
            ...own,
            { ...own[0], key: outer.key, id: outer.id },
            { ...own[1], folder: outer.key, id: member.id },
            { ...own[2], key: inner.key, folder: outer.key },
            { ...own[3], folder: inner.key },
            { ...own[4], id: root.id },
            ...others,
        ]);
        await sync.flushResources();
        expect(record("characters", alpha).globalLore).toEqual(list);
    });

    it("does not put an entry of the list whose own folder is gone into the imported folder", async () => {
        const { run, alpha, characterStore, loreOf } = await boot();
        const key = "\uf000folder:gone";
        const left = row("Left", { folder: key });
        characterStore.updateCharacter(alpha, { globalLore: [left] });
        await run(nativeFile([folder("Back", key), row("Member", { folder: key })]));
        const [kept, back, member] = loreOf(alpha);
        expect(kept).toEqual(left);
        expect(back.key).not.toBe(key);
        expect(member.folder).toBe(back.key);
    });

    it("keeps a chat's link to a character entry, and moves a link along with the entry of the file it names", async () => {
        const { alpha, lorebook, chat, character } = await boot();
        const selected = character(alpha);
        const ref = { chaId: alpha, chatId: selected.chats[selected.chatPage].id };
        const link = (id: string) => row("", { mode: "child", key: "", alwaysActive: true, id });
        const own = [
            link("character-entry"),
            row("Copy", { id: "character-entry" }),
            row("Own", { id: "own" }),
            link("own"),
        ];
        chat.setChatMeta(ref, { localLore: own });
        picker.answer = async () => nativeFile(own);
        await lorebook.importLoreBook("local");

        const list = plain(chat.findChat(ref)!.localLore);
        const [copyId, ownId] = [list[5].id, list[6].id];
        expect(new Set(["character-entry", "own", copyId, ownId]).size).toBe(4);
        expect(list).toEqual([
            ...own,
            own[0],
            { ...own[1], id: copyId },
            { ...own[2], id: ownId },
            { ...own[3], id: ownId },
        ]);
    });
});

// The local import adds to this tab's copy of the chat's `localLore`, so while a send of this tab
// (a `localSends` entry) or a job this tab follows (`followedJobs`) runs in the captured chat at the
// write, it is refused with the `chatGenerating` notice and nothing is written, as the lore draft's
// fence does (`localLoreDraft.fence.test.ts`). A job that starts while the dialog is open counts:
// the fence is checked after it.
describe("importLoreBook(local) during a job in the chat", () => {
    async function local() {
        const booted = await boot();
        const { followedJobs } = await import("./serverCommands");
        const { chatStatusKey } = await import("./chatStatus.svelte");
        // The registry of this graph (the fence reads it): imported after the reset, with the wrapper.
        const { beginLocalSend } = await import("./localSends");
        const selected = booted.character(booted.alpha);
        const ref = { chaId: booted.alpha, chatId: selected.chats[selected.chatPage].id };
        const follow = (target: { chaId: string; chatId: string } | null) =>
            followedJobs.set(target ? new Map([["job-1", chatStatusKey(target)]]) : new Map());
        const stored = () => plain(booted.chat.findChat(ref)!.localLore);
        const runLocal = async (file: { name: string; data: Uint8Array }, during: () => void = () => {}) => {
            picker.answer = async () => {
                during();
                return file;
            };
            await booted.lorebook.importLoreBook("local");
        };
        return { ...booted, ref, follow, beginLocalSend, stored, runLocal };
    }

    it("refuses while a job this tab follows runs in the chat, also one started while the dialog was open", async () => {
        const { runLocal, follow, ref, stored, sync, fake } = await local();
        const batches = fake.batchCount();
        follow(ref);
        await runLocal(nativeFile([lore("New", "n")]));
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(alerts.error).toHaveBeenCalledWith("generating");
        expect(stored()).toEqual([]);
        follow(null);

        await runLocal(nativeFile([lore("New", "n")]), () => follow(ref));
        expect(alerts.error).toHaveBeenCalledTimes(2);
        expect(stored()).toEqual([]);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(batches);
        follow(null);

        await runLocal(nativeFile([lore("New", "n")]));
        expect(alerts.error).toHaveBeenCalledTimes(2);
        expect(stored()).toEqual([imported(lore("New", "n"))]);
    });

    it("refuses to write lore when a remote generation starts while the picker is open", async () => {
        const { runLocal, ref, stored } = await local();
        const { noteGenerationFrame } = await import("./generationProgress.svelte");
        await runLocal(nativeFile([lore("New", "n")]), () =>
            noteGenerationFrame({
                state: "running",
                jobId: "remote-send",
                characterId: ref.chaId,
                chatId: ref.chatId,
                kind: "send",
                clientId: "another-tab",
                startedAt: 1,
                at: 2,
            }),
        );
        expect(alerts.error).toHaveBeenCalledExactlyOnceWith("generating");
        expect(stored()).toEqual([]);
    });

    it("is fenced by this tab's own send of the chat only", async () => {
        const { runLocal, beginLocalSend, ref, stored } = await local();
        const releaseOther = beginLocalSend({ chaId: ref.chaId, chatId: "other" })!;
        await runLocal(nativeFile([lore("Other", "o")]));
        expect(alerts.error).not.toHaveBeenCalled();
        expect(stored()).toEqual([imported(lore("Other", "o"))]);

        const releaseOwn = beginLocalSend(ref)!;
        await runLocal(nativeFile([lore("Mine", "m")]));
        expect(alerts.error).toHaveBeenCalledWith("generating");
        expect(stored()).toEqual([imported(lore("Other", "o"))]);
        releaseOwn();
        releaseOther();
    });
});
