import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { DraftJournal, LayerWrites } from "./storage/draftJournal";
import { characterTrashTransport } from "./storage/tests/fakeResourceServer";
import { plain } from "./storage/tests/mutationStoresHarness";
import { writeEntries } from "./storage/tests/journalWrites";
import {
    batchPath,
    drain,
    flush,
    hideUnsent,
    latch,
    locks,
    openPage,
    ops,
    otherJournals,
    releases,
    server,
    setupBootstrapJournalRecoveryTests,
    transport,
} from "./tests/bootstrapJournalRecoveryHarness";

const io = vi.hoisted(() => ({
    fetch: null as null | ((path: string, init?: RequestInit) => Promise<Response>),
    alertError: vi.fn(),
}));
vi.mock("./storage/serverAuth", async () =>
    (await import("./tests/bootMocks")).createBootMock("serverAuth", {
        // `authFetch`'s contract: `beforeDispatch` runs after authentication and signing, right before the request.
        authFetch: (path, init, options) => {
            options?.beforeDispatch?.();
            return io.fetch!(path, init);
        },
    }),
);
vi.mock("./alert", async () => (await import("./tests/alertMock")).createAlertMock({ alertError: io.alertError }));
vi.mock("./plugins/plugins.svelte", async () => (await import("./tests/bootMocks")).createBootMock("plugins"));
vi.mock("./storage/browserLocalImport", async () =>
    (await import("./tests/bootMocks")).createBootMock("browserLocalImport"),
);
vi.mock("./network/eventFeed", async () => (await import("./tests/bootMocks")).createBootMock("eventFeed"));
vi.mock("./network/pushNotifications", async () =>
    (await import("./tests/bootMocks")).createBootMock("pushNotifications"),
);
vi.mock("./process/serverCommands", async () => (await import("./tests/bootMocks")).createBootMock("serverCommands"));
vi.mock("./observer.svelte", async () => (await import("./tests/bootMocks")).createBootMock("observer"));
vi.mock("./router/router.svelte", async () => (await import("./tests/bootMocks")).createBootMock("router"));

const { boot, reload } = setupBootstrapJournalRecoveryTests(io);

const UI = "ui\0main";
const CHARACTER = "characters\0c";
const DAY = 86_400_000;

// Only HTTP runs on the frozen server clock; boot and journal recovery see the skewed browser.
function freezeServerClock(now: number) {
    const fetch = io.fetch!;
    let active = 0;
    let browserTime = Date.now();
    io.fetch = async (path, init) => {
        if (active++ === 0) {
            browserTime = Date.now();
            vi.setSystemTime(now);
        }
        try {
            return await fetch(path, init);
        } finally {
            if (--active === 0) vi.setSystemTime(browserTime);
        }
    };
}

// Assert the whole outgoing value whether the normal cycle chooses data or a field patch.
function writes(kind: string, base: Record<string, unknown>) {
    return ops(kind).map((op) => {
        if (!op.patch) return op;
        const { patch, ...rest } = op;
        const data = { ...base, ...patch.set };
        for (const key of patch.remove ?? []) delete data[key];
        expect(Object.keys(patch).every((key) => key === "set" || key === "remove")).toBe(true);
        return { ...rest, data };
    });
}
const intent = (text: string | null, baseRevision: string | null) => ({
    op: text === null ? ("delete" as const) : baseRevision === null ? ("create" as const) : ("update" as const),
    text,
    baseRevision,
});
async function put(journal: DraftJournal, target: string, layers: LayerWrites<"record">, epoch = server.store.epoch()) {
    expect(
        await writeEntries(journal, [{ epoch, scope: "record", target, version: journal.nextVersion(), layers }]),
    ).toEqual(["written"]);
}

type Page = Awaited<ReturnType<typeof boot>>;

// An actual edit and unanswered network write produce the durable row on the first page.
async function unanswered(page: Page, edit: () => void, landed = false) {
    if (landed) server.dropNextBatchResponse = true;
    else server.failNext = { status: 0, times: 1, match: batchPath };
    edit();
    await vi.advanceTimersByTimeAsync(500);
    await drain();
    const rows = await page.journal.readOwn();
    expect(rows.some((row) => row.scope === "record" && row.layers.sent)).toBe(true);
    return rows;
}

/**
 * An edit is saved without its answer and set back by hand, the page closes, and another device saves. After the next
 * boot the draft is applied with a yes to all that is asked; returns what that was.
 */
