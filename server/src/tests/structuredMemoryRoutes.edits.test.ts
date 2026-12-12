// @vitest-environment node
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
    memoryAnchorState,
    STRUCTURED_MEMORY_LIMITS,
    normalizeStructuredMemorySettings,
} from "../../../shared/structuredMemory.ts";
import { expect, it, vi } from "vitest";
import type { RunningJob } from "../jobs/generationJobs.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import type { MemoryEvent, MemoryPage, MemoryThread } from "../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { greetingSourceHash, messageSourceHash } from "../data/memoryStore.ts";
import { createVectorCache } from "../data/vectorCache.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import { readRecordSet } from "../prompt/memory/structured/rebuild.ts";
import { reconcileEvents } from "../prompt/memory/structured/reconcile.ts";
import { retrieveLanes } from "../prompt/memory/structured/retrieve.ts";
import {
    cleanups,
    characterId,
    chatId,
    base,
    chat,
    page,
    event,
    answer,
    server,
    deferred,
    bindChat,
    stageRun,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

setupStructuredMemoryRoutes();

const compactHash = (body: string) => createHash("sha256").update(body).digest("hex");

it.each([false, true])(
    "applies manual compaction preserving evidence and correction ownership (corrected=%s)",
    async (corrected) => {
        const s = await server();
        // Imported sections may exceed the editor cap; a still-oversized shorter answer is valid.
        const original = page("p", "x".repeat(5000));
        Object.assign(original.sections[0], {
            provenance: ["opening"],
            sources: [{ messageId: "m", hash: "kept", index: 3 }],
            unsupported: true,
            ...(corrected ? { userCorrected: true } : {}),
        });
        const revision = s.write({ pages: [original] });
        const body = "y".repeat(4500);
        const edited = await answer(
            await s.json(`${base}/edits`, {
                revision,
                edit: {
                    kind: "sectionCompact",
                    pageId: "p",
                    heading: "Facts",
                    expectedBodyHash: compactHash(original.sections[0].body),
                    body,
                    ...(corrected ? { allowUserCorrected: true } : {}),
                },
            }),
        );
        const expected = {
            ...original,
            sections: [{ ...original.sections[0], body, updatedAt: Date.now() }],
            history: [
                ...original.history,
                {
                    id: expect.any(String),
                    heading: "Facts",
                    before: {
                        body: original.sections[0].body,
                        provenance: ["opening"],
                        sources: original.sections[0].sources,
                    },
                    kind: "edit",
                    highlighted: false,
                    at: Date.now(),
                },
            ],
        };
        expect(edited).toEqual({ revision: expect.any(String), kind: "pages", data: expected });
        expect(edited.revision).not.toBe(revision);
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
            revision: edited.revision,
            data: expected,
        });
        if (!corrected) expect(edited.data.sections[0]).not.toHaveProperty("userCorrected");
        const historyId = edited.data.history.at(-1).id;
        await answer(await s.json(`${base}/revert`, { revision: edited.revision, pageId: "p", historyId }), 400);
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
            revision: edited.revision,
            data: expected,
        });
    },
);

it("refuses a compact apply with a changed body hash even at the current memory revision", async () => {
    const s = await server();
    const original = page("p", "The gate was closed.");
    s.write({ pages: [original] });
    const changed = { ...original, sections: [{ ...original.sections[0], body: "The gate has opened." }] };
    const revision = s.write({ pages: [changed] });
    const result = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "sectionCompact",
                pageId: "p",
                heading: "Facts",
                expectedBodyHash: compactHash(original.sections[0].body),
                body: "Closed.",
            },
        }),
        409,
    );
    expect(result).toMatchObject({ reason: "changed" });
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({ revision, data: changed });
});

it.each(["scene", "trashed", "locked", "disputed", "userCorrected", "equal", "longer"] as const)(
    "refuses compact apply for %s without changing the stored page",
    async (reason) => {
        const s = await server();
        const original = page("p", "The gate was closed.");
        if (reason === "scene") original.type = "scene";
        if (reason === "trashed") original.trashedAt = 1;
        if (reason === "locked" || reason === "disputed" || reason === "userCorrected")
            original.sections[0][reason] = true;
        const revision = s.write({ pages: [original] });
        const body =
            reason === "equal"
                ? original.sections[0].body
                : reason === "longer"
                  ? original.sections[0].body + " Still closed."
                  : "Closed.";
        await answer(
            await s.json(`${base}/edits`, {
                revision,
                edit: {
                    kind: "sectionCompact",
                    pageId: "p",
                    heading: "Facts",
                    expectedBodyHash: compactHash(original.sections[0].body),
                    body,
                },
            }),
            400,
        );
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({ revision, data: original });
    },
);

