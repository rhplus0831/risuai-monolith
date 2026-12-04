import { beforeEach, describe, expect, it, vi } from "vitest";
import { EPOCH, setupServerCommandsTests, commands, deferred, ref } from "./tests/serverCommandsHarness";

// Post-await archive guard in `prepareServerJob` (`src/ts/process/serverCommands.ts`) and entry
// refusal in `sendChatOnServer` (`src/ts/process/serverGeneration.ts`): if a character converts to
// an archived group while preflight loads the chat, the job is refused with `groupArchived` and no
// server job is created.

const { stubs, BlockedError, owners } = await vi.hoisted(async () => {
    const { createServerCommandStubs, BlockedError } = await import("./tests/serverCommandsHarness");
    return {
        stubs: createServerCommandStubs(vi),
        BlockedError,
        owners: {
            current: { chaId: "c", type: "character", name: "Ann" } as { chaId: string; type: string; name: string },
        },
    };
});

vi.mock("src/lang", async () => (await import("./tests/serverCommandsHarness")).createServerCommandsLanguageMock());
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: stubs.alertError,
        alertJobError: stubs.alertJobError,
        alertToast: stubs.alertToast,
    }),
);
vi.mock("../network/jobChannel", () => ({
    replaySkippedListeners: stubs.replay,
}));
vi.mock("../network/generationJobs", async () =>
    (await import("./tests/serverCommandsHarness")).createServerCommandsGenerationJobsMock(stubs),
);
vi.mock("../storage/characterStore.svelte", () => ({
    characterList: () => [owners.current],
    findCharacter: (id: string) => (id === owners.current.chaId ? owners.current : undefined),
}));
vi.mock("../storage/chatStore.svelte", async () =>
    (await import("../storage/tests/chatStoreMock")).createChatStoreMock({
        chatEntry: stubs.entry,
        currentChatRef: stubs.current,
        findChat: stubs.chat,
        ensureChatLoaded: stubs.load,
        ensureChatWindowLoaded: stubs.load,
        heldChatRevision: stubs.held,
        isChatStale: stubs.stale,
        loadChat: stubs.loadChat,
        markChatStale: stubs.markStale,
        pinChat: stubs.pin,
    }),
);
vi.mock("../storage/resourceClient", async () =>
    (await import("../storage/tests/resourceClientMock")).createResourceClientMock({
        getResourceEpoch: () => EPOCH,
    }),
);
vi.mock("../storage/resourceSync.svelte", async () =>
    (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        flushResources: stubs.flush,
        refusedItems: stubs.refused,
        refreshStaleChat: stubs.refresh,
        GenerationBlockedError: BlockedError,
        generatingNoticeCount: stubs.notices,
        watchForRestore: stubs.restored,
    }),
);
vi.mock("../util", () => ({ sleep: (ms: number) => stubs.sleep(ms) }));
vi.mock("../diagnostics/collector", async () =>
    (await import("../diagnostics/tests/collectorMock")).createCollectorMock({
        recordClientEvent: (input: unknown) => stubs.record(input),
    }),
);

setupServerCommandsTests(stubs);

describe("sendChatOnServer and prepareServerJob archive guards", () => {
    beforeEach(() => {
        owners.current = { chaId: "c", type: "character", name: "Ann" };
    });

    it("refuses a send whose owner converts to an archived group while ensureChatLoaded is pending", async () => {
        const load = deferred<boolean>();
        stubs.load.mockReturnValueOnce(load.promise);

        const pending = commands.runServerJob(owners.current as any, ref, {
            kind: "send",
            label: "send",
            context: { input: "hello", userMessageId: "u1" },
        });

        await vi.waitFor(() => expect(stubs.load).toHaveBeenCalledTimes(1));
        owners.current = { chaId: "c", type: "group", name: "Archived Ann" };
        load.resolve(true);

        const result = await pending;
        expect(result).toMatchObject({ outcome: "refused", terminal: null });
        expect(stubs.alertError).toHaveBeenCalledWith("This group chat is archived.");
        expect(stubs.create).not.toHaveBeenCalled();
    });

    it("refuses archived groups at sendChatOnServer entry without creating a job", async () => {
        const { sendChatOnServer } = await import("./serverGeneration");
        owners.current = { chaId: "c", type: "group", name: "Archived Ann" };

        const result = await sendChatOnServer({ target: ref, input: "hello" });

        expect(result).toEqual({
            ok: false,
            outcome: "refused",
            settled: true,
            refusal: "definite",
            requestUncertain: false,
        });
        expect(stubs.create).not.toHaveBeenCalled();
    });
});
