import type { Message } from "../../../shared/database.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import {
    chatWindow,
    ensureChatWindowLoaded,
    findChat,
    onChatRemoved,
    type ChatRef,
    type ChatRemoval,
} from "../storage/chatStore.svelte";
import { v4 as uuidv4 } from "uuid";
import { holdUnloadWarning } from "../storage/resourceSync.svelte";
import { canSelectCharacter } from "../storage/selection.svelte";
import {
    besideSent,
    fileTagsOf,
    pageDraftJournal,
    type ComposerRecovery,
    type ComposerValue,
    type ComposerMatch,
    type DraftJournal,
    type StoredComposer,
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
 * before releasing this instance's owners, except those of text it leaves on the page. Late callbacks
 * cannot reclaim a forgotten/destroyed draft.
 *
 * Unsaved typing holds the tab's unload warning until written, cleared or handed off durably. Without
 * a journal everything stays in memory. With one (the screen passes `pageDraftJournal()`), edits
 * are journaled after `debounceMs` (500 ms) of quiet per chat, and every dirty chat flushes on page hide
 * and when the screen is destroyed.
 *
 * Settings and the character grid destroy the chat screen, and the journal may be off or full, fail a
 * write, or have dropped a row for its age. Destruction therefore leaves every chat's nonempty text in
 * page memory (`kept`), with a failed send's ids. The next composer's `switchTo` shows it at once, ahead
 * of the journal, and writes it if the journal lacks it. While the journal does, the text holds the unload
 * warning without a screen, and so does a send whose hand-off was never stored. If the journal held the text
 * when the screen closed, `restore` then reads that row again: what another window left there replaces the kept
 * copy, also when it sent or cleared the text. Text typed or put back here becomes a recovery draft first
 * (`fileTyped`), unless the other window went on with it or the chat shows that it was sent. Text that the other
 * window had sent before the screen closed is not kept (`sentElsewhere`).
 *
 * A chat has a draft row and a send's hand-off row:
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
 *   during a send wins over the hand-off. Text typed before the stored draft was shown does not replace
 *   it either: its first write moves that draft to a recovery draft, and the notice offers it. So does
 *   the app's own write (a failed send put back, a closed screen's text, the rest of a landed send) to
 *   what another tab typed meanwhile. Text a closed screen left is shown already: only its row and the
 *   checks are left to do. The caller's `RestoreChecks` decide the rest: a landed send takes only what it
 *   sent (`besideSent`), so text typed beside it stays without the ids, an unknown load outcome keeps the
 *   draft and its message id, a missing inlay is dropped and a failed lookup keeps it, and dropping an
 *   attachment drops both ids and the sent-box marker. It returns the sent text and, for a draft send,
 *   the whole composer for recovery. It returns a request id only when the row's `requestEpoch` is the
 *   current epoch; another epoch keeps the text and message id.
 * - A module-level `onChatRemoved` subscription clears the chat's journal rows and page memory even
 *   without a mounted screen, invalidates pending restores and writes, and fences late `at(key)` callbacks
 *   until the key is shown again.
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
/** What stays in the boxes of a failed send that has arrived after all. */
function leftBySend(value: ComposerValue): ComposerValue {
    const { pair, hookDraft } = value;
    const rest = { ...besideSent(value), hookDraft };
    if (!pair) return rest;
    if (rest.input) return { ...rest, pair };
    // The main box went with its send, and so did its original. One typed since has no translation yet.
    return pair.language === undefined ? { ...rest, pair: { fileTagsLength: 0 } } : { ...rest, translate: "" };
}
/** The boxes that hold the text itself. The other one holds its translation, which more text changes from the start. */
function typedBoxes({ input, pair }: ComposerValue): readonly ("input" | "translate")[] {
    if (!pair) return input ? ["input"] : ["translate"];
    // Without a language the pair may only hold a text file of the main box.
    return pair.language === "" ? ["input", "translate"] : ["translate"];
}
/** Whether another window went on with this text, so that taking its version loses nothing. */
const goesOnWith = (later: ComposerValue, text: ComposerValue) =>
    typedBoxes(text).every((box) => later[box].startsWith(text[box])) &&
    later.input.includes(fileTagsOf(text)) &&
    (later.draft ?? "").startsWith(text.draft ?? "") &&
    text.files.every((id) => later.files.includes(id));