it("applies only a closed edit to stored evidence and records the replaced locked body", async () => {
    const s = await server();
    const original = page("p", "The gate was closed.");
    Object.assign(original.sections[0], {
        provenance: ["opening"],
        sources: [{ messageId: "m", hash: "kept-hash", index: 3 }],
        locked: true,
        unsupported: true,
        disputed: true,
    });
    original.history = [{ id: "prior", heading: "Facts", before: null, kind: "edit", highlighted: false, at: 1 }];
    let revision = s.write({ pages: [original] });
    const edited = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "section",
                pageId: "p",
                heading: "Facts",
                body: "The gate is open.",
                id: "forged",
                type: "scene",
                history: [],
                provenance: [],
                sources: [],
                locked: false,
                unsupported: false,
                eventId: "forged",
                sections: [],
            },
            data: { ...original, id: "forged" },
        }),
    );
    expect(edited.kind).toBe("pages");
    expect(edited.revision).not.toBe(revision);
    const { disputed: _disputed, ...kept } = original.sections[0];
    const expected = {
        ...original,
        sections: [{ ...kept, body: "The gate is open.", userCorrected: true, updatedAt: Date.now() }],
        history: [
            ...original.history,
            {
                id: expect.any(String),
                heading: "Facts",
                before: {
                    body: "The gate was closed.",
                    provenance: ["opening"],
                    sources: original.sections[0].sources,
                },
                kind: "edit",
                highlighted: false,
                at: Date.now(),
            },
        ],
    };
    expect(edited.data).toEqual(expected);
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
        revision: edited.revision,
        data: expected,
    });
    expect((await answer(await s.request(base))).pages.map((row: MemoryPage) => row.id)).toEqual(["p"]);
    revision = edited.revision;
    for (const body of [" \n\t", "x".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars + 1)]) {
        await answer(
            await s.json(`${base}/edits`, { revision, edit: { kind: "section", pageId: "p", heading: "Facts", body } }),
            400,
        );
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({ revision, data: expected });
    }
});

it("persists event corrections and releases without reading poisoned chat data and refuses retracted text edits", async () => {
    const s = await server();
    const original: MemoryEvent = {
        ...event("e"),
        sources: [{ messageId: "gone", index: 2, hash: "recorded" }],
        status: "stale",
        keptState: "accepted sources",
        rerecord: true,
        grade: 3,
    };
    const retracted: MemoryEvent = { ...event("retired"), status: "retracted" };
    let revision = s.write({ events: [original, retracted] });
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    try {
        // A chat-source read must fail, but event text writes need only the stored event.
        db.prepare(
            "UPDATE chatMetadata SET meta = ? WHERE chatSeq = (SELECT seq FROM chats WHERE characterId = ? AND id = ?)",
        ).run("invalid JSON", characterId, chatId);
        expect(() => s.store.readChatSource(characterId, chatId)).toThrow(SyntaxError);
        const edit = { kind: "eventText", eventId: "e", title: "  Gate closed  ", summary: "\nIt stayed shut.\n" };
        const corrected = { ...original, title: "Gate closed", summary: "\nIt stayed shut.\n", userCorrected: true };
        const saved = await answer(await s.json(`${base}/edits`, { revision, edit }));
        expect(saved).toEqual({ revision: expect.any(String), kind: "events", data: corrected });
        expect(saved.revision).not.toBe(revision);
        revision = saved.revision;
        expect(await answer(await s.request(`${base}/records/events/e`))).toEqual({ revision, data: corrected });
        expect(await answer(await s.json(`${base}/edits`, { revision, edit }))).toEqual(saved);

        const release = { kind: "eventRelease", eventId: "e" };
        const released = { ...original, title: "Gate closed", summary: "\nIt stayed shut.\n" };
        const unmarked = await answer(await s.json(`${base}/edits`, { revision, edit: release }));
        expect(unmarked).toEqual({ revision: expect.any(String), kind: "events", data: released });
        expect(unmarked.revision).not.toBe(revision);
        revision = unmarked.revision;
        expect(await answer(await s.request(`${base}/records/events/e`))).toEqual({ revision, data: released });
        expect(await answer(await s.json(`${base}/edits`, { revision, edit: release }))).toEqual(unmarked);
        await answer(await s.json(`${base}/edits`, { revision, edit: { ...edit, eventId: "retired" } }), 400);
        expect(await answer(await s.request(`${base}/records/events/retired`))).toEqual({ revision, data: retracted });
    } finally {
        db.close();
    }
});

it("refuses stale event text and release edits including no-ops without moving the revision", async () => {
    const s = await server();
    const marked = { ...event("marked"), userCorrected: true as const };
    const unmarked = event("unmarked");
    const stale = s.write({ events: [marked, unmarked] });
    const revision = s.write({ pages: [page("new")] });
    for (const edit of [
        { kind: "eventText", eventId: "marked", title: "Changed title", summary: "Changed summary" },
        { kind: "eventText", eventId: "marked", title: marked.title, summary: marked.summary },
        { kind: "eventRelease", eventId: "marked" },
        { kind: "eventRelease", eventId: "unmarked" },
    ]) {
        expect(await answer(await s.json(`${base}/edits`, { revision: stale, edit }), 409)).toMatchObject({ revision });
        for (const data of [marked, unmarked]) {
            expect(await answer(await s.request(`${base}/records/events/${data.id}`))).toEqual({ revision, data });
        }
    }
});

it("fences event corrections and releases during a rebuild without changing the event", async () => {
    const s = await server();
    const marked = { ...event("e"), userCorrected: true as const };
    const revision = s.write({ events: [marked] });
    stageRun(s);
    for (const edit of [
        { kind: "eventText", eventId: "e", title: "Changed title", summary: "Changed summary" },
        { kind: "eventRelease", eventId: "e" },
    ]) {
        expect(await answer(await s.json(`${base}/edits`, { revision, edit }), 409)).toMatchObject({
            reason: "fenced",
        });
        expect(s.store.memory.readRecord(characterId, chatId, "events", "e")).toEqual({ revision, data: marked });
    }
});

