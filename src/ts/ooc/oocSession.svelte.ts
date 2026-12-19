import { v4 as uuid } from "uuid";
import { untrack } from "svelte";
import { language } from "src/lang";
import {
    isOocId,
    oocExchangeError,
    oocPrune,
    MAX_OOC_EXCHANGES,
    OOC_LOG_CONCURRENCY_SLACK,
    type OocExchange,
    type OocLog,
} from "../../../shared/ooc.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import { compareRevision } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { alertReloadNotice } from "../alert";
import {
    chatBinding,
    chatBindingProblems,
    chatBindingRefusalText,
    chatContextIds,
} from "../storage/chatBinding.svelte";
import { characterList } from "../storage/characterStore.svelte";
import {
    chatOwnerToken,
    chatCoordinates,
    chatHasUnackedWork,
    chatInstallVersion,
    chatReadRevision,
    chatWindow,
    messagePositionOf,
    ensureChatLoaded,
    ensureChatMetaLoaded,
    ensureChatTailLoaded,
    ensureChatWindowLoaded,
    findChat,
    heldChatRevision,
    heldMessageById,
    isActiveChat,
    isChatStale,
    mergeChatMeta,
    onChatRemoved,
    onChatTrashed,
    pinChat,
    setChatMeta,
    type ChatRef,
} from "../storage/chatStore.svelte";
import { waitForResourceFlush } from "../storage/resourceFlushWait";
import { beginMutationScope, flushResources } from "../storage/resourceSync.svelte";
import { chatStatusKey, isChatBusy } from "../process/chatStatus.svelte";
import { beginLocalSend } from "../process/localSends";
import { findDynamicSlotMismatch } from "../process/dynamicSlotGuard";
import { loadOverrideOwner, overrideOwnerUnloaded, refuseOrphanedOverrides } from "../process/loreOverrides";
import { resolvedEffectiveCharacterNow } from "../storage/characterVersions.svelte";
import { requestChatData, type requestDataResponse, type StreamResponseChunk } from "../process/request/request";
import { runServerJob } from "../process/serverCommands";
import { getModelInfoForMode, LLMFormat } from "../model/modellist";
import { registeredHooks } from "../network/jobChannel";
import { getResourceEpoch } from "../storage/resourceClient";
import { requestServerOoc } from "../process/request/transport";
import { auxRequestRefusal } from "../plugins/devicePlugins";
import { partialPrefix } from "./oocPartials";

/**
 * Owns the tab's OOC questions, retries, cancellation, segment refresh, log removals, attachment
 * picks, and panel readers. Only segments and exchanges are persisted, through chat metadata.
 * Each question pins its captured chat through its final write. The server assembles the prompt
 * and streams the answer directly when no tab provider or hook needs the prompt.
 * Partial text is periodically journaled in browser storage and cleared after the answer is stored.
 */

type LocalOocErrorKind = keyof typeof language.ooc;
export type OocErrorKind = LocalOocErrorKind | "requestFailed" | "pluginsWithheld";

export type OocSessionError = { kind: OocErrorKind; message: string; exchangeId?: string };

export type OocSessionState = {
    streamingText: string;
    streamingExchangeId: string | null;
    busy: boolean;
    error: OocSessionError | null;
    picks: string[];
};

export type OocActionResult =
    { status: "done"; exchangeId?: string } | { status: "refused" | "failed"; error: OocSessionError };

type OocSegmentView = {
    id: string;
    current: boolean;
    exchanges: readonly DeepReadonly<OocExchange>[];
};

type Flight = {
    controller: AbortController;
    exchangeId?: string;
    reader?: ReadableStreamDefaultReader<StreamResponseChunk>;
    persist?: () => void;
};

const states = new Map<string, OocSessionState>();
const flights = new Map<string, Flight>();
const recoveredPartialWatches = new Map<string, () => void>();
const callerErrorCodes = [
    "oocExchangeGone",
    "oocAnchorGone",
    "oocMemoryAhead",
    "dynamicSlotPreferenceMismatch",
] as const;

onChatTrashed(stopOoc);
onChatRemoved(({ chaId, chatId }) => {
    for (const key of states.keys()) {
        const [ownerId, sessionChatId] = key.split("\u0000");
        if (ownerId !== chaId || (chatId !== null && sessionChatId !== chatId)) continue;
        stopOoc({ chaId, chatId: sessionChatId });
        flights.delete(key);
        stopPartialWatch(key);
        clearPartial({ chaId, chatId: sessionChatId });
        states.delete(key);
    }
});

