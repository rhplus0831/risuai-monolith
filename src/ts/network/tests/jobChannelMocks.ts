import type { vi } from "vitest";
import type { AlertQueue } from "../../alertQueue";
import type { MemoryProgressState } from "../../stores.svelte";

/** A chat the mocked chat module holds for a character of the fixture. */
export type FixtureChat = { id: string; message?: { chatId: string }[] };

/** Fresh dependency handles and module factories for one dispatcher test file. */
export function createJobChannelMocks(mock: typeof vi) {
    const deps = {
        /** The alert queue of the test running (`stores.alertStore` reaches it through a proxy). */
        alertQueue: null as unknown as AlertQueue,
        flush: mock.fn<typeof import("../../storage/resourceSync.svelte").flushResources>(),
        applyHydration: mock.fn<typeof import("../../storage/resourceSync.svelte").applyHydration>(),
        heldChat: mock.fn<(ref: { chaId: string; chatId: string }) => string | null>(),
        heldRecord: mock.fn<typeof import("../../storage/resourceSync.svelte").heldRecordRevision>(),
        contexts: [] as unknown[],
        /** `capturePluginContext`: the call context of a chat (the skipped-listener replay's). */
        captured: mock.fn<(ref: { chaId: string; chatId: string }) => unknown>(),
        /** `pluginsStarted`: the plugins' startup the replay waits for before reading the registry. */
        pluginsStarted: mock.fn<() => Promise<void>>(),
        selection: null as { characterId: string | null } | null,
        /** The chats the mocked chat module holds, by character (the selected one at `chatPage`). */
        chats: {} as Record<string, { chatPage?: number; chats: FixtureChat[] }>,
        mcps: new Map<
            string,
            {
                callTool: (tool: string, args: unknown, context?: unknown, signal?: AbortSignal) => Promise<unknown>;
                getToolList?: (context?: unknown, signal?: AbortSignal) => Promise<unknown>;
            }
        >(),
        sayTTS: mock.fn(),
        showCompletion: mock.fn(async (_payload: unknown) => {}),
        followTranslations:
            mock.fn<(ref: unknown, ids: unknown, follow: { report: (message: string) => void }) => void>(),
        stableDiff:
            mock.fn<
                (char: unknown, text: string, target: { check?: () => void; signal?: AbortSignal }) => Promise<unknown>
            >(),
        generateAIImage: mock.fn<typeof import("../../process/stableDiff").generateAIImage>(),
        writeInlayImage: mock.fn<typeof import("../../process/files/inlays").writeInlayImage>(),
        /** The server behind `authFetch` (the memory-stop route here). */
        authFetch: mock.fn<(input: string, init?: RequestInit) => Promise<Response>>(),
        epochMismatch: mock.fn<typeof import("../../storage/resourceClient").epochMismatch>(),
        getModelInfo: mock.fn((id: string) => ({
            id,
            name: id,
            internalID: id,
            provider: 0,
            format: 0,
            flags: [],
            parameters: [],
            tokenizer: 0,
        })),
    };

    return {
        deps,
        resourceSync: async () =>
            (await import("../../tests/bootMocks")).createBootMock("resourceSync", {
                flushResources: (options) => deps.flush(options),
                beginMutationScope: () => ({ resource: 7, chat: 3 }),
                applyHydration: (record) => deps.applyHydration(record),
                heldRecordRevision: (kind, id) => deps.heldRecord(kind, id),
            }),
        // The chat module reads fixture chats by character. The characters and selection live in the real records.
        chatStore: async () => {
            const owner = (chaId: string) => deps.chats[chaId];
            const selectedChatId = (chaId: string) => {
                const found = owner(chaId);
                return found?.chats?.[found.chatPage ?? 0]?.id ?? null;
            };
            return (await import("../../storage/tests/chatStoreMock")).createChatStoreMock({
                heldChatRevision: (ref: { chaId: string; chatId: string }) => deps.heldChat(ref),
                selectedChatId,
                currentChatRef: () => {
                    const chaId = deps.selection?.characterId ?? null;
                    const chatId = chaId === null ? null : selectedChatId(chaId);
                    return chaId !== null && chatId !== null ? { chaId, chatId } : null;
                },
                findChat: (ref: { chaId: string; chatId: string }) =>
                    owner(ref.chaId)?.chats?.find((chat) => chat.id === ref.chatId),
                loadChats: async (chaId: string) => owner(chaId)?.chats ?? [],
                chatList: (chaId: string) =>
                    (owner(chaId)?.chats ?? []).map((chat) => ({ id: chat.id, name: "", fmIndex: -1 })),
                // These fixtures hold no trashed chat, so the active view is the whole list.
                activeChatList: (chaId: string) =>
                    (owner(chaId)?.chats ?? []).map((chat) => ({ id: chat.id, name: "", fmIndex: -1 })),
                withChatsCopy: (copy: { chaId: string }) => ({
                    ...copy,
                    chats: JSON.parse(JSON.stringify(owner(copy.chaId)?.chats ?? [])),
                    chatPage: owner(copy.chaId)?.chatPage ?? 0,
                }),
            });
        },
        stores: async () => {
            const { writable } = await import("svelte/store");
            return (await import("src/ts/tests/storesMock")).createStoresMock({
                alertStore: new Proxy({} as AlertQueue, { get: (_target, key) => Reflect.get(deps.alertQueue, key) }),
                ReloadGUIPointer: writable(0),
                ReloadChatPointer: writable({} as Record<string, number>),
                reloadChatKey: (messageId: string | undefined, idx: number) =>
                    messageId !== undefined ? `m:${messageId}` : `i:${idx}`,
                CharEmotion: writable({} as Record<string, [string, string, number][]>),
                hypaV3ProgressStore: writable({ open: false, miniMsg: "", msg: "", subMsg: "" }),
                memoryProgressStore: writable<MemoryProgressState>({ runs: {}, chats: {}, legacy: null }),
                bodyIntercepterStore: [] as {
                    id: string;
                    callback: (body: unknown, type: string) => Promise<unknown>;
                }[],
            });
        },
        // The real auth module with the drain and memory-stop requests routed through the fixture.
        serverAuth: async (importOriginal: () => Promise<typeof import("../../storage/serverAuth")>) => ({
            ...(await importOriginal()),
            authFetch: (input: string, init?: RequestInit) => deps.authFetch(input, init),
        }),
        resourceClient: async () =>
            (await import("../../storage/tests/resourceClientMock")).createResourceClientMock({
                epochMismatch: (epoch: string) => deps.epochMismatch(epoch),
                getResourceEpoch: () => "epoch-1",
            }),
        pluginContext: () => ({
            invokeHook: (hook: (...args: unknown[]) => unknown, context: unknown, ...args: unknown[]) => {
                deps.contexts.push(context);
                return hook(...args);
            },
            capturePluginContext: (ref: { chaId: string; chatId: string }) => deps.captured(ref),
            PluginTargetGoneError: class PluginTargetGoneError extends Error {},
        }),
        pluginMcp: () => ({ registeredCustomPluginMCPs: deps.mcps }),
        plugins: async () =>
            (await import("../../tests/bootMocks")).createBootMock("plugins", {
                pluginsStarted: () => deps.pluginsStarted(),
            }),
        util: () => ({
            sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
            checkPersonaBinded: () => null,
        }),
        database: () => ({}),
        tts: () => ({ sayTTS: deps.sayTTS }),
        pushNotifications: () => ({ showCompletionNotification: deps.showCompletion }),
        storedTranslation: () => ({
            followStoredTranslations: (ref: unknown, ids: unknown, follow: { report: (message: string) => void }) =>
                deps.followTranslations(ref, ids, follow),
        }),
        stableDiff: () => ({ stableDiff: deps.stableDiff, generateAIImage: deps.generateAIImage }),
        inlays: () => ({ writeInlayImage: deps.writeInlayImage }),
        modelList: () => ({ getModelInfo: deps.getModelInfo }),
    };
}

export type JobChannelDeps = ReturnType<typeof createJobChannelMocks>["deps"];
