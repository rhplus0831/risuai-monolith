// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import {
    DYNAMIC_COMPACTION_PATH,
    type DynamicCompactionPreview,
    type DynamicSectionUsage,
} from "../../../shared/dynamicCompaction.ts";
import * as resourceStores from "../data/resourceStore.ts";
import * as dynamicSection from "../prompt/dynamicSection.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

// The compaction routes through the whole app: auth, the epoch, the chat's stored revision and the jobs that
// hold it, against the app's own section store, which a commit fills as a send's would.

const created = vi.spyOn(dynamicSection, "createDynamicSectionStore");
const createdStore = vi.spyOn(resourceStores, "createResourceStore");
let s: ResourceTestClient;
let sections: dynamicSection.DynamicSectionStore;
let store: resourceStores.ResourceStore;
const chaId = "c-one";
const chatId = "k-one";
const start = Date.UTC(2026, 0, 1);
const TTL = 5 * 60_000;

const render: dynamicSection.DynamicRenderer = (items) => [
    { role: "system", content: items.map((item) => dynamicSection.dynamicItemBlock(item)).join("\n\n") },
];
const item = (key: string, text: string): dynamicSection.DynamicItem => ({ key, label: key, text });
const usage = (baseTokens: number, patchTokens: number, patches: number): DynamicSectionUsage => ({
    patches,
    itemChanges: patches,
    baseTokens,
    patchTokens,
    staleTokens: patchTokens,
});
const SENT = usage(40, 60, 3);
const COMPACTED = usage(50, 0, 0);

beforeAll(async () => {
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    s = await createResourceTestClient();
    sections = created.mock.results.at(-1)!.value;
    store = createdStore.mock.results.at(-1)!.value;
    created.mockRestore();
    createdStore.mockRestore();
    await s.readEpoch();
    const seeded = await s.json("/api/resources/batch", {
        ops: [{ kind: "characters", id: chaId, baseRevision: null, data: { chaId } }],
        chats: [
            {
                characterId: chaId,
                chatId,
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "Story", message: [{ role: "user", chatId: "u", data: "hi" }] } }],
            },
        ],
    });
    expect(seeded.status, await seeded.text()).toBe(200);
});

afterAll(async () => {
    vi.useRealTimers();
    await s?.close();
});

beforeEach(() => {
    sections.clear();
    vi.setSystemTime(start);
});

/** Commits a section with two updates, as a send would, with the figures and lifetime its send measured. */
function commit(fields: Partial<dynamicSection.DynamicCompactionCandidate> = {}) {
    const scope = { chaId, chatId, epoch: s.epoch, modelKey: "m", fmIndex: -1, settingsFingerprint: "f" };
    let section = dynamicSection.composeDynamicSection([item("a", "A")], render);
    section = dynamicSection.appendDynamicPatch(section, [item("a", "A2")]);
    section = dynamicSection.appendDynamicPatch(section, [item("a", "A3")]);
    sections.commit(scope, section, start - 1000, {
        compaction: {
            section: dynamicSection.composeDynamicSection([item("a", "A3")], render),
            sent: SENT,
            compacted: COMPACTED,
            offLoreTokens: 7,
            cacheTtlMs: TTL,
            ...fields,
        },
    });
}
const status = () => sections.inspect(chaId, chatId);
/** Edits the character's own lorebook alone, which the chat row and its memory records do not show. */
async function editCharacterLore(content: string) {
    const read = await s.json("/api/resources/read", { refs: [{ kind: "characters", id: chaId }] });
    const [stored] = ((await read.json()) as { items: { revision: string; data: Record<string, unknown> }[] }).items;
    const edited = await s.json("/api/resources/batch", {
        ops: [
            {
                kind: "characters",
                id: chaId,
                baseRevision: stored.revision,
                data: { ...stored.data, globalLore: [{ key: "gate", content, comment: "Gate", mode: "normal" }] },
            },
        ],
    });
    expect(edited.status, await edited.text()).toBe(200);
}
const revision = async () => {
    const res = await s.json("/api/resources/read", { chats: [{ characterId: chaId, id: chatId }] });
    return ((await res.json()) as { chats: { revision: string }[] }).chats[0].revision;
};

async function answer(response: Response, status: number) {
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body as any;
}
const preview = async (cha = chaId, chat = chatId): Promise<DynamicCompactionPreview> =>
    answer(await s.request(`${DYNAMIC_COMPACTION_PATH}/${cha}/${chat}`), 200);
const confirm = (body: Record<string, unknown>, epoch?: string | null) =>
    s.json(DYNAMIC_COMPACTION_PATH, { characterId: chaId, chatId, ...body }, {}, epoch);