function savePartial(ref: ChatRef, state: OocSessionState): void {
    if (!state.streamingExchangeId || !state.streamingText) return;
    try {
        localStorage.setItem(
            partialPrefix(ref) + state.streamingExchangeId,
            JSON.stringify({
                exchangeId: state.streamingExchangeId,
                revision: chatReadRevision(ref),
                text: state.streamingText,
                time: Date.now(),
            }),
        );
    } catch {
        /* Browser storage failures must not interrupt the live answer. */
    }
}
type RecoveredPartial = { revision: string | null; observed: string | null };

function clearPartial(ref: ChatRef, id?: string, recovered?: RecoveredPartial): void {
    const state = states.get(chatStatusKey(ref));
    const target = id ?? state?.streamingExchangeId;
    try {
        if (target) {
            const key = partialPrefix(ref) + target;
            // A different tab may already have replaced the draft this watcher recovered.
            if (
                !recovered ||
                (JSON.parse(localStorage.getItem(key) ?? "null")?.revision ?? null) === recovered.revision
            )
                localStorage.removeItem(key);
        }
    } catch {
        /* Keep teardown independent of browser storage availability. */
    }
    if (state && (id === undefined || state.streamingExchangeId === id)) {
        state.streamingText = "";
        state.streamingExchangeId = null;
    }
}

// localStorage is shared by tabs. A loaded log can predate the question saved by another tab.
// Use the installed body's revision to prove removal, never a notice or an optimistic edit.
function confirmedRevision(ref: ChatRef) {
    return chatHasUnackedWork(ref) || isChatStale(ref) ? null : heldChatRevision(ref);
}

function finishedPartial(held: string | null, revision: unknown, exchange?: DeepReadonly<OocExchange>): boolean {
    if (!held) return false;
    const advance = compareRevision(held, revision) ?? 0;
    return exchange ? exchange.answer !== undefined && advance >= 0 : advance > 0;
}

function recoverPartial(ref: ChatRef, state: OocSessionState, log?: DeepReadonly<OocLog>) {
    let selected: RecoveredPartial | undefined;
    try {
        const prefix = partialPrefix(ref);
        const held = confirmedRevision(ref);
        let newest = -Infinity;
        // Snapshot the keys so removing completed drafts cannot skip the next entry.
        for (const key of Object.keys(localStorage)) {
            if (!key?.startsWith(prefix)) continue;
            const saved = JSON.parse(localStorage.getItem(key) ?? "null");
            if (!saved || !isOocId(saved.exchangeId)) continue;
            const exchange = log && Object.hasOwn(log, saved.exchangeId) ? log[saved.exchangeId] : undefined;
            if (log && finishedPartial(held, saved.revision, exchange)) {
                localStorage.removeItem(key);
                continue;
            }
            if (typeof saved.text === "string" && saved.text && typeof saved.time === "number" && saved.time > newest) {
                newest = saved.time;
                selected = { revision: saved.revision ?? null, observed: exchange ? held : null };
                state.streamingText = saved.text;
                state.streamingExchangeId = saved.exchangeId;
                state.error = { kind: "stopped", message: language.ooc.stopped, exchangeId: saved.exchangeId };
            }
        }
    } catch {
        /* An unreadable browser draft must not block opening the saved log. */
    }
    return selected;
}

function stopPartialWatch(key: string) {
    recoveredPartialWatches.get(key)?.();
    recoveredPartialWatches.delete(key);
}

