import { randomUUID } from "node:crypto";
import type { Hono, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import { isOocId } from "../../../shared/ooc.ts";
import { RESOURCE_EPOCH_HEADER, RESOURCE_KIND } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { ToolCallRecord } from "../../../shared/llm/request.ts";
import { DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { isValidResourceId, type ResourceStore } from "../data/resourceStore.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import {
    failureOf,
    GenerationRunnerError,
    JOB_MAX_DURATION_MS,
    type GenerationRunner,
} from "../jobs/generationJobs.ts";
import { characterVersionGoneBody, overlayPinnedVersion } from "../jobs/effectiveCharacter.ts";
import { CharacterVersionGoneError, ChatBindingError } from "../jobs/jobScope.ts";
import { readOrphanedOverrideEntries } from "../jobs/loreOverrides.ts";
import type { LlmRequests } from "../llm/requests.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { parseClientEnv } from "./generations.ts";
import { parseLlmRequestBody } from "./llm.ts";

export const OOC_ANSWER_PATH = "/api/ooc/answer";
const MAX_CONCURRENT_OOC_ANSWERS = 8;
let activeAnswers = 0;

// LlmRequests emits each SSE frame in its own chunk. Fetch logs can contain the provider prompt.
function omitFetchLogs(
    stream: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    release: () => void,
): ReadableStream<Uint8Array> {
    const logPrefix = new TextEncoder().encode('data: {"type":"log",');
    const reader = stream.getReader();
    const finish = () => {
        signal.removeEventListener("abort", abort);
        release();
    };
    const abort = () => {
        finish();
        void reader.cancel(signal.reason).catch(() => {});
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    // An upstream error also releases the slot while the downstream reader is between pulls.
    void reader.closed.catch(finish);
    return new ReadableStream<Uint8Array>(
        {
            async pull(controller) {
                try {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) {
                            controller.close();
                            finish();
                            return;
                        }
                        if (!logPrefix.every((byte, index) => value[index] === byte)) {
                            controller.enqueue(value);
                            return;
                        }
                    }
                } catch (error) {
                    finish();
                    controller.error(error);
                }
            },
            cancel(reason) {
                finish();
                return reader.cancel(reason);
            },
        },
        { highWaterMark: 0 },
    );
}

