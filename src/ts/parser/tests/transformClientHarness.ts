import type { RisuPlugin } from "../../../../shared/plugins";
import type { RecordKind } from "../../storage/records.svelte";
import { afterEach, beforeEach, vi } from "vitest";

// The client of the server script transform (`src/ts/parser/transformClient.ts`): context capture,
// batching and splitting, exactly-once settlement with one toast per batch, the two-call protocol
// with the tab's plugin handlers and its deadlines, the Re-render cache bypass, and the emotion
// effects. Everything the module talks to is mocked: the server is a function of the request
// (`state.handler`), the chat module a few maps. The module is imported once (its state is per
// document; the reload regressions import a fresh graph), so every test uses its own chat or
// message ids. Timers are fake: a batch goes out on the 16 ms timer (the animation frame is withheld
// unless a test runs it), and the deadlines are the real 28 s / 23 s.

export type Reply = { status?: number; body: unknown };
export type Handler = (path: string, body: any, signal?: AbortSignal) => Reply | Response | Promise<Reply | Response>;
type Language = (typeof import("src/lang"))["language"];

const key = (ref: { chaId: string; chatId: string }) => `${ref.chaId}/${ref.chatId}`;

/** A fresh state and its mock factories, created once by each part's hoisted callback. */
export function createTransformClientMocks() {
    const state = {
        current: null as { chaId: string; chatId: string } | null,
        chats: new Map<string, { message: { chatId: string }[]; bindedPersona?: string }>(),
        held: new Set<string>(),
        windowStarts: new Map<string, number>(),
        /** The chats with a change the server has not acknowledged (`chatHasUnackedWork`). */
        unacked: new Set<string>(),
        locked: new Set<string>(),
        preset: "preset-1" as string | undefined,
        modelPreset: "model-1" as string | undefined,
        persona: "persona-1" as string | undefined,
        /** The chats' bound persona, prompt preset, and model preset (`chatEntry`; every chat shares them). */
        bound: undefined as string | undefined,
        boundPreset: undefined as string | undefined,
        boundModel: undefined as string | undefined,
        /** The settings lists the display rule looks the bound ids up in (`trackedRecord`). */
        records: {
            presets: [{ id: "preset-1" }, { id: "preset-bound" }],
            modelPresets: [{ id: "model-1" }, { id: "model-bound" }],
            personas: [{ id: "persona-1" }, { id: "persona-bound" }],
        } as Record<string, { id: string }[]>,
        plugins: [] as RisuPlugin[],
        handler: null as unknown as Handler,
        calls: [] as { path: string; body: any; headers: Record<string, string>; signal: AbortSignal }[],
        hookContexts: [] as unknown[],
        toasts: [] as string[],
        epochs: [] as string[],
        hooks: { editdisplay: new Set<(text: string) => unknown>(), editprocess: new Set<(text: string) => unknown>() },
    };
    return {
        state,
        language: () => ({
            language: {
                serverTransformFailed: "Render failed",
                chatBinding: { mismatch: "binding changed" },
            } satisfies Pick<Language, "serverTransformFailed"> & {
                chatBinding: Pick<Language["chatBinding"], "mismatch">;
            },
        }),
        alert: async () =>
            (await import("src/ts/tests/alertMock")).createAlertMock({
                alertToast: (text: string) => state.toasts.push(text),
            }),
        generationJobs: async () =>
            (await import("src/ts/network/tests/generationJobsMock")).createGenerationJobsMock({
                generationClientId: () => "client-1",
            }),
        pluginContext: async (importOriginal: () => Promise<typeof import("../../plugins/apiV3/pluginContext")>) => ({
            ...(await importOriginal()),
            capturePluginContext: (ref: { chaId: string; chatId: string } | null) =>
                ref
                    ? {
                          chatRef: ref,
                          presetId: state.preset ?? "",
                          modelPresetId: state.modelPreset ?? "",
                          personaId: state.bound ?? state.persona ?? "",
                      }
                    : undefined,
            invokeHook: (hook: (text: string) => unknown, context: unknown, text: string) => {
                state.hookContexts.push(context);
                return hook(text);
            },
        }),
        pluginHooks: async (importOriginal: () => Promise<typeof import("../../plugins/pluginHooks")>) => {
            const actual = await importOriginal();
            return { ...actual, pluginHooks: { ...actual.pluginHooks, ...state.hooks } };
        },
        globalApi: async () => (await import("../../tests/globalApiMock")).createGlobalApiMock(),
        chatStore: async () => {
            const { lockSource } = await import("./transformReactive.svelte");
            return (await import("../../storage/tests/chatStoreMock")).createChatStoreMock({
                currentChatRef: () => state.current,
                // The list entry: the binding fields the display rule reads.
                chatEntry: (ref: { chaId: string; chatId: string }) =>
                    state.chats.has(key(ref))
                        ? {
                              bindedPersona: state.bound,
                              promptPresetId: state.boundPreset,
                              modelPresetId: state.boundModel,
                          }
                        : undefined,
                findChat: (ref: { chaId: string; chatId: string }) => state.chats.get(key(ref)),
                chatWindow: (ref: { chaId: string; chatId: string }) => ({
                    startIndex: state.windowStarts.get(key(ref)) ?? 0,
                }),
                heldChatRevision: (ref: { chaId: string; chatId: string }) =>
                    state.held.has(key(ref)) ? "rev-1" : null,
                chatHasUnackedWork: (ref: { chaId: string; chatId: string }) => state.unacked.has(key(ref)),
                isMessageLocked: (ref: { chaId: string; chatId: string } | null, messageId: string | undefined) => {
                    void lockSource.version;
                    return ref !== null && messageId !== undefined && state.locked.has(`${key(ref)}/${messageId}`);
                },
            });
        },
        stores: async () => {
            const { writable } = await import("svelte/store");
            return (await import("src/ts/tests/storesMock")).createStoresMock({ CharEmotion: writable({}) });
        },
        // The tab's selected prompt preset, model preset, and persona ids, the display rule's fallback
        // (`tabSelectionIds`: "" when there is none).
        settingsViews: async (importOriginal: () => Promise<typeof import("../../storage/settingsViews.svelte")>) => {
            const actual = await importOriginal();
            return {
                ...actual,
                settings: new Proxy(actual.settings, {
                    get(target, property, receiver) {
                        return property === "plugins" ? state.plugins : Reflect.get(target, property, receiver);
                    },
                }),
                tabSelectionIds: () => ({
                    presetId: state.preset ?? "",
                    modelPresetId: state.modelPreset ?? "",
                    personaId: state.persona ?? "",
                }),
            };
        },
        serverAuth: async () =>
            (await import("../../storage/tests/serverAuthMock")).createServerAuthMock({
                authFetch: async (path, init) => {
                    const body = JSON.parse(init!.body as string);
                    const signal = init!.signal!;
                    state.calls.push({ path, body, headers: init!.headers as Record<string, string>, signal });
                    const reply = await state.handler(path, body, signal);
                    if (reply instanceof Response) return reply;
                    return Response.json(reply.body, { status: reply.status ?? 200 });
                },
            }),
        // The pre-existing HTTP refusal tests isolate toast handling from the restore lifecycle.
        // Cache-fence tests call the real resource client hooks directly.
        resourceClient: async (importOriginal: () => Promise<typeof import("../../storage/resourceClient")>) => ({
            ...(await importOriginal()),
            epochMismatch: (epoch: string) => {
                state.epochs.push(epoch);
                return new Error(`EpochMismatch ${epoch}`);
            },
        }),
        records: async (importOriginal: () => Promise<typeof import("../../storage/records.svelte")>) => {
            const actual = await importOriginal();
            return {
                ...actual,
                trackedRecord: (kind: RecordKind) => state.records[kind] ?? actual.trackedRecord(kind),
            };
        },
    };
}