function stateOf(ref: ChatRef): OocSessionState {
    const key = chatStatusKey(ref);
    const existing = states.get(key);
    if (existing) return existing;
    const state = $state<OocSessionState>({
        streamingText: "",
        streamingExchangeId: null,
        busy: false,
        error: null,
        picks: [],
    });
    const log = chatWindow(ref)?.omittedMeta.includes("oocLog") ? undefined : findChat(ref)?.oocLog;
    const recovered = recoverPartial(ref, state, log);
    states.set(key, state);
    if (recovered) {
        // Opening the panel can precede metadata hydration. Check all candidates once the log
        // arrives, then watch the recovered question until it is answered or deleted.
        let awaitingLog = log === undefined;
        let source = recovered;
        recoveredPartialWatches.set(
            key,
            $effect.root(() => {
                $effect(() => {
                    const chat = findChat(ref);
                    if (!chat || chatWindow(ref)?.omittedMeta.includes("oocLog")) return;
                    if (awaitingLog) {
                        awaitingLog = false;
                        const candidate = untrack(() => recoverPartial(ref, state, chat.oocLog ?? {}));
                        if (candidate) source = candidate;
                    }
                    const recoveredId = state.streamingExchangeId;
                    if (!recoveredId) return stopPartialWatch(key);
                    chatInstallVersion(ref);
                    const held = confirmedRevision(ref);
                    const exchange = exchangeOf(ref, recoveredId);
                    // Older drafts have no revision until we observe their question.
                    if (exchange) source.observed ??= held;
                    if (!finishedPartial(held, source.revision ?? source.observed, exchange)) return;
                    untrack(() => {
                        clearPartial(ref, recoveredId, source);
                        if (state.error?.exchangeId === recoveredId && state.error.kind === "stopped")
                            state.error = null;
                        stopPartialWatch(key);
                    });
                });
            }),
        );
    }
    return state;
}

/** Reactive in-memory state for this chat. Change it through the actions, never through the reader. */
export function readOocState(ref: ChatRef): DeepReadonly<OocSessionState> {
    return stateOf(ref);
}

function problem(
    state: OocSessionState,
    kind: LocalOocErrorKind,
    status: "refused" | "failed" = "refused",
    exchangeId?: string,
): OocActionResult {
    return problemWithMessage(state, kind, status, exchangeId, language.ooc[kind]);
}

function bindingProblem(state: OocSessionState, ref: ChatRef, exchangeId?: string): OocActionResult {
    const problems = chatBindingProblems(chatBinding(ref));
    const message = problems.length ? chatBindingRefusalText(problems) : language.ooc.binding;
    return problemWithMessage(state, "binding", "refused", exchangeId, message);
}

function problemWithMessage(
    state: OocSessionState,
    kind: OocErrorKind,
    status: "refused" | "failed",
    exchangeId: string | undefined,
    message: string,
): OocActionResult {
    const error: OocSessionError = { kind, message, ...(exchangeId !== undefined ? { exchangeId } : {}) };
    state.error = error;
    return { status, error };
}

function sameChat(ref: ChatRef, owner: string): boolean {
    return chatOwnerToken(ref.chaId) === owner && isActiveChat(ref);
}

function chatWithLoadedOocLog(ref: ChatRef) {
    return chatWindow(ref)?.omittedMeta.includes("oocLog") ? undefined : findChat(ref);
}

function exchangeOf(ref: ChatRef, id: string): DeepReadonly<OocExchange> | undefined {
    const log = chatWithLoadedOocLog(ref)?.oocLog;
    return log && Object.hasOwn(log, id) ? log[id] : undefined;
}

function copyExchange(exchange: DeepReadonly<OocExchange>): OocExchange {
    const { attached, ...fields } = exchange;
    return { ...fields, ...(attached ? { attached: [...attached] } : {}) };
}

/** Admission before loading, repeated after loading except for this call's own reservation. */
function guard(ref: ChatRef, ownFlight?: Flight): LocalOocErrorKind | null {
    const char = characterList().find((char) => char.chaId === ref.chaId);
    if (!isActiveChat(ref) || !char) return "chatGone";
    if (char.type === "group") return "group";
    if (isChatBusy(ref)) return "busy";
    const flight = flights.get(chatStatusKey(ref));
    if (flight && flight !== ownFlight) return "inFlight";
    if (!ownFlight) return null;
    if (!chatBinding(ref)?.ok) return "binding";
    // Both read the chat's version snapshot from the cache, which `runQuestion` loaded before this
    // step; neither may await here, between the reservation and the question's write.
    if (resolvedEffectiveCharacterNow(ref).missingVersionId !== undefined) return "characterVersionGone";
    if (refuseOrphanedOverrides(ref)) return "loreOrphans";
    if (findDynamicSlotMismatch(ref)) return "dynamicSlotPreferenceMismatch";
    const anchor = findChat(ref)?.oocSegment?.anchorMessageId;
    if (anchor != null && !heldMessageById(ref, anchor)) return "anchorGone";
    return null;
}

/** Stores a new question before asking the server to assemble its OOC prompt. */
export function askOoc(ref: ChatRef, question: string): Promise<OocActionResult> {
    return runQuestion({ ...ref }, { question });
}

