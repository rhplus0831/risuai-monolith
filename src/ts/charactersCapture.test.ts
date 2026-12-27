import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import type { Chat } from "../../shared/database.ts";
import { bootMutations, mutationSync, plain } from "./storage/tests/mutationStoresHarness";

// The handlers that await a dialog or a save capture their character (and chat) by id before the
// first await and find it again after each one, so a selection change, a reorder, or a deletion
// meanwhile neither redirects the write nor throws. Also the selection by id (`changeChar(chaId)`) and the
// add dialog selecting the character it created, not the last one in the list. Against the real
// save adapter and server store (`storeBackedServer.ts`): character `c` with chats `k` (messages
// A, B, C) and `j`.

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        error: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        select: vi.fn(),
        confirm: vi.fn(),
        moduleSelect: vi.fn(),
        addCharacter: vi.fn(),
        clear: vi.fn(),
    },
}));

vi.mock("./storage/serverAuth", () => ({
    authFetch: (path: string, init?: RequestInit) => server.current.fetch(path, init),
    getNodeServerProxyAuth: async () => "signed-token",
}));
vi.mock("./alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertSelect: alerts.select,
        alertConfirm: alerts.confirm,
        alertModuleSelect: alerts.moduleSelect,
        alertAddCharacter: alerts.addCharacter,
        alertClear: alerts.clear,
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
vi.mock("./tokenizer", () => ({ tokenize: vi.fn(async () => 0) }));

/** A promise the test resolves itself, for a dialog that stays open until the test acts. */
function gate<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

/** Lets the handler run up to its next await. */
const settleMicrotasks = async () => {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
};

/** Deletes a chat for good from this tab, as the trash view does: the trash route, then its delete. */
async function deleteForever(ref: { chaId: string; chatId: string }) {
    const chat = await import("./storage/chatStore.svelte");
    const trash = await import("./checkpoints/chatTrash");
    expect(await trash.trashChat(ref, chat.chatTrashRevision(ref))).toBe(true);
    expect(await trash.deleteChatForever(ref, chat.chatTrashRevision(ref))).toBe(true);
    expect(chat.findChat(ref)).toBeUndefined();
}

async function boot() {
    vi.resetModules();
    const booted = await bootMutations((fake) => {
        server.current = fake;
    });
    // `globalApi`, `util`, and `database.svelte` stay real (a `vi.mock` wrapper would outlive
    // `vi.resetModules` and keep the first graph's records); the file dialog, the image store, the
    // picked-file save, and the download are spied on this graph.
    const util = await import("./util");
    const database = await import("./storage/database.svelte");
    const globalApi = await import("./globalApi.svelte");
    const assetQueue = await import("./storage/assetQueue");
    const downloads: { name: string; data: string }[] = [];
    vi.spyOn(globalApi, "downloadFile").mockImplementation((async (name: string, data: Uint8Array | string) => {
        downloads.push({ name, data: typeof data === "string" ? data : Buffer.from(data).toString("utf-8") });
    }) as any);
    const characters = await import("./characters");
    const modules = await import("./process/modules");
    const cards = await import("./characterCards");
    const d = booted.characterStore.addCharacter({ chaId: "d", name: "D" });
    await booted.sync.flushResources();
    return { ...booted, util, database, assetQueue, characters, modules, cards, downloads, d };
}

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

describe("selection by id", () => {
    it("changeChar selects another character while a send is running", async () => {
        const { characters, characterStore, selection } = await boot();
        const { anyLocalSend, beginLocalSend, isLocalSend } = await import("./process/localSends");
        characterStore.selectCharacter("c");
        const sending = { chaId: "c", chatId: "running" };
        const release = beginLocalSend(sending)!;

        try {
            await characters.changeChar("d");

            expect(selection.characterId).toBe("d");
            expect(isLocalSend(sending)).toBe(true);
            expect(get(anyLocalSend)).toBe(true);
        } finally {
            release();
        }
    });

    it("changeChar selects the character by its id (also after an earlier one left the list); an unknown id is home", async () => {
        const { characters, characterStore, selection, selectionModule } = await boot();
        const e = characterStore.addCharacter({ chaId: "e", name: "E" });
        await characters.changeChar(e);
        expect(selection.characterId).toBe(e);
        expect(selectionModule.selectedIndex()).toBe(2);
        characterStore.removeCharacter("c");
        expect(selection.characterId).toBe(e);
        expect(selectionModule.selectedIndex()).toBe(1);
        await characters.changeChar("d");
        expect(selection.characterId).toBe("d");
        await characters.changeChar("gone");
        expect(selection.characterId).toBeNull();
        expect(selectionModule.selectedIndex()).toBe(-1);
    });

    it("the add dialog selects the character it created, and nothing when its import added none", async () => {
        const { characters, cards, characterStore, selection } = await boot();
        alerts.addCharacter.mockResolvedValueOnce({ choice: "createfromScratch" });
        await characters.addCharacter();
        const created = selection.characterId!;
        expect(characterStore.characterList().map((entry) => entry.chaId)).toEqual(["c", "d", created]);

        // A failed import: the selection stays where it was (it used to select the last in the list).
        characterStore.selectCharacter(null);
        const importSpy = vi.spyOn(cards, "importCharacter").mockResolvedValueOnce(null);
        alerts.addCharacter.mockResolvedValueOnce({ choice: "importCharacter" });
        await characters.addCharacter();
        expect(importSpy).toHaveBeenCalledWith(undefined);
        expect(selection.characterId).toBeNull();

        const picked = [new File(["card"], "card.png", { type: "image/png" })];
        importSpy.mockResolvedValueOnce("d");
        alerts.addCharacter.mockResolvedValueOnce({ choice: "importCharacter", files: picked });
        await characters.addCharacter();
        expect(importSpy).toHaveBeenCalledWith(picked);
        expect(selection.characterId).toBe("d");
    });
});

describe("handlers that await keep their target", () => {
    it("addCharEmotion writes the character it was opened for, though another is selected after the dialog", async () => {
        const { characters, characterStore, util, assetQueue, character, sync, record } = await boot();
        characterStore.selectCharacter("c");
        const dialog = gate<File[]>();
        vi.spyOn(util, "selectMultipleFileHandles").mockReturnValueOnce(dialog.promise);
        vi.spyOn(assetQueue, "savePickedFiles").mockResolvedValue(["img-1"]);
        const running = characters.addCharEmotion("c");
        await settleMicrotasks();
        characterStore.selectCharacter("d");
        dialog.resolve([new File([new Uint8Array([1])], "happy.png")]);
        await running;
        expect(plain(character("c").emotionImages)).toEqual([["happy", "img-1"]]);
        expect(plain(character("d").emotionImages ?? [])).toEqual([]);
        expect(get(characters.addingEmotion)).toBe(false);
        await sync.flushResources();
        expect(record("characters", "c").emotionImages).toEqual([["happy", "img-1"]]);
    });

    it("addCharEmotion stops without an error when its character is deleted during a save", async () => {
        const { characters, characterStore, util, assetQueue, character } = await boot();
        characterStore.selectCharacter("c");
        vi.spyOn(util, "selectMultipleFileHandles").mockResolvedValueOnce([
            new File([new Uint8Array([1])], "one.png"),
            new File([new Uint8Array([2])], "two.png"),
        ]);
        vi.spyOn(assetQueue, "savePickedFiles").mockImplementation(async () => {
            characterStore.removeCharacter("c");
            return ["img-1", "img-2"];
        });
        await expect(characters.addCharEmotion("c")).resolves.toBeUndefined();
        expect(character("c")).toBeUndefined();
        expect(plain(character("d").emotionImages ?? [])).toEqual([]);
        expect(get(characters.addingEmotion)).toBe(false);
    });

    it("exportChat exports the chat it was opened for, though the chats are reordered and another character selected meanwhile", async () => {
        const { characters, characterStore, chat, downloads } = await boot();
        // The fake server has no memory routes: this chat holds no records.
        const { fetch } = server.current;
        server.current.fetch = async (path: string, init?: RequestInit) =>
            path.startsWith("/api/memory/structured/")
                ? Response.json({ revision: "memory", pages: [], events: [], threads: [], runs: [] })
                : fetch(path, init);
        characterStore.selectCharacter("c");
        chat.selectChat("c", "k");
        const dialog = gate<string>();
        alerts.select.mockReturnValueOnce(dialog.promise);
        const running = characters.exportChat("k");
        await settleMicrotasks();
        chat.reorderChats("c", ["j", "k"]);
        characterStore.selectCharacter("d");
        dialog.resolve("0");
        await running;
        expect(alerts.error).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        expect(downloads[0].name.startsWith("C_")).toBe(true);
        const exported = JSON.parse(downloads[0].data);
        expect(exported.type).toBe("risuChat");
        expect(exported.data.id).toBe("k");
        expect(exported.data.message.map((message: any) => message.data)).toEqual(["A", "B", "C"]);
    });

    it("exportChat exports nothing when its chat is deleted during the dialog", async () => {
        const { characters, characterStore, chat, downloads } = await boot();
        characterStore.selectCharacter("c");
        chat.selectChat("c", "k");
        const dialog = gate<string>();
        alerts.select.mockReturnValueOnce(dialog.promise);
        const running = characters.exportChat("k");
        await settleMicrotasks();
        await deleteForever({ chaId: "c", chatId: "k" });
        dialog.resolve("0");
        await running;
        expect(downloads).toEqual([]);
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("exportChat survives cache trimming during its memory read and releases the chat after copying", async () => {
        const { characters, characterStore, chat, downloads, sync } = await boot();
        const ref = { chaId: "c", chatId: "k" };
        characterStore.selectCharacter(ref.chaId);
        chat.selectChat(ref.chaId, ref.chatId);
        const ids = Array.from({ length: chat.MAX_LOADED_CHATS + 1 }, (_, i) => `extra-${i}`);
        for (const id of ids) {
            chat.createChat(ref.chaId, { id, name: id, note: "", localLore: [], message: [] });
        }
        await sync.flushResources();
        const reading = gate<void>();
        const memory = gate<Response>();
        const { fetch } = server.current;
        server.current.fetch = (path: string, init?: RequestInit) => {
            if (path.startsWith("/api/memory/structured/")) {
                reading.resolve();
                return memory.promise;
            }
            return fetch(path, init);
        };
        alerts.select.mockResolvedValueOnce("0");
        const exporting = characters.exportChat(ref.chatId);
        await reading.promise;
        expect(chat.findChat({ chaId: "c", chatId: "j" })).toBeDefined();
        // Visit saved chats and run the scheduled idle trims while the memory request waits.
        for (const id of ids) {
            chat.selectChat(ref.chaId, id);
            await chat.ensureChatLoaded({ chaId: ref.chaId, chatId: id });
            await vi.advanceTimersByTimeAsync(0);
        }
        expect(chat.findChat({ chaId: "c", chatId: "j" })).toBeUndefined();
        memory.resolve(Response.json({ revision: "memory", pages: [], events: [], threads: [], runs: [] }));
        await exporting;

        expect(alerts.error).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        const exported = JSON.parse(downloads[0].data);
        expect(exported.data.id).toBe(ref.chatId);
        expect(exported.data.message.map((message: { data: string }) => message.data)).toEqual(["A", "B", "C"]);
        await vi.advanceTimersByTimeAsync(0);
        expect(chat.findChat(ref)).toBeUndefined();
        expect(chat.chatEntry(ref)?.id).toBe(ref.chatId);
    });

    it.each([
        { replaceRetry: false, outcome: "exports the full transcript after a missing-message jump" },
        { replaceRetry: true, outcome: "refuses the export when another jump replaces the retry" },
    ])("$outcome", async ({ replaceRetry }) => {
        const { characters, characterStore, chat, downloads, fake } = await boot();
        const ref = { chaId: "c", chatId: "k" };
        characterStore.selectCharacter(ref.chaId);
        chat.selectChat(ref.chaId, ref.chatId);
        const reading = gate<void>();
        const memory = gate<Response>();
        const memoryAnswer = () => Response.json({ revision: "memory", pages: [], events: [], threads: [], runs: [] });
        const jump = () => chat.loadChatWindow(ref, { messageId: "missing", limit: 2 });
        const { fetch } = fake;
        let firstRead = true;
        vi.spyOn(fake, "fetch").mockImplementation(async (path, init) => {
            if (path !== `/api/memory/structured/${ref.chaId}/${ref.chatId}?view=export`) return fetch(path, init);
            if (firstRead) {
                firstRead = false;
                reading.resolve();
                return memory.promise;
            }
            if (replaceRetry) await jump();
            return memoryAnswer();
        });
        alerts.select.mockResolvedValueOnce("0");

        const exporting = characters.exportChat(ref);
        await reading.promise;
        expect(await jump()).toBe(true);
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 1, hasOlder: true, hasNewer: false });
        memory.resolve(memoryAnswer());
        await exporting;

        if (replaceRetry) {
            expect(downloads).toEqual([]);
            expect(alerts.error).toHaveBeenCalledExactlyOnceWith(language.chatExportIncomplete);
        } else {
            expect(alerts.error).not.toHaveBeenCalled();
            expect(downloads).toHaveLength(1);
            expect(JSON.parse(downloads[0].data)).toMatchObject({
                type: "risuChat",
                data: { id: ref.chatId, message: [{ data: "A" }, { data: "B" }, { data: "C" }] },
            });
        }
    });

    it.each(["2", "3"])("HTML export mode %s keeps names literal and sanitizes translated formatting", async (mode) => {
        const { characters, characterStore, chat, character, settings, downloads } = await boot();
        const parser = await import("./parser/parser.svelte");
        const actualParser = await vi.importActual<typeof parser>("./parser/parser.svelte");
        vi.mocked(parser.parseMarkdownSafe).mockImplementation(actualParser.parseMarkdownSafe);
        const { translateHTML } = await import("./translator/translator");
        vi.mocked(translateHTML).mockResolvedValue(
            '<p class="sample" style="color:red"><strong>translated</strong> **literal**</p>',
        );
        const { fetch } = server.current;
        server.current.fetch = async (path: string, init?: RequestInit) =>
            path.startsWith("/api/memory/structured/")
                ? Response.json({ revision: "memory", pages: [], events: [], threads: [], runs: [] })
                : fetch(path, init);
        const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
        characterStore.selectCharacter("c");
        chat.selectChat("c", "k");
        character("c").firstMessage = "**original**";
        chat.setChatMeta({ chaId: "c", chatId: "k" }, { fmIndex: -1 });
        chat.replaceChat(
            { chaId: "c", chatId: "k" },
            {
                ...plain(chat.findChat({ chaId: "c", chatId: "k" })),
                message: [
                    { role: "char", data: "**original**", chatId: "reply" },
                    { role: "user", data: "**original**", chatId: "user" },
                    { role: "char", saying: "d", data: "**original**", chatId: "speaker" },
                ],
            },
        );

        for (const literalNames of [false, true]) {
            const names = literalNames
                ? ["A <b>B</b> & C", "P <em>Q</em> & R", "S <i>T</i> & U"]
                : ["Alice", "Pat", "Sam"];
            character("c").name = names[0];
            character("d").name = names[2];
            settings.personas = [{ id: "export-persona", name: names[1], personaPrompt: "", icon: "" }];
            chat.setChatMeta({ chaId: "c", chatId: "k" }, { personaId: "export-persona" });
            alerts.select
                .mockResolvedValueOnce(mode)
                .mockResolvedValueOnce(literalNames ? "0" : "1")
                .mockResolvedValueOnce("0");
            await characters.exportChat("k");
            expect(alerts.error).not.toHaveBeenCalled();
            const html =
                mode === "2"
                    ? downloads.at(-1)!.data
                    : await (await write.mock.calls.at(-1)![0][0].getType("text/html")).text();
            const doc = new DOMParser().parseFromString(html, "text/html");
            const headings = [...doc.querySelectorAll(mode === "2" ? "h2" : "td:first-child")];
            expect.soft(headings.map((heading) => heading.textContent)).toEqual([names[0], ...names]);
            expect.soft(headings.every((heading) => heading.children.length === 0)).toBe(true);
            if (mode === "2") expect(doc.title).toBe(`${names[0]} Chat`);
            const paragraphs = [...doc.querySelectorAll("p")].filter((p) => p.querySelector("strong"));
            expect(paragraphs.map((p) => p.outerHTML)).toEqual(
                Array(4).fill(
                    literalNames
                        ? "<p><strong>translated</strong> **literal**</p>"
                        : "<p><strong>original</strong></p>",
                ),
            );
        }
    });

    it("applyModule applies to the character selected when its dialog opened, and to none once that one is deleted", async () => {
        const { characterStore, collectionStore, modules, character, sync, record } = await boot();
        const lore = { key: "m", comment: "from module", content: "module lore", mode: "normal", insertorder: 100 };
        const moduleId = collectionStore.addModule({ name: "M", description: "", id: "mod-m", lorebook: [lore] });
        characterStore.selectCharacter("c");
        const dialog = gate<string>();
        alerts.moduleSelect.mockReturnValueOnce(dialog.promise);
        const running = modules.applyModule();
        await settleMicrotasks();
        characterStore.selectCharacter("d");
        dialog.resolve(moduleId);
        await running;
        expect(plain(character("c").globalLore).map((entry: any) => entry.content)).toEqual(["module lore"]);
        expect(plain(character("d").globalLore ?? [])).toEqual([]);
        await sync.flushResources();
        expect(record("characters", "c").globalLore.map((entry: any) => entry.content)).toEqual(["module lore"]);

        const again = gate<string>();
        alerts.moduleSelect.mockReturnValueOnce(again.promise);
        const second = modules.applyModule();
        await settleMicrotasks();
        characterStore.removeCharacter("d");
        again.resolve(moduleId);
        await expect(second).resolves.toBeUndefined();
        expect(plain(character("c").globalLore)).toHaveLength(1);
    });
});

it.each([
    { mode: "2", format: "HTML File", translate: false },
    { mode: "3", format: "HTML Embed", translate: false },
    { mode: "2", format: "HTML File", translate: true },
    { mode: "3", format: "HTML Embed", translate: true },
])("hides the exported chat's persona in $format (translate=$translate)", async ({ mode, translate }) => {
    const { characters, characterStore, character, chat, collectionStore, downloads } = await boot();
    const parser = await import("./parser/parser.svelte");
    const actualParser = await vi.importActual<typeof parser>("./parser/parser.svelte");
    vi.mocked(parser.parseMarkdownSafe).mockImplementation(actualParser.parseMarkdownSafe);
    const { translateHTML } = await import("./translator/translator");
    vi.mocked(translateHTML).mockResolvedValue(
        '<p style="color:red">Hola, <strong>a.&amp;B+</strong>. Bob. <em>A.</em>&amp;b+.</p>',
    );
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    characterStore.selectCharacter("c");
    chat.selectChat("c", "k");
    character("c").name = "Bob";
    character("c").firstMessage = "Hello, **STRONG**!";
    const name = translate ? "A.&B+" : "Strong";
    const bindedPersona = collectionStore.addPersona({ name, personaPrompt: "", icon: "" });
    const source = chat.createChat("c", {
        name: "Export",
        bindedPersona,
        note: "Private " + name,
        localLore: [],
        fmIndex: -1,
        message: [
            { role: "char", data: "Good morning, Strong. Bob is here." },
            { role: "user", saying: "d", data: "I am strong. Bob is stronger." },
        ],
    });
    alerts.select
        .mockResolvedValueOnce(mode)
        .mockResolvedValueOnce(translate ? "0" : "1")
        .mockResolvedValueOnce("1");

    await characters.exportChat({ chaId: "c", chatId: source.id! });

    expect(alerts.error).not.toHaveBeenCalled();
    const html = mode === "2" ? downloads[0].data : await (await write.mock.calls[0][0][0].getType("text/html")).text();
    if (mode === "3") expect(await (await write.mock.calls[0][0][0].getType("text/plain")).text()).toBe(html);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const speakers = [...doc.querySelectorAll(mode === "2" ? "h2" : "td:first-child")];
    expect.soft(speakers.map((element) => element.textContent)).toEqual(["Bob", "Bob", "×××"]);
    const bodies = [...doc.querySelectorAll(mode === "2" ? ".chat > div" : "td:nth-child(2)")];
    expect
        .soft(bodies.map((element) => element.textContent?.trim()))
        .toEqual(
            translate
                ? Array(3).fill("Hola, ×××. Bob. ×××.")
                : ["Hello, ×××!", "Good morning, ×××. Bob is here.", "I am ×××. Bob is stronger."],
        );
    expect.soft(bodies[0].querySelector("strong")?.textContent).toBe("×××");
    expect(doc.querySelector("[style]")).toBeNull();
    expect.soft(doc.querySelector(".idat")).toBeNull();
    expect(html).not.toContain("Private");
    expect(chat.findChat({ chaId: "c", chatId: source.id! })?.note).toBe("Private " + name);
});

it("masks names across inline formatting and in alt and title text, keeping paragraphs and URLs separate", async () => {
    const { characters, character, chat, activePersona, downloads } = await boot();
    const parser = await import("./parser/parser.svelte");
    const actualParser = await vi.importActual<typeof parser>("./parser/parser.svelte");
    vi.mocked(parser.parseMarkdownSafe).mockImplementation(actualParser.parseMarkdownSafe);
    character("c").firstMessage = "Hi Al**ic**e, **Alice** and Alice**son**.";
    activePersona.name = "Alice";
    const source = chat.createChat("c", {
        name: "Export",
        localLore: [],
        note: "",
        fmIndex: -1,
        message: [
            { role: "char", data: "<p>Al</p><p>ice</p><p>Al<br>ice</p>" },
            { role: "user", data: '<img src="/Alice.png" alt="Alice and Bob" title="Hello, ALICE" data-key="Alice">' },
        ],
    });
    alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("1");

    await characters.exportChat({ chaId: "c", chatId: source.id! });

    expect(alerts.error).not.toHaveBeenCalled();
    const doc = new DOMParser().parseFromString(downloads[0].data, "text/html");
    const [greeting, lines, image] = doc.querySelectorAll(".chat > div");
    expect.soft(greeting.textContent?.trim()).toBe("Hi ×××, ××× and Aliceson.");
    expect.soft(greeting.querySelectorAll("strong")).toHaveLength(3);
    expect.soft([...lines.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Al", "ice", "Alice"]);
    expect.soft(lines.querySelector("br")).not.toBeNull();
    const img = image.querySelector("img")!;
    expect.soft(img.getAttribute("alt")).toBe("××× and Bob");
    expect.soft(img.getAttribute("title")).toBe("Hello, ×××");
    expect(img.getAttribute("src")).toBe("/Alice.png");
    expect(img.getAttribute("data-key")).toBe("Alice");
});

it.each([
    { dialog: "format", answers: [""] },
    { dialog: "persona", answers: ["2", "1", ""] },
])("cancels export at the $dialog dialog without reading memory or expanding the partial chat", async ({ answers }) => {
    const { characters, chat, fake, downloads } = await boot();
    const ref = { chaId: "c", chatId: "k" };
    expect(await chat.loadChatWindow(ref, { startIndex: 1, limit: 2 })).toBe(true);
    const before = plain(chat.chatWindow(ref));
    expect(before).toMatchObject({ startIndex: 1, hasOlder: true, hasNewer: false });
    fake.requests.length = 0;
    for (const answer of answers) alerts.select.mockResolvedValueOnce(answer);

    await characters.exportChat(ref);

    expect(alerts.select).toHaveBeenCalledTimes(answers.length);
    const reads = fake.requests.filter(
        ({ path }) => path === "/api/resources/read" || path.startsWith("/api/memory/structured/"),
    );
    expect(reads).toEqual([]);
    expect(chat.chatWindow(ref)).toEqual(before);
    expect(chat.findChat(ref)?.message.map(({ chatId }) => chatId)).toEqual(["b", "c"]);
    expect(downloads).toHaveLength(0);
    expect(alerts.normal).not.toHaveBeenCalled();
    expect(alerts.error).not.toHaveBeenCalled();
});

it("hiding an empty persona name leaves the HTML text intact", async () => {
    const { characters, character, chat, activePersona } = await boot();
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    character("c").firstMessage = "C is here.";
    activePersona.name = "";
    const ref = { chaId: "c", chatId: "k" };
    await chat.ensureChatLoaded(ref);
    chat.setChatMeta(ref, { fmIndex: -1 });
    alerts.select.mockResolvedValueOnce("3").mockResolvedValueOnce("1").mockResolvedValueOnce("1");
    await characters.exportChat(ref);
    const html = await (await write.mock.calls[0][0][0].getType("text/html")).text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("td:nth-child(2)")?.textContent?.trim()).toBe("C is here.");
});

it.each([
    { format: "TXT", mode: "1" },
    { format: "HTML Embed", mode: "3" },
])("exports the active alternate greeting as $format", async ({ mode }) => {
    const { characters, character, chat, downloads } = await boot();
    const ref = { chaId: "c", chatId: "k" };
    await chat.ensureChatLoaded(ref);
    character("c").firstMessage = "Main greeting";
    character("c").alternateGreetings = ["First alternate", "Chosen alternate"];
    chat.setChatMeta(ref, { fmIndex: 1 });
    alerts.select.mockResolvedValueOnce(mode);
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    if (mode === "3") alerts.select.mockResolvedValueOnce("1").mockResolvedValueOnce("0");

    await characters.exportChat(ref);

    expect(alerts.error).not.toHaveBeenCalled();
    if (mode === "1") {
        expect(downloads[0].data.split("\n")[1]).toBe("Chosen alternate");
    } else {
        const html = await (await write.mock.calls[0][0][0].getType("text/html")).text();
        const doc = new DOMParser().parseFromString(html, "text/html");
        expect(doc.querySelector("tr:nth-child(2) td:nth-child(2)")?.textContent?.trim()).toBe("Chosen alternate");
    }
});

describe("chat memo exports", () => {
    const ref = { chaId: "c", chatId: "k" };
    const other = { chaId: "c", chatId: "j" };
    const memos = {
        "plot-note": {
            text: "A private note about the plot",
            messageIds: ["a", "c"],
            createdAt: 10,
            updatedAt: 20,
            pinned: true,
        },
    } satisfies Chat["memos"];
    const otherMemos = {
        "next-scene": { text: "A private note for next time", createdAt: 30, updatedAt: 30 },
    } satisfies Chat["memos"];
    const memoOptions = [language.chatMemos.exportLeaveOut, language.chatMemos.exportInclude];

    async function bootExport() {
        const booted = await boot();
        const { fake, characterStore, chat } = booted;
        const { fetch } = fake;
        vi.spyOn(fake, "fetch").mockImplementation(async (path, init) =>
            path.startsWith("/api/memory/structured/")
                ? Response.json({ revision: "memory", pages: [], events: [], threads: [], runs: [] })
                : fetch(path, init),
        );
        characterStore.selectCharacter(ref.chaId);
        await chat.ensureChatLoaded(ref);
        await chat.ensureChatLoaded(other);
        return booted;
    }

    it.each([
        { state: "an absent memo map", memos: undefined },
        { state: "an empty memo map", memos: {} },
    ])("exports JSON with no memo dialog or field for $state", async ({ memos }) => {
        const { characters, chat, downloads } = await bootExport();
        if (memos !== undefined) {
            chat.setChatMeta(ref, { memos });
        }
        alerts.select.mockResolvedValueOnce("0");

        await characters.exportChat(ref);

        expect(downloads).toHaveLength(1);
        const file = JSON.parse(downloads[0].data);
        expect(file).toMatchObject({ type: "risuChat", data: { id: ref.chatId } });
        expect(file.data).not.toHaveProperty("memos");
        expect(alerts.select).toHaveBeenCalledTimes(1);
    });

    it.each([
        { choice: "the first option", answer: "0", include: false },
        { choice: "dismissal", answer: "", include: false },
        { choice: "the second option", answer: "1", include: true },
    ])("honors $choice in the memo dialog for a JSON export", async ({ answer, include }) => {
        const { characters, chat, downloads } = await bootExport();
        chat.setChatMeta(ref, { memos });
        alerts.select.mockResolvedValueOnce("0").mockResolvedValueOnce(answer);

        await characters.exportChat(ref);

        expect(downloads).toHaveLength(1);
        const file = JSON.parse(downloads[0].data);
        expect(file).toMatchObject({ type: "risuChat", data: { id: ref.chatId } });
        if (include) {
            expect(file.data.memos).toEqual(memos);
        } else {
            expect(file.data).not.toHaveProperty("memos");
        }
        expect(alerts.select).toHaveBeenCalledTimes(2);
        expect(alerts.select.mock.calls[1][0]).toEqual(memoOptions);
        expect(chat.findChat(ref)?.memos).toEqual(memos);
    });

    it("omits private memos from the embedded chat data in an HTML file", async () => {
        const { characters, chat, downloads } = await bootExport();
        chat.setChatMeta(ref, { memos, fmIndex: -1 });
        alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");

        await characters.exportChat(ref);

        expect(downloads).toHaveLength(1);
        const html = new DOMParser().parseFromString(downloads[0].data, "text/html");
        const data = JSON.parse(html.querySelector(".idat")!.textContent!);
        expect(data.id).toBe(ref.chatId);
        expect(data).not.toHaveProperty("memos");
        expect(alerts.select).toHaveBeenCalledTimes(3);
    });

    it("exports the main greeting in the HTML file when the alternate greeting index is out of range", async () => {
        const { characters, character, chat, downloads } = await bootExport();
        character("c").firstMessage = "Welcome to the harbor.";
        character("c").alternateGreetings = ["A different opening."];
        chat.setChatMeta(ref, { fmIndex: 99 });
        alerts.select.mockResolvedValueOnce("2").mockResolvedValueOnce("1").mockResolvedValueOnce("0");

        await characters.exportChat(ref);

        expect(alerts.error).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        const html = new DOMParser().parseFromString(downloads[0].data, "text/html");
        expect(html.querySelector(".chat > div")?.textContent?.trim()).toBe("Welcome to the harbor.");
    });

    it("exports all chats without a memo dialog when no chat has a memo", async () => {
        const { characters, chat, downloads, sync } = await bootExport();
        chat.setChatMeta(other, { memos: {} });
        await sync.flushResources();

        await characters.exportAllChats();

        expect(downloads).toHaveLength(1);
        const file: { type: string; data: Chat[] } = JSON.parse(downloads[0].data);
        expect(file.type).toBe("risuAllChats");
        expect(file.data.map(({ id }) => id).sort()).toEqual([other.chatId, ref.chatId]);
        for (const exported of file.data) {
            expect(exported).not.toHaveProperty("memos");
        }
        expect(alerts.select).not.toHaveBeenCalled();
    });

    it.each([
        { choice: "leave memos out", answer: "0", include: false },
        { choice: "include memos", answer: "1", include: true },
    ])("asks once to $choice and applies the choice to every exported chat", async ({ answer, include }) => {
        const { characters, chat, downloads, sync } = await bootExport();
        chat.setChatMeta(ref, { memos });
        chat.setChatMeta(other, { memos: otherMemos });
        await sync.flushResources();
        alerts.select.mockResolvedValueOnce(answer);

        await characters.exportAllChats();

        expect(downloads).toHaveLength(1);
        const file: { type: string; data: Chat[] } = JSON.parse(downloads[0].data);
        expect(file.type).toBe("risuAllChats");
        expect(file.data.map(({ id }) => id).sort()).toEqual([other.chatId, ref.chatId]);
        const byId = Object.fromEntries(file.data.map((exported) => [exported.id, exported]));
        if (include) {
            expect(byId[ref.chatId].memos).toEqual(memos);
            expect(byId[other.chatId].memos).toEqual(otherMemos);
        } else {
            expect(byId[ref.chatId]).not.toHaveProperty("memos");
            expect(byId[other.chatId]).not.toHaveProperty("memos");
        }
        expect(alerts.select).toHaveBeenCalledTimes(1);
        expect(alerts.select.mock.calls[0][0]).toEqual(memoOptions);
    });

    it("returns cleanly without errors or downloads when exportAllChats runs with no selected character", async () => {
        const { characters, selectionModule, downloads } = await boot();
        selectionModule.selectCharacter(null);

        await expect(characters.exportAllChats()).resolves.toBeUndefined();

        expect(alerts.error).not.toHaveBeenCalled();
        expect(alerts.select).not.toHaveBeenCalled();
        expect(downloads).toEqual([]);
    });
});
