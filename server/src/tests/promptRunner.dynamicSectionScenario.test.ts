// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { loreBook } from "../../../shared/database.ts";
import {
    DYNAMIC_COMPACTION_PATH,
    type DynamicCompactionPreview,
    type DynamicSectionUsage,
} from "../../../shared/dynamicCompaction.ts";
import type { MemoryPage, MemoryRelationship } from "../../../shared/structuredMemory.ts";
import * as dynamicSection from "../prompt/dynamicSection.ts";
import { changeRelationship, type PageChanges } from "../prompt/memory/structured/pages.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    api,
    batch,
    bodies,
    cleanupOnce,
    deferred,
    job,
    patchPreset,
    patchProviders,
    presetId,
    profileId,
    providerState,
    runnerStore,
    readChat,
    seedCharacter,
    server,
    single,
} from "./promptRunnerHarness.ts";

// One Structured Memory chat with keyword lore, sent through whole jobs with the `dynamic` card in front of
// the chat: the memory store's records change between sends, a person previews and confirms compactions
// through the HTTP routes, and each step is checked in the body the provider received and in the report the
// reply stored. The tokens are the main model's own, so the test compares figures with each other.

const created = vi.spyOn(dynamicSection, "createDynamicSectionStore");
let sections: dynamicSection.DynamicSectionStore;
const start = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;