/** Reuses an unanswered exchange of the current segment, with a fresh preview and reply request. */
export function retryOoc(ref: ChatRef, exchangeId: string): Promise<OocActionResult> {
    return runQuestion({ ...ref }, { exchangeId });
}

async function runQuestion(
    ref: ChatRef,
    input: { question: string } | { exchangeId: string },
): Promise<OocActionResult> {
    const owner = chatOwnerToken(ref.chaId);
    const state = stateOf(ref);
    const retryId = "exchangeId" in input ? input.exchangeId : undefined;
    const refusal = guard(ref);
    if (refusal) return problem(state, refusal, "refused", retryId);
    // A withheld plugin marked as needed for auxiliary requests refuses the question before the
    // flight is reserved, a retry's partial answer is cleared or an exchange is stored. The direct
    // server route never reaches `requestChatData`, so admission is where both routes are refused.
    const auxRefusal = auxRequestRefusal();
    if (auxRefusal) return problemWithMessage(state, "pluginsWithheld", "refused", retryId, auxRefusal);

    // Reserve synchronously: a second call cannot pass while the first is awaiting its chat load.
    const key = chatStatusKey(ref);
    stopPartialWatch(key);
    const flight: Flight = { controller: new AbortController(), exchangeId: retryId };
    flights.set(key, flight);
    state.busy = true;
    state.error = null;
    if (!retryId) {
        state.streamingText = "";
        state.streamingExchangeId = null;
    }
    const epoch = getResourceEpoch();
    flight.persist = () => {
        if (epoch === getResourceEpoch() && sameChat(ref, owner) && flights.get(key) === flight)
            savePartial(ref, state);
    };
    const release = pinChat(ref);
    try {
        await ensureChatLoaded(ref);
        // The guard below checks a pinned chat against its version snapshot without awaiting.
        if (overrideOwnerUnloaded(ref)) await loadOverrideOwner(ref);
        if (flight.controller.signal.aborted) return problem(state, "stopped", "failed", flight.exchangeId);
        if (!sameChat(ref, owner) || !findChat(ref)) return problem(state, "chatGone", "refused", retryId);
        const refusal = guard(ref, flight);
        if (refusal) {
            return refusal === "binding"
                ? bindingProblem(state, ref, retryId)
                : problem(state, refusal, "refused", retryId);
        }
        const chat = findChat(ref)!;

        if ("exchangeId" in input) {
            const exchange = exchangeOf(ref, input.exchangeId);
            if (!exchange) return problem(state, "oocExchangeGone", "refused", input.exchangeId);
            if (exchange.segment !== chat.oocSegment?.id || exchange.answer !== undefined) {
                if (exchange.answer !== undefined) clearPartial(ref, input.exchangeId);
                return problem(state, "retryUnavailable", "refused", input.exchangeId);
            }
        } else {
            const segment = chat.oocSegment ?? { id: uuid(), anchorMessageId: chat.message.at(-1)?.chatId ?? null };
            if (!chat.oocSegment) setChatMeta(ref, { oocSegment: segment });
            const picks = state.picks.filter((id) => {
                const exchange = exchangeOf(ref, id);
                return exchange && exchange.segment !== segment.id;
            });
            const log: OocLog = Object.fromEntries(
                Object.entries(chat.oocLog ?? {}).map(([id, exchange]) => [id, copyExchange(exchange)]),
            );
            const removals = oocPrune(log, segment, picks);
            if (removals === null || Object.keys(log).length >= MAX_OOC_EXCHANGES + OOC_LOG_CONCURRENCY_SLACK)
                return problem(state, "pruneFull");
            const exchange: OocExchange = {
                id: uuid(),
                segment: segment.id,
                anchorMessageId: segment.anchorMessageId,
                question: input.question,
                time: Date.now(),
                ...(picks.length ? { attached: picks } : {}),
            };
            if (oocExchangeError(exchange.id, exchange)) return problem(state, "tooLarge");
            // Keep saved exchanges until an answer can be committed. The bounded concurrency
            // allowance holds unanswered submissions without evicting history on failure.
            mergeChatMeta(ref, "oocLog", { [exchange.id]: exchange });
            state.picks = [];
            flight.exchangeId = exchange.id;
        }
        let savedPartial: { key: string; raw: string | null; text: string } | null = null;
        if (retryId) {
            const partialKey = partialPrefix(ref) + retryId;
            let raw: string | null = null;
            try {
                raw = localStorage.getItem(partialKey);
            } catch {
                raw = null;
            }
            if (raw !== null || (state.streamingExchangeId === retryId && state.streamingText !== "")) {
                savedPartial = {
                    key: partialKey,
                    raw,
                    text: state.streamingExchangeId === retryId ? state.streamingText : "",
                };
            }
            clearPartial(ref, retryId);
        }
        state.streamingText = "";
        state.streamingExchangeId = flight.exchangeId!;
        const outcome = await answerQuestion(ref, owner, state, flight);
        if (savedPartial && outcome.status !== "done" && outcome.error.kind === "dynamicSlotPreferenceMismatch") {
            try {
                if (savedPartial.raw !== null) localStorage.setItem(savedPartial.key, savedPartial.raw);
            } catch {
                /* Ignore storage errors on partial restore. */
            }
            if (savedPartial.text) {
                state.streamingExchangeId = retryId!;
                state.streamingText = savedPartial.text;
            }
        }
        return outcome;
    } catch {
        return problem(
            state,
            flight.controller.signal.aborted ? "stopped" : !sameChat(ref, owner) ? "chatGone" : "previewFailed",
            "failed",
            flight.exchangeId,
        );
    } finally {
        if (flights.get(key) === flight) flights.delete(key);
        state.busy = false;
        release();
    }
}