/**
 * Whether a user message is this text as a window sent it, or goes on with it unless it has to be the `whole` message.
 * A translated one names its original.
 */
function isSentText({ role, data, translation }: DeepReadonly<Message>, text: ComposerValue, whole = false): boolean {
    const { input, draft, translate, files, pair, hookDraft } = text;
    // Without a language the main box still shows the translation of an earlier text.
    const main = pair && pair.language === undefined ? "" : input;
    // An edited Draft does not count as sent with what it was made from.
    const [sent, original] = draft ? [draft, hookDraft ? input : ""] : [main || translate, translate];
    const holds = (message: string, typed: string) =>
        whole ? message === composerSendText({ input: typed, files }) : message.startsWith(typed);
    const sentFiles = inlayClaimIds({ input: data });
    // The original names the text files too, behind what was typed.
    const fileTags = fileTagsOf(text);
    return (
        role === "user" &&
        files.every((id) => sentFiles.has(id)) &&
        (holds(data, sent) ||
            (original !== "" &&
                !!translation?.text.includes(fileTags) &&
                holds(translation.text.replace(fileTags, ""), original)))
    );
}
const refOf = (key: string): ChatRef => {
    const [chaId, chatId] = key.split("\u0000");
    return { chaId, chatId };
};
/** The messages this page holds of a chat, to tell later ones from them; undefined while it lacks the newest. */
function heldMessages(key: string): ReadonlySet<string | undefined> | undefined {
    const chat = chatWindow(refOf(key))?.hasNewer ? undefined : findChat(refOf(key));
    return chat && new Set(chat.message.map((message) => message.chatId));
}
/** The messages the chat got since the page held `seen`; none when that cannot be told. */
function messagesSince(key: string, seen: KeptDraft["seen"]): DeepReadonly<Message[]> {
    const messages = findChat(refOf(key))?.message ?? [];
    const last = messages.findLastIndex((message) => seen?.has(message.chatId));
    return !seen || (last < 0 && seen.size > 0) ? [] : messages.slice(last + 1);
}
const composers = new Set<{
    journal?: DraftJournal;
    flush(): Promise<void>;
    forget(removal: ChatRemoval): void;
    restoreRecovered(entry: ComposerRecovery): Promise<boolean>;
    hasEmptyBox(key: string): boolean;
}>();
// A send can outlive its screen; a remount must still leave its hand-off alone.
const sending = new Map<string, Set<string>>();
// The messages this page has sent. Another new one that holds a box's text came from another window.
const sentHere = new Set<string | undefined>();
// Sends whose hand-off the journal has not stored: this page has the only copy, also once their screen closed.
const undurableSends = new Map<string, Set<string>>();
/** A chat's unsent composer left by a closed screen, with the row it was last seen in and its inlay claims. */
type KeptDraft = {
    value: ComposerValue;
    match?: ComposerMatch;
    untouched: boolean;
    /** Another window wrote this text while the page was open: it is that window's to keep. */
    theirs: boolean;
    /** Whether the journal holds this text too; otherwise it is lost with the page. */
    saved: boolean;
    /** The row that held it when the screen closed. If there was one, the journal decides on return. */
    stored?: StoredComposer | null;
    /** The messages the page held then, to tell those sent since: `time` is of the server's clock. */
    seen?: ReadonlySet<string | undefined>;
    release(): void;
};
// Every closed screen's text waits here for the next one: the journal may be off or full, or have dropped it.
const kept = new Map<string, KeptDraft>();
let releasePageHold: (() => void) | undefined;

