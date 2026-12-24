import { findChat, onChatRemoved, type ChatRef, type ChatRemoval } from "../storage/chatStore.svelte";
import { v4 as uuidv4 } from "uuid";
import { holdUnloadWarning } from "../storage/resourceSync.svelte";
import { canSelectCharacter } from "../storage/selection.svelte";
import {
    pageDraftJournal,
    type ComposerRecovery,
    type ComposerValue,
    type ComposerMatch,
    type DraftJournal,
} from "../storage/draftJournal";
import type { ReverseDraft } from "./inputTranslation.svelte";
import { composerSendText, sameComposerSnapshot, type ComposerRetry, type SendDraft } from "./sendDraft";
import {
    getInlayMetadata,
    holdInlayClaims,
    releaseInlayClaims,
    inlayClaimIds,
    setInlayClaimSource,
} from "./files/inlays";

/**
 * The chat screen's composers, one per chat (`createComposer`). `input`, `draft`, `translate`, and `files` belong
 * to the shown chat; `switchTo(key)` stashes the previous chat's draft and loads the next one, and
 * `at(key)` routes a delayed write to the chat it captured. Setters track edits; getters never schedule
 * writes, and opening an empty composer is not an edit. A separate text revision invalidates hook
 * results after main or draft text changes, but not translation or attachment changes.
 * Each instance/chat owns the inlays in its files and retained text. Journal sources independently
 * own every unexpired composer value across tabs; destruction flushes and polls that destination
 * before releasing this instance's owners. Late callbacks cannot reclaim a forgotten/destroyed draft.
 *
 * Unsaved typing holds the tab's unload warning until written, cleared or handed off durably. Without
 * a journal everything stays in memory. With one (the screen passes `pageDraftJournal()`), edits
 * are journaled after `debounceMs` (500 ms) of quiet per chat, and every dirty chat flushes on page hide
 * and when the screen is destroyed. A chat has a draft row and a send's hand-off row:
 * Editable writes carry an instance writer id and increasing per-chat version. Clear/send consumes
 * only the last observed version, including another tab's restored draft, never that tab's later edit.
 *
 * - `beginSend` journals the consumed composer at once as the hand-off, with its message id and, when
 *   the caller passes one (an ordinary Send; Continue passes none), its request id and the current
 *   epoch. A draft send marks which box was sent and retains the whole raw composer. Typing or clearing
 *   during the send writes only the draft row.
 * - `settleSend` with `landed` false updates matching rows, including a displaced send, for hidden or unmounted
 *   chats too (`updateComposerRequest` in `src/ts/storage/draftJournal.ts`: a known end clears its
 *   request id from the matching attempt, an uncertain end adds it to a matching row that has none, and
 *   a row with another request id is left alone). That hand-off stays until `placeSend` or `restore`
 *   replaces it; a landed send's is removed.
 * - Active send ids are module-level (`sending`) and outlive the screen, so a remount never restores a
 *   send still running. The journal omits hand-offs still owned by other live tabs.
 * - `restore` applies a journal read only to the same still-empty, unchanged composer; a draft typed
 *   during a send wins over the hand-off. The caller's `RestoreChecks` decide the rest: a landed send is
 *   dropped, an unknown load outcome keeps the draft and its message id, a missing inlay is dropped and a
 *   failed lookup keeps it, and dropping an attachment drops both ids and the sent-box marker. It returns
 *   the sent text and, for a draft send, the whole composer for recovery. It returns a request id only when
 *   the row's `requestEpoch` is the current epoch; another epoch keeps the text and message id.
 * - A module-level `onChatRemoved` subscription clears the chat's journal rows even without a mounted
 *   screen, invalidates pending restores and writes, and fences late `at(key)` callbacks until the key
 *   is shown again.
 */

/** A chat composer's main text, draft text, translation text, and ordered attachment ids. */
export type ComposerDraft = { input: string; draft: string; translate: string; files: string[] };
/** A chat's live composer while shown, or its stashed draft otherwise. */
export type ComposerView = ComposerDraft & { addFile(id: string): void; removeFileAt(index: number): void };

type ComposerOptions = {
    journal?: DraftJournal;
    debounceMs?: number;
    epoch?: () => string;
    adopt?: (key: string, send: SendDraft) => void;
    clearRetry?: (ref: ChatRef) => void;
    retryIdFor?: (key: string, composer: ComposerDraft) => ComposerRetry | undefined;
};
type RestoreChecks = {
    landed(userMessageId: string): Promise<boolean | undefined>;
    inlayExists?(id: string): Promise<boolean | undefined>;
};

