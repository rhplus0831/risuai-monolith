import { SvelteMap } from "svelte/reactivity";
import type { MessageTranslation } from "../../../shared/database.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import {
    isMessageTranslation,
    storedTranslation,
    translationTextHash,
} from "../../../shared/translation/messageTranslation.ts";
import {
    isTranslateMessageAnswer,
    TRANSLATE_MESSAGE_PATH,
    translateMessageCancelPath,
    type TranslateMessageBody,
} from "../../../shared/translation/route.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import { language } from "src/lang";
import { alertError, alertConfirm } from "../alert";
import { auxRequestRefusal } from "../plugins/devicePlugins";
import { chatDisplayIds } from "../storage/chatBinding.svelte";
import {
    type ChatRef,
    heldChatRevision,
    heldMessageById,
    isMessageLocked,
    setMessageTranslation,
} from "../storage/chatStore.svelte";
import { epochMismatch, getResourceEpoch } from "../storage/resourceClient";
import { waitForResourceFlush } from "../storage/resourceFlushWait";
import { flushResources, GenerationBlockedError } from "../storage/resourceSync.svelte";
import { authFetch } from "../storage/serverAuth";
import { settings } from "../storage/settingsViews.svelte";
import sendSound from "../../etc/send.mp3";
import { createTranslationSlots } from "./translationSlots";
import {
    onTranslationRunEnd,
    runningTranslationRuns,
    translationRunFor,
    type TranslationRunEnd,
} from "./translationRuns.svelte";

/**
 * The tab side of the stored translation: with the LLM translator on
 * `llmTranslationTarget: "message"`, a chat row shows its message's stored translation
 * (`Message.translation`, fresh by its source hash), asks the server runner for one
 * (`POST /api/translate/message`), and writes a hand edit (`setMessageTranslation`, `edited: true`).
 * The answer is not shown by itself: the row shows the held message, which the chat's resource
 * refresh brings up to date, and the request stays pending until it does (bounded). The server's runs
 * of every tab and device come from the live-update feed (`translationRuns.svelte.ts`).
 */

// Each POST stays open for the run. Leave room for saves, reads and renders on HTTP/1.1.
const acquireStoredSlot = createTranslationSlots(2);
/** One deadline for the queue, authentication and response, including the body. */
const ANSWER_TIMEOUT_MS = 21 * 60 * 1000;
/** How long a request stays pending after its answer, waiting for the chat refresh to bring the translation. */
const SYNC_WAIT_MS = 15 * 1000;
const SYNC_POLL_MS = 100;

const messageKey = (ref: ChatRef, messageId: string) => `${ref.chaId}\u0000${ref.chatId}\u0000${messageId}`;

/**
 * What this tab's request for a message is doing. `waiting`: from its start through the save and the
 * queue for one of this tab's two slots. `running`: since `startedAt` (this tab's clock), from the
 * POST's dispatch until the request settles, the wait for the held translation included; a follow
 * runs from its start, since the server already runs it.
 */
type StoredTranslationRequest = {
    characterId: string;
    chatId: string;
    messageId: string;
    queuedAt: number;
} & ({ kind: "waiting" } | { kind: "running"; startedAt: number });

/** An active stored translation across chats/devices, from the feed or this tab's pending requests. */
export interface ActiveStoredTranslation {
    key: string;
    characterId: string;
    chatId: string;
    messageId: string;
    kind: "waiting" | "running";
    /** Tab-clock start time when running, or queue time when waiting (for stable ordering). */
    startedAt: number;
    part?: { index: number; total: number };
    retry?: number;
}

/**
 * What a row shows of its message's translation: a server run from the feed (with the provider
 * request it is on, `part`, and its re-sent attempts, `retry`), this tab's request, or the last failure.
 */
export type StoredTranslationStatus =
    | { kind: "waiting" }
    | { kind: "running"; startedAt: number; part?: { index: number; total: number }; retry?: number }
    | { kind: "failed"; force: boolean };

/** The failure of the message's last request in this tab, and what the message held when it failed. */
interface StoredTranslationFailure {
    force: boolean;
    /** What the failed request could replace (`TranslateMessageBody.replaces`), for its Retry. */
    replaces: string | null;
    agreedBefore: AgreedBefore;
    sourceHash: string;
    /** The held translation's `translatedAt` at the failure, null when it held none. */
    translatedAt: number | null;
}

