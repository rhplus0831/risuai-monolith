// @vitest-environment happy-dom
import { observeMessagePositions } from "src/ts/storage/tests/observeMessagePositions";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, MessageTranslation } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { pluginFixture } from "../plugins/tests/pluginsMock";
import { warmModules } from "../storage/tests/mutationStoresHarness";

// The tab side of the stored translation: `requestStoredTranslation` against a real chat module and
// settings records, with the transport (`authFetch`) and the save barrier (`flushResources`)
// scripted per case. The row never shows the answer itself: the request stays pending until the
// held message holds the stored translation the chat's refresh brings (`hydrateChat` here),
// bounded; every failure alerts once and clears pending.

const hoisted = vi.hoisted(() => ({
    auth: {
        fetch: null as
            null | ((path: string, init: RequestInit, options?: { beforeDispatch?: () => void }) => Promise<Response>),
    },
    flush: { run: null as null | (() => Promise<{ discarded: string[]; refused: string[] }>) },
    alerts: { error: vi.fn(), normal: vi.fn(), confirm: vi.fn() },
}));

vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init = {}, options) => hoisted.auth.fetch!(path, init, options),
    }),
);
vi.mock("../storage/resourceSync.svelte", async () =>
    (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        flushResources: () => hoisted.flush.run!(),
    }),
);
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: hoisted.alerts.error,
        alertNormal: hoisted.alerts.normal,
        alertConfirm: hoisted.alerts.confirm,
    }),
);
vi.mock("../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../globalApi.svelte", async () => (await import("../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../plugins/plugins.svelte", async () =>
    (await import("../plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

import { language } from "src/lang";

const EPOCH = "00000000-0000-0000-0000-000000000000";
const rev = (n: number) => `${EPOCH}:1:${n}`;
const ref = { chaId: "c", chatId: "k" };

const tr = (text: string, source: string, extra: Partial<MessageTranslation> = {}): MessageTranslation => ({
    text,
    sourceHash: translationSourceHash(source),
    targetLanguage: "ko",
    translatedAt: 1,
    ...extra,
});

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

type FetchCall = { path: string; init: RequestInit; options?: { beforeDispatch?: () => void } };

/** Boots the records and the chat module with character `c`, chat `k` (messages a "A", b "B"), selected. */
async function boot(options: { translation?: MessageTranslation; persona?: boolean } = {}) {
    vi.resetModules();
    const { installFlatDatabase } = await import("../storage/tests/installFlatDatabase");
    const selection = await import("../storage/selection.svelte");
    const chat = await import("../storage/chatStore.svelte");
    const characterStore = await import("../storage/characterStore.svelte");
    const client = await import("../storage/resourceClient");
    const views = await import("../storage/settingsViews.svelte");
    installFlatDatabase({
        characters: [{ chaId: "c", type: "character", name: "C", firstMessage: "Hello", chatPage: 0 }],
        botPresets: [{ id: "p1", name: "P1" }],
        modelPresets: [{ id: "m1", name: "M1" }],
        personas:
            options.persona === false
                ? []
                : [
                      { id: "u1", name: "U1" },
                      { id: "u2", name: "U2" },
                  ],
        translatorType: "llm",
        translator: "ko",
        llmTranslationTarget: "message",
    });
    selection.selectPreset("p1");
    selection.selectModelPreset("m1");
    if (options.persona !== false) {
        selection.selectPersona("u1");
    }
    const data = {
        id: "k",
        name: "K",
        note: "",
        localLore: [],
        message: [
            {
                role: "char",
                data: "A",
                chatId: "a",
                ...(options.translation ? { translation: options.translation } : {}),
            },
            { role: "user", data: "B", chatId: "b" },
        ],
    } as unknown as Chat;
    const listed = [{ characterId: "c", id: "k", revision: rev(1), trashedAt: null, data }];
    const orders = [{ characterId: "c", revision: rev(1), ids: ["k"] }];
    chat.seedChats(listed, orders);
    chat.assembleChats(characterStore.characterList() as never, listed, orders);
    selection.selectCharacter("c");
    chat.selectChat("c", "k");
    client.setResourceEpoch("e1");
    const mismatches: string[] = [];
    client.setEpochMismatchListener((epoch) => {
        mismatches.push(epoch);
    });
    const stored = await import("./storedTranslation.svelte");
    const runs = await import("./translationRuns.svelte");
    const sync = await import("../storage/resourceSync.svelte");
    const held = (id = "a") => chat.findChat(ref)!.message.find((message) => message.chatId === id);
    /** The server's copy after the runner stored `translation` on message `id` (the chat's refresh). */
    const hydrate = (id: string, translation: MessageTranslation | undefined, revision = 2) =>
        chat.hydrateChat({
            characterId: "c",
            id: "k",
            revision: rev(revision),
            data: JSON.parse(
                JSON.stringify({
                    ...data,
                    message: chat
                        .findChat(ref)!
                        .message.map((message) =>
                            message.chatId === id ? { ...message, translation } : { ...message },
                        ),
                }),
            ) as Chat,
        });
    return { chat, stored, runs, sync, selection, settings: views.settings, held, hydrate, mismatches };
}

const fetchCalls: FetchCall[] = [];

/** Scripts the transport: every call records itself and answers with `answer(call)`. */
function answerWith(answer: (call: FetchCall, index: number) => Promise<Response>) {
    hoisted.auth.fetch = (path, init, options) => {
        const call = { path, init, options };
        fetchCalls.push(call);
        return answer(call, fetchCalls.length - 1);
    };
}

beforeAll(
    () =>
        warmModules(() =>
            Promise.all([
                import("../storage/tests/installFlatDatabase"),
                import("../storage/selection.svelte"),
                import("../storage/chatStore.svelte"),
                import("../storage/characterStore.svelte"),
                import("../storage/resourceClient"),
                import("../storage/settingsViews.svelte"),
                import("./storedTranslation.svelte"),
                import("../storage/resourceSync.svelte"),
            ]),
        ),
    60_000,
);

beforeEach(() => {
    fetchCalls.length = 0;
    hoisted.alerts.error.mockReset();
    hoisted.alerts.normal.mockReset();
    hoisted.alerts.confirm.mockReset().mockResolvedValue(false);
    hoisted.flush.run = async () => ({ discarded: [], refused: [] });
    hoisted.auth.fetch = async () => {
        throw new Error("no transport scripted");
    };
});

afterEach(() => {
    vi.useRealTimers();
});

describe("heldMessage", () => {
    it("shares the position index and returns the current row after insertion, replacement and removal", async () => {
        const { chat, stored } = await boot();
        const measurePositions = await observeMessagePositions();
        const before = measurePositions();
        expect(stored.heldMessage(ref, "a")).toMatchObject({ chatId: "a", data: "A" });
        expect(stored.heldMessage(ref, "b")).toMatchObject({ chatId: "b", data: "B" });
        expect(measurePositions().builds).toBe(before.builds + 1);

        chat.appendMessage(ref, { role: "user", chatId: "x", data: "Inserted" }, { anchor: { start: true } });
        const inserted = measurePositions();
        expect(stored.heldMessage(ref, "a")).toMatchObject({ chatId: "a", data: "A" });
        expect(chat.messagePositionOf(ref, "a")).toBe(1);
        expect(measurePositions().builds).toBe(inserted.builds + 1);

        chat.replaceMessage(ref, { role: "char", chatId: "a", data: "Replacement" });
        const replaced = measurePositions();
        expect(stored.heldMessage(ref, "a")).toMatchObject({ chatId: "a", data: "Replacement" });
        expect(measurePositions().builds).toBe(replaced.builds + 1);

        chat.removeMessagesUnasked(ref, ["a"]);
        const removed = measurePositions();
        expect(stored.heldMessage(ref, "a")).toBeUndefined();
        expect(stored.heldMessage(ref, "b")).toMatchObject({ chatId: "b", data: "B" });
        expect(measurePositions().builds).toBe(removed.builds + 1);
    });
});

describe("requestStoredTranslation: before the request", () => {
    it.each(["before starting", "before dispatch"] as const)(
        "refuses stored translation %s when a required plugin is withheld and keeps the saved translation readable",
        async (stage) => {
            const translation = tr("Saved translation", "A");
            const { stored, settings, held } = await boot({ translation });
            const { setPluginOffHere } = await import("../plugins/devicePlugins");
            const name = "translation-notes";
            settings.plugins = [pluginFixture(name, { neededForAuxRequests: true })];
            const flush = vi.fn(async () => ({ discarded: [], refused: [] }));
            hoisted.flush.run = flush;
            const dispatched = vi.fn();
            answerWith(async ({ options }) => {
                if (stage === "before dispatch") await setPluginOffHere(name, true);
                options?.beforeDispatch?.();
                dispatched();
                return json(500, { error: "Request reached the server" });
            });
            try {
                if (stage === "before starting") await setPluginOffHere(name, true);
                const work = stored.requestStoredTranslation(ref, "a", { force: true });
                if (stage === "before starting") expect.soft(stored.isStoredTranslationPending(ref, "a")).toBe(false);
                await expect(work).resolves.toBe(false);

                expect.soft(dispatched).not.toHaveBeenCalled();
                expect(fetchCalls).toHaveLength(stage === "before starting" ? 0 : 1);
                expect(flush).toHaveBeenCalledTimes(stage === "before starting" ? 0 : 1);
                expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(
                    language.devicePlugins.auxRequestRefused(name, 1),
                );
                expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
                expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
                expect(stored.freshTranslation(held()!)).toEqual(translation);
            } finally {
                await setPluginOffHere(name, false);
                localStorage.removeItem("risu-plugins-off-here");
            }
        },
    );

    it("stops with translationNoContext when the chat has no complete display context, saving and sending nothing", async () => {
        const { stored } = await boot({ persona: false });
        const flush = vi.fn(async () => ({ discarded: [], refused: [] }));
        hoisted.flush.run = flush;
        await expect(stored.requestStoredTranslation(ref, "a", { force: false })).resolves.toBe(false);
        expect(hoisted.alerts.error).toHaveBeenCalledTimes(1);
        expect(hoisted.alerts.error).toHaveBeenCalledWith(language.translationNoContext);
        expect(flush).not.toHaveBeenCalled();
        expect(fetchCalls).toEqual([]);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
    });

    it("does nothing for a message the chat does not hold", async () => {
        const { stored } = await boot();
        await expect(stored.requestStoredTranslation(ref, "zz", { force: false })).resolves.toBe(false);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        expect(fetchCalls).toEqual([]);
    });

    it("saves every pending change first: a blocked save alerts chatGenerating, a failed one its message, a discard of this chat or a text changed meanwhile translationSourceChanged, a still-refused draft of this chat or its order refusedDraft, a display id changed meanwhile the binding mismatch; nothing is sent", async () => {
        const { stored, sync, chat, selection } = await boot();
        const run = async (flush: () => Promise<{ discarded: string[]; refused: string[] }>) => {
            hoisted.alerts.error.mockReset();
            hoisted.flush.run = flush;
            const result = await stored.requestStoredTranslation(ref, "a", { force: false });
            expect(result).toBe(false);
            expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
            expect(hoisted.alerts.error).toHaveBeenCalledTimes(1);
            const alert = hoisted.alerts.error.mock.calls[0][0] as string;
            // Only the failed save is a failure the row keeps; the rest are refusals.
            expect(stored.storedTranslationStatus(ref, "a"), alert).toEqual(
                alert.startsWith(`${language.translationFailed}:`) ? { kind: "failed", force: false } : null,
            );
            return alert;
        };
        expect(
            await run(async () => {
                throw new sync.GenerationBlockedError();
            }),
        ).toBe(language.chatGenerating);
        expect(
            await run(async () => {
                throw new Error("disk full");
            }),
        ).toBe(`${language.translationFailed}: disk full`);
        expect(await run(async () => ({ discarded: ["chats/c/k"], refused: [] }))).toBe(
            language.translationSourceChanged,
        );
        // The chat edited while the save ran (an unrelated discard does not matter by itself).
        expect(
            await run(async () => {
                chat.setMessageText(ref, "a", "A edited");
                return { discarded: ["chats/c/other"], refused: [] };
            }),
        ).toBe(language.translationSourceChanged);
        chat.setMessageText(ref, "a", "A");
        // A draft an earlier save left refused (the chat's, or its character's chat order) is held
        // only in this tab: the server would translate its older copy. An unrelated refusal does
        // not matter by itself.
        expect(await run(async () => ({ discarded: [], refused: ["chats/c/k"] }))).toBe(
            language.serverJob.refusedDraft,
        );
        expect(await run(async () => ({ discarded: [], refused: ["chats/c"] }))).toBe(language.serverJob.refusedDraft);
        expect(
            await run(async () => {
                chat.setMessageText(ref, "a", "A edited");
                return { discarded: [], refused: ["chats/c/other", "chats/d"] };
            }),
        ).toBe(language.translationSourceChanged);
        chat.setMessageText(ref, "a", "A");
        expect(
            await run(async () => {
                selection.selectPersona("u2");
                return { discarded: [], refused: [] };
            }),
        ).toBe(language.chatBinding.mismatch);
        expect(fetchCalls).toEqual([]);
    });
});

describe("requestStoredTranslation: the request and the wait", () => {
    it("POSTs the ids the chat displays with and the epoch header, joins a second call, and stays pending after the answer until the held message holds that translation", async () => {
        // The wait polls the held message every 100 ms against a 15 s Date.now deadline: both faked.
        vi.useFakeTimers();
        const { stored, held, hydrate } = await boot();
        const answer = deferred<Response>();
        answerWith(() => answer.promise);
        const T = tr("ㄱ", "A", { presetId: "tp", translatedAt: 77 });

        const first = stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        expect(stored.requestStoredTranslation(ref, "a", { force: true })).toBe(first);
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
        const [call] = fetchCalls;
        expect(call.path).toBe("/api/translate/message");
        expect(call.init.method).toBe("POST");
        const headers = new Headers(call.init.headers);
        expect(headers.get("content-type")).toBe("application/json");
        expect(headers.get("x-resource-epoch")).toBe("e1");
        expect(JSON.parse(call.init.body as string)).toEqual({
            characterId: "c",
            chatId: "k",
            messageId: "a",
            presetId: "p1",
            modelPresetId: "m1",
            personaId: "u1",
            force: false,
        });

        let settled: boolean | null = null;
        void first.then((value) => {
            settled = value;
        });
        answer.resolve(json(200, { outcome: "applied", translation: T }));
        await vi.advanceTimersByTimeAsync(250);
        // The answer alone shows nothing: the held message is still bare and the request pending.
        expect(settled).toBeNull();
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        expect(held()!.translation).toBeUndefined();

        // The refresh lands: the next poll sees it.
        expect(hydrate("a", T)).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        expect(settled).toBe(true);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(stored.freshTranslation(held()!)).toEqual(T);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        expect(fetchCalls).toHaveLength(1);
    });

    it("ends the wait when the text changes instead, or after 15 s, without an alert", async () => {
        vi.useFakeTimers();
        const { stored, chat, held } = await boot();
        answerWith(async (call) => {
            const body = JSON.parse(call.init.body as string) as { messageId: string };
            const source = held(body.messageId)!.data;
            return json(200, { outcome: "applied", translation: tr("t", source) });
        });

        let settledA: boolean | null = null;
        void stored.requestStoredTranslation(ref, "a", { force: false }).then((value) => {
            settledA = value;
        });
        await vi.advanceTimersByTimeAsync(1000);
        expect(settledA).toBeNull();
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        chat.setMessageText(ref, "a", "A again");
        await vi.advanceTimersByTimeAsync(200);
        expect(settledA).toBe(true);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);

        let settledB: boolean | null = null;
        void stored.requestStoredTranslation(ref, "b", { force: false }).then((value) => {
            settledB = value;
        });
        await vi.advanceTimersByTimeAsync(14_000);
        expect(settledB).toBeNull();
        await vi.advanceTimersByTimeAsync(1_500);
        expect(settledB).toBe(true);
        expect(stored.isStoredTranslationPending(ref, "b")).toBe(false);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("resolves at once on `fresh` when the held message already holds the translation", async () => {
        const T = tr("ㄱ", "A");
        const { stored } = await boot({ translation: T });
        answerWith(async () => json(200, { outcome: "fresh", translation: T }));
        await expect(stored.requestStoredTranslation(ref, "a", { force: false })).resolves.toBe(true);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("bounds the whole exchange at 21 minutes including authentication and skips dispatch after the deadline", async () => {
        vi.useFakeTimers();
        const { stored } = await boot();
        let beforeDispatch: (() => void) | undefined;
        answerWith((call) => {
            beforeDispatch = call.options?.beforeDispatch;
            return new Promise<Response>(() => {});
        });
        const request = stored.requestStoredTranslation(ref, "a", { force: false });
        await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        expect(beforeDispatch).toBeDefined();
        expect(() => beforeDispatch!()).not.toThrow();
        await vi.advanceTimersByTimeAsync(61 * 1000);
        await expect(request).resolves.toBe(false);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(hoisted.alerts.error).toHaveBeenCalledTimes(1);
        expect(hoisted.alerts.error).toHaveBeenCalledWith(`${language.translationFailed}: No answer in time`);
        expect(() => beforeDispatch!()).toThrow(/No answer in time/);
    });
});

describe("stored translation admission", () => {
    const requestedIds = () => fetchCalls.map(({ init }) => JSON.parse(init.body as string).messageId);
    const ignored = () => json(200, { outcome: "ignored", translation: null });

    it("shares two slots across manual requests and follows, releasing in FIFO order after the body but before refresh", async () => {
        vi.useFakeTimers();
        const { stored, hydrate } = await boot();
        const body = deferred<unknown>();
        const second = deferred<Response>();
        const third = deferred<Response>();
        const fourth = deferred<Response>();
        const follow = { report: vi.fn() };
        const response = json(200, {});
        vi.spyOn(response, "json").mockReturnValue(body.promise);
        const responses = [Promise.resolve(response), second.promise, third.promise, fourth.promise];
        answerWith((_, index) => responses[index] ?? Promise.resolve(ignored()));
        const a = stored.requestStoredTranslation(ref, "a", { force: true });
        const b = stored.requestStoredTranslation(ref, "b", { force: false });
        await vi.advanceTimersByTimeAsync(0);
        stored.followStoredTranslations(ref, ["c", "d", "e"], follow);
        const c = stored.requestStoredTranslation(ref, "c", { force: false });
        expect(stored.requestStoredTranslation(ref, "c", { force: true })).toBe(c);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedIds()).toEqual(["a", "b"]);
        expect(stored.isStoredTranslationPending(ref, "e")).toBe(true);

        const translation = tr("ㄱ", "A");
        body.resolve({ outcome: "applied", translation });
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedIds()).toEqual(["a", "b", "c"]);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        second.reject(new Error("closed"));
        await expect(b).resolves.toBe(false);
        expect(requestedIds()).toEqual(["a", "b", "c", "d"]);
        fourth.resolve(ignored());
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedIds()).toEqual(["a", "b", "c", "d", "e"]);
        third.resolve(ignored());
        await expect(c).resolves.toBe(false);
        expect(hydrate("a", translation)).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        await expect(a).resolves.toBe(true);
        expect(follow.report).not.toHaveBeenCalled();
        expect(stored.isStoredTranslationPending(ref, "e")).toBe(false);
    });

    it("rechecks the saved source and display ids after waiting behind hand-offs", async () => {
        vi.useFakeTimers();
        const { stored, chat, selection } = await boot();
        const gate = deferred<void>();
        answerWith(async () => {
            await gate.promise;
            return ignored();
        });
        stored.followStoredTranslations(ref, ["first", "second"], { report: vi.fn() });
        const a = stored.requestStoredTranslation(ref, "a", { force: true });
        const b = stored.requestStoredTranslation(ref, "b", { force: false });
        await vi.advanceTimersByTimeAsync(0);
        chat.setMessageText(ref, "a", "Changed while waiting");
        selection.selectPersona("u2");
        gate.resolve();
        await expect(Promise.all([a, b])).resolves.toEqual([false, false]);
        expect(requestedIds()).toEqual(["first", "second"]);
        expect(hoisted.alerts.error.mock.calls).toEqual([
            [language.translationSourceChanged],
            [language.chatBinding.mismatch],
        ]);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(stored.isStoredTranslationPending(ref, "b")).toBe(false);
    });

    it("does not force a queued replacement over a hand edit received in the meantime", async () => {
        vi.useFakeTimers();
        const { stored, hydrate } = await boot({ translation: tr("first edit", "A", { edited: true }) });
        const gate = deferred<void>();
        answerWith(async () => {
            await gate.promise;
            return ignored();
        });
        stored.followStoredTranslations(ref, ["first", "second"], { report: vi.fn() });
        const work = stored.requestStoredTranslation(ref, "a", { force: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(hydrate("a", tr("second edit", "A", { edited: true }))).toBe(true);
        gate.resolve();
        await expect(work).resolves.toBe(false);
        expect(requestedIds()).toEqual(["first", "second"]);
        expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(language.translationEditPreserved);
    });

    it("expires queued work within the exchange deadline without sending it, leaving both slots available", async () => {
        vi.useFakeTimers();
        const { stored } = await boot();
        const follow = { report: vi.fn() };
        answerWith(() => new Promise<Response>(() => {}));
        stored.followStoredTranslations(ref, ["a", "b", "c", "d", "e"], follow);
        await vi.advanceTimersByTimeAsync(21 * 60 * 1000);
        expect(requestedIds()).toEqual(["a", "b"]);
        expect(fetchCalls.every(({ init }) => init.signal?.aborted)).toBe(true);
        expect(follow.report).toHaveBeenCalledTimes(5);
        expect(stored.isStoredTranslationPending(ref, "e")).toBe(false);
        answerWith(async () => ignored());
        stored.followStoredTranslations(ref, ["d", "e"], follow);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedIds()).toEqual(["a", "b", "d", "e"]);
        expect(stored.isStoredTranslationPending(ref, "d")).toBe(false);
    });
});

describe("requestStoredTranslation: the answers", () => {
    it("maps 412 to the epoch handler without an alert, 409 to its strings, other failures to translationFailed with the server's text or the status, validates a 200, treats `ignored` as a source change, and clears pending every time", async () => {
        const { stored, mismatches } = await boot();
        // `failed`: a failure of the translation itself, which the row keeps (refusals are not kept).
        const cases: { answer: () => Promise<Response>; alert: string | null; failed?: true }[] = [
            { answer: async () => json(412, { error: "EpochMismatch", epoch: "e2" }), alert: null },
            { answer: async () => json(409, { error: "generating" }), alert: language.chatGenerating },
            {
                answer: async () => json(409, { error: "chatBindingMismatch", problems: [] }),
                alert: language.chatBinding.mismatch,
            },
            {
                answer: async () => json(502, { error: "The provider refused" }),
                alert: `${language.translationFailed}: The provider refused`,
                failed: true,
            },
            {
                answer: async () => new Response("<html>bad gateway</html>", { status: 500 }),
                alert: `${language.translationFailed}: HTTP 500`,
                failed: true,
            },
            { answer: async () => json(404, {}), alert: `${language.translationFailed}: HTTP 404`, failed: true },
            {
                answer: async () => json(200, { outcome: "done", translation: tr("x", "A") }),
                alert: `${language.translationFailed}: an unexpected answer`,
                failed: true,
            },
            {
                answer: async () => json(200, { outcome: "applied", translation: { text: "x" } }),
                alert: `${language.translationFailed}: an unexpected answer`,
                failed: true,
            },
            {
                answer: async () => new Response("not json", { status: 200 }),
                alert: `${language.translationFailed}: an unexpected answer`,
                failed: true,
            },
            {
                answer: async () => json(200, { outcome: "ignored", translation: null }),
                alert: language.translationSourceChanged,
            },
            {
                answer: async () => {
                    throw new Error("socket closed");
                },
                alert: `${language.translationFailed}: socket closed`,
                failed: true,
            },
            {
                answer: async () => json(409, { error: "characterVersionGone", versionId: "v1" }),
                alert: language.characterVersions.gone,
            },
        ];
        for (const [index, entry] of cases.entries()) {
            hoisted.alerts.error.mockReset();
            answerWith(entry.answer);
            await expect(stored.requestStoredTranslation(ref, "a", { force: true }), `case ${index}`).resolves.toBe(
                false,
            );
            expect(stored.isStoredTranslationPending(ref, "a"), `case ${index}`).toBe(false);
            expect(stored.storedTranslationStatus(ref, "a"), `case ${index}`).toEqual(
                entry.failed ? { kind: "failed", force: true } : null,
            );
            if (entry.alert === null) {
                expect(hoisted.alerts.error, `case ${index}`).not.toHaveBeenCalled();
            } else {
                expect(hoisted.alerts.error, `case ${index}`).toHaveBeenCalledTimes(1);
                expect(hoisted.alerts.error, `case ${index}`).toHaveBeenCalledWith(entry.alert);
            }
        }
        expect(mismatches).toEqual(["e2"]);
        // No automatic retry anywhere.
        expect(fetchCalls).toHaveLength(cases.length);
    });
});

describe("following a server hand-off", () => {
    const follow = () => ({ report: vi.fn<(message: string) => void>() });

    it("posts an unforced request per id at once, without the save barrier or the stability checks, and holds the row pending until the translation arrives; `ignored` and a missing context say nothing", async () => {
        // The sync poll (100 ms) and its 15 s Date.now deadline run on fake time.
        vi.useFakeTimers();
        const { stored, held, hydrate } = await boot();
        const flush = vi.fn(async () => ({ discarded: [], refused: [] }));
        hoisted.flush.run = flush;
        const answers = new Map<string, ReturnType<typeof deferred<Response>>>();
        answerWith(async (call) => {
            const body = JSON.parse(call.init.body as string) as { messageId: string };
            const entry = deferred<Response>();
            answers.set(body.messageId, entry);
            return entry.promise;
        });
        const reporter = follow();
        stored.followStoredTranslations(ref, ["a", "b"], reporter);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        expect(stored.isStoredTranslationPending(ref, "b")).toBe(true);
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(2));
        expect(flush).not.toHaveBeenCalled();
        expect(fetchCalls.map((call) => JSON.parse(call.init.body as string))).toEqual([
            {
                characterId: "c",
                chatId: "k",
                messageId: "a",
                presetId: "p1",
                modelPresetId: "m1",
                personaId: "u1",
                force: false,
                follow: true,
            },
            {
                characterId: "c",
                chatId: "k",
                messageId: "b",
                presetId: "p1",
                modelPresetId: "m1",
                personaId: "u1",
                force: false,
                follow: true,
            },
        ]);

        // The run's write lands through the chat refresh: pending until then, then shown.
        const T = tr("ㄱ", "A", { translatedAt: 5 });
        answers.get("a")!.resolve(json(200, { outcome: "applied", translation: T }));
        await vi.advanceTimersByTimeAsync(150);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        expect(hydrate("a", T)).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(stored.freshTranslation(held("a")!)).toEqual(T);
        // The user edited the text meanwhile: the run's `ignored` is not a failure to report.
        answers.get("b")!.resolve(json(200, { outcome: "ignored", translation: null }));
        await vi.waitFor(() => expect(stored.isStoredTranslationPending(ref, "b")).toBe(false));
        expect(reporter.report).not.toHaveBeenCalled();
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        expect(fetchCalls).toHaveLength(2);

        // No complete display context: nothing sent, nothing said.
        const { stored: bare } = await boot({ persona: false });
        answerWith(async () => json(200, { outcome: "fresh", translation: T }));
        bare.followStoredTranslations(ref, ["a"], reporter);
        await vi.advanceTimersByTimeAsync(50);
        expect(bare.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(fetchCalls).toHaveLength(2);

        // A text edited in the tab (not saved) stops a manual request; a follow still asks (the server
        // translates its own copy) and takes the run's `ignored` quietly.
        const edited = await boot();
        edited.chat.setMessageText(ref, "a", "A edited in the tab");
        answerWith(async () => json(200, { outcome: "ignored", translation: null }));
        edited.stored.followStoredTranslations(ref, ["a"], reporter);
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(3));
        expect(flush).not.toHaveBeenCalled();
        expect(JSON.parse(fetchCalls[2].init.body as string)).toMatchObject({ messageId: "a", force: false });
        await vi.waitFor(() => expect(edited.stored.isStoredTranslationPending(ref, "a")).toBe(false));
        expect(reporter.report).not.toHaveBeenCalled();
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("reports a failure through the follow (never the alert store directly): a refusal, a failed request, a bad answer; a manual request still alerts", async () => {
        const { stored } = await boot();
        const cases: { answer: () => Promise<Response>; report: string; failed?: true }[] = [
            { answer: async () => json(409, { error: "generating" }), report: language.chatGenerating },
            {
                answer: async () => json(409, { error: "chatBindingMismatch" }),
                report: language.chatBinding.mismatch,
            },
            {
                answer: async () => json(502, { error: "The provider refused" }),
                report: `${language.translationFailed}: The provider refused`,
                failed: true,
            },
            {
                answer: async () => json(200, { outcome: "done", translation: null }),
                report: `${language.translationFailed}: an unexpected answer`,
                failed: true,
            },
            {
                answer: async () => {
                    throw new Error("socket closed");
                },
                report: `${language.translationFailed}: socket closed`,
                failed: true,
            },
            {
                answer: async () => json(409, { error: "staleEditedTranslation" }),
                report: language.translationEditStale,
            },
        ];
        for (const [index, entry] of cases.entries()) {
            const reporter = follow();
            answerWith(entry.answer);
            await expect(
                stored.requestStoredTranslation(ref, "a", { force: false, follow: reporter }),
                `case ${index}`,
            ).resolves.toBe(false);
            expect(reporter.report.mock.calls, `case ${index}`).toEqual([[entry.report]]);
            expect(stored.isStoredTranslationPending(ref, "a"), `case ${index}`).toBe(false);
            expect(stored.storedTranslationStatus(ref, "a"), `case ${index}`).toEqual(
                entry.failed ? { kind: "failed", force: false } : null,
            );
        }
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        // The 412 handler is shared and silent either way.
        answerWith(async () => json(412, { error: "EpochMismatch", epoch: "e9" }));
        const reporter = follow();
        await expect(stored.requestStoredTranslation(ref, "a", { force: false, follow: reporter })).resolves.toBe(
            false,
        );
        expect(reporter.report).not.toHaveBeenCalled();
        // A manual request keeps alerting.
        answerWith(async () => json(502, { error: "The provider refused" }));
        await expect(stored.requestStoredTranslation(ref, "a", { force: true })).resolves.toBe(false);
        expect(hoisted.alerts.error).toHaveBeenCalledWith(`${language.translationFailed}: The provider refused`);
    });

    it("a hand-off that arrives while a request for the message runs follows again once it settles (the row pending throughout), reporting through the newer follow; a plain second call does not", async () => {
        vi.useFakeTimers();
        const { stored, held, hydrate } = await boot();
        const answers: ReturnType<typeof deferred<Response>>[] = [];
        answerWith(async () => {
            const entry = deferred<Response>();
            answers.push(entry);
            return entry.promise;
        });
        const first = follow();
        const second = follow();
        const running = stored.requestStoredTranslation(ref, "a", { force: false, follow: first });
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
        // A Continue's hand-off arrives: the running request may have joined the older text's run.
        stored.followStoredTranslations(ref, ["a"], second);
        await vi.advanceTimersByTimeAsync(20);
        expect(fetchCalls).toHaveLength(1);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);

        // The first settles (the old run's write was ignored): another request follows at once.
        answers[0].resolve(json(200, { outcome: "ignored", translation: null }));
        await expect(running).resolves.toBe(false);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(2));
        expect(JSON.parse(fetchCalls[1].init.body as string)).toMatchObject({ messageId: "a", force: false });
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        // Its failure is the newer follow's to report.
        answers[1].resolve(json(502, { error: "The provider refused" }));
        await vi.waitFor(() => expect(stored.isStoredTranslationPending(ref, "a")).toBe(false));
        expect(first.report).not.toHaveBeenCalled();
        expect(second.report.mock.calls).toEqual([[`${language.translationFailed}: The provider refused`]]);
        expect(fetchCalls).toHaveLength(2);

        // The follow-again is consumed: a third request starts from nothing, and a plain second call
        // (the toggle) while it runs joins it without arranging another.
        const third = follow();
        stored.followStoredTranslations(ref, ["a"], third);
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(3));
        const joined = stored.requestStoredTranslation(ref, "a", { force: false });
        const T = tr("ㄱ", "A", { translatedAt: 9 });
        answers[2].resolve(json(200, { outcome: "applied", translation: T }));
        hydrate("a", T);
        await expect(joined).resolves.toBe(true);
        await vi.advanceTimersByTimeAsync(50);
        expect(fetchCalls).toHaveLength(3);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(stored.freshTranslation(held("a")!)).toEqual(T);
        expect(third.report).not.toHaveBeenCalled();
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });
});

describe("the request's phase and its failure", () => {
    const requestedIds = () => fetchCalls.map(({ init }) => JSON.parse(init.body as string).messageId);
    const ignored = () => json(200, { outcome: "ignored", translation: null });
    const failed = (force: boolean) => ({ kind: "failed", force });

    it("is waiting through the save and the queue for a slot, running from the POST's dispatch until the held translation arrives; a follow runs from its start", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const { stored, hydrate } = await boot();
        const answers = new Map<string, Deferred<Response>>();
        answerWith(async ({ init, options }) => {
            options?.beforeDispatch?.();
            const entry = deferred<Response>();
            answers.set(JSON.parse(init.body as string).messageId, entry);
            return entry.promise;
        });
        const save = deferred<{ discarded: string[]; refused: string[] }>();
        hoisted.flush.run = () => save.promise;

        // Two hand-offs take both of the tab's slots; the server already runs them.
        stored.followStoredTranslations(ref, ["first", "second"], { report: vi.fn() });
        expect(stored.storedTranslationStatus(ref, "first")).toEqual({ kind: "running", startedAt: 10_000 });
        const work = stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        await vi.advanceTimersByTimeAsync(1_000);
        save.resolve({ discarded: [], refused: [] });
        await vi.advanceTimersByTimeAsync(1_000);
        // Saved, and queued behind the hand-offs.
        expect(requestedIds()).toEqual(["first", "second"]);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });

        answers.get("first")!.resolve(ignored());
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedIds()).toEqual(["first", "second", "a"]);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 12_000 });
        expect(stored.storedTranslationStatus(ref, "first")).toBeNull();

        // The answer alone does not end it: it runs until the held message holds the translation.
        const T = tr("ㄱ", "A", { translatedAt: 3 });
        answers.get("a")!.resolve(json(200, { outcome: "applied", translation: T }));
        await vi.advanceTimersByTimeAsync(250);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 12_000 });
        expect(hydrate("a", T)).toBe(true);
        await vi.advanceTimersByTimeAsync(100);
        await expect(work).resolves.toBe(true);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
        answers.get("second")!.resolve(ignored());
        await vi.advanceTimersByTimeAsync(0);
        expect(stored.storedTranslationStatus(ref, "second")).toBeNull();
    });

    it("keeps running, from the same start, when a hand-off follows again after the request settles", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(5_000);
        const { stored } = await boot();
        const answers: Deferred<Response>[] = [];
        answerWith(async ({ options }) => {
            options?.beforeDispatch?.();
            const entry = deferred<Response>();
            answers.push(entry);
            return entry.promise;
        });
        const running = stored.requestStoredTranslation(ref, "a", { force: false });
        await vi.advanceTimersByTimeAsync(0);
        expect(answers).toHaveLength(1);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 5_000 });
        await vi.advanceTimersByTimeAsync(4_000);
        stored.followStoredTranslations(ref, ["a"], { report: vi.fn() });
        answers[0].resolve(ignored());
        await expect(running).resolves.toBe(false);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 5_000 });
        await vi.advanceTimersByTimeAsync(0);
        expect(answers).toHaveLength(2);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 5_000 });
        answers[1].resolve(ignored());
        await vi.waitFor(() => expect(stored.storedTranslationStatus(ref, "a")).toBeNull());
    });

    it("keeps a failed translation for the row while it applies: hidden while pending and after an edit of the text, shown again for the same text, cleared by a new request or a dismiss", async () => {
        const held = tr("ㄱ", "A", { translatedAt: 5 });
        const { stored, chat } = await boot({ translation: held });
        answerWith(async () => json(503, { error: "Busy" }));
        await expect(stored.requestStoredTranslation(ref, "a", { force: true })).resolves.toBe(false);
        expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(`${language.translationFailed}: Busy`);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual(failed(true));
        expect(stored.storedTranslationStatus(ref, "b")).toBeNull();

        chat.setMessageText(ref, "a", "A edited");
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
        chat.setMessageText(ref, "a", "A");
        expect(stored.storedTranslationStatus(ref, "a")).toEqual(failed(true));

        stored.dismissStoredTranslationFailure(ref, "a");
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();

        // Fails again, then a new request takes its place: pending, and the failure gone after it.
        await stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.storedTranslationStatus(ref, "a")).toEqual(failed(false));
        const answer = deferred<Response>();
        answerWith(() => answer.promise);
        const next = stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        answer.resolve(ignored());
        await expect(next).resolves.toBe(false);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
    });

    it("hides a failure once another translation of the message arrives", async () => {
        const { stored, hydrate } = await boot({ translation: tr("ㄱ", "A", { translatedAt: 5 }) });
        answerWith(async () => {
            throw new Error("socket closed");
        });
        const reporter = { report: vi.fn() };
        await expect(stored.requestStoredTranslation(ref, "a", { force: false, follow: reporter })).resolves.toBe(
            false,
        );
        expect(reporter.report).toHaveBeenCalledExactlyOnceWith(`${language.translationFailed}: socket closed`);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual(failed(false));
        expect(hydrate("a", tr("ㄴ", "A", { translatedAt: 6 }))).toBe(true);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
    });

    it("keeps the force a consent added, and nothing for a declined question", async () => {
        const { stored } = await boot({ translation: tr("Hand edited", "Old source", { edited: true }) });
        hoisted.alerts.confirm.mockResolvedValue(true);
        answerWith(async () => json(504, {}));
        await expect(stored.requestStoredTranslation(ref, "a", { force: false })).resolves.toBe(false);
        expect(JSON.parse(fetchCalls[0].init.body as string).force).toBe(true);
        expect(stored.storedTranslationStatus(ref, "a")).toEqual(failed(true));

        // The server finds a stale hand edit and the user declines to replace it: a refusal.
        hoisted.alerts.confirm.mockResolvedValue(false);
        answerWith(async () => json(409, { error: "staleEditedTranslation" }));
        const { stored: fresh } = await boot();
        await expect(fresh.requestStoredTranslation(ref, "a", { force: false })).resolves.toBe(false);
        expect(hoisted.alerts.confirm).toHaveBeenLastCalledWith(language.translationReplaceEdited);
        expect(fresh.storedTranslationStatus(ref, "a")).toBeNull();
    });
});