it("refuses stale edits including no-ops without writing any record or revision", async () => {
    const s = await server();
    const p = page("p");
    const thread: MemoryThread = { id: "t", title: "Promise", who: [], state: "open" };
    const stale = s.write({ pages: [p], threads: [thread] });
    const current = s.write({ events: [event("new")] });
    const before = await answer(await s.request(base));
    for (const edit of [
        { kind: "section", pageId: "p", heading: "Facts", body: "A rejected correction" },
        { kind: "section", pageId: "p", heading: "Facts", body: p.sections[0].body },
        { kind: "sectionLock", pageId: "p", heading: "Facts", locked: false },
        { kind: "page", pageId: "p", contextMode: "auto" },
        { kind: "thread", threadId: "t", state: "open" },
    ]) {
        expect(await answer(await s.json(`${base}/edits`, { revision: stale, edit }), 409)).toMatchObject({
            revision: current,
        });
        expect(await answer(await s.request(base))).toEqual(before);
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({ revision: current, data: p });
        expect(await answer(await s.request(`${base}/records/threads/t`))).toEqual({ revision: current, data: thread });
    }
    const accepted = await answer(
        await s.json(`${base}/edits`, { revision: current, edit: { kind: "thread", threadId: "t", state: "paused" } }),
    );
    expect(accepted).toEqual({ revision: expect.any(String), kind: "threads", data: { ...thread, state: "paused" } });
    expect(accepted.revision).not.toBe(current);
    expect(await answer(await s.request(`${base}/records/threads/t`))).toEqual({
        revision: accepted.revision,
        data: accepted.data,
    });
});

it("persists a trimmed thread rename with a new revision and keeps that revision for an unchanged title", async () => {
    const s = await server();
    const thread: MemoryThread = { id: "t", title: "Promise", who: [], state: "open" };
    const revision = s.write({ threads: [thread] });
    const title = "The sealed letter";
    const edit = { kind: "thread", threadId: thread.id, title: `  ${title}\n` };
    const renamed = await answer(await s.json(`${base}/edits`, { revision, edit }));

    expect(renamed).toStrictEqual({ revision: expect.any(String), kind: "threads", data: { ...thread, title } });
    expect(renamed.revision).not.toBe(revision);
    const record = { revision: renamed.revision, data: { ...thread, title } };
    expect(await answer(await s.request(`${base}/records/threads/${thread.id}`))).toStrictEqual(record);

    expect(await answer(await s.json(`${base}/edits`, { revision: renamed.revision, edit }))).toStrictEqual({
        ...record,
        kind: "threads",
    });
    expect(await answer(await s.request(`${base}/records/threads/${thread.id}`))).toStrictEqual(record);
});

it("refuses a duplicate unresolved title on a thread rename without changing the record or revision", async () => {
    const s = await server();
    const thread: MemoryThread = { id: "t", title: "Promise", who: [], state: "open" };
    const other: MemoryThread = { ...thread, id: "other", title: "The sealed letter", state: "paused" };
    const revision = s.write({ threads: [thread, other] });
    const edit = { kind: "thread", threadId: thread.id, title: "  THE SEALED LETTER " };

    expect(await answer(await s.json(`${base}/edits`, { revision, edit }), 400)).toStrictEqual({
        error: "An unresolved thread already goes by that title",
        reason: "duplicateThreadTitle",
    });
    expect(await answer(await s.request(`${base}/records/threads/${thread.id}`))).toStrictEqual({
        revision,
        data: thread,
    });
});

it("persists a thread reminder anchored to an absent message and answers the next revision", async () => {
    const s = await server();
    const thread: MemoryThread = { id: "t", title: "Promise", who: [], state: "open" };
    const revision = s.write({ threads: [thread] });
    const reminder = { from: "absent/문" };
    const separator = revision.lastIndexOf(":");
    const nextRevision = revision.slice(0, separator + 1) + (Number(revision.slice(separator + 1)) + 1);
    const expected = { ...thread, reminder };

    expect(
        await answer(
            await s.json(`${base}/edits`, { revision, edit: { kind: "thread", threadId: thread.id, reminder } }),
        ),
    ).toStrictEqual({ revision: nextRevision, kind: "threads", data: expected });
    expect(await answer(await s.request(`${base}/records/threads/${thread.id}`))).toStrictEqual({
        revision: nextRevision,
        data: expected,
    });
});

it("returns the current revision when a thread reminder already has the requested anchor", async () => {
    const s = await server();
    const thread: MemoryThread = { id: "t", title: "Promise", who: [], state: "open", reminder: { from: "turn-2" } };
    const revision = s.write({ threads: [thread] });

    expect(
        await answer(
            await s.json(`${base}/edits`, {
                revision,
                edit: { kind: "thread", threadId: thread.id, reminder: { from: "turn-2" } },
            }),
        ),
    ).toStrictEqual({ revision, kind: "threads", data: thread });
    expect(await answer(await s.request(`${base}/records/threads/${thread.id}`))).toStrictEqual({
        revision,
        data: thread,
    });
});

