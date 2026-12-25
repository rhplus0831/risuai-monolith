import { IDBObjectStore } from "fake-indexeddb";
import { language } from "src/lang";
import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../shared/chats.ts";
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

    it("drops a change that this version does not keep in the browser, which is no failure", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        await put(page.journal, "customModels\0main", { latest: intent("[]", "old-base") });
        const [{ key, ...row }] = await page.journal.readOwn();
        const db = await new Promise<IDBDatabase>((resolve) => {
            const request = indexedDB.open("risu-draft-journal");
            request.onsuccess = () => resolve(request.result);
        });
        const text = JSON.stringify([{ id: "model", params: "header::Authorization=Bearer key" }]);
        const layers = { latest: { version: row.version, value: intent(text, "old-base") } };
        db.transaction("entries", "readwrite")
            .objectStore("entries")
            .put({ ...row, layers }, key);
        db.close();
        const diagnostics = await import("./diagnostics/collector");
        const event = vi.spyOn(diagnostics, "recordClientEvent");
        await boot(page);
        expect([await page.journal.readOwn(), await page.journal.listDrafts()]).toEqual([[], []]);
        expect(page.recoveryDrafts.waiting).toBe(0);
        expect(event).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "journalFailed" }));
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

describe("boot recovery of work left hours or days ago", () => {
    const HOUR = 3_600_000;
    const ref = { chaId: "c", chatId: "chat" };
    // A small edit of a long message is sent as a span.
    const LONG = "A long message. ".repeat(100);
    const chatWork = () => server.batchBodies().flatMap((body) => [...(body.chats ?? []), ...(body.chatOrders ?? [])]);
    const createChat = (id: string, index?: number) =>
        server.chatBatch([
            {
                characterId: "c",
                chatId: id,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        index,
                        chat: {
                            id,
                            name: id,
                            note: "",
                            localLore: [],
                            message: [{ chatId: "m", role: "user", data: LONG }],
                        },
                    },
                ],
            },
        ]);
    const changeChat = (ops: ChatOp[]) =>
        server.chatBatch([{ characterId: "c", chatId: "chat", baseRevision: server.chat("c", "chat")!.revision, ops }]);

    /** A page closes on a changed setting, chat and chat order and on a new chat. Answers when it made the changes. */
    async function leaveChanges(save: "never sent" | "lost on the way" | "saved without an answer") {
        createChat("chat");
        createChat("second");
        const page = await boot();
        await flush();
        await page.chat.ensureChatLoaded(ref);
        const offline = () => (server.failNext = { status: 0, times: 100, match: batchPath });
        if (save === "lost on the way") offline();
        if (save === "saved without an answer") {
            server.dropNextBatchResponse = true;
            server.beforeNextBatch = () => void offline();
        }
        const changedAt = Date.now();
        // Every send raises the count.
        if (save === "saved without an answer") page.settings.statics = { imports: 0, messages: 3 };
        page.settings.ui.theme = "typed theme";
        page.chat.setChatMeta(ref, { note: "typed note" });
        page.chat.setMessageText(ref, "m", `${LONG}typed text`);
        page.chat.reorderChats("c", [...page.chat.memberIds("c")].reverse());
        page.chat.createChat("c", {
            id: "new",
            name: "New chat",
            note: "",
            localLore: [],
            message: [{ chatId: "greeting", role: "char", data: "Greeting" }],
        });
        if (save !== "never sent") await vi.advanceTimersByTimeAsync(500);
        await hideUnsent();
        server.failNext = null;
        return changedAt;
    }

    it.each(["never sent", "lost on the way"] as const)(
        "lists changes that were %s for two days from that start and sends none of them",
        async (save) => {
            const changedAt = await leaveChanges(save);
            const before = [server.record("ui", "main"), server.chat("c", "chat"), server.order("c")].map(plain);
            vi.setSystemTime(changedAt + 49 * HOUR);
            const listedAt = Date.now();
            let page = await reload();
            await flush();
            const listed = page.recoveryDrafts.entries;
            expect(listed.map(({ scope }) => scope).sort()).toEqual(["chat", "chat", "order", "record"]);
            for (const entry of listed) {
                expect(entry.otherEpoch).toBe(false);
                expect(entry.createdAt).toBeGreaterThanOrEqual(listedAt);
                expect(Math.abs(entry.changedAt! - changedAt)).toBeLessThan(HOUR);
            }
            expect(page.recoveryDrafts.waiting).toBe(0);
            expect([ops(), chatWork()]).toEqual([[], []]);

            // Every later start finds the same entries until their two days are over.
            const ids = listed.map(({ id }) => id).sort();
            vi.setSystemTime(listedAt + 47 * HOUR);
            page = await reload();
            await flush();
            expect(page.recoveryDrafts.entries.map(({ id }) => id).sort()).toEqual(ids);
            vi.setSystemTime(listedAt + 49 * HOUR);
            page = await reload();
            expect(page.recoveryDrafts.entries).toEqual([]);
            expect([server.record("ui", "main"), server.chat("c", "chat"), server.order("c")].map(plain)).toEqual(
                before,
            );
        },
    );

    it.each([
        [1, false],
        [1, true],
        [47, true],
        [49, true],
    ])("lists nothing the server already has %i hours later (changed by others since: %s)", async (hours, changed) => {
        const changedAt = await leaveChanges("saved without an answer");
        expect(server.chat("c", "chat")!.data.note).toBe("typed note");
        if (changed) {
            server.set("ui", "main", { ...server.record("ui", "main")!.data, customCSS: "theirs" });
            server.set("statics", "main", { imports: 0, messages: 5 });
            changeChat([
                { op: "append", anchor: { end: true }, messages: [{ chatId: "n", role: "char", data: "Their reply" }] },
            ]);
            createChat("third", 1);
        }
        const held = () =>
            plain([
                server.record("ui", "main")!.data,
                server.record("statics", "main")!.data,
                server.order("c")!.ids.map((id) => server.chat("c", id)!.data),
            ]);
        const before = held();
        vi.setSystemTime(changedAt + hours * HOUR);
        const page = await reload();
        await flush();
        expect(page.recoveryDrafts.entries).toEqual([]);
        expect(page.recoveryDrafts.waiting).toBe(0);
        expect(await page.journal.readOwn()).toEqual([]);
        expect(held()).toEqual(before);
        // Within the two days a chat's group goes out once more, and the server knows it by its id.
        if (hours > 48) expect([ops(), chatWork()]).toEqual([[], []]);
        expect(plain(page.settings.ui)).toMatchObject(before[0] as object);
    });

    it("lists a change of 47 hours that another device was ahead of for two days as well", async () => {
        const changedAt = await leaveChanges("never sent");
        changeChat([{ op: "meta", set: { note: "their note" } }]);
        vi.setSystemTime(changedAt + 47 * HOUR);
        let page = await reload();
        await flush();
        expect(page.recoveryDrafts.entries).toMatchObject([{ scope: "chat" }]);
        vi.setSystemTime(Date.now() + 47 * HOUR);
        page = await reload();
        expect(page.recoveryDrafts.entries).toMatchObject([{ scope: "chat" }]);
        expect(server.chat("c", "chat")!.data.note).toBe("their note");
    });

    /** Has no room for an entry of Recovered changes until it is restored. */
    function fillStorage() {
        const put = IDBObjectStore.prototype.put;
        return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (...args) {
            const request = put.apply(this, args);
            if ((args[0] as { type?: string }).type === "draft") this.transaction.abort();
            return request;
        });
    }

    it("leaves the changes for the next start when they cannot be moved", async () => {
        const changedAt = await leaveChanges("never sent");
        vi.setSystemTime(changedAt + 49 * HOUR);
        const full = fillStorage();
        let page = await reload();
        full.mockRestore();
        await flush();
        expect(page.recoveryDrafts.entries).toEqual([]);
        expect(page.recoveryDrafts.waiting).toBe(4);
        page = await reload();
        expect(page.recoveryDrafts.entries).toHaveLength(4);
        expect(page.recoveryDrafts.waiting).toBe(0);
        expect([ops(), chatWork()]).toEqual([[], []]);
    });

    const [OLDER, NEWER] = ["typed days ago", "typed today"];
    const CHANGES: Record<
        string,
        { target: string; age?: number; older: (page: Page) => unknown; newer?: (page: Page) => void }
    > = {
        "chat order": {
            target: "c",
            older: ({ chat }) => chat.reorderChats("c", ["third", "second", "chat"]),
            newer: ({ chat }) => chat.reorderChats("c", ["second", "chat", "third"]),
        },
        chat: {
            target: "c\0chat",
            older: ({ chat }) => chat.setChatMeta(ref, { note: OLDER }),
            newer: ({ chat }) => chat.setMessageText(ref, "m", NEWER),
        },
        setting: {
            target: UI,
            older: ({ settings }) => (settings.ui.theme = OLDER),
            newer: ({ settings }) => (settings.ui.customCSS = NEWER),
        },
        "new chat": {
            target: "c\0new",
            older: ({ chat }) => chat.createChat("c", { id: "new", name: OLDER, note: "", localLore: [], message: [] }),
        },
        // No start sends it either, however recent it is.
        "change from before a restore": {
            target: "c\0chat",
            age: 0,
            older: ({ journal }) => {
                const ops = [{ op: { op: "meta" as const, set: { note: OLDER } } }];
                const layers = { pending: { baseRevision: "old-base", groupId: "old-group", ops } };
                const row = { epoch: "previous-epoch", scope: "chat" as const, target: "c\0chat", layers };
                return writeEntries(journal, [{ ...row, version: journal.nextVersion() }]);
            },
        },
    };
    it.each(Object.keys(CHANGES))(
        "sends newer changes while an old one (%s) stays for want of room, and lists that one once there is some",
        async (kind) => {
            const { target, age = 48, older, newer } = CHANGES[kind];
            for (const id of ["chat", "second", "third"]) createChat(id);
            let page = await boot();
            await flush();
            const second = { chaId: "c", chatId: "second" };
            for (const chat of [ref, second]) await page.chat.ensureChatLoaded(chat);
            server.failNext = { status: 0, times: 10_000, match: batchPath };
            await older(page);
            await vi.advanceTimersByTimeAsync(2000);
            vi.setSystemTime(Date.now() + age * HOUR);
            page.chat.setChatMeta(second, { note: "an hour old" });
            const rows = await hideUnsent();
            expect(rows.map((row) => row.target).sort()).toEqual([target, "c\0second"].sort());
            server.failNext = null;
            vi.setSystemTime(Date.now() + HOUR);

            const full = fillStorage();
            page = await reload();
            await flush();
            expect(server.chat("c", "second")!.data.note).toBe("an hour old");
            expect(page.recoveryDrafts).toMatchObject({ entries: [], waiting: 1 });
            // Work on the same data goes out alone.
            if (kind === "chat") await page.chat.ensureChatLoaded(ref);
            newer?.(page);
            await flush();
            const held = () =>
                plain([
                    server.record("ui", "main")!.data,
                    server.order("c")!.ids.map((id) => server.chat("c", id)!.data),
                ]);
            const saved = held();
            expect(JSON.stringify(saved)).not.toContain(OLDER);
            if (kind === "chat order") expect(server.order("c")!.ids).toEqual(["second", "chat", "third"]);
            else if (newer) expect(JSON.stringify(saved)).toContain(NEWER);
            expect(page.recoveryDrafts).toMatchObject({ entries: [], waiting: 1 });

            full.mockRestore();
            page = await reload();
            await flush();
            expect(page.recoveryDrafts).toMatchObject({ entries: [{ target }], waiting: 0 });
            expect(JSON.stringify(page.recoveryDrafts.entries)).not.toContain(NEWER);
            expect(await page.journal.readOwn()).toEqual([]);
            expect(held()).toEqual(saved);
        },
    );

    it("holds the other changes back while a recent chat order that has to be listed finds no room", async () => {
        for (const id of ["chat", "second", "third"]) createChat(id);
        let page = await boot();
        await flush();
        page.chat.reorderChats("c", ["third", "second", "chat"]);
        page.settings.ui.theme = NEWER;
        await hideUnsent();
        const { revision: baseRevision } = server.order("c")!;
        server.store.applyChanges({
            chatOrders: [{ characterId: "c", baseRevision, ids: ["second", "third", "chat"] }],
        });
        const theme = () => server.record("ui", "main")!.data.theme;

        const full = fillStorage();
        page = await reload();
        await flush();
        expect(page.recoveryDrafts).toMatchObject({ entries: [], waiting: 2 });
        expect(theme()).not.toBe(NEWER);
        full.mockRestore();
        page = await reload();
        await flush();
        expect(page.recoveryDrafts).toMatchObject({ entries: [{ target: "c" }], waiting: 0 });
        expect(theme()).toBe(NEWER);
    });

    it.each([1, 49])(
        "lists a chat variable that was emptied while the server has none (%i hours later)",
        async (hours) => {
            createChat("chat");
            let page = await boot();
            await flush();
            await page.chat.ensureChatLoaded(ref);
            const { setChatVarOf } = await import("./parser/chatVar.svelte");
            setChatVarOf(ref, "mood", "");
            await hideUnsent();
            // Every reply of a card with variables changes others.
            changeChat([{ op: "meta", merge: { scriptstate: { $hp: "9" } } }]);
            vi.setSystemTime(Date.now() + hours * HOUR);
            page = await reload();
            await flush();
            expect(page.recoveryDrafts.entries).toMatchObject([{ target: "c\0chat" }]);
        },
    );

    // A text that names a header is never in the journal, because the header can hold a key.
    const KEY = "Bearer key";
    const HEADER = `header::Authorization=${KEY}`;
    const model = (id: string, params = "") => ({ id, internalId: id, name: id, params });
    /** The entry of a start after a header was saved without an answer and taken out again on a closed page. */
    async function headerEntry(add: (page: Page) => void, takeOut: (page: Page) => void, hours: number) {
        server.set("customModels", "main", [model("First"), model("Second")]);
        const providers = server.record("providers", "main")!.data;
        server.set("providers", "main", { ...providers, additionalParams: [["top_k", "40"]] });
        const page = await boot();
        await flush();
        server.dropNextBatchResponse = true;
        server.beforeNextBatch = () => void (server.failNext = { status: 0, times: 100, match: batchPath });
        add(page);
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        const saved = ["customModels", "providers"].map((kind) => server.record(kind, "main")!.data);
        expect(JSON.stringify(saved)).toContain(KEY);
        takeOut(page);
        expect(JSON.stringify(await hideUnsent())).not.toContain(KEY);
        server.failNext = null;
        vi.setSystemTime(Date.now() + hours * HOUR);
        const { recoveryDrafts } = await reload();
        await flush();
        return recoveryDrafts.entries[0];
    }

    const HEADERS: Record<
        string,
        { kind: string; add: (page: Page) => void; takeOut: (page: Page) => void; asked: string[]; applied: object }
    > = {
        "custom model": {
            kind: "customModels",
            add: ({ settings }) => (settings.customModels[0].params = HEADER),
            takeOut: ({ settings }) => (settings.customModels[0].params = ""),
            asked: ["First"],
            applied: [model("First"), model("Second")],
        },
        "custom model that got a new name with it": {
            kind: "customModels",
            add: ({ settings }) => Object.assign(settings.customModels[0], { name: "New", params: HEADER }),
            takeOut: ({ settings }) => (settings.customModels[0].params = ""),
            asked: ["New"],
            applied: [{ ...model("First"), name: "New" }, model("Second")],
        },
        "custom model beside another one that changed since": {
            kind: "customModels",
            add: ({ settings }) => (settings.customModels[0].params = HEADER),
            takeOut: ({ settings }) => {
                settings.customModels[0].params = "";
                settings.customModels[1].name = "New";
            },
            asked: ["First", "New"],
            applied: [model("First"), { ...model("Second"), name: "New" }],
        },
        provider: {
            kind: "providers",
            add: ({ settings }) => settings.providers.additionalParams.push(["header::Authorization", KEY]),
            takeOut: ({ settings }) => settings.providers.additionalParams.pop(),
            asked: [language.additionalParams],
            applied: { additionalParams: [["top_k", "40"]] },
        },
    };
    it.each(Object.keys(HEADERS).flatMap((name) => [1, 49].map((hours) => [name, hours] as const)))(
        "lists the header line taken out of a %s after a save without an answer, and Apply removes it (%i hours later)",
        async (name, hours) => {
            const { kind, add, takeOut, asked, applied } = HEADERS[name];
            const entry = await headerEntry(add, takeOut, hours);
            expect(entry).toMatchObject({ target: `${kind}\0main` });
            const { applyRecoveryDraft, recoveryDraftReplacements } = await import("./storage/journalRecovery");
            const { units, names } = await recoveryDraftReplacements(entry);
            expect(names).toEqual(asked);
            await applyRecoveryDraft(entry, units);
            expect(server.record(kind, "main")!.data).toMatchObject(applied);
        },
    );

    it("lists a model that was deleted again after its save with a header had no answer, and Apply names it as kept", async () => {
        const entry = await headerEntry(
            ({ settings }) => settings.customModels.push({ ...settings.customModels[0], ...model("Third", HEADER) }),
            ({ settings }) => settings.customModels.pop(),
            1,
        );
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        expect(await applyRecoveryDraft(entry)).toEqual({ skipped: [], maybeDeleted: ["Third"] });
        expect(server.record("customModels", "main")!.data).toMatchObject(
            ["First", "Second", "Third"].map((id) => ({ id })),
        );
    });

    it.each([
        ["never sent", true],
        ["saved without an answer", false],
    ] as const)("waits for the text of a chat before it decides on a change that was %s", async (save, listed) => {
        const changedAt = await leaveChanges(save);
        vi.setSystemTime(changedAt + 49 * HOUR);
        let reachable = false;
        io.fetch = async (path, init) => {
            const chats = path === "/api/resources/read" && JSON.parse(init!.body as string).chats?.length;
            if (chats && !reachable) throw new TypeError("Failed to fetch");
            return transport.fetch(path, init);
        };
        const page = await reload();
        const isListed = () => page.recoveryDrafts.entries.some(({ target }) => target === "c\0chat");
        expect(isListed()).toBe(false);
        expect(page.recoveryDrafts.waiting).toBeGreaterThan(0);
        reachable = true;
        await vi.advanceTimersByTimeAsync(60_000);
        await drain();
        await flush();
        expect(isListed()).toBe(listed);
        expect(page.recoveryDrafts.waiting).toBe(0);
        expect(await page.journal.readOwn()).toEqual([]);
        expect(chatWork()).toEqual([]);
    });

    // What each row left, records that hold it beside what others changed, and records that do not.
    const named = (...entries: [id: string, name?: string][]) => entries.map(([id, name = id]) => ({ id, name }));
    const selected = (selectedId: string, ...ids: string[]) => ({
        items: named(...ids.map((id) => [id] as [string])),
        selectedId,
    });
    const back = (value: unknown, base: string, before?: object | "") => ({
        ...intent(JSON.stringify(value), base),
        ...(before === undefined ? {} : { before: before && JSON.stringify(before) }),
    });
    const lost = (value: unknown, base: string, before?: object) => ({
        ...back(value, base, before),
        dispatched: true as const,
        inDoubt: true,
    });
    const character = (chaId: string, rest = {}) => ({ chaId, name: chaId, desc: "saved", ...rest });
    const theme = (value: string, rest = {}) => ({ didFirstSetup: true, theme: value, ...rest });
    const script = (input: string, out: string) => ({ comment: "", in: input, out, type: "editdisplay" });
    const typed = { ...character("c"), desc: "typed", additionalAssets: [], customscript: [script("a", "typed")] };
    const folder = (id: string) => ({ id, name: id, data: [] });
    const LEFT: Record<string, { layers: LayerWrites<"record">; held?: unknown; lacking: unknown[] }> = {
        // An older version, or a row too large for it, does not keep what leads back to the saved copy.
        "modules\0main": {
            layers: { latest: back(named(["kept"]), "base") },
            held: named(["kept"]),
            lacking: [named(["kept"], ["deleted here"]), named(["kept"], ["theirs"])],
        },
        "moduleFolders\0main": {
            layers: {
                latest: back(named(["renamed", "Mine"], ["new"]), "base", {
                    items: named(["deleted here"]),
                    changes: [{ id: "renamed", set: { name: "Old" }, remove: [] }],
                    order: ["renamed", "deleted here"],
                }),
            },
            held: named(["theirs"], ["renamed", "Mine"], ["new"]),
            lacking: [
                named(["renamed", "Theirs"], ["new"]),
                named(["renamed", "Mine"]),
                named(["renamed", "Mine"], ["deleted here"], ["new"]),
                named(["new"], ["renamed", "Mine"]),
            ],
        },
        "personaFolders\0main": {
            layers: { latest: back(named(["b"], ["a"]), "base", { items: [], changes: [], order: ["a", "b"] }) },
            held: named(["b"], ["theirs"], ["a"]),
            lacking: [named(["a"], ["b"]), named(["a"], ["theirs"], ["b"])],
        },
        // Set back by hand behind a save without an answer.
        "ui\0main": {
            layers: {
                sent: lost(theme("typed"), "base", { set: { theme: "saved" }, remove: [] }),
                latest: back(theme("saved"), "base", ""),
            },
            held: theme("saved", { customCSS: "theirs" }),
            lacking: [theme("typed", { customCSS: "theirs" }), theme("theirs")],
        },
        "translatorPresets\0main": {
            layers: { latest: back(selected("b", "a", "b"), "base", { set: { selectedId: "a" }, remove: [] }) },
            held: selected("b", "a", "theirs", "b"),
            lacking: [selected("a", "a", "b"), selected("theirs", "a", "theirs", "b")],
        },
        "characters\0c": {
            layers: {
                latest: back(typed, "base", {
                    set: { desc: "saved", customscript: [script("a", "saved")] },
                    remove: ["additionalAssets"],
                }),
            },
            held: { ...typed, name: "theirs" },
            lacking: [
                { ...typed, desc: "saved" },
                character("c", { desc: typed.desc, customscript: typed.customscript }),
                // Scripts have no ids, so this can be another one.
                { ...typed, customscript: [script("theirs", "typed")] },
            ],
        },
        "characters\0gone": {
            layers: { sent: { ...intent(null, "base"), dispatched: true, inDoubt: true } },
            held: null,
            lacking: [character("gone")],
        },
        // Moved to the trash since.
        "characters\0d": {
            layers: { latest: back(character("d", { desc: "typed" }), "base", { set: { desc: "saved" }, remove: [] }) },
            held: character("d", { desc: "typed", trashTime: 1 }),
            lacking: [character("d", { trashTime: 1 })],
        },
        // The server keeps the trash mark by itself, whatever a row says.
        "characters\0e": {
            layers: { latest: back(character("e", { trashTime: 1 }), "base", { set: {}, remove: ["trashTime"] }) },
            lacking: [character("e")],
        },
        "statics\0main": {
            layers: { latest: back({ imports: 2, messages: 3 }, "base") },
            held: { imports: 2, messages: 9 },
            lacking: [
                { imports: 1, messages: 9 },
                { imports: 2, messages: 2 },
            ],
        },
        // The newer text does not tell what was refused before it.
        "presetFolders\0main": {
            layers: {
                refused: { op: "update", text: JSON.stringify([folder("refused")]), reason: "refused" },
                latest: back([folder("newer")], "base"),
            },
            lacking: [[folder("newer")]],
        },
    };
    /** What a start lists of these rows and one of the order b, a, with this on the server. */
    async function listedOf(dataOf: (row: (typeof LEFT)[string]) => unknown, chats: string[]) {
        for (const id of chats) createChat(id);
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        for (const [target, row] of Object.entries(LEFT)) {
            await put(page.journal, target, row.layers);
            const [kind, id] = target.split("\0");
            const data = dataOf(row);
            if (data !== null) server.set(kind, id, data);
        }
        server.set("characterOrder", "main", ["c", "d", "e"]);
        const order = { latest: { baseRevision: "base", ids: ["b", "a"] } };
        const row = { epoch: server.store.epoch(), scope: "order" as const, target: "c" };
        await writeEntries(page.journal, [{ ...row, version: page.journal.nextVersion(), layers: order }]);
        vi.setSystemTime(Date.now() + 49 * HOUR);
        await boot(page);
        await flush();
        expect(await page.journal.readOwn()).toEqual([]);
        expect(page.recoveryDrafts.waiting).toBe(0);
        return page.recoveryDrafts.entries.map(({ target }) => target).sort();
    }
    it("settles rows whose changes the server holds", async () => {
        const unclear = Object.keys(LEFT).filter((target) => LEFT[target].held === undefined);
        const listed = await listedOf(
            ({ held = undefined, lacking }) => (held === undefined ? lacking[0] : held),
            ["b", "x", "a"],
        );
        expect(listed).toEqual(unclear.sort());
    });
    it.each([
        [0, ["a", "b"]],
        [1, ["b"]],
        [2, ["a"]],
        [3, []],
    ])("lists rows whose changes the server lacks (%i)", async (index, chats) => {
        const listed = await listedOf(({ lacking }) => lacking[index % lacking.length], chats);
        expect(listed).toEqual([...Object.keys(LEFT), "c"].sort());
    });

    it.each([
        [1, true],
        [49, false],
    ])("lists what a save still on its way can undo %i hours later: %s", async (hours, listed) => {
        for (const id of ["a", "b"]) createChat(id);
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        const { revision, data } = server.record("characters", "c")!;
        // Each was changed and set back again while the change was being saved.
        await put(page.journal, CHARACTER, {
            sent: { ...intent(null, revision), dispatched: true, inDoubt: true },
            latest: intent(JSON.stringify(data), revision),
        });
        const row = (scope: "chat" | "order", target: string) => ({
            epoch: server.store.epoch(),
            scope,
            target,
            version: page.journal.nextVersion(),
        });
        const text = (text: string): ChatOp => ({ op: "setText", id: "m", text });
        const chat = { baseRevision: server.chat("c", "a")!.revision, groupId: "group" };
        const order = { baseRevision: server.order("c")!.revision };
        const rows = [
            {
                ...row("chat", "c\0a"),
                layers: {
                    refused: { ops: [text("typed")], create: false, delete: false, reason: "stale" },
                    pending: { ...chat, ops: [{ op: text(LONG) }] },
                },
            },
            {
                ...row("order", "c"),
                layers: {
                    sent: { ...order, ids: ["b", "a"] },
                    latest: { ...order, ids: ["a", "b"] },
                },
            },
        ];
        expect(await writeEntries(page.journal, rows as Parameters<typeof writeEntries>[1])).toEqual([
            "written",
            "written",
        ]);
        vi.setSystemTime(Date.now() + hours * HOUR);
        await boot(page);
        await flush();
        const targets = page.recoveryDrafts.entries.map(({ target }) => target);
        expect(targets.sort()).toEqual(listed ? ["c", "c\0a", CHARACTER] : []);
    });

    it("lists a change of data that was replaced since", async () => {
        const page = await openPage();
        expect(await page.journal.start()).toBe(true);
        await put(page.journal, UI, { latest: intent("{}", "old-base") }, "previous-epoch");
        vi.setSystemTime(Date.now() + 49 * HOUR);
        await boot(page);
        expect(page.recoveryDrafts.entries).toMatchObject([{ target: UI, otherEpoch: true }]);
    });

    it("applies an old change to what other devices made of the data since", async () => {
        const changedAt = await leaveChanges("never sent");
        server.set("ui", "main", { ...server.record("ui", "main")!.data, customCSS: "theirs" });
        changeChat([
            { op: "append", anchor: { end: true }, messages: [{ chatId: "n", role: "char", data: "Their reply" }] },
        ]);
        createChat("third");
        vi.setSystemTime(changedAt + 49 * HOUR);
        const page = await reload();
        await flush();
        const { applyRecoveryDraft, recoveryDraftReplacements } = await import("./storage/journalRecovery");
        const asked: string[] = [];
        for (const entry of [...page.recoveryDrafts.entries]) {
            const { units, names } = await recoveryDraftReplacements(entry);
            asked.push(...names);
            expect(await applyRecoveryDraft(entry, units)).toEqual({ skipped: [] });
        }
        // The new chat changed the order. The rest was only changed beside these edits.
        expect(asked).toEqual([language.recoveryDrafts.replacedOrder]);
        await flush();
        expect(server.record("ui", "main")!.data).toMatchObject({ theme: "typed theme", customCSS: "theirs" });
        expect(server.chat("c", "chat")!.data.note).toBe("typed note");
        expect(server.texts("c", "chat")).toEqual([`${LONG}typed text`, "Their reply"]);
        const chats = server.order("c")!.ids.map((id) => server.chat("c", id)!.data.name);
        expect(chats).toEqual(["second", "chat", "third", "New chat"]);
        expect(page.recoveryDrafts.entries).toEqual([]);
    });
});