/** Hand edits the user agreed to replace before the server named a newer one: this tab can still hold one of them. */
type AgreedBefore = readonly (string | null | undefined)[];

/**
 * Messages with a request running in this tab and its phase (reactive: a remounted row still shows
 * the loading state). A message is pending while it has an entry.
 */
const requests = new SvelteMap<string, StoredTranslationRequest>();
/** The last failed request per message; a new request for the message clears it (reactive). */
const failures = new SvelteMap<string, StoredTranslationFailure>();
const inFlight = new Map<string, Promise<boolean>>();

/**
 * This tab's request for a message, as a cancel sees it. Until its POST is dispatched it can be
 * withdrawn: it settles at once, says nothing more, and never dispatches.
 */
interface StoredTranslationAttempt {
    readonly follow: boolean;
    /** The POST went out; a question after its answer makes the request undispatched again. */
    dispatched: boolean;
    withdrawn: boolean;
    /** Aborts the slot wait and the authentication of the current POST (set once it has a controller). */
    abort: (() => void) | null;
    withdraw(): void;
}
const attempts = new Map<string, StoredTranslationAttempt>();
/** The abort reason of a withdrawn request. */
const WITHDRAWN = new Error("The translation request was withdrawn");
/**
 * Messages whose newer hand-off arrived while this tab's request was running (a Continue's):
 * that request may have joined the older run, so another follows once it settles.
 */
const followAgain = new Map<string, StoredTranslationFollow>();

/** A request that follows a server hand-off, and how it reports a failure. */
export interface StoredTranslationFollow {
    /** Shows a failure (the job channel queues it behind any question it shows). */
    report(message: string): void;
}
/** The rows' explicit show/hide choices by message (reactive; kept across a row's remount). */
const choices = new SvelteMap<string, boolean>();

/** Whether the LLM translator works on stored translations (`llmTranslationTarget: "message"`). Tracked. */
export function usesStoredTranslation(): boolean {
    return (
        settings.memoryTranslateMedia.translatorType === "llm" &&
        settings.memoryTranslateMedia.llmTranslationTarget === "message"
    );
}

/** The message's stored translation while it is fresh (an empty text included), else null. */
export function freshTranslation(message: {
    readonly data: string;
    readonly translation?: unknown;
}): DeepReadonly<MessageTranslation> | null {
    return storedTranslation(message) !== null && isMessageTranslation(message.translation)
        ? message.translation
        : null;
}

/** The held message (tracked: the held chats are deep state). */
export function heldMessage(ref: ChatRef, messageId: string) {
    return heldMessageById(ref, messageId);
}

/** Whether a translation of the message is being requested in this tab. Tracked. */
export function isStoredTranslationPending(ref: ChatRef, messageId: string): boolean {
    return requests.has(messageKey(ref, messageId));
}

const heldTranslatedAt = (message: { readonly translation?: unknown }) =>
    isMessageTranslation(message.translation) ? message.translation.translatedAt : null;

/**
 * The row's status: a server run of the message from the feed (whoever started it, also over this
 * tab's waiting request or a failure), else this tab's request for the message, else its last
 * failure while it still applies (the message is not pending, and its text and held translation are
 * the ones the request failed on, so an edit or a translation from elsewhere hides it); null
 * otherwise. Tracked.
 */
export function storedTranslationStatus(ref: ChatRef, messageId: string): StoredTranslationStatus | null {
    const run = translationRunFor(ref, messageId);
    if (run) {
        return {
            kind: "running",
            startedAt: run.startedAt,
            ...(run.part ? { part: run.part } : {}),
            ...(run.retry ? { retry: run.retry } : {}),
        };
    }
    const key = messageKey(ref, messageId);
    const request = requests.get(key);
    if (request) {
        return request.kind === "running" ? { kind: "running", startedAt: request.startedAt } : { kind: "waiting" };
    }
    const failure = failures.get(key);
    if (!failure) return null;
    const message = heldMessage(ref, messageId);
    if (
        !message ||
        translationSourceHash(message.data) !== failure.sourceHash ||
        heldTranslatedAt(message) !== failure.translatedAt
    ) {
        return null;
    }
    return { kind: "failed", force: failure.force };
}

/**
 * Every active stored translation across chats and devices: server runs from the live feed
 * (newest run per message) plus this tab's pending requests not yet listed on the feed. Tracked.
 */
