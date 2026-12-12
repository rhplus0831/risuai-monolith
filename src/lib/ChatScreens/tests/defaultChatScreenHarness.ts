import { get } from "svelte/store";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, vi } from "vitest";
import { loreBudgetTerminal } from "src/ts/process/tests/loreBudgetStopFixture";
import { createFakeLockManager } from "src/ts/storage/tests/fakeLockManager";
import { FakeResourceServer } from "src/ts/storage/tests/fakeResourceServer";
import type { ChatGroup } from "../../../../shared/chats";
import type { Chat } from "../../../../shared/database";
import type { ChatsControl } from "./ChatsStub.svelte";

export function createComposerMocks(mock: typeof vi) {
    const transcript = {
        followsLatest: mock.fn<ChatsControl["followsLatest"]>(),
        scrollToLatestMessage: mock.fn<ChatsControl["scrollToLatestMessage"]>(),
        readProps: null as ChatsControl["readProps"],
        setHolding: null as ChatsControl["setHolding"],
        setRevealing: null as ChatsControl["setRevealing"],
        rows: undefined as ChatsControl["rows"],
    };
    const io = {
        server: null as FakeResourceServer | null,
        inlayWritten: null as (() => void) | null,
        speak: mock.fn<typeof import("src/ts/process/tts").sayTTS>(),
        runInputHook: mock.fn<typeof import("src/ts/process/inputHooks").runInputHook>(),
        createJob: mock.fn<typeof import("src/ts/network/generationJobs").createGenerationJob>(),
        generationFetch: mock.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
        selectFiles: mock.fn<typeof import("src/ts/util").selectMultipleFileHandles>(),
        confirm: mock.fn<typeof import("src/ts/alert").alertConfirm>(),
        alertError: mock.fn<typeof import("src/ts/alert").alertError>(),
    };
    const authFetch: typeof import("src/ts/storage/serverAuth").authFetch = async (path, init, options) => {
        options?.beforeDispatch?.();
        if (path.startsWith("/api/generations")) return io.generationFetch(path, init);
        const response = path === "/api/write" ? Response.json({ ok: true }) : await io.server!.fetch(path, init);
        if (path.startsWith("/api/resources/inlays/") && init?.method === "PUT") io.inlayWritten?.();
        return response;
    };
    const tts = { sayTTS: io.speak } satisfies Pick<typeof import("src/ts/process/tts"), "sayTTS">;
    return { io, transcript, authFetch, tts };
}

type ComposerMocks = ReturnType<typeof createComposerMocks>;
let io: ComposerMocks["io"];
let transcript: ComposerMocks["transcript"];

export const a = "c\u0000a";
export const b = "c\u0000b";
export let flushSync: typeof import("svelte").flushSync;
export let mount: typeof import("svelte").mount;
export let tick: typeof import("svelte").tick;
export let unmount: typeof import("svelte").unmount;
export let selectChat: typeof import("src/ts/storage/chatStore.svelte").selectChat;
let pageDraftJournal: typeof import("src/ts/storage/draftJournal").pageDraftJournal;
let createHttpJob: typeof import("src/ts/network/generationJobs").createGenerationJob;
let screen: ReturnType<typeof mount> | undefined;
const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
const originalComposerGlobals = new Map(
    ["indexedDB", "IDBKeyRange", "WebSocket"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
);

export async function drive<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const result = promise.finally(() => {
        done = true;
    });
    for (let step = 0; !done && step < 2000; step++) await vi.advanceTimersByTimeAsync(1);
    expect(done, "I/O completed under the controlled clock").toBe(true);
    flushSync();
    return result;
}

export async function until(check: () => boolean) {
    for (let step = 0; !check() && step < 2000; step++) {
        await vi.advanceTimersByTimeAsync(1);
        flushSync();
    }
    expect(check()).toBe(true);
}

export function setupComposerTests(handles: ComposerMocks["io"], transcriptControls: ComposerMocks["transcript"]) {
    io = handles;
    transcript = transcriptControls;

    for (const child of [
        "../Suggestion.svelte",
        "../CreatorQuote.svelte",
        "../ContextMeter.svelte",
        "../../UI/MainMenu.svelte",
        "../../UI/RefusedDataBanner.svelte",
    ])
        vi.doMock(child, () => ({ default: () => {} }));

    afterEach(async () => {
        const { loreBudgetStopDialog } = await import("src/ts/stores.svelte");
        while (get(loreBudgetStopDialog)) get(loreBudgetStopDialog)!.resolve("close");
        if (screen) await unmount(screen);
        screen = undefined;
        await drive(pageDraftJournal().close());
        document.body.innerHTML = "";
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
        for (const [name, descriptor] of originalComposerGlobals) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
        if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
        else Reflect.deleteProperty(navigator, "locks");
    });
}

