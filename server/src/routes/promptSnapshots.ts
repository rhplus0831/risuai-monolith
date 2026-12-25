import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Chat, Message, MessageCandidate, ModelProfile } from "../../../shared/database.ts";
import { calculateGenerationCost, matchReverseProxyProfileRates } from "../../../shared/llm/pricing.ts";
import { reportsCacheRead } from "../../../shared/llm/usage.ts";
import { messageFigures, type PaidInfo } from "../../../shared/rerollCandidates.ts";
import {
    extractPromptSnapshotCachePlacement,
    PROMPT_SNAPSHOTS_CHAT_PATH,
    PROMPT_SNAPSHOTS_PATH,
    type ChatPromptSnapshotsResponse,
    type ChatUsageTotals,
    type PromptSnapshotSummary,
} from "../../../shared/promptSnapshots.ts";
import { isValidResourceId } from "../../../shared/resources.ts";
import type { PromptSnapshots } from "../data/promptSnapshots.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import { compressedJson } from "../http/compressedJson.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";

/** Short single-line snippet of a reply for inspector dropdowns and tables. */
function previewOf(text: string | undefined): string | null {
    if (typeof text !== "string") return null;
    const compact = text.replace(/\s+/g, " ").trim();
    if (!compact) return null;
    return compact.length > 90 ? `${compact.slice(0, 90)}…` : compact;
}

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Returns the chat's snapshot rows in their one display order, whatever order they arrive in.
 *
 * Rows linked to a live message keep the transcript's order (`messageIndex`, then `createdAt`, then
 * `requestId`). Rows without a `messageIndex` (rerolls and removed turns) are placed among them by time.
 * A linked row's own `createdAt` cannot serve as that time: it may be 0 for a message without a time, or
 * out of step with the transcript, and comparing it directly gives cycles. Each linked row is therefore
 * placed at the latest `createdAt` of the linked rows up to and including it, which never decreases along
 * the transcript. At equal times a linked row comes first.
 */
export function orderChatSnapshotItems(items: readonly PromptSnapshotSummary[]): PromptSnapshotSummary[] {
    const compareWithinTranscript = (a: PromptSnapshotSummary, b: PromptSnapshotSummary): number =>
        (a.messageIndex ?? 0) - (b.messageIndex ?? 0) ||
        a.createdAt - b.createdAt ||
        compareCodeUnits(a.requestId, b.requestId);

    const effectiveTime = new Map<PromptSnapshotSummary, number>();
    let latest = Number.NEGATIVE_INFINITY;
    for (const item of items.filter((entry) => entry.messageIndex !== null).sort(compareWithinTranscript)) {
        latest = Math.max(latest, item.createdAt);
        effectiveTime.set(item, latest);
    }

    return [...items].sort((a, b) => {
        const aTime = effectiveTime.get(a) ?? a.createdAt;
        const bTime = effectiveTime.get(b) ?? b.createdAt;
        if (aTime !== bTime) return aTime - bTime;
        const aLinked = a.messageIndex !== null;
        if (aLinked !== (b.messageIndex !== null)) return aLinked ? -1 : 1;
        return compareWithinTranscript(a, b);
    });
}

/**
 * Merges durable prompt snapshots (`save/data/prompt-snapshots.sqlite`) with the chat's stored
 * messages (`Message.generationInfo`) so:
 * 1. Every snapshot linked to a live message receives its current `messageIndex` and `replyPreview`.
 * 2. Chat replies whose wire snapshot was pruned (or created before snapshot capture) still appear
 *    in the session cost/cache overview using their persisted `generationInfo.usage` and `cost`.
 * 3. `totals` aggregates the live chat's turns accurately even when the browser only loaded a window. A turn counts
 *    all that was paid for it, so also its other versions and discarded replies (`messageFigures`).
 *
 * A stored `cost` is kept as it was when the reply was generated; a row without one is priced now,
 * reverse-matching Custom API (`reverse_proxy`) rows against configured priced connections (`modelProfiles`)
 * when unambiguous and using the built-in catalog for non-custom models.
 */