const unschedule = (epoch?: string | null) =>
    s.request(`${DYNAMIC_COMPACTION_PATH}/${chaId}/${chatId}/schedule`, { method: "DELETE" }, epoch);
/** Holds the chat as a running job would, for the rest of the test. */
function holdChat() {
    const busy = vi.spyOn(s.context.generationJobs, "chatBusy");
    busy.mockImplementation((cha, chat) => cha === chaId && chat === chatId);
    onTestFinished(() => busy.mockRestore());
}

describe("dynamic section compaction routes", () => {
    it("previews a held section and an absent one, and changes no stamp", async () => {
        expect(await preview()).toEqual({ held: false, busy: false });
        commit();
        const before = status();
        const read = await preview();
        expect(read).toEqual({
            held: true,
            busy: false,
            stamp: expect.stringMatching(new RegExp(`^${before!.stamp}:[0-9a-f]{64}$`)),
            committedAt: start - 1000,
            estimate: { sent: SENT, compacted: COMPACTED, offLoreTokens: 7, cacheTtlMs: TTL },
            scheduled: false,
        });
        expect(await preview()).toEqual(read);
        expect(status()).toEqual(before);

        holdChat();
        expect(await preview()).toEqual({ ...read, busy: true });
    });

    it("compacts once for a stamp, and refuses a second confirmation as stale", async () => {
        commit();
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        vi.setSystemTime(start + 2000);
        const done = await answer(await confirm({ stamp, when: "now" }), 200);
        expect(done).toMatchObject({
            outcome: "compacted",
            preview: {
                held: true,
                busy: false,
                manual: { before: SENT, after: COMPACTED, at: start + 2000 },
                estimate: { sent: COMPACTED, compacted: COMPACTED, offLoreTokens: 0 },
                scheduled: false,
            },
        });
        expect(done.preview.stamp).not.toBe(stamp);
        expect(await preview()).toEqual(done.preview);
        const after = status();

        expect(await answer(await confirm({ stamp, when: "now" }), 409)).toMatchObject({ reason: "stale" });
        expect(status()).toEqual(after);
        // A compaction waiting for its send frees nothing more, nor does a schedule of it.
        for (const when of ["now", "expiry"]) {
            expect(await answer(await confirm({ stamp: done.preview.stamp, when }), 409)).toMatchObject({
                reason: "nothingToFree",
            });
        }
    });

    it("refuses while a job holds the chat, and leaves the section as it was", async () => {
        commit();
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const before = status();
        holdChat();
        for (const when of ["now", "expiry"]) {
            expect(await answer(await confirm({ stamp, when }), 409)).toMatchObject({ reason: "busy" });
        }
        expect(status()).toEqual(before);
    });

    it("refuses a stamp read before the chat changed", async () => {
        commit();
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const before = status();
        const edited = await s.json("/api/resources/batch", {
            chats: [
                {
                    characterId: chaId,
                    chatId,
                    baseRevision: await revision(),
                    ops: [{ op: "meta", set: { name: "Renamed" } } as ChatOp],
                },
            ],
        });
        expect(edited.status, await edited.text()).toBe(200);
        expect(await answer(await confirm({ stamp, when: "now" }), 409)).toMatchObject({ reason: "stale" });
        expect(status()).toEqual(before);
    });

    it("refuses a stamp read before the character's lore changed, keeping the section and its schedule", async () => {
        commit();
        const first = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        expect(await answer(await confirm({ stamp: first.stamp, when: "expiry" }), 200)).toMatchObject({
            outcome: "scheduled",
        });
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const before = status();
        const revisionBefore = await revision();
        await editCharacterLore("The gate is open.");
        expect(await revision()).toBe(revisionBefore);
        for (const when of ["now", "expiry"]) {
            expect(await answer(await confirm({ stamp, when }), 409)).toMatchObject({ reason: "stale" });
        }
        expect(status()).toEqual(before);
        expect(status()!.scheduled).toBe(true);
    });

    it("refuses to put in place a candidate built from other lore than there is now", async () => {
        commit({ sources: "lore the send started from" });
        const read = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        expect(read.estimate).toMatchObject({ sourcesChanged: true });
        expect(read.estimate).not.toHaveProperty("sources");
        const before = status();
        expect(await answer(await confirm({ stamp: read.stamp, when: "now" }), 409)).toMatchObject({
            reason: "sourcesChanged",
        });
        expect(status()).toEqual(before);
        // A schedule leaves the composition to its send, which reads the lore as it is then.
        expect(await answer(await confirm({ stamp: read.stamp, when: "expiry" }), 200)).toMatchObject({
            outcome: "scheduled",
        });
    });

    it("refuses to cancel a schedule while a job holds the chat, which may already carry it out", async () => {
        commit();
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        await answer(await confirm({ stamp, when: "expiry" }), 200);
        const before = status();
        holdChat();
        expect(await answer(await unschedule(), 409)).toMatchObject({ reason: "busy" });
        expect(status()).toEqual(before);
        expect(status()!.scheduled).toBe(true);
    });

    it("schedules a compaction, cancels it, and refuses one where no lifetime was assumed", async () => {
        commit();
        let { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const scheduled = await answer(await confirm({ stamp, when: "expiry" }), 200);
        expect(scheduled).toMatchObject({ outcome: "scheduled", preview: { scheduled: true } });
        expect(scheduled.preview.manual).toBeUndefined();
        expect(await preview()).toEqual(scheduled.preview);

        const cancelled = await answer(await unschedule(), 200);
        expect(cancelled).toMatchObject({ outcome: "unscheduled", preview: { scheduled: false } });
        expect(cancelled.preview.stamp).not.toBe(scheduled.preview.stamp);
        expect(status()!.scheduled).toBe(false);
        // Without a schedule it answers the same and changes nothing.
        const again = await answer(await unschedule(), 200);
        expect(again).toEqual(cancelled);

        commit({ cacheTtlMs: 0 });
        ({ stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>);
        expect(await answer(await confirm({ stamp, when: "expiry" }), 409)).toMatchObject({ reason: "noExpiry" });
        expect(status()!.scheduled).toBe(false);
    });

    it.each([
        { name: "a candidate no smaller than the section", compacted: usage(70, 30, 0), reason: "nothingToFree" },
        { name: "a candidate larger than the section", compacted: usage(120, 0, 0), reason: "nothingToFree" },
    ])("refuses $name", async ({ compacted, reason }) => {
        commit({ compacted });
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const before = status();
        expect(await answer(await confirm({ stamp, when: "now" }), 409)).toMatchObject({ reason });
        expect(status()).toEqual(before);
    });

    it("refuses a section committed without a candidate, and a chat with none held", async () => {
        const scope = { chaId, chatId, epoch: s.epoch, modelKey: "m", fmIndex: -1, settingsFingerprint: "f" };
        sections.commit(scope, dynamicSection.composeDynamicSection([item("a", "A")], render), start);
        const read = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        expect(read.estimate).toBeUndefined();
        for (const when of ["now", "expiry"]) {
            expect(await answer(await confirm({ stamp: read.stamp, when }), 409)).toMatchObject({
                reason: "noEstimate",
            });
        }
        sections.clear();
        expect(await answer(await confirm({ stamp: read.stamp, when: "now" }), 409)).toMatchObject({ reason: "none" });
        expect(await answer(await unschedule(), 409)).toMatchObject({ reason: "none" });
    });

    it("refuses another epoch, an unknown chat and a malformed body without a change", async () => {
        commit();
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const before = status();
        const stale = "stale-epoch";
        expect(await answer(await s.request(`${DYNAMIC_COMPACTION_PATH}/${chaId}/${chatId}`, {}, stale), 412)).toEqual({
            error: "EpochMismatch",
            epoch: s.epoch,
        });
        expect(await answer(await confirm({ stamp, when: "now" }, stale), 412)).toMatchObject({
            error: "EpochMismatch",
        });
        expect(await answer(await unschedule(null), 412)).toMatchObject({ error: "EpochMismatch" });

        expect(await answer(await s.request(`${DYNAMIC_COMPACTION_PATH}/${chaId}/missing`), 404)).toMatchObject({
            error: "Chat not found",
        });
        expect(await answer(await confirm({ chatId: "missing", stamp, when: "now" }), 404)).toMatchObject({
            error: "Chat not found",
        });
        expect(
            await answer(
                await s.request(`${DYNAMIC_COMPACTION_PATH}/${chaId}/missing/schedule`, { method: "DELETE" }),
                404,
            ),
        ).toMatchObject({ error: "Chat not found" });

        for (const body of [
            { stamp, when: "later" },
            { stamp: 1, when: "now" },
            { chatId: "", stamp, when: "now" },
            { characterId: ["c-one"], stamp, when: "now" },
        ]) {
            await answer(await confirm(body), 400);
        }
        await answer(await s.json(DYNAMIC_COMPACTION_PATH, [chaId, chatId, stamp]), 400);
        expect(status()).toEqual(before);
    });

    it("refuses a request without a session, and changes nothing", async () => {
        commit();
        const { stamp } = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        expect(sections.scheduleCompaction(chaId, chatId, status()!.stamp)).toMatchObject({ outcome: "scheduled" });
        const before = status();
        const headers = { "x-resource-epoch": s.epoch, "content-type": "application/json" };
        for (const init of [
            { method: "GET", url: `${DYNAMIC_COMPACTION_PATH}/${chaId}/${chatId}` },
            {
                method: "POST",
                url: DYNAMIC_COMPACTION_PATH,
                body: JSON.stringify({ characterId: chaId, chatId, stamp, when: "now" }),
            },
            { method: "DELETE", url: `${DYNAMIC_COMPACTION_PATH}/${chaId}/${chatId}/schedule` },
        ]) {
            const response = await s.app.request(init.url, { ...init, headers });
            expect(await answer(response, 400), init.method).toEqual({ error: "No auth header" });
        }
        expect(status()).toEqual(before);
    });

    it.each(["now", "expiry"] as const)(
        "accepts %s once when only memory run logs or display receipts changed since the preview",
        async (when) => {
            commit();
            const first = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
            writeMemory(store, chaId, chatId, {
                runs: [{ ...memoryRecords([`failed-run-${when}`]).runs[0], result: "failed" }],
            });
            store.memory.appendRun(chaId, chatId, store.epoch(), {
                ...memoryRecords([`aux-run-${when}`]).runs[0],
                kind: "chapter",
                result: "recorded",
                input: undefined,
                patchInput: undefined,
            });
            const receiptPatch = await s.json("/api/resources/batch", {
                chats: [
                    {
                        characterId: chaId,
                        chatId,
                        baseRevision: await revision(),
                        ops: [
                            {
                                op: "patchMessage",
                                id: "u",
                                set: { generationInfo: { memory: { state: "failed", runId: `failed-run-${when}` } } },
                            } as ChatOp,
                        ],
                    },
                ],
            });
            expect(receiptPatch.status, await receiptPatch.text()).toBe(200);
            expect((await preview()) as Extract<DynamicCompactionPreview, { held: true }>).toEqual(first);

            const confirmed = await answer(await confirm({ stamp: first.stamp, when }), 200);
            expect(confirmed.outcome).toBe(when === "now" ? "compacted" : "scheduled");
            // A second confirmation with the same stamp is still refused as stale.
            expect(await answer(await confirm({ stamp: first.stamp, when }), 409)).toMatchObject({ reason: "stale" });
        },
    );

    it("refuses a stamp when a memory record body is replaced with same-length text or a page is trashed", async () => {
        const seeded = memoryRecords(["ada"], "Ada");
        const basePage = {
            ...seeded.pages[0],
            sections: [
                {
                    heading: "currentState",
                    body: "Trusts him",
                    updatedAt: 1,
                    provenance: [],
                    sources: [],
                    locked: false,
                },
            ],
        };
        writeMemory(store, chaId, chatId, { pages: [basePage] });
        commit();
        const first = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        // Exact same character and token length ("Trusts him" -> "Doubts him").
        writeMemory(store, chaId, chatId, {
            pages: [
                {
                    ...basePage,
                    sections: [
                        {
                            heading: "currentState",
                            body: "Doubts him",
                            updatedAt: 1,
                            provenance: [],
                            sources: [],
                            locked: false,
                        },
                    ],
                },
            ],
        });
        for (const when of ["now", "expiry"] as const) {
            expect(await answer(await confirm({ stamp: first.stamp, when }), 409)).toMatchObject({ reason: "stale" });
        }

        // Trashing a page also invalidates the stamp.
        const second = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        writeMemory(store, chaId, chatId, { pages: [{ ...basePage, trashedAt: 10 }] });
        expect(await answer(await confirm({ stamp: second.stamp, when: "now" }), 409)).toMatchObject({
            reason: "stale",
        });

        // A non-receipt message patch (changing another generationInfo field) still invalidates the stamp.
        const third = (await preview()) as Extract<DynamicCompactionPreview, { held: true }>;
        const patched = await s.json("/api/resources/batch", {
            chats: [
                {
                    characterId: chaId,
                    chatId,
                    baseRevision: await revision(),
                    ops: [{ op: "patchMessage", id: "u", set: { generationInfo: { model: "other" } } } as ChatOp],
                },
            ],
        });
        expect(patched.status, await patched.text()).toBe(200);
        expect(await answer(await confirm({ stamp: third.stamp, when: "now" }), 409)).toMatchObject({
            reason: "stale",
        });
    });
});