export function activeStoredTranslations(): ActiveStoredTranslation[] {
    const byKey = new Map<string, ActiveStoredTranslation>();
    for (const run of runningTranslationRuns()) {
        const key = `${run.characterId}\u0000${run.chatId}\u0000${run.messageId}`;
        byKey.set(key, {
            key,
            characterId: run.characterId,
            chatId: run.chatId,
            messageId: run.messageId,
            kind: "running",
            startedAt: run.startedAt,
            ...(run.part ? { part: run.part } : {}),
            ...(run.retry ? { retry: run.retry } : {}),
        });
    }
    for (const [key, request] of requests) {
        if (byKey.has(key)) continue;
        byKey.set(key, {
            key,
            characterId: request.characterId,
            chatId: request.chatId,
            messageId: request.messageId,
            kind: request.kind,
            startedAt: request.kind === "running" ? request.startedAt : request.queuedAt,
        });
    }
    return [...byKey.values()];
}

/** Forgets the message's failed request (the row's dismiss). */
export function dismissStoredTranslationFailure(ref: ChatRef, messageId: string) {
    failures.delete(messageKey(ref, messageId));
}

/** The row's explicit choice to show (true) or hide (false) the translation; null when it made none. Tracked. */
export function storedTranslationChoice(ref: ChatRef, messageId: string): boolean | null {
    return choices.get(messageKey(ref, messageId)) ?? null;
}

/** Tab-local override of chat auto-display, retained across row remounts; does not request or persist a translation. */
export function setStoredTranslationChoice(ref: ChatRef, messageId: string, show: boolean) {
    choices.set(messageKey(ref, messageId), show);
}

/**
 * Asks the server runner to translate the message (`force`: even when a fresh translation is
 * stored). One request per message at a time in this tab: a second call returns the running one.
 * Alerts on failure; resolves true when the translation is stored (and held, unless the refresh is
 * still late). A failure of the translation itself (transport, deadline, an error status, a malformed
 * answer), not a refusal, also stays for the row (`storedTranslationStatus`) until a new request for
 * the message or a dismiss.
 *
 * Manual requests and follows share two slots per tab. The 21-minute exchange deadline includes
 * waiting for a slot, authentication and the response body.
 * Authentication that finishes after the exchange deadline does not dispatch the request.
 * It carries the resource epoch, and a 412 with
 * `error: "EpochMismatch"` delegates to restore handling without another alert. Leaving the tab
 * or timing out does not cancel `server/src/translation/runner.ts`'s detached run.
 *
 * `replaces`, with `force`: the translation the user agreed to replace (`translationTextHash`). Without it,
 * what the message's failed request could replace (a Retry), else the held translation. Any other hand edit
 * stays: the tab alerts when it holds one, and asks when the server refuses because of one.
 *
 * `follow`: the server already runs it (a send's hand-off). The request joins that run (an unforced
 * request for a message in flight), so the tab gets its result or failure, reported through
 * `follow.report`. It skips the save barrier and the stability checks (the server translates its
 * own copy, which the job just wrote; the next send's job may already block a save) and says
 * nothing when the text changed. If the run ended before the request arrives, the answer is the
 * stored translation (`fresh`) or the failure of a run that a token limit cut off, which was paid; else
 * the request starts a run of its own (a failed run is tried once more). A follow while a request for the
 * message runs follows again once it settles (it may have joined an older text's run); the message stays
 * pending meanwhile.
 *
 * A run cancelled on the server (`cancelStoredTranslation`, here or elsewhere) settles the request
 * false without an alert, a failure, or a sound. A `cancelled` end on the feed withdraws a follow
 * that has not dispatched its POST yet and drops a pending follow-again, so neither starts the
 * cancelled translation again.
 */
