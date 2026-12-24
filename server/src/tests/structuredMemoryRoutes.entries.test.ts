// @vitest-environment node
import { expect, it } from "vitest";
import type { MemoryPage, MemoryPageEntry, MemorySection, MemoryThread } from "../../../shared/structuredMemory.ts";
import { greetingSourceHash } from "../data/memoryStore.ts";
import {
    answer,
    base,
    characterId,
    chatId,
    event,
    page,
    server,
    setupStructuredMemoryRoutes,
    memorySnapshot,
} from "./structuredMemoryRoutesHarness.ts";

setupStructuredMemoryRoutes();

it("refuses an orphan event sweep when the pinned snapshot is gone and preserves stored memory", async () => {
    const s = await server();
    const retracted = {
        ...event("greeting-event"),
        status: "retracted" as const,
        greeting: { fmIndex: -1, hash: greetingSourceHash("Pinned greeting") },
    };
    const revision = s.write({ events: [retracted] });
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [{ op: "meta", set: { characterVersionId: "gone" } }],
            },
        ],
    });
    const before = memorySnapshot(s, chatId);
    // The head has no greeting. Falling back to it would wrongly sweep this greeting citation.
    const response = await s.json(`${base}/events/remove`, {
        revision,
        ids: [retracted.id],
        orphans: true,
    });
    expect.soft(response.status).toBe(409);
    expect.soft(await response.json()).toMatchObject({ error: "characterVersionGone", versionId: "gone" });
    expect(memorySnapshot(s, chatId)).toEqual(before);
});

const charPage = (id: string, title: string, extra: Partial<MemoryPage> = {}): MemoryPage => ({
    ...page(id, `${title} bio`),
    type: "character",
    title,
    sections: [{ heading: "identity", body: `${title} bio`, provenance: [], sources: [], locked: false, updatedAt: 1 }],
    ...extra,
});

it("applies entryAdd, entryEdit, entryLock, entryKeep, entryRelease, and entryDelete via /edits with link validation", async () => {
    const s = await server();
    const harbor: MemoryPage = { ...page("harbor", "Harbor overview"), type: "location", title: "Harbor" };
    const thread: MemoryThread = { id: "t1", title: "Search pier", who: ["ada"], state: "open" };
    const legacyLocked = charPage("locked-char", "Locked", {
        sections: [
            { heading: "identity", body: "Locked bio", provenance: [], sources: [], locked: false, updatedAt: 1 },
            { heading: "condition", body: "Injured leg", provenance: [], sources: [], locked: true, updatedAt: 1 },
            { heading: "goals", body: "Old legacy goal", provenance: [], sources: [], locked: false, updatedAt: 1 },
        ],
    });
    let revision = s.write({
        pages: [charPage("ada", "Ada"), harbor, legacyLocked],
        threads: [thread],
        events: [{ ...event("e-ret"), status: "retracted" }],
    });

    // Rejects invalid targetThreadId
    await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "entryAdd",
                pageId: "ada",
                slot: "goals",
                label: "Missing thread",
                text: "Test",
                targetThreadId: "missing",
            },
        }),
        400,
    );

    // Rejects the name of a line in the slot's old section, which the write would turn into an entry
    await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "entryAdd",
                pageId: "locked-char",
                slot: "goals",
                label: "old legacy goal",
                text: "New goal",
            },
        }),
        400,
    );

    // Rejects adding entry into locked legacy slot, even after initializing another slot
    const addedGoalOnLegacy = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "entryAdd", pageId: "locked-char", slot: "goals", label: "Pier", text: "Go to pier" },
        }),
    );
    revision = addedGoalOnLegacy.revision;
    // The old goal stays as an entry of its own beside the person's
    expect(addedGoalOnLegacy.data.entries.map(({ label, text }: MemoryPageEntry) => [label, text])).toEqual([
        ["Pier", "Go to pier"],
        ["Old legacy goal", "Old legacy goal"],
    ]);
    expect(addedGoalOnLegacy.data.sections.map(({ heading }: MemorySection) => heading)).toEqual([
        "identity",
        "condition",
    ]);
    await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "entryAdd", pageId: "locked-char", slot: "condition", label: "Leg", text: "Healed" },
        }),
        400,
    );

    // sectionAdd rejects entry slots on character pages, while sectionDelete cleans legacy sections
    await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "sectionAdd", pageId: "ada", heading: "inventory", body: "Key" },
        }),
        400,
    );

    const added = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "entryAdd",
                pageId: "ada",
                slot: "inventory",
                label: "Brass Key",
                text: "Opens the gate",
                targetPageId: "harbor",
                targetThreadId: "t1",
            },
        }),
    );
    revision = added.revision;
    const entryId = added.data.entries[0].id as string;
    expect(added.data.entries[0]).toMatchObject({
        slot: "inventory",
        label: "Brass Key",
        text: "Opens the gate",
        targetPageId: "harbor",
        targetThreadId: "t1",
        userCorrected: true,
    });

    const edited = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "entryEdit",
                pageId: "ada",
                entryId,
                label: "Iron Key",
                text: "Opens the north gate",
                targetPageId: null,
                targetThreadId: null,
            },
        }),
    );
    revision = edited.revision;
    expect(edited.data.entries[0].label).toBe("Iron Key");
    expect(edited.data.entries[0].targetPageId).toBeUndefined();
    expect(edited.data.entries[0].targetThreadId).toBeUndefined();

    const locked = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "entryLock", pageId: "ada", entryId, locked: true },
        }),
    );
    revision = locked.revision;
    expect(locked.data.entries[0].locked).toBe(true);

    const released = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "entryRelease", pageId: "ada", entryId },
        }),
    );
    revision = released.revision;
    expect(released.data.entries[0].userCorrected).toBeUndefined();

    // Flag entry unsupported directly in store to verify entryKeep + health aggregation + scalar array safety
    const pageWithUnsupported: MemoryPage = {
        ...released.data,
        entries: [
            {
                ...released.data.entries[0],
                unsupported: true,
                provenance: ["e-ret"],
            },
        ],
    };
    const scalarPoisonPage: MemoryPage = {
        ...harbor,
        // Simulate malformed JSON element inside entries array to ensure SQLite json_each element type guard holds
        entries: ["oops" as never],
    };
    revision = s.write({
        pages: [pageWithUnsupported, scalarPoisonPage],
        events: [{ ...event("e-ret"), status: "retracted" }],
    });

    const contentsBeforeKeep = await answer(await s.request(base));
    expect(contentsBeforeKeep.health).toMatchObject({ unsupportedSections: 1 });
    expect(contentsBeforeKeep.unsupportedPages).toContain("ada");

    const findRes = await answer(await s.request(`${base}/find?${new URLSearchParams({ q: "north gate" })}`));
    expect(findRes.hits).toContainEqual(
        expect.objectContaining({ kind: "page", id: "ada", heading: "inventory", entryId }),
    );

    const kept = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "entryKeep", pageId: "ada", entryId, preserve: false },
        }),
    );
    revision = kept.revision;
    expect(kept.data.entries[0].unsupported).toBeUndefined();
    expect(kept.data.entries[0].provenance).toEqual([]);

    const deleted = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "entryDelete", pageId: "ada", entryId },
        }),
    );
    expect(deleted.data.entries).toEqual([]);
    const finalContents = await answer(await s.request(base));
    expect(finalContents.health).toMatchObject({ unsupportedSections: 0 });
    expect(finalContents.unsupportedPages).toEqual([]);
    expect(characterId && chatId).toBeTruthy();
});