function buildChatSnapshotsResponse(
    chaId: string,
    chatId: string,
    snapshots: PromptSnapshotSummary[],
    chat: Chat | null,
    modelProfiles: readonly ModelProfile[] | null,
): ChatPromptSnapshotsResponse {
    const priceRow = (
        row: {
            snapshotModelId?: string | null;
            generationModel?: string | null;
            provider?: string | null;
            endpoint?: string | null;
        },
        usage: Parameters<typeof calculateGenerationCost>[1],
    ) => {
        if (!usage) return null;
        const isReverseProxy =
            row.snapshotModelId === "reverse_proxy" ||
            (row.snapshotModelId == null &&
                typeof row.generationModel === "string" &&
                row.generationModel.startsWith("custom-"));
        if (isReverseProxy) {
            const matchedRates = matchReverseProxyProfileRates(row, modelProfiles);
            return (
                calculateGenerationCost(
                    "reverse_proxy",
                    usage,
                    matchedRates ? { customOverrides: { reverse_proxy: matchedRates } } : undefined,
                ) ?? null
            );
        }
        return calculateGenerationCost(row.snapshotModelId ?? row.generationModel, usage) ?? null;
    };
    /** What a reply or a version of it holds, else what its request's snapshot does. */
    const paidFor = (info: PaidInfo | undefined, snap?: PromptSnapshotSummary) => {
        const usage = info?.usage ?? snap?.usage ?? null;
        const { modelId: snapshotModelId, provider, endpoint } = snap ?? {};
        const model = { snapshotModelId, generationModel: info?.model, provider, endpoint };
        return { usage, cost: info?.cost ?? snap?.cost ?? priceRow(model, usage) };
    };
    const messages = Array.isArray(chat?.message) ? chat.message : [];
    const messageById = new Map<string, { message: Message; index: number }>();
    const candidateByRequestId = new Map<string, MessageCandidate>();
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (msg?.chatId) messageById.set(msg.chatId, { message: msg, index: i });
        if (msg?.role === "char" && Array.isArray(msg.candidates)) {
            for (const cand of msg.candidates) {
                const candReqId = cand?.generationInfo?.requestId;
                if (candReqId && !candidateByRequestId.has(candReqId)) {
                    candidateByRequestId.set(candReqId, cand);
                }
            }
        }
    }

    const byRequestId = new Map<string, PromptSnapshotSummary>();
    const byMessageId = new Map<string, PromptSnapshotSummary[]>();
    for (const snap of snapshots) {
        byRequestId.set(snap.requestId, snap);
        if (snap.messageId) {
            const list = byMessageId.get(snap.messageId) ?? [];
            list.push(snap);
            byMessageId.set(snap.messageId, list);
        }
    }

    const collected: PromptSnapshotSummary[] = [];
    const liveTurns: { hasWireBody: boolean; paid: ReturnType<typeof paidFor>[] }[] = [];
    const includedRequestIds = new Set<string>();

    // First walk live chat messages in chronological order so turn order matches the transcript.
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        // A Continue can extend a typed message, whose row then holds what it cost.
        if (!msg || (msg.role !== "char" && !msg.generationInfo)) continue;
        const gen = msg.generationInfo;
        const msgId = msg.chatId ?? null;
        const others = messageFigures({ ...msg, generationInfo: undefined }).map((info) =>
            paidFor(info, byRequestId.get(info.requestId ?? "")),
        );

        let matchedSnap: PromptSnapshotSummary | undefined;
        if (gen?.requestId) {
            matchedSnap = byRequestId.get(gen.requestId);
        }
        if (!matchedSnap && msgId) {
            const candidates = byMessageId.get(msgId);
            // Prefer the newest snapshot with a wire body (or newest overall for rerolls).
            matchedSnap = candidates?.findLast((c) => c.hasWireBody) ?? candidates?.at(-1);
        }

        if (matchedSnap) {
            includedRequestIds.add(matchedSnap.requestId);
            const modelId = matchedSnap.modelId ?? gen?.model ?? null;
            const paid = paidFor(gen, matchedSnap);
            const exactRequestMatch = Boolean(gen?.requestId && matchedSnap.requestId === gen.requestId);
            const uniqueLegacyMatch = !gen?.requestId && (!msgId || (byMessageId.get(msgId)?.length ?? 0) === 1);
            const matchedContext =
                exactRequestMatch || uniqueLegacyMatch
                    ? gen?.context
                    : candidateByRequestId.get(matchedSnap.requestId)?.generationInfo?.context;
            const cachePlacement = extractPromptSnapshotCachePlacement(matchedContext);
            const entry: PromptSnapshotSummary = {
                ...matchedSnap,
                messageId: msgId ?? matchedSnap.messageId,
                messageIndex: i,
                replyPreview: previewOf(msg.data),
                modelId,
                // A row is one request, while a reply can hold the sum of several. One that names none was stopped or refused.
                ...(exactRequestMatch || !gen?.requestId ? paidFor({ model: gen?.model }, matchedSnap) : paid),
                cachePlacement,
            };
            collected.push(entry);
            // The newest snapshot of a reply that names no request can be one that is counted with the others.
            const counted = msg.discarded || candidateByRequestId.has(matchedSnap.requestId);
            const own = exactRequestMatch || !counted ? paid : paidFor(gen);
            liveTurns.push({ hasWireBody: matchedSnap.hasWireBody, paid: [own, ...others] });
        } else if (gen?.usage || gen?.cost || gen?.model) {
            const paid = paidFor(gen);
            const modelId = gen.model ?? null;
            const cachePlacement = extractPromptSnapshotCachePlacement(gen.context);
            const entry: PromptSnapshotSummary = {
                id: gen.requestId ?? `msg:${msgId ?? i}`,
                requestId: gen.requestId ?? `msg:${msgId ?? i}`,
                jobId: null,
                chaId,
                chatId,
                messageId: msgId,
                messageIndex: i,
                replyPreview: previewOf(msg.data),
                modelId,
                provider: null,
                endpoint: null,
                createdAt: typeof msg.time === "number" && Number.isFinite(msg.time) ? msg.time : 0,
                ...paid,
                cachePlacement,
                hasWireBody: false,
                wireBodyBytes: 0,
                truncated: false,
            };
            collected.push(entry);
            liveTurns.push({ hasWireBody: false, paid: [paid, ...others] });
        } else if (others.length > 0) {
            liveTurns.push({ hasWireBody: false, paid: others });
        }
    }

    // Also include remaining snapshots for this chat (e.g., rerolls / removed turns that still have wire bodies)
    // so users can compare against previous rerolls if they want.
    for (const snap of snapshots) {
        if (includedRequestIds.has(snap.requestId)) continue;
        const live = snap.messageId ? messageById.get(snap.messageId) : undefined;
        const matchedCandidate = candidateByRequestId.get(snap.requestId);
        const cachePlacement = extractPromptSnapshotCachePlacement(matchedCandidate?.generationInfo?.context);
        collected.push({
            ...snap,
            messageIndex: live?.index ?? null,
            replyPreview: live ? previewOf(live.message.data) : null,
            cost:
                snap.cost ??
                priceRow(
                    {
                        snapshotModelId: snap.modelId,
                        provider: snap.provider,
                        endpoint: snap.endpoint,
                    },
                    snap.usage,
                ),
            cachePlacement,
        });
    }

    const items = orderChatSnapshotItems(collected);

    // Aggregate totals across live message rows (falling back to snapshots if chat is unavailable).
    const totals: ChatUsageTotals = {
        turns: 0,
        turnsWithUsage: 0,
        turnsWithCacheReport: 0,
        turnsWithSnapshot: 0,
        inputTokens: 0,
        uncachedInputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        totalUsd: 0,
        savedUsd: 0,
        avgCacheHitRate: null,
    };

    const turns =
        liveTurns.length > 0 ? liveTurns : items.map((item) => ({ hasWireBody: item.hasWireBody, paid: [item] }));
    /** The input of the replies that reported a cache read count, which the average hit rate is over. */
    let cacheReportedInput = 0;
    for (const { hasWireBody, paid } of turns) {
        totals.turns += 1;
        if (hasWireBody) totals.turnsWithSnapshot += 1;
        if (paid.some(({ usage }) => usage)) totals.turnsWithUsage += 1;
        if (paid.some(({ usage }) => reportsCacheRead(usage))) totals.turnsWithCacheReport += 1;
        for (const { usage, cost } of paid) {
            if (usage) {
                totals.inputTokens += usage.inputTokens;
                totals.uncachedInputTokens += usage.uncachedInputTokens;
                // A reply without a cache read count says nothing of its reads, so it adds none.
                if (reportsCacheRead(usage)) {
                    cacheReportedInput += usage.inputTokens;
                    totals.cacheReadTokens += usage.cacheReadTokens;
                }
                // A cache write is its own count, known whether or not the reads were.
                totals.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
                totals.outputTokens += usage.outputTokens;
                totals.reasoningTokens += usage.reasoningTokens ?? 0;
                totals.totalTokens += usage.totalTokens;
            }
            if (cost) {
                totals.totalUsd += cost.totalUsd;
                totals.savedUsd += cost.savedUsd ?? 0;
            }
        }
    }
    totals.totalUsd = Math.round(totals.totalUsd * 1e9) / 1e9;
    totals.savedUsd = Math.round(totals.savedUsd * 1e9) / 1e9;
    totals.avgCacheHitRate = cacheReportedInput > 0 ? totals.cacheReadTokens / cacheReportedInput : null;

    return { chaId, chatId, items, totals };
}

