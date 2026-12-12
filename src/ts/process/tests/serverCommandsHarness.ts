import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import type { GenerationEvent, GenerationStatus, GenerationTerminalEvent } from "../../../../shared/jobs.ts";
import type { createFollowStub } from "../../network/tests/generationJobsMock";

export const EPOCH = "11111111-2222-4333-8444-555555555555";
export const ref = { chaId: "c", chatId: "k" };

type Follow = ReturnType<typeof createFollowStub> & {
    onEvent: (event: GenerationEvent) => void;
    options: Parameters<Transport["followGenerationJob"]>[2];
};
export type Transport = typeof import("../../network/generationJobs");

export function createServerCommandStubs(mock: typeof vi) {
    return {
        follows: [] as unknown[],
        attached: undefined as (() => void) | undefined,
        chat: mock.fn<() => unknown>(() => undefined),
        current: mock.fn<() => typeof ref | null>(() => null),
        create: mock.fn<Transport["createGenerationJob"]>(),
        abort: mock.fn<(jobId: string) => Promise<void>>(async () => {}),
        read: mock.fn<Transport["readGenerationJob"]>(),
        detach: mock.fn<Transport["detachGenerationJob"]>(),
        release: mock.fn(),
        saved: mock.fn<() => string[]>(() => []),
        apply: mock.fn(),
        alertError: mock.fn(),
        /** `alertJobError`: a job's error terminal with its failure fields. */
        alertJobError: mock.fn(),
        /** `alertToast`: the nonmodal notice of a gone job's chat read again. */
        alertToast: mock.fn(),
        /** `sleep`: immediate, its requested waits recorded. */
        sleep: mock.fn<(ms: number) => Promise<void>>(async () => {}),
        flush: mock.fn<typeof import("../../storage/resourceSync.svelte").flushResources>(),
        refused: mock.fn<(typeof import("../../storage/resourceSync.svelte"))["refusedItems"]>(() => []),
        /** `refreshStaleChat`: the pre-send read of a chat this tab knows is behind; true once it is current. */
        refresh: mock.fn<typeof import("../../storage/resourceSync.svelte").refreshStaleChat>(),
        /** `generatingNoticeCount`: how many times the save adapter showed `chatGenerating`. */
        notices: mock.fn<typeof import("../../storage/resourceSync.svelte").generatingNoticeCount>(() => 0),
        /** `watchForRestore`: whether a restore replaced the data (a job ended by `maintenance` waits on it). */
        restored: mock.fn<typeof import("../../storage/resourceSync.svelte").watchForRestore>(async () => false),
        /** `ensureChatLoaded`: the target chat, loaded; `undefined` for a chat that is not listed. */
        load: mock.fn<() => Promise<unknown>>(async () => ({})),
        /** `pinChat`: a release per pin, so the runner's pin/release pairs run as the real ones do. */
        pin: mock.fn(() => mock.fn()),
        held: mock.fn<() => string | null>(() => "e:1:1"),
        /** `markChatStale`: true for a chat this tab holds. */
        markStale: mock.fn<() => boolean>(() => true),
        /** `isChatStale`: whether the stale mark is still there when a retry fires. */
        stale: mock.fn<() => boolean>(() => true),
        /**
         * `chatEntry`: the target chat's list entry, whose binding the runner sends; `undefined` for a
         * chat that is not listed. The default binds the records installed below.
         */
        entry: mock.fn<() => Record<string, unknown> | undefined>(() => ({})),
        /** `loadChat`: the runner reads the chat again after a binding mismatch. */
        loadChat: mock.fn<() => Promise<unknown>>(async () => ({})),
        /** `recordClientEvent`: the follow's diagnostics. */
        record: mock.fn<(input: unknown) => void>(),
        /** `replaySkippedListeners`: the listeners a `done` lists as skipped, run after the chat read. */
        replay: mock.fn<typeof import("../../network/jobChannel").replaySkippedListeners>(),
        /** `holdGenerationPluginWork`: the hold a follow takes for listeners it runs late, and its release. */
        hold: mock.fn<() => () => void>(),
        unhold: mock.fn(),
    };
}