async function inlayExists(id: string): Promise<boolean | undefined> {
    try {
        return (await getInlayMetadata(id)) !== null;
    } catch {
        return undefined;
    }
}

async function missingInlays(files: string[], exists = inlayExists): Promise<Set<string>> {
    const present = await Promise.all(files.map(exists));
    return new Set(files.filter((_, i) => present[i] === false));
}

class ComposerState implements ComposerDraft {
    input = $state("");
    draft = $state("");
    translate = $state("");
    files: string[] = $state([]);
}

const empty = (draft: ComposerDraft) =>
    draft.input === "" && draft.draft === "" && draft.translate === "" && draft.files.length === 0;
const snapshot = (draft?: Omit<ComposerDraft, "draft"> & { draft?: string }): ComposerDraft => ({
    input: draft?.input ?? "",
    draft: draft?.draft ?? "",
    translate: draft?.translate ?? "",
    files: [...(draft?.files ?? [])],
});
const composers = new Set<{
    journal?: DraftJournal;
    flush(): Promise<void>;
    forget(removal: ChatRemoval): void;
    restoreRecovered(entry: ComposerRecovery): Promise<boolean>;
}>();
// A send can outlive its screen; a remount must still leave its hand-off alone.
const sending = new Map<string, Set<string>>();
// Keep translation pairs on this page through Settings and catalog visits. The screen owns requests and sends.
const reverseDrafts = new Map<string | null, ReverseDraft>();
let watchingVisibility = false;

function watchVisibility() {
    if (watchingVisibility || typeof document === "undefined") return;
    watchingVisibility = true;
    const flush = () => {
        for (const composer of composers) void composer.flush();
    };
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush();
    });
    window.addEventListener("pagehide", flush);
}

const journalClaimSources = new WeakMap<DraftJournal, () => Promise<boolean>>();
let nextJournalOwner = 0;
let nextComposerOwner = 0;
function watchJournalClaims(journal: DraftJournal): () => Promise<boolean> {
    let refresh = journalClaimSources.get(journal);
    if (!refresh) {
        refresh = setInlayClaimSource(`composer-journal:${++nextJournalOwner}`, async () => {
            const values = await journal.listComposerValues();
            return values === null ? null : values.flatMap((value) => [...inlayClaimIds(value)]);
        });
        journalClaimSources.set(journal, refresh);
    }
    return refresh;
}

// Register without opening storage during module evaluation; boot's inlay seed starts the first read.
setInlayClaimSource(
    "composer-journal",
    async () => {
        const values = await pageDraftJournal().listComposerValues();
        return values === null ? null : values.flatMap((value) => [...inlayClaimIds(value)]);
    },
    { afterSeed: true },
);

onChatRemoved((removal) => {
    for (const drafts of [sending, reverseDrafts]) {
        if (removal.chatId === null) {
            for (const key of drafts.keys()) if (key?.startsWith(removal.chaId + "\u0000")) drafts.delete(key);
        } else drafts.delete(removal.chaId + "\u0000" + removal.chatId);
    }
    const journals = new Set([pageDraftJournal()]);
    for (const composer of composers) {
        composer.forget(removal);
        if (composer.journal) journals.add(composer.journal);
    }
    for (const journal of journals)
        void journal
            .removeComposersOf(removal.chaId, removal.chatId ?? undefined)
            .then(() => watchJournalClaims(journal)());
});

/** Explicit recovery writes through the mounted composer, rechecking the destination at placement. */
export async function restoreComposerDraft(entry: ComposerRecovery): Promise<boolean> {
    for (const composer of composers) {
        if (composer.journal === pageDraftJournal() && (await composer.restoreRecovered(entry))) return true;
    }
    return false;
}

