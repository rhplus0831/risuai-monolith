// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { loreBook } from "../../../shared/database.ts";
import type { GenerationPreviewResult } from "../../../shared/jobs.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import * as dynamicSection from "../prompt/dynamicSection.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    api,
    bodies,
    cleanupOnce,
    deferred,
    job,
    patchPreset,
    patchProviders,
    presetId,
    profileId,
    providerState,
    runnerFeed,
    runnerStore,
    seedCharacter,
    server,
    single,
} from "./promptRunnerHarness.ts";

// The `dynamic` card's section through whole jobs: what the provider received, against the section the
// app's own store holds afterwards. The clock is the test's.

const created = vi.spyOn(dynamicSection, "createDynamicSectionStore");
let sections: dynamicSection.DynamicSectionStore;
const start = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
/** No limit compacts by itself; the assumed cache lifetime still does. */
const UNLIMITED = { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null };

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
});

const setConnection = (fields: Record<string, unknown> = {}) =>
    patchPreset("modelProfiles", profileId, {
        customProxyRequestModel: "m",
        assumedCacheMinutes: 2,
        dynamicCompaction: UNLIMITED,
        ...fields,
    });

beforeEach(async () => {
    sections.clear();
    bodies.length = 0;
    vi.useFakeTimers({ now: start, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    await setConnection();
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

const lore = (content: string, key = ""): loreBook => ({
    id: content.toLowerCase(),
    comment: content,
    key,
    secondkey: "",
    mode: "normal",
    selective: false,
    alwaysActive: !key,
    content,
    insertorder: 100,
});
const LORE = [lore("Harbor"), lore("Cloud", "rain"), lore("Hail", "hail"), lore("Frost", "ice")];

const seed = (chat: Record<string, unknown> = {}, globalLore = LORE) =>
    seedCharacter({
        name: "Ada",
        messages: [{ role: "user", chatId: "u", data: "first" }],
        chat,
        extra: { globalLore, loreSettings: { scanDepth: 1, tokenBudget: 500 }, alternateGreetings: ["Hello again."] },
    });

const current = (characterId: string) => runnerStore.readRefs([], { chats: [{ characterId, id: "k" }] }).chats[0].data!;
function change(characterId: string, op: ChatOp) {
    runnerStore.applyChanges({
        chats: [{ characterId, chatId: "k", baseRevision: runnerStore.chatRevision(characterId, "k")!, ops: [op] }],
    });
}

const bare = (messages: readonly OpenAIChat[]) => messages.map(({ role, content }) => ({ role, content }));
const texts = (messages: readonly OpenAIChat[]) => messages.map(({ content }) => content);
/** A section with lore alone: its base, then its numbered updates. */
const base = (...names: string[]) =>
    [
        "<Active Lorebook Entries>",
        names.map((name, i) => `[Lore${i ? ` (${i + 1})` : ""}]\n${name}`).join("\n\n"),
        "</Active Lorebook Entries>",
    ].join("\n");
const update = (ordinal: number, text: string) => dynamicUpdate(ordinal, `Updated: ${text}`);
const dynamicUpdate = (ordinal: number, body: string) =>
    `${ordinal === 1 ? `${dynamicSection.DYNAMIC_UPDATE_GUIDANCE}\n\n` : ""}<Update ${ordinal}>\n${body}\n</Update ${ordinal}>`;

/** Sends, rerolls or fails, and returns what the provider received with the report the reply stored. */
async function send(chaId: string, input: string, rerollMessageId?: string) {
    const { terminal } = rerollMessageId
        ? await job("reroll", chaId, { rerollMessageId })
        : await job("send", chaId, { input });
    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", messageId: expect.any(String) });
    const reply = current(chaId).message.at(-1)!;
    const context = reply.generationInfo?.context as ContextReport;
    return { id: reply.chatId!, messages: bare(bodies.at(-1).messages), context, section: context.dynamicSection };
}
/** The section right after the lorebook card, up to the first entry that is none of it. */
function sectionIn(messages: readonly OpenAIChat[]): string[] {
    const rest = texts(messages).slice(1);
    return rest.slice(
        0,
        rest.findIndex((text) => !/^<Active Lorebook|<Update \d+>/.test(text)),
    );
}

async function commits<T>(run: () => Promise<T>): Promise<{ result: T; committed: boolean }> {
    const commit = vi.spyOn(sections, "commit");
    try {
        const result = await run();
        return { result, committed: commit.mock.calls.length > 0 };
    } finally {
        commit.mockRestore();
    }
}

describe("the dynamic section across jobs", () => {
    it("continues the last successful send, and starts over once the connection's cache lifetime passed", async () => {
        const id = await seed();
        await send(id, "rain");
        vi.setSystemTime(start + MINUTE);
        providerState.onRequest = async () => {
            vi.setSystemTime(start + 1.5 * MINUTE);
        };
        const second = await send(id, "hail");
        providerState.onRequest = null;
        expect(sectionIn(second.messages)).toEqual([base("Cloud"), update(1, "[Lore (2)]\nHail")]);
        expect(second.section).toMatchObject({ action: "append", patches: 1 });

        // The lifetime counts from a request's start, not from its reply half a minute later.
        vi.setSystemTime(start + 3 * MINUTE - 1);
        providerState.onRequest = async () => {
            vi.setSystemTime(start + 3.5 * MINUTE);
        };
        const third = await send(id, "ice");
        providerState.onRequest = null;
        expect(sectionIn(third.messages)).toEqual([...sectionIn(second.messages), update(2, "[Lore (3)]\nFrost")]);
        vi.setSystemTime(start + 5 * MINUTE - 1);
        const expired = await send(id, "hail");
        expect(expired.section).toMatchObject({
            action: "rebuild",
            reason: "expired",
            patches: 0,
            before: { patches: 2 },
        });
        expect(sectionIn(expired.messages)).toEqual([base("Hail")]);
        const next = await send(id, "rain");
        expect(sectionIn(next.messages)).toEqual([base("Hail"), update(1, "[Lore (2)]\nCloud")]);
        expect(next.section).toMatchObject({ patches: 1, itemChanges: 0, staleTokens: 0 });
        // Compaction rewrote nothing it was made from.
        expect(
            current(id)
                .message.filter(({ role }) => role === "user")
                .map(({ data }) => data),
        ).toEqual(["first", "rain", "hail", "ice", "hail", "rain"]);
        const { body } = await api(`/api/resources/characters/${id}`);
        expect(body.data.globalLore).toEqual(LORE);
    });

    it.each([
        { off: "the option", connection: { dynamicCompaction: { ...UNLIMITED, onCacheExpiry: false } } },
        { off: "the assumed lifetime", connection: { assumedCacheMinutes: 0 } },
    ])("never compacts for the time with $off off", async ({ connection }) => {
        await setConnection(connection);
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        vi.setSystemTime(start + 7 * 24 * 60 * MINUTE);
        expect((await send(id, "ice")).section).toMatchObject({ action: "append", patches: 2 });
    });

    it("follows the connection's limits, and the chat's memory preset where the connection sets none", async () => {
        await setConnection({ dynamicCompaction: { ...UNLIMITED, patchCount: 2 } });
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        expect((await send(id, "ice")).section).toMatchObject({ action: "rebuild", reason: "patchCount", patches: 0 });

        await setConnection({ dynamicCompaction: undefined });
        const presets = await single("hypaV3Presets");
        const { items, selectedId } = presets.data;
        const patchMemoryPreset = async (structured: unknown) => {
            const { revision } = await single("hypaV3Presets");
            const res = await api("/api/resources/batch", {
                method: "POST",
                body: JSON.stringify({
                    ops: [
                        {
                            kind: "hypaV3Presets",
                            id: "main",
                            baseRevision: revision,
                            data: {
                                ...presets.data,
                                items: items.map((item: any) =>
                                    item.id === selectedId
                                        ? { ...item, settings: { ...item.settings, structured } }
                                        : item,
                                ),
                            },
                        },
                    ],
                }),
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
        };
        const selected = items.find((item: any) => item.id === selectedId).settings.structured;
        await patchMemoryPreset({ ...selected, dynamicCompaction: { ...UNLIMITED, patchCount: 1 } });
        try {
            const withMemory = await seed({ memoryEnabled: true, memoryMode: "structuredMemory" });
            await send(withMemory, "rain");
            expect((await send(withMemory, "hail")).section).toMatchObject({ reason: "patchCount", patches: 0 });
            const without = await seed();
            await send(without, "rain");
            expect((await send(without, "hail")).section).toMatchObject({ action: "append", patches: 1 });
        } finally {
            await patchMemoryPreset(selected);
        }
    });

    it("shows the next send's section in both previews and OOC, and commits none of them", async () => {
        const id = await seed({
            memoryEnabled: true,
            memoryMode: "structuredMemory",
            oocLog: { q: { id: "q", segment: "discussion", anchorMessageId: "u", question: "hail?", time: 1000 } },
        });
        const page = memoryRecords(["map"], "Harbor map").pages[0];
        page.contextMode = "always";
        writeMemory(runnerStore, id, "k", { pages: [page] });
        await send(id, "rain");
        sections.requestCompaction(id, "k");
        change(id, {
            op: "append",
            anchor: { end: true },
            messages: [{ role: "user", chatId: "u9", data: "hail" }],
        } as unknown as ChatOp);
        const { committed } = await commits(async () => {
            for (const kind of ["preview", "previewPrompt", "preview", "ooc"] as const) {
                const { terminal } =
                    kind === "ooc" ? await job("preview", id, { oocExchangeId: "q" }) : await job(kind, id);
                if (terminal?.type !== "done") throw new Error(JSON.stringify(terminal));
                const messages =
                    kind === "previewPrompt"
                        ? JSON.parse(terminal.result as string).body.messages
                        : (terminal.result as GenerationPreviewResult).messages;
                expect(texts(messages), kind).toContain(base("Hail"));
                if (kind === "preview") {
                    expect((terminal.result as GenerationPreviewResult).context?.dynamicSection).toMatchObject({
                        action: "rebuild",
                        reason: "compact",
                    });
                }
            }
        });
        expect(committed).toBe(false);
        expect(bodies).toHaveLength(1);
        // The request to compact still waits for a send, and one send settles it.
        const sent = await send(id, "hail");
        expect(sent.section).toMatchObject({ action: "rebuild", reason: "compact", patches: 0 });
        expect((await send(id, "rain")).section).toMatchObject({ action: "append", patches: 1 });
    });

    it("adds no second update after a failed, stopped or aborted reply", async () => {
        const id = await seed();
        await send(id, "rain");
        const expected = [base("Cloud"), update(1, "[Lore (2)]\nHail")];
        const { committed } = await commits(async () => {
            providerState.mode = { status: 500, chunks: [], delayMs: 0 };
            expect((await job("send", id, { input: "hail" })).terminal).toMatchObject({ type: "error" });
            expect(sectionIn(bodies.at(-1).messages)).toEqual(expected);
            await patchProviders({ inlayErrorResponse: true });
            expect((await job("send", id, { input: "hail" })).terminal).toMatchObject({ type: "done", stopped: true });
            await patchProviders({ inlayErrorResponse: false });
            const arrived = deferred<void>();
            const release = deferred<void>();
            const resume = cleanupOnce(() => release.resolve());
            const accepted = deferred<string>();
            providerState.mode = { chunks: ["Late reply."], delayMs: 0 };
            providerState.onRequest = async () => {
                arrived.resolve();
                await release.promise;
            };
            const onEvent = (event: any) => event.type === "accepted" && accepted.resolve(event.jobId);
            const pending = job("send", id, { input: "hail" }, { onEvent });
            try {
                const [jobId] = await Promise.all([accepted.promise, arrived.promise]);
                expect(server.context.generationJobs.abort(jobId, "tab")).toBe(true);
            } finally {
                resume();
            }
            expect((await pending).terminal).toMatchObject({ type: "error", reason: "aborted" });
            providerState.onRequest = null;
            providerState.mode = { chunks: ["Reply."], delayMs: 0 };
        });
        expect(committed).toBe(false);
        const { result, committed: sent } = await commits(() => send(id, "hail"));
        expect(sent).toBe(true);
        expect(sectionIn(result.messages)).toEqual(expected);
        expect(result.section).toMatchObject({ action: "append", patches: 1 });

        // Another answer to the same message sends the same section, and adds nothing to it.
        const reroll = await send(id, "", result.id);
        expect(reroll.messages).toEqual(result.messages);
        expect(reroll.section).toMatchObject({ action: "reuse", patches: 1 });
    });

    it("keeps chats, branches, greetings and models apart", async () => {
        const a = await seed();
        await send(a, "rain");
        await send(a, "hail");
        const b = await seed();
        const other = await send(b, "ice");
        expect(sectionIn(other.messages)).toEqual([base("Frost")]);
        expect(sectionIn((await send(a, "ice")).messages)).toHaveLength(3);

        // A branch holds the same messages under another id: it continues no section of the chat it left.
        const branch = await seed({ message: current(a).message });
        const branched = await send(branch, "hail");
        expect(branched.section).toMatchObject({ action: "compose", reason: "initial" });
        expect(sectionIn(branched.messages)).toEqual([base("Hail")]);

        change(a, { op: "meta", set: { fmIndex: 0 } });
        const greeted = await send(a, "hail");
        expect(greeted.section).toMatchObject({ action: "compose", reason: "initial" });
        change(a, { op: "meta", set: { fmIndex: -1 } });
        await setConnection({ customProxyRequestModel: "alternative" });
        expect((await send(a, "hail")).section).toMatchObject({ action: "compose", reason: "initial" });
        await setConnection();
        expect((await send(a, "hail")).section).toMatchObject({ action: "reuse", patches: 2 });
    });

    it("forgets a replaced chat, and all of them once a backup is restored", async () => {
        const [a, b] = [await seed(), await seed()];
        for (const id of [a, b]) {
            await send(id, "rain");
            await send(id, "hail");
        }
        change(a, { op: "replace", chat: { ...current(a), message: [] } });
        expect(sectionIn((await send(a, "ice")).messages)).toEqual([base("Frost")]);
        expect(sectionIn((await send(b, "ice")).messages)).toHaveLength(3);
        runnerFeed.publish({ type: "epoch", epoch: runnerStore.epoch() });
        expect(sections.size()).toBe(0);
        const restored = await send(b, "rain");
        expect(restored.section).toMatchObject({ action: "compose", reason: "initial" });
        expect(sectionIn(restored.messages)).toEqual([base("Cloud")]);
    });

    it("continues no section from before a reply that was sent without one", async () => {
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        const settings = (await single("presets")).data.find((preset: any) => preset.id === presetId).promptSettings;
        await patchPreset("presets", presetId, { promptSettings: { ...settings, loreCacheMode: "off" } });
        try {
            const without = await send(id, "rain");
            expect(sectionIn(without.messages)).toEqual([]);
            expect(sections.size()).toBe(0);
        } finally {
            await patchPreset("presets", presetId, { promptSettings: settings });
        }
        expect((await send(id, "hail")).section).toMatchObject({ action: "compose", reason: "initial" });
    });

    it("commits nothing when the chat was replaced while its reply was on the way", async () => {
        const id = await seed();
        await send(id, "rain");
        providerState.onRequest = async () => {
            change(id, { op: "replace", chat: { ...current(id) } });
        };
        const { committed } = await commits(() => job("send", id, { input: "hail" }));
        providerState.onRequest = null;
        expect(bodies).toHaveLength(2);
        expect(committed).toBe(false);
        expect((await send(id, "ice")).section).toMatchObject({ action: "compose", reason: "initial" });
    });
});