export function requestStoredTranslation(
    ref: ChatRef,
    messageId: string,
    options: { force: boolean; replaces?: string | null; follow?: StoredTranslationFollow },
): Promise<boolean> {
    const key = messageKey(ref, messageId);
    const running = inFlight.get(key);
    if (running) {
        if (options.follow) {
            followAgain.set(key, options.follow);
        }
        return running;
    }
    const target = { chaId: ref.chaId, chatId: ref.chatId };
    let settleWithdrawn!: (value: boolean) => void;
    const withdrawn = new Promise<boolean>((resolve) => (settleWithdrawn = resolve));
    const attempt: StoredTranslationAttempt = {
        follow: options.follow !== undefined,
        dispatched: false,
        withdrawn: false,
        abort: null,
        withdraw() {
            if (attempt.withdrawn || attempt.dispatched) return;
            attempt.withdrawn = true;
            attempt.abort?.();
            settleWithdrawn(false);
        },
    };
    // A withdrawn request settles at once; its work goes on (a save under way) without a word or a dispatch.
    const work = Promise.race([
        runRequest(target, messageId, options.force, options.follow ?? null, attempt, options.replaces),
        withdrawn,
    ]).finally(() => {
        inFlight.delete(key);
        attempts.delete(key);
        const again = followAgain.get(key);
        followAgain.delete(key);
        if (again) {
            // Takes the message's place at once, so it stays pending.
            void requestStoredTranslation(target, messageId, { force: false, follow: again });
        } else {
            requests.delete(key);
        }
    });
    inFlight.set(key, work);
    attempts.set(key, attempt);
    return work;
}

/**
 * The row's Cancel: drops the message's follow-again, withdraws this tab's request for it while its
 * POST is not dispatched (saving, queued, or a question open; a save under way continues), and asks
 * the server to cancel its run (`DELETE`) when that POST went out, the request follows a hand-off
 * (the server runs it already, also while the feed is down), or the feed shows a run. The request
 * then settles through its 409 `cancelled`, silently. A server without a run to cancel
 * changes nothing. A failed cancel alerts; a 412 `EpochMismatch` goes to the restore handling.
 */
export async function cancelStoredTranslation(ref: ChatRef, messageId: string): Promise<void> {
    const key = messageKey(ref, messageId);
    followAgain.delete(key);
    const attempt = attempts.get(key);
    const onServer =
        attempt?.dispatched === true || attempt?.follow === true || translationRunFor(ref, messageId) !== null;
    attempt?.withdraw();
    if (!onServer) return;
    try {
        const response = await authFetch(translateMessageCancelPath(ref.chaId, ref.chatId, messageId), {
            method: "DELETE",
            cache: "no-store",
            headers: { [RESOURCE_EPOCH_HEADER]: getResourceEpoch() },
        });
        let answer: { error?: unknown; epoch?: unknown } = {};
        try {
            const parsed: unknown = await response.json();
            if (typeof parsed === "object" && parsed !== null) answer = parsed;
        } catch {}
        if (response.status === 412 && answer.error === "EpochMismatch") {
            epochMismatch(typeof answer.epoch === "string" ? answer.epoch : "");
            return;
        }
        if (!response.ok) {
            alertError(
                language.translationStatus.cancelFailed(
                    typeof answer.error === "string" && answer.error ? answer.error : `HTTP ${response.status}`,
                ),
            );
        }
    } catch (error) {
        alertError(language.translationStatus.cancelFailed(error instanceof Error ? error.message : String(error)));
    }
}

/**
 * A run's end from the feed. `cancelled`: an undispatched follow and a follow-again would start the
 * translation again, so they go (this tab's own manual request stays). `failed` of a run this tab
 * saw running, while this tab has no request for the message and holds it: kept for the row as a
 * failure, without an alert (the requesting tab alerts), retried forced when the held translation is
 * fresh. A failure the row already shows stays: this tab's own request can settle before the end
 * arrives, and it knows the force it had.
 */
function noteRunEnd(end: TranslationRunEnd) {
    const ref = { chaId: end.characterId, chatId: end.chatId };
    const key = messageKey(ref, end.messageId);
    if (end.outcome === "cancelled") {
        followAgain.delete(key);
        const attempt = attempts.get(key);
        if (attempt?.follow) attempt.withdraw();
        return;
    }
    if (end.outcome !== "failed" || !end.seen || requests.has(key)) return;
    if (storedTranslationStatus(ref, end.messageId)?.kind === "failed") return;
    const held = heldMessage(ref, end.messageId);
    if (!held) return;
    failures.set(key, {
        force: storedTranslation(held) !== null,
        // Nobody agreed here to lose a hand edit.
        replaces: null,
        agreedBefore: [],
        sourceHash: translationSourceHash(held.data),
        translatedAt: heldTranslatedAt(held),
    });
}
onTranslationRunEnd(noteRunEnd);

const sameIds = (a: ReturnType<typeof chatDisplayIds>, b: ReturnType<typeof chatDisplayIds>) =>
    a.presetId === b.presetId && a.modelPresetId === b.modelPresetId && a.personaId === b.personaId;