beforeAll(async () => {
    sections = created.mock.results[0].value;
    created.mockRestore();
    await patchPreset("presets", presetId, {
        promptSettings: { trimStartNewChat: true, sendName: false, loreCacheMode: "split" },
        promptTemplate: [
            { type: "plain", type2: "normal", role: "system", text: "Rules" },
            { type: "memory" },
            { type: "lorebook" },
            { type: "dynamic" },
            { type: "chat", rangeStart: 0, rangeEnd: "end" },
        ],
        regex: [],
    });
    // The writer records only when asked, so no memory task writes between a preview and its confirmation.
    const presets = await single("hypaV3Presets");
    const { items, selectedId } = presets.data;
    const res = await batch({
        ops: [
            {
                kind: "hypaV3Presets",
                id: "main",
                baseRevision: presets.revision,
                data: {
                    ...presets.data,
                    items: items.map((item: any) =>
                        item.id === selectedId
                            ? {
                                  ...item,
                                  settings: {
                                      ...item.settings,
                                      structured: { ...item.settings.structured, cadence: "manual" },
                                  },
                              }
                            : item,
                    ),
                },
            },
        ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
});

beforeEach(async () => {
    sections.clear();
    bodies.length = 0;
    vi.useFakeTimers({ now: start, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    // No limit compacts by itself here; the connection assumes a two-minute cache.
    await patchPreset("modelProfiles", profileId, {
        customProxyRequestModel: "m",
        assumedCacheMinutes: 2,
        dynamicCompaction: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null },
    });
    await patchProviders({
        useStreaming: false,
        halfStreaming: false,
        autoContinueChat: false,
        requestRetrys: 0,
        inlayErrorResponse: false,
    });
});

afterEach(() => {
    providerState.onRequest = null;
    vi.useRealTimers();
});

const lore = (content: string, key = ""): loreBook => ({
    id: content.toLowerCase(),
    comment: content,
    key,
    secondkey: "",
    mode: "normal",
    selective: false,
    alwaysActive: !key,
    content,
    insertorder: 100,
});
const LORE = [lore("Harbor"), lore("Cloud", "rain"), lore("Hail", "hail")];

const relationship = (pageId: string, standing: string): MemoryRelationship => ({
    id: `rel-${pageId}`,
    target: { kind: "page", pageId },
    standing,
    locked: false,
    updatedAt: 1,
    provenance: [],
    sources: [],
});
const page = (id: string, title: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], title).pages[0],
    title,
    type: "character",
    contextMode: "auto",
    sections: [],
    relationships: [],
    entries: [],
    ...fields,
});
const ada = (withBen: string) =>
    page("ada", "Ada", { relationships: [relationship("ben", withBen), relationship("cole", "Owes him a favor")] });
const scene = page("scene", "Harbor scene", { type: "scene", participants: ["ada", "ben", "cole"] });

async function seed() {
    const id = await seedCharacter({
        name: "Ada",
        messages: [{ role: "user", chatId: "u", data: "first" }],
        chat: { memoryEnabled: true, memoryMode: "structuredMemory" },
        extra: { globalLore: LORE, loreSettings: { scanDepth: 1, tokenBudget: 500 } },
    });
    writeMemory(runnerStore, id, "k", { pages: [ada("Trusts him"), page("ben", "Ben"), page("cole", "Cole"), scene] });
    return id;
}

const current = (characterId: string) => runnerStore.readRefs([], { chats: [{ characterId, id: "k" }] }).chats[0].data!;
const texts = () => (bodies.at(-1).messages as { content: string }[]).map(({ content }) => content);
/**
 * The section in the provider's last request: everything between the front and the current point. The front is
 * one entry, the rules and the fixed lorebook entry, since no record is long-term memory here.
 */
function sectionSent(): string[] {
    const all = texts();
    expect(all[0]).toBe("Rules\n\nHarbor");
    return all.slice(
        1,
        all.findIndex((text) => /^Current point:/.test(text)),
    );
}

async function send(characterId: string, input: string) {
    const { terminal } = await job("send", characterId, { input });
    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", messageId: expect.any(String) });
    const reply = current(characterId).message.at(-1)!;
    return { section: (reply.generationInfo?.context as ContextReport).dynamicSection!, sent: sectionSent() };
}
const usage = ({ patches, itemChanges, baseTokens, patchTokens, staleTokens }: DynamicSectionUsage) => ({
    patches,
    itemChanges,
    baseTokens,
    patchTokens,
    staleTokens,
});
const preview = async (characterId: string) => {
    const read = await api(`${DYNAMIC_COMPACTION_PATH}/${characterId}/k`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    return read.body as Extract<DynamicCompactionPreview, { held: true }>;
};
const confirm = (characterId: string, stamp: string, when: "now" | "expiry") =>
    api(DYNAMIC_COMPACTION_PATH, {
        method: "POST",
        body: JSON.stringify({ characterId, chatId: "k", stamp, when }),
    });

const BEN = "[Ada: relationship with Ben]";

describe("a Structured Memory chat with lore, compacted by hand between sends", () => {
    it("adds what the memory store and the lore changed, then sends the confirmed compaction once", async () => {
        const id = await seed();
        const first = await send(id, "rain");
        expect(first.section).toMatchObject({ action: "compose", reason: "initial", patches: 0 });
        // Ongoing details, the keyword lore, then the scene, which the writer keeps current.
        expect(first.sent).toHaveLength(3);
        expect(first.sent[0]).toContain(`Ongoing details:\n${BEN}\nBen: Trusts him`);
        expect(first.sent[1]).toBe("<Active Lorebook Entries>\n[Lore]\nCloud\n</Active Lorebook Entries>");
        expect(first.sent[2]).toContain("[Harbor scene: present]\nAda, Ben, Cole");
        expect(first.section.loreTokens).toBeGreaterThan(0);
        expect(first.section.loreTokens).toBeLessThan(first.section.baseTokens);

        // The writer changed one relationship: the update holds it alone, behind the section as sent.
        writeMemory(runnerStore, id, "k", { pages: [ada("Distrusts him")] });
        const changed = await send(id, "rain");
        expect(changed.section).toMatchObject({ action: "append", patches: 1, itemChanges: 1 });
        expect(changed.sent.slice(0, 3)).toEqual(first.sent);
        expect(changed.sent[3]).toBe(
            `${dynamicSection.DYNAMIC_UPDATE_GUIDANCE}\n\n<Update 1>\nUpdated: ${BEN}\nBen: Distrusts him\n</Update 1>`,
        );
        expect(changed.section.staleTokens).toBeGreaterThan(0);

        // A new keyword entry, then the keyword gone: one update, and nothing for the entry turning off.
        const added = await send(id, "hail");
        expect(added.section).toMatchObject({ action: "append", patches: 2 });
        expect(added.sent[4]).toBe("<Update 2>\nUpdated: [Lore (2)]\nHail\n</Update 2>");
        const quiet = await send(id, "quiet");
        expect(quiet.section).toMatchObject({ action: "reuse", patches: 2 });
        expect(quiet.section.offLoreTokens).toBeGreaterThan(0);
        expect(quiet.sent).toEqual(added.sent);

        // The preview reads the section the last send committed, and changes nothing.
        const read = await preview(id);
        expect(read).toMatchObject({
            held: true,
            busy: false,
            scheduled: false,
            estimate: { sent: usage(quiet.section), compacted: { patches: 0 }, cacheTtlMs: 2 * MINUTE },
        });
        expect(read.estimate!.compacted.baseTokens).toBeLessThan(quiet.section.baseTokens + quiet.section.patchTokens);
        expect((await preview(id)).stamp).toBe(read.stamp);
        const done = await confirm(id, read.stamp, "now");
        expect(done.status, JSON.stringify(done.body)).toBe(200);
        expect(done.body).toMatchObject({ outcome: "compacted" });
        expect((await confirm(id, read.stamp, "now")).status).toBe(409);
        expect(bodies).toHaveLength(4);

        // The next send carries it out: one base of the latest texts, without what they replaced.
        const compacted = await send(id, "quiet");
        expect(compacted.section).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "now",
            patches: 0,
            staleTokens: 0,
            before: usage(quiet.section),
        });
        expect(compacted.section.baseTokens).toBe(read.estimate!.compacted.baseTokens);
        // This send's selection alone: no keyword is on, so the lore leaves the section with the old standing.
        expect(compacted.sent).toHaveLength(2);
        expect(compacted.sent[0]).toContain(`${BEN}\nBen: Distrusts him`);
        expect(compacted.sent[1]).toBe(first.sent[2]);
        expect(compacted.sent.join("\n")).not.toMatch(/\bTrusts him|<Update \d+>|Cloud|Hail/);
        // The send before keeps the report it was stored with.
        const replies = current(id).message.filter(({ role }) => role === "char");
        expect((replies.at(-2)!.generationInfo?.context as ContextReport).dynamicSection).toEqual(quiet.section);

        // It accumulates again from the new base.
        writeMemory(runnerStore, id, "k", { pages: [ada("Forgives him")] });
        const again = await send(id, "quiet");
        expect(again.section).toMatchObject({ action: "append", patches: 1, itemChanges: 1 });
        expect(again.sent.slice(0, 2)).toEqual(compacted.sent);
        expect(again.sent[2]).toContain(`<Update 1>\nUpdated: ${BEN}\nBen: Forgives him`);
    });

    it("waits for the assumed cache lifetime with a scheduled compaction, through a failed send", async () => {
        const id = await seed();
        await send(id, "rain");
        writeMemory(runnerStore, id, "k", { pages: [ada("Distrusts him")] });
        const changed = await send(id, "rain");
        const read = await preview(id);
        const scheduled = await confirm(id, read.stamp, "expiry");
        expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
        expect((await preview(id)).scheduled).toBe(true);

        // Before the lifetime ends, a failed send and a successful one leave the schedule waiting.
        vi.setSystemTime(start + MINUTE);
        providerState.mode = { status: 500, chunks: [], delayMs: 0 };
        expect((await job("send", id, { input: "rain" })).terminal).toMatchObject({ type: "error" });
        providerState.mode = { chunks: ["Reply."], delayMs: 0 };
        expect(sectionSent()).toEqual(changed.sent);
        const early = await send(id, "rain");
        expect(early.section).toMatchObject({ action: "reuse", patches: 1 });
        expect((await preview(id)).scheduled).toBe(true);

        // The first send after it compacts, once, and says it was the schedule.
        vi.setSystemTime(start + 3 * MINUTE + 1);
        const expired = await send(id, "rain");
        expect(expired.section).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "expiry",
            before: { patches: 1 },
        });
        expect(expired.sent).toHaveLength(3);
        expect(expired.sent.join("\n")).not.toMatch(/\bTrusts him|<Update \d+>/);
        expect((await preview(id)).scheduled).toBe(false);
        const after = await send(id, "rain");
        expect(after.section).toMatchObject({ action: "reuse", patches: 0 });
        expect(after.sent).toEqual(expired.sent);
    });
});

