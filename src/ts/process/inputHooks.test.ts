import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../../shared/database.ts";
import type { InputHook } from "../../../shared/inputHooks.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { warmModules } from "../storage/tests/mutationStoresHarness";
import type { requestDataResponse, StreamResponseChunk } from "./request/request";

const io = vi.hoisted(() => ({
    request: vi.fn<typeof import("./request/request").requestChatData>(),
    count: vi.fn<typeof import("../tokenizer").countTokensBatchInScope>(),
}));
vi.mock("./request/request", async () =>
    (await import("./request/tests/requestMock")).createRequestMock({ requestChatData: io.request }),
);

const ref = { chaId: "character", chatId: "story" };
const other = { chaId: "character", chatId: "other" };
const messages: Message[] = [
    { chatId: "first", role: "user", data: "The door opens." },
    {
        chatId: "last",
        role: "char",
        data: "Someone enters.",
        translation: {
            text: "Quelqu'un entre.",
            sourceHash: translationSourceHash("Someone enters."),
            targetLanguage: "French",
            translatedAt: 1,
        },
    },
];
const hook: InputHook = {
    id: "rewrite",
    name: "Rewrite",
    type: "draft",
    prompt: "Rewrite the message.",
    model: { mode: "inherit" },
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

async function load() {
    return {
        runner: await import("./inputHooks"),
        chat: await import("../storage/chatStore.svelte"),
        selection: await import("../storage/selection.svelte"),
        fixtures: await import("../storage/tests/installFlatDatabase"),
        history: await import("../../../shared/translation/historySlots.ts"),
        tokenizer: await import("../tokenizer"),
    };
}
let m: Awaited<ReturnType<typeof load>>;
beforeAll(() => warmModules(load));
beforeEach(async () => {
    vi.resetModules();
    io.request.mockReset().mockResolvedValue({ type: "success", result: "Rewritten text" });
    io.count.mockReset().mockImplementation(async (texts) => texts.map(() => 1));
    m = await load();
    vi.spyOn(m.tokenizer, "countTokensBatchInScope").mockImplementation(io.count);
    seed();
});
afterEach(() => vi.restoreAllMocks());

function seed(history = messages) {
    const chats = [ref.chatId, other.chatId].map((id) => ({
        id,
        name: id,
        note: "",
        localLore: [],
        message: id === ref.chatId ? structuredClone(history) : [],
        promptPresetId: id === ref.chatId ? "chat-preset" : "selected-preset",
        modelPresetId: id === ref.chatId ? "chat-preset" : "selected-preset",
        bindedPersona: "persona",
    }));
    m.fixtures.installFlatDatabaseWithChats({
        translatorHistoryMaxTokens: 4,
        botPresets: [
            { id: "chat-preset", name: "Chat preset", aiModel: "gpt-4o" },
            { id: "selected-preset", name: "Selected preset", aiModel: "gpt-4.1" },
        ],
        personas: [{ id: "persona", name: "Persona", personaPrompt: "", icon: "", note: "" }],
        characters: [{ chaId: ref.chaId, name: "Character", type: "character", globalLore: [], chats }],
    });
    m.chat.seedChats(
        chats.map(({ id }) => ({ characterId: ref.chaId, id, revision: "epoch:1:1" })),
        [{ characterId: ref.chaId, ids: chats.map(({ id }) => id), revision: "epoch:1:1" }],
    );
    // The runner must use ref's binding even when the tab has another chat open.
    m.selection.selectCharacter(ref.chaId);
    m.chat.selectChat(other.chaId, other.chatId);
}

function input() {
    return { ref, content: "Original text", draft: "Current draft", signal: new AbortController().signal };
}

/** Observe the real per-chat pin and wrap its public release; isChatPinned reads character pins only. */
function observePin() {
    const release = vi.fn<() => void>();
    const pinChat = m.chat.pinChat;
    const pin = vi.spyOn(m.chat, "pinChat").mockImplementation((target) => {
        release.mockImplementation(pinChat(target));
        return release;
    });
    return { pin, release };
}

describe("runInputHook", () => {
    it("requests plain prompts on otherAx with the captured chat and a pin until the trimmed reply", async () => {
        const pending = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(pending.promise);
        const history = vi.spyOn(m.history, "buildTranslatorHistory");
        const { pin, release } = observePin();
        const values = input();
        const owner = m.chat.chatOwnerToken(ref.chaId);
        const run = m.runner.runInputHook(hook, values);

        expect(pin).toHaveBeenCalledExactlyOnceWith(ref);
        expect(release).not.toHaveBeenCalled();
        expect(io.request).toHaveBeenCalledExactlyOnceWith(
            {
                formated: [
                    { role: "system", content: "Rewrite the message." },
                    { role: "user", content: "Original text" },
                ],
                bias: {},
                chatRef: ref,
                chatOwner: owner,
                tools: [],
                useStreaming: false,
                noMultiGen: true,
            },
            "otherAx",
            values.signal,
        );
        expect(io.request.mock.calls[0][0]).not.toHaveProperty("profileId");
        expect(history).not.toHaveBeenCalled();
        expect(io.count).not.toHaveBeenCalled();

        pending.resolve({ type: "success", result: "  Rewritten text\n" });
        expect(await run).toBe("Rewritten text");
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("fills content and draft slots, passes the hook profile, and returns an empty success", async () => {
        io.request.mockResolvedValueOnce({ type: "success", result: "" });
        const history = vi.spyOn(m.history, "buildTranslatorHistory");
        const values = input();
        expect(
            await m.runner.runInputHook(
                {
                    ...hook,
                    prompt: "Rewrite {{slot::content}}\nDraft: {{slot::draft}}",
                    model: { mode: "profile", profileId: "hook-profile" },
                },
                values,
            ),
        ).toBe("");
        expect(io.request).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                formated: [{ role: "user", content: "Rewrite Original text\nDraft: Current draft" }],
                profileId: "hook-profile",
            }),
            "otherAx",
            values.signal,
        );
        expect(history).not.toHaveBeenCalled();
        expect(io.count).not.toHaveBeenCalled();
    });

    it("builds budgeted history through the last message with the chat's captured owner and token scope", async () => {
        const firstCount = deferred<number[]>();
        io.count.mockReturnValueOnce(firstCount.promise);
        const scope = vi.spyOn(m.tokenizer, "tabTokenScope");
        const { pin, release } = observePin();
        const values = input();
        const owner = m.chat.chatOwnerToken(ref.chaId);
        const run = m.runner.runInputHook(
            {
                ...hook,
                prompt: "{{slot::history::2}}Translated: {{slot::historytrans::1}}Input: {{slot::content}}",
            },
            values,
        );

        expect(pin).toHaveBeenCalledExactlyOnceWith(ref);
        expect(release).not.toHaveBeenCalled();
        expect(io.request).not.toHaveBeenCalled();
        expect(scope).toHaveBeenCalledExactlyOnceWith({ presetId: "chat-preset", modelPresetId: "chat-preset" });
        expect(io.count).toHaveBeenCalledExactlyOnceWith(
            [
                "user: The door opens.\n\n---\n\n",
                "user: \n\n---\n\n",
                "char: Someone enters.\n\n---\n\n",
                "char: Quelqu'un entre.\n\n---\n\n",
            ],
            expect.objectContaining({ aiModel: "gpt-4o" }),
            values.signal,
        );

        // A new installation changes the owner while history awaits its token count.
        seed();
        expect(m.chat.chatOwnerToken(ref.chaId)).not.toBe(owner);
        firstCount.resolve([1, 1, 1, 1]);
        expect(await run).toBe("Rewritten text");
        expect(io.count).toHaveBeenCalledTimes(1);
        expect(io.request).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                formated: [
                    {
                        role: "user",
                        content:
                            "user: The door opens.\n\n---\n\nchar: Someone enters.\n\n---\n\n" +
                            "Translated: char: Quelqu'un entre.\n\n---\n\nInput: Original text",
                    },
                ],
                chatRef: ref,
                chatOwner: owner,
            }),
            "otherAx",
            values.signal,
        );
        expect(release).toHaveBeenCalledTimes(1);
    });

    it.each(["draft", "btw"] as const)(
        "batches %s history once and stops before requesting a model if counting is aborted",
        async (type) => {
            seed([{ chatId: "old", role: "char", data: "An earlier scene." }, ...messages]);
            const withHistory = {
                ...hook,
                type,
                prompt: "{{slot::history::3}}Translations\n{{slot::historytrans::3}}",
            } as const;
            const values = input();
            await expect(m.runner.runInputHook(withHistory, values)).resolves.toBe("Rewritten text");
            const blocks = [
                "char: An earlier scene.\n\n---\n\n",
                "char: \n\n---\n\n",
                "user: The door opens.\n\n---\n\n",
                "user: \n\n---\n\n",
                "char: Someone enters.\n\n---\n\n",
                "char: Quelqu'un entre.\n\n---\n\n",
            ];
            const captured = m.tokenizer.tabTokenScope({ presetId: "chat-preset", modelPresetId: "chat-preset" });
            expect(io.count).toHaveBeenCalledExactlyOnceWith(blocks, captured, values.signal);
            expect(io.request.mock.calls[0][0].formated).toEqual([
                { role: "user", content: blocks[2] + blocks[4] + "Translations\n" + blocks[3] + blocks[5] },
            ]);

            io.count.mockClear();
            io.request.mockClear();
            const pending = deferred<number[]>();
            io.count.mockReturnValueOnce(pending.promise);
            const controller = new AbortController();
            const run = m.runner.runInputHook(withHistory, { ...values, signal: controller.signal });
            expect(io.count).toHaveBeenCalledExactlyOnceWith(blocks, captured, controller.signal);
            const reason = new Error("composer canceled");
            const rejected = expect(run).rejects.toBe(reason);
            controller.abort(reason);
            pending.resolve(blocks.map(() => 1));
            await rejected;
            expect(io.count).toHaveBeenCalledTimes(1);
            expect(io.request).not.toHaveBeenCalled();
        },
    );

    it("rejects a history request when the chat is not loaded", async () => {
        // Install only a list entry, as a chat whose messages have not been loaded.
        const unloaded = { chaId: ref.chaId, chatId: "unloaded" };
        m.chat.assembleChats(
            [{ chaId: ref.chaId }],
            [
                {
                    characterId: ref.chaId,
                    id: unloaded.chatId,
                    revision: "epoch:1:1",
                    name: "Unloaded chat",
                    fmIndex: 0,
                    promptPresetId: "chat-preset",
                    modelPresetId: "chat-preset",
                    bindedPersona: "persona",
                },
            ],
            [{ characterId: ref.chaId, ids: [unloaded.chatId], revision: "epoch:1:1" }],
        );
        expect(m.chat.findChat(unloaded)).toBeUndefined();
        await expect(
            m.runner.runInputHook({ ...hook, prompt: "{{slot::history::1}}" }, { ...input(), ref: unloaded }),
        ).rejects.toThrow();
        expect(io.request).not.toHaveBeenCalled();
        expect(io.count).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: "a failure with its text",
            response: { type: "fail", result: "Provider refused the hook" },
            error: new Error("Provider refused the hook"),
        },
        {
            name: "a multiline result",
            response: {
                type: "multiline",
                result: [
                    ["char", "First"],
                    ["char", "Second"],
                ],
            },
            error: undefined,
        },
    ] satisfies { name: string; response: requestDataResponse; error: Error | undefined }[])(
        "rejects $name and releases the request's pin",
        async ({ response, error }) => {
            const pending = deferred<requestDataResponse>();
            io.request.mockReturnValueOnce(pending.promise);
            const { pin, release } = observePin();
            const run = m.runner.runInputHook(hook, input());
            expect(pin).toHaveBeenCalledExactlyOnceWith(ref);
            expect(release).not.toHaveBeenCalled();
            const rejected = expect(run).rejects.toThrow(error);
            pending.resolve(response);
            await rejected;
            expect(release).toHaveBeenCalledTimes(1);
        },
    );

    it("cancels a returned stream before rejecting and releasing its pin", async () => {
        const cancelled = deferred<void>();
        const cancel = vi.fn(() => cancelled.promise);
        io.request.mockResolvedValueOnce({
            type: "streaming",
            result: new ReadableStream<StreamResponseChunk>({ cancel }),
        });
        const { release } = observePin();
        const rejected = expect(m.runner.runInputHook(hook, input())).rejects.toThrow();
        try {
            // The already-resolved request resumes before this microtask; cancellation stays pending.
            await Promise.resolve();
            expect(cancel).toHaveBeenCalledTimes(1);
            expect(release).not.toHaveBeenCalled();
        } finally {
            cancelled.resolve();
            await rejected;
        }
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("passes the signal and surfaces an abort even if the request returns success, releasing its pin", async () => {
        const pending = deferred<requestDataResponse>();
        io.request.mockReturnValueOnce(pending.promise);
        const controller = new AbortController();
        const { pin, release } = observePin();
        const run = m.runner.runInputHook(hook, { ...input(), signal: controller.signal });
        expect(pin).toHaveBeenCalledExactlyOnceWith(ref);
        expect(io.request.mock.calls[0][2]).toBe(controller.signal);
        expect(release).not.toHaveBeenCalled();

        const rejected = expect(run).rejects.toThrow();
        controller.abort(new DOMException("Stopped the input hook", "AbortError"));
        expect(release).not.toHaveBeenCalled();
        pending.resolve({ type: "success", result: "Late reply" });
        await rejected;
        expect(controller.signal.aborted).toBe(true);
        expect(release).toHaveBeenCalledTimes(1);
    });
});

