import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { TransformRequest } from "../../../shared/transform.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";
import { createLuaBudget } from "../scripts/workerPool.ts";

type Held = { task: { data: string }; release: (suffix?: string) => void };

/** A store with one character `a` (an `editprocess` regex and a Lua trigger; the held workers append "!" instead of running them) and its chat `k`. */
export function harness() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-transform-service-"));
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const store = createResourceStore({ file: path.join(dir, "resources.sqlite"), kinds });
    store.put(
        kinds.get("characters")!,
        "a",
        {
            chaId: "a",
            type: "character",
            name: "A",
            firstMessage: "hi",
            desc: "",
            globalLore: [],
            customscript: [{ comment: "", in: "X", out: "Y", type: "editprocess", flag: "g" }],
            triggerscript: [
                { comment: "lua", type: "start", conditions: [], effect: [{ type: "triggerlua", code: "hook" }] },
            ],
        },
        null,
    );
    store.applyChanges({
        chats: [
            {
                characterId: "a",
                chatId: "k",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "k", name: "K", message: [] } }],
            },
        ],
    });
    const presetId = (store.get(kinds.get("presets")!, "main")!.data as { id: string }[])[0].id;
    const modelPresetId = (store.get(kinds.get("modelPresets")!, "main")!.data as { id: string }[])[0].id;
    const personaId = (store.get(kinds.get("personas")!, "main")!.data as { id: string }[])[0].id;
    /** The regex runs the test holds (released by the test), and how many began. */
    const held: Held[] = [];
    const heldWaiters = new Set<() => void>();
    const counts = { regex: 0, lua: 0 };
    let hold = true;
    const scriptWorkers = {
        runScripts: (task: { data: string }) => {
            counts.regex++;
            return new Promise<{ data: string }>((resolve) => {
                const release = (suffix = "!") => resolve({ data: task.data + suffix });
                if (hold) {
                    held.push({ task, release });
                    for (const notify of heldWaiters) notify();
                } else {
                    release();
                }
            });
        },
        runLua: async (task: { data: unknown }) => {
            counts.lua++;
            return { res: task.data };
        },
        regex: async () => ({ value: null }),
        createBudget: () => createLuaBudget(),
    };
    const deps = {
        store,
        kinds,
        rootDir: dir,
        savePath: dir,
        tokens: {},
        llm: {},
        scriptWorkers,
    } as unknown as GenerationRunnerDeps;
    const context = { characterId: "a", chatId: "k", presetId, modelPresetId, personaId, selectedPersonaId: personaId };
    const request = (id: string, extra: Partial<TransformRequest> = {}, source = `X${id}`): TransformRequest => ({
        clientId: "tab",
        mode: "editprocess",
        context,
        targets: [{ id, kind: "text", sourceId: "a", chatIndex: -1, source }],
        ...extra,
    });
    return {
        dir,
        store,
        kinds,
        deps,
        held,
        counts,
        request,
        setHold(value: boolean) {
            hold = value;
        },
        /** Waits until `count` regex runs are held. */
        async heldCount(count: number) {
            if (held.length < count) {
                await new Promise<void>((resolve) => {
                    const notify = () => {
                        if (held.length >= count) {
                            heldWaiters.delete(notify);
                            resolve();
                        }
                    };
                    heldWaiters.add(notify);
                });
            }
            expect(held.length).toBe(count);
        },
        dispose() {
            store.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

export type Harness = ReturnType<typeof harness>;