it("accepts a compaction schedule if only a failed writer run was logged", async () => {
    const id = await seed();
    await send(id, "rain");
    writeMemory(runnerStore, id, "k", { pages: [ada("Distrusts him")] });
    await send(id, "rain");
    const read = await preview(id);
    writeMemory(runnerStore, id, "k", { runs: [{ ...memoryRecords(["test-failed-run"]).runs[0], result: "failed" }] });
    expect((await preview(id)).estimate).toEqual(read.estimate);
    const result = await confirm(id, read.stamp, "expiry");
    expect(result.status, JSON.stringify(result.body)).toBe(200);
});

it("accepts immediate compaction once after a failed writer run log, and rejects same-length memory edits", async () => {
    const id = await seed();
    await send(id, "rain");
    writeMemory(runnerStore, id, "k", { pages: [ada("Distrusts him")] });
    await send(id, "rain");
    const read = await preview(id);
    writeMemory(runnerStore, id, "k", { runs: [{ ...memoryRecords(["test-failed-now"]).runs[0], result: "failed" }] });
    const first = await confirm(id, read.stamp, "now");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // Duplicate confirmation with the same stamp is still refused.
    expect((await confirm(id, read.stamp, "now")).status).toBe(409);

    // Same-length body replacement ("Distrusts him" -> "Suspects  him") still invalidates the preview.
    await send(id, "rain");
    writeMemory(runnerStore, id, "k", { pages: [ada("Mistrusts him")] });
    await send(id, "rain");
    const beforeEdit = await preview(id);
    writeMemory(runnerStore, id, "k", { pages: [ada("Suspects  him")] });
    const stale = await confirm(id, beforeEdit.stamp, "now");
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    expect(stale.body).toMatchObject({ reason: "stale" });
});

