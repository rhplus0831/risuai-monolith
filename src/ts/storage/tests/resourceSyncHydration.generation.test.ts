import { expectNoChatWork } from "./expectNoChatWork";
import { expectedRemoval, expectedTextEdit } from "./expectedTextEdit";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../../shared/chats.ts";
import type { Message } from "../../../../shared/database.ts";
import { sumFigures } from "../../../../shared/llm/usage.ts";
import { messageFigures } from "../../../../shared/rerollCandidates.ts";
import { m, recoverOldDelete, refK } from "./mutationStoresHarness";
import {
    B,
    bumped,
    handRunFrames,
    setupResourceSyncHydrationTests,
    type HydrationServer,
} from "./resourceSyncHydrationHarness";
import type { StoreBackedServer } from "./storeBackedServer";

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as HydrationServer | null },
    alerts: { error: vi.fn(), normal: vi.fn(), normalWait: vi.fn(async () => undefined) },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMockForFetch((path, init) => server.current!.fetch(path, init)),
);
vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
    }),
);
vi.mock("src/lang", async () => (await import("./resourceSyncHydrationHarness")).createHydrationLanguageMock());
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

const boot = setupResourceSyncHydrationTests(server);

type ChatModule = typeof import("../chatStore.svelte");

describe("a job's reply in the mirror", () => {
    it("locks the reply for the job, orders chunks, shows a covered checkpoint over older stream text, and restores the newest chunk when the claim drops", async () => {
        const { sync, fake, text, locked, chatEvent, copyWith, apply, chunk, accepted } = await boot();
        apply("J", accepted("J", "g1"));
        expect(locked("b")).toBe(true);
        expect(locked("a")).toBe(false);
        expect(text("b")).toBe("");
        apply("J", chunk("g1", 1, "RAW ONE"));
        apply("J", chunk("g1", 2, "RAW TWO"));
        apply("J", chunk("g1", 1, "RAW ONE again"));
        // The mirror takes one stream update per frame: the newest chunk shows at the next one.
        await vi.waitFor(() => expect(text("b")).toBe("RAW TWO"));
        // A processed checkpoint that holds chunk 2: shown, still locked.
        let revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 2 }], {
                revision,
                data: copyWith("b", "PROCESSED TWO"),
            }),
        );
        expect(text("b")).toBe("PROCESSED TWO");
        expect(locked("b")).toBe(true);
        // A newer chunk shows over it; a copy claiming less keeps the stream text.
        apply("J", chunk("g1", 3, "RAW THREE"));
        expect(text("b")).toBe("RAW THREE");
        revision = bumped(revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 0 }], {
                revision,
                data: copyWith("b", "STORED ZERO"),
            }),
        );
        expect(text("b")).toBe("RAW THREE");
        // A copy covering chunk 3 shows; a later copy with a lower claim restores the newest chunk,
        // not the previous processed text.
        revision = bumped(revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 3 }], {
                revision,
                data: copyWith("b", "PROCESSED THREE"),
            }),
        );
        expect(text("b")).toBe("PROCESSED THREE");
        revision = bumped(revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 1 }], {
                revision,
                data: copyWith("b", "STORED ONE"),
            }),
        );
        expect(text("b")).toBe("RAW THREE");
        // A covered chunk arriving after the copy is kept in the buffer, not shown, until a lower claim.
        revision = bumped(revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 5 }], {
                revision,
                data: copyWith("b", "PROCESSED FIVE"),
            }),
        );
        apply("J", chunk("g1", 4, "RAW FOUR"));
        expect(text("b")).toBe("PROCESSED FIVE");
        revision = bumped(revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 2 }], {
                revision,
                data: copyWith("b", "STORED TWO"),
            }),
        );
        expect(text("b")).toBe("RAW FOUR");
        expect(locked("b")).toBe(true);
        // The terminal hydration lists nothing streaming: the final text shows and the lock goes;
        // the terminal event is then a no-op, and a late chunk of the ended generation is dropped.
        revision = bumped(revision, 1);
        apply("J", chatEvent("J", [], { revision, data: copyWith("b", "FINAL") }));
        expect(text("b")).toBe("FINAL");
        expect(locked("b")).toBe(false);
        apply("J", { type: "done", epoch: fake.store.epoch(), revision, messageId: "b" });
        apply("J", chunk("g1", 9, "LATE"));
        expect(text("b")).toBe("FINAL");
        expect(locked("b")).toBe(false);
        // Nothing of this went out.
        await tick();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });

    it("releases a reply finalized while the job continues, scopes releases to the job, retires a replaced generation, and orders job metadata across revisions", async () => {
        // The stream's frames run by hand: a chunk after the first in a frame waits for it, and a
        // frame that showed held text asks for another before the next chunk shows at once.
        const runFrames = handRunFrames();
        const { fake, chat, text, locked, chatEvent, copyWith, apply, chunk, accepted } = await boot();
        // Job A owns a (g1) and b (g2); job B owns c (g3).
        apply("A", accepted("A", "g1", "a"));
        apply("A", accepted("A", "g2", "b"));
        apply("B", accepted("B", "g3", "c"));
        apply("A", chunk("g1", 1, "A1", "a"));
        apply("A", chunk("g2", 1, "B1", "b"));
        apply("B", chunk("g3", 1, "C1", "c"));
        expect([locked("a"), locked("b"), locked("c")]).toEqual([true, true, true]);
        // A's copy lists only b streaming (holding none of its chunks): a is final there (released,
        // its text taken from the copy), b keeps its streamed text; B's c is untouched.
        let revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "A",
            chatEvent("A", [{ messageId: "b", generationId: "g2", seq: 0 }], {
                revision,
                data: copyWith("a", "A FINAL"),
            }),
        );
        expect([locked("a"), locked("b"), locked("c")]).toEqual([false, true, true]);
        expect(text("a")).toBe("A FINAL");
        expect(text("b")).toBe("B1");
        expect(text("c")).toBe("C1");
        // An ended job's empty list releases its own locks only.
        revision = bumped(revision, 1);
        apply("B", chatEvent("B", [], { revision, data: copyWith("c", "C FINAL") }));
        expect([locked("b"), locked("c")]).toEqual([true, false]);
        expect(text("c")).toBe("C FINAL");
        expect(text("b")).toBe("B1");
        // A continue: g4 takes b over; g2's late chunk is dropped, g4's applies.
        apply("A", accepted("A", "g4", "b", 0));
        apply("A", chunk("g2", 5, "OLD GENERATION", "b"));
        apply("A", chunk("g4", 1, "NEW GENERATION", "b"));
        runFrames();
        expect(text("b")).toBe("NEW GENERATION");
        expect(locked("b")).toBe(true);
        // A late `accepted` of the retired g2 (a chunk is also refused by its base; an `accepted`
        // only by the retirement) neither shows its text nor takes b back from g4.
        apply("A", accepted("A", "g2", "b", 6, "OLD GENERATION AGAIN"));
        expect(text("b")).toBe("NEW GENERATION");
        expect(locked("b")).toBe(true);
        // Metadata ordering while the chat is busy (a local edit pends): a revision-12 copy still
        // listing b is consumed; a delayed revision-11 copy with an empty list changes nothing.
        chat.setChatMeta(refK, { note: "local" });
        const r12 = bumped(revision, 2);
        const r11 = bumped(revision, 1);
        apply(
            "A",
            chatEvent("A", [{ messageId: "b", generationId: "g4", seq: 1 }], {
                revision: r12,
                data: copyWith("b", "unapplied"),
            }),
        );
        expect(text("b")).toBe("NEW GENERATION");
        expect(locked("b")).toBe(true);
        apply("A", chatEvent("A", [], { revision: r11, data: copyWith("b", "unapplied") }));
        expect(locked("b")).toBe(true);
        apply("A", chunk("g4", 2, "STILL STREAMING", "b"));
        expect(text("b")).toBe("STILL STREAMING");
        // A copy older than the held revision changes nothing either, metadata included.
        apply(
            "A",
            chatEvent("A", [], { revision: bumped(fake.chat("c", "k")!.revision, -1), data: copyWith("b", "ancient") }),
        );
        expect(locked("b")).toBe(true);
        // The terminal event releases what the job still holds and marks the chat for a refresh.
        apply("A", { type: "error", epoch: fake.store.epoch(), message: "x", status: 499, reason: "aborted" });
        expect(locked("b")).toBe(false);
        expect(chat.isChatGenerating(refK)).toBe(false);
    });

    it("refuses a client edit of a message a server job locks, keeps the other messages editable, and marks the character generating until the job ends", async () => {
        const { chat, text, apply, accepted } = await boot();
        apply("J", accepted("J", "g1"));
        expect(() => chat.setMessageText(refK, "b", "mine")).toThrow(/being generated/);
        expect(text("b")).toBe("");
        expect(chat.isCharacterGenerating("c")).toBe(true);
        chat.setMessageText(refK, "a", "fine");
        apply("J", { type: "done", epoch: "x", revision: null });
        expect(chat.isCharacterGenerating("c")).toBe(false);
    });
});

