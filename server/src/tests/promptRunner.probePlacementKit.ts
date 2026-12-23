// Throwaway probe kit (not a test): drives whole jobs and records what the provider received, as JSON files in
// node_modules/.cache/probe/. Used by the promptRunner.probePlacement*.test.ts files.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { loreBook } from "../../../shared/database.ts";
import type { GenerationPreviewResult } from "../../../shared/jobs.ts";
import * as dynamicSection from "../prompt/dynamicSection.ts";
import {
    api,
    batch,
    bodies,
    job,
    patchPreset,
    patchProviders,
    presetId,
    profileId,
    providerState,
    readChat,
    REPO_ROOT,
    seedCharacter,
    single,
} from "./promptRunnerHarness.ts";

const created = vi.spyOn(dynamicSection, "createDynamicSectionStore");
export let sections: dynamicSection.DynamicSectionStore;
export const start = Date.UTC(2026, 0, 1);

const OUT = path.join(REPO_ROOT, "node_modules/.cache/probe");
const books = new Map<string, unknown[]>();
/** Appends one observation to `<file>.json`. */
export function record(file: string, row: unknown) {
    const rows = books.get(file) ?? [];
    rows.push(row);
    books.set(file, rows);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, `${file}.json`), JSON.stringify(rows, null, 2));
}

export function setupProbe() {
    beforeAll(async () => {
        sections = created.mock.results[0].value;
        created.mockRestore();
        await patchPreset("presets", presetId, {
            promptSettings: { trimStartNewChat: true, sendName: false, loreCacheMode: "split" },
            promptTemplate: [
                { type: "memory" },
                { type: "lorebook" },
                { type: "dynamic" },
                { type: "chat", rangeStart: 0, rangeEnd: "end" },
            ],
            regex: [],
        });
        const presets = await single("hypaV3Presets");
        const res = await batch({
            ops: [
                {
                    kind: "hypaV3Presets",
                    id: "main",
                    baseRevision: presets.revision,
                    data: {
                        ...presets.data,
                        items: presets.data.items.map((item: any) => ({
                            ...item,
                            settings: {
                                ...item.settings,
                                structured: { ...item.settings.structured, cadence: "manual" },
                            },
                        })),
                    },
                },
            ],
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    beforeEach(async () => {
        sections.clear();
        bodies.length = 0;
        vi.useFakeTimers({
            now: start,
            toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
        });
        providerState.mode = { chunks: ["Reply."], delayMs: 0 };
        await patchPreset("modelProfiles", profileId, {
            customProxyRequestModel: "m",
            maxContext: 200_000,
            assumedCacheMinutes: 2,
            dynamicCompaction: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null },
        });
        await patchProviders({
            useStreaming: false,
            halfStreaming: false,
            autoContinueChat: false,
            requestRetrys: 0,
            inlayErrorResponse: false,
        });
    });
    afterEach(() => {
        providerState.onRequest = null;
        vi.useRealTimers();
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
export const seed = (globalLore: loreBook[], chat: Record<string, unknown> = {}) =>
    seedCharacter({
        name: "Zed",
        messages: [{ role: "user", chatId: "u", data: "first" }],
        chat,
        extra: { globalLore, loreSettings: { scanDepth: 1, tokenBudget: 5000 } },
    });

const bare = (messages: any[]) => messages.map(({ role, content }) => `${role}| ${content}`);
const report = (context: ContextReport | undefined) => {
    const s = context?.dynamicSection;
    return s && { action: s.action, reason: s.reason, patches: s.patches, offLoreTokens: s.offLoreTokens };
};
/** Runs a provider job, records the messages it sent, and returns them with the whole report. */
export async function run(file: string, label: string, chaId: string, kind: string, extra: Record<string, unknown>) {
    const before = bodies.length;
    const { terminal, status, body } = await job(kind, chaId, extra);
    expect(status, JSON.stringify(body)).toBe(200);
    const reply = (await readChat(chaId)).data.message.at(-1);
    const messages = bodies.slice(before).map((sent) => bare(sent.messages));
    const context = reply?.generationInfo?.context as ContextReport | undefined;
    record(file, { label, kind, end: terminal?.type === "done" ? "done" : terminal, report: report(context), messages });
    return { reply, context, sent: messages.at(-1) ?? [] };
}
export const send = (file: string, label: string, chaId: string, input: string) =>
    run(file, label, chaId, "send", { input });
export async function preview(file: string, label: string, chaId: string, extra: Record<string, unknown> = {}) {
    const { terminal } = await job("preview", chaId, extra);
    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done" });
    const result = (terminal as { result: GenerationPreviewResult }).result;
    record(file, {
        label,
        kind: "preview",
        report: report(result.context as ContextReport),
        messages: [bare(result.messages)],
    });
    return result;
}

/** Edits the character's lorebook through the batch route. */
export async function editLore(chaId: string, change: (entries: loreBook[]) => loreBook[]) {
    const read = await api("/api/resources/read", {
        method: "POST",
        body: JSON.stringify({ refs: [{ kind: "characters", id: chaId }] }),
    });
    const [stored] = read.body.items;
    const data = { ...stored.data, globalLore: change(stored.data.globalLore) };
    const res = await batch({ ops: [{ kind: "characters", id: chaId, baseRevision: stored.revision, data }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
}
export async function chatMeta(chaId: string, set: Record<string, unknown>) {
    const baseRevision = (await readChat(chaId)).revision;
    const res = await batch({
        chats: [{ characterId: chaId, chatId: "k", baseRevision, ops: [{ op: "meta", set }] }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** A person's memory edit or page tool, through its route. Answers the changed record. */
async function memoryRoute(chaId: string, route: "edits" | "page-tools", body: Record<string, unknown>) {
    const url = `/api/memory/structured/${chaId}/k`;
    const { revision } = (await api(url)).body;
    const res = await api(`${url}/${route}`, { method: "POST", body: JSON.stringify({ revision, ...body }) });
    expect(res.status, `${JSON.stringify(body)} ${JSON.stringify(res.body)}`).toBe(200);
    return res.body.data;
}
export const edit = (chaId: string, change: Record<string, unknown>) => memoryRoute(chaId, "edits", { edit: change });
export const tool = (chaId: string, change: Record<string, unknown>) =>
    memoryRoute(chaId, "page-tools", { tool: change });
/** A page made and set to its context mode by a person. */
export async function page(chaId: string, type: string, title: string, heading: string, body: string, mode = "always") {
    const { id } = await tool(chaId, { kind: "create", type, title, heading, body });
    if (mode !== "auto") await edit(chaId, { kind: "page", pageId: id, contextMode: mode });
    return id as string;
}