describe("input hook history from a window", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    async function historicalHook(
        rows: Message[] = [{ chatId: "earlier", role: "user", data: "Before the door." }, ...structuredClone(messages)],
        start = 1,
        end = 2,
    ) {
        const client = await import("../storage/resourceClient");
        const { settings } = await import("../storage/settingsViews.svelte");
        const epoch = "11111111-2222-4333-8444-555555555555";
        const revision = `${epoch}:1:2`;
        const full = { ...JSON.parse(JSON.stringify(m.chat.findChat(ref))), message: rows };
        settings.memoryTranslateMedia.translatorHistoryMaxTokens = 100;
        m.chat.seedChats([{ characterId: ref.chaId, id: ref.chatId, revision: `${epoch}:1:1` }], []);
        const page = (from: number, to: number, rev = revision, data = rows) => ({
            epoch,
            items: [],
            chatWindows: [
                {
                    characterId: ref.chaId,
                    id: ref.chatId,
                    revision: rev,
                    data: { ...full, message: data.slice(from, to) },
                    trashedAt: null,
                    totalMessages: data.length,
                    startIndex: from,
                    hasOlder: from > 0,
                    hasNewer: to < data.length,
                    omittedMeta: ["memos" as const],
                    memoCount: 0,
                    oocCount: 0,
                },
            ],
        });
        const read = vi.spyOn(client, "readRefs").mockResolvedValueOnce(page(start, end, `${epoch}:1:2`));
        expect(await m.chat.loadChatWindow(ref, { startIndex: start, limit: end - start })).toBe(true);
        read.mockReset().mockResolvedValue(page(0, rows.length));
        const held = JSON.parse(JSON.stringify(m.chat.findChat(ref)!.message));
        const window = JSON.parse(JSON.stringify(m.chat.chatWindow(ref)));
        const unchanged = () => {
            expect(m.chat.findChat(ref)!.message).toEqual(held);
            expect(m.chat.chatWindow(ref)).toEqual(window);
        };
        return { read, page, full, epoch, revision, unchanged };
    }

    it.each(["draft", "btw"] as const)(
        "reads detached tail rows for %s history and holds the pin through the reply",
        async (type) => {
            const h = await historicalHook();
            const gate = deferred<void>();
            h.read.mockImplementationOnce(async () => {
                await gate.promise;
                return h.page(0, 3);
            });
            const response = deferred<requestDataResponse>();
            const { pin, release } = observePin();
            const started = deferred<void>();
            io.request.mockImplementationOnce(() => {
                started.resolve();
                return response.promise;
            });
            const run = m.runner.runInputHook(
                { ...hook, type, prompt: "{{slot::history::3}}Input: {{slot::content}}" },
                input(),
            );
            expect(pin).toHaveBeenCalledWith(ref);
            expect(release).not.toHaveBeenCalled();
            expect(io.count).not.toHaveBeenCalled();
            expect(io.request).not.toHaveBeenCalled();
            gate.resolve();
            await Promise.race([
                started.promise,
                run.then(() => {
                    throw new Error("Hook ended before requesting a reply");
                }),
            ]);
            expect(io.request.mock.calls[0][0].formated).toEqual([
                {
                    role: "user",
                    content:
                        "user: Before the door.\n\n---\n\nuser: The door opens.\n\n---\n\nchar: Someone enters.\n\n---\n\nInput: Original text",
                },
            ]);
            expect(h.read).toHaveBeenCalledTimes(1);
            expect(h.read.mock.calls[0][1]?.chatWindows).toEqual([
                expect.objectContaining({ characterId: ref.chaId, id: ref.chatId, beforeIndex: undefined }),
            ]);
            h.unchanged();
            expect(release).not.toHaveBeenCalled();
            response.resolve({ type: "success", result: "History reply" });
            expect(await run).toBe("History reply");
            expect(release).toHaveBeenCalledTimes(1);
        },
    );

    it.each(["enough eligible rows", "allBefore barrier", "index zero"])(
        "uses held history without a read at %s",
        async (reason) => {
            const rows: Message[] = [
                { chatId: "old", role: "user", data: "Outside" },
                { chatId: "barrier", role: "char", data: "Before", disabled: "allBefore" },
                ...structuredClone(messages),
                { chatId: "disabled", role: "char", data: "Disabled", disabled: true },
                { chatId: "comment", role: "user", data: "Comment", isComment: true },
            ];
            const start = reason === "index zero" ? 0 : reason === "allBefore barrier" ? 1 : 2;
            const h = await historicalHook(rows, start, rows.length);
            await m.runner.runInputHook(
                { ...hook, prompt: `{{slot::history::${reason === "enough eligible rows" ? 2 : 9}}}` },
                input(),
            );
            expect(io.request.mock.calls[0][0].formated).toEqual([
                { role: "user", content: "user: The door opens.\n\n---\n\nchar: Someone enters.\n\n---\n\n" },
            ]);
            expect(h.read).not.toHaveBeenCalled();
            h.unchanged();
        },
    );

    it("restarts paged history at a changed revision and skips comments and disabled rows up to allBefore", async () => {
        const rows: Message[] = [
            { chatId: "old", role: "user", data: "Must not appear" },
            { chatId: "barrier", role: "char", data: "Barrier", disabled: "allBefore" },
            ...structuredClone(messages),
            { chatId: "disabled", role: "char", data: "Disabled", disabled: true },
            { chatId: "comment", role: "user", data: "Comment", isComment: true },
        ];
        // Two held physical rows contribute no eligible history.
        const h = await historicalHook(rows, 4, 6);
        const changed = rows.map((row) => (row.chatId === "last" ? { ...row, data: "Revised ending" } : row));
        h.read
            .mockReset()
            .mockResolvedValueOnce(h.page(3, 6))
            .mockResolvedValueOnce(h.page(1, 3, `${h.epoch}:1:3`, changed))
            .mockResolvedValueOnce(h.page(3, 6, `${h.epoch}:1:3`, changed))
            .mockResolvedValueOnce(h.page(1, 3, `${h.epoch}:1:3`, changed));
        await m.runner.runInputHook({ ...hook, prompt: "{{slot::history::5}}" }, input());
        expect(io.request.mock.calls[0][0].formated).toEqual([
            { role: "user", content: "user: The door opens.\n\n---\n\nchar: Revised ending\n\n---\n\n" },
        ]);
        expect(h.read.mock.calls.map(([, options]) => options?.chatWindows?.[0]?.beforeIndex)).toEqual([
            undefined,
            3,
            undefined,
            3,
        ]);
        expect(h.read.mock.calls.every(([, options]) => !options?.chats?.length)).toBe(true);
        h.unchanged();
    });

    it.each(["local work", "unavailable reads", "moving revisions"])(
        "falls back to complete history for %s",
        async (reason) => {
            const h = await historicalHook();
            if (reason === "local work") m.chat.setChatMeta(ref, { note: "unsaved" });
            let pages = 0;
            h.read.mockImplementation(async (_refs, options) => {
                if (options?.chats?.length)
                    return {
                        epoch: h.epoch,
                        items: [],
                        chats: [
                            {
                                characterId: ref.chaId,
                                id: ref.chatId,
                                revision: h.revision,
                                data: h.full,
                                trashedAt: null,
                            },
                        ],
                    };
                if (reason === "unavailable reads") throw new Error("offline");
                pages++;
                return h.page(
                    options?.chatWindows?.[0]?.beforeIndex === undefined ? 2 : 1,
                    options?.chatWindows?.[0]?.beforeIndex === undefined ? 3 : 2,
                    `${h.epoch}:1:${pages}`,
                );
            });
            const fullLoad = vi.spyOn(m.chat, "ensureFullChatLoaded");
            const run = m.runner.runInputHook({ ...hook, prompt: "{{slot::history::3}}" }, input());
            if (reason === "local work") {
                await expect(run).rejects.toThrow();
                expect(fullLoad).toHaveBeenCalledWith(ref);
                expect(io.request).not.toHaveBeenCalled();
                expect(h.read.mock.calls.some(([, options]) => options?.chats?.length)).toBe(true);
                h.unchanged();
                return;
            }
            await run;
            expect(io.request.mock.calls[0][0].formated).toEqual([
                {
                    role: "user",
                    content:
                        "user: Before the door.\n\n---\n\nuser: The door opens.\n\n---\n\nchar: Someone enters.\n\n---\n\n",
                },
            ]);
            expect(h.read.mock.calls.some(([, options]) => options?.chats?.length)).toBe(true);
            expect(m.chat.chatWindow(ref)).toBeUndefined();
        },
    );

    it.each(["abort", "owner replacement"] as const)(
        "does not build history after %s during a detached read",
        async (change) => {
            const h = await historicalHook();
            const gate = deferred<void>();
            h.read.mockImplementationOnce(async () => {
                await gate.promise;
                return h.page(0, 3);
            });
            const controller = new AbortController();
            const { release } = observePin();
            const run = m.runner.runInputHook(
                { ...hook, prompt: "{{slot::history::3}}" },
                { ...input(), signal: controller.signal },
            );
            expect(io.count).not.toHaveBeenCalled();
            expect(release).not.toHaveBeenCalled();
            const rejected = expect(run).rejects.toThrow();
            if (change === "abort") controller.abort(new Error("Hook stopped"));
            else seed();
            gate.resolve();
            await rejected;
            expect(io.count).not.toHaveBeenCalled();
            expect(io.request).not.toHaveBeenCalled();
            expect(release).toHaveBeenCalledTimes(1);
        },
    );
});