export async function mountComposer({
    reload = false,
    configureChat,
    configureCharacter,
    chatLoadInitialPages,
    renderGreeting = false,
    renderTranscript = false,
    characterId = "c",
}: {
    characterId?: string;
    reload?: boolean;
    configureChat?: (chat: Chat) => void;
    configureCharacter?: (character: Record<string, unknown>) => void;
    chatLoadInitialPages?: number;
    renderGreeting?: boolean;
    renderTranscript?: boolean;
} = {}) {
    // Clearing the old page's timers also resets the fake clock; retain its time across reload.
    const pageTime = reload ? Date.now() : 1_700_000_000_000;
    if (reload) {
        await unmount(screen!);
        screen = undefined;
        await drive(pageDraftJournal().close());
        document.body.innerHTML = "";
        vi.clearAllTimers();
    }
    // On reload, keep IndexedDB and the server but discard every client module, including the composer.
    vi.resetModules();
    if (renderGreeting) vi.doUnmock("../Chat.svelte");
    else vi.doMock("../Chat.svelte", () => ({ default: () => {} }));
    vi.doMock("../Chats.svelte", async () => {
        const stub = await import("./ChatsStub.svelte");
        stub.setChatsControl(transcript);
        return { default: stub.default };
    });
    io.createJob.mockReset();
    io.speak.mockReset();
    io.runInputHook.mockReset();
    io.generationFetch.mockReset();
    io.confirm.mockReset().mockResolvedValue(false);
    io.alertError.mockReset();
    transcript.followsLatest.mockReset().mockReturnValue(false);
    transcript.scrollToLatestMessage.mockReset();
    transcript.readProps = null;
    transcript.setHolding = null;
    transcript.setRevealing = null;
    transcript.rows = renderTranscript ? { clicked: () => {} } : undefined;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(pageTime);
    if (!reload) {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        Object.defineProperty(navigator, "locks", { value: createFakeLockManager(), configurable: true });
        sessionStorage.clear();
        io.server = new FakeResourceServer();
        io.server.epoch = "11111111-2222-4333-8444-555555555555";
    }
    // The fixture, UI and Svelte runtime must all belong to the newly imported module graph.
    ({ flushSync, mount, tick, unmount } = await import("svelte"));
    ({ pageDraftJournal } = await import("src/ts/storage/draftJournal"));
    const { installFlatDatabaseWithChats } = await import("src/ts/storage/tests/installFlatDatabase");
    const chatStore = await import("src/ts/storage/chatStore.svelte");
    const { seedChats } = chatStore;
    selectChat = chatStore.selectChat;
    const { seedResources } = await import("src/ts/storage/resourceSync.svelte");
    const { selectCharacter, selection } = await import("src/ts/storage/selection.svelte");
    const transport = await import("src/ts/network/generationJobs");
    const hooks = await import("src/ts/process/inputHooks");
    vi.spyOn(hooks, "runInputHook").mockImplementation(io.runInputHook);
    createHttpJob = transport.createGenerationJob;
    vi.spyOn(transport, "createGenerationJob").mockImplementation(io.createJob);
    const chats = ["a", "b"].map((id) => ({
        id,
        name: id,
        message: [
            { role: "user" as const, data: "earlier question", chatId: `${id}-user` },
            { role: "char" as const, data: "earlier answer", chatId: `${id}-answer` },
        ],
        note: "",
        localLore: [],
        modelPresetId: "preset",
        promptPresetId: "preset",
        bindedPersona: "persona",
    }));
    const character = {
        chaId: characterId,
        type: "character",
        name: "C",
        image: "",
        firstMessage: "",
        alternateGreetings: [],
        creatorNotes: "",
        globalLore: [],
        customscript: [],
    };
    configureChat?.(chats[0]);
    configureCharacter?.(character);
    installFlatDatabaseWithChats({
        characters: [{ ...character, chats }],
        botPresets: [{ id: "preset", name: "Preset" }],
        personas: [{ id: "persona", name: "User", icon: "" }],
        modules: [],
        plugins: [],
        theme: "classic",
        autoScrollToNewMessage: false,
        ...(chatLoadInitialPages === undefined ? {} : { chatLoadInitialPages }),
        useAutoTranslateInput: false,
    });
    seedChats(
        chats.map((data) => ({ characterId, id: data.id, revision: "r1", data })),
        [{ characterId, revision: "o1", ids: ["a", "b"] }],
    );
    seedResources({
        epoch: io.server!.epoch,
        kinds: { characters: [{ id: characterId, revision: "r1", data: character }] },
    });
    selectCharacter(characterId);
    selectChat(characterId, "a");
    selection.chatOpen = true;
    const journal = pageDraftJournal();
    await drive(journal.putComposer(b, { input: "B from a previous page", translate: "", files: [] }));
    const { default: DefaultChatScreen } = await import("../DefaultChatScreen.svelte");
    const target = document.createElement("div");
    document.body.append(target);
    screen = mount(DefaultChatScreen, { target });
    flushSync();
    const input = () => target.querySelector<HTMLTextAreaElement>("textarea.text-input-area")!;
    const type = (text: string) => {
        input().value = text;
        input().dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    const click = (element: Element | null) => {
        expect(element).not.toBeNull();
        (element as HTMLElement).click();
        flushSync();
    };
    const menuItem = (text: string) =>
        [...target.querySelectorAll("span")].find((node) => node.textContent === text)!.parentElement;
    const menu = () => click(target.querySelector("svg.lucide-menu")?.closest("button") ?? null);
    const hide = () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
    };

    const remount = async () => {
        await unmount(screen!);
        screen = mount(DefaultChatScreen, { target });
        flushSync();
    };
    return { target, input, type, click, menuItem, menu, hide, journal, remount };
}