/** Holds the unload warning for what outlives a screen; each composer holds it for its own unwritten text. */
function updatePageHold() {
    if (undurableSends.size > 0 || [...kept.values()].some((draft) => !draft.saved))
        releasePageHold ??= holdUnloadWarning();
    else {
        releasePageHold?.();
        releasePageHold = undefined;
    }
}
function finishSendHold(key: string, id: string) {
    undurableSends.get(key)?.delete(id);
    if (undurableSends.get(key)?.size === 0) undurableSends.delete(key);
    updatePageHold();
}
function dropKept(key: string) {
    kept.get(key)?.release();
    kept.delete(key);
    updatePageHold();
}
// Keep translation pairs on this page through Settings and catalog visits; a stored text carries its own (`pairOf`).
// The screen owns requests and sends.
const reverseDrafts = new Map<string | null, ReverseDraft>();
// The Draft hook's last result per chat: a Draft with other text holds the user's own words. Kept like the pairs.
const hookDrafts = new Map<string, string>();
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
    for (const [key, draft] of kept) {
        const [chaId, chatId] = key.split("\u0000");
        if (chaId === removal.chaId && (removal.chatId === null || chatId === removal.chatId)) draft.release();
    }
    for (const drafts of [sending, undurableSends, reverseDrafts, kept]) {
        if (removal.chatId === null) {
            for (const key of drafts.keys()) if (key?.startsWith(removal.chaId + "\u0000")) drafts.delete(key);
        } else drafts.delete(removal.chaId + "\u0000" + removal.chatId);
    }
    updatePageHold();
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

/** Ends the unload warning of a displaced send that was discarded or found on the server. */
export function releaseRecoveredSend({ chatKey, value }: ComposerRecovery) {
    finishSendHold(chatKey, value.userMessageId);
}

/** Lists a message that moved to the recovery drafts, which raises their notice. */
function noticeRecovery() {
    void import("../storage/recoveryDrafts.svelte").then(({ recoveryDrafts }) => recoveryDrafts.refresh());
}

