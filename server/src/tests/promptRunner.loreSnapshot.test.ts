// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { loreBook } from "../../../shared/database.ts";
import type { GenerationPreviewResult } from "../../../shared/jobs.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import * as lorePlacement from "../prompt/lorePlacement.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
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
    trig,
} from "./promptRunnerHarness.ts";

// Capture the real store created during the shared server's beforeAll.
const created = vi.spyOn(lorePlacement, "createLoreSnapshotStore");
let snapshots: lorePlacement.LoreSnapshotStore;
const start = Date.UTC(2026, 0, 1);
beforeAll(async () => {
    snapshots = created.mock.results[0].value;
    created.mockRestore();
    await patchPreset("presets", presetId, {
        promptSettings: { trimStartNewChat: true, sendName: false, loreCacheMode: "snapshot" },
        promptTemplate: [
            { type: "lorebook" },
            { type: "memory" },
            { type: "chat", rangeStart: 0, rangeEnd: -1 },
            { type: "dynamic" },
            { type: "chat", rangeStart: -1, rangeEnd: "end" },
        ],
        regex: [],
    });
});

beforeEach(async () => {
    snapshots.clear();
    bodies.length = 0;
    vi.useFakeTimers({ now: start, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    await patchPreset("modelProfiles", profileId, { customProxyRequestModel: "m", assumedCacheMinutes: 2 });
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

function lore(content: string, key = ""): loreBook {
    return {
        comment: content,
        key,
        secondkey: "",
        mode: "normal",
        selective: false,
        alwaysActive: !key,
        content,
        insertorder: 100,
    };
}

function seed(
    globalLore = [lore("Chime", "bell"), lore("Cloud", "rain")],
    chat: Record<string, unknown> = {},
    triggerscript: unknown[] = [],
) {
    return seedCharacter({
        name: "Ada",
        messages: [{ role: "user", chatId: "u", data: "bell" }],
        chat,
        triggerscript,
        extra: { globalLore, loreSettings: { scanDepth: 1, tokenBudget: 500 }, alternateGreetings: ["Hello again."] },
    });
}

const scope = (chaId: string) => ({
    chaId,
    chatId: "k",
    epoch: runnerStore.epoch(),
    modelKey: "custom-m",
    fmIndex: -1,
});
const current = (characterId: string) => runnerStore.readRefs([], { chats: [{ characterId, id: "k" }] }).chats[0].data!;
function change(characterId: string, op: ChatOp) {
    runnerStore.applyChanges({
        chats: [{ characterId, chatId: "k", baseRevision: runnerStore.chatRevision(characterId, "k")!, ops: [op] }],
    });
}

async function send(chaId: string, input = "", rerollMessageId?: string) {
    const { terminal } = rerollMessageId
        ? await job("reroll", chaId, { rerollMessageId })
        : await job("send", chaId, { input });
    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", messageId: expect.any(String) });
    const reply = current(chaId).message.at(-1)!;
    const cache = reply.generationInfo?.context?.lore.cache;
    expect(cache?.mode).toBe("snapshot");
    return { cache: cache!, id: reply.chatId!, messages: bodies.at(-1).messages as OpenAIChat[] };
}

describe("runner lore snapshots", () => {
    it("renews the request time on reuse and reroll and expires at the connection lifetime", async () => {
        const id = await seed();
        const key = scope(id);
        providerState.onRequest = async () => {
            vi.setSystemTime(start + 75_000);
        };
        const first = await send(id);
        providerState.onRequest = null;
        expect(first.cache.reason).toBe("initial");
        expect(first.messages[0]).toMatchObject({ role: "system", content: "Chime" });
        expect(snapshots.get(key)?.committedAt).toBe(start);
        vi.setSystemTime(start + 90_000);
        const second = await send(id, "rain");
        expect(second.cache).not.toHaveProperty("reason");
        expect(second.messages[0]).toStrictEqual(first.messages[0]);
        expect(second.messages.slice(-2)).toMatchObject([
            { role: "system", content: "<Active Lorebook Entries>\n[Lore]\nCloud\n</Active Lorebook Entries>" },
            { role: "user", content: "rain" },
        ]);
        const saved = snapshots.get(key);
        expect(saved).toStrictEqual({
            committedAt: start + 90_000,
            prefix: expect.any(String),
            cardHash: expect.any(String),
            slots: [{ entry: expect.any(String), text: expect.any(String), tokens: expect.any(Number) }],
            tail: [expect.any(String)],
        });
        expect(JSON.stringify(saved)).not.toMatch(/Chime|Cloud|bell|rain/);

        // Beyond the first request's lifetime, still within the second one's.
        vi.setSystemTime(start + 150_000);
        const reroll = await send(id, "", second.id);
        expect(reroll.cache).not.toHaveProperty("reason");
        expect(JSON.stringify(reroll.messages)).toBe(JSON.stringify(second.messages));
        expect(snapshots.get(key)?.committedAt).toBe(start + 150_000);

        vi.setSystemTime(start + 270_001);
        const expired = await send(id, "rain");
        expect(expired.cache.reason).toBe("expired");
        expect(expired.messages[0]).toMatchObject({ role: "system", content: "Cloud" });
        expect(expired.cache.tail).toBe(0);
    });

    it("shows retained lore in both previews and OOC with Structured Memory without committing", async () => {
        const id = await seed(undefined, {
            memoryEnabled: true,
            memoryMode: "structuredMemory",
            oocLog: {
                q: { id: "q", segment: "discussion", anchorMessageId: "u", question: "Look outside.", time: 1000 },
            },
        });
        const page = memoryRecords(["map"], "Harbor map").pages[0];
        page.contextMode = "always";
        page.sections[0].heading = "overview";
        page.sections[0].body = "The quay faces east.";
        writeMemory(runnerStore, id, "k", { pages: [page] });
        const first = await send(id);
        expect(first.messages.map((m) => m.content).join(" ")).toContain("Harbor map");
        const key = scope(id);
        const saved = structuredClone(snapshots.get(key));
        expect(saved?.committedAt).toBe(start);
        vi.setSystemTime(start + 1000);
        for (const kind of ["preview", "previewPrompt", "ooc"] as const) {
            const { terminal } =
                kind === "ooc" ? await job("preview", id, { oocExchangeId: "q" }) : await job(kind, id);
            if (terminal?.type !== "done") throw new Error(JSON.stringify(terminal));
            let messages: OpenAIChat[];
            if (kind === "previewPrompt") {
                messages = JSON.parse(terminal.result as string).body.messages;
            } else {
                const preview = terminal.result as GenerationPreviewResult;
                if (kind === "ooc") expect(preview.ooc).toBe(true);
                expect(preview.context?.memory?.kind).toBe("structuredMemory");
                expect(preview.context?.lore.cache).not.toHaveProperty("reason");
                expect(preview.context?.lore.cache?.retained).toBe(first.cache.card);
                messages = preview.messages;
            }
            expect(messages[0], kind).toMatchObject({ role: "system", content: "Chime" });
            expect(messages.map((m) => m.content).join(" "), kind).toContain("Harbor map");
            expect(snapshots.get(key), kind).toStrictEqual(saved);
        }
        expect(bodies).toHaveLength(1);
    });

    it("keeps the last good snapshot through failed, stopped and aborted replies", async () => {
        const id = await seed();
        await send(id);
        const key = scope(id);
        const saved = structuredClone(snapshots.get(key));
        expect(saved?.committedAt).toBe(start);
        vi.setSystemTime(start + 1000);
        providerState.mode = { status: 500, chunks: [], delayMs: 0 };
        expect((await job("send", id, { input: "rain" })).terminal).toMatchObject({ type: "error" });
        expect(snapshots.get(key)).toStrictEqual(saved);
        await patchProviders({ inlayErrorResponse: true });
        expect((await job("send", id, { input: "rain" })).terminal).toMatchObject({ type: "done", stopped: true });
        expect(snapshots.get(key)).toStrictEqual(saved);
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
        const pending = job(
            "send",
            id,
            { input: "rain" },
            {
                onEvent(event) {
                    if (event.type === "accepted") accepted.resolve(event.jobId);
                },
            },
        );
        try {
            const request = await Promise.race([Promise.all([accepted.promise, arrived.promise]), pending]);
            if (!Array.isArray(request)) throw new Error(JSON.stringify(request.terminal));
            const [jobId] = request;
            expect(snapshots.get(key)).toStrictEqual(saved);
            expect(server.context.generationJobs.abort(jobId, "tab")).toBe(true);
        } finally {
            resume();
        }
        expect((await pending).terminal).toMatchObject({ type: "error", reason: "aborted" });
        expect(snapshots.get(key)).toStrictEqual(saved);
    });

    it("isolates greeting-specific lore and starts a separate card for a new model", async () => {
        const id = await seed([lore("@@is_greeting 0\nDawn"), lore("@@is_greeting 1\nDusk")]);
        const first = await send(id);
        expect(first.messages[0].content).toBe("Dawn");
        change(id, { op: "meta", set: { fmIndex: 0 } });
        const alternate = await send(id, "go");
        expect(alternate.cache.reason).toBe("initial");
        expect(alternate.messages[0].content).toBe("Dusk");
        expect(alternate.messages.map((m) => m.content).join(" ")).not.toContain("Dawn");

        change(id, { op: "meta", set: { fmIndex: -1 } });
        const back = await send(id, "go");
        expect(back.cache).not.toHaveProperty("reason");
        expect(back.messages[0].content).toBe("Dawn");
        expect(back.messages.map((m) => m.content).join(" ")).not.toContain("Dusk");
        await patchPreset("modelProfiles", profileId, { customProxyRequestModel: "alternative" });
        expect((await send(id, "go")).cache.reason).toBe("initial");
        expect(snapshots.size()).toBe(3);
    });

    it("invalidates only the replaced chat and clears all remaining snapshots on epoch change", async () => {
        const a = await seed();
        const b = await seed();
        await send(a);
        await send(b);
        expect(snapshots.size()).toBe(2);
        change(a, { op: "replace", chat: { ...current(a), message: [] } });
        expect(snapshots.get(scope(a))).toBeUndefined();
        expect(snapshots.get(scope(b))).toBeDefined();
        runnerFeed.publish({ type: "epoch", epoch: runnerStore.epoch() });
        expect(snapshots.size()).toBe(0);
    });

    it("moves a Lua rewrite to the tail once even when the script reorders chat lore", async () => {
        const counter = { ...lore("Count 1"), comment: "counter", insertorder: 1 };
        const stable = lore("Fixed");
        const code = `function onOutput(id)
            local n = tonumber(getChatVar(id, "n")) + 1
            setChatVar(id, "n", tostring(n))
            upsertLocalLoreBook(id, "counter", "Count " .. n, {alwaysActive = true, insertOrder = 1})
        end`;
        const id = await seed([], { localLore: [counter, stable], scriptstate: { $n: "1" } }, [
            trig("manual", [{ type: "triggerlua", code }]),
        ]);
        const first = await send(id);
        expect(first.messages[0].content).toBe("Count 1\n\nFixed");
        expect(current(id).localLore.map((entry) => entry.content)).toEqual(["Fixed", "Count 2"]);
        const second = await send(id, "go");
        expect(second.cache.reason).toBe("entryChanged");
        expect(second.messages[0].content).toBe("Fixed");
        expect(second.messages.at(-2)?.content).toBe(
            "<Active Lorebook Entries>\n[Lore]\nCount 2\n</Active Lorebook Entries>",
        );
        const third = await send(id, "go");
        expect(third.cache).not.toHaveProperty("reason");
        expect(third.messages[0]).toStrictEqual(second.messages[0]);
        expect(third.messages.at(-2)?.content).toBe(
            "<Active Lorebook Entries>\n[Lore]\nCount 3\n</Active Lorebook Entries>",
        );
    });

    it("rebuilds both snapshots together when the shared cache lifetime expires in either template order", async () => {
        for (const template of [
            [
                { type: "lorebook" as const },
                { type: "memory" as const },
                { type: "chat" as const, rangeStart: 0, rangeEnd: -1 },
                { type: "dynamic" as const },
                { type: "chat" as const, rangeStart: -1, rangeEnd: "end" as const },
            ],
            [
                { type: "memory" as const },
                { type: "lorebook" as const },
                { type: "chat" as const, rangeStart: 0, rangeEnd: -1 },
                { type: "dynamic" as const },
                { type: "chat" as const, rangeStart: -1, rangeEnd: "end" as const },
            ],
        ]) {
            snapshots.clear();
            await patchPreset("presets", presetId, { promptTemplate: template });
            const id = await seed([lore("Chime", "bell"), lore("Cloud", "rain")], {
                memoryEnabled: true,
                memoryMode: "structuredMemory",
            });
            const page = memoryRecords(["map"], "Harbor map").pages[0];
            page.contextMode = "always";
            page.sections[0].heading = "overview";
            page.sections[0].body = "The quay faces east.";
            writeMemory(runnerStore, id, "k", { pages: [page] });

            const first = await send(id);
            expect(first.cache.reason).toBe("initial");
            const firstReply = current(id).message.at(-1)!;
            expect(firstReply.generationInfo?.context?.memory?.placement?.action).toBe("initial");

            vi.setSystemTime(Date.now() + 120_001);
            const expired = await send(id, "rain");
            const expiredReply = current(id).message.at(-1)!;
            expect(expired.cache.reason).toBe("expired");
            expect(expiredReply.generationInfo?.context?.memory?.placement).toMatchObject({
                action: "rebuilt",
                reason: "ttl_expired",
            });
        }
    });
});