// The job's chat event can come before its `accepted` (a reply appended with `begin`), and the
// reply is locked from that event on (`hydrateChat`), holding no stream update yet.
describe("a reply locked by its job's chat event, before its stream", () => {
    /** The `accepted` snapshot carrying the text the job had streamed so far. */

    it("locks the reply at the chat event (a reactive change), then the first accepted and chunk stream into it, and the terminal copy unlocks it", async () => {
        const { fake, sync, chat, text, locked, chatEvent, copyWith, apply, chunk, accepted } = await boot();
        // Loaded after the boot's module reset, so the probe and the chat module share one Svelte runtime.
        const { createProbe } = await import("./reactiveProbe.svelte");
        const { flushSync } = await import("svelte");
        const probe = createProbe(() => chat.isMessageLocked(refK, "b"));
        let revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 0 }], { revision, data: copyWith("b", "") }),
        );
        flushSync();
        expect(probe.seen).toEqual([false, true]);
        expect(locked("a")).toBe(false);
        expect(text("b")).toBe("");
        expect(() => chat.setMessageText(refK, "b", "mine")).toThrow(/being generated/);
        apply("J", accepted("J", "g1", "b", 0));
        expect(locked("b")).toBe(true);
        apply("J", chunk("g1", 1, "RAW ONE"));
        expect(text("b")).toBe("RAW ONE");
        revision = bumped(revision, 1);
        apply("J", chatEvent("J", [], { revision, data: copyWith("b", "FINAL") }));
        flushSync();
        expect(text("b")).toBe("FINAL");
        expect(locked("b")).toBe(false);
        expect(probe.seen).toEqual([false, true, false]);
        probe.dispose();
        await tick();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });

    it("locks a reply whose copy local work keeps out without claiming its text: the accepted snapshot at the copy's claim shows, and the local work saves alone", async () => {
        const { fake, sync, chat, text, locked, chatEvent, copyWith, apply, accepted } = await boot();
        chat.setChatMeta(refK, { note: "local note" });
        const revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 3 }], {
                revision,
                data: copyWith("b", "SERVER THREE"),
            }),
        );
        // Busy: the mirror keeps its copy, and the reply is locked all the same.
        expect(text("b")).toBe("B");
        expect(locked("b")).toBe(true);
        apply("J", accepted("J", "g1", "b", 3, "RAW THREE"));
        expect(text("b")).toBe("RAW THREE");
        await sync.flushResources();
        expect(fake.chat("c", "k")!.data.note).toBe("local note");
        // The streamed text is not written back as this tab's change.
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(locked("b")).toBe(true);
    });

    it("keeps a covering processed copy shown over the first accepted snapshot at its claim, and shows that raw text when a later copy claims less", async () => {
        const { fake, text, locked, chatEvent, copyWith, apply, accepted } = await boot();
        let revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 5 }], {
                revision,
                data: copyWith("b", "PROCESSED FIVE"),
            }),
        );
        expect(text("b")).toBe("PROCESSED FIVE");
        expect(locked("b")).toBe(true);
        apply("J", accepted("J", "g1", "b", 5, "RAW FIVE"));
        expect(text("b")).toBe("PROCESSED FIVE");
        revision = bumped(revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 2 }], {
                revision,
                data: copyWith("b", "STORED TWO"),
            }),
        );
        expect(text("b")).toBe("RAW FIVE");
        expect(locked("b")).toBe(true);
    });

    it("does not lock again for a generation the terminal ended (a delayed copy still listing it), or for a chat copy without a job", async () => {
        const { fake, sync, text, locked, chatEvent, copyWith, apply, accepted } = await boot();
        apply("J", accepted("J", "g1"));
        expect(locked("b")).toBe(true);
        apply("J", { type: "error", epoch: fake.store.epoch(), message: "x", status: 499, reason: "aborted" });
        expect(locked("b")).toBe(false);
        apply("J", chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 0 }]));
        expect(locked("b")).toBe(false);
        // Another tab's view: the same copy without the job's metadata applies and locks nothing.
        const revision = bumped(fake.chat("c", "k")!.revision, 1);
        expect(
            sync.applyHydration({
                ...chatEvent("J", [{ messageId: "c", generationId: "g2", seq: 0 }], {
                    revision,
                    data: copyWith("c", "OTHER TAB"),
                }),
                job: undefined,
            } as any),
        ).toBe(true);
        expect(text("c")).toBe("OTHER TAB");
        expect(locked("c")).toBe(false);
    });

    it("hands the message to a continue's new generation at its chat event, dropping the old generation's late chunks", async () => {
        const { fake, text, locked, chatEvent, copyWith, apply, chunk, accepted } = await boot();
        apply("J", accepted("J", "g1"));
        apply("J", chunk("g1", 2, "FIRST REPLY"));
        const revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g2", seq: 0 }], {
                revision,
                data: copyWith("b", "FIRST REPLY"),
            }),
        );
        expect(locked("b")).toBe(true);
        apply("J", chunk("g1", 3, "OLD GENERATION"));
        expect(text("b")).toBe("FIRST REPLY");
        apply("J", accepted("J", "g2", "b", 0, "FIRST REPLY"));
        apply("J", chunk("g2", 1, "FIRST REPLY, CONTINUED"));
        await vi.waitFor(() => expect(text("b")).toBe("FIRST REPLY, CONTINUED"));
        expect(locked("b")).toBe(true);
    });
});