it("repairs events through revisioned edits and refuses abandoned keep states and ineligible rerecords", async () => {
    const s = await server();
    bindChat(s);
    const messages = (s.store.readChatSource(characterId, chatId).data as Chat).message;
    const e = {
        ...event("e"),
        sources: messages.slice(0, 2).map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) })),
    };
    const staleRevision = s.write({ events: [e] });
    let revision = s.write({ pages: [page("other")] });
    const writeMessages = (message: Message[]) =>
        s.store.applyChanges({
            chats: [
                {
                    characterId,
                    chatId,
                    baseRevision: s.store.chatRevision(characterId, chatId),
                    ops: [{ op: "replace", chat: { ...chat, message } }],
                },
            ],
        });
    const changed = messages.map((m) => (m.chatId === "a" ? { ...m, data: "The gate is closed" } : m));
    writeMessages(changed);
    const state = memoryAnchorState(e.sources, changed, messageSourceHash);
    const edit = (repair: "keep" | "retract" | "rerecord") => ({
        kind: "event",
        eventId: "e",
        repair,
        ...(repair === "keep" ? { state } : {}),
    });
    for (const repair of ["keep", "retract", "rerecord"] as const) {
        expect(
            await answer(await s.json(`${base}/edits`, { revision: staleRevision, edit: edit(repair) }), 409),
        ).toMatchObject({ revision });
        expect(s.store.memory.readRecord(characterId, chatId, "events", "e")).toEqual({ revision, data: e });
    }
    writeMessages(messages.map((m) => (m.chatId === "a" ? { ...m, data: "Changed once more" } : m)));
    expect(await answer(await s.json(`${base}/edits`, { revision, edit: edit("keep") }), 409)).toMatchObject({
        reason: "changed",
    });
    expect(s.store.memory.readRecord(characterId, chatId, "events", "e")).toEqual({ revision, data: e });
    writeMessages(changed);
    const kept = await answer(await s.json(`${base}/edits`, { revision, edit: edit("keep") }));
    expect(kept).toEqual({ revision: expect.any(String), kind: "events", data: { ...e, keptState: state } });
    revision = kept.revision;
    expect(reconcileEvents([kept.data], changed)[0].status).toBe("active");
    expect(
        reconcileEvents(
            [kept.data],
            changed.map((m) => ({ ...m, data: `${m.data}!` })),
        )[0].status,
    ).toBe("stale");
    writeMessages([changed[1], changed[0], changed[2]]);
    await answer(await s.json(`${base}/edits`, { revision, edit: edit("rerecord") }), 400);
    writeMessages(changed);
    const marked = await answer(await s.json(`${base}/edits`, { revision, edit: edit("rerecord") }));
    expect(marked.data).toEqual({ ...kept.data, rerecord: true });
    const retired = await answer(await s.json(`${base}/edits`, { revision: marked.revision, edit: edit("retract") }));
    expect(retired.data).toEqual({ ...kept.data, status: "retracted" });
    for (const repair of ["keep", "rerecord"] as const)
        await answer(await s.json(`${base}/edits`, { revision: retired.revision, edit: edit(repair) }), 400);
    expect(s.store.memory.readRecord(characterId, chatId, "events", "e")).toEqual({
        revision: retired.revision,
        data: retired.data,
    });
});

it("retracts cited events on a confirmed delete or panel repair and only flags sections with exclusively retracted provenance", async () => {
    for (const action of ["delete", "repair"] as const) {
        const s = await server();
        bindChat(s);
        const messages = (s.store.readChatSource(characterId, chatId).data as Chat).message;
        const cited = {
            ...event("cited"),
            rerecord: true,
            sources: messages
                .slice(0, 2)
                .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) })),
        };
        const p = page("facts", "The user's current body");
        p.history = [
            {
                id: "earlier",
                heading: "Fact 0",
                kind: "change",
                highlighted: false,
                at: 0,
                eventId: "cited",
                before: { body: "The previous body must not return", provenance: [], sources: [] },
            },
        ];
        p.sections = [["cited"], ["cited", "active"], [], ["cited", "unknown"]].map((provenance, index) => ({
            ...p.sections[0],
            heading: `Fact ${index}`,
            provenance,
            sources: cited.sources,
            locked: true,
            userCorrected: true,
        }));
        const revision = s.write({ events: [cited, event("active")], pages: [p] });
        if (action === "delete") {
            await answer(
                await s.json("/api/resources/batch", {
                    chats: [
                        {
                            characterId,
                            chatId,
                            baseRevision: s.store.chatRevision(characterId, chatId),
                            ops: [{ op: "remove", ids: ["a"], retract: true }],
                        },
                    ],
                }),
            );
            expect(
                (s.store.readChatSource(characterId, chatId).data as Chat).message.map(({ chatId }) => chatId),
            ).toEqual(["u", "next"]);
        } else {
            await answer(
                await s.json(`${base}/edits`, {
                    revision,
                    edit: { kind: "event", eventId: "cited", repair: "retract" },
                }),
            );
        }
        const { rerecord, ...retired } = cited;
        expect((await answer(await s.request(`${base}/records/events/cited`))).data, action).toEqual({
            ...retired,
            status: "retracted",
        });
        expect((await answer(await s.request(`${base}/records/pages/facts`))).data, action).toEqual({
            ...p,
            sections: [{ ...p.sections[0], unsupported: true }, ...p.sections.slice(1)],
        });
    }
});