async function applyUndone(edit: (page: Page) => void, undo: (page: Page) => void, elsewhere: () => void) {
    const page = await boot();
    await flush();
    await unanswered(page, () => edit(page), true);
    undo(page);
    await hideUnsent();
    elsewhere();
    const second = await reload();
    await flush();
    expect(second.recoveryDrafts.entries).toHaveLength(1);
    const [draft] = second.recoveryDrafts.entries;
    const recovery = await import("./storage/journalRecovery");
    const { units } = await recovery.recoveryDraftReplacements(draft);
    await recovery.applyRecoveryDraft(draft, units);
    await flush();
    return units;
}

describe("boot journal recovery", () => {
    it("recovers the first chat before initializing a chatless character", async () => {
        expect(server.order("c")?.ids ?? []).toEqual([]);
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const snapshot = { id: "first-chat", name: "Recovered chat", note: "", localLore: [], message: [] };
        expect(
            await writeEntries(page.journal, [
                {
                    epoch: server.store.epoch(),
                    scope: "chat",
                    target: "c\0first-chat",
                    version: page.journal.nextVersion(),
                    layers: {
                        pending: { baseRevision: null, groupId: "first-create", ops: [], createSnapshot: snapshot },
                    },
                },
            ]),
        ).toEqual(["written"]);

        await boot(page);
        await flush();
        const [stored] = server.store.readRefs([], { chatCollections: ["c"] }).chatCollections;
        expect(page.chat.chatList("c").map((chat) => chat.id)).toEqual([snapshot.id]);
        expect(stored.chats.map(({ id }) => id)).toEqual([snapshot.id]);
        expect(stored.order?.ids).toEqual([snapshot.id]);
    });

    it("keeps an unanswered create and its later delete together when the character is still absent", async () => {
        const page = await openPage();
        const target = "characters\0missing";
        expect(await page.journal.start()).toBe(true);
        await put(page.journal, target, {
            sent: {
                ...intent(JSON.stringify({ chaId: "missing", name: "Unanswered" }), null),
                dispatched: true,
                inDoubt: true,
            },
        });
        await put(page.journal, target, { latest: intent(null, null) });
        const [row] = await page.journal.readOwn();

        await boot(page);
        await flush();
        expect(await page.journal.listDrafts()).toMatchObject([{ scope: "record", target, layers: row.layers }]);
        expect(await page.journal.readOwn()).toEqual([]);
        expect(server.record("characters", "missing")).toBeNull();
        expect(ops("characters")).toEqual([]);
    });

    it.each(["field edit", "untrash"] as const)(
        "replays a recoverable %s despite a browser clock four days ahead without deleting server trash",
        async (kind) => {
            const serverTime = Date.now();
            const marked = await characterTrashTransport(server).fetch("/api/character-trash/trash", {
                method: "POST",
                headers: { "x-resource-epoch": server.store.epoch() },
                body: JSON.stringify({ characterId: "c", revision: server.record("characters", "c")!.revision }),
            });
            expect(marked.status).toBe(200);
            const stored = server.record("characters", "c")!;
            vi.setSystemTime(serverTime + 4 * DAY);
            const page = await openPage();
            expect(await page.journal.start()).toBe(true);
            await put(page.journal, CHARACTER, {
                latest: intent(
                    JSON.stringify({
                        ...plain(stored.data),
                        desc: "recover this edit",
                        ...(kind === "untrash" ? { trashTime: 0 } : {}),
                    }),
                    stored.revision,
                ),
            });
            freezeServerClock(serverTime);
            vi.setSystemTime(serverTime + 4 * DAY);
            await boot(page);
            await flush();
            expect(page.characters.findCharacter("c")).toMatchObject({
                desc: "recover this edit",
                trashTime: serverTime,
            });
            expect(server.record("characters", "c")!.data).toMatchObject({
                desc: "recover this edit",
                trashTime: serverTime,
            });
            expect(await page.journal.listDrafts()).toEqual([]);
            expect(await page.journal.readOwn()).toEqual([]);
            expect(ops("characters").filter((op) => op.delete)).toEqual([]);
        },
    );

    it.each(["create", "missing update", "conflicting update"] as const)(
        "uses normal journal rules for an old trash %s instead of browser expiry",
        async (kind) => {
            const serverTime = Date.now();
            vi.setSystemTime(serverTime + 4 * DAY);
            const page = await openPage();
            expect(await page.journal.start()).toBe(true);
            const id = kind === "conflicting update" ? "c" : "missing";
            const target = `characters\0${id}`;
            const base = kind === "create" ? null : server.record("characters", "c")!.revision;
            await put(page.journal, target, {
                latest: intent(
                    JSON.stringify({ chaId: id, name: "Recovered", desc: "keep", trashTime: serverTime }),
                    base,
                ),
            });
            const [source] = await page.journal.readOwn();
            if (kind === "conflicting update") server.set("characters", "c", { chaId: "c", name: "Remote edit" });
            freezeServerClock(serverTime);
            vi.setSystemTime(serverTime + 4 * DAY);
            await boot(page);
            await flush();
            if (kind === "create") {
                expect(server.record("characters", id)!.data).toMatchObject({ desc: "keep", trashTime: serverTime });
                expect(await page.journal.listDrafts()).toEqual([]);
            } else {
                expect(await page.journal.listDrafts()).toMatchObject([{ target, layers: source.layers }]);
                expect(server.record("characters", id)?.data.name ?? null).toBe(
                    kind === "missing update" ? null : "Remote edit",
                );
                expect(ops("characters").filter((op) => op.id === id)).toEqual([]);
            }
            expect(ops("characters").filter((op) => op.delete)).toEqual([]);
        },
    );

    it("replays edits at every server retention boundary without browser boot pruning", async () => {
        const serverTime = Date.now();
        vi.setSystemTime(serverTime + 4 * DAY);
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        for (const [id, offset] of [
            ["under", -1],
            ["exact", 0],
            ["over", 1],
        ] as const) {
            vi.setSystemTime(serverTime - 3 * DAY - offset);
            server.set("characters", id, { chaId: id, name: id, trashTime: 1 });
            const record = server.record("characters", id)!;
            vi.setSystemTime(serverTime + 4 * DAY);
            await put(page.journal, `characters\0${id}`, {
                latest: intent(JSON.stringify({ ...plain(record.data), desc: "local edit" }), record.revision),
            });
        }
        freezeServerClock(serverTime);
        vi.setSystemTime(serverTime + 4 * DAY);
        await boot(page);
        await flush();
        for (const id of ["under", "exact", "over"]) {
            expect(page.characters.findCharacter(id)).toMatchObject({ desc: "local edit" });
            expect(server.record("characters", id)!.data.desc).toBe("local edit");
        }
        expect(await page.journal.listDrafts()).toEqual([]);
        expect(ops("characters").filter((op) => op.delete)).toEqual([]);
    });

    it("applying a recovered ui draft repaints colors, text, custom CSS, speed, and sizes without reloading", async () => {
        const initial = plain(server.record("ui", "main")!.data);
        server.set("ui", "main", {
            ...initial,
            colorScheme: { ...initial.colorScheme, type: "dark", bgcolor: "#111111" },
            textTheme: "standard",
            customCSS: "",
            animationSpeed: 1,
            sideBarSize: 0,
        });
        const current = await boot();
        await flush();
        const css = (name: string) => document.documentElement.style.getPropertyValue(name);
        expect(css("--risu-theme-bgcolor")).toBe("#111111");
        expect(css("--FontColorStandard")).toBe("#fafafa");
        expect(get(current.stores.CustomCSSStore)).toBe("");
        expect(css("--risu-animation-speed")).toBe("1s");
        expect(css("--sidebar-size")).toBe("24rem");

        const recovered = {
            ...plain(current.settings.ui),
            colorScheme: { ...plain(current.settings.ui.colorScheme), type: "light", bgcolor: "#eeeeee" },
            customCSS: ".chattext { letter-spacing: 2px; }",
            animationSpeed: 0.7,
            sideBarSize: 3,
        };
        const id = await current.journal.putDraft({
            epoch: server.store.epoch(),
            scope: "record",
            target: UI,
            layers: { latest: intent(JSON.stringify(recovered), server.record("ui", "main")!.revision) },
        });
        expect(id).not.toBeNull();
        await current.recoveryDrafts.refresh();
        const draft = current.recoveryDrafts.entries.find((entry) => entry.id === id)!;
        expect(draft).toBeDefined();
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");

        expect(await applyRecoveryDraft(draft)).toEqual({ skipped: [] });

        expect(css("--risu-theme-bgcolor")).toBe("#eeeeee");
        expect(document.documentElement.style.colorScheme).toBe("light");
        expect(css("--FontColorStandard")).toBe("#0f172a");
        expect(get(current.stores.CustomCSSStore)).toBe(".chattext { letter-spacing: 2px; }");
        expect(css("--risu-animation-speed")).toBe("0.7s");
        expect(css("--sidebar-size")).toBe("36rem");
        expect(location.reload).not.toHaveBeenCalled();
    });

    it.each(["cache hit", "fallback"] as const)(
        "resends unanswered settings and character edits once through a %s, keeping the server baseline and cache",
        async (mode) => {
            const first = await boot();
            await flush();
            const ui = plain(server.record("ui", "main"));
            const character = plain(server.record("characters", "c"));
            await unanswered(first, () => {
                first.settings.ui.theme = "journal theme";
                first.characters.updateCharacter("c", { desc: "journal description" });
            });
            transport.fallback = mode === "fallback";
            const second = await reload();
            expect(second.settings.ui.theme).toBe("journal theme");
            expect(second.characters.findCharacter("c")).toMatchObject({ desc: "journal description" });
            expect(second.sync.heldRecordSnapshot("ui", "main")).toEqual({
                revision: ui.revision,
                text: JSON.stringify(ui.data),
            });
            expect(second.sync.heldRecordSnapshot("characters", "c")).toEqual({
                revision: character.revision,
                text: JSON.stringify(character.data),
            });
            expect((await second.journal.readOwn()).map((row) => row.target).sort()).toEqual([CHARACTER, UI]);
            if (mode === "cache hit") {
                expect(transport.bootAnswers.at(-1)!.kinds.characters).toContainEqual({
                    id: "c",
                    revision: character.revision,
                    cached: true,
                });
                expect(server.requests.some((request) => request.path === "/api/resources")).toBe(false);
                const { appVer } = await import("./storage/database.svelte");
                const cached = await second.cache.indexedDbBootCacheStore(appVer).load();
                expect(
                    cached.records.find((record) => record.kind === "characters" && record.id === "c"),
                ).toMatchObject({
                    revision: character.revision,
                    text: JSON.stringify(character.data),
                });
            } else {
                expect(server.requests.filter((request) => request.path === "/api/resources")).toHaveLength(1);
            }
            await flush();
            expect(ops()).toEqual(
                expect.arrayContaining([
                    { kind: "ui", id: "main", baseRevision: ui.revision, data: { ...ui.data, theme: "journal theme" } },
                    {
                        kind: "characters",
                        id: "c",
                        baseRevision: character.revision,
                        data: { ...character.data, desc: "journal description" },
                    },
                ]),
            );
            expect(ops()).toHaveLength(2);
            expect(await second.journal.readOwn()).toEqual([]);
            const page = await reload();
            await flush();
            expect(ops()).toEqual([]);
            expect(page.recoveryDrafts.entries).toEqual([]);
        },
    );

    it.each([false, true])(
        "recognizes a landed write and cleans every old layer (newer local text: %s)",
        async (newer) => {
            const first = await boot();
            await flush();
            await unanswered(
                first,
                () => {
                    first.settings.ui.theme = "landed";
                },
                true,
            );
            if (newer) {
                first.settings.ui.theme = "newer";
                await vi.advanceTimersByTimeAsync(500);
                await drain();
            }
            const current = plain(server.record("ui", "main"));
            const second = await reload();
            expect(second.settings.ui.theme).toBe(newer ? "newer" : "landed");
            await flush();
            expect(writes("ui", current.data)).toEqual(
                newer
                    ? [
                          {
                              kind: "ui",
                              id: "main",
                              baseRevision: current.revision,
                              data: { ...current.data, theme: "newer" },
                          },
                      ]
                    : [],
            );
            expect(await second.journal.readOwn()).toEqual([]);
            const page = await reload();
            await flush();
            expect(ops()).toEqual([]);
            expect(page.recoveryDrafts.entries).toEqual([]);
        },
    );

    it("resends the unresolved sent text before newer local text on the acknowledged revision", async () => {
        const first = await boot();
        await flush();
        const base = plain(server.record("ui", "main"));
        await unanswered(first, () => {
            first.settings.ui.theme = "sent";
        });
        first.settings.ui.theme = "newer";
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        const second = await reload();
        expect(second.settings.ui.theme).toBe("newer");
        server.holdNextBatchResponse = true;
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        expect(server.releaseBatchResponse).not.toBeNull();
        expect(ops("ui")).toEqual([
            { kind: "ui", id: "main", baseRevision: base.revision, data: { ...base.data, theme: "sent" } },
        ]);
        const acknowledged = server.record("ui", "main")!.revision;
        server.releaseBatchResponse!();
        await drain();
        await flush();
        expect(writes("ui", base.data)).toEqual([
            { kind: "ui", id: "main", baseRevision: base.revision, data: { ...base.data, theme: "sent" } },
            { kind: "ui", id: "main", baseRevision: acknowledged, data: { ...base.data, theme: "newer" } },
        ]);
        expect(await second.journal.readOwn()).toEqual([]);
    });

    it("keeps a moved-base edit as a draft without overwriting the server", async () => {
        const first = await boot();
        await flush();
        const rows = await unanswered(first, () => {
            first.settings.ui.theme = "local";
        });
        server.set("ui", "main", { ...server.record("ui", "main")!.data, theme: "remote" });
        const second = await reload();
        expect(second.settings.ui.theme).toBe("remote");
        expect(second.recoveryDrafts.entries).toMatchObject([
            { target: UI, otherEpoch: false, layers: rows.find((row) => row.target === UI)!.layers },
        ]);
        expect(await second.journal.readOwn()).toEqual([]);
        expect(await second.journal.listDrafts()).toHaveLength(1);
        await flush();
        expect(ops()).toEqual([]);
    });

    it("drafts latest-only updates and deletes when the server revision has moved", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const ui = plain(server.record("ui", "main"));
        const character = plain(server.record("characters", "c"));
        await put(page.journal, UI, {
            latest: intent(JSON.stringify({ ...ui.data, theme: "unsent local theme" }), ui.revision),
        });
        await put(page.journal, CHARACTER, { latest: intent(null, character.revision) });
        const rows = await page.journal.readOwn();

        server.set("ui", "main", { ...ui.data, theme: "remote theme" });
        server.set("characters", "c", { ...character.data, desc: "remote description" });
        const remoteUi = plain(server.record("ui", "main"));
        const remoteCharacter = plain(server.record("characters", "c"));
        await boot(page);
        expect({
            theme: page.settings.ui.theme,
            character: page.characters.findCharacter("c"),
        }).toMatchObject({ theme: "remote theme", character: { desc: "remote description" } });
        expect(page.recoveryDrafts.entries).toHaveLength(2);
        expect(await page.journal.listDrafts()).toEqual(
            expect.arrayContaining(
                rows.map((row) =>
                    expect.objectContaining({ target: row.target, createdAt: row.createdAt, layers: row.layers }),
                ),
            ),
        );
        expect(await page.journal.readOwn()).toEqual([]);
        await flush();
        expect(ops("ui")).toEqual([]);
        expect(ops("characters")).toEqual([]);
        expect(server.record("ui", "main")).toEqual(remoteUi);
        expect(server.record("characters", "c")).toEqual(remoteCharacter);
    });

    it("applies a field set back by hand and leaves the field another device changed", async () => {
        const asked = await applyUndone(
            (page) => page.characters.updateCharacter("c", { desc: "typed" }),
            (page) => page.characters.updateCharacter("c", { desc: "Server description" }),
            () =>
                server.set("characters", "c", {
                    ...plain(server.record("characters", "c")!.data),
                    firstMessage: "theirs",
                }),
        );
        expect(server.record("characters", "c")!.data).toMatchObject({
            desc: "Server description",
            firstMessage: "theirs",
        });
        expect(asked).toEqual([]);
    });

    it("applies a change made after a recovered one and leaves the field another device changed", async () => {
        const first = await boot();
        await flush();
        await unanswered(first, () => (first.settings.ui.customBackground = "recovered"), false);
        await hideUnsent();
        const second = await reload();
        await flush();
        const ui = () => server.record("ui", "main")!.data as Record<string, unknown>;
        expect(ui().customBackground).toBe("recovered");

        second.settings.ui.customBackground = "typed";
        await hideUnsent();
        server.set("ui", "main", { ...ui(), customCSS: "theirs" });
        const third = await reload();
        await flush();
        const [draft] = third.recoveryDrafts.entries;
        const recovery = await import("./storage/journalRecovery");
        expect((await recovery.recoveryDraftReplacements(draft)).units).toEqual([]);
        await recovery.applyRecoveryDraft(draft, []);
        await flush();
        expect(ui()).toMatchObject({ customBackground: "typed", customCSS: "theirs" });
    });

    it("applies a module set back by hand and leaves the ones another device changed and deleted", async () => {
        const item = (id: string, description = "old") => ({ id, name: id, description });
        server.set("modules", "main", [item("m1"), item("m2"), item("m3")]);
        const asked = await applyUndone(
            (page) => (page.settings.modules[0].description = "typed"),
            (page) => (page.settings.modules[0].description = "old"),
            () => server.set("modules", "main", [item("m1", "typed"), item("m2", "theirs")]),
        );
        expect(server.record("modules", "main")!.data).toEqual([item("m1"), item("m2", "theirs")]);
        expect(asked).toEqual([]);
    });

    it.each([false, true])("creates only an undispatched absent character (dispatched: %s)", async (dispatched) => {
        const first = await boot();
        await flush();
        first.characters.addCharacter({ chaId: "new-character", name: "Recovered", desc: "local create" });
        if (dispatched) {
            server.failNext = { status: 0, times: 1, match: batchPath };
            await vi.advanceTimersByTimeAsync(500);
        } else {
            // The lifecycle journal captures local work before the save debounce dispatches it.
            window.dispatchEvent(new Event("pagehide"));
        }
        await drain();
        const row = (await first.journal.readOwn()).find((entry) => entry.target === "characters\0new-character")!;
        expect(row).toBeDefined();
        expect(row.scope === "record" && !!row.layers.sent).toBe(dispatched);
        const text = row.scope === "record" ? (row.layers.latest ?? row.layers.sent)!.value.text! : "";
        const chatRow = (await first.journal.readOwn()).find(
            (entry) => entry.scope === "chat" && entry.target.startsWith("new-character\0"),
        );
        // Its first chat's create is queued when the character is added, so the journal holds it either way.
        expect(chatRow).toBeDefined();
        const second = await reload();
        if (dispatched) {
            expect(second.characters.findCharacter("new-character")).toBeUndefined();
            // The dispatched create's first chat went out with it; its parent is absent, so it is a draft too.
            expect(second.recoveryDrafts.entries).toHaveLength(2);
            expect(second.recoveryDrafts.entries).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ target: row.target, layers: row.layers }),
                    expect.objectContaining({ scope: "chat", target: chatRow!.target, layers: chatRow!.layers }),
                ]),
            );
        } else {
            expect(second.characters.findCharacter("new-character")).toMatchObject({
                name: "Recovered",
                desc: "local create",
            });
            expect(second.chat.chatList("new-character").map((chat) => chat.id)).toEqual([
                chatRow!.target.split("\0")[1],
            ]);
        }
        await flush();
        expect(ops("characters")).toEqual(
            dispatched ? [] : [{ kind: "characters", id: "new-character", baseRevision: null, data: JSON.parse(text) }],
        );
        await drain();
        expect(await second.journal.readOwn()).toEqual([]);
    });
});

