import path from "node:path";
import { StatementSync } from "node:sqlite";
import { MEMORY_RECORD_KINDS, memoryChapterMark } from "../../../shared/structuredMemory.ts";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { Chat } from "../../../shared/database.ts";
import type { MemoryEvent, MemoryFact, MemoryPage, MemoryRun } from "../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createResourceTestClient, type TestServerOptions } from "./testSupport.ts";

export const cleanups: (() => void | Promise<void>)[] = [];

export const characterId = "character/문";
export const chatId = "chat/one";
export const base = `/api/memory/structured/${encodeURIComponent(characterId)}/${encodeURIComponent(chatId)}`;
export const missingChatBase = `/api/memory/structured/${encodeURIComponent(characterId)}/missing`;
export const chat: Chat = { name: "Story", note: "", localLore: [], message: [], memoryMode: "structuredMemory" };
export const bytes = (record: unknown) => Buffer.byteLength(JSON.stringify(record), "utf8");
export const page = (id: string, body = "문 😀"): MemoryPage => ({
    id,
    type: "location",
    title: `Place ${id}`,
    aliases: [],
    contextMode: "auto",
    sections: [{ heading: "Facts", body, provenance: [], sources: [], locked: false, updatedAt: 1 }],
    links: [],
    history: [],
});
export const fact = (id: string): MemoryFact => ({
    id,
    fact: "The gate opens at dusk.",
    visibility: "common",
    holders: [],
    quote: "",
    provenance: [],
    sources: [],
    locked: false,
    updatedAt: 1,
});
export const event = (id: string, summary = "Event body"): MemoryEvent => ({
    id,
    title: `Event ${id}`,
    summary,
    status: "active",
    participants: [],
    storyTime: { text: "Morning" },
    keyLines: [],
    stateChanges: [],
    knowledge: [],
    relationshipShifts: [],
    openThreads: { add: [], close: [], transitions: [] },
    sources: [],
    writerRun: "run",
    createdRevision: 1,
});

export function chapter(first: MemoryEvent, ...rest: MemoryEvent[]) {
    return {
        id: `chapter-${first.id}`,
        title: first.title,
        synopsis: "부두에 도착했다.",
        events: [first, ...rest].map((e) => ({
            id: e.id,
            mark: memoryChapterMark(e.title, e.summary, e.storyTime.date),
        })),
    };
}

export async function answer(response: Response, status = 200): Promise<any> {
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    return body;
}

export async function server(options: TestServerOptions = {}) {
    const s = await createResourceTestClient(options);
    cleanups.push(() => s.close());
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    // The app does not export its store. A real writer on the same file seeds its read routes.
    const store = createResourceStore({ file: path.join(s.savePath, "data", "resources.sqlite"), kinds });
    cleanups.push(() => store.close());
    store.applyChanges({
        ops: [{ kind: kinds.get("characters")!, id: characterId, baseRevision: null, data: { chaId: characterId } }],
        chats: [chatId, "other"].map((id) => ({
            characterId,
            chatId: id,
            baseRevision: null,
            ops: [{ op: "create" as const, chat }],
        })),
    });
    const write = (changes: Parameters<typeof store.memory.write>[3]) =>
        store.memory.write(
            characterId,
            chatId,
            { epoch: s.epoch, baseRevision: store.memory.readContents(characterId, chatId)!.revision },
            changes,
        );
    return { ...s, store, write };
}

export function memorySnapshot(s: Awaited<ReturnType<typeof server>>, id: string) {
    const contents = s.store.memory.readContents(characterId, id)!;
    return {
        contents,
        records: Object.fromEntries(
            MEMORY_RECORD_KINDS.map((kind) => [
                kind,
                contents[kind].map(
                    ({ id: recordId }) => s.store.memory.readRecord(characterId, id, kind, recordId)!.data,
                ),
            ]),
        ),
    };
}

export function storeAdoptionChat(s: Awaited<ReturnType<typeof server>>, hypaV3Data: unknown) {
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "replace",
                        chat: {
                            ...chat,
                            hypaV3Data: hypaV3Data as Chat["hypaV3Data"],
                            message: [
                                { chatId: "m0", role: "user", data: "Stored question" },
                                { chatId: "m1", role: "char", data: "Stored answer" },
                            ],
                        },
                    },
                ],
            },
        ],
    });
}