it("accepts confirmation under default automatic cadence when the background writer fails and writes its receipt", async () => {
    const setCadence = async (cadence: "everyTurn" | "manual") => {
        const presets = await single("hypaV3Presets");
        const { items, selectedId } = presets.data;
        const res = await batch({
            ops: [
                {
                    kind: "hypaV3Presets",
                    id: "main",
                    baseRevision: presets.revision,
                    data: {
                        ...presets.data,
                        items: items.map((item: any) =>
                            item.id === selectedId
                                ? {
                                      ...item,
                                      settings: {
                                          ...item.settings,
                                          structured: { ...item.settings.structured, cadence },
                                      },
                                  }
                                : item,
                        ),
                    },
                },
            ],
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    await setCadence("everyTurn");
    try {
        for (const when of ["expiry", "now"] as const) {
            const id = await seed();
            await send(id, "rain");
            writeMemory(runnerStore, id, "k", { pages: [ada("Distrusts him")] });

            // Hold the background writer's LLM call after send #2 so preview runs before it fails.
            const writerArrived = deferred<void>();
            const releaseWriter = deferred<void>();
            const resume = cleanupOnce(() => releaseWriter.resolve());
            let calls = 0;
            providerState.onRequest = async () => {
                calls += 1;
                if (calls === 2) {
                    writerArrived.resolve();
                    await releaseWriter.promise;
                }
            };
            await send(id, "rain");
            await writerArrived.promise;
            const read = await preview(id);
            const chatRevBefore = (await readChat(id)).revision;
            const runsBefore = runnerStore.memory.readContents(id, "k")!.runs.length;
            providerState.onRequest = null;
            resume();
            await server.context.memoryTasks!.drain();

            const runsAfter = runnerStore.memory.readContents(id, "k")!.runs;
            expect(runsAfter.length).toBeGreaterThanOrEqual(runsBefore);
            expect(runsAfter.some((run) => run.result === "failed")).toBe(true);
            // The failed writer also patched its display receipt onto the confirmed reply.
            expect((await readChat(id)).revision).not.toBe(chatRevBefore);

            const result = await confirm(id, read.stamp, when);
            expect(result.status, `${when}: ${JSON.stringify(result.body)}`).toBe(200);
            expect((await confirm(id, read.stamp, when)).status).toBe(409);
        }
    } finally {
        providerState.onRequest = null;
        await setCadence("manual");
    }
});

it("does not send a relationship the writer had removed once a person restores it and deletes it", async () => {
    const id = await seed();
    const adaPage = () => runnerStore.memory.readRecord(id, "k", "pages", "ada")!.data as MemoryPage;
    await send(id, "rain");
    const dropped: PageChanges = new Map();
    changeRelationship(
        dropped,
        adaPage(),
        { target: { kind: "page", pageId: "ben" }, standing: null, kind: "delete" },
        { eventId: "writer", sources: [], at: 2, newId: () => "drop" },
        [],
        new Map(),
    );
    writeMemory(runnerStore, id, "k", { pages: [...dropped.values()].map(({ page }) => page) });
    const removed = await send(id, "rain");
    expect(removed.sent.at(-1)).toContain(`<Update 1>\nRemoved: ${BEN}\n</Update 1>`);
    expect(texts().join("\n")).toContain("Trusts him");
    const untouched = await send(id, "rain");
    expect(untouched.section).toMatchObject({ action: "reuse", patches: 1 });
    expect(untouched.sent).toEqual(removed.sent);

    /** What the memory panel posts for a person's change. */
    const post = async (route: "edits" | "revert", change: Record<string, unknown>) => {
        const { revision } = runnerStore.memory.readContents(id, "k")!;
        const res = await api(`/api/memory/structured/${id}/k/${route}`, {
            method: "POST",
            body: JSON.stringify({ revision, ...change }),
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    await post("revert", { pageId: "ada", historyId: adaPage().history.at(-1)!.id });
    expect(adaPage().relationships!.map((rel) => rel.id)).toContain("rel-ben");
    await post("edits", { edit: { kind: "relationshipDelete", pageId: "ada", relationshipId: "rel-ben" } });
    const deleted = await send(id, "rain");
    expect(texts().join("\n")).not.toContain("Trusts him");
    expect(deleted.section).toMatchObject({ action: "rebuild", reason: "revoked", patches: 0 });
    expect((await send(id, "rain")).sent).toEqual(deleted.sent);
});

it.each(["delete", "disable"])("does not send withdrawn injected lore after %s", async (mode) => {
    await patchPreset("modelProfiles", profileId, {
        dynamicCompaction: { patchCount: 20, itemChanges: 5, stalePercent: 20, patchTokens: 10000 },
    });
    const extra = { ...lore("@@inject_lore Cloud\nWITHDRAWN_LINE", "rain"), id: "extra", comment: "Extra" };
    const id = await seedCharacter({
        name: "Ada",
        messages: [{ role: "user", chatId: "u", data: "first" }],
        chat: { memoryEnabled: true, memoryMode: "structuredMemory" },
        extra: { globalLore: [...LORE, extra], loreSettings: { scanDepth: 1, tokenBudget: 500 } },
    });
    writeMemory(runnerStore, id, "k", { pages: [ada("Trusts him"), page("ben", "Ben"), page("cole", "Cole"), scene] });
    await send(id, "rain");
    expect(texts().join(" ")).toContain("WITHDRAWN_LINE");
    const read = await api("/api/resources/read", {
        method: "POST",
        body: JSON.stringify({ refs: [{ kind: "characters", id }] }),
    });
    const [stored] = read.body.items;
    const result =
        mode === "delete"
            ? await batch({
                  ops: [
                      {
                          kind: "characters",
                          id,
                          baseRevision: stored.revision,
                          data: { ...stored.data, globalLore: LORE },
                      },
                  ],
              })
            : await batch({
                  chats: [
                      {
                          characterId: id,
                          chatId: "k",
                          baseRevision: (await readChat(id)).revision,
                          ops: [{ op: "meta", set: { loreOverrides: [{ entry: extra, off: true }] } }],
                      },
                  ],
              });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    await send(id, "rain");
    expect(texts().join(" ")).not.toContain("WITHDRAWN_LINE");
});
