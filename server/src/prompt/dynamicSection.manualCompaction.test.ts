// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DynamicCompactionPolicy, DynamicSectionUsage } from "../../../shared/dynamicCompaction.ts";
import {
    createDynamicSectionStore,
    type DynamicCompactionCandidate,
    dynamicItemBlock,
    type DynamicItem,
    type DynamicRenderer,
    type DynamicSection,
    type DynamicSectionScope,
    latestDynamicItems,
    measureDynamicSection,
    planDynamicSection,
} from "./dynamicSection.ts";

const render: DynamicRenderer = (items) =>
    items.length === 0
        ? []
        : [{ role: "system", content: ["Ongoing details:", ...items.map(dynamicItemBlock)].join("\n") }];
const page = (id: string, text: string): DynamicItem => ({ key: `memory:${id}`, label: id, text });
const scope: DynamicSectionScope = {
    chaId: "c",
    chatId: "chat",
    epoch: "e1",
    modelKey: "m",
    fmIndex: -1,
    settingsFingerprint: "s",
};
const TTL = 300_000;
const NO_LIMITS: DynamicCompactionPolicy = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};
const characters = (text: string) => text.length;
const tokensOf = (usage: DynamicSectionUsage) => usage.baseTokens + usage.patchTokens;

type PlanArg = Parameters<typeof planDynamicSection>[0];

/**
 * Sends as the runner does: a lease, a plan from what it holds, and a commit with the plan's compaction candidate,
 * measured in characters. `fail` plans and commits nothing, as a failed reply.
 */
function chat(policy: DynamicCompactionPolicy = NO_LIMITS) {
    const store = createDynamicSectionStore({ now: () => 0 });
    let now = 1_000;
    return {
        store,
        advance(ms: number) {
            now += ms;
        },
        async send(
            items: readonly DynamicItem[],
            requestId: string,
            extra: Partial<PlanArg> & { fail?: boolean } = {},
        ) {
            const lease = store.lease(scope);
            const plan = await planDynamicSection({
                committed: lease.committed,
                items,
                rebuildItems: extra.rebuildItems ?? items,
                render,
                requestId,
                now,
                ttlMs: TTL,
                policy,
                countTokens: characters,
                manualBase: lease.manual !== undefined,
                compactOnExpiry: lease.onExpiry,
                ...extra,
            });
            if (!extra.fail) {
                const sent = await measureDynamicSection(plan.section, characters);
                const compaction: DynamicCompactionCandidate = {
                    section: plan.compacted,
                    sent,
                    compacted: await measureDynamicSection(plan.compacted, characters),
                    offLoreTokens: 0,
                    cacheTtlMs: extra.ttlMs ?? TTL,
                };
                lease.commit(plan.section, now, { compaction, expired: plan.expired });
            }
            now += 1_000;
            return { plan, lease };
        },
        status: () => store.inspect(scope.chaId, scope.chatId)!,
    };
}

/** Three sends that change Alice twice: a base and two patches, whose replaced texts a compaction drops. */
async function patchedChat(policy?: DynamicCompactionPolicy) {
    const c = chat(policy);
    await c.send([page("Alice", "Alice | present: kitchen")], "r1");
    await c.send([page("Alice", "Alice | present: garden")], "r2");
    await c.send([page("Alice", "Alice | present: cellar")], "r3");
    return c;
}

const text = (section: DynamicSection) => latestDynamicItems(section).map(({ text }) => text);

describe("a person's compaction between sends", () => {
    it("previews without changing anything, and the next send continues the section", async () => {
        const c = await patchedChat();
        const before = c.status();
        expect(before.candidate?.sent.patches).toBe(2);
        expect(tokensOf(before.candidate!.compacted)).toBeLessThan(tokensOf(before.candidate!.sent));
        expect(c.store.inspect(scope.chaId, scope.chatId)).toEqual(before);
        const { plan } = await c.send([page("Alice", "Alice | present: attic")], "r4");
        expect(plan).toMatchObject({ action: "append" });
        expect(plan.section.patches).toHaveLength(3);
    });

    it("puts the snapshot in place now, and the next send carries it out once as a request", async () => {
        const c = await patchedChat();
        const { stamp, candidate } = c.status();
        const result = c.store.compactNow(scope.chaId, scope.chatId, stamp);
        expect(result).toMatchObject({ outcome: "compacted" });
        const after = c.status();
        expect(after.manual).toEqual({ before: candidate!.sent, after: candidate!.compacted, at: 0 });
        expect(c.store.get(scope)?.patches).toEqual([]);
        // A second click with the stamp it read, or a fresh one, finds nothing more to do.
        expect(c.store.compactNow(scope.chaId, scope.chatId, stamp)).toEqual({ outcome: "stale" });
        expect(c.store.compactNow(scope.chaId, scope.chatId, after.stamp)).toEqual({ outcome: "nothingToFree" });

        const { plan, lease } = await c.send([page("Alice", "Alice | present: cellar")], "r4");
        expect(lease.manual).toEqual({ before: candidate!.sent });
        expect(plan).toMatchObject({ action: "rebuild", reason: "compact", requested: "now" });
        expect(plan.entries).toEqual([
            { role: "system", content: "Ongoing details:\n[Alice]\nAlice | present: cellar" },
        ]);
        expect(c.status().manual).toBeUndefined();
        const next = await c.send([page("Alice", "Alice | present: cellar")], "r5");
        expect(next.plan.action).toBe("reuse");
    });

    it("takes the latest items when they changed since, still as one compaction", async () => {
        const c = await patchedChat();
        c.store.compactNow(scope.chaId, scope.chatId, c.status().stamp);
        const { plan } = await c.send([page("Alice", "Alice | present: attic")], "r4");
        expect(plan).toMatchObject({ action: "rebuild", reason: "compact", requested: "now" });
        expect(plan.section.patches).toEqual([]);
        expect(text(plan.section)).toEqual(["Alice | present: attic"]);
    });

    it("keeps the snapshot through a failed send, and a mandatory rebuild still names its reason", async () => {
        const c = await patchedChat();
        c.store.compactNow(scope.chaId, scope.chatId, c.status().stamp);
        await c.send([page("Alice", "Alice | present: cellar")], "r4", { fail: true });
        expect(c.status().manual).toBeDefined();
        const { plan } = await c.send([page("Alice", "Alice | present: cellar")], "r5", { rebuild: "revoked" });
        expect(plan).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(plan.requested).toBeUndefined();
    });

    it("refuses a section without a smaller candidate, or without one at all", async () => {
        const c = chat();
        expect(c.store.compactNow(scope.chaId, scope.chatId, 1)).toEqual({ outcome: "none" });
        await c.send([page("Alice", "A")], "r1");
        expect(c.store.compactNow(scope.chaId, scope.chatId, c.status().stamp)).toEqual({ outcome: "nothingToFree" });
        c.store.lease(scope).commit(c.store.get(scope)!, 5_000);
        expect(c.status().candidate).toBeUndefined();
        expect(c.store.compactNow(scope.chaId, scope.chatId, c.status().stamp)).toEqual({ outcome: "noEstimate" });
    });

    it("refuses a stamp read before a send committed", async () => {
        const c = await patchedChat();
        const { stamp } = c.status();
        await c.send([page("Alice", "Alice | present: attic")], "r4");
        expect(c.store.compactNow(scope.chaId, scope.chatId, stamp)).toEqual({ outcome: "stale" });
        expect(c.store.scheduleCompaction(scope.chaId, scope.chatId, stamp)).toEqual({ outcome: "stale" });
        expect(c.store.get(scope)?.patches).toHaveLength(3);
    });
});

