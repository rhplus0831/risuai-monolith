// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatOp } from "../../../shared/chats.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";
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
