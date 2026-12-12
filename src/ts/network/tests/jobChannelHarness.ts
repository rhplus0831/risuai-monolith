import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type {
    CallbackTargets,
    ChannelAnswer,
    GenerationCallbackEvent,
    GenerationChannelEvent,
    GenerationNotice,
    GenerationQuestionEvent,
} from "../../../../shared/jobs.ts";
import { createAlertQueue } from "../../alertQueue";
import { warmModules } from "../../storage/tests/mutationStoresHarness";
import type { FixtureChat, JobChannelDeps } from "./jobChannelMocks";

export type Channel = typeof import("../jobChannel");
type Stores = typeof import("../../stores.svelte");
export type Hooks = typeof import("../../plugins/pluginHooks");
type CharacterStore = typeof import("../../storage/characterStore.svelte");
type Records = typeof import("../../storage/records.svelte");

export const EPOCH = "11111111-2222-4333-8444-555555555555";
/** A revision token of the loaded epoch (`<epoch>:<seq>:<revision>`). */
export const rev = (seq: number, revision: number, epoch = EPOCH) => `${epoch}:${seq}:${revision}`;
export const targets: CallbackTargets = {
    chatRef: { chaId: "c", chatId: "k" },
    presetId: "p",
    modelPresetId: "m",
    personaId: "u",
};
export const question = (
    id: string,
    kind: GenerationQuestionEvent["kind"] = "alertConfirm",
    payload: unknown = { message: `q ${id}` },
    extra: Partial<GenerationQuestionEvent> = {},
): GenerationQuestionEvent =>
    ({ type: "question", epoch: EPOCH, id, deadline: 10_000, kind, payload, ...extra }) as GenerationQuestionEvent;
export const callback = (
    id: string,
    name: GenerationCallbackEvent["name"] = "editoutput",
    payload: unknown = { text: "t" },
    extra: Partial<GenerationCallbackEvent> = {},
): GenerationCallbackEvent => ({
    type: "callback",
    epoch: EPOCH,
    id,
    jobId: "J",
    name,
    targets,
    revisions: [],
    payload,
    deadline: 10_000,
    ...extra,
});
export const notice = (kind: GenerationNotice["kind"], payload: unknown = {}): GenerationChannelEvent =>
    ({ type: "notice", epoch: EPOCH, kind, payload }) as GenerationChannelEvent;
export const cancel = (id: string): GenerationChannelEvent => ({ type: "cancel", epoch: EPOCH, id });
export const failed = (failure: string, error: string | RegExp, discarded?: string[]) =>
    expect.objectContaining({
        outcome: "failed",
        failure,
        error: typeof error === "string" ? error : expect.stringMatching(error),
        ...(discarded ? { discarded } : {}),
    });
export function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

// Each test file installs its hoisted handles once. Each case gets a fresh dispatcher and alert queue.
let deps: JobChannelDeps;
export let channel: Channel;
export let stores: Stores;
export let hooks: Hooks["pluginHooks"];
export let characterStore: CharacterStore;
export let records: Records;
export let remoteHost: typeof import("../remoteHost");
/** The fixture's chats: character `c` with chat `k` (messages m1, m2). */
const fixtureChats = (): typeof deps.chats => ({
    c: { chatPage: 0, chats: [{ id: "k", message: [{ chatId: "m1" }, { chatId: "m2" }] }] },
});
/**
 * Puts `character` into the real record list for `body` (the chat module's mock holds `chats` for
 * it), and takes it out again: the membership change of a mocked chat module goes to the records
 * directly, as `characterStore.addCharacter` would hand the chats to the real one.
 */
export async function withCharacter(
    character: { chaId: string } & Record<string, unknown>,
    chats: { chatPage?: number; chats: FixtureChat[] } | null,
    body: () => Promise<void> | void,
) {
    records.insertCharacterRecords([character]);
    if (chats) {
        deps.chats[character.chaId] = chats;
    }
    try {
        await body();
    } finally {
        records.removeCharacterRecords([character.chaId]);
        delete deps.chats[character.chaId];
    }
}
/** A follow's `send`: the answers it took, in order. */
export function transport() {
    const answers: ChannelAnswer[] = [];
    return {
        answers,
        viewing: () => false,
        send: vi.fn((message: ChannelAnswer) => {
            answers.push(message);
            return true;
        }),
    };
}
export let tx: ReturnType<typeof transport>;
export const send = (event: GenerationChannelEvent, jobId = "J", through = tx) =>
    channel.handleChannelEvent(jobId, event, through);