async function answerQuestion(
    ref: ChatRef,
    owner: string,
    state: OocSessionState,
    flight: Flight,
): Promise<OocActionResult> {
    const id = flight.exchangeId!;
    const signal = flight.controller.signal;
    const releaseSend = beginLocalSend(ref);
    if (!releaseSend) return problem(state, "busy", "refused", id);
    const held = () => sameChat(ref, owner);
    let response: Promise<requestDataResponse> | undefined;
    try {
        const binding = chatBinding(ref);
        if (!binding?.ok) return bindingProblem(state, ref, id);
        const scope = chatContextIds(binding.ids);
        const epoch = getResourceEpoch();
        if (epoch) {
            const model = getModelInfoForMode("model", scope);
            if (model.format !== LLMFormat.Plugin && model.format !== LLMFormat.WebLLM) {
                const hooks = await registeredHooks(scope);
                if (
                    !hooks.replacers.beforeRequest &&
                    !hooks.replacers.afterRequest &&
                    !hooks.interceptors &&
                    !hooks.scripts.length &&
                    !hooks.providers.length &&
                    !hooks.mcpTools.length
                ) {
                    const { discarded, refused } = await waitForResourceFlush(flushResources(), signal);
                    if (!held() || getResourceEpoch() !== epoch) return problem(state, "chatGone", "failed", id);
                    if (discarded.some(affectsChat(ref)) || refused.some(affectsChat(ref))) {
                        return problem(state, "saveFailed", "failed", id);
                    }
                    const result = await requestServerOoc(ref, id, scope, model, signal, held);
                    if (result.kind === "answer") response = result.answer;
                    if (result.kind === "error") {
                        if (!held()) return problem(state, "chatGone", "failed", id);
                        const code = callerErrorCodes.find((value) => value === result.code);
                        if (code) return problem(state, code, "failed", id);
                        if (result.code === "chatGone") return problem(state, "chatGone", "failed", id);
                        if (result.code === "chatBusy") return problem(state, "busy", "refused", id);
                        if (result.code === "chatLoreOverrideOrphaned")
                            return problem(state, "loreOrphans", "refused", id);
                        if (result.code === "characterVersionGone")
                            return problem(state, "characterVersionGone", "refused", id);
                        if (result.code === "chatBindingIncomplete" || result.code === "chatBindingMismatch") {
                            return problemWithMessage(state, "binding", "refused", id, result.message);
                        }
                        const kind = result.code === "requestFailed" ? "requestFailed" : "previewFailed";
                        return problemWithMessage(state, kind, "failed", id, result.message);
                    }
                }
            }
        }

        if (!response) {
            if (signal.aborted) return problem(state, "stopped", "failed", id);
            if (!held()) return problem(state, "chatGone", "failed", id);
            const { outcome, terminal } = await runServerJob(
                ref,
                { kind: "preview", label: "send", context: { oocExchangeId: id }, callerErrorCodes },
                { signal },
            );
            if (signal.aborted) return problem(state, "stopped", "failed", id);
            if (outcome !== "started" && outcome !== "replayed") return problem(state, "previewFailed", "failed", id);
            if (terminal && terminal !== "lost" && terminal.type === "error") {
                for (const code of callerErrorCodes) {
                    if (terminal.code === code) return problem(state, code, "failed", id);
                }
                if (terminal.code === "characterVersionGone") {
                    return problem(state, "characterVersionGone", "refused", id);
                }
            }
            if (!terminal || terminal === "lost" || terminal.type !== "done" || terminal.stopped) {
                return problem(state, "previewFailed", "failed", id);
            }
            const result = terminal.result;
            if (!isPlainObject(result) || !Array.isArray(result.messages)) {
                return problem(state, "previewFailed", "failed", id);
            }
            if (result.ooc !== true) return problem(state, "olderServer", "failed", id);
            if (!held()) return problem(state, "chatGone", "failed", id);
            releaseSend();
            response = requestChatData(
                {
                    formated: result.messages,
                    chatRef: ref,
                    chatOwner: owner,
                    bias: {},
                    tools: [],
                    noMultiGen: true,
                    useStreaming: true,
                },
                "model",
                signal,
            );
        }
    } finally {
        releaseSend();
    }

    let answer: string;
    try {
        answer = await readAnswer(await response, state, flight);
    } catch (error) {
        if (signal.aborted) return problem(state, "stopped", "failed", id);
        if (!held()) return problem(state, "chatGone", "failed", id);
        return problemWithMessage(
            state,
            "requestFailed",
            "failed",
            id,
            error instanceof Error ? error.message : String(error),
        );
    }
    if (signal.aborted) return problem(state, "stopped", "failed", id);
    if (!sameChat(ref, owner)) return problem(state, "chatGone", "failed", id);
    const stored = exchangeOf(ref, id);
    if (!stored) return problem(state, "oocExchangeGone", "failed", id);
    if (stored.answer !== undefined) {
        clearPartial(ref, id);
        alertReloadNotice(language.ooc.alreadyAnswered);
        return problem(state, "alreadyAnswered", "refused", id);
    }
    const exchange = { ...copyExchange(stored), answer };
    if (oocExchangeError(id, exchange)) return problem(state, "tooLarge", "failed", id);
    const scope = beginMutationScope();
    try {
        if (!sameChat(ref, owner)) return problem(state, "saveFailed", "failed", id);
        const chat = findChat(ref)!;
        const log = Object.fromEntries(Object.entries(chat.oocLog ?? {}).filter(([key]) => key !== id)) as OocLog;
        const removals = oocPrune(log, chat.oocSegment, exchange.attached ?? []);
        if (removals === null) return problem(state, "pruneFull", "failed", id);
        mergeChatMeta(ref, "oocLog", { [id]: exchange }, removals, id);
        // Keep the pin and full answer until saving confirms this chat still holds it.
        const { discarded, refused } = await waitForResourceFlush(flushResources({ scope }), signal);
        const affected = affectsChat(ref);
        if (
            signal.aborted ||
            discarded.some(affected) ||
            refused.some(affected) ||
            !sameChat(ref, owner) ||
            exchangeOf(ref, id)?.answer !== answer
        ) {
            return problem(state, "saveFailed", "failed", id);
        }
        for (const removed of removals) clearPartial(ref, removed);
    } catch {
        return problem(state, "saveFailed", "failed", id);
    }
    clearPartial(ref);
    state.error = null;
    return { status: "done", exchangeId: id };
}