async function runRequest(
    ref: ChatRef,
    messageId: string,
    force: boolean,
    follow: StoredTranslationFollow | null,
    attempt: StoredTranslationAttempt,
    /** With `force`: the translation the user agreed to replace, by its `translationTextHash`. */
    replaces?: string | null,
    agreedBefore: AgreedBefore = [],
): Promise<boolean> {
    const report = follow ? (message: string) => follow.report(message) : alertError;
    const auxRefusal = auxRequestRefusal();
    if (auxRefusal) {
        report(auxRefusal);
        return false;
    }
    const key = messageKey(ref, messageId);
    const previous = requests.get(key);
    const failed = failures.get(key);
    if (force && replaces === undefined && failed) ({ replaces, agreedBefore } = failed);
    failures.delete(key);
    // A follow that takes over from a request for the message keeps its running time.
    const queuedAt = previous?.queuedAt ?? Date.now();
    requests.set(
        key,
        follow
            ? {
                  characterId: ref.chaId,
                  chatId: ref.chatId,
                  messageId,
                  queuedAt,
                  kind: "running",
                  startedAt: previous?.kind === "running" ? previous.startedAt : Date.now(),
              }
            : { characterId: ref.chaId, chatId: ref.chatId, messageId, queuedAt, kind: "waiting" },
    );
    // Captured before any await: the chat's display ids and the text the user asked to translate.
    const ids = chatDisplayIds(ref);
    if (!ids.presetId || !ids.modelPresetId || !ids.personaId) {
        if (!follow) {
            alertError(language.translationNoContext);
        }
        return false;
    }
    let sourceHash: string | undefined;
    /**
     * Reports a failure of the translation itself and keeps it for the row: the text it failed on
     * (the requested one, or a follow's current one) and the translation then held.
     */
    const fail = (message: string) => {
        report(message);
        const held = heldMessage(ref, messageId);
        if (!held) return;
        failures.set(key, {
            force,
            replaces: replaces ?? null,
            agreedBefore,
            sourceHash: sourceHash ?? translationSourceHash(held.data),
            translatedAt: heldTranslatedAt(held),
        });
    };
    if (!follow) {
        const message = heldMessage(ref, messageId);
        if (!message) {
            return false;
        }
        sourceHash = translationSourceHash(message.data);
        // An edit that arrives from here on is not the one the user agreed to replace.
        if (replaces === undefined) replaces = translationTextHash(message);
        if (!force && message.translation?.edited && message.translation.sourceHash !== sourceHash) {
            const replace = await alertConfirm(language.translationReplaceEdited);
            if (attempt.withdrawn || !replace) return false;
            force = true;
        }

        // The server translates its own copy: save this tab's changes first (the message may be new,
        // or its text edited). This saves every pending change, not only this chat's.
        try {
            const { discarded, refused } = await waitForResourceFlush(flushResources());
            if (attempt.withdrawn) return false;
            if (discarded.includes(`chats/${ref.chaId}/${ref.chatId}`)) {
                alertError(language.translationSourceChanged);
                return false;
            }
            if (refused.includes(`chats/${ref.chaId}/${ref.chatId}`) || refused.includes(`chats/${ref.chaId}`)) {
                alertError(language.serverJob.refusedDraft);
                return false;
            }
        } catch (error) {
            if (attempt.withdrawn) return false;
            if (error instanceof GenerationBlockedError) {
                alertError(language.chatGenerating);
            } else {
                fail(`${language.translationFailed}: ${error instanceof Error ? error.message : error}`);
            }
            return false;
        }
    }

    const body: TranslateMessageBody = {
        characterId: ref.chaId,
        chatId: ref.chatId,
        messageId,
        presetId: ids.presetId,
        modelPresetId: ids.modelPresetId,
        personaId: ids.personaId,
        force,
        ...(force ? { replaces } : {}),
        ...(follow ? { follow: true } : {}),
    };
    const epoch = getResourceEpoch();
    const deadline = Date.now() + ANSWER_TIMEOUT_MS;
    const controller = new AbortController();
    const { signal } = controller;
    attempt.abort = () => controller.abort(WITHDRAWN);
    const timer = setTimeout(() => controller.abort(new Error("No answer in time")), ANSWER_TIMEOUT_MS);
    let release: (() => void) | undefined;
    let response: Response;
    let answer: unknown = null;
    let dispatchRefusal: string | null = null;
    try {
        release = await acquireStoredSlot(signal);
        signal.throwIfAborted();
        if (Date.now() >= deadline) throw new Error("No answer in time");
        // A source edit or binding change can happen during either the save or the queue wait.
        if (!follow) {
            const saved = heldMessage(ref, messageId);
            if (heldChatRevision(ref) === null || !saved || translationSourceHash(saved.data) !== sourceHash) {
                alertError(language.translationSourceChanged);
                return false;
            }
            const agreed = [...agreedBefore, replaces];
            if (force && saved.translation?.edited && !agreed.includes(translationTextHash(saved))) {
                alertError(language.translationEditPreserved);
                return false;
            }
            if (!sameIds(ids, chatDisplayIds(ref))) {
                alertError(language.chatBinding.mismatch);
                return false;
            }
        }
        const expired = new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        const exchange = (async () => {
            const sent = await authFetch(
                TRANSLATE_MESSAGE_PATH,
                {
                    method: "POST",
                    headers: { "content-type": "application/json", [RESOURCE_EPOCH_HEADER]: epoch },
                    body: JSON.stringify(body),
                    cache: "no-store",
                    signal,
                },
                {
                    beforeDispatch: () => {
                        if (attempt.withdrawn) throw WITHDRAWN;
                        if (Date.now() >= deadline) {
                            throw new Error("No answer in time");
                        }
                        dispatchRefusal = auxRequestRefusal();
                        if (dispatchRefusal) throw new Error(dispatchRefusal);
                        attempt.dispatched = true;
                        if (!follow) {
                            requests.set(key, {
                                characterId: ref.chaId,
                                chatId: ref.chatId,
                                messageId,
                                queuedAt,
                                kind: "running",
                                startedAt: Date.now(),
                            });
                        }
                    },
                },
            );
            let parsed: unknown = null;
            try {
                parsed = await sent.json();
            } catch {}
            return { sent, parsed };
        })();
        // A late failure after the deadline won the race is not reported.
        exchange.catch(() => {});
        ({ sent: response, parsed: answer } = await Promise.race([exchange, expired]));
    } catch (error) {
        if (attempt.withdrawn) return false;
        if (dispatchRefusal) report(dispatchRefusal);
        else fail(`${language.translationFailed}: ${error instanceof Error ? error.message : error}`);
        return false;
    } finally {
        clearTimeout(timer);
        release?.();
    }
    const refusal = (typeof answer === "object" && answer !== null ? answer : {}) as {
        error?: unknown;
        epoch?: unknown;
        edit?: unknown;
    };
    if (response.status === 412 && refusal.error === "EpochMismatch") {
        // A restore replaced the data: the app's restore handling takes over.
        epochMismatch(typeof refusal.epoch === "string" ? refusal.epoch : "");
        return false;
    }
    if (!response.ok) {
        const error = typeof refusal.error === "string" ? refusal.error : "";
        if (response.status === 409 && error === "cancelled") {
            // Cancelled on the server, from this tab or another: nothing to report.
            return false;
        }
        if (response.status === 409 && error === "generating") {
            report(language.chatGenerating);
        } else if (response.status === 409 && (error === "staleEditedTranslation" || error === "editedTranslation")) {
            if (!follow) {
                // The run is over: the row waits while the question is open (a cancel withdraws it), and
                // a yes starts a forced request for the hand edit the server named.
                attempt.dispatched = false;
                requests.set(key, {
                    characterId: ref.chaId,
                    chatId: ref.chatId,
                    messageId,
                    queuedAt,
                    kind: "waiting",
                });
                const replace = await alertConfirm(
                    error === "editedTranslation"
                        ? language.translationReplaceEditedElsewhere
                        : language.translationReplaceEdited,
                );
                if (attempt.withdrawn) return false;
                const edit = typeof refusal.edit === "string" ? refusal.edit : null;
                const agreed = force ? [...agreedBefore, replaces] : [];
                if (replace) return runRequest(ref, messageId, true, null, attempt, edit, agreed);
            }
            if (follow) report(language.translationEditStale);
        } else if (response.status === 409 && error === "chatBindingMismatch") {
            report(language.chatBinding.mismatch);
        } else if (response.status === 409 && error === "characterVersionGone") {
            // The chat is pinned to a character version snapshot that is gone.
            report(language.characterVersions.gone);
        } else {
            fail(`${language.translationFailed}: ${error || `HTTP ${response.status}`}`);
        }
        return false;
    }
    if (!isTranslateMessageAnswer(answer)) {
        fail(`${language.translationFailed}: an unexpected answer`);
        return false;
    }
    if (answer.outcome === "ignored") {
        if (!follow) {
            report(language.translationSourceChanged);
        }
        return false;
    }
    if (answer.outcome === "applied" && settings.memoryTranslateMedia.playMessageOnTranslateEnd) {
        new Audio(sendSound).play().catch(() => {});
    }
    await heldCatchesUp(ref, messageId, answer.translation);
    return true;
}