/** Delivers a reply to one stored exchange. Preview assembly is read-only and never leaves the server. */
export function registerOocRoutes(
    app: Hono<AppEnv>,
    options: {
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        store: ResourceStore;
        maintenance: MaintenanceGate;
        shutdown: AbortSignal;
        maintenanceSignal: () => AbortSignal;
        runner: GenerationRunner;
        requests: LlmRequests;
        chatHeld: (characterId: string, chatId: string) => boolean;
    },
) {
    const { auth, limiter, store, maintenance, shutdown, runner, requests, chatHeld } = options;
    const answering = new Set<string>();
    // The route is registered without the app's kind registry, which the app builds from these default kinds.
    const versionsKind = DEFAULT_RESOURCE_KINDS.find((kind) => kind.name === RESOURCE_KIND.characterVersions);
    const versionGone = (versionId: string) => ({
        ...characterVersionGoneBody(versionId),
        code: "characterVersionGone",
    });
    app.post(OOC_ANSWER_PATH, limiter, async (c) => {
        const denied = await auth.checkAuth(c);
        if (denied) return denied;
        const read = await readJsonBody(c);
        if (!read.ok) return read.response;
        const input = read.body;
        if (
            !isPlainObject(input) ||
            !isValidResourceId(input.characterId) ||
            !isValidResourceId(input.chatId) ||
            !isOocId(input.oocExchangeId)
        ) {
            return c.json({ error: "characterId, chatId and oocExchangeId must be valid ids" }, 400);
        }
        const { characterId, chatId, oocExchangeId } = input;
        const chatRef = { chaId: characterId, chatId };
        // Only the stored exchange supplies the prompt. Ignore request arguments and tool declarations from the tab.
        const arg = { formated: [], chatRef, bias: {}, noMultiGen: true, useStreaming: true };
        const body = parseLlmRequestBody({ ...input, arg, tools: [], toolRecords: {}, channelCall: undefined });
        if (typeof body === "string") return c.json({ error: body }, 400);
        const clientInput = isPlainObject(input.context) ? input.context.client : undefined;
        const client = clientInput === undefined ? undefined : parseClientEnv(clientInput);
        if (typeof client === "string") return c.json({ error: client }, 400);

        const epoch = store.epoch();
        const epochMismatch = () => c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== epoch) return epochMismatch();
        // Before the preview reads the chat: what is taken back from here on may still be in its prompt.
        const withdrawals = store.withdrawals();
        const unavailable = () => {
            c.header("Retry-After", "5");
            return c.json({ error: "The server is not accepting OOC answers now" }, 503);
        };
        const paused = options.maintenanceSignal();
        if (shutdown.aborted || paused.aborted || maintenance.active) return unavailable();
        const deadline = AbortSignal.timeout(JOB_MAX_DURATION_MS);
        const signal = AbortSignal.any([c.req.raw.signal, shutdown, paused, deadline]);
        const chat = store.chatTrashState(characterId, chatId);
        if (!chat) return c.json({ error: "Chat not found", code: "chatGone" }, 404);
        if (chat.trashedAt !== null) return c.json({ error: "chatTrashed", code: "chatGone" }, 409);
        const chatKey = `${characterId}\0${chatId}`;
        if (answering.has(chatKey) || chatHeld(characterId, chatId)) {
            return c.json({ error: "chatBusy", code: "chatBusy" }, 409);
        }
        if (activeAnswers >= MAX_CONCURRENT_OOC_ANSWERS) {
            return c.json({ error: "Too many OOC answers are in progress" }, 429);
        }
        const owner = store.readCharacter(characterId);
        if (owner?.type === "group") return c.json({ error: "groupArchived", code: "groupArchived" }, 409);
        // The chat's effective character: its lore overrides are checked against the card it uses.
        const meta = store.chatMeta(characterId, chatId)?.data;
        const effective = owner ? overlayPinnedVersion(store, versionsKind, owner, meta) : null;
        if (effective?.missingVersionId !== undefined) return c.json(versionGone(effective.missingVersionId), 409);
        const entries = readOrphanedOverrideEntries(effective?.character ?? null, meta ?? null);
        if (entries.length)
            return c.json({ error: "chatLoreOverrideOrphaned", code: "chatLoreOverrideOrphaned", entries }, 409);

        const leave = maintenance.enter();
        answering.add(chatKey);
        activeAnswers++;
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            answering.delete(chatKey);
            activeAnswers--;
        };
        let streaming = false;
        try {
            signal.throwIfAborted();
            let result: unknown;
            const { presetId, modelPresetId, personaId, selectedPersonaId } = body.context;
            await runner({
                id: randomUUID(),
                kind: "preview",
                context: {
                    characterId,
                    chatId,
                    oocExchangeId,
                    presetId,
                    modelPresetId,
                    personaId,
                    selectedPersonaId,
                    input: "",
                    chatRevision: chat.revision,
                    ...(client ? { client } : {}),
                },
                command: null,
                hooks: NO_GENERATION_HOOKS,
                channel: {
                    notice() {},
                    ask: async () => ({ outcome: "refused" }),
                    callback: async () => ({ outcome: "refused", refusal: "unregistered" }),
                },
                ownerAttached: () => false,
                epoch,
                signal,
                emit(event) {
                    if (event.type === "done" && !event.stopped) result = event.result;
                    if (event.type === "error") {
                        throw new GenerationRunnerError(event.status ?? 500, event.message, { code: event.code });
                    }
                },
                emitRecords: () => [],
                write() {
                    throw new GenerationRunnerError(500, "An OOC preview cannot change the chat");
                },
                onClientMessage: () => () => {},
            });
            signal.throwIfAborted();
            if (store.epoch() !== epoch) return epochMismatch();
            if (maintenance.active) return unavailable();
            if (store.chatTrashState(characterId, chatId)?.trashedAt !== null) {
                return c.json({ error: "The chat is no longer active", code: "chatGone" }, 404);
            }
            if (!isPlainObject(result) || result.ooc !== true || !Array.isArray(result.messages)) {
                return c.json({ error: "The preview did not produce an OOC prompt", code: "previewFailed" }, 500);
            }
            const messages = result.messages as typeof body.arg.formated;
            const markers = messages.flatMap(({ content }) =>
                [...content.matchAll(/<tool_call>(.*?)<\/tool_call>/gs)].map((match) => match[1]),
            );
            if (markers.length) {
                // Refresh the records after preview assembly without fetching the transcript again.
                const stored = store.chatMeta(characterId, chatId)?.data.toolCalls;
                if (stored) {
                    body.toolRecords = Object.fromEntries(
                        markers.flatMap((marker): [string, ToolCallRecord][] => {
                            const [id] = marker.trim().split("\uf100");
                            return Object.hasOwn(stored, id) ? [[marker, stored[id]]] : [];
                        }),
                    );
                }
            }
            const started = requests.start({ ...body, arg: { ...arg, formated: messages } }, c.req.raw.signal, {
                outerLoop: true,
                emitFetchLogs: false,
                withdrawals,
            });
            if (!started.ok) {
                if (started.status === 503) c.header("Retry-After", "5");
                return c.json(
                    {
                        error: started.error,
                        code: "requestFailed",
                        ...(started.problems ? { problems: started.problems } : {}),
                    },
                    started.status,
                );
            }
            const response = new Response(omitFetchLogs(started.stream, c.req.raw.signal, release), {
                headers: {
                    "Content-Type": "text/event-stream; charset=utf-8",
                    "Cache-Control": "no-store",
                    "X-Accel-Buffering": "no",
                },
            });
            streaming = true;
            return response;
        } catch (error) {
            if (shutdown.aborted || paused.aborted) return unavailable();
            if (deadline.aborted) return c.json({ error: "OOC prompt assembly timed out", code: "previewFailed" }, 504);
            if (signal.aborted) return c.json({ error: "The client went away" }, 400);
            if (error instanceof ChatBindingError) {
                return c.json({ ...error.refusal, code: error.refusal.error }, 409);
            }
            if (error instanceof CharacterVersionGoneError) {
                return c.json(versionGone(error.versionId), 409);
            }
            if (error instanceof GenerationRunnerError) {
                const status =
                    error.status >= 400 && error.status <= 599 ? (error.status as ContentfulStatusCode) : 500;
                return c.json({ error: error.message, code: failureOf(error).code ?? "previewFailed" }, status);
            }
            throw error;
        } finally {
            if (!streaming) release();
            leave();
        }
    });
}