type RetractionAction = "confirmed message deletion" | "Timeline retraction";

async function threadRetractionServer() {
    const s = await server();
    bindChat(s);
    const messages = (s.store.readChatSource(characterId, chatId).data as Chat).message;
    const opened: MemoryThread = {
        id: "return",
        title: "Return to the gate",
        who: [],
        state: "open",
        openedBy: "opening",
    };
    const closed: MemoryThread = { ...opened, state: "done", closedBy: "closing" };
    const unsupported: MemoryThread = {
        id: "key",
        title: "Find the key",
        who: [],
        state: "open",
        openedBy: "key-opening",
    };
    const events = [
        { ...event("opening"), openThreads: { add: [{ title: opened.title, who: [] }], close: [], transitions: [] } },
        { ...event("closing"), openThreads: { add: [], close: [closed.id], transitions: [] } },
        {
            ...event("key-opening"),
            openThreads: { add: [{ title: unsupported.title, who: [] }], close: [], transitions: [] },
        },
    ].map((e, index) => ({
        ...e,
        sources: [{ messageId: messages[index].chatId!, index, hash: messageSourceHash(messages[index]) }],
    }));
    s.write({ events, threads: [closed, unsupported] });

    const cache = createVectorCache({ file: ":memory:", now: () => 1000 });
    cleanups.push(() => cache.close());
    const db = { hypaModel: "custom", hypaCustomSettings: { key: "" }, voyageApiKey: "" } as MemoryHost["db"];
    const unexpectedWorker = async (): Promise<never> => {
        throw new Error("Unexpected local model call");
    };
    const embeddings = createEmbeddings({
        cache,
        transformers: {
            runEmbedding: unexpectedWorker,
            runSummarizer: unexpectedWorker,
            runImageCaption: unexpectedWorker,
            runTextGeneration: unexpectedWorker,
            dispose: async () => {},
        },
    }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "" });
    const threadIds = async () => {
        const records = readRecordSet(s.store.memory, characterId, chatId)!;
        const current = (s.store.readChatSource(characterId, chatId).data as Chat).message;
        const settings = normalizeStructuredMemorySettings({
            flowEvents: 0,
            laneSplit: "manual",
            laneTargets: { pages: 0, events: 0, evidence: 0, threads: 1000 },
        });
        const result = await retrieveLanes(
            { db, embeddings, fence() {} },
            {
                ...records,
                events: reconcileEvents(records.events, current),
                entries: current.map((m) => ({ messageId: m.chatId, role: m.role, text: m.data })),
                window: { start: 0, dropped: new Set() },
                stage: [],
                settings,
                targets: settings.laneTargets,
            },
        );
        return result.lanes
            .find(({ lane }) => lane === "threads")!
            .items.map(({ id }) => id)
            .sort();
    };
    const retract = async (action: RetractionAction, eventId: string, messageId: string) => {
        await answer(
            action === "confirmed message deletion"
                ? await s.json("/api/resources/batch", {
                      chats: [
                          {
                              characterId,
                              chatId,
                              baseRevision: s.store.chatRevision(characterId, chatId),
                              ops: [{ op: "remove", ids: [messageId], retract: true }],
                          },
                      ],
                  })
                : await s.json(`${base}/edits`, {
                      revision: s.store.memory.readContents(characterId, chatId)!.revision,
                      edit: { kind: "event", eventId, repair: "retract" },
                  }),
        );
        expect(s.store.memory.readRecord(characterId, chatId, "events", eventId)!.data.status).toBe("retracted");
    };
    const readThread = (id: string) => s.store.memory.readRecord(characterId, chatId, "threads", id)?.data;
    return { ...s, opened, closed, unsupported, threadIds, retract, readThread };
}

it.each<RetractionAction>(["confirmed message deletion", "Timeline retraction"])(
    "reopens closed threads and removes unsupported openings from retrieval after %s",
    async (action) => {
        const s = await threadRetractionServer();
        expect(await s.threadIds()).toEqual(["key"]);

        await s.retract(action, "closing", "a");
        expect(s.readThread("return")).toStrictEqual(s.opened);
        expect(await s.threadIds()).toEqual(["key", "return"]);

        await s.retract(action, "key-opening", "next");
        expect(s.readThread("key")).toBeUndefined();
        expect(s.store.memory.readContents(characterId, chatId)!.threads.map(({ id }) => id)).toEqual(["return"]);
        expect(s.readThread("return")).toStrictEqual(s.opened);
        expect(await s.threadIds()).toEqual(["return"]);
    },
);

it("preserves the thread reminder when retracting its closing event reopens it", async () => {
    const s = await threadRetractionServer();
    const reminder = { from: "a" };
    s.write({ threads: [{ ...s.closed, reminder }] });

    await s.retract("Timeline retraction", "closing", "a");

    expect(s.readThread(s.closed.id)).toStrictEqual({ ...s.opened, reminder });
});