export async function useHttpCreation() {
    const { NO_GENERATION_HOOKS } = await import("../../../../shared/jobs.ts");
    io.createJob.mockImplementation((body, options) => createHttpJob({ ...body, hooks: NO_GENERATION_HOOKS }, options));
}

export const createPosts = () =>
    io.generationFetch.mock.calls
        .filter(([path]) => path === "/api/generations")
        .map(
            ([, init]) =>
                JSON.parse(String(init!.body)) as {
                    requestId: string;
                    context: { userMessageId: string; input: string };
                },
        );

/** Real send/follow pipeline with controllable job transport and acknowledgements for chat writes. */
export async function loreJobs() {
    await useHttpCreation();
    const chat = await import("src/ts/storage/chatStore.svelte");
    const transport = await import("src/ts/network/generationJobs");
    const { createFollowStub } = await import("src/ts/network/tests/generationJobsMock");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { loreBudgetStopDialog } = await import("src/ts/stores.svelte");
    settings.ui.loreBudgetStop = true;
    // Job hydration compares parsed revision tuples; the older composer cases only need opaque ids.
    chat.seedChats(
        ["a", "b"].map((id) => ({
            characterId: "c",
            id,
            revision: `${io.server!.epoch}:1:1`,
            data: JSON.parse(JSON.stringify(chat.findChat({ chaId: "c", chatId: id }))),
        })),
        [{ characterId: "c", revision: `${io.server!.epoch}:1:1`, ids: ["a", "b"] }],
    );
    let revision = 1;
    const fetch = io.server!.fetch;
    vi.spyOn(io.server!, "fetch").mockImplementation(async (path, init) => {
        const response = await fetch(path, init);
        if (path !== "/api/resources/batch" || !response.ok) return response;
        const body = JSON.parse(String(init?.body)) as { chats?: ChatGroup[] };
        return Response.json({
            ...(await response.json()),
            chats: (body.chats ?? []).map(({ characterId, chatId }) => ({
                characterId,
                id: chatId,
                revision: `${io.server!.epoch}:1:${++revision}`,
            })),
        });
    });
    const follows: {
        stub: ReturnType<typeof createFollowStub>;
        event: Parameters<typeof transport.followGenerationJob>[1];
    }[] = [];
    vi.spyOn(transport, "followGenerationJob").mockImplementation((id, event) => {
        const stub = createFollowStub(id);
        follows.push({ stub, event });
        return stub.follow;
    });
    io.generationFetch.mockImplementation(async () => Response.json({ jobId: `job-${createPosts().length}` }));
    const post = (index: number) =>
        createPosts()[index] as {
            requestId: string;
            kind: string;
            context: {
                characterId: string;
                chatId: string;
                input: string;
                userMessageId?: string;
                rerollMessageId?: string;
                speakerChaId?: string;
                stopOverLoreBudget?: boolean;
            };
        };
    async function finish(index: number, { stop = true, landInput = true } = {}) {
        await until(() => follows.length > index);
        const { context } = post(index);
        const ref = { chaId: context.characterId, chatId: context.chatId };
        const data = JSON.parse(JSON.stringify(chat.findChat(ref))) as Chat;
        if (landInput && context.input && !data.message.some((message) => message.chatId === context.userMessageId)) {
            data.message.push({ role: "user", data: context.input, chatId: context.userMessageId });
        }
        const follow = follows[index];
        follow.event({
            type: "resource",
            kind: "chats",
            epoch: io.server!.epoch,
            characterId: ref.chaId,
            id: ref.chatId,
            revision: `${io.server!.epoch}:1:${++revision}`,
            data,
        });
        const terminal = stop
            ? loreBudgetTerminal(io.server!.epoch)
            : { type: "done" as const, epoch: io.server!.epoch, revision: null };
        follow.event(terminal);
        follow.stub.end(terminal);
        const { isChatBusy } = await import("src/ts/process/chatStatus.svelte");
        await until(() => !isChatBusy(ref));
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    }
    async function dialog() {
        await until(() => get(loreBudgetStopDialog) !== null);
        return get(loreBudgetStopDialog)!;
    }
    return { chat, settings, post, finish, dialog, shown: () => get(loreBudgetStopDialog) };
}