/**
 * Follows the server's translations of a send's messages (the job's `translating` notice):
 * each shows the loading state until its stored translation arrives or its run fails (alerted).
 */
export function followStoredTranslations(ref: ChatRef, messageIds: readonly string[], follow: StoredTranslationFollow) {
    for (const messageId of messageIds) {
        void requestStoredTranslation(ref, messageId, { force: false, follow });
    }
}

/**
 * Waits (bounded) until the held message holds `translation`, or no longer can (gone, or its text
 * changed). The server publishes the write; the chat's refresh installs it when the chat is idle.
 */
async function heldCatchesUp(ref: ChatRef, messageId: string, translation: MessageTranslation) {
    const deadline = Date.now() + SYNC_WAIT_MS;
    while (Date.now() < deadline) {
        const message = heldMessage(ref, messageId);
        if (!message || translationSourceHash(message.data) !== translation.sourceHash) {
            return;
        }
        const held = message.translation;
        if (
            isMessageTranslation(held) &&
            held.sourceHash === translation.sourceHash &&
            held.translatedAt === translation.translatedAt &&
            held.text === translation.text
        ) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, SYNC_POLL_MS));
    }
}

/** A hand edit of a stored translation: the message and the fresh translation as the editor opened them. */
export interface StoredTranslationEdit {
    ref: ChatRef;
    messageId: string;
    /** The source hash when the editor opened: the edit lands only on that text. */
    sourceHash: string;
    /** The translation the editor opened (a detached copy). */
    base: MessageTranslation;
}