// The streaming display optimization follows the server stream. A generation's first stream update
// makes its message its chat's `streamingEntry`, with the configured mode; every release of that
// generation's lock clears it.
describe("the streaming state follows a job's stream", () => {
    const state = (chat: ChatModule) => chat.streamingEntry(refK);
    const none = null;

    it("is set by a generation's first stream update with the configured mode, not by its chat event's placeholder lock, keeps that mode, and is cleared at the job's end", async () => {
        const { fake, chat, settings, locked, text, transport, chatEvent, copyWith, apply, chunk, accepted } =
            await boot();
        settings.ui.streamingDisplayOptimizationMode = "strong";
        const revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply(
            "J",
            chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 0 }], { revision, data: copyWith("b", "") }),
        );
        expect(locked("b")).toBe(true);
        expect(state(chat)).toEqual(none);
        apply("J", accepted("J", "g1", "b", 0));
        expect(state(chat)).toEqual({ messageId: "b", mode: "strong" });
        expect(chat.isStreamingMessage(refK, "b")).toBe(true);
        // A later chunk of the same generation keeps the mode it started with.
        settings.ui.streamingDisplayOptimizationMode = "balanced";
        apply("J", chunk("g1", 1, "RAW ONE"));
        expect(state(chat)).toEqual({ messageId: "b", mode: "strong" });
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: null });
        expect(locked("b")).toBe(false);
        expect(state(chat)).toEqual(none);

        // Without the setting: "off". A generation whose first event here is a chunk (its `accepted`
        // missed) cannot rebuild the delta: it sets nothing and asks for the reply; the server's
        // full-text answer is the generation's first stream update and sets it.
        // Cleared through the view (the section views are frozen accessors; the record holds the value).
        settings.ui.streamingDisplayOptimizationMode = undefined;
        const follow = { send: vi.fn(() => true) };
        transport.applyGenerationEvent("K", refK, chunk("g2", 1, "FIRST", "c"), follow);
        expect(follow.send.mock.calls).toEqual([[{ type: "resyncReply" }]]);
        expect(state(chat)).toEqual(none);
        transport.applyGenerationEvent("K", refK, accepted("K", "g2", "c", 1, "FIRST"), follow);
        expect(state(chat)).toEqual({ messageId: "c", mode: "off" });
        expect(text("c")).toBe("FIRST");
    });

    it("is cleared when a chat event releases the generation or hands its message to another one, and a later generation keeps it when an earlier one's lock is released", async () => {
        const { fake, chat, settings, transport, chatEvent, copyWith, apply, chunk, accepted } = await boot();
        settings.ui.streamingDisplayOptimizationMode = "balanced";
        apply("A", accepted("A", "g1", "a"));
        expect(state(chat)).toEqual({ messageId: "a", mode: "balanced" });
        // Another job's generation takes the state over.
        apply("B", accepted("B", "g3", "c"));
        expect(state(chat)).toEqual({ messageId: "c", mode: "balanced" });
        // A's chat event no longer lists g1: its lock goes, B's state stays.
        let revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply("A", chatEvent("A", [], { revision, data: copyWith("a", "A FINAL") }));
        expect(chat.isMessageLocked(refK, "a")).toBe(false);
        expect(state(chat)).toEqual({ messageId: "c", mode: "balanced" });
        // A's terminal event releases nothing of B's.
        apply("A", { type: "done", epoch: fake.store.epoch(), revision: null });
        expect(state(chat)).toEqual({ messageId: "c", mode: "balanced" });

        // B's chat event hands c to a continue's generation g4: g3's state goes; g4's placeholder
        // lock sets nothing until its first stream update. A chunk on the placeholder has no base to
        // rebuild from: it sets nothing and asks for the reply, whose full-text answer sets it.
        revision = bumped(revision, 1);
        apply("B", chatEvent("B", [{ messageId: "c", generationId: "g4", seq: 0 }], { revision }));
        expect(chat.isMessageLocked(refK, "c")).toBe(true);
        expect(state(chat)).toEqual(none);
        settings.ui.streamingDisplayOptimizationMode = "strong";
        const follow = { send: vi.fn(() => true) };
        transport.applyGenerationEvent("B", refK, chunk("g4", 1, "CONTINUED", "c"), follow);
        expect(follow.send.mock.calls).toEqual([[{ type: "resyncReply" }]]);
        expect(state(chat)).toEqual(none);
        transport.applyGenerationEvent("B", refK, accepted("B", "g4", "c", 1, "CONTINUED"), follow);
        expect(state(chat)).toEqual({ messageId: "c", mode: "strong" });

        // A continue that arrives as a stream update first (g5 replaces g4 without a chat event)
        // takes the state over; g4's late chunk changes nothing; the release of g5 clears it.
        apply("B", accepted("B", "g5", "c", 0));
        apply("B", chunk("g4", 9, "OLD", "c"));
        expect(state(chat)).toEqual({ messageId: "c", mode: "strong" });
        revision = bumped(revision, 1);
        apply("B", chatEvent("B", [], { revision, data: copyWith("c", "C FINAL") }));
        expect(chat.isMessageLocked(refK, "c")).toBe(false);
        expect(state(chat)).toEqual(none);

        // Another job's chat event names a new owner of a message job C streams into: C's state goes,
        // and the new owner's placeholder lock keeps the message locked.
        apply("C", accepted("C", "g6", "a"));
        expect(state(chat)).toEqual({ messageId: "a", mode: "strong" });
        revision = bumped(revision, 1);
        apply("D", chatEvent("D", [{ messageId: "a", generationId: "g7", seq: 0 }], { revision }));
        expect(chat.isMessageLocked(refK, "a")).toBe(true);
        expect(state(chat)).toEqual(none);
    });

    it("is cleared by a release in a copy local work keeps out (the lock goes all the same)", async () => {
        const { fake, chat, chatEvent, copyWith, apply, accepted } = await boot();
        apply("J", accepted("J", "g1"));
        expect(state(chat)).toEqual({ messageId: "b", mode: "off" });
        chat.setChatMeta(refK, { note: "local" });
        const revision = bumped(fake.chat("c", "k")!.revision, 1);
        apply("J", chatEvent("J", [], { revision, data: copyWith("b", "FINAL") }));
        expect(chat.isMessageLocked(refK, "b")).toBe(false);
        expect(state(chat)).toEqual(none);
    });
});

