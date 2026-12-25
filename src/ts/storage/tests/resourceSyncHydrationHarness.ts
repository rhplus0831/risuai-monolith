import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { Chat } from "../../../../shared/database.ts";
import type { GenerationEvent } from "../../../../shared/jobs.ts";
import { m, refK, warmMutationGraph } from "./mutationStoresHarness";
import { createResourceSyncLifecycle } from "./resourceSyncLifecycle";
import { StoreBackedServer } from "./storeBackedServer";

const adapters = createResourceSyncLifecycle();

export type HydrationServer = Pick<StoreBackedServer, "fetch" | "close">;
type ServerHolder = { current: HydrationServer | null };

export function createHydrationLanguageMock() {
    type Language = typeof import("src/lang");
    return {
        language: {
            resourceReloaded: "reloaded",
            resourceRestored: "restored",
            chatGenerating: "generating",
            chatChangesRefused: {
                notice: (chat: string, changes: string) => `Not saved in ${chat}:\n${changes}`,
                recovered: "See Recovered changes",
                notKept: (text: string) => `Copy it now:\n${text}`,
                messageText: "Message text",
                returnedReply: "Reply brought back",
                deletion: "Message deletion",
                localLore: "Chat lorebook",
                hypaV3Data: "HypaV3 memory",
                other: "Other changes",
            },
        },
        changeLanguage: vi.fn(),
    } satisfies Pick<Language, "changeLanguage"> & {
        language: Pick<
            Language["language"],
            "resourceReloaded" | "resourceRestored" | "chatGenerating" | "chatChangesRefused"
        >;
    };
}

export const B = { characterId: "c", chatId: "k", messageId: "b" };
/** The same token `n` writes later (`<epoch>:<seq>:<revision>`). */
export const bumped = (token: string, n: number) =>
    token.replace(/:\d+$/, `:${Number(token.slice(token.lastIndexOf(":") + 1)) + n}`);

/**
 * Stubs `requestAnimationFrame` for the test; the returned function runs the frames asked for,
 * including the ones they ask for, until none is left.
 */
export function handRunFrames() {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    return () => {
        // A frame that always asks for another would loop forever, and the test's timeout cannot
        // stop a synchronous loop.
        for (let ran = 0; frames.length > 0; ran++) {
            if (ran === 100) throw new Error("the frames keep asking for another frame");
            frames.shift()!(0);
        }
    };
}

/**
 * Boots the adapter, the chat module, and the transport the way `loadData` does: the server holds
 * the collections and a character `c` with chats `k` (messages a, b, c) and `j` (empty), guarded by
 * the generation lock; read with chats, seed, install the records (`installBootRecords`), select
 * `c`, start, and let the boot pass run.
 */
