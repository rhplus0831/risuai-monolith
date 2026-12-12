import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import {
    normalizeStructuredMemorySettings,
    type MemoryEvent,
    type MemoryPage,
    type MemorySection,
} from "../../../../../../shared/structuredMemory.ts";
import { createVectorCache } from "../../../../data/vectorCache.ts";
import { memoryRecords } from "../../../../tests/memoryFixtures.ts";
import { createEmbeddings } from "../../../embeddings.ts";
import type { MemoryHost } from "../../host.ts";
import { buildMemoryCard } from "../card.ts";
import type { ReadEntry } from "../lanes.ts";
import type { retrieveLanes } from "../retrieve.ts";

export const event = (id: string, sources = ["old"], fields: Partial<MemoryEvent> = {}): MemoryEvent => ({
    ...memoryRecords([id], id).events[0],
    createdRevision: 1,
    // Deliberately stale stored indices: retrieval must use current message positions.
    sources: sources.map((messageId) => ({ messageId, index: 999, hash: "stored-hash" })),
    ...fields,
});
export const entry = (messageId: string, text = messageId, role: ReadEntry["role"] = "char"): ReadEntry => ({
    messageId,
    role,
    text,
});
export const section = (heading: string, body: string, updatedAt = 1): MemorySection => ({
    heading,
    body,
    updatedAt,
    provenance: [],
    sources: [],
    locked: false,
});
export const page = (id: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], id).pages[0],
    sections: [section("currentState", `${id} state`)],
    ...fields,
});

type Input = Parameters<typeof retrieveLanes>[1];
type Retrieved = Awaited<ReturnType<typeof retrieveLanes>>;

export const settings = (fields: Partial<Input["settings"]> = {}) =>
    normalizeStructuredMemorySettings({
        flowEvents: 0,
        laneTargets: { flow: 0, pages: 0, events: 1000, evidence: 0, threads: 0 },
        ...fields,
    });
export const pageSettings = () =>
    settings({ laneTargets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 } });

/** Retrieval with the settings' stored counts as its targets, as a manual split resolves them. */
export function input(fields: Partial<Input> = {}): Input {
    const base = {
        events: [event("memory")],
        threads: [],
        pages: [],
        entries: [entry("old"), entry("query", "Continue.", "user"), entry("reply", "All right.")],
        window: { start: 1, dropped: new Set([0]) },
        stage: [],
        settings: settings(),
        ...fields,
    };
    return { ...base, targets: fields.targets ?? base.settings.laneTargets };
}

export const items = (result: Retrieved, lane: Retrieved["lanes"][number]["lane"]) =>
    result.lanes.find((row) => row.lane === lane)!.items;

export async function spentCard({ lanes, storyDate }: Retrieved, maximum: number) {
    const card = await buildMemoryCard({ tokenizeChat: async () => 1 }, { maximum, lanes, storyDate });
    if (card.type !== "card") throw new Error("The required lane refused");
    return card;
}

/** Each invocation has its own SQLite cache, scripted embedding provider and cancellation controls. */
export function harness(vector: (text: string) => number[] = () => [1, 0]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "structured-read-"));
    const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
    onTestFinished(() => {
        cache.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const calls: string[][] = [];
    const control: { error?: Error; cancelled?: Error; afterFetch?: () => void } = {};
    const db = {
        hypaModel: "custom",
        hypaCustomSettings: { url: "https://embed.test/v1/", key: 'private"key&x', model: "retrieval-model" },
        voyageApiKey: "",
    } as MemoryHost["db"];
    const unexpectedWorker = async (): Promise<never> => {
        throw new Error("Unexpected local model call");
    };
    const embeddings = createEmbeddings({
        cache,
        transformers: {
            runEmbedding: unexpectedWorker,
            runSummarizer: unexpectedWorker,
            runImageCaption: unexpectedWorker,
            runTextGeneration: unexpectedWorker,
            dispose: async () => {},
        },
        fetchImpl: async (_url, init) => {
            const body = JSON.parse(String(init?.body)) as { input: string | string[] };
            const texts = Array.isArray(body.input) ? body.input : [body.input];
            calls.push(texts);
            control.afterFetch?.();
            if (control.error) throw control.error;
            return new Response(JSON.stringify({ data: texts.map((text) => ({ embedding: vector(text) })) }));
        },
    }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "memory-secret" });
    const host: Pick<MemoryHost, "db" | "embeddings" | "fence"> = {
        db,
        embeddings,
        fence: () => {
            if (control.cancelled) throw control.cancelled;
        },
    };
    return { host, calls, control };
}