describe("a refusal for a generating message", () => {
    const lockB = (fake: StoreBackedServer) => {
        fake.lock!.addToken("T");
        fake.lock!.acquire(B, { jobId: "J", generationId: "g1", token: "T" });
    };

    it("shows the localized generation message when a blocked save prevents character trash or restore", async () => {
        const { fake, sync, chat } = await boot();
        lockB(fake);
        chat.setMessageText(refK, "b", "locked");
        chat.setMessageText(refK, "a", "waiting");
        expect(await sync.trashCharacter("c")).toBe(false);
        expect(alerts.normal).toHaveBeenCalledWith("generating");
        expect(alerts.error).not.toHaveBeenCalled();
        for (const action of [sync.trashCharacter, sync.restoreCharacter]) {
            alerts.error.mockClear();
            expect(await action("c")).toBe(false);
            expect(alerts.error).toHaveBeenCalledExactlyOnceWith("generating");
        }
        expect(fake.requests.some(({ path }) => path.startsWith("/api/character-trash/"))).toBe(false);
    });

    it("drops a refused edit of the locked message (also one queued meanwhile) and retries the other message's edit once after JOB_RETRY_MS without polling, shows each notice once, refuses a flush meanwhile, and the job's final reply wins", async () => {
        const { fake, sync, chat, text, mirrorChat, unloadWarning } = await boot();
        lockB(fake);
        const timeouts = vi.spyOn(globalThis, "setTimeout");
        chat.setMessageText(refK, "b", "edited");
        chat.setMessageText(refK, "a", "also edited");
        // Another edit of the locked message, queued while the request is outstanding: dropped too.
        fake.beforeNextBatch = () => {
            chat.setMessageText(refK, "b", "later");
        };
        const scope = sync.beginMutationScope();
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        expect(fake.batchCount()).toBe(1);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(alerts.normal.mock.calls.map(([value]) => value).sort()).toEqual(["generating", "reloaded"]);
        expect(alerts.error).not.toHaveBeenCalled();
        // The other message's edit waits (unsaved, held, blocked); the chat is to be read back.
        expect(unloadWarning()).toBe(true);
        expect(chat.chatHydrationHold(refK)).toBe("held");
        expect(chat.isChatStale(refK)).toBe(true);
        // Until that read the mirror shows the dropped edit.
        expect(text("b")).toBe("later");
        // No cycle before the retry: no request (no batch, no read) and no short reschedule of the
        // save loop (the chat module's eviction timer, `trimLoadedChats`, is not the loop's).
        timeouts.mockClear();
        const requests = fake.requests.length;
        await vi.advanceTimersByTimeAsync(4400);
        expect(fake.requests.length).toBe(requests);
        expect(
            timeouts.mock.calls.filter(
                ([fn, delay]) => typeof delay === "number" && delay <= 500 && !String(fn).includes("trimLoadedChats"),
            ),
        ).toEqual([]);
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        expect(fake.batchCount()).toBe(1);
        // The job's final write lands with its token (an ordinary batch while locked is refused), then
        // the job ends: the retry at the deadline carries the other edit only.
        fake.store.applyChanges(
            {
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: fake.chat("c", "k")!.revision,
                        ops: [{ op: "setText", id: "b", text: "FINAL" }],
                    },
                ],
            },
            { epoch: fake.store.epoch(), jobToken: "T" },
        );
        expect(fake.texts("c", "k")).toEqual(["A", "FINAL", "C"]);
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(1200);
        expect(fake.batchCount()).toBe(2);
        expect(fake.batchBodies()[1].chats[0].ops).toEqual([expectedTextEdit("a", "A", "also edited")]);
        expect(fake.texts("c", "k")).toEqual(["also edited", "FINAL", "C"]);
        expect(chat.hasUnsavedChatWork()).toBe(false);
        // The retry's stale acknowledgement keeps the mark; the idle read brings the final reply, and
        // the mirror equals the server's copy. Nothing more goes out.
        await vi.advanceTimersByTimeAsync(2000);
        expect(fake.batchCount()).toBe(2);
        expect(text("b")).toBe("FINAL");
        expect(mirrorChat()!.message.map((entry) => entry.data)).toEqual(fake.texts("c", "k"));
        expect(chat.isChatStale(refK)).toBe(false);
        expect(unloadWarning()).toBe(false);
        // A flush under a scope begun before the refusal still reports the discard.
        await expect(sync.flushResources({ scope })).resolves.toEqual({ discarded: ["chats/c/k"], refused: [] });
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
        expect(fake.batchCount()).toBe(2);
        expect(alerts.normal).toHaveBeenCalledTimes(2);
    });

    it("refuses a delete (journaled by an earlier build) of a chat a server job generates in at once as useTrash, not as generating: nothing is held for the job's end, and the list read brings the chat back", async () => {
        const { fake, sync, chat, unloadWarning } = await boot();
        lockB(fake);
        recoverOldDelete(chat, refK);
        // The server refuses every delete op before its lock check: the ordinary conflict path, no retry block.
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: [] });
        expect(fake.batchCount()).toBe(1);
        expect(fake.batchBodies()[0].chats).toEqual([
            expect.objectContaining({ characterId: "c", chatId: "k", ops: [{ op: "delete" }] }),
        ]);
        expect(fake.chat("c", "k")).not.toBeNull();
        expect(alerts.normal.mock.calls.map(([value]) => value)).toEqual(["reloaded"]);
        expect(unloadWarning()).toBe(false);
        await vi.advanceTimersByTimeAsync(4000);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        expect(fake.batchCount()).toBe(1);
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(1600);
        expect(fake.batchCount()).toBe(1);
        expect(fake.order("c")!.ids).toEqual(["k", "j"]);
        expect(chat.hasUnsavedChatWork()).toBe(false);
    });

    async function refuseCharacterDelete({ fake, sync, unloadWarning }: Awaited<ReturnType<typeof boot>>) {
        const characterStore = await import("../characterStore.svelte");
        lockB(fake);
        expect(characterStore.removeCharacter("c")).toBe(true);
        await tick();
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        expect(fake.batchCount()).toBe(1);
        expect(fake.batchBodies()[0].ops).toEqual([
            expect.objectContaining({ kind: "characters", id: "c", delete: true }),
        ]);
        expect(fake.record("characters", "c")).not.toBeNull();
        expect(alerts.normal).toHaveBeenCalledWith("generating");
        expect(unloadWarning()).toBe(true);
        return characterStore;
    }

    it("retries a refused character deletion at five seconds without another edit or flush", async () => {
        const h = await boot();
        const { fake, unloadWarning } = h;
        await refuseCharacterDelete(h);
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(4999);
        expect(fake.batchCount()).toBe(1);
        expect(fake.record("characters", "c")).not.toBeNull();
        expect(unloadWarning()).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(fake.batchCount()).toBe(2);
        expect(fake.batchBodies()[1].ops).toEqual(fake.batchBodies()[0].ops);
        expect(fake.record("characters", "c")).toBeNull();
        expect(fake.chat("c", "k")).toBeNull();
        expect(fake.chat("c", "j")).toBeNull();
        expect(unloadWarning()).toBe(false);
    });

    it("undoes a refused character deletion and retries the locked chat's replacement after the job ends", async () => {
        const h = await boot();
        const { fake, sync, chat, characters, unloadWarning } = h;
        // Re-adding the character requires a copy with its chats.
        const removed = chat.withChatsCopy(JSON.parse(JSON.stringify(characters()[0])));
        const characterStore = await refuseCharacterDelete(h);
        const timeouts = vi.spyOn(globalThis, "setTimeout");
        await vi.advanceTimersByTimeAsync(4000);
        expect(fake.batchCount()).toBe(1);
        expect(timeouts.mock.calls.filter(([, delay]) => typeof delay === "number" && delay <= 500)).toEqual([]);
        // Undo: the character is back. Added back through the character module, it also enters the
        // character order (the fixture's order is `[]`), and it is prepared as a creation, which stamps
        // the `creation_date` the fixture's record lacks: the character's write is a field patch of
        // that one stamp on the server's record at its held revision, no delete. The revisions held of
        // its chats stayed through the refused deletion, so the re-added chats are reconciled by id,
        // each sent back as a whole `replace` with a reorder. The job still locks `k`: its replace is
        // refused for the generation (the batch rolls back), kept and blocked until the retry, while
        // the rest of the batch goes out again at once.
        const stored = fake.record("characters", "c")!;
        characterStore.addCharacter(removed);
        await tick();
        await vi.advanceTimersByTimeAsync(2000);
        expect(fake.batchCount()).toBe(3);
        const recordOps = [
            expect.objectContaining({ kind: "characterOrder", id: "main", data: ["c"] }),
            {
                kind: "characters",
                id: "c",
                baseRevision: stored.revision,
                patch: { set: { creation_date: expect.any(Number) }, remove: [] },
            },
        ];
        const replaceOf = (chatId: string) =>
            expect.objectContaining({ chatId, ops: [expect.objectContaining({ op: "replace" })] });
        const reorder = [expect.objectContaining({ characterId: "c", ids: ["k", "j"] })];
        expect(fake.batchBodies().slice(1)).toEqual([
            { ops: recordOps, chats: [replaceOf("k"), replaceOf("j")], chatOrders: reorder },
            { ops: recordOps, chats: [replaceOf("j")], chatOrders: reorder },
        ]);
        expect(fake.record("characters", "c")!.data).toEqual({ ...stored.data, creation_date: expect.any(Number) });
        expect(fake.order("c")!.ids).toEqual(["k", "j"]);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        expect(fake.batchCount()).toBe(3);
        expect(chat.hasUnsavedChatWork()).toBe(true);
        expect(unloadWarning()).toBe(true);
        expect(alerts.error).not.toHaveBeenCalled();
        // The job ends: the retry sends `k`'s replace alone.
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(5500);
        expect(fake.batchCount()).toBe(4);
        expect(fake.batchBodies()[3]).toEqual({ ops: [], chats: [replaceOf("k")], chatOrders: [] });
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(4);
        expect({
            chatWork: chat.hasUnsavedChatWork(),
            refresh: chat.hasIdleRefresh(),
            idle: chat.idleChatRefreshes(),
            deferred: chat.deferredReloads(),
            mirror: characters().map((entry: any) => [entry.chaId, entry.chats.map((c: any) => c.id)]),
            held: chat.heldChatRevision(refK),
        }).toEqual({
            chatWork: false,
            refresh: false,
            idle: [],
            deferred: [],
            mirror: [["c", ["k", "j"]]],
            held: fake.chat("c", "k")!.revision,
        });
        expect(unloadWarning()).toBe(false);
        // Deleted again, with no job in the way: the deletion lands with its chats.
        expect(characterStore.removeCharacter("c")).toBe(true);
        await tick();
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(fake.record("characters", "c")).toBeNull();
        expect(fake.chat("c", "k")).toBeNull();
        expect(unloadWarning()).toBe(false);
    });

    it("handles an ordinary conflict and a generating refusal in one batch: the record reloads with its notice, the locked edit is dropped and the other message's edit waits", async () => {
        const { fake, sync, chat, settings, text } = await boot();
        lockB(fake);
        settings.ui.theme = "mine";
        fake.set("ui", "main", { ...(fake.record("ui", "main")!.data as object), theme: "theirs" });
        chat.setMessageText(refK, "b", "edited");
        chat.setMessageText(refK, "a", "mine");
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        expect(settings.ui.theme).toBe("theirs");
        expect(alerts.normal.mock.calls.map(([text]) => text).sort()).toEqual(["generating", "reloaded"]);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(5500);
        expect(fake.texts("c", "k")).toEqual(["mine", "B", "C"]);
        // The chat's read after the retry puts the server's reply back in the mirror.
        await vi.advanceTimersByTimeAsync(2000);
        expect(text("b")).toBe("B");
        expect(chat.hasUnsavedChatWork()).toBe(false);
    });
});