/** The drain reports posted so far (`POST /api/generations/:id/drained`), as `[jobId, callbackId]`. */
export const drainReports = () =>
    deps.authFetch.mock.calls.flatMap(([path, init]) => {
        const match = /^\/api\/generations\/([^/?]+)\/drained\?clientId=/.exec(path);
        return match ? [[decodeURIComponent(match[1]), JSON.parse(String(init?.body)).callbackId as string]] : [];
    });
export const jsonResponse = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** The call context a hook run as the callback `id` of job `jobId` gets: the targets and the callback. */
export const hookContext = (id: string, jobId = "J") => ({ ...targets, channelCall: { jobId, callbackId: id } });
/** Lets the alert queue's gap (0 ms here) and the callback chain run. */
export const pump = (ms = 30) => vi.advanceTimersByTimeAsync(ms);

/** Warm the module graph under this file's mocks, then reset the dispatcher and fixture for each case. */
export function setupJobChannelTests(handles: JobChannelDeps) {
    deps = handles;

    beforeAll(
        () =>
            warmModules(async () => {
                // Finish the async stores factory before parallel imports reach it through cycles.
                await import("../../stores.svelte");
                return Promise.all([
                    import("../../plugins/pluginHooks"),
                    import("../jobChannel"),
                    import("../../storage/characterStore.svelte"),
                    import("../../storage/records.svelte"),
                    import("../../storage/selection.svelte"),
                    import("../../storage/settingsViews.svelte"),
                    import("../../../lang"),
                ]);
            }),
        60_000,
    );

    beforeEach(async () => {
        vi.resetModules();
        localStorage.removeItem("risu-remote-host");
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "debug").mockImplementation(() => {});
        deps.flush.mockReset().mockResolvedValue({ discarded: [], refused: [] });
        deps.applyHydration.mockReset().mockReturnValue(true);
        deps.heldChat.mockReset().mockReturnValue(rev(1, 1));
        deps.heldRecord.mockReset().mockReturnValue(rev(1, 1));
        deps.contexts.length = 0;
        deps.captured.mockReset().mockImplementation((ref) => ({ ...targets, chatRef: { ...ref } }));
        deps.pluginsStarted.mockReset().mockResolvedValue(undefined);
        deps.mcps.clear();
        deps.sayTTS.mockReset();
        deps.showCompletion.mockReset();
        deps.stableDiff.mockReset();
        deps.generateAIImage.mockReset();
        deps.writeInlayImage.mockReset();
        deps.followTranslations.mockReset();
        // The server behind the drain reports of cancelled callbacks (the memory-stop tests set their own).
        deps.authFetch.mockReset().mockImplementation(async () => jsonResponse(200, { drained: true }));
        deps.epochMismatch.mockReset();
        deps.alertQueue = createAlertQueue({ type: "none", msg: "" }, { gapMs: 0 });
        stores = await import("../../stores.svelte");
        // The mocked stores module outlives `resetModules`: start each test from idle registries.
        stores.bodyIntercepterStore.length = 0;
        stores.ReloadGUIPointer.set(0);
        stores.ReloadChatPointer.set({});
        stores.CharEmotion.set({});
        stores.hypaV3ProgressStore.set({ open: false, miniMsg: "", msg: "", subMsg: "" });
        stores.memoryProgressStore.set({ runs: {}, chats: {}, legacy: null });
        hooks = (await import("../../plugins/pluginHooks")).pluginHooks;
        channel = await import("../jobChannel");
        remoteHost = await import("../remoteHost");
        // The fixture: character `c` in the real records (its chats in the chat module's mock), shown
        // by the tab (the readers resolve it by `selection.characterId`).
        characterStore = await import("../../storage/characterStore.svelte");
        records = await import("../../storage/records.svelte");
        records.initializeRecords({ characters: [{ chaId: "c", type: "character" }] });
        for (const chaId of Object.keys(deps.chats)) {
            delete deps.chats[chaId];
        }
        Object.assign(deps.chats, fixtureChats());
        const selectionModule = await import("../../storage/selection.svelte");
        selectionModule.selectCharacter("c");
        deps.selection = selectionModule.selection;
        expect(deps.selection.characterId).toBe("c");
        tx = transport();
    });

    afterEach(() => {
        remoteHost.hostMode.set(false);
        localStorage.removeItem("risu-remote-host");
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });
}