function affectsChat(ref: ChatRef) {
    return (key: string) => {
        const normalized = key.replaceAll("\u0000", "/");
        return (
            normalized === `chats/${ref.chaId}/${ref.chatId}` ||
            normalized === `chats/${ref.chaId}` ||
            normalized === `characters/${ref.chaId}`
        );
    };
}

async function readAnswer(response: requestDataResponse, state: OocSessionState, flight: Flight): Promise<string> {
    if (response.type === "fail") throw new Error(response.result);
    if (response.type !== "streaming") {
        const answer =
            response.type === "multiline" ? response.result.map(([, text]) => text).join("\n") : response.result;
        if (!flight.controller.signal.aborted) {
            state.streamingText = answer;
            flight.persist?.();
        }
        return answer;
    }
    const reader = response.result.getReader();
    flight.reader = reader;
    let answer = "";
    // Each chunk is the entire answer so far. Save the first immediately, then only the latest
    // snapshot each interval. Flush a final change before releasing the stream, even on failure.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    const flush = () => {
        if (!pending) return;
        pending = false;
        flight.persist?.();
    };
    const checkpoint = () => {
        timer = undefined;
        if (!pending) return;
        flush();
        timer = setTimeout(checkpoint, 250);
    };
    window.addEventListener("pagehide", flush);
    flight.controller.signal.addEventListener("abort", flush);
    try {
        if (flight.controller.signal.aborted) void reader.cancel().catch(() => {});
        while (!flight.controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done || flight.controller.signal.aborted) break;
            // Legacy providers also send plain strings, despite the stream's declared object type.
            answer = typeof value === "string" ? value : (value[Object.keys(value)[0]] ?? "");
            state.streamingText = answer;
            pending = true;
            if (timer === undefined) checkpoint();
        }
        return answer;
    } finally {
        clearTimeout(timer);
        window.removeEventListener("pagehide", flush);
        flight.controller.signal.removeEventListener("abort", flush);
        flush();
        flight.reader = undefined;
        reader.releaseLock();
    }
}

