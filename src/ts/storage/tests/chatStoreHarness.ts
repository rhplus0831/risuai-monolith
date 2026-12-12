import { afterEach, beforeAll, beforeEach, expect, onTestFinished, vi } from "vitest";
import { warmMutationGraph } from "./mutationStoresHarness";
import { StoreBackedServer } from "./storeBackedServer";

export type ServerHolder = { current: StoreBackedServer | null };
let serverHolder: ServerHolder;

export type ChatModule = typeof import("../chatStore.svelte");

export const m = (id: string | undefined, data: string, role: "user" | "char" = "user") =>
    ({ role, data, chatId: id }) as any;
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export const ids = (chat: { message: readonly { chatId?: string }[] } | undefined) =>
    chat!.message.map((message) => message.chatId);
export const texts = (chat: { message: readonly { data: string }[] } | undefined) =>
    chat!.message.map((message) => message.data);

/**
 * Boots the module the way `loadData` does against `server` (a character `c` with chat `k` holding
 * messages a, b, c unless the server already has data): read, seed, assemble, select.
 */
export async function boot(existing?: StoreBackedServer) {
    vi.resetModules();
    const server = existing ?? (await StoreBackedServer.create());
    serverHolder.current = server;
    // A test may reboot the same server or switch to another one before it finishes.
    onTestFinished(() => {
        if (serverHolder.current === server) serverHolder.current = null;
        server.close();
    });
    const characters = server.kind("characters");
    if (!server.record("characters", "c")) {
        server.store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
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
                                fmIndex: -1,
                                message: [m("a", "A", "char"), m("b", "B"), m("c", "C", "char")],
                            } as any,
                        },
                    ],
                },
            ],
        });
    }
    const chat: ChatModule = await import("../chatStore.svelte");
    const records = await import("../records.svelte");
    const characterStore = await import("../characterStore.svelte");
    const selection = await import("../selection.svelte");
    const read = server.store.readKinds([characters], { chats: true });
    // The characters are records, installed as `loadData` installs them, so the selection (by id)
    // sees them.
    records.initializeRecords({ characters: read.kinds.characters.map((record) => record.data) });
    chat.seedChats(read.chats!, read.chatOrders!);
    chat.assembleChats(characterStore.characterList() as any, read.chats!, read.chatOrders!);
    chat.initializeChats();
    const ref = { chaId: "c", chatId: "k" };
    const character = () => characterStore.characterList()[0] as any;
    const take = () => chat.takeChatWork(new Set());
    /** The request body as the save loop sends it (`groupId` and `retry` included). */
    const bodyOf = (work: ChatModule["takeChatWork"] extends (...args: any) => infer R ? R : never) => {
        const body = chat.chatWorkBody(work);
        return {
            chats: body.chats.map((text) => JSON.parse(text)),
            chatOrders: body.chatOrders.map((text) => JSON.parse(text)),
        };
    };
    const apply = (work: ChatModule["takeChatWork"] extends (...args: any) => infer R ? R : never) =>
        work.groups.length + work.orders.length === 0
            ? { results: [], chats: [], chatOrders: [] }
            : server.store.applyChanges(bodyOf(work));
    /**
     * Applies the work as a server that remembers no group id does (the id was dropped, or the
     * chat's list of ids moved past it), so a resend meets the ordinary checks instead of the
     * remembered answer.
     */
    const applyForgotten = (work: ReturnType<typeof take>) => {
        const body = bodyOf(work);
        return server.store.applyChanges({
            ...body,
            chats: body.chats.map(({ groupId: _groupId, retry: _retry, ...group }) => group),
        });
    };
    const ack = (work: ReturnType<typeof take>, result: ReturnType<typeof apply>) =>
        chat.ackChatWork(work, result.chats, result.chatOrders);
    /** One save cycle: take, apply on the server, acknowledge. */
    const commit = () => {
        const work = take();
        const result = apply(work);
        const refresh = ack(work, result);
        return { work, result, refresh };
    };
    /** A cycle whose request conflicts: recover as the save loop does (chat reads, then collection reads). */
    const recover = (work: ReturnType<typeof take>) => {
        let conflicts: any[] = [];
        try {
            apply(work);
        } catch (error) {
            expect(error).toBeInstanceOf(server.errors.ResourceBatchConflictError);
            conflicts = (error as { conflicts: any[] }).conflicts;
        }
        const chats = conflicts.filter((conflict) => conflict.kind === "chat");
        const orders = conflicts.filter((conflict) => conflict.kind === "chatOrder");
        const remote = server.store.readRefs([], {
            chats: chats.map((conflict) => ({ characterId: conflict.characterId, id: conflict.id })),
        }).chats;
        const keyOf = (conflict: any) => `${conflict.characterId}\u0000${conflict.id}`;
        const result = chat.recoverChatConflicts(
            work,
            new Set(chats.map(keyOf)),
            new Set(orders.map((conflict) => conflict.characterId)),
            remote as any,
            undefined,
            undefined,
            new Set(chats.filter((conflict) => conflict.reason === "expired").map(keyOf)),
        );
        for (const characterId of result.refresh) {
            chat.acceptRemoteCollection(
                server.store.readRefs([], { chatCollections: [characterId] }).chatCollections[0],
            );
        }
        return { conflicts, ...result };
    };
    const open = () => chat.unsettledChatObligations(chat.captureChatObligations());
    return {
        server,
        chat,
        records,
        characterStore,
        selection,
        ref,
        character,
        take,
        apply,
        applyForgotten,
        ack,
        commit,
        recover,
        open,
    };
}

export function setupChatStoreTests(holder: ServerHolder) {
    serverHolder = holder;

    beforeAll(() => warmMutationGraph(() => import("./reactiveProbe.svelte")), 60_000);

    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });
}
