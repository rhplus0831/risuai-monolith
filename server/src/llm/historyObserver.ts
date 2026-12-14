import { diagnosticModel } from "../../../shared/diagnostics.ts";
import type { PromptSnapshots } from "../data/promptSnapshots.ts";
import type { RequestHistory } from "../data/requestHistory.ts";
import { type DiagnosticsRecorder, recordSafely } from "../diagnostics/log.ts";
import type { RequestObserver } from "./requests.ts";
import type { ExchangeDetail } from "./transport.ts";

/**
 * The request layer's observer that writes the request history (`request-history.sqlite`) and
 * optional per-chat prompt snapshots (`prompt-snapshots.sqlite`).
 *
 * `content` (`providers.requestHistoryContent`) controls whether `request-history.sqlite` stores
 * prompts and exchanges. Independently, when `promptSnapshots` is supplied and available, chat
 * send requests (`source === "send"` with a `chatRef`) capture only the first exchange's redacted
 * wire request body plus normalized usage and cost into `prompt-snapshots.sqlite` without leaking
 * content into `request-history.sqlite` when `content` is off.
 *
 * With `diagnostics`, every end is also a content-free `request` event.
 */
export function createHistoryObserver(
    history: RequestHistory,
    options: { content: () => boolean; diagnostics?: DiagnosticsRecorder; promptSnapshots?: PromptSnapshots },
): RequestObserver {
    type Live = {
        content: boolean;
        full: boolean;
        captureSnapshot: boolean;
        snapshotCaptured: boolean;
        requestBytes: number;
        responseBytes: number;
        httpStatus: number | null;
        jobId: string | null;
        source: string;
        startedAt: number;
        modelId: string | null;
        provider: string | null;
    };
    const totals = new Map<string, Live>();
    function summarize(total: Live, status: number | undefined, detail: ExchangeDetail) {
        total.requestBytes += detail.requestBytes;
        total.responseBytes += detail.responseBytes ?? 0;
        // The last exchange's status: none when it got no answer.
        total.httpStatus = typeof status === "number" ? status : null;
    }
    return {
        begin(request) {
            let content = false;
            try {
                content = options.content();
            } catch (error) {
                console.warn("[RequestHistory] Could not read the content setting:", error);
            }
            const captureSnapshot =
                Boolean(options.promptSnapshots?.available()) && request.source === "send" && request.chatRef !== null;
            const total: Live = {
                content,
                full: false,
                captureSnapshot,
                snapshotCaptured: false,
                requestBytes: 0,
                responseBytes: 0,
                httpStatus: null,
                jobId: request.jobId,
                source: request.source,
                startedAt: request.startedAt,
                modelId: null,
                provider: null,
            };
            totals.set(request.requestId, total);
            history.begin({
                id: request.requestId,
                jobId: request.jobId,
                source: request.source,
                mode: request.mode,
                chaId: request.chatRef?.chaId ?? null,
                chatId: request.chatRef?.chatId ?? null,
                messageId: request.messageId,
                startedAt: request.startedAt,
                content,
            });
            if (captureSnapshot && request.chatRef) {
                options.promptSnapshots?.begin({
                    requestId: request.requestId,
                    jobId: request.jobId,
                    chaId: request.chatRef.chaId,
                    chatId: request.chatRef.chatId,
                    messageId: request.messageId,
                    createdAt: request.startedAt,
                });
            }
            if (!content && !captureSnapshot) {
                return { summarize: (status, detail) => summarize(total, status, detail) };
            }
            return {
                // When requestHistoryContent is off, switch back to lightweight summaries right after
                // capturing the first exchange's wire body for prompt snapshots.
                full: () => (total.content ? total.full : total.snapshotCaptured),
                summarize(status, detail) {
                    if (totals.has(request.requestId)) summarize(total, status, detail);
                    if (total.content) history.countOverflow(request.requestId);
                },
            };
        },
        prompt(requestId, text) {
            if (totals.get(requestId)?.content) history.setPrompt(requestId, text);
        },
        describe(requestId, model) {
            const total = totals.get(requestId);
            if (total) {
                total.modelId = model.modelId;
                total.provider = model.provider;
                if (total.captureSnapshot) {
                    options.promptSnapshots?.describe(requestId, {
                        modelId: model.modelId,
                        provider: model.provider,
                    });
                }
            }
            history.describe(requestId, model);
        },
        firstByte(requestId, at) {
            history.firstByte(requestId, at);
        },
        exchange(requestId, entry, detail) {
            const total = totals.get(requestId);
            if (total) {
                summarize(total, entry.status, detail);
                if (
                    total.captureSnapshot &&
                    !total.snapshotCaptured &&
                    typeof entry.body === "string" &&
                    entry.body.length > 0
                ) {
                    options.promptSnapshots?.setWireBody(requestId, entry.body, entry.url);
                    total.snapshotCaptured = true;
                }
                if (!total.content) return;
            }
            const full = history.exchange(requestId, entry, detail.cuts);
            if (total && full) total.full = true;
        },
        usage(requestId, usage, cost) {
            const total = totals.get(requestId);
            if (total?.captureSnapshot) {
                options.promptSnapshots?.setUsage(requestId, usage, cost);
            }
        },
        finish(requestId, end, detail) {
            const total = totals.get(requestId);
            totals.delete(requestId);
            history.finish(requestId, {
                status: end.status,
                completedAt: end.completedAt,
                error: detail?.error ?? null,
                providerCode: detail?.providerCode ?? null,
                httpStatus: total?.httpStatus ?? null,
                requestBytes: total?.requestBytes ?? null,
                responseBytes: total?.responseBytes ?? null,
            });
            recordSafely(options.diagnostics, {
                kind: "request",
                requestId,
                jobId: total?.jobId,
                source: total?.source,
                status: end.status,
                provider: total?.provider,
                model: diagnosticModel(total?.modelId),
                httpStatus: total?.httpStatus,
                providerCode: detail?.providerCode,
                durationMs: total ? Math.max(0, end.completedAt - total.startedAt) : undefined,
                requestBytes: total?.requestBytes,
                responseBytes: total?.responseBytes,
            });
        },
    };
}