/** The seeded chat's binding: the one prompt and model preset (`preset`) and the selected persona. */
export const BOUND = { modelPresetId: "preset", promptPresetId: "preset", bindedPersona: "selected" };

/** The job transport's typed refusals (the mock's classes, which the product code's `instanceof` sees). */
export let BusyError: Transport["GenerationBusyError"];
export let BindingRefusedError: Transport["ChatBindingRefusedError"];
export let LoreOverrideOrphanedError: Transport["ChatLoreOverrideOrphanedError"];
/** `flushResources` refused because a change it must save waits for a generation. */
export class BlockedError extends Error {
    constructor(readonly chats: readonly { chaId: string; chatId: string }[] = []) {
        super("A character is still being generated; try again when it finishes");
        this.name = "GenerationBlockedError";
    }
}

export type Module = typeof import("../serverCommands");
export let commands: Module;
// Test helpers keep this setup instance across resets. Mock factories receive the hoisted handles directly.
let stubs: ReturnType<typeof createServerCommandStubs>;

export function createServerCommandsLanguageMock() {
    return {
        language: {
            chatGenerating: "generating",
            resourceSaveTimedOut: "command save response timed out",
            serverJob: {
                stoppedElsewhere: "stopped elsewhere",
                stopOther: {
                    idle: "idle",
                    confirm: "Stop {kind} ({stage})?",
                    kinds: { send: "send" },
                    stages: { generating: "generating" },
                    running: "running",
                    lookupTimedOut: "Current job lookup timed out",
                    stopTimedOut: "Stop request timed out",
                },
                lost: "job lost",
                memoryRebuilding: "memory rebuilding",
                chatTrashed: "Restore this chat from Trash.",
                groupArchived: "This group chat is archived.",
                endedAway: "ended away",
                hooksSkipped: "hooks skipped: {hooks}",
                handoff: {
                    takenBy: "taken by {name}",
                    takenByOther: "taken by another device",
                    missedCallback: "output callback missed",
                    pending: "waiting for {character}",
                    working: "working for {character}",
                },
                discarded: { send: "discarded: send", button: "discarded: button", trigger: "discarded: trigger" },
                saveFailed: "save failed: {0}",
                sendSaveTimedOut: "save response timed out",
                chatLoadFailed: "load failed: {0}",
                chatNotSaved: "not saved",
                refusedDraft: "the server still refuses this local draft",
            },
            chatBinding: {
                refused: "cannot send",
                fields: { modelPresetId: "Model preset", promptPresetId: "Prompt preset", personaId: "Persona" },
                unset: "not set",
                gone: "deleted",
                review: "needs a confirmation",
                mismatch: "binding changed",
            },
            chatLoreOverrides: {
                refused: "overrides lost their entries",
                fixes: "delete or move them",
            },
        },
    };
}

export async function createServerCommandsGenerationJobsMock(stubs: ReturnType<typeof createServerCommandStubs>) {
    const { createGenerationJobsMock, createFollowStub } = await import("../../network/tests/generationJobsMock");
    return createGenerationJobsMock({
        abortGenerationJob: (jobId: string) => stubs.abort(jobId),
        applyGenerationEvent: stubs.apply,
        holdGenerationPluginWork: () => stubs.hold(),
        createGenerationJob: stubs.create,
        followGenerationJob: (jobId, onEvent, options) => {
            const stub = createFollowStub(jobId);
            stubs.follows.push({ ...stub, onEvent, options });
            stubs.attached?.();
            return stub.follow;
        },
        readGenerationJob: stubs.read,
        detachGenerationJob: stubs.detach,
        releaseGenerationJob: stubs.release,
        savedGenerationJobIds: stubs.saved,
    });
}

export const follows = () => stubs.follows as Follow[];
/** Resolves on the transport's attach, including one that already happened. */
export function whenAttached(count = follows().length + 1): Promise<void> {
    if (follows().length >= count) return Promise.resolve();
    return new Promise((resolve) => {
        const previous = stubs.attached;
        stubs.attached = () => {
            previous?.();
            if (follows().length >= count) {
                stubs.attached = previous;
                resolve();
            }
        };
    });
}
export function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

/**
 * Negative observations have no completion event: drain ready continuations so an incorrect
 * follow/read/notice can show up, while every production deadline stays at the current fake time.
 */