describe("a compaction scheduled for the cache's assumed end", () => {
    it("waits through sends before it, then applies once on the first send after it", async () => {
        const c = await patchedChat();
        expect(c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp)).toMatchObject({
            outcome: "scheduled",
            status: { scheduled: true },
        });
        const early = await c.send([page("Alice", "Alice | present: attic")], "r4");
        expect(early.lease.onExpiry).toBe(true);
        expect(early.plan.action).toBe("append");
        expect(c.status().scheduled).toBe(true);

        c.advance(TTL);
        const due = await c.send([page("Alice", "Alice | present: attic")], "r5");
        expect(due.plan).toMatchObject({ action: "rebuild", reason: "compact", requested: "expiry", expired: true });
        expect(c.status().scheduled).toBe(false);
        c.advance(TTL);
        const later = await c.send([page("Alice", "Alice | present: roof")], "r6");
        expect(later.lease.onExpiry).toBe(false);
        expect(later.plan.action).toBe("append");
    });

    it("is used up by a send after the cache's end that had nothing to compact", async () => {
        const c = chat();
        await c.send([page("Alice", "A")], "r1");
        c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp);
        c.advance(TTL);
        expect((await c.send([page("Alice", "A")], "r2")).plan.action).toBe("reuse");
        expect(c.status().scheduled).toBe(false);
    });

    it("is dropped by an automatic compaction before it, so it never compacts twice", async () => {
        const c = await patchedChat({ ...NO_LIMITS, patchCount: 3 });
        c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp);
        const limit = await c.send([page("Alice", "Alice | present: attic")], "r4");
        expect(limit.plan).toMatchObject({ action: "rebuild", reason: "patchCount" });
        expect(c.status().scheduled).toBe(false);
        c.advance(TTL);
        const after = await c.send([page("Alice", "Alice | present: roof")], "r5");
        expect(after.plan.action).toBe("append");
    });

    it("is dropped by a compaction now and by its cancellation, which changes the stamp alone", async () => {
        const c = await patchedChat();
        c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp);
        const cancelled = c.store.cancelSchedule(scope.chaId, scope.chatId);
        expect(cancelled).toMatchObject({ outcome: "unscheduled", status: { scheduled: false } });
        expect(c.store.get(scope)?.patches).toHaveLength(2);
        c.advance(TTL);
        expect((await c.send([page("Alice", "Alice | present: attic")], "r4")).plan.action).toBe("append");

        c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp);
        c.store.compactNow(scope.chaId, scope.chatId, c.status().stamp);
        expect(c.status().scheduled).toBe(false);
        expect(c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp)).toEqual({
            outcome: "nothingToFree",
        });
    });

    it("is refused when the send assumed no cache lifetime, and dropped by another model's section", async () => {
        const c = chat();
        await c.send([page("Alice", "A")], "r1", { ttlMs: 0 });
        expect(c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp)).toEqual({
            outcome: "noExpiry",
        });
        await c.send([page("Alice", "B")], "r2");
        c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp);
        c.store.lease({ ...scope, modelKey: "n" }).commit(c.store.get(scope)!);
        expect(c.status().scheduled).toBe(false);
        expect(c.store.lease(scope).onExpiry).toBe(false);
    });

    it("ends with the chat", async () => {
        const c = await patchedChat();
        c.store.scheduleCompaction(scope.chaId, scope.chatId, c.status().stamp);
        c.store.invalidateChat(scope.chaId, scope.chatId);
        expect(c.store.inspect(scope.chaId, scope.chatId)).toBeUndefined();
        expect(c.store.cancelSchedule(scope.chaId, scope.chatId)).toEqual({ outcome: "none" });
    });
});
