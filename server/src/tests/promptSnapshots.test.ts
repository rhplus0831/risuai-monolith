// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { ModelProfile } from "../../../shared/database.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import { calculateGenerationCost } from "../../../shared/llm/pricing.ts";
import { normalizeModelProfile } from "../../../shared/presets.ts";
import {
    parseAnthropicUsage,
    parseGeminiUsageMetadata,
    parseOpenAIUsage,
    sumFigures,
} from "../../../shared/llm/usage.ts";
import {
    extractPromptSnapshotCachePlacement,
    PROMPT_SNAPSHOTS_CHAT_PATH,
    PROMPT_SNAPSHOTS_PATH,
    type ChatPromptSnapshotsResponse,
    type PromptSnapshotRecord,
    type PromptSnapshotSummary,
} from "../../../shared/promptSnapshots.ts";
import { createPromptSnapshots } from "../data/promptSnapshots.ts";
import { createRequestHistory } from "../data/requestHistory.ts";
import { createHistoryObserver } from "../llm/historyObserver.ts";
import { orderChatSnapshotItems, registerPromptSnapshotRoutes } from "../routes/promptSnapshots.ts";
import type { AppEnv } from "../types.ts";

const tempDirs: string[] = [];

function tempFile(name: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-prompt-snaps-"));
    tempDirs.push(dir);
    return path.join(dir, name);
}

afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe("server/src/data/promptSnapshots", () => {
    it("persists first wire body, usage, and cost, and enforces per-chat retention without evicting other chats", () => {
        const snapshots = createPromptSnapshots({
            filePath: tempFile("prompt-snapshots.sqlite"),
            perChatLimit: 2,
            maxBytes: 10 * 1024 * 1024,
        });
        expect(snapshots.available()).toBe(true);

        // Chat A receives 3 requests; perChatLimit=2 retains only the newest 2.
        for (const n of [1, 2, 3]) {
            const reqId = `req-a-${n}`;
            snapshots.begin({
                requestId: reqId,
                jobId: `job-${n}`,
                chaId: "char-1",
                chatId: "chat-a",
                messageId: `msg-a-${n}`,
                createdAt: 1_000 * n,
            });
            snapshots.describe(reqId, { modelId: "gemini-3.6-flash", provider: "GoogleCloud" });
            snapshots.setWireBody(
                reqId,
                JSON.stringify({ contents: [{ role: "user", parts: [{ text: `A${n}` }] }] }),
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent?key=SECRET",
            );
            // Subsequent exchange body must not overwrite the initial prompt snapshot.
            snapshots.setWireBody(
                reqId,
                JSON.stringify({ contents: [{ role: "user", parts: [{ text: "tool follow-up" }] }] }),
            );
            const usage = parseGeminiUsageMetadata({
                promptTokenCount: 2_000 * n,
                cachedContentTokenCount: 1_000 * (n - 1),
                candidatesTokenCount: 150,
            })!;
            snapshots.setUsage(reqId, usage, calculateGenerationCost("gemini-3.6-flash", usage) ?? null);
        }

        // Chat B receives 1 request and must remain untouched by Chat A's per-chat cap.
        snapshots.begin({
            requestId: "req-b-1",
            jobId: null,
            chaId: "char-1",
            chatId: "chat-b",
            messageId: "msg-b-1",
            createdAt: 5_000,
        });
        snapshots.setWireBody("req-b-1", JSON.stringify({ contents: [{ role: "user", parts: [{ text: "B1" }] }] }));

        const listA = snapshots.listByChat("char-1", "chat-a");
        expect(listA.map((s) => s.requestId)).toEqual(["req-a-2", "req-a-3"]);
        expect(listA[1].endpoint).toBe(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent",
        );
        expect(listA[1].usage?.cacheReadTokens).toBe(2_000);
        expect(listA[1].cost?.totalUsd).toBeGreaterThan(0);

        const recA3 = snapshots.get("req-a-3");
        expect(recA3?.wireBody).toContain('"A3"');
        expect(recA3?.wireBody).not.toContain("tool follow-up");

        const listB = snapshots.listByChat("char-1", "chat-b");
        expect(listB.map((s) => s.requestId)).toEqual(["req-b-1"]);

        snapshots.close();
    });

    it.each([
        { title: "300 ASCII characters", fill: (char: "a" | "b") => char.repeat(300) },
        { title: "100 Hangul characters", fill: (char: "a" | "b") => (char === "a" ? "가" : "나").repeat(100) },
    ])("retains, lists and deletes per chat under character and chat ids of $title", ({ fill }) => {
        const snapshots = createPromptSnapshots({
            filePath: tempFile("prompt-snapshots.sqlite"),
            perChatLimit: 2,
        });
        const chaId = fill("a");
        const chatId = fill("b");
        // Differs from `chatId` only in its last character, so a shortened id would mix the two chats.
        const siblingChatId = `${chatId.slice(0, -1)}x`;
        const begin = (requestId: string, chat: string, createdAt: number) =>
            snapshots.begin({ requestId, jobId: null, chaId, chatId: chat, messageId: null, createdAt });
        begin("req-sibling", siblingChatId, 500);
        begin("req-1", chatId, 1_000);
        begin("req-2", chatId, 2_000);
        begin("req-3", chatId, 3_000);

        expect(snapshots.listByChat(chaId, chatId).map((s) => s.requestId)).toEqual(["req-2", "req-3"]);
        expect(snapshots.get("req-1")).toBeNull();
        expect(snapshots.get("req-3")).toMatchObject({ chaId, chatId });

        expect(snapshots.deleteByChat(chaId, chatId)).toBe(2);
        expect(snapshots.get("req-3")).toBeNull();
        expect(snapshots.listByChat(chaId, siblingChatId).map((s) => s.requestId)).toEqual(["req-sibling"]);

        snapshots.close();
    });

    it("captures chat send wire body in promptSnapshots even while requestHistoryContent is false", () => {
        const history = createRequestHistory({
            file: tempFile("request-history.sqlite"),
            limit: () => 50,
        });
        const snapshots = createPromptSnapshots({
            filePath: tempFile("prompt-snapshots.sqlite"),
        });

        const observer = createHistoryObserver(history, {
            content: () => false,
            promptSnapshots: snapshots,
        });

        const sink = observer.begin({
            requestId: "req-send-1",
            jobId: "job-1",
            source: "send",
            mode: "model",
            chatRef: { chaId: "char-1", chatId: "chat-1" },
            messageId: "msg-1",
            startedAt: 10_000,
        });
        // Needs first exchange body for promptSnapshots, then switches to summary mode.
        expect(sink?.full?.()).toBe(false);
        observer.describe?.("req-send-1", {
            modelId: "gemini-3.6-flash",
            profileId: null,
            profileName: null,
            provider: "GoogleCloud",
        });
        observer.prompt?.("req-send-1", '[{"role":"user","content":"should stay out of request-history"}]');
        observer.exchange?.(
            "req-send-1",
            {
                url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent",
                header: "{}",
                body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Hello Gemini" }] }] }),
                response: "data: {}",
                success: true,
                status: 200,
                date: new Date(10_000).toISOString(),
            },
            { requestBytes: 120, responseBytes: 40 },
        );
        expect(sink?.full?.()).toBe(true);
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 4_000,
            cachedContentTokenCount: 3_000,
            candidatesTokenCount: 250,
        })!;
        observer.usage?.("req-send-1", usage, calculateGenerationCost("gemini-3.6-flash", usage) ?? null);
        observer.finish("req-send-1", { status: "success", completedAt: 11_000 });

        // request-history.sqlite stayed strictly content-free.
        const histRow = history.get("req-send-1");
        expect(histRow?.content).toBe(false);
        expect(histRow?.prompt).toBeNull();
        expect(histRow?.exchanges).toBeNull();

        // prompt-snapshots.sqlite captured the wire body, usage, and cost.
        const snap = snapshots.get("req-send-1");
        expect(snap?.wireBody).toContain("Hello Gemini");
        expect(snap?.usage?.cacheReadTokens).toBe(3_000);
        expect(snap?.cost?.totalUsd).toBeGreaterThan(0);

        history.close();
        snapshots.close();
    });

    it("merges stored snapshots with live chat messages and computes accurate full-chat totals via HTTP routes", async () => {
        const snapshots = createPromptSnapshots({
            filePath: tempFile("prompt-snapshots.sqlite"),
        });

        const usage1 = parseGeminiUsageMetadata({
            promptTokenCount: 5_000,
            cachedContentTokenCount: 0,
            candidatesTokenCount: 200,
        })!;
        const cost1 = calculateGenerationCost("gemini-3.6-flash", usage1)!;

        const usage2 = parseGeminiUsageMetadata({
            promptTokenCount: 6_000,
            cachedContentTokenCount: 4_800,
            candidatesTokenCount: 300,
            thoughtsTokenCount: 400,
        })!;
        const cost2 = calculateGenerationCost("gemini-3.6-flash", usage2)!;

        // Only turn 2 has a wire snapshot (turn 1 was pruned from SQLite but still lives on the chat message).
        snapshots.begin({
            requestId: "req-turn-2",
            jobId: "job-2",
            chaId: "char-1",
            chatId: "chat-1",
            messageId: "m-2",
            createdAt: 20_000,
        });
        snapshots.describe("req-turn-2", { modelId: "gemini-3.6-flash", provider: "GoogleCloud" });
        snapshots.setWireBody(
            "req-turn-2",
            JSON.stringify({ contents: [{ role: "user", parts: [{ text: "turn 2" }] }] }),
        );
        snapshots.setUsage("req-turn-2", usage2, cost2);

        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [
                { role: "user", chatId: "u-1", data: "Hi" },
                {
                    role: "char",
                    chatId: "m-1",
                    data: "First reply",
                    time: 10_000,
                    generationInfo: { model: "gemini-3.6-flash", requestId: "req-turn-1", usage: usage1, cost: cost1 },
                },
                { role: "user", chatId: "u-2", data: "Next" },
                {
                    role: "char",
                    chatId: "m-2",
                    data: "Second reply",
                    time: 20_000,
                    generationInfo: { model: "gemini-3.6-flash", requestId: "req-turn-2", usage: usage2, cost: cost2 },
                },
            ],
        };

        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: {
                readChatSource: () => ({ data: fakeChat }),
            } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });

        const listRes = await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`);
        expect(listRes.status).toBe(200);
        const body = (await listRes.json()) as ChatPromptSnapshotsResponse;
        expect(body.items).toHaveLength(2);
        expect(body.items[0]).toMatchObject({ messageId: "m-1", messageIndex: 1, hasWireBody: false });
        expect(body.items[1]).toMatchObject({ messageId: "m-2", messageIndex: 3, hasWireBody: true });
        expect(body.totals.turns).toBe(2);
        expect(body.totals.turnsWithSnapshot).toBe(1);
        expect(body.totals.inputTokens).toBe(11_000);
        expect(body.totals.cacheReadTokens).toBe(4_800);
        expect(body.totals.reasoningTokens).toBe(400);
        expect(body.totals.totalUsd).toBeCloseTo(cost1.totalUsd + cost2.totalUsd, 6);

        const recRes = await app.request(`${PROMPT_SNAPSHOTS_PATH}/req-turn-2`);
        expect(recRes.status).toBe(200);
        const recBody = (await recRes.json()) as PromptSnapshotRecord;
        expect(recBody.wireBody).toContain("turn 2");

        const delRes = await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`, { method: "DELETE" });
        expect(delRes.status).toBe(204);
        expect(snapshots.get("req-turn-2")).toBeNull();

        snapshots.close();
    });

    it("shows each request's own figures in its row while the totals count a continued reply once", async () => {
        const snapshots = createPromptSnapshots({ filePath: tempFile("prompt-snapshots.sqlite") });
        const request = (requestId: string, promptTokens: number, cost: number) => {
            const usage = parseOpenAIUsage({ prompt_tokens: promptTokens, completion_tokens: 100, cost })!;
            const paid = { usage, cost: calculateGenerationCost("custom-m", usage)! };
            const place = { jobId: null, chaId: "char-1", chatId: "chat-1", messageId: "m-1" };
            snapshots.begin({ requestId, ...place, createdAt: promptTokens });
            snapshots.setUsage(requestId, paid.usage, paid.cost);
            return paid;
        };
        const held = sumFigures([request("req-first", 1_000, 0.01), request("req-continue", 2_000, 0.02)]);
        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [
                {
                    role: "char",
                    chatId: "m-1",
                    data: "Reply and its continuation",
                    generationInfo: { model: "custom-m", requestId: "req-continue", ...held },
                },
            ],
        };
        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: { readChatSource: () => ({ data: fakeChat }) } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });
        const body = (await (
            await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`)
        ).json()) as ChatPromptSnapshotsResponse;
        expect(body.items.map((item) => [item.requestId, item.usage?.inputTokens, item.cost?.totalUsd])).toEqual([
            ["req-first", 1_000, 0.01],
            ["req-continue", 2_000, 0.02],
        ]);
        expect(body.totals).toMatchObject({ turns: 1, turnsWithUsage: 1, inputTokens: 3_000, totalUsd: 0.03 });
        snapshots.close();
    });

    it("shows each request's own figures when the reply names none of them", async () => {
        const snapshots = createPromptSnapshots({ filePath: tempFile("prompt-snapshots.sqlite") });
        const usage = parseOpenAIUsage({ prompt_tokens: 1_000, completion_tokens: 100, cost: 0.01 })!;
        const paid = { usage, cost: calculateGenerationCost("custom-m", usage)! };
        for (const [createdAt, requestId] of ["req-refused", "req-without-usage"].entries()) {
            snapshots.begin({ requestId, jobId: null, chaId: "char-1", chatId: "chat-1", messageId: "m-1", createdAt });
        }
        snapshots.setUsage("req-refused", paid.usage, paid.cost);
        const message = [
            { role: "char", chatId: "m-1", data: "Refused", generationInfo: { model: "custom-m", ...paid } },
        ];
        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: { readChatSource: () => ({ data: { id: "chat-1", name: "Chat 1", message } }) } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });
        const body = (await (
            await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`)
        ).json()) as ChatPromptSnapshotsResponse;
        expect(body.items.map((item) => [item.requestId, item.usage?.inputTokens, item.cost?.totalUsd])).toEqual([
            ["req-refused", 1_000, 0.01],
            ["req-without-usage", undefined, undefined],
        ]);
        expect(body.totals).toMatchObject({ turns: 1, inputTokens: 1_000, totalUsd: 0.01 });
        snapshots.close();
    });

    it("counts the other versions of a reply and what was discarded for it in the totals, each request once", async () => {
        const snapshots = createPromptSnapshots({ filePath: tempFile("prompt-snapshots.sqlite") });
        const paid = (tokens: number, cost?: number) => {
            const usage = parseOpenAIUsage({ prompt_tokens: tokens, completion_tokens: 0, cost })!;
            return { usage, ...(cost === undefined ? {} : { cost: calculateGenerationCost("custom-m", usage)! }) };
        };
        const request = (requestId: string, messageId: string, { usage, cost }: ReturnType<typeof paid>) => {
            snapshots.begin({ requestId, jobId: null, chaId: "char-1", chatId: "chat-1", messageId, createdAt: 1 });
            snapshots.setUsage(requestId, usage, cost ?? null);
        };
        request("req-shown", "m-1", paid(1, 0.5));
        request("req-other", "m-2", paid(20, 2));
        request("req-failed", "m-3", paid(300, 4));
        const uncosted = paid(400_000);
        const listed = calculateGenerationCost("gemini-3.6-flash", uncosted.usage)!;
        const text = (id: string) => ({ role: "char", chatId: id, data: id });
        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [
                {
                    ...text("m-1"),
                    generationInfo: { model: "custom-m", requestId: "req-shown", ...paid(1, 0.5) },
                    candidates: [
                        // Its snapshot is gone.
                        {
                            id: "old",
                            data: "Old",
                            generationInfo: { model: "custom-m", requestId: "req-old", ...paid(2, 1) },
                        },
                        // The slot of the shown version is refreshed only when another one is chosen.
                        {
                            id: "shown",
                            data: "Shown",
                            generationInfo: { model: "custom-m", requestId: "req-shown", ...paid(7, 7) },
                        },
                    ],
                    selected: 1,
                    discarded: paid(10, 0.25),
                },
                // The shown reply names no request, and the message's newest one belongs to the other version.
                {
                    ...text("m-2"),
                    generationInfo: { model: "custom-m" },
                    candidates: [
                        { id: "shown", data: "Shown" },
                        {
                            id: "other",
                            data: "Other",
                            generationInfo: { model: "custom-m", requestId: "req-other", ...paid(20, 2) },
                        },
                    ],
                },
                // Here it belongs to a reroll that failed.
                { ...text("m-3"), generationInfo: { model: "custom-m" }, discarded: paid(300, 4) },
                // A reply from elsewhere, with a version whose price was not known yet.
                {
                    ...text("m-4"),
                    candidates: [
                        { id: "shown", data: "Shown" },
                        { id: "priced", data: "Priced", generationInfo: { model: "gemini-3.6-flash", ...uncosted } },
                    ],
                },
                // A typed message that was continued.
                {
                    ...text("u-5"),
                    role: "user",
                    generationInfo: { model: "custom-m", requestId: "req-typed", ...paid(4_000, 8) },
                },
                { ...text("u-6"), role: "user" },
            ],
        };
        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: { readChatSource: () => ({ data: fakeChat }) } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });
        const body = (await (
            await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`)
        ).json()) as ChatPromptSnapshotsResponse;
        expect(listed.totalUsd).toBeGreaterThan(0);
        expect(body.totals).toMatchObject({ turns: 5, turnsWithUsage: 5, inputTokens: 404_333 });
        expect(body.totals.totalUsd).toBeCloseTo(15.75 + listed.totalUsd, 9);
        // The rows stay one request each.
        expect(body.items.map((item) => [item.requestId, item.usage?.inputTokens]).sort()).toEqual([
            ["req-failed", 300],
            ["req-other", 20],
            ["req-shown", 1],
            ["req-typed", 4_000],
        ]);
        snapshots.close();
    });

    it("reverse-matches uncosted reverse_proxy rows against Custom API connections, preserves stored costs, and leaves ambiguous orphans uncosted", async () => {
        const snapshots = createPromptSnapshots({ filePath: tempFile("prompt-snapshots.sqlite") });
        const usage = parseOpenAIUsage({ prompt_tokens: 2_000, completion_tokens: 500 })!;
        // 2,000 input tokens at $3 and 500 output tokens at $15 per 1M tokens.
        const costA = {
            totalUsd: 0.0135,
            inputUsd: 0.006,
            cacheReadUsd: 0,
            outputUsd: 0.0075,
            pricingSource: "custom",
        };
        // 2,000 input tokens at $1 and 500 output tokens at $4 per 1M tokens.
        const costGoogle = {
            totalUsd: 0.004,
            inputUsd: 0.002,
            cacheReadUsd: 0,
            outputUsd: 0.002,
            pricingSource: "custom",
        };
        const storedCost = {
            totalUsd: 0.5,
            inputUsd: 0.2,
            cacheReadUsd: 0,
            outputUsd: 0.3,
            pricingSource: "custom" as const,
        };
        const snapshot = (
            requestId: string,
            messageId: string,
            createdAt: number,
            opts: { provider: string; endpoint: string; cost?: typeof storedCost | null },
        ) => {
            snapshots.begin({ requestId, jobId: null, chaId: "char-1", chatId: "chat-1", messageId, createdAt });
            snapshots.describe(requestId, {
                modelId: "reverse_proxy",
                provider: opts.provider,
                endpoint: opts.endpoint,
            });
            snapshots.setUsage(requestId, usage, opts.cost ?? null);
        };

        // Linked snapshot + live message sharing URL/format with another connection: disambiguated by `custom-model-a`.
        snapshot("req-linked-a", "m-linked-a", 10_000, {
            provider: "OpenAICompatible",
            endpoint: "https://shared.proxy.test/v1/chat/completions?foo=1",
        });
        // Orphan snapshot on the shared URL/format: two connections have different rates -> must stay null.
        snapshot("req-orphan-ambiguous", "m-removed-shared", 15_000, {
            provider: "OpenAICompatible",
            endpoint: "https://shared.proxy.test/v1/chat/completions",
        });
        // Orphan snapshot on a unique URL/format -> priced unambiguously.
        snapshot("req-orphan-unique", "m-removed-unique", 25_000, {
            provider: "Anthropic",
            endpoint: "https://unique.proxy.test/v1/messages",
        });
        // Orphan Google Cloud snapshot sharing base URL -> disambiguated by `models/<id>:streamGenerateContent`.
        snapshot("req-orphan-google", "m-removed-google", 28_000, {
            provider: "GoogleCloud",
            endpoint: "https://gemini.proxy.test/v1beta/models/g-alpha:streamGenerateContent?alt=sse&key=secret",
        });
        // Stored cost is preserved as generated.
        snapshot("req-stored", "m-stored", 40_000, {
            provider: "OpenAICompatible",
            endpoint: "https://shared.proxy.test/v1/chat/completions",
            cost: storedCost,
        });

        const reply = (chatId: string, time: number, generationInfo: Record<string, unknown>) => ({
            role: "char",
            chatId,
            data: chatId,
            time,
            generationInfo,
        });
        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [
                reply("m-linked-a", 10_000, { model: "custom-model-a", requestId: "req-linked-a" }),
                // Live message only (pruned snapshot): matches `model-a` connection.
                reply("m-pruned-a", 20_000, { model: "custom-model-a", requestId: "req-pruned-a", usage }),
                // Live message only with catalog-looking name and no priced connection: must stay null.
                reply("m-unpriced-catalog", 30_000, {
                    model: "custom-claude-sonnet-4",
                    requestId: "req-unpriced-catalog",
                    usage,
                }),
                reply("m-stored", 40_000, { model: "custom-model-a", requestId: "req-stored" }),
            ],
        };

        const profiles: ModelProfile[] = [
            normalizeModelProfile({
                id: "proxy-a",
                name: "Proxy A",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://shared.proxy.test/v1/chat/completions?bar=2",
                customProxyRequestModel: "model-a",
                customAPIFormat: LLMFormat.OpenAICompatible,
                inputPricePerMillion: 3,
                outputPricePerMillion: 15,
            }),
            normalizeModelProfile({
                id: "proxy-b",
                name: "Proxy B",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://shared.proxy.test/v1/chat/completions",
                customProxyRequestModel: "model-b",
                customAPIFormat: LLMFormat.OpenAICompatible,
                inputPricePerMillion: 9,
                outputPricePerMillion: 27,
            }),
            normalizeModelProfile({
                id: "proxy-unique",
                name: "Proxy Unique",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://unique.proxy.test/v1/messages",
                customProxyRequestModel: "claude-custom",
                customAPIFormat: LLMFormat.Anthropic,
                inputPricePerMillion: 3,
                outputPricePerMillion: 15,
            }),
            normalizeModelProfile({
                id: "proxy-google-a",
                name: "Google Alpha",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://gemini.proxy.test/v1beta",
                customProxyRequestModel: "g-alpha",
                customAPIFormat: LLMFormat.GoogleCloud,
                inputPricePerMillion: 1,
                outputPricePerMillion: 4,
            }),
            normalizeModelProfile({
                id: "proxy-google-b",
                name: "Google Beta",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://gemini.proxy.test/v1beta/",
                customProxyRequestModel: "g-beta",
                customAPIFormat: LLMFormat.GoogleCloud,
                inputPricePerMillion: 6,
                outputPricePerMillion: 24,
            }),
            normalizeModelProfile({
                id: "proxy-unpriced",
                name: "Unpriced",
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://unpriced.proxy.test/v1/chat/completions",
                customProxyRequestModel: "claude-sonnet-4",
                customAPIFormat: LLMFormat.OpenAICompatible,
                inputPricePerMillion: 3,
            }),
        ];
        const list = async (modelProfiles: () => readonly ModelProfile[] | null) => {
            const app = new Hono<AppEnv>();
            registerPromptSnapshotRoutes(app, {
                snapshots,
                store: { readChatSource: () => ({ data: fakeChat }) } as never,
                modelProfiles,
                auth: { checkAuth: async () => null } as never,
                limiter: async (_c, next) => next(),
                shuttingDown: () => false,
            });
            const res = await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`);
            expect(res.status).toBe(200);
            const body = (await res.json()) as ChatPromptSnapshotsResponse;
            return { body, costs: Object.fromEntries(body.items.map((item) => [item.requestId, item.cost])) };
        };

        const { body, costs } = await list(() => profiles);
        expect(costs).toEqual({
            "req-linked-a": costA,
            "req-orphan-ambiguous": null,
            "req-pruned-a": costA,
            "req-orphan-unique": costA,
            "req-orphan-google": costGoogle,
            "req-unpriced-catalog": null,
            "req-stored": storedCost,
        });
        // Totals count live replies only (`m-linked-a`, `m-pruned-a`, `m-stored`).
        expect(body.totals.totalUsd).toBeCloseTo(2 * costA.totalUsd + storedCost.totalUsd, 9);

        // Without readable modelProfiles, uncosted reverse_proxy rows stay null while stored costs remain.
        const unreadable = await list(() => {
            throw new Error("unreadable record");
        });
        const none = await list(() => null);
        for (const { costs: other } of [unreadable, none]) {
            expect(other).toEqual({
                "req-linked-a": null,
                "req-orphan-ambiguous": null,
                "req-pruned-a": null,
                "req-orphan-unique": null,
                "req-orphan-google": null,
                "req-unpriced-catalog": null,
                "req-stored": storedCost,
            });
        }
        snapshots.close();
    });

    it("places snapshots of removed turns by time among live replies whose times run against the transcript", async () => {
        const snapshots = createPromptSnapshots({ filePath: tempFile("prompt-snapshots.sqlite") });
        for (const [requestId, createdAt] of [
            ["req-removed-20", 20_000],
            ["req-removed-35", 35_000],
        ] as const) {
            snapshots.begin({
                requestId,
                jobId: null,
                chaId: "char-1",
                chatId: "chat-1",
                messageId: `m-${requestId}`,
                createdAt,
            });
        }
        const reply = (requestId: string, time?: number) => ({
            role: "char",
            chatId: `m-${requestId}`,
            data: requestId,
            time,
            generationInfo: { model: "gemini-3.6-flash", requestId },
        });
        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [reply("req-live-30", 30_000), reply("req-live-no-time"), reply("req-live-40", 40_000)],
        };

        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: { readChatSource: () => ({ data: fakeChat }) } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });

        const res = await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as ChatPromptSnapshotsResponse;
        // The reply without a time follows the 30 s reply, so it counts as 30 s for placement only.
        expect(body.items.map((item) => [item.requestId, item.messageIndex, item.createdAt])).toEqual([
            ["req-removed-20", null, 20_000],
            ["req-live-30", 0, 30_000],
            ["req-live-no-time", 1, 0],
            ["req-removed-35", null, 35_000],
            ["req-live-40", 2, 40_000],
        ]);

        snapshots.close();
    });

    it("orders the same snapshot rows identically from every input order", () => {
        const row = (requestId: string, messageIndex: number | null, createdAt: number): PromptSnapshotSummary => ({
            id: requestId,
            requestId,
            jobId: null,
            chaId: "char-1",
            chatId: "chat-1",
            messageId: null,
            messageIndex,
            replyPreview: null,
            modelId: null,
            provider: null,
            endpoint: null,
            createdAt,
            usage: null,
            cost: null,
            hasWireBody: false,
            wireBodyBytes: 0,
            truncated: false,
        });
        const permutations = <T>(values: T[]): T[][] =>
            values.length <= 1
                ? [values]
                : values.flatMap((value, i) =>
                      permutations([...values.slice(0, i), ...values.slice(i + 1)]).map((rest) => [value, ...rest]),
                  );
        const expected = [
            row("y-removed", null, 20),
            row("m-live", 1, 30),
            // Both rows of message 3 are placed at 30, the latest time up to their message.
            row("z-live-no-time", 3, 0),
            row("a-live-reroll", 3, 10),
            // At an equal time the live rows come first, then `requestId` decides.
            row("c-removed-1", null, 30),
            row("c-removed-2", null, 30),
            row("b-live", 5, 40),
        ];

        const orders = new Set(
            permutations(expected).map((items) =>
                orderChatSnapshotItems(items)
                    .map((item) => item.requestId)
                    .join(" "),
            ),
        );
        expect([...orders]).toEqual(["y-removed m-live z-live-no-time a-live-reroll c-removed-1 c-removed-2 b-live"]);
    });

    it("counts cache figures only from replies that reported a cache read count, and keeps the mark when stored", async () => {
        const snapshots = createPromptSnapshots({ filePath: tempFile("prompt-snapshots-cache-report.sqlite") });
        const uncounted = parseOpenAIUsage({ prompt_tokens: 2_000, completion_tokens: 100 })!;
        const counted = parseOpenAIUsage({
            prompt_tokens: 4_000,
            completion_tokens: 100,
            prompt_tokens_details: { cached_tokens: 1_000 },
        })!;
        // A cache write the provider counted, without a read count.
        const written = parseAnthropicUsage({
            input_tokens: 100,
            cache_creation_input_tokens: 900,
            output_tokens: 100,
        })!;
        snapshots.begin({
            requestId: "req-uncounted",
            jobId: "job-u",
            chaId: "char-1",
            chatId: "chat-1",
            messageId: "m-uncounted",
            createdAt: 1,
        });
        snapshots.setUsage("req-uncounted", uncounted, null);
        expect(snapshots.get("req-uncounted")?.usage).toEqual(uncounted);

        const reply = (id: string, usage?: object) => ({
            role: "char",
            chatId: `m-${id}`,
            data: id,
            generationInfo: { model: "gpt-x", requestId: `req-${id}`, ...(usage ? { usage } : {}) },
        });
        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [
                reply("written", written),
                reply("uncounted", uncounted),
                reply("counted", counted),
                { ...reply("none"), generationInfo: { model: "gpt-x" } },
            ],
        };
        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: { readChatSource: () => ({ data: fakeChat }) } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });
        const body = (await (
            await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`)
        ).json()) as ChatPromptSnapshotsResponse;
        expect(body.totals).toMatchObject({
            turns: 4,
            turnsWithUsage: 3,
            turnsWithCacheReport: 1,
            inputTokens: 7_000,
            cacheReadTokens: 1_000,
            // Writes count whether or not the reads were.
            cacheWriteTokens: 900,
            // Over the reply that reported, not over every input.
            avgCacheHitRate: 0.25,
        });
        expect(body.items.find((item) => item.requestId === "req-uncounted")?.usage).toMatchObject({
            cacheReadReported: false,
        });
        snapshots.close();
    });

    it("projects dynamic-slot cache preservation from live messages and reroll candidates without misattribution", async () => {
        const baseReport = (overrides: Partial<ContextReport> = {}): ContextReport => ({
            v: 1,
            maxContext: 32_000,
            maxResponse: 1_000,
            input: 4_000,
            sections: [{ kind: "history", tokens: 4_000 }],
            adjustment: 0,
            attributionExact: true,
            history: { total: 4, kept: 4, totalUser: 2, keptUser: 2, droppedTokens: 0 },
            lore: { budgetUsed: 200, budget: 2_000, rejectedCount: 0, rejectedTokens: 0, active: 2 },
            tokenScope: "scope",
            historyDigest: "digest",
            ...overrides,
        });

        // Direct unit checks for extractPromptSnapshotCachePlacement edge cases.
        expect(extractPromptSnapshotCachePlacement(undefined)).toBeNull();
        expect(extractPromptSnapshotCachePlacement({ v: 99 })).toBeNull();
        expect(
            extractPromptSnapshotCachePlacement(
                baseReport({
                    memory: { kind: "structuredMemory", tokens: 500, coverage: "covered" },
                }),
            ),
        ).toBeNull();
        expect(
            extractPromptSnapshotCachePlacement(
                baseReport({
                    memory: { kind: "structuredMemory", tokens: 500, dynamic: 180, coverage: "covered" },
                }),
            ),
        ).toEqual({
            preservation: "dynamic",
            memory: { dynamicTokens: 180 },
            dynamic: { lore: 0, memory: 180, total: 180 },
        });
        expect(
            extractPromptSnapshotCachePlacement(
                baseReport({
                    lore: {
                        budgetUsed: 400,
                        budget: 2_000,
                        rejectedCount: 0,
                        rejectedTokens: 0,
                        active: 3,
                        cache: { mode: "split", card: 200, retained: 0, tail: 150 },
                    },
                }),
            ),
        ).toEqual({
            preservation: "dynamic",
            lore: { mode: "split", card: 200, retained: 0, tail: 150 },
            dynamic: { lore: 150, memory: 0, total: 150 },
        });
        expect(extractPromptSnapshotCachePlacement(baseReport())).toEqual({ preservation: "none" });
        // A section compacted to nothing still used the slot, and keeps the section's own figures as stored.
        const section = {
            action: "rebuild",
            reason: "revoked",
            patches: 0,
            itemChanges: 0,
            baseTokens: 0,
            patchTokens: 0,
            staleTokens: 0,
            before: { patches: 2, itemChanges: 1, baseTokens: 40, patchTokens: 12, staleTokens: 3 },
        } as const;
        expect(extractPromptSnapshotCachePlacement(baseReport({ dynamicSection: section }))).toEqual({
            preservation: "dynamic",
            dynamic: { lore: 0, memory: 0, total: 0, section },
        });

        // Route integration: pruned turn, live turn with reroll candidate, and orphan snapshot.
        const snapshots = createPromptSnapshots({
            filePath: tempFile("prompt-snapshots-placement.sqlite"),
        });

        const unsplitContext = baseReport({
            memory: {
                kind: "structuredMemory",
                tokens: 800,
                dynamic: 0,
                coverage: "covered",
                placement: { action: "unsplit" },
            },
        });
        const dynamicContext = baseReport({
            memory: {
                kind: "structuredMemory",
                tokens: 900,
                dynamic: 320,
                coverage: "covered",
                placement: { action: "reused", staged: true, midTermIncluded: true },
            },
            lore: {
                budgetUsed: 500,
                budget: 2_000,
                rejectedCount: 0,
                rejectedTokens: 0,
                active: 3,
                cache: { mode: "snapshot", card: 300, retained: 80, tail: 120 },
            },
        });
        const rerollCandidateContext = baseReport({
            memory: {
                kind: "structuredMemory",
                tokens: 850,
                dynamic: 240,
                coverage: "covered",
                placement: { action: "rebuilt", reason: "ttl_expired", midTermIncluded: true },
            },
        });

        for (const [requestId, messageId, createdAt] of [
            ["req-cand-old", "m-2", 20_000],
            ["req-cand-new", "m-2", 25_000],
            ["req-orphan", "m-deleted", 30_000],
        ] as const) {
            snapshots.begin({
                requestId,
                jobId: `job-${requestId}`,
                chaId: "char-1",
                chatId: "chat-1",
                messageId,
                createdAt,
            });
            snapshots.setWireBody(
                requestId,
                JSON.stringify({ contents: [{ role: "user", parts: [{ text: requestId }] }] }),
            );
        }

        const fakeChat = {
            id: "chat-1",
            name: "Chat 1",
            message: [
                { role: "user", chatId: "u-1", data: "Hi" },
                {
                    // Pruned wire snapshot, still gets cachePlacement from live message context.
                    role: "char",
                    chatId: "m-1",
                    data: "Unsplit reply",
                    time: 10_000,
                    generationInfo: { model: "gemini-3.6-flash", requestId: "req-pruned", context: unsplitContext },
                },
                { role: "user", chatId: "u-2", data: "Next" },
                {
                    role: "char",
                    chatId: "m-2",
                    data: "Selected dynamic reply",
                    time: 25_000,
                    generationInfo: { model: "gemini-3.6-flash", requestId: "req-cand-new", context: dynamicContext },
                    candidates: [
                        {
                            id: "cand-old",
                            data: "Old reroll",
                            generationInfo: {
                                model: "gemini-3.6-flash",
                                requestId: "req-cand-old",
                                context: rerollCandidateContext,
                            },
                        },
                        {
                            id: "cand-new",
                            data: "Selected dynamic reply",
                            generationInfo: {
                                model: "gemini-3.6-flash",
                                requestId: "req-cand-new",
                                context: dynamicContext,
                            },
                        },
                    ],
                    selected: 1,
                },
            ],
        };

        const app = new Hono<AppEnv>();
        registerPromptSnapshotRoutes(app, {
            snapshots,
            store: { readChatSource: () => ({ data: fakeChat }) } as never,
            modelProfiles: () => null,
            auth: { checkAuth: async () => null } as never,
            limiter: async (_c, next) => next(),
            shuttingDown: () => false,
        });

        const res = await app.request(`${PROMPT_SNAPSHOTS_CHAT_PATH}/char-1/chat-1`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as ChatPromptSnapshotsResponse;
        const byReq = new Map(body.items.map((item) => [item.requestId, item]));

        expect(byReq.get("req-pruned")?.cachePlacement).toEqual({
            preservation: "none",
            memory: { placement: { action: "unsplit" }, dynamicTokens: 0 },
        });
        expect(byReq.get("req-cand-new")?.cachePlacement).toEqual({
            preservation: "dynamic",
            memory: { placement: { action: "reused", staged: true, midTermIncluded: true }, dynamicTokens: 320 },
            lore: { mode: "snapshot", card: 300, retained: 80, tail: 120 },
            dynamic: { lore: 120, memory: 320, total: 440 },
        });
        expect(byReq.get("req-cand-old")?.cachePlacement).toEqual({
            preservation: "dynamic",
            memory: {
                placement: { action: "rebuilt", reason: "ttl_expired", midTermIncluded: true },
                dynamicTokens: 240,
            },
            dynamic: { lore: 0, memory: 240, total: 240 },
        });
        expect(byReq.get("req-orphan")?.cachePlacement).toBeNull();

        snapshots.close();
    });
});
