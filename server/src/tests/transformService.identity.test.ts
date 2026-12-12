// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatOp } from "../../../shared/chats.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";
import { createDisplayScopeLoader } from "../prompt/displayScope.ts";
import { createTransformService } from "../prompt/transform.ts";
import { createLuaBudget } from "../scripts/workerPool.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransformRequest } from "../../../shared/transform.ts";
import {
    buildReadGuard,
    createDisplayReadTracker,
    createTransformCache,
    type DisplayReadInputs,
} from "../prompt/transformCache.ts";

/** Real display service and storage, with no worker stages configured. Callers control the clock. */
function openDisplayService(globalLore: unknown[] = []) {
    const ref = { chaId: "a", chatId: "k" };
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-display-identity-"));
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const store = createResourceStore({ file: path.join(dir, "resources.sqlite"), kinds });
    store.put(
        kinds.get("characters")!,
        ref.chaId,
        {
            chaId: ref.chaId,
            type: "character",
            name: "A",
            firstMessage: "hi",
            desc: "",
            globalLore,
            customscript: [],
            triggerscript: [],
        },
        null,
    );
    const patch = (...ops: ChatOp[]) =>
        store.applyChanges({
            chats: [
                {
                    characterId: ref.chaId,
                    chatId: ref.chatId,
                    baseRevision: store.chatRevision(ref.chaId, ref.chatId),
                    ops,
                },
            ],
        });
    patch({ op: "create", chat: { id: ref.chatId, name: "K", note: "", localLore: [], message: [] } });
    const firstId = (kind: string) => (store.get(kinds.get(kind)!, "main")!.data as { id: string }[])[0].id;
    const context = {
        characterId: ref.chaId,
        chatId: ref.chatId,
        presetId: firstId("presets"),
        modelPresetId: firstId("modelPresets"),
        personaId: firstId("personas"),
        selectedPersonaId: firstId("personas"),
    };
    const service = createTransformService({
        store,
        kinds,
        rootDir: dir,
        savePath: dir,
        tokens: {},
        llm: {},
        scriptWorkers: { createBudget: () => createLuaBudget() },
    } as unknown as GenerationRunnerDeps);
    return {
        store,
        kinds,
        service,
        context,
        patch,
        async close() {
            await service.close();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

describe("display result identities", () => {
    it("separates pinned and head renders on loads and on zero-load cache probes", async () => {
        const h = openDisplayService();
        const versions = h.kinds.get("characterVersions")!;
        const characters = h.kinds.get("characters")!;
        h.store.put(
            versions,
            "v1",
            { id: "v1", characterId: "a", label: "v1", createdAt: 1, card: { name: "Name v1" } },
            null,
        );
        const owner = h.store.get(characters, "a")!;
        h.store.put(
            characters,
            "a",
            {
                ...(owner.data as object),
                name: "Name v2",
                versions: [{ id: "v1", label: "v1", characterVersion: "1", createdAt: 1 }],
            },
            owner.revision,
        );
        const request: TransformRequest = {
            clientId: "tab",
            mode: "editdisplay",
            context: h.context,
            targets: [{ id: "row", kind: "text", sourceId: "a", chatIndex: -1, source: "{{char}}" }],
        };
        const run = () => h.service.transform(request, new AbortController().signal);
        const loads = vi.spyOn(h.store, "readRefs");
        const gets = vi.spyOn(h.store, "get");
        try {
            const keys: string[] = [];
            for (const pin of [undefined, "v1", undefined]) {
                h.patch(
                    pin
                        ? { op: "meta", set: { characterVersionId: pin } }
                        : { op: "meta", unset: ["characterVersionId"] },
                );
                // A no-cache companion forces the ordinary loaded path while this target can hit its cache.
                request.targets.push({
                    id: "force-load",
                    kind: "text",
                    sourceId: "a",
                    chatIndex: -1,
                    source: "fresh",
                    noCache: true,
                });
                const loaded = await run();
                const result = loaded.results.find(({ id }) => id === "row")!;
                expect(result).toMatchObject({ ok: true, text: pin ? "Name v1" : "Name v2" });
                if (!result.ok) throw new Error(result.error);
                keys.push(result.key);
                request.targets.pop();
                request.targets[0].knownKey = result.key;
                const reads = loads.mock.calls.length;
                expect(await run()).toEqual({ results: [], same: [{ id: "row", key: result.key }] });
                expect(loads).toHaveBeenCalledTimes(reads);
                delete request.targets[0].knownKey;
            }
            expect(keys[0]).not.toBe(keys[1]);
            expect(keys[2]).toBe(keys[0]);
            // Keep the head's known key while changing only the pin. The cache-only probe must not confirm it.
            request.targets[0].knownKey = keys[0];
            h.patch({ op: "meta", set: { characterVersionId: "v1" } });
            const switched = await run();
            expect(switched.same).toBeUndefined();
            expect(switched.results).toMatchObject([{ ok: true, text: "Name v1", key: keys[1] }]);
            const snapshotReads = () =>
                gets.mock.calls.filter(([kind]) => kind === versions).length +
                loads.mock.calls.flatMap(([refs]) => refs).filter(({ kind }) => kind === versions).length;
            expect(snapshotReads()).toBe(1);
            h.store.put(
                versions,
                "v1",
                { id: "v1", characterId: "a", label: "v1", createdAt: 1, card: { name: "Updated" } },
                h.store.revisionOf(versions, "v1"),
            );
            expect((await run()).results).toMatchObject([{ ok: true, text: "Updated", cached: false }]);
            expect(snapshotReads()).toBe(2);
        } finally {
            gets.mockRestore();
            loads.mockRestore();
            await h.close();
        }
    });

    it("evicts old card revisions, skips oversized cards and projects fresh shells", async ({ onTestFinished }) => {
        const h = openDisplayService();
        onTestFinished(() => h.close());
        const kind = h.kinds.get("characters")!;
        const context = { ...h.context, input: "", chatRevision: "" };
        const loader = createDisplayScopeLoader(h.store, h.kinds, { cards: { maxEntries: 1 } });
        const owner = loader.load(context).scope.db.characters[0];
        owner.name = "temporary";
        expect(loader.load(context).scope.db.characters[0].name).toBe("A");
        const record = h.store.get(kind, "a")!;
        h.store.put(kind, "a", { ...(record.data as object), name: "edited" }, record.revision);
        expect(loader.load(context).scope.db.characters[0].name).toBe("edited");
        expect(loader.stats().cards.entries).toBe(1);
        const tiny = createDisplayScopeLoader(h.store, h.kinds, { cards: { maxBytes: 1 } });
        const reads = vi.spyOn(h.store, "readRefs");
        for (let i = 0; i < 2; i++) expect(tiny.load(context).scope.db.characters[0].name).toBe("edited");
        expect(tiny.stats().cards).toEqual({ entries: 0, bytes: 0 });
        expect(reads).toHaveBeenCalledTimes(2);
    });

    it("reuses immutable chat metadata and variable digests across probes until the chat changes", async () => {
        const h = openDisplayService();
        const request: TransformRequest = {
            clientId: "tab",
            mode: "editdisplay",
            context: h.context,
            targets: [{ id: "row", kind: "text", sourceId: "a", chatIndex: -1, source: "{{getvar::x}}" }],
        };
        const run = () => h.service.transform(request, new AbortController().signal);
        const lore = [{ key: "marker", content: "lore" }];
        const loreJson = JSON.stringify(lore);
        try {
            h.patch({ op: "meta", set: { localLore: lore, scriptstate: { $x: "guard-marker" } } });
            expect((await run()).results).toMatchObject([{ text: "guard-marker", cached: false }]);
            const meta = vi.spyOn(h.store, "chatMeta");
            const stringify = vi.spyOn(JSON, "stringify");
            const hits = [await run(), await run()];
            const serialized = stringify.mock.results.map(({ value }) => value as string);
            stringify.mockRestore();
            for (const hit of hits) expect(hit.results).toMatchObject([{ text: "guard-marker", cached: true }]);
            expect.soft(meta).not.toHaveBeenCalled();
            expect.soft(serialized.filter((text) => text === loreJson)).toHaveLength(0);
            expect.soft(serialized.filter((text) => text?.includes('"string","guard-marker"'))).toHaveLength(0);
            h.patch({ op: "meta", set: { scriptstate: { $x: "changed" } } });
            expect((await run()).results).toMatchObject([{ text: "changed", cached: false }]);
        } finally {
            vi.restoreAllMocks();
            await h.close();
        }
    });

    it.each(["localLore", "loreOverrides"] as const)(
        "returns reordered %s in full instead of confirming the previous lorebook text",
        async (field) => {
            const first = { id: "entry", key: "key", content: "lore" };
            const reordered = { content: "lore", key: "key", id: "entry" };
            const h = openDisplayService(field === "loreOverrides" ? [first] : []);
            const write = (entry: typeof first) =>
                h.patch({
                    op: "meta",
                    set: field === "localLore" ? { localLore: [entry] } : { loreOverrides: [{ entry, off: false }] },
                });
            const request: TransformRequest = {
                clientId: "tab",
                mode: "editdisplay",
                context: h.context,
                targets: [{ id: "row", kind: "text", sourceId: "a", chatIndex: -1, source: "{{lorebook}}" }],
            };
            const run = () => h.service.transform(request, new AbortController().signal);
            try {
                write(first);
                const initial = await run();
                expect(initial.results).toMatchObject([
                    { ok: true, text: JSON.stringify(['{"id":"entry","key":"key","content":"lore"}']), cached: false },
                ]);
                const result = initial.results[0];
                if (!result.ok) throw new Error(result.error);
                request.targets[0].knownKey = result.key;
                expect(await run()).toEqual({ results: [], same: [{ id: "row", key: result.key }] });
                write(reordered);
                const changed = await run();
                expect(changed.same).toBeUndefined();
                expect(changed.results).toMatchObject([
                    { ok: true, text: JSON.stringify(['{"content":"lore","key":"key","id":"entry"}']), cached: false },
                ]);
                const next = changed.results[0];
                if (!next.ok) throw new Error(next.error);
                expect(next.key).not.toBe(result.key);
                request.targets[0].knownKey = next.key;
                // Other metadata's object order has no effect on display identity.
                h.patch({ op: "meta", set: { name: "K", note: "" } });
                expect(await run()).toEqual({ results: [], same: [{ id: "row", key: next.key }] });
                h.patch({ op: "meta", unset: ["name", "note"] }, { op: "meta", set: { note: "", name: "K" } });
                expect(await run()).toEqual({ results: [], same: [{ id: "row", key: next.key }] });
            } finally {
                await h.close();
            }
        },
    );

    it("matches each target's recorded dependencies when a batch shares read inputs", () => {
        const cache = createTransformCache();
        const inputs: DisplayReadInputs = {
            chatRevision: "r1",
            viewport: { width: 800, height: 600 },
            browserLanguage: "en",
            scriptstate: { $x: "old", $unread: "old" },
            chatGlobals: { x: "chat", unread: "old" },
            globals: { x: "global", unread: "old" },
        };
        const readers = {
            plain: {},
            transcript: { readTranscript: true },
            viewport: { readViewport: true },
            language: { readBrowserLanguage: true },
            chatKey: { scriptStateKeys: new Set(["$x"]) },
            chatMap: { scriptStateKeys: "all" as const },
            globalKey: { globalVarKeys: new Set(["x"]) },
            globalMap: { globalVarKeys: "all" as const },
        };
        for (const [name, reads] of Object.entries(readers)) {
            cache.set(
                name,
                {
                    key: name,
                    text: name,
                    emotions: [],
                    guard: buildReadGuard({ ...createDisplayReadTracker(), ...reads }, inputs),
                },
                cache.generation(name),
            );
        }
        const cases: [Partial<DisplayReadInputs>, string[]][] = [
            [{}, []],
            [{ chatRevision: "r2" }, ["transcript"]],
            [{ viewport: { width: 900, height: 600 } }, ["viewport"]],
            [{ browserLanguage: "ko" }, ["language"]],
            [{ scriptstate: { $x: "old", $unread: "new" } }, ["chatMap"]],
            [{ scriptstate: { $x: "new", $unread: "old" } }, ["chatKey", "chatMap"]],
            [{ chatGlobals: { x: "chat", unread: "new" } }, ["globalMap"]],
            [{ globals: { x: "new", unread: "old" } }, ["globalKey", "globalMap"]],
        ];
        for (const [change, misses] of cases) {
            const probe = { ...inputs, ...change };
            for (const name of Object.keys(readers)) {
                expect(cache.get(name, probe)?.text, `${name}: ${JSON.stringify(change)}`).toBe(
                    misses.includes(name) ? undefined : name,
                );
            }
        }
    });
});