export type TransformClientState = ReturnType<typeof createTransformClientMocks>["state"];

const ok = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
    id,
    ok: true,
    text,
    emotions: [],
    key: `key:${text}`,
    cached: false,
    ...extra,
});

/** The default server: no handlers, every target answered `<source>`; with handlers, every target pending. */
const defaultHandler: Handler = (path, body) => {
    if (path === "/api/transform/continue") {
        return {
            body: {
                results: body.texts.map((t: any) =>
                    "error" in t ? { id: t.id, ok: false, error: t.error } : ok(t.id, `post(${t.text})`),
                ),
            },
        };
    }
    if (body.handlers) {
        return {
            body: {
                results: [],
                snapshotId: "snap-1",
                pending: body.targets.map((t: any) => ({ id: t.id, text: `pre(${t.source})` })),
            },
        };
    }
    return { body: { results: body.targets.map((t: any) => ok(t.id, `<${t.source}>`)) } };
};

const char = (chaId: string, type = "character") => ({ chaId, type });
const settledFlag = <T>(promise: Promise<T>) => {
    const view = { done: false, value: undefined as T | undefined };
    void promise.then((value) => {
        view.done = true;
        view.value = value;
    });
    return view;
};
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

/** Lets the 16 ms batch timer fire and the answers run. */
const flush = () => vi.advanceTimersByTimeAsync(20);