export const run = (id: string, result: MemoryRun["result"] = "failed"): MemoryRun => ({
    id,
    result,
    window: [{ messageId: `message-${id}`, hash: "hash", index: 2 }],
    model: "writer",
    inputTokens: 11,
    outputTokens: 7,
    durationMs: 123,
    input: "Private message text",
    settingsFingerprint: "Private settings",
    error: "Private error text",
});

export function observeMemoryRows(kinds = ["pages", "events", "threads", "runs"]) {
    const metadata = Object.fromEntries(kinds.map((kind) => [kind, 0]));
    const bodies = { ...metadata };
    const resourceKinds: string[] = [];
    const statements = new Map<string, unknown[]>();
    // Count results at the SQLite I/O boundary, including rows a caller materializes then discards.
    // Wrapping iteration lazily preserves its early exit and closes the underlying iterator.
    const spies = (["all", "get", "iterate"] as const).map((method) => {
        const original = StatementSync.prototype[method];
        return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
            this: StatementSync,
            ...args: unknown[]
        ) {
            const value = Reflect.apply(original, this, args);
            const kind =
                /\bFROM\s+memory_(\w+)\b/i.exec(this.sourceSQL)?.[1] ??
                /\b(?:FROM|JOIN)\s+(messages|resources)\b/i.exec(this.sourceSQL)?.[1];
            if (!kind || !Object.hasOwn(metadata, kind)) return value;
            const sql = this.sourceSQL;
            const count = (row: Record<string, unknown> | undefined) => {
                if (!row) return;
                if (typeof row.id === "string") {
                    metadata[kind] += 1;
                    statements.set(sql, args);
                }
                if (typeof row.data === "string") {
                    bodies[kind] += 1;
                    if (kind === "resources") resourceKinds.push(String(args[0]));
                }
            };
            if (method === "iterate") {
                return (function* () {
                    for (const row of value) {
                        count(row);
                        yield row;
                    }
                })();
            }
            if (method === "all") value.forEach(count);
            else count(value);
            return value;
        });
    });
    return { metadata, bodies, resourceKinds, statements, restore: () => spies.forEach((spy) => spy.mockRestore()) };
}

export function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
export function bindChat(s: Awaited<ReturnType<typeof server>>, id = chatId) {
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const first = (name: string) => (s.store.get(kinds.get(name)!, "main")!.data as { id: string }[])[0].id;
    const binding = { presetId: first("presets"), modelPresetId: first("modelPresets"), personaId: first("personas") };
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId: id,
                baseRevision: s.store.chatRevision(characterId, id),
                ops: [
                    {
                        op: "meta",
                        set: {
                            promptPresetId: binding.presetId,
                            modelPresetId: binding.modelPresetId,
                            bindedPersona: binding.personaId,
                        },
                    },
                    {
                        op: "append",
                        anchor: { end: true },
                        messages: [
                            { chatId: "u", role: "user", data: "A gate." },
                            { chatId: "a", role: "char", data: "The gate opens." },
                            { chatId: "next", role: "user", data: "Continue." },
                        ],
                    },
                ],
            },
        ],
    });
    return {
        characterId,
        chatId: id,
        ...binding,
        chatRevision: s.store.chatRevision(characterId, id)!,
        input: "",
    };
}

export function stageRun(s: Awaited<ReturnType<typeof server>>, id = chatId) {
    s.store.memory.rebuild.begin(characterId, id, { epoch: s.epoch, mode: "rebuild", plan: [["u", "a"]] }, {});
    const staged = s.store.memory.rebuild.staged;
    staged.write(
        characterId,
        id,
        { epoch: s.epoch, baseRevision: staged.readContents(characterId, id)!.revision, advance: true },
        {
            pages: [page("staged")],
            events: [event("staged")],
            threads: [{ id: "staged", title: "Staged thread", who: [], state: "open" }],
        },
    );
}

// Literal page wire format: import tests must not bring the Svelte renderer into the server project.
export const importPageFile = {
    path: "pages/location/Imported [imported].md",
    text: '---\nid: "imported"\ntype: "location"\ntitle: "Imported"\naliases: []\ncontextMode: "auto"\nlinks: []\nsections: [{"heading":"Facts","provenance":[],"sources":[],"locked":false,"updatedAt":1,"bodyLines":1}]\n---\n\n## Facts\n\nImported text\n\n',
};

export function setupStructuredMemoryRoutes() {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    });
    afterEach(async () => {
        try {
            for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
        } finally {
            vi.useRealTimers();
        }
    });
}