it("preserves user-edited cancelled and paused thread states when their supporting events are retracted", async () => {
    for (const action of ["confirmed message deletion", "Timeline retraction"] as const) {
        const s = await threadRetractionServer();
        const cancelled = { ...s.closed, state: "cancelled" as const };
        const paused = { ...s.unsupported, state: "paused" as const };
        for (const thread of [cancelled, paused]) {
            const edited = await answer(
                await s.json(`${base}/edits`, {
                    revision: s.store.memory.readContents(characterId, chatId)!.revision,
                    edit: { kind: "thread", threadId: thread.id, state: thread.state },
                }),
            );
            expect(edited.data).toStrictEqual(thread);
        }

        await s.retract(action, "closing", "a");
        await s.retract(action, "key-opening", "next");
        expect(s.readThread("return"), action).toStrictEqual(cancelled);
        expect(s.readThread("key"), action).toStrictEqual(paused);
        expect(await s.threadIds(), action).toEqual([]);
    }
});

it("marks text and role edits for re-recording, ignores generation info and translations, and leaves unasked deletes missing", async () => {
    const s = await server();
    bindChat(s);
    const messages = (s.store.readChatSource(characterId, chatId).data as Chat).message;
    const original = {
        ...event("cited"),
        sources: [{ messageId: "a", index: 1, hash: messageSourceHash(messages[1]) }],
    };
    const batch = async (ops: ChatOp[]) =>
        answer(
            await s.json("/api/resources/batch", {
                chats: [{ characterId, chatId, baseRevision: s.store.chatRevision(characterId, chatId), ops }],
            }),
        );
    for (const op of [
        { op: "setText", id: "a", text: "Edited text" },
        { op: "setMessage", message: { ...messages[1], data: "Replaced text" } },
        { op: "patchMessage", id: "a", set: { role: "user" } },
    ] satisfies ChatOp[]) {
        await batch([{ op: "setMessage", message: messages[1] }]);
        const revision = s.write({ events: [original] });
        await batch([
            { op: "patchMessage", id: "a", set: { generationInfo: { model: "writer" } } },
            {
                op: "setTranslation",
                id: "a",
                translation: {
                    text: "문이 열린다",
                    sourceHash: translationSourceHash(messages[1].data),
                    targetLanguage: "ko",
                    translatedAt: 1,
                },
            },
        ]);
        expect((s.store.readChatSource(characterId, chatId).data as Chat).message[1]).toMatchObject({
            generationInfo: { model: "writer" },
            translation: { text: "문이 열린다" },
        });
        expect(s.store.memory.readRecord(characterId, chatId, "events", original.id)).toEqual({
            revision,
            data: original,
        });
        await batch([op]);
        expect(s.store.memory.readRecord(characterId, chatId, "events", original.id)!.data).toEqual({
            ...original,
            rerecord: true,
        });
    }
    s.write({ events: [original] });
    const before = s.store.memory.readContents(characterId, chatId);
    await batch([{ op: "remove", ids: ["a"] }]);
    expect(s.store.memory.readContents(characterId, chatId)).toEqual(before);
    const stored = s.store.memory.readRecord(characterId, chatId, "events", original.id)!.data;
    expect(stored).toEqual(original);
    expect(
        reconcileEvents([stored], (s.store.readChatSource(characterId, chatId).data as Chat).message)[0],
    ).toMatchObject({ status: "stale", staleReason: "missing" });
});

it("fences every event repair behind an admitted job without changing memory", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const entered = deferred<RunningJob>();
    const release = deferred();
    const s = await server({
        generationRunner: async (job) => {
            entered.resolve(job);
            await release.promise;
            job.emit({ type: "done", revision: job.context.chatRevision });
        },
    });
    const context = bindChat(s);
    const e = event("e");
    const revision = s.write({ events: [e] });
    await answer(
        await s.json("/api/generations", {
            kind: "command",
            clientId: "tab",
            context,
            command: { type: "button", data: "" },
        }),
    );
    await entered.promise;
    try {
        for (const repair of ["keep", "rerecord", "retract"]) {
            expect(
                await answer(
                    await s.json(`${base}/edits`, {
                        revision,
                        edit: { kind: "event", eventId: "e", repair, state: "seen" },
                    }),
                    409,
                ),
            ).toMatchObject({ reason: "fenced" });
            expect(s.store.memory.readRecord(characterId, chatId, "events", "e")).toEqual({ revision, data: e });
        }
    } finally {
        release.resolve();
        await s.context.generationJobs.drain();
    }
    expect(
        (
            await answer(
                await s.json(`${base}/edits`, { revision, edit: { kind: "event", eventId: "e", repair: "retract" } }),
            )
        ).data.status,
    ).toBe("retracted");
});