/** Registers one part's lifecycle after its hoisted mocks have been installed. */
export async function setupTransformClientTests(state: TransformClientState) {
    const { CharEmotion } = await import("../../stores.svelte");
    const { resetTransformEffects } = await import("../transformClient");
    const { epochMismatch, setEpochMismatchListener, setResourceEpoch } =
        await vi.importActual<typeof import("../../storage/resourceClient")>("../../storage/resourceClient");

    let chatCounter = 0;
    /** A fresh saved chat (selected) with `count` messages `m0..`. */
    function newChat(count = 3) {
        const ref = { chaId: `cha-${++chatCounter}`, chatId: `chat-${chatCounter}` };
        state.chats.set(key(ref), { message: Array.from({ length: count }, (_, i) => ({ chatId: `m${i}` })) });
        state.held.add(key(ref));
        state.current = ref;
        return ref;
    }
    const transformPosts = () => state.calls.filter((call) => call.path === "/api/transform");
    const continuePosts = () => state.calls.filter((call) => call.path === "/api/transform/continue");
    const frames: FrameRequestCallback[] = [];
    const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

    beforeEach(() => {
        vi.useFakeTimers();
        state.preset = "preset-1";
        state.persona = "persona-1";
        state.bound = undefined;
        state.boundPreset = undefined;
        state.boundModel = undefined;
        state.locked.clear();
        state.unacked.clear();
        state.windowStarts.clear();
        state.calls.length = 0;
        state.hookContexts.length = 0;
        state.toasts.length = 0;
        state.epochs.length = 0;
        setResourceEpoch("epoch-1");
        setEpochMismatchListener((epoch) => state.epochs.push(epoch));
        state.plugins = [];
        state.hooks.editdisplay.clear();
        state.hooks.editprocess.clear();
        state.handler = defaultHandler;
        frames.length = 0;
        // Frames are withheld (a hidden tab) unless a test runs them.
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
        vi.stubGlobal("cancelAnimationFrame", vi.fn());
        CharEmotion.set({});
        resetTransformEffects();
    });

    afterEach(() => {
        setEpochMismatchListener(null);
        vi.restoreAllMocks();
        vi.useRealTimers();
        vi.stubGlobal("requestAnimationFrame", originalRequestAnimationFrame);
        vi.stubGlobal("cancelAnimationFrame", originalCancelAnimationFrame);
    });

    return { newChat, transformPosts, continuePosts, frames, epochMismatch, setResourceEpoch };
}

export { key, ok, defaultHandler, char, settledFlag, deferred, flush };