describe("boot recovery ownership and isolation", () => {
    it("recovers closed-tab work, leaves a live owner alone, and drafts chat/order rows naming a chat the server lacks", async () => {
        const { createDraftJournal } = await import("./storage/draftJournal");
        const makeOwner = (id: string) => {
            const memory = new Map([["risu-journal-tab", id]]);
            const owner = createDraftJournal({
                storage: () => ({
                    getItem: (key) => memory.get(key) ?? null,
                    setItem: (key, value) => {
                        memory.set(key, value);
                    },
                    removeItem: (key) => {
                        memory.delete(key);
                    },
                    clear: () => memory.clear(),
                    key: (index) => [...memory.keys()][index] ?? null,
                    get length() {
                        return memory.size;
                    },
                }),
            });
            otherJournals.push(owner);
            return owner;
        };
        const orphan = makeOwner("closed-tab");
        const live = makeOwner("live-tab");
        expect(await orphan.start()).toBe(true);
        expect(await live.start()).toBe(true);
        const ui = plain(server.record("ui", "main"));
        const character = plain(server.record("characters", "c"));
        await put(orphan, UI, { latest: intent(JSON.stringify({ ...ui.data, theme: "orphan theme" }), ui.revision) });
        await put(live, CHARACTER, {
            latest: intent(JSON.stringify({ ...character.data, desc: "live owner text" }), character.revision),
        });
        const liveRows = await live.readOwn();
        const createdAt = (await orphan.readOwn())[0].createdAt;
        await orphan.close();
        // Keep the revision and length valid so only membership rules out replaying the order.
        const retained = { id: "retained", name: "Kept", note: "", localLore: [], message: [] };
        server.chatBatch([
            { characterId: "c", chatId: retained.id, baseRevision: null, ops: [{ op: "create", chat: retained }] },
        ]);
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        expect(
            await writeEntries(page.journal, [
                {
                    epoch: server.store.epoch(),
                    scope: "chat",
                    target: "c\0chat",
                    version: page.journal.nextVersion(),
                    layers: { pending: { ops: [], baseRevision: "chat-base", groupId: "unsent-group" } },
                },
                {
                    epoch: server.store.epoch(),
                    scope: "order",
                    target: "c",
                    version: page.journal.nextVersion(),
                    layers: { latest: { ids: ["chat"], baseRevision: server.order("c")!.revision } },
                },
            ]),
        ).toEqual(["written", "written"]);
        const chatRows = await page.journal.readOwn();
        expect(chatRows).toHaveLength(2);
        await page.loadData();
        expect(io.alertError).not.toHaveBeenCalled();
        expect(get(page.stores.loadedStore)).toBe(true);
        expect(page.settings.ui.theme).toBe("orphan theme");
        expect(page.characters.findCharacter("c")).toMatchObject({ desc: "Server description" });
        expect((await page.journal.readOwn()).find((row) => row.target === UI)).toMatchObject({
            tabId: page.journal.tabId,
            createdAt,
        });
        await flush();
        expect(writes("ui", ui.data)).toEqual([
            { kind: "ui", id: "main", baseRevision: ui.revision, data: { ...ui.data, theme: "orphan theme" } },
        ]);
        // The server holds no chat "chat": its pending row and the order naming it become drafts with
        // their layers as journaled, and nothing is sent for them.
        const chatWork = server
            .batchBodies()
            .flatMap((body: { chats?: { chatId: string }[]; chatOrders?: unknown[] }) => [
                ...(body.chats ?? []).filter((group) => group.chatId === "chat"),
                ...(body.chatOrders ?? []),
            ]);
        expect(chatWork).toEqual([]);
        const drafts = chatRows.map(({ scope, target, layers }) => expect.objectContaining({ scope, target, layers }));
        expect(page.recoveryDrafts.entries).toEqual(expect.arrayContaining(drafts));
        expect(page.recoveryDrafts.entries).toHaveLength(2);
        expect(await page.journal.listDrafts()).toEqual(expect.arrayContaining(drafts));
        expect(await page.journal.readOwn()).toEqual([]);
        expect(await live.readOwn()).toEqual(liveRows);
    });

    it("lists other epochs, refused records and malformed records as durable drafts without replay", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const ui = plain(server.record("ui", "main"));
        const character = plain(server.record("characters", "c"));
        await put(
            page.journal,
            UI,
            { latest: intent(JSON.stringify({ ...ui.data, theme: "old epoch" }), ui.revision) },
            "previous-epoch",
        );
        await put(page.journal, CHARACTER, {
            refused: {
                op: "update",
                text: JSON.stringify({ ...character.data, desc: "refused" }),
                reason: "validation",
            },
        });
        await put(page.journal, "modules\0main", {
            latest: intent('{"wrong":"shape"}', server.record("modules", "main")!.revision),
        });
        expect(
            await writeEntries(page.journal, [
                {
                    epoch: "previous-epoch",
                    scope: "chat",
                    target: "c\0old-chat",
                    version: page.journal.nextVersion(),
                    layers: { pending: { ops: [], baseRevision: "old-chat-base", groupId: "old-group" } },
                },
                {
                    epoch: "previous-epoch",
                    scope: "order",
                    target: "c",
                    version: page.journal.nextVersion(),
                    layers: { latest: { ids: ["old-chat"], baseRevision: "old-order-base" } },
                },
            ]),
        ).toEqual(["written", "written"]);
        const before = await page.journal.readOwn();
        await page.loadData();
        expect(get(page.stores.loadedStore)).toBe(true);
        expect(io.alertError).not.toHaveBeenCalled();
        expect(page.recoveryDrafts.entries).toHaveLength(5);
        for (const row of before) {
            expect(page.recoveryDrafts.entries).toContainEqual(
                expect.objectContaining({
                    target: row.target,
                    epoch: row.epoch,
                    layers: row.layers,
                    otherEpoch: row.epoch === "previous-epoch",
                }),
            );
        }
        expect(await page.journal.listDrafts()).toHaveLength(5);
        expect(await page.journal.readOwn()).toEqual([]);
        expect(page.settings.ui.theme).toBe(ui.data.theme);
        expect(page.characters.findCharacter("c")).toMatchObject({ desc: character.data.desc });
        await flush();
        expect(ops("ui")).toEqual([]);
        expect(ops("characters")).toEqual([]);
        expect(ops("modules")).toEqual([]);
    });

    it("applies a recovered character deletion before repairing its order and initializing chats", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const base = server.record("characters", "c")!.revision;
        await put(page.journal, CHARACTER, { latest: intent(null, base) });
        await page.loadData();
        expect(get(page.stores.loadedStore)).toBe(true);
        expect(io.alertError).not.toHaveBeenCalled();
        expect(page.characters.findCharacter("c")).toBeUndefined();
        expect((await import("./storage/records.svelte")).recordData("characterOrder")).toEqual([]);
        expect(page.chat.chatCount("c")).toBe(0);
        await flush();
        expect(ops("characters")).toEqual([{ kind: "characters", id: "c", baseRevision: base, delete: true }]);
        expect(server.batchBodies().flatMap((body) => body.chats ?? [])).toEqual([]);
        expect(await page.journal.readOwn()).toEqual([]);
    });

    it("awaits recovery before the service worker and lets recovered intent override first-boot defaults", async () => {
        server.set("ui", "main", { ...server.record("ui", "main")!.data, didFirstSetup: false });
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const ui = plain(server.record("ui", "main"));
        await put(page.journal, UI, { latest: intent(JSON.stringify({ ...ui.data, language: "ko" }), ui.revision) });
        const drafts = page.journal.listDrafts.bind(page.journal);
        const reached = latch();
        const release = latch();
        releases.push(() => release.resolve());
        vi.spyOn(page.journal, "listDrafts").mockImplementation(async () => {
            const rows = await drafts();
            reached.resolve();
            await release.promise;
            return rows;
        });
        const sw = vi.fn(() => undefined);
        Object.defineProperty(navigator, "serviceWorker", { configurable: true, get: sw });
        const loading = page.loadData();
        await reached.promise;
        expect(sw).not.toHaveBeenCalled();
        expect(get(page.stores.loadedStore)).toBe(false);
        release.resolve();
        await loading;
        expect(get(page.stores.loadedStore)).toBe(true);
        expect(page.settings.ui).toMatchObject({ language: "ko" });
        expect(sw).toHaveBeenCalled();
        await flush();
        expect(writes("ui", ui.data)).toEqual([
            { kind: "ui", id: "main", baseRevision: ui.revision, data: { ...ui.data, language: "ko" } },
        ]);
    });

    it("reports a failed record move and files the surviving last copy once newer work needs its key", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const ui = plain(server.record("ui", "main"));
        await put(page.journal, UI, {
            refused: { op: "update", text: JSON.stringify({ ...ui.data, theme: "last copy" }), reason: "refused" },
        });
        const reserved = await page.journal.readOwn();
        const move = vi.spyOn(page.journal, "moveToDrafts").mockResolvedValueOnce([null]);
        const diagnostics = await import("./diagnostics/collector");
        const event = vi.spyOn(diagnostics, "recordClientEvent");
        await boot(page);
        expect(move).toHaveBeenCalledWith([
            expect.objectContaining({ scope: "record", target: UI, epoch: server.store.epoch() }),
        ]);
        expect(event).toHaveBeenCalledWith({ kind: "sync", phase: "journalFailed", reason: "write", entries: 1 });
        expect(await page.journal.listDrafts()).toEqual([]);
        expect(
            await writeEntries(page.journal, [
                {
                    epoch: server.store.epoch(),
                    scope: "record",
                    target: UI,
                    version: page.journal.nextVersion(),
                    layers: { latest: intent(JSON.stringify({ ...ui.data, theme: "newer" }), ui.revision) },
                },
            ]),
        ).toEqual(["written"]);
        expect(await page.journal.readOwn()).toMatchObject([
            { layers: { latest: { value: { text: expect.stringContaining("newer") } } } },
        ]);
        expect(await page.journal.listDrafts()).toMatchObject([{ target: UI, layers: reserved[0].layers }]);
    });

    it("continues boot at the recovery deadline with reserved mutations and a working composer journal", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const ui = plain(server.record("ui", "main"));
        await put(page.journal, UI, { latest: intent(JSON.stringify({ ...ui.data, theme: "too late" }), ui.revision) });
        const reserved = await page.journal.readOwn();
        const list = page.journal.listDrafts.bind(page.journal);
        const reached = latch();
        const release = latch();
        releases.push(() => release.resolve());
        vi.spyOn(page.journal, "listDrafts").mockImplementation(async () => {
            const rows = await list();
            reached.resolve();
            await release.promise;
            return rows;
        });
        const loading = page.loadData();
        await reached.promise;
        await vi.advanceTimersByTimeAsync(4999);
        expect(get(page.stores.loadedStore)).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await loading;
        expect(get(page.stores.loadedStore)).toBe(true);
        expect(page.journal.enabled).toBe(true);
        expect(locks.held()).toContain(`risu-journal-owner:${page.journal.tabId}`);
        expect(page.settings.ui.theme).toBe(ui.data.theme);
        release.resolve();
        await drain();
        expect(page.settings.ui.theme).toBe(ui.data.theme);
        expect(page.recoveryDrafts.entries).toEqual([]);
        await flush();
        expect(ops("ui")).toEqual([]);
        await page.journal.write(
            [],
            [{ epoch: server.store.epoch(), scope: "record", target: UI, version: page.journal.nextVersion() }],
            [],
        );
        expect(await page.journal.readOwn()).toEqual(reserved);
        const { createComposer } = await import("./process/composerDrafts.svelte");
        const composer = createComposer({ journal: page.journal });
        try {
            composer.switchTo("c\0composer-after-timeout");
            composer.input = "Typed after the recovery deadline";
            await vi.advanceTimersByTimeAsync(500);
            await drain();
            expect(await page.journal.readComposer("c\0composer-after-timeout")).toMatchObject({
                input: "Typed after the recovery deadline",
                writerId: expect.any(String),
                writerVersion: expect.any(Number),
            });
            expect(await page.journal.readOwn()).toEqual(reserved);
        } finally {
            composer.destroy();
        }
        expect(
            await writeEntries(page.journal, [
                {
                    epoch: server.store.epoch(),
                    scope: "record",
                    target: UI,
                    version: page.journal.nextVersion(),
                    layers: { latest: intent(JSON.stringify({ ...ui.data, theme: "overwrite" }), ui.revision) },
                },
            ]),
        ).toEqual(["written"]);
        expect(await page.journal.listDrafts()).toMatchObject([{ target: UI, layers: reserved[0].layers }]);
    });
});