it("keeps flagged sections through the edit route without reviving discarded evidence on an unrelated retraction", async () => {
    const s = await server();
    const p = page("review");
    p.sections = ["All dead", "Remaining evidence"].map((heading, index) => ({
        ...p.sections[0],
        heading,
        unsupported: true,
        locked: true,
        provenance: index === 0 ? ["dead"] : ["dead", "standing"],
        sources: [{ messageId: "gone", index: 0, hash: "recorded" }],
    }));
    const trash = { ...p, id: "trash", trashedAt: 1 };
    let revision = s.write({
        pages: [p, trash],
        events: [{ ...event("dead"), status: "retracted" }, event("standing"), event("unrelated")],
    });
    const initial = revision;
    const keep = (heading: string, preserve: boolean, pageId = "review", baseRevision = revision) =>
        s.json(`${base}/edits`, { revision: baseRevision, edit: { kind: "sectionKeep", pageId, heading, preserve } });
    const expected = structuredClone(p);
    for (const [index, preserve] of [true, false].entries()) {
        const kept = await answer(await keep(p.sections[index].heading, preserve));
        delete expected.sections[index].unsupported;
        expected.sections[index].provenance = index === 0 ? [] : ["standing"];
        if (preserve) expected.sections[index].userCorrected = true;
        expect(kept).toEqual({ revision: kept.revision, kind: "pages", data: expected });
        expect(kept.revision).not.toBe(revision);
        revision = kept.revision;
        expect((await answer(await s.request(`${base}/records/pages/review`))).data).toEqual(expected);
    }
    await answer(await keep("All dead", true, "review", initial), 409);
    expect((await answer(await keep("All dead", false))).revision).toBe(revision);
    await answer(await keep("Missing", true), 404);
    await answer(await keep("All dead", true, "trash"), 400);
    expect((await answer(await s.request(`${base}/records/pages/trash`))).data).toEqual(trash);
    const retract = async (eventId: string) => {
        const result = await answer(
            await s.json(`${base}/edits`, {
                revision,
                edit: { kind: "event", eventId, repair: "retract" },
            }),
        );
        revision = result.revision;
    };
    await retract("unrelated");
    expect((await answer(await s.request(`${base}/records/pages/review`))).data).toEqual(expected);
    expect((await answer(await s.request(base))).unsupportedPages).toEqual([]);
    await retract("standing");
    expected.sections[1].unsupported = true;
    expect((await answer(await s.request(`${base}/records/pages/review`))).data).toEqual(expected);
    expect((await answer(await s.request(base))).unsupportedPages).toEqual(["review"]);
});

it("round-trips a kept greeting through edits and coverage and refuses a moved or group greeting", async () => {
    const s = await server();
    const kind = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("characters")!;
    const setOwner = (fields: Record<string, unknown>) => {
        const owner = s.store.get(kind, characterId)!;
        s.store.put(kind, characterId, { ...(owner.data as object), ...fields }, owner.revision);
    };
    setOwner({ type: "character", firstMessage: "Current greeting", alternateGreetings: ["Swiped greeting"] });
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [{ op: "meta", set: { fmIndex: -1 } }],
            },
        ],
    });
    const greeting = { fmIndex: -1, hash: greetingSourceHash("Original greeting") };
    const shown = { fmIndex: -1, hash: greetingSourceHash("Current greeting") };
    const original = {
        ...event("greeting"),
        greeting,
        status: "stale" as const,
        staleReason: "changed" as const,
        rerecord: true,
    };
    const revision = s.write({ events: [original] });
    const edit = { kind: "event", eventId: original.id, repair: "keepGreeting", greeting: shown };
    const kept = await answer(await s.json(`${base}/edits`, { revision, edit }));
    expect(kept).toEqual({ revision: expect.any(String), kind: "events", data: { ...original, greetingKept: shown } });
    expect(s.store.memory.readRecord(characterId, chatId, "events", original.id)?.data).toEqual(kept.data);
    const coverage = await answer(await s.request(`${base}/coverage`));
    expect(coverage.events).toEqual([
        expect.objectContaining({ id: original.id, greeting, greetingKept: shown, messageIds: [], sourceIndex: -1 }),
    ]);
    // The memory revision has not moved; the current chat or card state must reject the old UI choice.
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [{ op: "meta", set: { fmIndex: 0 } }],
            },
        ],
    });
    expect(await answer(await s.json(`${base}/edits`, { revision: kept.revision, edit }), 409)).toMatchObject({
        reason: "changed",
    });
    setOwner({ type: "group" });
    await answer(await s.json(`${base}/edits`, { revision: kept.revision, edit }), 400);
    expect(s.store.memory.readRecord(characterId, chatId, "events", original.id)).toEqual({
        revision: kept.revision,
        data: kept.data,
    });
});