export const drainContinuations = () => vi.advanceTimersByTimeAsync(0);
export const done: Extract<GenerationTerminalEvent, { type: "done" }> = {
    type: "done",
    epoch: EPOCH,
    revision: "e:1:2",
};
export const failed: Extract<GenerationTerminalEvent, { type: "error" }> = {
    type: "error",
    epoch: EPOCH,
    message: "boom",
    status: 500,
    reason: "failed",
};
export const status: GenerationStatus = {
    jobId: "j",
    kind: "command",
    characterId: "c",
    chatId: "k",
    epoch: EPOCH,
    state: "running",
};
/** The server's kept outcome of the collected job `j` (its status after the job was collected). */
export const kept = (terminal: GenerationTerminalEvent): GenerationStatus => ({
    ...status,
    state: "ended",
    kept: true,
    terminal,
});
/** The waits `sleep` was asked for, in order. */
export const sleeps = () => stubs.sleep.mock.calls.map(([ms]) => ms);
/** Delivers the terminal through the follow's events and closes its socket, as the real follow does. */
export const endWith = (follow: Follow, terminal: GenerationTerminalEvent) => {
    follow.onEvent(terminal);
    follow.end(terminal);
};

export function setupServerCommandsTests(handles: ReturnType<typeof createServerCommandStubs>) {
    stubs = handles;

    beforeAll(async () => {
        const { warmModules } = await import("../../storage/tests/mutationStoresHarness");
        await warmModules(() =>
            Promise.all([import("../../storage/tests/installFlatDatabase"), import("../serverCommands")]),
        );
    }, 60_000);

    beforeEach(async () => {
        // Recovery and held-read deadlines advance only in the cases that exercise them.
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.resetModules();
        localStorage.clear();
        stubs.follows.length = 0;
        stubs.attached = undefined;
        stubs.chat.mockReset().mockReturnValue(undefined);
        stubs.current.mockReset().mockReturnValue(null);
        stubs.read.mockReset();
        stubs.record.mockReset();
        stubs.create.mockReset();
        stubs.saved.mockReset().mockReturnValue([]);
        stubs.held.mockReset().mockReturnValue("e:1:1");
        stubs.load.mockReset().mockResolvedValue({});
        stubs.pin.mockReset().mockImplementation(() => vi.fn());
        stubs.entry.mockReset().mockReturnValue({ ...BOUND });
        stubs.loadChat.mockReset().mockResolvedValue({});
        stubs.flush.mockReset().mockResolvedValue({ discarded: [], refused: [] });
        stubs.refused.mockReset().mockReturnValue([]);
        stubs.refresh.mockReset().mockResolvedValue(true);
        stubs.notices.mockReset().mockReturnValue(0);
        stubs.restored.mockReset().mockResolvedValue(false);
        stubs.abort.mockReset().mockResolvedValue(undefined);
        stubs.markStale.mockReset().mockReturnValue(true);
        stubs.stale.mockReset().mockReturnValue(true);
        stubs.sleep.mockReset().mockResolvedValue(undefined);
        stubs.replay.mockReset().mockResolvedValue(undefined);
        stubs.unhold.mockReset();
        stubs.hold.mockReset().mockImplementation(() => stubs.unhold);
        vi.spyOn(console, "error").mockImplementation(() => {});
        // The records the chat's binding names (`chatBinding` checks that they exist): the prompt preset
        // `preset` (and the model preset of the same id it implies), the personas `selected` and `bound`.
        const { installFlatDatabase } = await import("../../storage/tests/installFlatDatabase");
        installFlatDatabase({
            botPresets: [
                { id: "preset", name: "preset" },
                { id: "other-preset", name: "Other preset" },
            ],
            personas: [
                { id: "selected", name: "Selected", personaPrompt: "", icon: "", note: "" },
                { id: "bound", name: "Bound", personaPrompt: "", icon: "", note: "" },
            ],
        });
        commands = await import("../serverCommands");
        ({
            GenerationBusyError: BusyError,
            ChatBindingRefusedError: BindingRefusedError,
            ChatLoreOverrideOrphanedError: LoreOverrideOrphanedError,
        } = await import("../../network/generationJobs"));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });
}