/** Stops both the preview job and the reply request; partial text stays visible but is never stored. */
export function stopOoc(ref: ChatRef): void {
    const flight = flights.get(chatStatusKey(ref));
    if (!flight) return;
    problem(stateOf(ref), "stopped", "failed", flight.exchangeId);
    flight.controller.abort();
    void flight.reader?.cancel().catch(() => {});
}

/** Pins maintenance writes too, and refuses a chat replaced while it was being loaded. */
async function editSession(
    ref: ChatRef,
    needs: "oocLog" | "tail",
    edit: (state: OocSessionState) => OocActionResult,
): Promise<OocActionResult> {
    const owner = chatOwnerToken(ref.chaId);
    const state = stateOf(ref);
    const release = pinChat(ref);
    try {
        if (needs === "tail") {
            await ensureChatTailLoaded(ref);
        } else {
            await ensureChatWindowLoaded(ref);
            if (!sameChat(ref, owner)) return problem(state, "chatGone");
            await ensureChatMetaLoaded(ref, ["oocLog"]);
        }
        if (!sameChat(ref, owner) || !findChat(ref)) return problem(state, "chatGone");
        // A concurrent jump can replace the tail before this continuation runs.
        if (needs === "tail" && chatWindow(ref)?.hasNewer) return problem(state, "updateFailed", "failed");
        return edit(state);
    } catch {
        return problem(state, sameChat(ref, owner) ? "updateFailed" : "chatGone", "failed");
    } finally {
        release();
    }
}

/** Starts a new segment at the newest stored message; earlier exchanges remain in the log. */
export async function refreshOoc(ref: ChatRef): Promise<OocActionResult> {
    ref = { ...ref };
    if (flights.has(chatStatusKey(ref))) return problem(stateOf(ref), "inFlight");
    return editSession(ref, "tail", (state) => {
        if (flights.has(chatStatusKey(ref))) return problem(state, "inFlight");
        setChatMeta(ref, {
            oocSegment: { id: uuid(), anchorMessageId: findChat(ref)!.message.at(-1)?.chatId ?? null },
        });
        state.error = null;
        return { status: "done" };
    });
}

/** Removes one exchange, including an attached one, and stops it first if this tab is answering it. */
export function deleteOocExchange(ref: ChatRef, id: string): Promise<OocActionResult> {
    ref = { ...ref };
    if (flights.get(chatStatusKey(ref))?.exchangeId === id) stopOoc(ref);
    return editSession(ref, "oocLog", (state) => {
        if (!isOocId(id)) return problem(state, "oocExchangeGone", "refused", id);
        if (flights.get(chatStatusKey(ref))?.exchangeId === id) stopOoc(ref);
        mergeChatMeta(ref, "oocLog", {}, [id]);
        clearPartial(ref, id);
        state.picks = state.picks.filter((pick) => pick !== id);
        return { status: "done", exchangeId: id };
    });
}

export type OocRemovalPlan = {
    ref: ChatRef;
    owner: string;
    ids: readonly string[];
};

/** Capture exactly the earlier exchanges the confirmation describes. The caller pins across the dialog. */
export function captureOocRemoval(ref: ChatRef): OocRemovalPlan {
    const chat = chatWithLoadedOocLog(ref);
    return {
        ref: { ...ref },
        owner: chatOwnerToken(ref.chaId),
        ids: Object.values(chat?.oocLog ?? {})
            .filter((exchange) => exchange.segment !== chat?.oocSegment?.id)
            .map((exchange) => exchange.id),
    };
}