it("handles relationship edits, relationship reverts, and paginated relationship-standings with legacy fallback", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    const ada: MemoryPage = {
        ...page("ada", "Watchman"),
        type: "character",
        title: "Ada",
        sections: [
            { heading: "identity", body: "Watchman", provenance: [], sources: [], locked: false, updatedAt: 1 },
            {
                heading: "relationships",
                body: "- Ben: Old friend",
                provenance: ["e0"],
                sources: [],
                locked: false,
                updatedAt: 2,
            },
        ],
    };
    const ben: MemoryPage = {
        ...page("ben", "Captain"),
        type: "character",
        title: "Captain Ben",
        aliases: ["Ben"],
        sections: [{ heading: "identity", body: "Captain", provenance: [], sources: [], locked: false, updatedAt: 1 }],
    };
    const legacyChar: MemoryPage = {
        ...page("legacy-char", "Guard"),
        type: "character",
        title: "Cora",
        sections: [
            {
                heading: "relationships",
                body: "- Captain Ben: Respects him\n- Gatekeeper: Neutral",
                provenance: [],
                sources: [],
                locked: true,
                updatedAt: 9,
            },
        ],
    };
    const retractedEvent = { ...event("e0"), status: "retracted" as const };
    let revision = s.write({ pages: [ada, ben, legacyChar], events: [retractedEvent] });

    // 1. Add NPC relationship (also lazily converts ada's legacy section using live aliases).
    const addedRes = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "relationshipAdd",
                pageId: "ada",
                target: { kind: "name", name: "Dockmaster" },
                standing: "Owes coin",
            },
        }),
    );
    revision = addedRes.revision;
    expect(addedRes.data.sections.map(({ heading }: { heading: string }) => heading)).toEqual(["identity"]);
    expect(addedRes.data.relationships).toHaveLength(2);
    const [benRel, npcRel] = addedRes.data.relationships;
    expect(benRel.target).toEqual({ kind: "page", pageId: "ben", fallbackName: "Captain Ben" });

    // 2. Edit NPC relationship standing and link it to ben? No, link a new name target or update standing; also test linking to a third char.
    const editedRes = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "relationshipEdit",
                pageId: "ada",
                relationshipId: npcRel.id,
                standing: "Paid off the coin",
                target: { kind: "page", pageId: "legacy-char" },
            },
        }),
    );
    revision = editedRes.revision;
    expect(editedRes.data.relationships[1]).toMatchObject({
        target: { kind: "page", pageId: "legacy-char", fallbackName: "Cora" },
        standing: "Paid off the coin",
        userCorrected: true,
    });

    // 3. Lock, Release, Keep (after setting unsupported), and Delete
    const lockedRes = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "relationshipLock", pageId: "ada", relationshipId: npcRel.id, locked: true },
        }),
    );
    revision = lockedRes.revision;
    expect(lockedRes.data.relationships[1].locked).toBe(true);

    const releasedRes = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "relationshipRelease", pageId: "ada", relationshipId: npcRel.id },
        }),
    );
    revision = releasedRes.revision;
    expect(releasedRes.data.relationships[1].userCorrected).toBeUndefined();

    // Mark benRel unsupported via store write (simulating retracted provenance) and test relationshipKeep.
    const storedAda = s.store.memory.readRecord(characterId, chatId, "pages", "ada")!.data;
    revision = s.write({
        pages: [
            {
                ...storedAda,
                relationships: storedAda.relationships!.map((r, i) => (i === 0 ? { ...r, unsupported: true } : r)),
            },
        ],
    });
    const keptRes = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "relationshipKeep", pageId: "ada", relationshipId: benRel.id, preserve: true },
        }),
    );
    revision = keptRes.revision;
    expect(keptRes.data.relationships[0].unsupported).toBeUndefined();
    expect(keptRes.data.relationships[0].provenance).toEqual([]);
    expect(keptRes.data.relationships[0].userCorrected).toBe(true);

    // 4. Paginated /relationship-standings returns structured rows for ada and legacy parsed rows for legacy-char.
    const round1 = await answer(await s.request(`${base}/relationship-standings`));
    expect(round1).toEqual({
        revision,
        standings: [
            {
                from: "ada",
                id: benRel.id,
                target: { kind: "page", pageId: "ben", fallbackName: "Captain Ben" },
                standing: "Old friend",
                updatedAt: 2,
                userCorrected: true,
            },
            {
                from: "ada",
                id: npcRel.id,
                target: { kind: "page", pageId: "legacy-char", fallbackName: "Cora" },
                standing: "Paid off the coin",
                updatedAt: expect.any(Number),
                locked: true,
            },
        ],
        next: 1,
    });
    const round2 = await answer(
        await s.request(
            `${base}/relationship-standings?${new URLSearchParams({ cursor: String(round1.next), revision })}`,
        ),
    );
    expect(round2).toEqual({ revision, standings: [], next: 2 });
    const round3 = await answer(
        await s.request(
            `${base}/relationship-standings?${new URLSearchParams({ cursor: String(round2.next), revision })}`,
        ),
    );
    expect(round3).toEqual({
        revision,
        standings: [
            {
                from: "legacy-char",
                id: "legacy:legacy-char:0",
                target: { kind: "page", pageId: "ben", fallbackName: "Captain Ben" },
                standing: "Respects him",
                legacy: true,
                updatedAt: 9,
                locked: true,
            },
            {
                from: "legacy-char",
                id: "legacy:legacy-char:1",
                target: { kind: "name", name: "Gatekeeper" },
                standing: "Neutral",
                legacy: true,
                updatedAt: 9,
                locked: true,
            },
        ],
        next: null,
    });

    // 5. Delete relationship and revert a writer relationship change via /revert.
    const deletedRes = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "relationshipDelete", pageId: "ada", relationshipId: npcRel.id },
        }),
    );
    revision = deletedRes.revision;
    expect(deletedRes.data.relationships).toHaveLength(1);

    const writerRelPage: MemoryPage = {
        ...s.store.memory.readRecord(characterId, chatId, "pages", "ada")!.data,
        history: [
            {
                id: "writer-rel-hist",
                heading: "relationships",
                before: null,
                relationshipId: benRel.id,
                relationshipBefore: {
                    target: { kind: "page", pageId: "ben", fallbackName: "Captain Ben" },
                    standing: "Acquaintance",
                    provenance: [],
                    sources: [],
                },
                kind: "change",
                highlighted: false,
                eventId: "e0",
                at: 10,
            },
        ],
    };
    revision = s.write({ pages: [writerRelPage] });
    const reverted = await answer(
        await s.json(`${base}/revert`, { revision, pageId: "ada", historyId: "writer-rel-hist" }),
    );
    expect(reverted.data.relationships[0].standing).toBe("Acquaintance");
});