/** Opens an edit of the message's fresh stored translation; null when it has none. */
export function beginStoredTranslationEdit(ref: ChatRef, messageId: string): StoredTranslationEdit | null {
    const message = heldMessage(ref, messageId);
    const fresh = message ? freshTranslation(message) : null;
    if (!fresh) {
        return null;
    }
    return {
        ref: { chaId: ref.chaId, chatId: ref.chatId },
        messageId,
        sourceHash: fresh.sourceHash,
        base: JSON.parse(JSON.stringify(fresh)) as MessageTranslation,
    };
}

/**
 * Writes an edited translation (`edited: true`) for the text the editor opened. Alerts and returns
 * false when it is not taken (a generation locks the message, the message is gone, or its text
 * changed since); true means taken and queued, as `setMessageTranslation` says in
 * `src/ts/storage/chatStore.svelte.ts`. The captured source hash fences the write; presetId and
 * targetLanguage stay the base translation's, with a new translatedAt and `edited: true`.
 */
export function saveStoredTranslationEdit(
    edit: StoredTranslationEdit,
    text: string,
    options?: { expectTranslation?: DeepReadonly<MessageTranslation> | null },
): boolean {
    if (isMessageLocked(edit.ref, edit.messageId)) {
        alertError(language.chatGenerating);
        return false;
    }
    if (!heldMessage(edit.ref, edit.messageId)) {
        alertError(language.translationEditStale);
        return false;
    }
    const translation: MessageTranslation = {
        text,
        sourceHash: edit.sourceHash,
        ...(edit.base.presetId !== undefined ? { presetId: edit.base.presetId } : {}),
        targetLanguage: edit.base.targetLanguage,
        translatedAt: Date.now(),
        edited: true,
    };
    const expected = options && Object.hasOwn(options, "expectTranslation") ? options.expectTranslation : edit.base;
    try {
        if (!setMessageTranslation(edit.ref, edit.messageId, translation, expected)) {
            alertError(language.translationEditStale);
            return false;
        }
    } catch (error) {
        alertError(error instanceof Error ? error.message : String(error));
        return false;
    }
    return true;
}