async function boot(server: ServerHolder) {
    vi.resetModules();
    const fake = await StoreBackedServer.create({ lock: true });
    fake.set("presets", "main", [{ name: "p1" }]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    fake.store.applyChanges({
        ops: [{ kind: fake.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: "k",
                            name: "K",
                            note: "",
                            localLore: [],
                            message: [m("a", "A", "char"), m("b", "B", "char"), m("c", "C")],
                        } as any,
                    },
                ],
            },
            {
                characterId: "c",
                chatId: "j",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "j", name: "J", note: "", localLore: [], message: [] } as any }],
            },
        ],
    });
    server.current = fake;

    const sync = await import("../resourceSync.svelte");
    const chat = await import("../chatStore.svelte");
    const transport = await import("../../network/generationJobs");
    const bootstrap = await import("../../bootstrap");
    const { settings } = await import("../settingsViews.svelte");
    const { characterList } = await import("../characterStore.svelte");
    const selection = await import("../selection.svelte");

    const snapshot = await fake.readAllWithChats();
    sync.seedResources(snapshot);
    chat.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter("c");
    chat.initializeChats();
    fake.requests.length = 0;
    // Each boot's graph registers its own window and document listeners on the shared ones; the
    // tests call this graph's directly, so an earlier test's graph never answers for it.
    const listeners = new Map<string, EventListener>();
    const adding = vi.spyOn(window, "addEventListener").mockImplementation(((type: string, listener: EventListener) => {
        listeners.set(type, listener);
    }) as never);
    const addingDocument = vi.spyOn(document, "addEventListener").mockImplementation(((
        type: string,
        listener: EventListener,
    ) => {
        listeners.set(type, listener);
    }) as never);
    adapters.start(sync);
    adding.mockRestore();
    addingDocument.mockRestore();
    const fire = (type: string) => {
        const event = new Event(type, { cancelable: true });
        listeners.get(type)!(event);
        return event.defaultPrevented;
    };
    /** Whether this graph's `beforeunload` asks for the browser's warning (unsaved work). */
    const unloadWarning = () => fire("beforeunload");
    await tick();
    await sync.flushResources();
    expect(fake.batchCount()).toBe(0);
    fake.requests.length = 0;
    /** The character wrappers, with the chat module's compatibility view (`chats`, `chatPage`). */
    const characters = () => characterList() as any[];
    const character = () => characters().find((entry: any) => entry.chaId === "c");
    const mirrorChat = (id = "k") => character().chats.find((entry: any) => entry.id === id) as Chat | undefined;
    const text = (id: string) => mirrorChat()!.message.find((entry) => entry.chatId === id)?.data;
    const locked = (id: string) => chat.isMessageLocked(refK, id);
    const epoch = fake.store.epoch();
    /** A chat `resource` event of job `jobId` with the server's copy of `k` and the given streaming list. */
    const chatEvent = (
        jobId: string,
        streaming: { messageId: string; generationId: string; seq: number }[],
        override: { revision?: string; data?: Chat } = {},
    ): GenerationEvent & { type: "resource"; kind: "chats" } => {
        const record = fake.chat("c", "k")!;
        return {
            type: "resource",
            epoch,
            kind: "chats",
            characterId: "c",
            id: "k",
            revision: override.revision ?? record.revision,
            data: override.data ?? record.data,
            streaming,
        } as any;
    };
    /** The server copy of `k` with message `id`'s text replaced (a processed checkpoint the job stored). */
    const copyWith = (id: string, value: string): Chat => {
        const data = JSON.parse(JSON.stringify(fake.chat("c", "k")!.data)) as Chat;
        data.message.find((entry) => entry.chatId === id)!.data = value;
        return data;
    };
    const apply = (jobId: string, event: GenerationEvent) => transport.applyGenerationEvent(jobId, refK, event);
    /**
     * The server's view of each generation's stream (`job.current`): the seq and whole text it last
     * sent, from which it computes a chunk's delta. An `accepted` sets it; a chunk the server would
     * send (a newer seq) advances it. A replayed older chunk is still built against the current base,
     * so the client sees it and drops it by its seq, and leaves the base where it was.
     */
    const sentStreams = new Map<string, { seq: number; text: string }>();
    /** The wire `chunk` the server sends for the whole text `value` at `seq`: a delta from the text sent before it. */
    const chunk = (generationId: string, seq: number, value: string, messageId = "b"): GenerationEvent => {
        const previous = sentStreams.get(generationId) ?? { seq: 0, text: "" };
        let keep = 0;
        while (keep < previous.text.length && keep < value.length && previous.text[keep] === value[keep]) {
            keep += 1;
        }
        if (seq > previous.seq) {
            sentStreams.set(generationId, { seq, text: value });
        }
        return {
            type: "chunk",
            epoch,
            messageId,
            generationId,
            seq,
            base: previous.seq,
            keep,
            text: value.slice(keep),
        };
    };
    const accepted = (jobId: string, generationId: string, messageId = "b", seq = 0, value = ""): GenerationEvent => {
        sentStreams.set(generationId, { seq, text: value });
        return {
            type: "accepted",
            epoch,
            jobId,
            messageId,
            generationId,
            revision: fake.chat("c", "k")!.revision,
            text: value,
            seq,
        };
    };
    /** The server's stored row of message `id` of `k` (what a patch carries for it). */
    const row = (id: string, chatId = "k") =>
        JSON.parse(JSON.stringify(fake.chat("c", chatId)!.data.message.find((entry) => entry.chatId === id)));
    /** The server's chat `k` without its messages (a patch's `meta`). */
    const metaNow = (chatId = "k") => {
        const { message: _message, ...meta } = JSON.parse(JSON.stringify(fake.chat("c", chatId)!.data)) as Chat;
        return meta as Record<string, unknown>;
    };
    /** A `chatPatch` event of job `jobId` on `k` (`revision` defaults to the server's current one). */
    const patchEvent = (
        jobId: string,
        streaming: { messageId: string; generationId: string; seq: number }[],
        body: {
            baseRevision: string;
            revision?: string;
            meta?: Record<string, unknown>;
            removed?: string[];
            messages?: { after: string | null; message: unknown }[];
            count: number;
            id?: string;
        },
    ): GenerationEvent => {
        const { id, ...rest } = body;
        return {
            type: "chatPatch",
            epoch,
            characterId: "c",
            id: id ?? "k",
            revision: body.revision ?? fake.chat("c", id ?? "k")!.revision,
            ...rest,
            streaming,
        } as GenerationEvent;
    };
    /** A server write on `k` as another writer or the job makes it; returns the new revision. */
    const serverWrite = (ops: any[], chatId = "k") => {
        fake.chatBatch([{ characterId: "c", chatId, baseRevision: fake.chat("c", chatId)!.revision, ops }]);
        return fake.chat("c", chatId)!.revision;
    };
    const ids = (chatId = "k") => mirrorChat(chatId)!.message.map((entry) => entry.chatId);
    return {
        row,
        metaNow,
        patchEvent,
        serverWrite,
        ids,
        fake,
        sync,
        chat,
        transport,
        settings,
        characters,
        character,
        mirrorChat,
        text,
        locked,
        epoch,
        chatEvent,
        copyWith,
        apply,
        chunk,
        accepted,
        fire,
        unloadWarning,
    };
}

export function setupResourceSyncHydrationTests(server: ServerHolder) {
    beforeAll(
        () =>
            warmMutationGraph(() =>
                Promise.all([import("./reactiveProbe.svelte"), import("../../network/jobChannel")]),
            ),
        60_000,
    );

    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        // `Date` too: the job-retry block compares `Date.now()` with its deadline.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        vi.stubGlobal("location", { reload: vi.fn(), protocol: "http:", host: "test" });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        adapters.stopAll();
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        server.current?.close();
    });

    return () => boot(server);
}