/**
 * Routes for per-chat prompt snapshots & cost/cache overview:
 * - `GET /api/prompt-snapshots/chat/:chaId/:chatId`: chronological turn list + full-chat totals, a row
 *   without a stored cost priced with `modelProfiles` (reverse-matched Custom API connections) and the catalog
 * - `GET /api/prompt-snapshots/:id`: single snapshot with wire body JSON
 * - `DELETE /api/prompt-snapshots/chat/:chaId/:chatId`: clear snapshots for one chat
 * - `DELETE /api/prompt-snapshots`: clear all snapshots
 */
export function registerPromptSnapshotRoutes(
    app: Hono<AppEnv>,
    arg: {
        snapshots: PromptSnapshots;
        store: ResourceStore;
        /** The stored `modelProfiles` collection, read for each listing. */
        modelProfiles: () => readonly ModelProfile[] | null;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        shuttingDown: () => boolean;
    },
) {
    const { snapshots, store, modelProfiles, auth, limiter, shuttingDown } = arg;
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => {
        const denied = await auth.checkAuth(c);
        if (denied) return denied;
        await next();
    };
    const unavailable = (c: Context<AppEnv>) => {
        c.header("Retry-After", "5");
        return c.json({ error: "Prompt snapshots are unavailable" }, 503);
    };
    const closing = (c: Context<AppEnv>) => {
        c.header("Retry-After", "5");
        return c.json({ error: "The server is shutting down" }, 503);
    };

    // Registered before `/:id` so `/chat/:chaId/:chatId` is never captured as an id.
    app.get(`${PROMPT_SNAPSHOTS_CHAT_PATH}/:chaId/:chatId`, limiter, authenticated, (c) => {
        const chaId = c.req.param("chaId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(chaId) || !isValidResourceId(chatId)) {
            return c.json({ error: "Invalid chaId or chatId" }, 400);
        }
        const stored = snapshots.available() ? snapshots.listByChat(chaId, chatId) : [];
        let chat: Chat | null = null;
        try {
            chat = (store.readChatSource(chaId, chatId).data as Chat | null) ?? null;
        } catch {
            chat = null;
        }
        let profiles: readonly ModelProfile[] | null = null;
        try {
            profiles = modelProfiles();
        } catch {
            // Unreadable profiles price the rows from the catalog / provider cost only.
            profiles = null;
        }
        return compressedJson(c, buildChatSnapshotsResponse(chaId, chatId, stored, chat, profiles));
    });

    app.get(`${PROMPT_SNAPSHOTS_PATH}/:id`, limiter, authenticated, (c) => {
        const id = c.req.param("id");
        if (!isValidResourceId(id)) {
            return c.json({ error: "Invalid snapshot id" }, 400);
        }
        if (!snapshots.available()) {
            return unavailable(c);
        }
        const record = snapshots.get(id);
        return record ? compressedJson(c, record) : c.json({ error: "No such prompt snapshot" }, 404);
    });

    app.delete(`${PROMPT_SNAPSHOTS_CHAT_PATH}/:chaId/:chatId`, limiter, authenticated, (c) => {
        const chaId = c.req.param("chaId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(chaId) || !isValidResourceId(chatId)) {
            return c.json({ error: "Invalid chaId or chatId" }, 400);
        }
        if (shuttingDown()) return closing(c);
        if (!snapshots.available()) return unavailable(c);
        const removed = snapshots.deleteByChat(chaId, chatId);
        if (removed === null) return c.json({ error: "Could not clear prompt snapshots" }, 500);
        return c.body(null, 204);
    });

    app.delete(PROMPT_SNAPSHOTS_PATH, limiter, authenticated, (c) => {
        if (shuttingDown()) return closing(c);
        if (!snapshots.available()) return unavailable(c);
        const removed = snapshots.deleteAll();
        if (removed === null) return c.json({ error: "Could not clear prompt snapshots" }, 500);
        return c.body(null, 204);
    });
}