/** Keeps per-chat composers, optionally journaling their edits and send hand-offs in this browser. */
export function createComposer({
    journal,
    debounceMs = 500,
    epoch,
    retryIdFor,
    adopt,
    clearRetry,
}: ComposerOptions = {}) {
    const claimPrefix = `composer:${++nextComposerOwner}:`;
    const claimedKeys = new Set<string>();
    const refreshJournalClaims = journal ? watchJournalClaims(journal) : undefined;
    const live = new ComposerState();
    const drafts = new Map<string, ComposerDraft>();
    const dirty = new Set<string>();
    const edits = new Map<string, number>();
    const textRevisions = new Map<string, number>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const lastWritten = new Map<string, string>();
    const observed = new Map<string, ComposerMatch>();
    const writerVersions = new Map<string, number>();
    // Chats whose restored text the user has not edited: rewriting its row must not count as an edit.
    const untouched = new Set<string>();
    let writerId = uuidv4();
    const undurableSends = new Map<string, Set<string>>();
    let releaseUnload: (() => void) | undefined;
    const removedKeys = new Set<string>();
    const removedCharacters = new Set<string>();
    const reopened = new Set<string>();
    let shown: string | null = null;
    let generation = 0;
    let destroyed = false;

    function ownDraft(key: string | null) {
        if (key === null || destroyed || removed(key)) return;
        const ids = inlayClaimIds(read(key) ?? {});
        holdInlayClaims(`${claimPrefix}${key}`, ids);
        if (ids.size) claimedKeys.add(key);
        else claimedKeys.delete(key);
    }
    function releaseDraft(key: string, afterSources = false) {
        releaseInlayClaims(`${claimPrefix}${key}`, { afterSources });
        claimedKeys.delete(key);
    }

    function updateUnloadHold() {
        const unsaved =
            !destroyed &&
            (undurableSends.size > 0 || [...dirty].some((key) => !removed(key) && !empty(snapshot(read(key)))));
        if (unsaved) releaseUnload ??= holdUnloadWarning();
        else {
            releaseUnload?.();
            releaseUnload = undefined;
        }
    }
    function finishSendHold(key: string, id: string) {
        undurableSends.get(key)?.delete(id);
        if (undurableSends.get(key)?.size === 0) undurableSends.delete(key);
        updateUnloadHold();
    }
    const contentText = ({ writerId, writerVersion, ...value }: ComposerValue) =>
        JSON.stringify({ ...value, draft: value.draft ?? "" });
    function remember(key: string, value: ComposerValue) {
        observed.set(
            key,
            value.writerId !== undefined && value.writerVersion !== undefined
                ? { writerId: value.writerId, writerVersion: value.writerVersion }
                : { legacy: structuredClone(value) },
        );
        if (value.writerId === writerId && value.writerVersion !== undefined)
            writerVersions.set(key, Math.max(writerVersions.get(key) ?? 0, value.writerVersion));
    }
    function stamp(key: string) {
        if (writerVersions.get(key) === Number.MAX_SAFE_INTEGER) {
            writerId = uuidv4();
            writerVersions.clear();
        }
        const writerVersion = (writerVersions.get(key) ?? 0) + 1;
        writerVersions.set(key, writerVersion);
        return { writerId, writerVersion };
    }

    const read = (key: string) => (key === shown ? live : drafts.get(key));
    const version = (key: string) => edits.get(key) ?? 0;
    const textRevision = (key: string) => textRevisions.get(key) ?? 0;
    const textChanged = (key: string | null) => {
        if (key !== null) textRevisions.set(key, textRevision(key) + 1);
    };
    const removed = (key: string) =>
        removedKeys.has(key) || (removedCharacters.has(key.split("\u0000")[0]) && !reopened.has(key));
    const requestIdentity = (requestId?: string) => {
        const requestEpoch = epoch?.();
        return requestId === undefined || requestEpoch === undefined ? undefined : { requestId, requestEpoch };
    };
    function cancelTimer(key: string) {
        clearTimeout(timers.get(key));
        timers.delete(key);
    }
    function changed(key: string | null) {
        if (key === null) return;
        edits.set(key, version(key) + 1);
        untouched.delete(key);
        ownDraft(key);
        schedule(key);
    }
    function schedule(key: string) {
        if (destroyed || removed(key)) return;
        dirty.add(key);
        updateUnloadHold();
        cancelTimer(key);
        if (!journal) return;
        timers.set(
            key,
            setTimeout(() => void write(key), debounceMs),
        );
    }

    /**
     * With `takeOver`, the written draft replaces that send's hand-off, whose text the composer now
     * holds; it keeps the send's ids only while its text still equals the sent text.
     */
    async function write(key: string, takeOver?: string): Promise<void> {
        cancelTimer(key);
        if (!journal || !dirty.has(key) || removed(key)) return;
        const edit = version(key);
        const draft = snapshot(read(key));
        if (empty(draft)) {
            lastWritten.delete(key);
            dirty.delete(key);
            updateUnloadHold();
            await journal.removeComposer(key, { expected: observed.get(key) });
            return;
        }
        const retry = retryIdFor?.(key, draft);
        const value: ComposerValue = {
            ...draft,
            ...(retry === undefined
                ? {}
                : {
                      userMessageId: retry.userMessageId,
                      ...requestIdentity(retry.requestId),
                      ...(retry.sent ? { sent: retry.sent } : {}),
                  }),
        };
        const text = contentText(value);
        if (takeOver === undefined && lastWritten.get(key) === text) {
            dirty.delete(key);
            updateUnloadHold();
            return;
        }
        await persist(key, value, edit, takeOver);
    }

    async function persist(key: string, value: ComposerValue, edit: number, takeOver?: string) {
        if (!journal) return;
        const stamped = { ...value, ...stamp(key) };
        // Remember before awaiting: a clear/send queued behind this write must consume its version.
        remember(key, stamped);
        const expected = observed.get(key);
        dirty.add(key);
        updateUnloadHold();
        lastWritten.delete(key);
        const outcome = await journal.putComposer(key, stamped, takeOver, { keepAge: untouched.has(key) });
        if (outcome === "written" && takeOver !== undefined) finishSendHold(key, takeOver);
        if (outcome === "written" && version(key) === edit && observed.get(key) === expected && !removed(key)) {
            lastWritten.set(key, contentText(value));
            dirty.delete(key);
        }
        updateUnloadHold();
    }

    async function flush(): Promise<void> {
        await Promise.all([...dirty].map((key) => write(key)));
    }

    /** Stashes the previous chat's nonempty draft and loads the next chat's composer. */
    function switchTo(key: string | null): void {
        if (destroyed) return;
        if (key !== null) {
            removedKeys.delete(key);
            reopened.add(key);
        }
        if (key === shown) return;
        generation++;
        textChanged(shown);
        textChanged(key);
        if (shown !== null) {
            ownDraft(shown);
            if (empty(live) || removed(shown)) drafts.delete(shown);
            else drafts.set(shown, snapshot(live));
        }
        const draft = key === null ? undefined : drafts.get(key);
        shown = key;
        if (key !== null) drafts.delete(key);
        Object.assign(live, snapshot(draft));
        ownDraft(key);
    }

    function view(keyOf: () => string | null): ComposerView {
        const current = () => {
            const key = keyOf();
            return key === null ? live : read(key);
        };
        function set<K extends keyof ComposerDraft>(field: K, value: ComposerDraft[K]) {
            const key = keyOf();
            if (destroyed || (key !== null && removed(key))) return;
            let draft = current();
            const previous = draft?.[field] ?? (field === "files" ? [] : "");
            if (
                Array.isArray(value) && Array.isArray(previous)
                    ? value.length === previous.length && value.every((id, i) => id === previous[i])
                    : value === previous
            )
                return;
            if (!draft) {
                draft = snapshot();
                drafts.set(key!, draft);
            }
            draft[field] = value;
            if (field === "input" || field === "draft") textChanged(key);
            changed(key);
        }
        return {
            get input() {
                return current()?.input ?? "";
            },
            set input(value: string) {
                set("input", value);
            },
            get draft() {
                return current()?.draft ?? "";
            },
            set draft(value: string) {
                set("draft", value);
            },
            get translate() {
                return current()?.translate ?? "";
            },
            set translate(value: string) {
                set("translate", value);
            },
            get files() {
                return current()?.files ?? [];
            },
            set files(value: string[]) {
                set("files", [...value]);
            },
            addFile(id) {
                set("files", [...(current()?.files ?? []), id]);
            },
            removeFileAt(index) {
                set(
                    "files",
                    (current()?.files ?? []).filter((_, i) => i !== index),
                );
            },
        };
    }

    /** Routes reads and writes to this chat even after the shown chat changes. */
    function at(key: string): ComposerView {
        return view(() => key);
    }

    function beginSend(
        key: string,
        send: { snapshot: ComposerDraft; userMessageId: string; requestId?: string; sent?: "draft" },
    ): void {
        if (destroyed || removed(key)) return;
        cancelTimer(key);
        dirty.delete(key);
        edits.set(key, version(key) + 1);
        lastWritten.delete(key);
        const ids = sending.get(key) ?? new Set<string>();
        ids.add(send.userMessageId);
        sending.set(key, ids);
        const unsaved = undurableSends.get(key) ?? new Set<string>();
        unsaved.add(send.userMessageId);
        undurableSends.set(key, unsaved);
        updateUnloadHold();
        void journal
            ?.putComposerSend(
                key,
                {
                    ...snapshot(send.snapshot),
                    state: "sending",
                    userMessageId: send.userMessageId,
                    ...requestIdentity(send.requestId),
                    ...(send.sent ? { sent: send.sent } : {}),
                },
                {
                    landed: (id) => {
                        const [chaId, chatId] = key.split("\u0000");
                        return (
                            findChat({ chaId, chatId })?.message.some((m) => m.role === "user" && m.chatId === id) ??
                            false
                        );
                    },
                    notify: () => {
                        void import("../storage/recoveryDrafts.svelte").then(({ recoveryDrafts }) =>
                            recoveryDrafts.refresh(),
                        );
                    },
                },
                observed.get(key),
            )
            .then((outcome) => {
                if (outcome === "written") finishSendHold(key, send.userMessageId);
            });
        // A send may have awaited history hydration after capturing its snapshot. The hand-off
        // must not cancel journaling of edits already made to the live composer in that interval.
        if (!sameComposerSnapshot(snapshot(read(key)), send.snapshot)) schedule(key);
    }

    function settleSend(
        key: string,
        userMessageId: string,
        landed: boolean,
        request: { requestId?: string; retainedRequestId?: string } = {},
    ): void {
        sending.get(key)?.delete(userMessageId);
        if (sending.get(key)?.size === 0) sending.delete(key);
        if (landed) finishSendHold(key, userMessageId);
        if (!removed(key)) {
            lastWritten.delete(key);
            // A failed send's hand-off stays until its text is placed back in the composer.
            if (landed) void journal?.settleComposerSend(key, userMessageId);
            else
                void journal?.updateComposerRequest(
                    key,
                    { userMessageId, requestId: request.requestId },
                    requestIdentity(request.retainedRequestId),
                );
        }
    }

    /**
     * Restores a failed draft send's whole composer, or an ordinary send's text into the main box, and
     * writes at once, replacing the hand-off. The caller gates a draft send on all four parts being empty;
     * an ordinary send leaves queued files alone, making a new input without the send's ids.
     */
    function placeSend(key: string, send: SendDraft): boolean {
        if (destroyed || removed(key)) return false;
        if (send.composer) Object.assign(at(key), snapshot(send.composer));
        else at(key).input = send.input;
        dirty.add(key);
        // The editable draft now owns these bytes and its hold, even if the journal is unavailable.
        finishSendHold(key, send.userMessageId);
        if (journal) void write(key, send.userMessageId);
        return true;
    }

    async function restore(
        key: string,
        checks: RestoreChecks,
    ): Promise<
        | { userMessageId: string; text: string; requestId?: string; composer?: ComposerDraft; sharedId?: true }
        | undefined
    > {
        const edit = version(key);
        const switched = generation;
        const current = () =>
            !destroyed &&
            !removed(key) &&
            shown === key &&
            generation === switched &&
            version(key) === edit &&
            empty(live);
        if (!journal || !current()) return;
        const draft = await journal.readComposer(key);
        if (!current()) return;
        // A draft typed during a send comes first; the send's hand-off waits for an empty composer.
        const handoff = draft ? null : await journal.readComposerSend(key);
        const value = draft ?? handoff;
        if (!current() || !value) return;
        if (value.state === "sending" && sending.get(key)?.has(value.userMessageId!)) return;
        let sharedId = false;
        if (value.userMessageId !== undefined) {
            const landed = await checks.landed(value.userMessageId);
            if (!current()) return;
            if (landed) {
                if (handoff) await journal.settleComposerSend(key, handoff.userMessageId);
                else {
                    remember(key, value);
                    await journal.removeComposer(key, {
                        userMessageId: value.userMessageId,
                        expected: observed.get(key),
                    });
                }
                return;
            }
            // Older pages could stamp a different original with the hand-off's id when only the sent text matched.
            if (draft?.sent === "draft" && !draft.state) {
                const pending = await journal.readComposerSend(key);
                if (!current()) return;
                sharedId =
                    !!pending && pending.userMessageId === draft.userMessageId && !sameComposerSnapshot(pending, draft);
            }
        }
        const missing = await missingInlays(value.files, checks.inlayExists);
        if (!current()) return;
        const files = value.files.filter((id) => !missing.has(id));
        Object.assign(live, snapshot({ ...value, files }));
        untouched.add(key);
        ownDraft(key);
        textChanged(key);
        if (draft) remember(key, draft);
        if (handoff) {
            // The restored draft replaces the hand-off at once, so neither an edit nor clearing the
            // composer can bring the send's text back later. A dropped attachment drops both ids.
            const { state, ...sent } = handoff;
            const restored: ComposerValue = files.length === value.files.length ? sent : snapshot(live);
            void persist(key, restored, edit, handoff.userMessageId);
        }
        if (files.length === value.files.length) {
            if (!handoff) lastWritten.set(key, contentText(value));
            if (value.userMessageId !== undefined)
                return {
                    userMessageId: value.userMessageId,
                    text: composerSendText(live, value.sent),
                    ...(sharedId ? { sharedId: true } : {}),
                    ...(value.sent === "draft" ? { composer: snapshot(live) } : {}),
                    ...(value.requestId !== undefined && value.requestEpoch === epoch?.()
                        ? { requestId: value.requestId }
                        : {}),
                };
        } else if (!handoff) {
            lastWritten.delete(key);
            schedule(key);
        }
    }

    function forget({ chaId, chatId }: ChatRemoval): void {
        const key = chatId === null ? null : `${chaId}\u0000${chatId}`;
        const matches = (candidate: string) =>
            key === null ? candidate.startsWith(`${chaId}\u0000`) : candidate === key;
        if (key === null) removedCharacters.add(chaId);
        else removedKeys.add(key);
        for (const candidate of new Set([
            ...drafts.keys(),
            ...claimedKeys,
            ...edits.keys(),
            ...textRevisions.keys(),
            ...undurableSends.keys(),
            ...observed.keys(),
            ...reopened,
            ...(shown === null ? [] : [shown]),
        ])) {
            if (!matches(candidate)) continue;
            releaseDraft(candidate);
            cancelTimer(candidate);
            edits.set(candidate, version(candidate) + 1);
            textChanged(candidate);
            dirty.delete(candidate);
            drafts.delete(candidate);
            lastWritten.delete(candidate);
            observed.delete(candidate);
            untouched.delete(candidate);
            undurableSends.delete(candidate);
            reopened.delete(candidate);
        }
        updateUnloadHold();
    }

    async function restoreRecovered(entry: ComposerRecovery): Promise<boolean> {
        const key = entry.chatKey;
        const edit = version(key);
        const switched = generation;
        const current = () =>
            !destroyed &&
            !removed(key) &&
            shown === key &&
            switched === generation &&
            edit === version(key) &&
            empty(live) &&
            !sending.has(key);
        if (!journal || !current()) return false;
        // A just-cleared box can still have an editable row until its debounce fires.
        if (dirty.has(key)) await write(key);
        const missing = await missingInlays(entry.value.files);
        let placed: ComposerValue | undefined;
        const restored = await journal.restoreComposerDraft(
            entry,
            (value) => {
                if (!current()) return false;
                const [chaId, chatId] = key.split("\u0000");
                if (!canSelectCharacter(chaId)) return false;
                const ref = { chaId, chatId };
                const chat = findChat(ref);
                if (!chat || chat.message.some((m) => m.role === "user" && m.chatId === entry.value.userMessageId))
                    return false;
                edits.set(key, edit + 1);
                textChanged(key);
                Object.assign(live, snapshot(value));
                ownDraft(key);
                placed = value;
                remember(key, value);
                dirty.add(key);
                finishSendHold(key, entry.value.userMessageId);
                updateUnloadHold();
                lastWritten.delete(key);
                if (value.userMessageId !== undefined)
                    adopt?.(key, {
                        input: composerSendText(value, value.sent),
                        userMessageId: value.userMessageId,
                        ...(value.sent ? { composer: snapshot(value) } : {}),
                        ...(value.requestEpoch === epoch?.() ? { requestId: value.requestId } : {}),
                    });
                else clearRetry?.(ref);
                return true;
            },
            missing,
        );
        if (placed && version(key) === edit + 1 && !removed(key) && !destroyed) await persist(key, placed, edit + 1);
        else if (dirty.has(key)) await write(key);
        return restored;
    }

    const registration = { journal, flush, forget, restoreRecovered };
    composers.add(registration);
    if (journal) watchVisibility();
    function destroy(): void {
        if (destroyed) return;
        const flushed = flush();
        destroyed = true;
        void flushed.then(async () => {
            const refreshed = await refreshJournalClaims?.();
            for (const key of [...claimedKeys]) releaseDraft(key, refreshed === false);
        });
        updateUnloadHold();
        generation++;
        for (const key of timers.keys()) cancelTimer(key);
        composers.delete(registration);
    }

    return Object.assign(
        view(() => shown),
        { switchTo, at, flush, beginSend, settleSend, placeSend, restore, destroy, textRevision, reverseDrafts },
    );
}