// A chat another device deleted while this tab generates in a sibling chat of the same character.
// Its conflicting edit is discarded with the notice at once, although the character's list read
// waits for the job; the list read after the job reports what it discards.
describe("a sibling chat deleted during this tab's generation", () => {
    const refJ = { chaId: "c", chatId: "j" };
    const mirrorIds = (chat: ChatModule) => chat.chatList("c").map((entry) => entry.id);
    const deleteJ = (fake: StoreBackedServer) => fake.deleteChatForever("c", "j");

    it("discards the edit with the notice at once, and after the job reports a later edit discarded by the list read", async () => {
        const { fake, sync, chat } = await boot();
        chat.applyServerGeneration(refK, { jobId: "J", messageId: "b", generationId: "g", text: "streamed", seq: 0 });
        deleteJ(fake);
        chat.setChatMeta(refJ, { note: "edit of a chat gone on the server" });
        const result = await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        expect(result.discarded).toEqual(["chats/c/j"]);
        expect(alerts.normal.mock.calls.map(([value]) => value)).toEqual(["reloaded"]);
        // The list read waits for the job: the chat is still shown.
        expect(mirrorIds(chat)).toEqual(["k", "j"]);
        expect(chat.isCharacterGenerating("c")).toBe(true);
        const scope = sync.beginMutationScope();
        chat.setChatMeta(refJ, { note: "later edit" });
        chat.endServerJob("J");
        // The flush settles the captured edit; the list read runs in the background queue after it.
        await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        const after = await sync.flushResources({ scope });
        expect(after.discarded).toEqual(["chats/c/j"]);
        expect(alerts.normal.mock.calls.map(([value]) => value)).toEqual(["reloaded", "reloaded"]);
        expect(mirrorIds(chat)).toEqual(["k"]);
        expectNoChatWork(chat);
    });

    it("discards nothing more at the list read after the job when nothing was edited meanwhile", async () => {
        const { fake, sync, chat } = await boot();
        chat.applyServerGeneration(refK, { jobId: "J", messageId: "b", generationId: "g", text: "streamed", seq: 0 });
        deleteJ(fake);
        chat.setChatMeta(refJ, { note: "edit of a chat gone on the server" });
        await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        expect(alerts.normal).toHaveBeenCalledTimes(1);
        const scope = sync.beginMutationScope();
        chat.endServerJob("J");
        // Nothing is left to save: the background queue reads the list after the job.
        await vi.advanceTimersByTimeAsync(1000);
        const after = await sync.flushResources({ scope });
        expect(after.discarded).toEqual([]);
        expect(alerts.normal).toHaveBeenCalledTimes(1);
        expect(mirrorIds(chat)).toEqual(["k"]);
        expectNoChatWork(chat);
    });
});

