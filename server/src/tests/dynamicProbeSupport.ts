// Shared pieces of the throwaway probes `promptRunner.probe*.test.ts` (not a test file itself).
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { loreBook } from "../../../shared/database.ts";
import type { MemoryPage } from "../../../shared/structuredMemory.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    api,
    batch,
    bodies,
    job,
    type JobOptions,
    patchPreset,
    patchProviders,
    presetId,
    profileId,
    REPO_ROOT,
    runnerStore,
    seedCharacter,
    server,
    single,
} from "./promptRunnerHarness.ts";

/** Writes one observation file to an ignored directory, so the wrapper's result cache sees no change. */
export function record(name: string, value: unknown) {
    const dir = path.join(REPO_ROOT, "node_modules/.cache/probe");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value, null, 2));
}

export const FAKED = ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] as const;
export const START = Date.UTC(2030, 0, 1);
export const MINUTE = 60_000;

export type Origin = { call: number; via: "runInJob" | "start"; jobId?: string; source?: string; mode?: string };
export const ORIGIN_HEADER = "x-probe-origin";
const origins = new AsyncLocalStorage<Origin>();
let calls = 0;
/** Wraps the current server's two request entries. Again after a restart. */
export function labelRequests() {
    const llm = server.context.llmRequests;
    const { runInJob, start } = llm;
    llm.runInJob = (spec) =>
        origins.run({ call: ++calls, via: "runInJob", jobId: spec.jobId, source: spec.source, mode: spec.mode }, () =>
            runInJob(spec),
        );
    llm.start = (...args) => origins.run({ call: ++calls, via: "start" }, () => start(...args));
}
/** Stamps every fetch made inside an origin. */
export function stampFetch() {
    const realFetch = globalThis.fetch;
    return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const origin = origins.getStore();
        if (!origin) return realFetch(input, init);
        const headers = new Headers(init?.headers);
        headers.set(ORIGIN_HEADER, JSON.stringify(origin));
        return realFetch(input, { ...init, headers });
    });
}

export const lore = (id: string, content: string, key = ""): loreBook => ({
    id,
    comment: id,
    key,
    secondkey: "",
    mode: "normal",
    selective: false,
    alwaysActive: !key,
    content,
    insertorder: 100,
});
export const LORE = [lore("harbor", "Harbor"), lore("cloud", "Cloud v1", "rain"), lore("hail", "Hail", "hail")];

export const setConnection = (fields: Record<string, unknown> = {}) =>
    patchPreset("modelProfiles", profileId, {
        assumedCacheMinutes: 2,
        dynamicCompaction: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null },
        ...fields,
    });

export async function setCadence(cadence: "everyTurn" | "manual") {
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
}

/** The prompt with the `dynamic` card in front of the chat, no streaming, no automatic extras. */
export async function setupPrompt() {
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
    await setCadence("manual");
    await setConnection();
    await patchProviders({
        useStreaming: false,
        halfStreaming: false,
        autoContinueChat: false,
        requestRetrys: 0,
        inlayErrorResponse: false,
    });
}

const page = (id: string, title: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], title).pages[0],
    title,
    type: "character",
    contextMode: "auto",
    relationships: [],
    entries: [],
    ...fields,
});
export const memoryPages = (standing: string) => [
    page("ada", "Ada", {
        relationships: [
            {
                id: "rel-ben",
                target: { kind: "page", pageId: "ben" },
                standing,
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
            },
        ],
    }),
    page("ben", "Ben"),
    page("scene", "Harbor scene", { type: "scene", participants: ["ada", "ben"] }),
];

export async function seed(
    options: { memory?: boolean; tokenBudget?: number; lore?: loreBook[]; chat?: Record<string, unknown> } = {},
) {
    const id = await seedCharacter({
        name: "Ada",
        messages: [{ role: "user", chatId: "u", data: "first" }],
        chat: { ...(options.memory ? { memoryEnabled: true, memoryMode: "structuredMemory" } : {}), ...options.chat },
        extra: {
            globalLore: options.lore ?? LORE,
            loreSettings: { scanDepth: 1, tokenBudget: options.tokenBudget ?? 500 },
        },
    });
    if (options.memory) writeMemory(runnerStore, id, "k", { pages: memoryPages("Trusts him") });
    return id;
}

/** One person's lorebook edit over HTTP: read the card, write it back. */
export async function editLore(id: string, change: (entries: loreBook[]) => loreBook[]) {
    const read = await api("/api/resources/read", {
        method: "POST",
        body: JSON.stringify({ refs: [{ kind: "characters", id }] }),
    });
    const [stored] = read.body.items;
    const res = await batch({
        ops: [
            {
                kind: "characters",
                id,
                baseRevision: stored.revision,
                data: { ...stored.data, globalLore: change(stored.data.globalLore) },
            },
        ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
}
export const setCloud = (content: string) => (entries: loreBook[]) =>
    entries.map((entry) => (entry.id === "cloud" ? { ...entry, content } : entry));

export const current = (characterId: string) =>
    runnerStore.readRefs([], { chats: [{ characterId, id: "k" }] }).chats[0].data!;
export async function send(id: string, extra: Record<string, unknown>, options: JobOptions = {}, kind = "send") {
    const { terminal, status, body } = await job(kind, id, extra, { realFallbackMs: 20_000, ...options });
    expect(terminal, JSON.stringify([status, body, terminal])).toMatchObject({ type: "done" });
    const reply = current(id).message.at(-1)!;
    const context = reply.generationInfo?.context as ContextReport;
    return { replyId: reply.chatId!, body: bodies.at(-1), context, section: context?.dynamicSection };
}

/** Every text entry of a provider body, in order (Claude's `system` first), with cache markers kept apart. */
export function entries(body: any): { role: string; text: string; cache: boolean }[] {
    const flat = (role: string, content: any) =>
        typeof content === "string"
            ? [{ role, text: content, cache: false }]
            : (content ?? []).map((block: any) => ({ role, text: block.text, cache: !!block.cache_control }));
    return [...flat("system", body.system), ...body.messages.flatMap((m: any) => flat(m.role, m.content))];
}
/**
 * The section by place, for `setupPrompt`'s cards: behind the one front entry (rules and fixed lore), up to the
 * memory's `Current point:` or the greeting, the first entry of the chat. Claude's body ends it with `system`.
 */
export function sectionOf<T extends { role: string; text: string }>(all: T[]): T[] {
    const end = all.findIndex(({ role, text }, i) => i > 0 && (role !== "system" || /^Current point:/.test(text)));
    return all.slice(1, end);
}