/** Removes only the confirmed exchanges, even if the current segment changed while waiting. */
export function clearOocLog(plan: OocRemovalPlan): Promise<OocActionResult> {
    const ref = { ...plan.ref };
    const owner = plan.owner;
    const removals = [...plan.ids];
    if (!sameChat(ref, owner)) return Promise.resolve(problem(stateOf(ref), "chatGone"));
    return editSession(ref, "oocLog", (state) => {
        if (!sameChat(ref, owner)) return problem(state, "chatGone");
        if (removals.length === 0) return { status: "done" };
        const activeId = flights.get(chatStatusKey(ref))?.exchangeId;
        if (activeId && removals.includes(activeId)) stopOoc(ref);
        mergeChatMeta(ref, "oocLog", {}, removals);
        for (const id of removals) clearPartial(ref, id);
        state.picks = state.picks.filter((id) => !removals.includes(id));
        return { status: "done" };
    });
}

/** Toggles a loaded earlier-segment exchange as an attachment for the next question. */
export function toggleOocAttachment(ref: ChatRef, id: string): OocActionResult {
    const state = stateOf(ref);
    const exchange = exchangeOf(ref, id);
    if (!exchange || exchange.segment === findChat(ref)?.oocSegment?.id) {
        return problem(state, "attachmentUnavailable", "refused", id);
    }
    state.picks = state.picks.includes(id) ? state.picks.filter((pick) => pick !== id) : [...state.picks, id];
    return { status: "done", exchangeId: id };
}

/** Earlier segments by their first exchange time, current last (even empty); exchanges by time then id. */
export function readOocSegments(ref: ChatRef): OocSegmentView[] {
    const chat = chatWithLoadedOocLog(ref);
    const current = chat?.oocSegment;
    const groups = new Map<string, OocSegmentView & { exchanges: DeepReadonly<OocExchange>[] }>();
    const exchanges = Object.values(chat?.oocLog ?? {}).sort(
        (a, b) => a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    for (const exchange of exchanges) {
        let group = groups.get(exchange.segment);
        if (!group) {
            group = { id: exchange.segment, current: false, exchanges: [] };
            groups.set(exchange.segment, group);
        }
        group.exchanges.push(exchange);
    }
    const segments = [...groups.values()].filter((segment) => segment.id !== current?.id);
    if (current) segments.push({ id: current.id, current: true, exchanges: groups.get(current.id)?.exchanges ?? [] });
    return segments;
}

export type OocAnchorKnowledge =
    { kind: "none" | "unknown" | "gone" | "presentCountUnknown" } | { kind: "present"; messagesAfter: number };

/** Detached preview rows establish existence, but carry no absolute transcript position. */
export function oocAnchorKnowledge(ref: ChatRef): OocAnchorKnowledge {
    const chat = findChat(ref);
    const coordinates = chatCoordinates(ref);
    if (!chat || !coordinates) return { kind: "unknown" };
    if (!chat.oocSegment) return { kind: "none" };
    const anchor = chat.oocSegment.anchorMessageId;
    if (anchor == null) return { kind: "present", messagesAfter: coordinates.totalMessages };
    const index = messagePositionOf(ref, anchor);
    if (index >= 0)
        return {
            kind: "present",
            messagesAfter: Math.max(0, coordinates.totalMessages - coordinates.startIndex - index - 1),
        };
    if (coordinates.partial && heldMessageById(ref, anchor)) return { kind: "presentCountUnknown" };
    return { kind: coordinates.partial ? "unknown" : "gone" };
}

/** Null means the unloaded transcript cannot establish whether the anchor still exists. */
export function oocAnchorExists(ref: ChatRef): boolean | null {
    const state = oocAnchorKnowledge(ref);
    return state.kind === "unknown" ? null : state.kind !== "gone";
}

/** Unknown positions never turn a loaded-window count into a whole-chat count. */
export function oocMessagesAfterAnchor(ref: ChatRef): number | null {
    const state = oocAnchorKnowledge(ref);
    if (state.kind === "none") return chatCoordinates(ref)?.totalMessages ?? null;
    return state.kind === "present" ? state.messagesAfter : null;
}