// A group the server refused for a generating message names the locked messages it targets
// (`messageIds`); the edits of those messages are dropped (the flush report, the reload notice, the
// chat marked stale and read back when idle) instead of being retried over the finished reply,
// while the rest of the group waits for the retry. The reroll's rollback (`restoreUnsentRemoval`)
// puts a removed tail back while its `remove` is still pending.
describe("a refused edit of the locked message is dropped", () => {
    const lockB = (fake: StoreBackedServer) => {
        fake.lock!.addToken("T");
        fake.lock!.acquire(B, { jobId: "J", generationId: "g1", token: "T" });
    };
    /** The job's own write of its message (its token), as the final checkpoint of a reply. */
    const ownerWrite = (fake: StoreBackedServer, id: string, value: string) => {
        fake.store.applyChanges(
            {
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: fake.chat("c", "k")!.revision,
                        ops: [{ op: "setText", id, text: value }],
                    },
                ],
            },
            { epoch: fake.store.epoch(), jobToken: "T" },
        );
    };
    /** The chat as the server holds it: ids and texts. */
    const serverRows = (fake: StoreBackedServer, chatId = "k") =>
        (fake.chat("c", chatId)?.data.message ?? []).map((entry) => [entry.chatId, entry.data]);

    it("a group that only edits the locked message: dropped at once, no retry block, nothing unsaved, the flush and a scope report the discard, and the idle read restores the server's reply", async () => {
        const { fake, sync, chat, text, mirrorChat, unloadWarning } = await boot();
        lockB(fake);
        chat.setMessageText(refK, "b", "edited");
        const scope = sync.beginMutationScope();
        await expect(sync.flushResources()).resolves.toEqual({ discarded: ["chats/c/k"], refused: [] });
        expect(fake.batchCount()).toBe(1);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(alerts.normal.mock.calls.map(([value]) => value).sort()).toEqual(["generating", "reloaded"]);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(chat.chatJobRetryAt()).toBeNull();
        expect(chat.chatHydrationHold(refK)).toBe("none");
        expect(chat.hasUnsavedChatWork()).toBe(false);
        expect(unloadWarning()).toBe(false);
        // The idle read (the job still running: the server's current copy) replaces the dropped edit.
        expect(chat.idleChatRefreshes()).toEqual([refK]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(text("b")).toBe("B");
        expect(chat.isChatStale(refK)).toBe(false);
        expect(mirrorChat()!.message.map((entry) => [entry.chatId, entry.data])).toEqual(serverRows(fake));
        expect(fake.batchCount()).toBe(1);
        await expect(sync.flushResources({ scope })).resolves.toEqual({ discarded: ["chats/c/k"], refused: [] });
        // After the job: its final reply stands, no edit lands over it.
        ownerWrite(fake, "b", "FINAL");
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(6000);
        expect(fake.texts("c", "k")).toEqual(["A", "FINAL", "C"]);
        expect(fake.batchCount()).toBe(1);
    });

    it("keeps the discard when an unrelated conflict's read fails: the locked edit does not go out again after the job, the other edit waits for the retry, the record recovers later", async () => {
        const { fake, sync, chat, settings, text } = await boot();
        lockB(fake);
        settings.ui.theme = "mine";
        fake.set("ui", "main", { ...(fake.record("ui", "main")!.data as object), theme: "theirs" });
        chat.setMessageText(refK, "b", "edited");
        chat.setMessageText(refK, "a", "also edited");
        // The read-back of the record conflict fails (a network error) after the 409.
        fake.failNext = { status: 0, times: 1, match: (path) => path === "/api/resources/read" };
        // The flush would retry the failed read after its backoff, but the chat edit it must save is
        // held for the job: it rejects at once as generation-blocked.
        await expect(sync.flushResources()).rejects.toMatchObject({
            name: "GenerationBlockedError",
            chats: [refK],
        });
        expect(fake.failNext).toBeNull();
        expect(fake.batchCount()).toBe(1);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(settings.ui.theme).toBe("mine");
        // The generating recovery ran before the read: the locked edit is dropped, the other edit
        // held and blocked, the chat marked stale, both notices shown.
        expect(chat.chatHydrationHold(refK)).toBe("held");
        expect(chat.isChatStale(refK)).toBe(true);
        expect(alerts.normal.mock.calls.map(([value]) => value).sort()).toEqual(["generating", "reloaded"]);
        // The job's final write, then its end: the retry carries the other edit only.
        ownerWrite(fake, "b", "FINAL");
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(6000);
        expect(fake.texts("c", "k")).toEqual(["also edited", "FINAL", "C"]);
        expect(fake.batchBodies().flatMap((body) => body.chats.flatMap((group: any) => group.ops))).toEqual([
            expectedTextEdit("b", "B", "edited"),
            expectedTextEdit("a", "A", "also edited"),
            expectedTextEdit("a", "A", "also edited"),
        ]);
        // The record conflict recovered on a later cycle, and the chat's read brought the final reply.
        expect(settings.ui.theme).toBe("theirs");
        await vi.advanceTimersByTimeAsync(2000);
        expect(text("b")).toBe("FINAL");
        expect(chat.hasUnsavedChatWork()).toBe(false);
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
    });

    it("an owner whose follow of its own job was lost: the lock released locally, its edit of the generating reply is refused and dropped, and the final reply wins", async () => {
        const { fake, sync, chat, transport, apply, accepted, text, locked } = await boot();
        lockB(fake);
        apply("J", accepted("J", "g1"));
        expect(locked("b")).toBe(true);
        // The follow ended `lost`: the tab releases the job's locks while the server job continues.
        transport.releaseGenerationJob("J");
        expect(locked("b")).toBe(false);
        await vi.advanceTimersByTimeAsync(1000);
        chat.setMessageText(refK, "b", "edited");
        await expect(sync.flushResources()).resolves.toEqual({ discarded: ["chats/c/k"], refused: [] });
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(alerts.normal.mock.calls.map(([value]) => value).sort()).toEqual(["generating", "reloaded"]);
        ownerWrite(fake, "b", "FINAL");
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(6000);
        expect(fake.texts("c", "k")).toEqual(["A", "FINAL", "C"]);
        expect(text("b")).toBe("FINAL");
        expect(fake.batchCount()).toBe(1);
    });

    // Undo Reroll swaps the last reply for the one it had replaced, which then holds what the leaving one had cost.
    describe("Undo Reroll of a reply that another device continues", () => {
        const figures = (tokens: number) => ({
            usage: {
                inputTokens: tokens,
                uncachedInputTokens: tokens,
                cacheReadTokens: 0,
                outputTokens: 0,
                totalTokens: tokens,
                calls: 1,
                source: "provider" as const,
            },
        });
        const reply = (id: string, text: string, tokens: number, discarded?: number): Message => ({
            ...m(id, text, "char"),
            generationInfo: figures(tokens),
            scriptstateCheckpoint: { before: {}, after: { $last: id } },
            ...(discarded ? { discarded: figures(discarded) } : {}),
        });

        /** `k` ends in `r3`, the third reply to its last message, and the lock of its Continue has not reached this tab. */
        async function thirdReply() {
            const booted = await boot();
            const { fake, chat } = booted;
            const last = reply("r3", "Third.", 400, 300);
            const store = (ops: ChatOp[], jobToken?: string) =>
                fake.store.applyChanges(
                    { chats: [{ characterId: "c", chatId: "k", baseRevision: fake.chat("c", "k")!.revision, ops }] },
                    { epoch: fake.store.epoch(), ...(jobToken ? { jobToken } : {}) },
                );
            store([
                { op: "append", messages: [last], anchor: { end: true } },
                { op: "meta", merge: { scriptstate: { $last: "r3" } } },
            ]);
            const { revision, data } = fake.chat("c", "k")!;
            chat.hydrateChat({ characterId: "c", id: "k", revision, data });
            const { createRerollHistory } = await import("../../process/rerollHistory");
            const history = createRerollHistory();
            history.begin(refK, "c", [
                { ...m("n", "A note", "char"), isComment: true },
                reply("r1", "First reply,\n\nin two parts.", 100),
                m("s", "A line of a script", "char"),
            ]);
            history.record(refK, "c", [reply("r2", "<Thoughts>\nHm.\n</Thoughts>\n\nSecond.", 200, 100)]);
            history.record(refK, "c", chat.findChat(refK)!.message.slice(-1));
            fake.lock!.addToken("T");
            fake.lock!.acquire({ ...B, messageId: "r3" }, { jobId: "J", generationId: "g1", token: "T" });
            /** The job's end: the longer reply, with one more request. */
            const finish = async () => {
                store(
                    [
                        { op: "setMessage", message: { ...last, data: "Third, longer.", ...paid(1200) } },
                        { op: "meta", merge: { scriptstate: { $last: "r3, longer" } } },
                    ],
                    "T",
                );
                fake.lock!.endJob("T");
                await vi.advanceTimersByTimeAsync(8000);
            };
            const paid = (tokens: number) => ({ generationInfo: figures(tokens) });
            const cost = () => sumFigures(fake.chat("c", "k")!.data.message.flatMap(messageFigures)).usage?.inputTokens;
            return { ...booted, history, finish, cost };
        }
        /** The notices about the chat, without the one about the running job. */
        const notices = () =>
            alerts.normal.mock.calls.map(([value]) => value).filter((value) => value !== "generating");

        it.each([
            { presses: 1, back: "Second." },
            { presses: 2, back: "First reply, in two parts." },
        ])(
            "after $presses press(es): the reply that was to come back is named and not added",
            async ({ presses, back }) => {
                const { fake, sync, chat, history, ids, finish, cost } = await thirdReply();
                for (let i = 0; i < presses; i++) expect(history.back(refK)).toBe(true);
                await expect(sync.flushResources()).resolves.toEqual({ discarded: ["chats/c/k"], refused: [] });
                expect(notices()).toEqual([
                    expect.stringMatching(
                        new RegExp(`^Not saved in K:\\n- Reply brought back: ${back}\\n\\nCopy it now:\\n`),
                    ),
                ]);
                expect(chat.hasUnsavedChatWork()).toBe(false);
                await finish();
                expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "Third, longer."]);
                expect(ids()).toEqual(["a", "b", "c", "r3"]);
                expect(fake.chat("c", "k")!.data.scriptstate).toEqual({ $last: "r3, longer" });
                // Every request once: 1200 for the reply and 300 for the two that it replaced.
                expect(cost()).toBe(1500);
                expect(notices()).toHaveLength(1);
                expect(fake.batchCount()).toBe(1);
            },
        );

        it("keeps what was typed after the press", async () => {
            const { fake, sync, chat, history, finish, cost } = await thirdReply();
            expect(history.back(refK)).toBe(true);
            chat.appendMessage(refK, m("typed", "My next line"));
            chat.setMessageText(refK, "a", "Also mine");
            await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
            await finish();
            expect(fake.texts("c", "k")).toEqual(["Also mine", "B", "C", "Third, longer.", "My next line"]);
            expect(fake.chat("c", "k")!.data.scriptstate).toEqual({ $last: "r3, longer" });
            expect(cost()).toBe(1500);
            expect(chat.hasUnsavedChatWork()).toBe(false);
        });
    });

    describe("the reroll's rollback (`restoreUnsentRemoval`)", () => {
        /** `k` with two replies after its user message `c`, saved; the screen's reroll removes them. */
        const withReplies = async () => {
            const booted = await boot();
            const { fake, sync, chat, mirrorChat } = booted;
            chat.appendMessage(refK, [m("d", "D", "char"), m("e", "E", "char")]);
            await sync.flushResources();
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "D", "E"]);
            const { editChatSync } = await import("../chatEdits");
            /** The screen's reroll removal: the tail after `anchor` goes through `editChatSync`; returns the removed copies. */
            const removeTail = (anchor: string) => {
                const messages = mirrorChat()!.message;
                const index = messages.findIndex((entry) => entry.chatId === anchor);
                const removed = JSON.parse(JSON.stringify(messages.slice(index + 1)));
                editChatSync(refK, (draft) => {
                    draft.message = draft.message.slice(0, index + 1);
                });
                return removed;
            };
            return { ...booted, removeTail };
        };

        it("a bulk removal refused for a locked reply is withdrawn whole and the replies come back: nothing unsaved or blocked, no write, and the chat read back equals the server's", async () => {
            const { fake, sync, chat, ids, mirrorChat, removeTail, unloadWarning } = await withReplies();
            fake.lock!.addToken("T");
            fake.lock!.acquire({ ...B, messageId: "d" }, { jobId: "J", generationId: "g1", token: "T" });
            const owner = chat.chatOwnerToken("c");
            const removed = removeTail("c");
            expect(ids()).toEqual(["a", "b", "c"]);
            // The send's flush: the bulk `remove` is refused (kept, blocked), nothing dropped.
            await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "D", "E"]);
            expect(chat.chatHydrationHold(refK)).toBe("held");
            expect(alerts.normal.mock.calls.map(([value]) => value)).toEqual(["generating"]);
            expect(chat.restoreUnsentRemoval(refK, owner, "c", removed)).toBe(true);
            expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
            expect(chat.hasUnsavedChatWork()).toBe(false);
            expect(chat.chatHydrationHold(refK)).toBe("none");
            expect(chat.chatJobRetryAt()).toBeNull();
            expect(unloadWarning()).toBe(false);
            // Nothing left to restore.
            expect(chat.restoreUnsentRemoval(refK, owner, "c", removed)).toBe(false);
            // The idle read brings the server's copy; nothing goes out (the refused request was the
            // last batch), also after the job.
            const batches = fake.batchCount();
            await vi.advanceTimersByTimeAsync(2000);
            expect(mirrorChat()!.message.map((entry) => [entry.chatId, entry.data])).toEqual(serverRows(fake));
            expect(chat.isChatStale(refK)).toBe(false);
            fake.lock!.endJob("T");
            await vi.advanceTimersByTimeAsync(6000);
            expect(fake.batchCount()).toBe(batches);
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "D", "E"]);
            await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
        });

        it("a single removal of a locked reply is dropped by the save (nothing pending to withdraw): the rollback restores nothing and the chat's read brings the reply back", async () => {
            const { fake, sync, chat, ids, removeTail } = await withReplies();
            fake.lock!.addToken("T");
            fake.lock!.acquire({ ...B, messageId: "e" }, { jobId: "J", generationId: "g1", token: "T" });
            const owner = chat.chatOwnerToken("c");
            const removed = removeTail("d");
            expect(ids()).toEqual(["a", "b", "c", "d"]);
            await expect(sync.flushResources()).resolves.toEqual({ discarded: ["chats/c/k"], refused: [] });
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "D", "E"]);
            expect(chat.restoreUnsentRemoval(refK, owner, "d", removed)).toBe(false);
            expect(ids()).toEqual(["a", "b", "c", "d"]);
            await vi.advanceTimersByTimeAsync(2000);
            expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
            expect(chat.hasUnsavedChatWork()).toBe(false);
        });

        it("withdraws only the last matching removal, and only as the queue's final op: an older identical removal stays, and a removal followed by another op is left alone", async () => {
            const { fake, sync, chat, ids, mirrorChat, removeTail } = await withReplies();
            // The chat waits for a retry (an edit of another message kept behind a dropped one), so
            // nothing is taken meanwhile.
            lockB(fake);
            chat.setMessageText(refK, "b", "edited");
            chat.setMessageText(refK, "a", "mine");
            await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
            const owner = chat.chatOwnerToken("c");
            // A first removal of `e` (not this reroll's), `e` put back by another edit, then the reroll's removal.
            removeTail("d");
            chat.appendMessage(refK, m("e", "E", "char"));
            const removed = removeTail("d");
            expect(ids()).toEqual(["a", "b", "c", "d"]);
            expect(chat.restoreUnsentRemoval(refK, owner, "d", removed)).toBe(true);
            expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
            // The older removal and the re-append still go out at the retry, in order, with the edit.
            fake.lock!.endJob("T");
            await vi.advanceTimersByTimeAsync(6000);
            expect(fake.batchBodies().at(-1).chats[0].ops).toEqual([
                expectedTextEdit("a", "A", "mine"),
                expectedRemoval("e", "E"),
                {
                    op: "append",
                    messages: [expect.objectContaining({ chatId: "e", data: "E" })],
                    anchor: { end: true },
                },
            ]);
            expect(fake.texts("c", "k")).toEqual(["mine", "B", "C", "D", "E"]);
            await vi.advanceTimersByTimeAsync(2000);
            expect(mirrorChat()!.message.map((entry) => [entry.chatId, entry.data])).toEqual(serverRows(fake));
            expect(chat.hasUnsavedChatWork()).toBe(false);
            // A removal followed by another op is not this reroll's to withdraw.
            const again = removeTail("d");
            chat.setChatMeta(refK, { note: "after" });
            expect(chat.restoreUnsentRemoval(refK, chat.chatOwnerToken("c"), "d", again)).toBe(false);
            expect(ids()).toEqual(["a", "b", "c", "d"]);
            // Nor one under another owner lifetime, or with the anchor no longer last.
            const third = removeTail("c");
            expect(chat.restoreUnsentRemoval(refK, "0/999", "c", third)).toBe(false);
            expect(chat.restoreUnsentRemoval(refK, chat.chatOwnerToken("c"), "b", third)).toBe(false);
            expect(ids()).toEqual(["a", "b", "c"]);
            await sync.flushResources();
            expect(fake.texts("c", "k")).toEqual(["mine", "B", "C"]);
        });

        it("while an earlier group of the chat is in flight (the flush refused for another chat's wait): the emptied entry is settled once that group lands, and the chat is read back", async () => {
            const { fake, sync, chat, ids, mirrorChat, removeTail } = await withReplies();
            const refJ = { chaId: "c", chatId: "j" };
            // Chat j waits for a retry: its edit of y is kept behind a dropped edit of the locked x.
            chat.appendMessage(refJ, [m("x", "X", "char"), m("y", "Y", "char")]);
            await sync.flushResources();
            fake.lock!.addToken("T");
            fake.lock!.acquire({ ...B, chatId: "j", messageId: "x" }, { jobId: "J", generationId: "g1", token: "T" });
            chat.setMessageText(refJ, "x", "mine");
            chat.setMessageText(refJ, "y", "mine");
            await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
            const batches = fake.batchCount();
            // An edit of k goes out on the loop's own cycle and is held on the server.
            fake.holdNextBatch = true;
            chat.setMessageText(refK, "a", "edited");
            await vi.advanceTimersByTimeAsync(1000);
            expect(fake.releaseBatch).not.toBeNull();
            expect(chat.chatHydrationHold(refK)).toBe("saving");
            // The reroll: the tail goes, the send's flush is refused at once (j waits), the rollback
            // puts it back while the earlier group is still in flight.
            const owner = chat.chatOwnerToken("c");
            const removed = removeTail("c");
            await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
            expect(fake.releaseBatch).not.toBeNull();
            expect(chat.restoreUnsentRemoval(refK, owner, "c", removed)).toBe(true);
            expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
            expect(chat.chatHydrationHold(refK)).toBe("saving");
            expect(chat.idleChatRefreshes()).toEqual([]);
            fake.releaseBatch!();
            await vi.advanceTimersByTimeAsync(2000);
            expect(fake.batchCount()).toBe(batches + 1);
            expect(fake.texts("c", "k")).toEqual(["edited", "B", "C", "D", "E"]);
            // Its earlier group landed: the emptied entry was settled, the chat read back.
            expect(chat.chatHydrationHold(refK)).toBe("none");
            expect(chat.isChatStale(refK)).toBe(false);
            expect(mirrorChat()!.message.map((entry) => [entry.chatId, entry.data])).toEqual(serverRows(fake));
            // Only j's blocked work is still unsaved; it lands at the retry.
            expect(chat.hasUnsavedChatWork()).toBe(true);
            fake.lock!.endJob("T");
            await vi.advanceTimersByTimeAsync(6000);
            expect(fake.texts("c", "j")).toEqual(["X", "mine"]);
            expect(chat.hasUnsavedChatWork()).toBe(false);
            expect(fake.texts("c", "k")).toEqual(["edited", "B", "C", "D", "E"]);
        });
    });
});

// The job chat's `chatPatch` (`hydrateChatPatch`, through `applyPatchHydration` and the transport's
// `applyGenerationEvent`): the change between two stored revisions, applied only to a mirror that
// holds exactly the patch's base or its revision and has no local work, with the job's lock handling
// of a whole hydration; otherwise the chat is marked for an idle refresh (`busy`, `mismatch`).