// The server's runs from the feed (`translationRuns.svelte.ts`, fed here as frames) and the row's Cancel.
describe("server runs from the feed and the row's cancel", () => {
    const running = (messageId: string, extra: Record<string, unknown> = {}) => ({
        state: "running",
        runId: `run-${messageId}`,
        characterId: "c",
        chatId: "k",
        messageId,
        startedAt: 1_000,
        at: 1_000,
        ...extra,
    });
    const ending = (messageId: string, outcome: string, runId = `run-${messageId}`) => ({
        state: "ended",
        runId,
        characterId: "c",
        chatId: "k",
        messageId,
        outcome,
    });
    const ignored = () => json(200, { outcome: "ignored", translation: null });
    const posts = () => fetchCalls.filter(({ init }) => init.method === "POST");
    const deletes = () => fetchCalls.filter(({ init }) => init.method === "DELETE");
    const requestedIds = () => posts().map(({ init }) => JSON.parse(init.body as string).messageId);
    /** POSTs dispatch and wait for the test; a DELETE answers `cancel()`. */
    function scripted(cancel: () => Promise<Response> = async () => json(200, { cancelled: true })) {
        const answers = new Map<string, Deferred<Response>>();
        answerWith(async ({ init, options }) => {
            if (init.method === "DELETE") return cancel();
            options?.beforeDispatch?.();
            const entry = deferred<Response>();
            answers.set(JSON.parse(init.body as string).messageId, entry);
            return entry.promise;
        });
        return answers;
    }

    it("shows the message's run over this tab's waiting request, over a failure, and with no request; the pending state stays this tab's", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(50_000);
        const { stored, runs } = await boot();
        // A run from elsewhere, three seconds old when its frame arrives.
        runs.noteTranslationFrame(running("a", { at: 4_000, part: { index: 2, total: 6 }, retry: 1 }));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({
            kind: "running",
            startedAt: 47_000,
            part: { index: 2, total: 6 },
            retry: 1,
        });
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        runs.noteTranslationFrame(ending("a", "applied"));
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();

        answerWith(async () => json(503, { error: "Busy" }));
        await stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "failed", force: false });
        runs.noteTranslationFrame(running("a", { runId: "second" }));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 50_000 });
        runs.noteTranslationFrame(ending("a", "applied", "second"));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "failed", force: false });

        const save = deferred<{ discarded: string[]; refused: string[] }>();
        hoisted.flush.run = () => save.promise;
        const work = stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        runs.noteTranslationFrame(running("a", { runId: "third" }));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "running", startedAt: 50_000 });
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        runs.noteTranslationFrame(ending("a", "applied", "third"));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        answerWith(async () => ignored());
        save.resolve({ discarded: [], refused: [] });
        await expect(work).resolves.toBe(false);
    });

    it("keeps a failed run it saw for the row without an alert, forced when the held translation is fresh; not an unseen run's, another end, a message it does not hold, or while this tab requests it", async () => {
        const { stored, runs, hydrate } = await boot();
        runs.noteTranslationFrame(running("a"));
        runs.noteTranslationFrame(ending("a", "failed"));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "failed", force: false });
        stored.dismissStoredTranslationFailure(ref, "a");
        // A retry of a message holding a fresh translation must be forced, else it answers `fresh`.
        expect(hydrate("a", tr("ㄱ", "A", { translatedAt: 5 }))).toBe(true);
        runs.noteTranslationFrame(running("a"));
        runs.noteTranslationFrame(ending("a", "failed"));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "failed", force: true });
        // The failure is the held translation's: another one arriving hides it.
        expect(hydrate("a", tr("ㄴ", "A", { translatedAt: 6 }), 3)).toBe(true);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();

        runs.noteTranslationFrame(ending("a", "failed", "never-seen"));
        for (const outcome of ["applied", "ignored", "cancelled"]) {
            runs.noteTranslationFrame(running("a"));
            runs.noteTranslationFrame(ending("a", outcome));
        }
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
        runs.noteTranslationFrame(running("zz"));
        runs.noteTranslationFrame(ending("zz", "failed"));
        expect(stored.storedTranslationStatus(ref, "zz")).toBeNull();

        // This tab's own request reports its own failure.
        const save = deferred<{ discarded: string[]; refused: string[] }>();
        hoisted.flush.run = () => save.promise;
        answerWith(async () => ignored());
        const work = stored.requestStoredTranslation(ref, "b", { force: false });
        runs.noteTranslationFrame(running("b"));
        runs.noteTranslationFrame(ending("b", "failed"));
        expect(stored.storedTranslationStatus(ref, "b")).toEqual({ kind: "waiting" });
        save.resolve({ discarded: [], refused: [] });
        await work;
        expect(stored.storedTranslationStatus(ref, "b")).toBeNull();
        expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(language.translationSourceChanged);
    });

    it("keeps this tab's own failure when the feed tells the same run's end later: a consent's force is not lost", async () => {
        const { stored, runs } = await boot({ translation: tr("Hand edited", "Old source", { edited: true }) });
        hoisted.alerts.confirm.mockResolvedValue(true);
        answerWith(async () => {
            runs.noteTranslationFrame(running("a"));
            return json(504, {});
        });
        await expect(stored.requestStoredTranslation(ref, "a", { force: false })).resolves.toBe(false);
        // The held hand edit is stale, so the end alone would say that a retry needs no force.
        runs.noteTranslationFrame(ending("a", "failed"));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "failed", force: true });
    });

    it("asks the server to cancel a hand-off whose follow is still queued, also when the feed shows no run", async () => {
        const { stored } = await boot();
        const answers = scripted();
        stored.followStoredTranslations(ref, ["first", "second", "a"], { report: vi.fn() });
        await vi.waitFor(() => expect(answers.size).toBe(2));
        await stored.cancelStoredTranslation(ref, "a");
        expect(deletes().map(({ path }) => path)).toEqual(["/api/translate/message/c/k/a"]);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
        answers.get("first")!.resolve(ignored());
        answers.get("second")!.resolve(ignored());
        await vi.waitFor(() => expect(stored.isStoredTranslationPending(ref, "second")).toBe(false));
        expect(requestedIds()).toEqual(["first", "second"]);
    });

    it("withdraws a request that is saving: it settles at once and says nothing, its save goes on and never dispatches, and a new request starts meanwhile", async () => {
        const { stored } = await boot();
        const answers = scripted();
        const save = deferred<{ discarded: string[]; refused: string[] }>();
        hoisted.flush.run = () => save.promise;
        const withdrawn = stored.requestStoredTranslation(ref, "a", { force: false });
        await stored.cancelStoredTranslation(ref, "a");
        await expect(withdrawn).resolves.toBe(false);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();

        const next = stored.requestStoredTranslation(ref, "a", { force: false });
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        save.resolve({ discarded: [], refused: [] });
        await vi.waitFor(() => expect(answers.size).toBe(1));
        answers.get("a")!.resolve(ignored());
        await expect(next).resolves.toBe(false);
        expect(fetchCalls).toHaveLength(1);
        expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(language.translationSourceChanged);

        // A save that fails after the withdrawal neither alerts nor leaves a failure.
        hoisted.alerts.error.mockReset();
        const failing = deferred<{ discarded: string[]; refused: string[] }>();
        hoisted.flush.run = () => failing.promise;
        const again = stored.requestStoredTranslation(ref, "a", { force: false });
        await stored.cancelStoredTranslation(ref, "a");
        await expect(again).resolves.toBe(false);
        failing.reject(new Error("disk full"));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
        expect(fetchCalls).toHaveLength(1);
    });

    it("withdraws a request queued for a slot: it leaves the queue and never dispatches when a slot frees", async () => {
        const { stored } = await boot();
        const answers = scripted();
        stored.followStoredTranslations(ref, ["first", "second"], { report: vi.fn() });
        const queued = stored.requestStoredTranslation(ref, "a", { force: false });
        const behind = stored.requestStoredTranslation(ref, "b", { force: false });
        await vi.waitFor(() => expect(requestedIds()).toEqual(["first", "second"]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        await stored.cancelStoredTranslation(ref, "a");
        await expect(queued).resolves.toBe(false);
        expect(deletes()).toEqual([]);
        answers.get("first")!.resolve(ignored());
        await vi.waitFor(() => expect(requestedIds()).toEqual(["first", "second", "b"]));
        answers.get("second")!.resolve(ignored());
        answers.get("b")!.resolve(ignored());
        await behind;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(requestedIds()).toEqual(["first", "second", "b"]);

        // Withdrawn while its slot's request authenticates: the request is never sent once that ends.
        hoisted.alerts.error.mockReset();
        const auth = deferred<void>();
        const sent = vi.fn();
        answerWith(async ({ options }) => {
            await auth.promise;
            options?.beforeDispatch?.();
            sent();
            return ignored();
        });
        const authenticating = stored.requestStoredTranslation(ref, "a", { force: false });
        await vi.waitFor(() => expect(fetchCalls).toHaveLength(4));
        await stored.cancelStoredTranslation(ref, "a");
        await expect(authenticating).resolves.toBe(false);
        auth.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(sent).not.toHaveBeenCalled();
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("withdraws a request whose question is open, before the save and after a stale-edit answer; a yes afterwards sends nothing", async () => {
        const { stored } = await boot({ translation: tr("Hand edited", "Old source", { edited: true }) });
        const answers = scripted();
        const question = deferred<boolean>();
        hoisted.alerts.confirm.mockImplementationOnce(() => question.promise);
        const flush = vi.fn(async () => ({ discarded: [], refused: [] }));
        hoisted.flush.run = flush;
        const asked = stored.requestStoredTranslation(ref, "a", { force: false });
        await vi.waitFor(() => expect(hoisted.alerts.confirm).toHaveBeenCalledTimes(1));
        expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        await stored.cancelStoredTranslation(ref, "a");
        await expect(asked).resolves.toBe(false);
        question.resolve(true);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(flush).not.toHaveBeenCalled();
        expect(fetchCalls).toEqual([]);

        // The server finds the stale hand edit after the run: the question makes the request undispatched again.
        const { stored: fresh } = await boot();
        const staleAnswers = scripted();
        const second = deferred<boolean>();
        hoisted.alerts.confirm.mockImplementationOnce(() => second.promise);
        const after = fresh.requestStoredTranslation(ref, "a", { force: false });
        await vi.waitFor(() => expect(staleAnswers.size).toBe(1));
        staleAnswers.get("a")!.resolve(json(409, { error: "staleEditedTranslation" }));
        await vi.waitFor(() => expect(hoisted.alerts.confirm).toHaveBeenCalledTimes(2));
        expect(fresh.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
        await fresh.cancelStoredTranslation(ref, "a");
        await expect(after).resolves.toBe(false);
        second.resolve(true);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(fresh.isStoredTranslationPending(ref, "a")).toBe(false);
        expect(fresh.storedTranslationStatus(ref, "a")).toBeNull();
        expect(posts()).toHaveLength(1);
        expect(deletes()).toEqual([]);
        expect(answers.size).toBe(0);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it("asks the server to cancel a dispatched request: its 409 cancelled settles without an alert, a failure or a sound, and the follow-again is dropped; a follow's too", async () => {
        const { stored, settings } = await boot();
        settings.memoryTranslateMedia.playMessageOnTranslateEnd = true;
        const sound = vi.fn();
        vi.stubGlobal(
            "Audio",
            class {
                constructor() {
                    sound();
                }
                play() {
                    return Promise.resolve();
                }
            },
        );
        try {
            const answers = scripted();
            const work = stored.requestStoredTranslation(ref, "a", { force: false });
            await vi.waitFor(() => expect(answers.size).toBe(1));
            const reporter = { report: vi.fn() };
            stored.followStoredTranslations(ref, ["a"], reporter);
            await stored.cancelStoredTranslation(ref, "a");
            expect(deletes()).toHaveLength(1);
            expect(deletes()[0].path).toBe("/api/translate/message/c/k/a");
            expect(deletes()[0].init).toMatchObject({ method: "DELETE", cache: "no-store" });
            expect(new Headers(deletes()[0].init.headers).get("x-resource-epoch")).toBe("e1");
            // Running until its POST settles.
            expect(stored.storedTranslationStatus(ref, "a")).toMatchObject({ kind: "running" });
            answers.get("a")!.resolve(json(409, { error: "cancelled" }));
            await expect(work).resolves.toBe(false);
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
            expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
            expect(posts()).toHaveLength(1);

            // A follow whose run another tab cancelled.
            stored.followStoredTranslations(ref, ["b"], reporter);
            await vi.waitFor(() => expect(answers.size).toBe(2));
            answers.get("b")!.resolve(json(409, { error: "cancelled" }));
            await vi.waitFor(() => expect(stored.isStoredTranslationPending(ref, "b")).toBe(false));
            expect(stored.storedTranslationStatus(ref, "b")).toBeNull();
            expect(reporter.report).not.toHaveBeenCalled();
            expect(hoisted.alerts.error).not.toHaveBeenCalled();
            expect(sound).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("asks the server for a run only the feed shows; cancelled: false changes nothing, a failed cancel alerts, a 412 goes to the restore handling, and nothing is sent without a run", async () => {
        const { stored, runs, mismatches } = await boot();
        let cancel = async (): Promise<Response> => json(200, { cancelled: false });
        const answers = scripted(() => cancel());
        runs.noteTranslationFrame(running("a"));
        await stored.cancelStoredTranslation(ref, "a");
        expect(deletes()).toHaveLength(1);
        expect(stored.storedTranslationStatus(ref, "a")).toMatchObject({ kind: "running" });
        expect(hoisted.alerts.error).not.toHaveBeenCalled();

        cancel = async () => {
            throw new Error("offline");
        };
        await stored.cancelStoredTranslation(ref, "a");
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(language.translationStatus.cancelFailed("offline"));
        cancel = async () => json(429, { error: "Too many requests" });
        await stored.cancelStoredTranslation(ref, "a");
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(
            language.translationStatus.cancelFailed("Too many requests"),
        );
        cancel = async () => json(412, { error: "EpochMismatch", epoch: "e2" });
        await stored.cancelStoredTranslation(ref, "a");
        expect(mismatches).toEqual(["e2"]);
        expect(hoisted.alerts.error).toHaveBeenCalledTimes(2);
        runs.noteTranslationFrame(ending("a", "applied"));
        await stored.cancelStoredTranslation(ref, "a");
        expect(deletes()).toHaveLength(4);

        // A dispatched request whose run had already ended goes on to its own answer.
        hoisted.alerts.error.mockReset();
        cancel = async () => json(200, { cancelled: false });
        const work = stored.requestStoredTranslation(ref, "a", { force: false });
        await vi.waitFor(() => expect(answers.size).toBe(1));
        await stored.cancelStoredTranslation(ref, "a");
        expect(deletes()).toHaveLength(5);
        expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
        answers.get("a")!.resolve(ignored());
        await expect(work).resolves.toBe(false);
        expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(language.translationSourceChanged);
    });

    it("a cancelled end on the feed withdraws a follow that has not dispatched and drops a follow-again, and leaves this tab's own queued request", async () => {
        const { stored, runs } = await boot();
        const answers = scripted();
        const reporter = { report: vi.fn() };
        stored.followStoredTranslations(ref, ["first", "second"], reporter);
        await vi.waitFor(() => expect(requestedIds()).toEqual(["first", "second"]));
        // Queued behind them: a follow of a hand-off, then this tab's own request.
        const follow = stored.requestStoredTranslation(ref, "a", { force: false, follow: reporter });
        const own = stored.requestStoredTranslation(ref, "b", { force: false });
        await new Promise((resolve) => setTimeout(resolve, 0));
        // A newer hand-off of a message whose request has dispatched waits to follow again.
        stored.followStoredTranslations(ref, ["first"], reporter);

        runs.noteTranslationFrame(ending("a", "cancelled"));
        runs.noteTranslationFrame(ending("b", "cancelled"));
        runs.noteTranslationFrame(ending("first", "cancelled"));
        await expect(follow).resolves.toBe(false);
        expect(stored.isStoredTranslationPending(ref, "b")).toBe(true);
        answers.get("first")!.resolve(json(409, { error: "cancelled" }));
        await vi.waitFor(() => expect(requestedIds()).toEqual(["first", "second", "b"]));
        answers.get("second")!.resolve(ignored());
        answers.get("b")!.resolve(ignored());
        await own;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(requestedIds()).toEqual(["first", "second", "b"]);
        expect(stored.isStoredTranslationPending(ref, "first")).toBe(false);
        expect(reporter.report).not.toHaveBeenCalled();
    });
});

describe("the read helpers and the row choices", () => {
    it("freshTranslation is the whole record while its hash matches, an empty text included, else null", async () => {
        const T = tr("", "A", { presetId: "tp" });
        const { stored, held, chat } = await boot({ translation: T });
        expect(stored.freshTranslation(held()!)).toEqual(T);
        expect(stored.heldMessage(ref, "a")).toBe(held());
        expect(stored.heldMessage(ref, "zz")).toBeUndefined();
        expect(stored.freshTranslation({ data: "A", translation: { text: "x" } })).toBeNull();
        expect(stored.freshTranslation({ data: "A" })).toBeNull();
        chat.setMessageText(ref, "a", "A2");
        expect(stored.freshTranslation(held()!)).toBeNull();
    });

    it("keeps an explicit show/hide choice per chat and message, null when none was made", async () => {
        const { stored } = await boot();
        expect(stored.storedTranslationChoice(ref, "a")).toBeNull();
        stored.setStoredTranslationChoice(ref, "a", true);
        expect(stored.storedTranslationChoice(ref, "a")).toBe(true);
        expect(stored.storedTranslationChoice(ref, "b")).toBeNull();
        expect(stored.storedTranslationChoice({ chaId: "c", chatId: "other" }, "a")).toBeNull();
        stored.setStoredTranslationChoice(ref, "a", false);
        expect(stored.storedTranslationChoice(ref, "a")).toBe(false);
    });

    it("usesStoredTranslation is the LLM translator on `message`", async () => {
        const { stored, settings } = await boot();
        expect(stored.usesStoredTranslation()).toBe(true);
        settings.memoryTranslateMedia.llmTranslationTarget = "rendered";
        expect(stored.usesStoredTranslation()).toBe(false);
        settings.memoryTranslateMedia.llmTranslationTarget = "message";
        settings.memoryTranslateMedia.translatorType = "google";
        expect(stored.usesStoredTranslation()).toBe(false);
    });
});

describe("the stored translation edit session", () => {
    it("opens on a fresh translation only, with the chat, the message, the source hash, and a detached copy of the translation", async () => {
        const T = tr("ㄱ", "A", { presetId: "tp" });
        const { stored, held } = await boot({ translation: T });
        const edit = stored.beginStoredTranslationEdit(ref, "a");
        expect(edit).toEqual({ ref: { chaId: "c", chatId: "k" }, messageId: "a", sourceHash: T.sourceHash, base: T });
        expect(edit!.base).not.toBe(held()!.translation);
        expect(stored.beginStoredTranslationEdit(ref, "b")).toBeNull();
        expect(stored.beginStoredTranslationEdit(ref, "zz")).toBeNull();
    });

    it("writes the edit with the base's presetId and targetLanguage, the captured hash, a new translatedAt, and `edited: true`", async () => {
        const T = tr("ㄱ", "A", { presetId: "tp", translatedAt: 5 });
        const { stored, held, chat } = await boot({ translation: T });
        const edit = stored.beginStoredTranslationEdit(ref, "a")!;
        const before = Date.now();
        expect(stored.saveStoredTranslationEdit(edit, "ㄴ")).toBe(true);
        const written = held()!.translation as MessageTranslation;
        expect(written).toMatchObject({
            text: "ㄴ",
            sourceHash: T.sourceHash,
            presetId: "tp",
            targetLanguage: "ko",
            edited: true,
        });
        expect(written.translatedAt).toBeGreaterThanOrEqual(before);
        expect(stored.freshTranslation(held()!)).toEqual(written);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();

        // A base without a presetId writes none.
        chat.setMessageTranslation(ref, "a", tr("ㄴ", "A"));
        const bare = stored.beginStoredTranslationEdit(ref, "a")!;
        expect(stored.saveStoredTranslationEdit(bare, "ㄷ")).toBe(true);
        expect(Object.hasOwn(held()!.translation as object, "presetId")).toBe(false);
    });

    it("refuses and alerts when the text changed since the editor opened, when the message is gone, or when a generation locks it, leaving the held translation alone", async () => {
        const T = tr("ㄱ", "A");
        const { stored, held, chat } = await boot({ translation: T });
        const edit = stored.beginStoredTranslationEdit(ref, "a")!;

        chat.setMessageText(ref, "a", "A edited");
        expect(stored.saveStoredTranslationEdit(edit, "ㄴ")).toBe(false);
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(language.translationEditStale);
        expect(held()!.translation).toEqual(T);
        chat.setMessageText(ref, "a", "A");

        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "A", seq: 0 });
        expect(stored.saveStoredTranslationEdit(edit, "ㄴ")).toBe(false);
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(language.chatGenerating);
        expect(held()!.translation).toEqual(T);

        const other = stored.beginStoredTranslationEdit(ref, "b");
        expect(other).toBeNull();
        chat.removeMessages(ref, ["b"]);
        const gone = { ...edit, messageId: "b" };
        expect(stored.saveStoredTranslationEdit(gone, "x")).toBe(false);
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(language.translationEditStale);
        expect(hoisted.alerts.error).toHaveBeenCalledTimes(3);
    });
});

describe("manual translation ownership", () => {
    it("passes the editor's observed translation and refuses an older concurrent editor", async () => {
        const base = tr("Initial", "A");
        const { stored, chat, held } = await boot({ translation: base });
        const first = stored.beginStoredTranslationEdit(ref, "a")!;
        const second = stored.beginStoredTranslationEdit(ref, "a")!;
        expect(stored.saveStoredTranslationEdit(first, "First saved edit")).toBe(true);
        const work = chat.takeChatWork(new Set());
        expect(work.groups[0].ops).toEqual([
            expect.objectContaining({ op: "setTranslation", expectTranslation: base }),
        ]);
        expect(stored.saveStoredTranslationEdit(second, "Stale editor text")).toBe(false);
        expect(held()!.translation!.text).toBe("First saved edit");
        expect(hoisted.alerts.error).toHaveBeenLastCalledWith(language.translationEditStale);
    });

    it("asks before replacing a locally known stale hand edit, cancels on decline and sends force on consent", async () => {
        const edited = tr("Hand edited", "Old source", { edited: true });
        const { stored, held } = await boot({ translation: edited });
        expect(await stored.requestStoredTranslation(ref, "a", { force: false })).toBe(false);
        expect(fetchCalls).toEqual([]);
        expect(held()!.translation).toEqual(edited);
        expect(hoisted.alerts.confirm).toHaveBeenCalledWith(language.translationReplaceEdited);
        hoisted.alerts.confirm.mockResolvedValue(true);
        answerWith(async () => json(200, { outcome: "ignored", translation: null }));
        await stored.requestStoredTranslation(ref, "a", { force: false });
        expect(JSON.parse(fetchCalls[0].init.body as string).force).toBe(true);
    });

    it.each([false, true])(
        "waits for consent before retrying a server-discovered stale hand edit (confirmed %s)",
        async (confirmed) => {
            vi.useFakeTimers();
            const { stored, hydrate } = await boot();
            const decision = deferred<boolean>();
            hoisted.alerts.confirm.mockReturnValue(decision.promise);
            answerWith(async (_call, index) => {
                if (index === 0) return json(409, { error: "staleEditedTranslation" });
                const translation = tr("Replacement", "A");
                hydrate("a", translation);
                return json(200, { outcome: "applied", translation });
            });
            const forces = () => fetchCalls.map((call) => JSON.parse(call.init.body as string).force);
            const request = stored.requestStoredTranslation(ref, "a", { force: false });
            try {
                await vi.advanceTimersByTimeAsync(0);
                expect(hoisted.alerts.confirm).toHaveBeenCalledExactlyOnceWith(language.translationReplaceEdited);
                expect(stored.isStoredTranslationPending(ref, "a")).toBe(true);
                expect(forces()).toEqual([false]);
                decision.resolve(confirmed);
                expect(await request).toBe(confirmed);
                expect(hoisted.alerts.confirm).toHaveBeenCalledTimes(1);
                expect(forces()).toEqual(confirmed ? [false, true] : [false]);
                expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
            } finally {
                decision.resolve(false);
                await request;
            }
        },
    );

    it.each([
        { arrival: "keeps a hand edit of the current text", edit: tr("My edit", "A", { edited: true }), kept: true },
        {
            arrival: "replaces the edit of an older text it asked about",
            edit: tr("Old edit", "Old source", { edited: true }),
            kept: false,
        },
    ])("$arrival that arrives while the question is open", async ({ edit, kept }) => {
        vi.useFakeTimers();
        const { stored, held, hydrate } = await boot();
        const decision = deferred<boolean>();
        hoisted.alerts.confirm.mockReturnValue(decision.promise);
        const replacement = tr("Replacement", "A");
        answerWith(async (_call, index) => {
            if (index === 0) {
                return json(409, { error: "staleEditedTranslation", edit: translationSourceHash("Old edit") });
            }
            hydrate("a", replacement, 3);
            return json(200, { outcome: "applied", translation: replacement });
        });
        const request = stored.requestStoredTranslation(ref, "a", { force: false });
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(hoisted.alerts.confirm).toHaveBeenCalledExactlyOnceWith(language.translationReplaceEdited);
            hydrate("a", edit);
            expect(held()!.translation).toEqual(edit);
            decision.resolve(true);
            expect(await request).toBe(!kept);
        } finally {
            decision.resolve(false);
            await request;
        }
        expect(fetchCalls.map((call) => JSON.parse(call.init.body as string).force)).toEqual(
            kept ? [false] : [false, true],
        );
        expect(hoisted.alerts.error.mock.calls).toEqual(kept ? [[language.translationEditPreserved]] : []);
        expect(held()!.translation).toEqual(kept ? edit : replacement);
    });
});

describe("a hand edit from elsewhere that this tab does not hold yet", () => {
    const edit = tr("Corrected on the phone", "A", { edited: true });
    const refusal = (text: string) => json(409, { error: "editedTranslation", edit: translationSourceHash(text) });
    const bodies = () =>
        fetchCalls.map((call) => {
            const { force, replaces } = JSON.parse(call.init.body as string);
            return { force, replaces };
        });

    it.each([true, false])("is replaced by a retranslation only after a question of its own (%s)", async (yes) => {
        vi.useFakeTimers();
        const { stored, held, hydrate } = await boot({ translation: tr("Machine", "A") });
        const decision = deferred<boolean>();
        hoisted.alerts.confirm.mockReturnValue(decision.promise);
        const replacement = tr("Replacement", "A");
        answerWith(async (_call, index) => {
            if (index === 0) return refusal(edit.text);
            hydrate("a", replacement, 3);
            return json(200, { outcome: "applied", translation: replacement });
        });
        const request = stored.requestStoredTranslation(ref, "a", { force: true });
        let result: boolean;
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(hoisted.alerts.confirm).toHaveBeenCalledExactlyOnceWith(language.translationReplaceEditedElsewhere);
            expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "waiting" });
            // The tab catches up while the question about the edit is open.
            hydrate("a", edit);
        } finally {
            decision.resolve(yes);
            result = await request;
        }
        expect(result).toBe(yes);
        expect(bodies()).toEqual(
            ["Machine", ...(yes ? [edit.text] : [])].map((text) => ({
                force: true,
                replaces: translationSourceHash(text),
            })),
        );
        expect(held()!.translation).toEqual(yes ? replacement : edit);
        expect(hoisted.alerts.error).not.toHaveBeenCalled();
    });

    it.each([
        { request: "a retranslation", source: "A", force: true },
        { request: "a translation of the changed text", source: "Old source", force: false },
    ])(
        "is replaced after a second yes while this tab still holds an older one: $request",
        async ({ source, force }) => {
            const older = tr("Corrected in this tab", source, { edited: true });
            const { stored, held, hydrate } = await boot({ translation: older });
            hoisted.alerts.confirm.mockResolvedValue(true);
            const replacement = tr("Replacement", "A", { translatedAt: 3 });
            answerWith(async (_call, index) => {
                if (index === 0) return refusal(edit.text);
                if (index === 1) return json(502, { error: "Provider unavailable" });
                hydrate("a", replacement, 3);
                return json(200, { outcome: "applied", translation: replacement });
            });

            expect(await stored.requestStoredTranslation(ref, "a", { force })).toBe(false);
            expect(hoisted.alerts.confirm).toHaveBeenLastCalledWith(language.translationReplaceEditedElsewhere);
            expect(hoisted.alerts.error.mock.calls).toEqual([[`${language.translationFailed}: Provider unavailable`]]);
            expect(stored.storedTranslationStatus(ref, "a")).toEqual({ kind: "failed", force: true });
            // Its Retry needs no further yes.
            hoisted.alerts.confirm.mockClear();
            expect(await stored.requestStoredTranslation(ref, "a", { force: true })).toBe(true);
            expect(hoisted.alerts.confirm).not.toHaveBeenCalled();
            expect(hoisted.alerts.error).toHaveBeenCalledTimes(1);
            expect(bodies()).toEqual(
                [older, edit, edit].map(({ text }) => ({ force: true, replaces: translationSourceHash(text) })),
            );
            expect(held()!.translation).toEqual(replacement);
        },
    );

    it("is asked about again when it was corrected once more during the question", async () => {
        const { stored } = await boot();
        hoisted.alerts.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        answerWith(async (_call, index) => refusal(index === 0 ? edit.text : "Corrected twice"));
        expect(await stored.requestStoredTranslation(ref, "a", { force: true })).toBe(false);
        expect(hoisted.alerts.confirm).toHaveBeenCalledTimes(2);
        expect(bodies()).toEqual([
            { force: true, replaces: null },
            { force: true, replaces: translationSourceHash(edit.text) },
        ]);
        expect(stored.storedTranslationStatus(ref, "a")).toBeNull();
    });
});

it("shows the deleted-version message for a translation 409 and clears pending without writing a translation", async () => {
    const { stored, chat } = await boot();
    answerWith(async () => json(409, { error: "characterVersionGone", versionId: "v1" }));
    expect(await stored.requestStoredTranslation(ref, "a", { force: true })).toBe(false);
    expect(hoisted.alerts.error).toHaveBeenCalledExactlyOnceWith(language.characterVersions.gone);
    expect(stored.isStoredTranslationPending(ref, "a")).toBe(false);
    expect(chat.findChat(ref)!.message[0].translation).toBeUndefined();
});