/** Whether the chat is open with nothing in its box: only there Apply can put a kept message. */
export const hasEmptyBox = (key: string) => [...composers].some((composer) => composer.hasEmptyBox(key));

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
    // The messages the page held when the shown text was last stored or read, to tell one that has sent it since.
    const heldThen = new Map<string, KeptDraft["seen"]>();
    const writerVersions = new Map<string, number>();
    // Chats whose restored text the user has not edited: rewriting its row must not count as an edit.
    const untouched = new Set<string>();
    // Chats whose text came from another window's row while this page was open (`replaceTaken`), unedited here.
    const theirs = new Set<string>();
    // Chats whose row may hold a draft not shown here: one `restore` still checks, or another tab's written
    // since the text that the app itself writes now. The next write must not replace it.
    const unshown = new Set<string>();
    // Failed sends as they were put back, to tell what they took from text typed since.
    const putBack = new Map<string, ComposerDraft & { userMessageId: string }>();
    // Text taken over from a closed screen, until `restore` has checked its row and send.
    const reclaimed = new Map<string, KeptDraft>();
    let writerId = uuidv4();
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
        const unsaved = !destroyed && [...dirty].some((key) => !removed(key) && !empty(snapshot(read(key))));
        if (unsaved) releaseUnload ??= holdUnloadWarning();
        else {
            releaseUnload?.();
            releaseUnload = undefined;
        }
    }
    const contentText = ({ writerId, writerVersion, ...value }: ComposerValue) =>
        JSON.stringify({ ...value, draft: value.draft ?? "" });
    function remember(key: string, value: ComposerValue) {
        heldThen.set(key, heldMessages(key));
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
    /** Whether the chat is gone, and its composer with it. */
    const removed = (key: string) =>
        removedKeys.has(key) || (removedCharacters.has(key.split("\u0000")[0]) && !reopened.has(key));
    const requestIdentity = (requestId?: string) => {
        const requestEpoch = epoch?.();
        return requestId === undefined || requestEpoch === undefined ? undefined : { requestId, requestEpoch };
    };
    /** Remembers a failed send put back; false if its composer also holds text that send did not take. */
    function rememberPutBack(key: string, { userMessageId, ...value }: ComposerValue): boolean {
        if (userMessageId === undefined || !empty(besideSent({ ...value, state: "sending" }))) return false;
        putBack.set(key, { ...snapshot(value), userMessageId });
        return true;
    }
    /** The link between both boxes of `draft`, to be stored with them: it tells whether the translation is missing. */
    function pairOf(key: string, draft: ComposerDraft): Pick<ComposerValue, "pair"> {
        const pair = reverseDrafts.get(key);
        if (!pair || pair.source !== draft.translate || pair.destination !== draft.input) return {};
        const { fileTags, language } = pair;
        return { pair: { fileTagsLength: fileTags.length, ...(language === undefined ? {} : { language }) } };
    }
    /** Marks a Draft that is still as its hook wrote it, to be made anew without a question. */
    const hookMark = (key: string, { draft }: ComposerDraft): Pick<ComposerValue, "hookDraft"> =>
        draft !== "" && draft === hookDrafts.get(key) ? { hookDraft: true } : {};
    /** Takes over what a stored text tells of its boxes. The next Send or edit translates what is missing, not this. */
    function linkBoxes(key: string, value: ComposerValue) {
        const { input: destination, draft, translate: source, pair, hookDraft } = value;
        if (pair) reverseDrafts.set(key, { source, destination, fileTags: fileTagsOf(value), language: pair.language });
        if (draft && hookDraft) hookDrafts.set(key, draft);
    }
    /** The draft with the ids of the failed send whose text it still holds, if any; `state` while nothing changed. */
    function withIds(key: string, draft: ComposerDraft): ComposerValue {
        const retry = retryIdFor?.(key, draft);
        const sent = putBack.get(key);
        const unchanged =
            sent !== undefined && sent.userMessageId === retry?.userMessageId && sameComposerSnapshot(sent, draft);
        return {
            ...draft,
            ...pairOf(key, draft),
            ...hookMark(key, draft),
            ...(retry === undefined
                ? {}
                : {
                      ...(unchanged ? { state: "sending" as const } : {}),
                      userMessageId: retry.userMessageId,
                      ...requestIdentity(retry.requestId),
                      ...(retry.sent ? { sent: retry.sent } : {}),
                  }),
        };
    }
    /** Shown again, a failed send's text must keep its ids for the next press. */
    function adoptSend(key: string, value: ComposerValue) {
        if (value.userMessageId === undefined) return;
        adopt?.(key, {
            input: composerSendText(value, value.sent),
            userMessageId: value.userMessageId,
            ...(value.sent ? { composer: snapshot(value) } : {}),
            ...(value.requestEpoch === epoch?.() ? { requestId: value.requestId } : {}),
        });
    }
    function cancelTimer(key: string) {
        clearTimeout(timers.get(key));
        timers.delete(key);
    }
    function changed(key: string | null) {
        if (key === null) return;
        edits.set(key, version(key) + 1);
        untouched.delete(key);
        theirs.delete(key);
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
        const value = withIds(key, draft);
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
        const unseen = unshown.has(key) ? { observed: observed.get(key), moved: noticeRecovery } : undefined;
        // Remember before awaiting: a clear/send queued behind this write must consume its version.
        remember(key, stamped);
        const expected = observed.get(key);
        dirty.add(key);
        updateUnloadHold();
        lastWritten.delete(key);
        const outcome = await journal.putComposer(key, stamped, takeOver, { keepAge: untouched.has(key), unseen });
        if (outcome === "written") unshown.delete(key);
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

    /** Takes over what a closed screen left of this chat; the journal gets the text it does not hold. */
    function reclaim(key: string, left: KeptDraft) {
        if (left.match) observed.set(key, left.match);
        heldThen.set(key, left.seen);
        if (left.untouched) untouched.add(key);
        if (left.theirs) theirs.add(key);
        if (left.value.state) rememberPutBack(key, left.value);
        adoptSend(key, left.value);
        reclaimed.set(key, left);
        unshown.add(key);
        if (!left.saved) {
            dirty.add(key);
            updateUnloadHold();
            // The write that put a failed send back may have failed: its hand-off goes with this one.
            void write(key, left.value.userMessageId);
        }
        dropKept(key);
    }

    /**
     * Stashes the previous chat's nonempty draft and loads the next chat's composer: its own stash, else
     * the text a closed screen left. That one is shown at once, so nothing can be typed in its place.
     */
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
        const left = key === null || draft ? undefined : kept.get(key);
        shown = key;
        if (key !== null) drafts.delete(key);
        Object.assign(live, snapshot(draft ?? left?.value));
        ownDraft(key);
        if (key !== null && left) reclaim(key, left);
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
        // From here on the same text is typed again, not put back: the landing of this send must not take it.
        putBack.delete(key);
        const ids = sending.get(key) ?? new Set<string>();
        ids.add(send.userMessageId);
        sending.set(key, ids);
        sentHere.add(send.userMessageId);
        const unsaved = undurableSends.get(key) ?? new Set<string>();
        unsaved.add(send.userMessageId);
        undurableSends.set(key, unsaved);
        updatePageHold();
        updateUnloadHold();
        void journal
            ?.putComposerSend(
                key,
                {
                    ...snapshot(send.snapshot),
                    ...pairOf(key, send.snapshot),
                    ...hookMark(key, send.snapshot),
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
                    notify: noticeRecovery,
                    released: (id) => finishSendHold(key, id),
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
     * Restores a failed draft send's whole composer, or an ordinary send's text into the main and translation
     * boxes, and writes at once, replacing the hand-off. The caller gates a draft send on all four parts being
     * empty and an ordinary send on both boxes; that one leaves queued files alone, making a new input without
     * the send's ids.
     */
    function placeSend(key: string, send: SendDraft): boolean {
        if (destroyed || removed(key)) return false;
        if (send.composer) {
            Object.assign(at(key), snapshot(send.composer));
            rememberPutBack(key, { ...send.composer, userMessageId: send.userMessageId, sent: "draft" });
        } else at(key).input = send.input;
        if (send.translation) {
            const { input, translation, userMessageId } = send;
            reverseDrafts.set(key, { ...translation });
            if (!send.composer) {
                at(key).translate = translation.source;
                rememberPutBack(key, { input, translate: translation.source, files: [], userMessageId });
            }
        }
        dirty.add(key);
        // What another window has typed in this chat since must not give way to the returning text.
        unshown.add(key);
        // The editable draft now owns these bytes and its hold, even if the journal is unavailable.
        updateUnloadHold();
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
        // Text a closed screen left is shown already: only its row, send and attachments are still unchecked.
        const left = reclaimed.get(key);
        reclaimed.delete(key);
        const current = () =>
            !destroyed &&
            !removed(key) &&
            shown === key &&
            generation === switched &&
            version(key) === edit &&
            (left !== undefined || empty(live));
        if (!journal || !current()) return;
        let taken = left?.value;
        if (left?.stored) {
            const row = await journal.recheckComposer(key, left.stored);
            if (!current()) return;
            if (row === "same") unshown.delete(key);
            else if (row !== undefined && (await fileTyped(key, left, row, checks, current)) && current()) {
                taken = row === "gone" ? undefined : row;
                replaceTaken(key, taken);
            }
            if (!current()) return;
        }
        if (!taken) {
            unshown.add(key);
            // A box emptied just before still has its old text in the row until that is written.
            if (dirty.has(key)) await write(key);
        }
        const draft = taken ? null : await journal.readComposer(key);
        if (!current()) return;
        // A draft typed during a send comes first; the send's hand-off waits for an empty composer.
        const handoff = taken || draft ? null : await journal.readComposerSend(key);
        const value = taken ?? draft ?? handoff;
        if (!current()) return;
        if (!value) {
            unshown.delete(key);
            return;
        }
        if (value.state === "sending" && sending.get(key)?.has(value.userMessageId!)) return;
        let sharedId = false;
        if (value.userMessageId !== undefined) {
            const landed = await checks.landed(value.userMessageId);
            if (!current()) return;
            if (landed) {
                const stays = leftBySend(value);
                const rest = snapshot(stays);
                // The app itself writes the rest: what another tab typed meanwhile must not give way to it.
                if (empty(rest)) unshown.delete(key);
                else unshown.add(key);
                if (taken || !empty(rest)) {
                    // Text typed beside what was sent stays, as a draft of its own and of the same age.
                    if (taken) {
                        const [chaId, chatId] = key.split("\u0000");
                        clearRetry?.({ chaId, chatId });
                    }
                    if (draft) remember(key, draft);
                    Object.assign(at(key), rest);
                    linkBoxes(key, stays);
                    untouched.add(key);
                    const written = write(key, value.userMessageId);
                    finishSendHold(key, value.userMessageId);
                    await written;
                } else if (handoff) {
                    finishSendHold(key, handoff.userMessageId);
                    await journal.settleComposerSend(key, handoff.userMessageId);
                } else {
                    remember(key, value);
                    await journal.removeComposer(key, {
                        userMessageId: value.userMessageId,
                        expected: observed.get(key),
                    });
                }
                return;
            }
            // Older pages could stamp a different original with the hand-off's id when only the sent text matched.
            if (value.sent === "draft" && !value.state) {
                const pending = await journal.readComposerSend(key);
                if (!current()) return;
                sharedId =
                    !!pending && pending.userMessageId === value.userMessageId && !sameComposerSnapshot(pending, value);
            }
        }
        const missing = await missingInlays(value.files, checks.inlayExists);
        if (!current()) return;
        const files = value.files.filter((id) => !missing.has(id));
        Object.assign(live, snapshot({ ...value, files }));
        if (!taken) linkBoxes(key, value);
        ownDraft(key);
        if (!taken) {
            untouched.add(key);
            textChanged(key);
        }
        if (draft) {
            remember(key, draft);
            unshown.delete(key);
            // The chat may still be loading.
            void ensureChatWindowLoaded(refOf(key)).then(
                () => {
                    if (!heldThen.get(key)) heldThen.set(key, heldMessages(key));
                },
                () => {},
            );
        }
        const complete = files.length === value.files.length;
        const unchanged = complete && value.state === "sending" && rememberPutBack(key, value);
        if (handoff) {
            // The restored draft replaces the hand-off at once, so neither an edit nor clearing the
            // composer can bring the send's text back later. A dropped attachment drops both ids.
            const { state, ...sent } = handoff;
            const withoutIds = { ...snapshot(live), ...pairOf(key, live), ...hookMark(key, live) };
            const restored: ComposerValue = unchanged ? handoff : complete ? sent : withoutIds;
            void persist(key, restored, edit, handoff.userMessageId);
            // The draft holds the unload warning itself until it is written.
            finishSendHold(key, handoff.userMessageId);
        } else void settleWaiting(key, value, checks);
        if (complete) {
            if (draft) lastWritten.set(key, contentText(value));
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

    /**
     * Files the text a closed screen left as a recovery draft before another window's `row` takes its place in the
     * box, or nothing does because that window sent or cleared it. Only text typed here, that the window did not go on
     * with and the chat does not show as sent. False if the box has to keep it, unsaved: it could not be filed, or the
     * user has typed on meanwhile.
     */
    async function fileTyped(
        key: string,
        left: KeptDraft,
        row: ComposerValue | "gone",
        checks: RestoreChecks,
        current: () => boolean,
    ): Promise<boolean> {
        if (left.theirs || (row !== "gone" && goesOnWith(row, left.value))) return true;
        const text = await unsentText(key, left, checks);
        if (!text) return true;
        // The other window's own write may have moved it there already.
        const listed = (await journal!.listDrafts()).some(
            (entry) => entry.scope === "composer" && entry.chatKey === key && sameComposerSnapshot(entry.value, text),
        );
        const filed = listed ? undefined : await journal!.fileComposer(key, text, left.stored!.createdAt);
        if (filed !== null && current()) {
            noticeRecovery();
            return true;
        }
        if (filed) void journal!.removeDraft(filed);
        schedule(key);
        return false;
    }

    /** What the chat does not show as sent of the text a closed screen left; null if that is nothing. */
    async function unsentText(key: string, left: KeptDraft, checks: RestoreChecks): Promise<ComposerValue | null> {
        const id = left.value.userMessageId;
        const text = id !== undefined && (await checks.landed(id)) ? leftBySend(left.value) : left.value;
        if (empty(snapshot(text))) return null;
        await ensureChatWindowLoaded(refOf(key)).catch(() => undefined);
        return messagesSince(key, left.seen).some((message) => isSentText(message, text)) ? null : text;
    }

    /** Shows what another window left of a closed screen's text, with that row's ids: its later version, or nothing. */
    function replaceTaken(key: string, value?: ComposerValue): void {
        const [chaId, chatId] = key.split("\u0000");
        clearRetry?.({ chaId, chatId });
        putBack.delete(key);
        Object.assign(live, snapshot(value));
        ownDraft(key);
        untouched.add(key);
        textChanged(key);
        if (!value) return void theirs.delete(key);
        theirs.add(key);
        linkBoxes(key, value);
        remember(key, value);
        unshown.delete(key);
        if (value.state) rememberPutBack(key, value);
        adoptSend(key, value);
    }

    /**
     * A page lost during an ordinary send leaves a hand-off with the Draft text beside it, which the shown draft
     * holds too. Once that send landed it goes at once, or it would bring the text back after the user cleared it.
     */
    async function settleWaiting(key: string, shownDraft: ComposerValue, checks: RestoreChecks): Promise<void> {
        const waiting = await journal!.readComposerSend(key);
        if (!waiting?.draft || waiting.sent || waiting.draft !== shownDraft.draft) return;
        const id = waiting.userMessageId;
        if (id === shownDraft.userMessageId || sending.get(key)?.has(id) || !(await checks.landed(id))) return;
        if (!undurableSends.get(key)?.has(id)) {
            // Without a row of its own, the text shown now has its last stored copy in this hand-off.
            const stored = (await journal!.readComposer(key))?.draft;
            const shownNow = read(key)?.draft;
            if (shownNow && stored !== shownNow && stored !== waiting.draft) return;
        }
        finishSendHold(key, id);
        await journal!.settleComposerSend(key, id);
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
            theirs.delete(candidate);
            unshown.delete(candidate);
            putBack.delete(candidate);
            reclaimed.delete(candidate);
            reopened.delete(candidate);
        }
        updateUnloadHold();
    }

    const hasEmptyBox = (key: string) => shown === key && empty(live);
    async function restoreRecovered(entry: ComposerRecovery): Promise<boolean> {
        const key = entry.chatKey;
        const edit = version(key);
        const switched = generation;
        const current = () =>
            !destroyed &&
            !removed(key) &&
            hasEmptyBox(key) &&
            switched === generation &&
            edit === version(key) &&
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
                linkBoxes(key, value);
                ownDraft(key);
                placed = rememberPutBack(key, value) ? { ...value, state: "sending" } : value;
                remember(key, value);
                dirty.add(key);
                updateUnloadHold();
                finishSendHold(key, entry.value.userMessageId);
                lastWritten.delete(key);
                if (value.userMessageId !== undefined) adoptSend(key, value);
                else clearRetry?.(ref);
                return true;
            },
            missing,
        );
        if (placed && version(key) === edit + 1 && !removed(key) && !destroyed) await persist(key, placed, edit + 1);
        else if (dirty.has(key)) await write(key);
        return restored;
    }

    /** Whether this very text was sent elsewhere since it was stored. A longer message can be another device's own. */
    const sentElsewhere = (key: string, value: ComposerValue) =>
        messagesSince(key, heldThen.get(key)).some(
            (message) => !sentHere.has(message.chatId) && isSentText(message, value, true),
        );

    const registration = { journal, flush, forget, restoreRecovered, hasEmptyBox };
    composers.add(registration);
    if (journal) watchVisibility();
    function destroy(): void {
        if (destroyed) return;
        const flushed = flush();
        const left = new Map<string, KeptDraft>();
        for (const key of new Set([...reopened, ...drafts.keys()])) {
            if (removed(key)) continue;
            dropKept(key);
            const draft = snapshot(read(key));
            if (empty(draft)) continue;
            const value = withIds(key, draft);
            left.set(key, {
                // Typed again while that send still runs, the text is a message of its own.
                value: sending.get(key)?.has(value.userMessageId!) ? draft : value,
                match: observed.get(key),
                untouched: untouched.has(key),
                theirs: theirs.has(key),
                saved: !dirty.has(key),
                seen: heldMessages(key),
                release: () => releaseDraft(key),
            });
        }
        for (const [key, draft] of left) kept.set(key, draft);
        updatePageHold();
        destroyed = true;
        void flushed.then(async () => {
            // A written row can have expired, or been replaced by another window, while its box stayed open.
            for (const [key, draft] of left) {
                if (journal && draft.match && !dirty.has(key))
                    draft.stored = await journal.storedComposer(key, draft.match);
                draft.saved = !!draft.stored;
                // Another window's send took the row. The box must not bring the text back as unsent.
                if (draft.stored === null && sentElsewhere(key, draft.value) && kept.get(key) === draft) dropKept(key);
            }
            updatePageHold();
            const refreshed = await refreshJournalClaims?.();
            for (const key of [...claimedKeys]) if (!left.has(key)) releaseDraft(key, refreshed === false);
        });
        updateUnloadHold();
        generation++;
        for (const key of timers.keys()) cancelTimer(key);
        composers.delete(registration);
    }

    return Object.assign(
        view(() => shown),
        {
            switchTo,
            at,
            flush,
            beginSend,
            settleSend,
            placeSend,
            restore,
            destroy,
            textRevision,
            reverseDrafts,
            hookDrafts,
            removed,
        },
    );
}
