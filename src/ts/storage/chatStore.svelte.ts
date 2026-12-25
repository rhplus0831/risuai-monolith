import { getInitialChatLoadPages } from "../../../shared/chatLoadPages.ts";
import type { TextEditExpectation } from "../../../shared/chats.ts";
import isEqual from "lodash/isEqual";
// First: module effects elsewhere (`stores.svelte`) read `selectedChat()` while this module may still be loading.
import {
    onCharacterSelectionChanged,
    PlaygroundStore,
    selectCharacter,
    selection,
    setChatOpen,
} from "./selection.svelte";
import { setOpenChatBindingSource, settings } from "./settingsViews.svelte";
import {
    chatMemoryAlgorithm,
    chatMemorySummary,
    type ChatMemorySummary,
    type ChatMemoryInput,
} from "../../../shared/chatMemory.ts";
import { MessagePositions } from "./messagePositions";
import { untrack } from "svelte";
import { createSubscriber, SvelteMap, SvelteSet } from "svelte/reactivity";
import { v4 as uuidv4 } from "uuid";
import type {
    ChatGroupResult,
    ChatOp,
    ChatOrderRecord,
    ChatOrderResult,
    ChatRecord,
    ChatSummary,
    MessageAnchor,
} from "../../../shared/chats.ts";
import {
    CHAT_META_FORBIDDEN_KEYS,
    CHAT_META_LIST_KEYS,
    CHAT_META_MERGE_KEYS,
    formatChatMessagePreview,
    loreContentName,
    loreEntryId,
    loreEntryNames,
    patchIdList,
    sortedJson,
    type LoreListField,
} from "../../../shared/chats.ts";
import { chatMetaError, loreOverridesError } from "../../../shared/chatValidation.ts";
import type { ChatStreaming, ChatStreamingSnapshot } from "../../../shared/events.ts";
import type { GenerationChatPatchEvent, GenerationChunkEvent, StreamingMessage } from "../../../shared/jobs.ts";
import { readChatBindingIds, type ChatBindingFields } from "../../../shared/chatBinding.ts";
import {
    type ChangeSet,
    type ChatDeltaBody,
    type ChatMetaFields,
    type ChatPatchBody,
    type ChatRowDeltaBody,
    type ChatRowsManifest,
    type ChatRowsReadResult,
    type ChatWindowRequest,
    type ChatWindowReadResult,
    type ResourceReadRefsResult,
    compareRevision,
    isValidResourceId,
    parseRevisionToken,
} from "../../../shared/resources.ts";
import { firstOverridePerId } from "../../../shared/lore/overrides.ts";
import type { ChatLoreOverride, loreBook } from "../../../shared/database.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import {
    hypaV3DataHoldsSummaries,
    isSealedHypaV3Data,
    sealedHypaV3DataIntact,
    sealedHypaV3DataRevision,
    STRUCTURED_MEMORY_ALGORITHM,
    type SealedHypaV3Data,
} from "../../../shared/structuredMemory.ts";
import {
    CHAT_TRANSLATION_FIELD_TYPES,
    chatTranslationSummary,
    type ChatTranslationFields,
} from "../../../shared/translation/chatSettings.ts";
import { normalizeCandidateFields, selectCandidateChange } from "../../../shared/rerollCandidates.ts";
import { visibleResponseText } from "../../../shared/llm/responseChecks.ts";
import { truncateGraphemes } from "../../../shared/notifications.ts";
import { textHash } from "../../../shared/textHash.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { dropInvalidTranslation, isMessageTranslation } from "../../../shared/translation/messageTranslation.ts";
import { language } from "src/lang";
import { alertConfirm, alertError, alertReloadNotice, alertToast, type RefusedChange } from "../alert";
import type { character, Chat, groupChat, Message, MessageTranslation } from "./database.svelte";
import { characterData, setCharacterChatView } from "./records.svelte";
import { expectationOf } from "./chatExpectation";
import { getResourceEpoch, readRefs, ResourceEpochMismatchError } from "./resourceClient";
import {
    chatTarget,
    journalValueSize,
    MAX_JOURNAL_ENTRY_BYTES,
    orderTarget,
    replacesChatList,
    type ChatLayerValues,
    type OrderLayerValues,
    type JournalBefore,
    type JournalBefores,
    type JournalChatOp,
} from "./draftJournal";

/**
 * The chat mutation module. Chats are server resources of their own
 * (metadata plus one row per message, addressed by `Message.chatId`; each character's chat order is a
 * record of its own). This module holds them: per character, its chat ids in order
 * (the membership), each chat held as a summary, a bounded message window, or a complete chat,
 * reactive, outside the character records. It is the only code that writes them: every call updates
 * the held chats (the mirror) synchronously and queues an operation that the save loop
 * (`resourceSync.svelte.ts`) sends in its next batch. Boot reads summaries only (`assembleChats`).
 * An unloaded selection opens a bounded window (`ensureChatWindowLoaded`). Whole-chat writes require
 * full hydration (`assertCompleteChat`, `ensureFullChatLoaded`, also exposed as `ensureChatLoaded` for
 * legacy callers). Pinned and busy chats stay loaded. Above `MAX_LOADED_CHATS` idle loaded chats,
 * eviction starts with the least recently used. Readers use `chatList`, `chatEntry`, `chatMemberPage`, `chatCount`,
 * `chatMembershipVersion`, `selectedChat`, `findChat`, and the loading functions. Member pages copy
 * only the requested ids; their untracked version changes with membership, order, and holding lifetime.
 * A character wrapper's `chats`/`chatPage` is a view of the loaded chats
 * built here (`setCharacterChatView`) for the shared CBS evaluator, which reads that legacy shape.
 *
 * - Addressing is by `ChatRef` (`chaId`, `chatId`) and message id, never by index.
 * - Per chat, work is unsent (`pending`) or in flight (`inflight`, immutable until the save loop
 *   acknowledges it, requeues it after a failure, or recovers it after a conflict). Unsent operations
 *   of one chat coalesce. A chat never sent is sent as it is in the mirror; a create that was sent
 *   but not acknowledged is resent exactly as sent (it may have landed), followed by later work.
 * - Each chat has a local version that every change bumps (local or from the server); a hook's
 *   baseline records it, so a whole-chat replacement never overwrites a change made meanwhile.
 * - A stale acknowledgement keeps the old base and requests an idle refresh. Only a chat with no
 *   pending/in-flight work, lock, deferral, or quarantine may accept it; this is not a discard.
 * - The selected chat is per tab: `selectChat` records the chat id (`chatPage` in the facade view is
 *   its index).
 * - A server generation job locks the message it writes: nothing but the job may rewrite or
 *   remove it. `applyServerGeneration` writes the streamed text into the mirror without queuing
 *   anything, and the job's end releases its locks, the feed's lock of the same generation
 *   included (`retireGeneration`). A chat `resource` event replaces the chat through
 *   `hydrateChat` (never an outgoing write). Work the server refused for a generating message
 *   (`reason: "generating"`) is kept and retried after `JOB_RETRY_MS`, except its edits of the locked
 *   messages the refusal names, which are dropped with the reload notice and read back with the chat
 *   (also for a tab whose follow of its own job was lost). A conflict on a chat a job
 *   streams into is deferred: it reloads once the job ends. A chat's streamed message is its
 *   `streamingEntry` (the chat screen's display optimization) from its generation's first stream
 *   update until that generation's lock is released; each chat has its own.
 *   `lockedChatKeys` reads the distinct chat keys holding these locks (reactive).
 * - A structured chat's `hypaV3Data` is a projection a whole read overlays: the mirror holds it for
 *   plugins to read, and it never leaves the tab (`sendChat`). A write of the field is decided against
 *   the held value (`keepsHeldHypaV3Data`); a job's copy, which is stored data, leaves it in place
 *   unless it brings summaries of its own (`keepsProjection`). A plugin read's refresh takes a newer
 *   value through `installChatProjection`, fenced on what `chatProjectionState` captured before its
 *   first await: the one change of the field that is no write of the chat, so nothing is queued.
 */

export type ChatRef = { chaId: string; chatId: string };

type WindowState = {
    startIndex: number;
    totalMessages: number;
    hasOlder: boolean;
    hasNewer: boolean;
    /** The server summary's true tail time when the held rows end before the transcript does. */
    lastMessageAt?: number;
    lastMessagePreview?: string;
    omittedMeta: ("memos" | "oocLog")[];
    memoCount: number;
    oocCount: number;
};
const windowStates = new WeakMap<object, WindowState>();
const windowVersions = new SvelteMap<string, number>();
/**
 * Per chat: counts the installs that put another slice in place of the held one for the reader or a
 * send (`loadChatWindow`, `ensureChatTailLoaded`). A background refresh read for the slice held
 * before is refused (`sameSliceView`).
 */
const sliceStamps = new Map<string, number>();
type SliceView = { stamp: number; first: string | undefined; hasNewer: boolean };
/** The held slice a refresh request is built for: its navigation stamp, first row, and side. */
function sliceView(ref: ChatRef): SliceView {
    const chat = heldChat(ref);
    return {
        stamp: sliceStamps.get(keyOf(ref.chaId, ref.chatId)) ?? 0,
        first: chat?.message[0]?.chatId,
        hasNewer: (chat && windowStates.get(chat)?.hasNewer) === true,
    };
}
/** Stream chunks and appended rows keep the view; paging, a jump, or a send's tail install changes it. */
function sameSliceView(ref: ChatRef, view: SliceView): boolean {
    const now = sliceView(ref);
    return now.stamp === view.stamp && now.first === view.first && now.hasNewer === view.hasNewer;
}
function noteSliceReplaced(key: string) {
    sliceStamps.set(key, (sliceStamps.get(key) ?? 0) + 1);
}
/** The held slice's position; absent means a complete transcript and metadata. */
export function chatWindow(ref: ChatRef | null): Readonly<WindowState> | undefined {
    if (!ref) return undefined;
    windowVersions.get(keyOf(ref.chaId, ref.chatId));
    const chat = heldChat(ref);
    return chat ? windowStates.get(chat) : undefined;
}
/**
 * Coordinates of the optimistic transcript: a complete chat counts its held rows, a tail uses start plus
 * held length, and an older window's total includes local append/remove/restore adjustments. `partial`
 * means older or newer rows are missing; omitted metadata alone does not make the transcript partial.
 */
export function chatCoordinates(
    ref: ChatRef | null,
): { startIndex: number; totalMessages: number; partial: boolean } | undefined {
    if (!ref) return undefined;
    const chat = heldChat(ref);
    if (!chat?.message) return undefined;
    const window = chatWindow(ref);
    const partial = !!(window?.hasOlder || window?.hasNewer);
    const startIndex = partial ? window!.startIndex : 0;
    return {
        startIndex,
        totalMessages: window?.hasNewer ? window.totalMessages : startIndex + chat.message.length,
        partial,
    };
}

/** Structural edits shift the unseen suffix too; stream chunks only change existing rows. */
function adjustWindowCount(ref: ChatRef, delta: number) {
    const state = chatWindow(ref);
    if (state) noteWindow(ref, { ...state, totalMessages: state.totalMessages + delta });
}

function noteWindow(ref: ChatRef, state?: WindowState) {
    const chat = heldChat(ref);
    if (!chat) return;
    if (state && (state.hasOlder || state.hasNewer || state.omittedMeta.length)) windowStates.set(chat, state);
    else windowStates.delete(chat);
    const key = keyOf(ref.chaId, ref.chatId);
    windowVersions.set(key, (windowVersions.get(key) ?? 0) + 1);
}
export function chatMetaCount(ref: ChatRef, field: "memos" | "oocLog"): number {
    const state = chatWindow(ref);
    return state?.omittedMeta.includes(field)
        ? state[field === "memos" ? "memoCount" : "oocCount"]
        : Object.keys(heldChat(ref)?.[field] ?? {}).length;
}

type AnyCharacter = character | groupChat;

/** How long a chat whose work the server refused for a generating message waits before it is retried. */
export const JOB_RETRY_MS = 5000;
const SELECTION_STORAGE_KEY = "risu-selected-chats";
const forbiddenMetaKeys = new Set(CHAT_META_FORBIDDEN_KEYS);

const keyOf = (chaId: string, chatId: string) => `${chaId}\u0000${chatId}`;
const messageKeyOf = (ref: ChatRef, messageId: string) => `${keyOf(ref.chaId, ref.chatId)}\u0000${messageId}`;

/** Map transitions invalidate journal layers; in-place changes mark them at their write sites. */
class JournalMap<T> extends Map<string, T> {
    private readonly change: (key: string, before: T | undefined, after: T | undefined) => void;

    constructor(change: (key: string, before: T | undefined, after: T | undefined) => void) {
        super();
        this.change = change;
    }

    override set(key: string, value: T) {
        const before = this.get(key);
        super.set(key, value);
        this.change(key, before, value);
        return this;
    }

    override delete(key: string) {
        const before = this.get(key);
        const removed = super.delete(key);
        if (removed) this.change(key, before, undefined);
        return removed;
    }

    override clear() {
        for (const key of this.keys()) this.delete(key);
    }
}

/** A chat's queued, unsent work. */
type Pending = {
    characterId: string;
    chatId: string;
    /** Never sent: sent as a `create` built from the mirror (with only its generation ops). */
    create: boolean;
    /**
     * A group to send alone before anything else of the chat, exactly as it is (`Resend`): a sent
     * group whose answer was lost (it may have landed), a create that was not acknowledged, or a
     * group the recovery repaired. `create`, `ops`, and `seq` are the newer work behind it; they wait
     * until it is answered and go out in a group of their own.
     */
    resend: Resend | null;
    /** Identity of this unsent batch, independent of a kept resend's id. */
    groupId: string;
    /** Unsent ops, in order. */
    ops: ChatOp[];
    /** Local sequence number of the latest change. */
    seq: number;
    /** Creation time of intent installed by boot recovery. */
    recoveredAt?: number;
};

/**
 * A group kept apart for a resend: its ops, sequence, base, and
 * group id as sent. `inDoubt`: an earlier attempt may have landed (its answer was lost), so it goes
 * out with `retry` and the same id, and the server answers it as before if it did.
 */
type Resend = {
    ops: ChatOp[];
    seq: number;
    baseRevision: string | null;
    groupId: string;
    inDoubt: boolean;
    /** A split cannot send its prefix until the journal replaced the old whole-batch row. */
    unconfirmed?: true;
    recoveredAt?: number;
};

/** Whether the group kept for a resend is a create (the chat may not be on the server yet). */
function isCreateResend(entry: Pending | undefined): boolean {
    return entry?.resend?.ops[0]?.op === "create";
}

/** Whether a chat's queued work (its resend or its unsent ops) deletes it. */
function queuesDelete(entry: Pending | undefined): boolean {
    return !!entry && [...(entry.resend?.ops ?? []), ...entry.ops].some((op) => op.op === "delete");
}

/** One chat group of a batch, as sent (immutable). */
export type SentChatGroup = {
    key: string;
    characterId: string;
    chatId: string;
    baseRevision: string | null;
    ops: ChatOp[];
    seq: number;
    /** The group's id (`ChatGroup.groupId`): fresh for new work, the kept one for a resend. */
    groupId: string;
    /** Sent from a resend: requeued, it is kept apart again (never merged into newer work). */
    resent?: true;
    /** An earlier attempt may have landed: sent with `retry` (`Resend.inDoubt`). */
    inDoubt?: true;
    /** For a create: what the chat is on the server if this whole group landed (replay recognition). */
    expected?: string;
    recoveredAt?: number;
};

export type SentChatOrder = { characterId: string; baseRevision: string; ids: string[]; seq: number };

export type ChatWork = { groups: SentChatGroup[]; orders: SentChatOrder[] };

const chatRevisions = new Map<string, string>();
const characterRevisionKeys = new Map<string, Set<string>>();

function setChatRevision(key: string, revision: string) {
    chatRevisions.set(key, revision);
    const chaId = key.split("\u0000", 1)[0];
    let keys = characterRevisionKeys.get(chaId);
    if (!keys) {
        keys = new Set();
        characterRevisionKeys.set(chaId, keys);
    }
    keys.add(key);
}

function deleteChatRevision(key: string) {
    if (!chatRevisions.delete(key)) return;
    const chaId = key.split("\u0000", 1)[0];
    const keys = characterRevisionKeys.get(chaId);
    if (keys) {
        keys.delete(key);
        if (keys.size === 0) characterRevisionKeys.delete(chaId);
    }
}

function clearChatRevisions() {
    chatRevisions.clear();
    characterRevisionKeys.clear();
}
/**
 * Per chat (`keyOf`): bumped when this client first holds a revision for a chat it did not hold one
 * for (its first save landed or a landed create was recognized; not the boot seed or a restore), so
 * the rows rendered before it without a server transform context render again.
 */
const savedVersions = $state<Record<string, number>>({});
/** Per chat: authoritative installs and acknowledgements that finish its queued work. */
const installVersions = $state<Record<string, number>>({});
const unackedWork = $state<Record<string, boolean>>({});

function recordChatInstall(key: string) {
    untrack(() => {
        installVersions[key] = (installVersions[key] ?? 0) + 1;
    });
}

function syncUnackedWork(key: string) {
    untrack(() => {
        const busy = isBusy(key);
        if ((unackedWork[key] ?? false) !== busy) {
            if (busy) unackedWork[key] = true;
            else delete unackedWork[key];
        }
    });
}

// Keep the reactive read in sync at every work transition. Consumers drain asynchronously,
// after transfers between these collections (for example, in-flight work into quarantine).
class ChatWorkMap<T> extends Map<string, T> {
    override set(key: string, value: T): this {
        super.set(key, value);
        syncUnackedWork(key);
        return this;
    }

    override delete(key: string): boolean {
        const removed = super.delete(key);
        if (removed) syncUnackedWork(key);
        return removed;
    }

    override clear(): void {
        const keys = [...this.keys()];
        super.clear();
        for (const key of keys) syncUnackedWork(key);
    }
}

class ChatWorkSet extends Set<string> {
    override add(key: string): this {
        super.add(key);
        syncUnackedWork(key);
        return this;
    }

    override delete(key: string): boolean {
        const removed = super.delete(key);
        if (removed) syncUnackedWork(key);
        return removed;
    }

    override clear(): void {
        const keys = [...this];
        super.clear();
        for (const key of keys) syncUnackedWork(key);
    }
}

/**
 * Per chat (`keyOf`): the newest revision an acknowledgement of this client's work reported while
 * the held revision stayed older (a stale acknowledgement keeps the older base). The server holds
 * that edit from this revision on, so a copy older than it lacks the edit: no read, job copy, list,
 * or patch below it is installed, whatever the held revision. Dropped once the held revision
 * reaches it, or with the chat.
 */
const ackedRevisions = new Map<string, string>();

/**
 * Chats (`keyOf`) this client still holds a revision of that a server read or list showed gone,
 * while this client keeps them (local work, a quarantine, a generation, a last-chat placeholder,
 * or a delete that cannot be sent): the server's order cannot hold them, so reorders, create indices, and
 * order acknowledgements leave them out (`serverHolds`). The held revision stays (the base of their
 * work, whose conflict removes them). Cleared only by positive membership evidence: a list that
 * places the chat, an acknowledged create whose answer lists the chat in the order, or the revision
 * being dropped. A revision installed otherwise (a late acknowledgement or read from before the
 * deletion) does not clear it.
 */
const absentChats = new Set<string>();

/**
 * Per character id: the resends (`Pending.resend`) of its chats that this tab's deletion of the
 * character settled while their groups may have landed, by chat key. The
 * deletion removes those chats once the server acknowledges it; until then a same-id re-add restores
 * them (`installCharacterChats`), so it reconciles the chats with their group ids and payloads (the
 * in-doubt replay recognition) instead of forgetting a landed create. Dropped when the server shows the
 * character gone (`forgetCharacter`), when its deletion is acknowledged, or when an authoritative
 * chat list of the character is accepted (`acceptRemoteCollection`). A create resend is not kept
 * only when it is not in doubt and this client holds no revision of the chat (`parkResends`).
 */
const parkedResends = new JournalMap<Map<string, { chatId: string; resend: Resend }>>((_id, before, after) => {
    for (const key of new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])) {
        dirtyChatJournal(key, "resend");
    }
});

/** Whether the server's chat order holds the chat as far as this client knows (`absentChats`). */
function serverHolds(key: string): boolean {
    return chatRevisions.has(key) && !absentChats.has(key);
}

/** Records a chat's held revision (every runtime install but the seed): see `savedVersions`. */
function holdChatRevision(key: string, revision: string) {
    const first = !chatRevisions.has(key);
    setChatRevision(key, revision);
    dirtyChatJournal(key, "pending");
    dirtyOrderJournal(key.split("\u0000")[0], "latest");
    if (first) {
        savedVersions[key] = (savedVersions[key] ?? 0) + 1;
    }
    if (!belowAckedRevision(key, revision)) {
        ackedRevisions.delete(key);
    }
}

/** Drops a gone or forgotten chat's revision, acknowledged floor, feed locks, and read-order bookkeeping. */
function dropChatRevision(key: string, keepListedMark = false) {
    unknownTrashMarks.delete(key);
    if (!keepListedMark) {
        trashRevisions.delete(key);
        if (trashMarks[key] !== undefined) {
            delete trashMarks[key];
            membershipVersions.set(key.split("\u0000")[0], ++membershipVersionCounter);
        }
    }
    deleteChatRevision(key);
    ackedRevisions.delete(key);
    absentChats.delete(key);
    idleReadStamps.delete(key);
    dirtyChatJournal(key, "pending");
    dirtyOrderJournal(key.split("\u0000")[0], "latest");
    releaseFeedLocks(`${key}\u0000`);
}

/**
 * Whether a server copy at `revision` is older than an acknowledgement this client received for the
 * chat (`ackedRevisions`): it lacks an edit the server holds. An incomparable revision (another
 * epoch, malformed) counts as older.
 */
function belowAckedRevision(key: string, revision: string): boolean {
    const floor = ackedRevisions.get(key);
    return floor !== undefined && (compareRevision(revision, floor) ?? -1) < 0;
}

/**
 * How many times the chat gained its first held revision (reactive; `savedVersions`): a first save landed,
 * or a landed create was recognized; not the boot seed or a restore. The chat screen renders the chat's
 * rows again on it, since a row rendered before had no server transform context.
 */
export function chatSaveVersion(ref: ChatRef): number {
    return savedVersions[keyOf(ref.chaId, ref.chatId)] ?? 0;
}

/**
 * The chat's installed-state version (reactive): moves when `ackChatWork` empties the chat's work (not a
 * stale acknowledgement, which only marks a refresh) and on every installed copy (a patch or a job
 * hydration of another revision); local edits and stream chunks do not advance it.
 */
export function chatInstallVersion(ref: ChatRef): number {
    return installVersions[keyOf(ref.chaId, ref.chatId)] ?? 0;
}

/** Whether the chat has unacknowledged work (reactive), including refused, deferred, or job-blocked work. */
export function chatHasUnackedWork(ref: ChatRef): boolean {
    return unackedWork[keyOf(ref.chaId, ref.chatId)] ?? false;
}

const orderRevisions = new JournalMap<string>((id) => dirtyOrderJournal(id, "latest"));
const pending = new JournalMap<Pending>((key, before, after) => {
    dirtyChatJournal(key, "pending");
    if ((before?.resend ?? null) !== (after?.resend ?? null)) dirtyChatJournal(key, "resend");
    syncUnackedWork(key);
});
const inflight = new JournalMap<SentChatGroup>((key) => {
    dirtyChatJournal(key, "resend");
    syncUnackedWork(key);
});
const pendingOrders = new JournalMap<number>((id) => dirtyOrderJournal(id, "latest"));
const inflightOrders = new JournalMap<SentChatOrder>((id) => dirtyOrderJournal(id, "sent"));
/** Conflicting sent orders whose outcome waits for an authoritative collection read. */
const recoveringOrders = new JournalMap<SentChatOrder>((id) => dirtyOrderJournal(id, "sent"));
/** Sent vectors whose answers were lost, kept in memory for the next conflict read. */
const lostOrderAttempts = new Map<string, Pick<SentChatOrder, "seq" | "ids">[]>();
/** Chat keys → highest local sequence settled (acknowledged or discarded). */
const settled = new Map<string, number>();
const ordersSettled = new Map<string, number>();
/** Keys whose work a conflict discarded, with the discard sequence (for `flushResources`). */
const discarded = new Map<string, number>();
let discardSequence = 0;
/** Refused intent, retained until an explicit local edit, retry, or discard. Identity fences discards. */
type ChatRefusal = { reason: string; ops: ChatOp[]; create: boolean; delete: boolean; recovered?: true };
const quarantined = new JournalMap<ChatRefusal>((key) => {
    dirtyChatJournal(key, "refused");
    syncUnackedWork(key);
});
/** Refused reorders wait until the ordered ids change. */
const quarantinedOrders = new JournalMap<{ ids: string; reason: string }>((id) => {
    dirtyOrderJournal(id, "refused");
    dirtyOrderJournal(id, "latest");
});
const chatAlerts = new Set<string>();
const orderAlerts = new Set<string>();
let refusalVersion = $state(0);

function notifyRefusals() {
    untrack(() => {
        refusalVersion += 1;
    });
}

function clearChatRefusal(key: string) {
    if (quarantined.delete(key)) notifyRefusals();
}

function clearOrderRefusal(chaId: string) {
    if (quarantinedOrders.delete(chaId)) notifyRefusals();
}
/** Chats whose conflict reload waits for the server job streaming into them. */
const deferred = new ChatWorkSet();
class StaleChats extends SvelteSet<string> {
    override delete(key: string): boolean {
        recoveredOps.delete(key);
        for (const reply of unstoredReplies) if (reply.startsWith(`${key}\u0000`)) unstoredReplies.delete(reply);
        return super.delete(key);
    }

    override clear(): void {
        recoveredOps.clear();
        unstoredReplies.clear();
        super.clear();
    }
}
/** Chats acknowledged on an older base, awaiting an idle read of the server's complete state. */
const staleChats = new StaleChats();
/**
 * Chats a live update announced as changed on the server (`noteRemoteChat`) → the sequence of the
 * latest notice and the revision it announced (null: deleted). Only an idle read that began after
 * that notice clears it, or this client coming to hold that revision another way (its own save, a
 * job's chat event). An eligible row manifest lives with its notice, so every notice reset drops it too.
 */
const noticedChats = new SvelteMap<string, { seq: number; revision: string | null; rows?: ChatRowsManifest }>();
let noticeSeq = 0;
/**
 * Chats with a generation that ended while this tab was not listening: a `hello` no longer lists its lock, and its last
 * write has not come. The comparison of the revisions that follows the `hello` settles them (`noteRemoteChat`).
 */
const missedEnds = new SvelteSet<string>();
/** Bumped when `serverGenerations` or `feedLocks` changes, so the chat screen's lock reads re-run. */
const lockState = $state({ version: 0 });
// Bumped by a generation's first chunk in this tab (`isMessageStreamed`), apart from the lock readers.
const streamedState = $state({ version: 0 });
/**
 * Messages a server generation job writes (`messageKeyOf`) → the job, its generation, the last
 * chunk's sequence, and the streamed text (put back after a chat hydration).
 */
const serverGenerations = new Map<string, { jobId: string; generationId: string; seq: number; text: string }>();
/**
 * Per message (`messageKeyOf`): the newest chunk `seq` of a server generation that the mirror's stored
 * copy holds (from the job's chat events); a streamed text at or below it is older than the copy.
 */
const serverWatermarks = new Map<string, { generationId: string; seq: number }>();
/**
 * Verified stored text behind a held generation's display overlay, at its watermark (undefined
 * without a matching watermark). A compact checkpoint with an ahead buffer cannot prove this text.
 * Entries exist only while their message has a held generation.
 */
const storedGenerationText = new Map<string, { generationId: string; seq: number | undefined; text: string }>();
/**
 * Messages (`messageKeyOf`) whose generation ended without a stored copy reaching the mirror, which had local
 * work: they show the stream until the read that the chat's stale mark asks for, and go with that mark.
 */
const unstoredReplies = new Set<string>();
/**
 * The acknowledged ops of a closed page (`installRecoveredChat`), by chat. The messages they change show the text from
 * before until the read that the chat's stale mark asks for, and the entry goes with that mark.
 */
const recoveredOps = new Map<string, readonly ChatOp[]>();
/**
 * Server generations this tab's job events said are over (`retireGeneration`): their late events are
 * dropped, and so is a feed lock that names one.
 */
const retiredGenerations = new Set<bigint | string>();
// No time or count cut-off is safe for independent feeds. Keep the server's lowercase UUIDs as
// exact 128-bit values. Other spellings remain distinct strings, including uppercase and bare hex.
function generationKey(id: string): bigint | string {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
        ? BigInt("0x" + id.replaceAll("-", ""))
        : id;
}

// Reuse one live reply's lookup across chunks and its packed key when the reply ends.
let lastLiveGeneration: { id: string; key: bigint | string } | undefined;
function isRetiredGeneration(id: string): boolean {
    if (id === lastLiveGeneration?.id) return false;
    const key = generationKey(id);
    if (retiredGenerations.has(key)) return true;
    lastLiveGeneration = { id, key };
    return false;
}

/**
 * Messages (`messageKeyOf`) the change feed announced as locked by a generation job of any tab or
 * device or an adopted whole read → the generation, the chat revision of the
 * frame or snapshot that announced it (null: none), and whether an announcement of that generation
 * said its stored text holds a streamed chunk (`seq` above 0). A lock only: no stream text, no watermark, no
 * retirement, and it never holds the save loop's reads, patches, or reloads (`isChatStreamedHere`).
 * Losing a follow does not release the feed lock. A generation this tab's job events retired does
 * (`retireGeneration`): the feed's own release travels on another socket and may come after the
 * job's end, and a list, `hello`, or read snapshot that still names the generation is older than its end.
 * Whole-read snapshots replace a chat's locks only when issued after its latest feed list, the
 * latest `hello`, and its last honored read. Reads without a stamped snapshot use revisions.
 */
const feedLocks = new Map<string, { generationId: string; revision: string | null; streamed: boolean }>();

/**
 * Retires a generation the server's job events said is over: its job ended or is gone, its job's
 * chat copy no longer lists it, or another generation took its message. Never for lost
 * participation in a running job (`detachServerJob`). Releases a feed lock that names it; the
 * caller bumps `lockState` when this returns true.
 */
function retireGeneration(generationId: string): boolean {
    if (lastLiveGeneration && lastLiveGeneration.id === generationId) {
        retiredGenerations.add(lastLiveGeneration.key);
        lastLiveGeneration = undefined;
    } else {
        retiredGenerations.add(generationKey(generationId));
    }
    let moved = false;
    for (const [messageKey, lock] of feedLocks) {
        if (lock.generationId === generationId) {
            feedLocks.delete(messageKey);
            moved = true;
        }
    }
    return moved;
}
/** One local issue order for feed lists, `hello`, and whole-chat reads; revisions do not order locks. */
let feedLockOrder = 0;
let feedHelloOrder = 0;
const feedChatOrders = new Map<string, number>();
const feedReadOrders = new Map<string, number>();

/** Capture immediately before issuing a whole-chat read and carry it on each adopted `RemoteChat`. */
export function issueChatReadStamp(): number {
    return ++feedLockOrder;
}
/**
 * Per chat: the newest job chat event whose metadata (streaming, releases) was taken, applied or
 * not; an older event's metadata is ignored. The entry's identity fences reads that reuse metadata.
 */
const jobMetadata = new Map<string, { revision: string }>();
/** Chats whose work the server refused for a generating message → when it may be sent again. */
const jobBlocked = new ChatWorkMap<number>();
/** Chat keys → local version, bumped by every change of the chat in the mirror. */
const versions = new Map<string, number>();
let localSeq = 0;
let workListener: ((refreshCharacter?: string) => void) | null = null;
let remoteListener: ((ref: ChatRef) => void) | null = null;

/** Bumped by every mirror write this module makes (the development drift check compares it). */
let mutationToken = 0;

/** The message a chat shows as streaming and the display optimization mode it streams with. */
export type StreamingEntry = { messageId: string; mode: Chat["activeStreamingDisplayOptimizationMode"] };

/**
 * Per chat (`keyOf`): the message a server job of this tab streams into, for the chat screen's
 * display optimization (client-only), and the generation that set it. The first stream update
 * captures the configured mode. Releasing the generation's lock clears its entry unless a later
 * generation in the chat took over.
 */
const streamingChats: Record<string, StreamingEntry & { generationId: string }> = $state({});

/** An unloaded chat's summary: list metadata and the derived time of its last message. */
type ChatEntryMeta = {
    /**
     * Derived, never written: kept across summary ingestion, whole-chat copies, and eviction; never laid
     * from a pending summary over a loaded chat.
     */
    lastMessageAt?: number;
    lastMessagePreview?: string;
    name: string;
    pinned?: boolean;
    folderId?: string;
    bindedPersona?: string;
    promptPresetId?: string;
    modelPresetId?: string;
    bindingReview?: boolean;
    fmIndex: number;
    /** The character version snapshot the chat is pinned to; absent while it follows its owner's current card. */
    characterVersionId?: string;
} & ChatTranslationFields &
    ChatMemorySummary;

/**
 * One character's chats: the ids in order (its membership), the loaded chats by id, and the summaries
 * of the chats that are not loaded (`slot` keys). Every member is in exactly one of the two.
 */
class HeldChats {
    ids = $state<string[]>([]);
    chats = $state<Record<string, Chat>>({});
    summaries = $state<Record<string, ChatEntryMeta>>({});
    activeIds = $derived(this.ids.filter((id) => trashMarks[keyOf(this.chaId, id)] === undefined));
    constructor(readonly chaId: string) {}
}

/** One member as `setChatList` takes it: loaded (`chat`) or as its summary (`meta`). */
type ChatEntry = { id: string; chat?: Chat; meta?: ChatEntryMeta };

/**
 * The key of an id in the held dictionaries (`held`, `chosen`, `HeldChats.chats`): prefixed, so an
 * accepted id named like an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is an
 * own key like any other (the dictionaries are `$state` objects, which keep `Object.prototype`).
 */
const slot = (id: string) => `#${id}`;

/**
 * The chats this module holds, per `chaId` (reactive). The membership changes only through this
 * module's membership writes (create, delete, reorder, a remote chat or collection); a load never adds
 * a chat to a list, and a server copy never loads a chat (only a load does).
 */
const held: Record<string, HeldChats> = $state({});
/** Synchronous membership invalidation; versions are never reused after a holding is removed. */
const membershipVersions = new Map<string, number>();
let membershipVersionCounter = 0;

type ChatMembershipIndex = {
    ids: Set<string>;
    track: () => void;
    notify?: () => void;
};
// Every ids write and holding replacement calls bumpChatMembership before another membership read.
const membershipIndexes = new Map<string, ChatMembershipIndex>();

function bumpChatMembership(chaId: string) {
    membershipVersions.set(chaId, ++membershipVersionCounter);
    const index = membershipIndexes.get(chaId);
    membershipIndexes.delete(chaId);
    index?.notify?.();
}

const messagePositions = new MessagePositions();

/** The selected chat id per character (this tab; reactive). */
const chosen: Record<string, string> = $state({});
/** Per character, bumped by every change of its selected chat (`chatSelectionVersion`). */
const selectionVersions = new Map<string, number>();

/** Sets a character's selected chat, bumping its selection version. */
function choose(chaId: string, id: string) {
    chosen[slot(chaId)] = id;
    selectionVersions.set(chaId, (selectionVersions.get(chaId) ?? 0) + 1);
}

/**
 * How many times a character's selected chat changed in this tab (not reactive): an action that
 * selects a result after an await compares it, so a newer selection is kept (also A, then B, then A).
 */
export function chatSelectionVersion(chaId: string): number {
    return selectionVersions.get(chaId) ?? 0;
}

/**
 * Pins per character (`pinChats`, keyed by `chaId`) and per chat (`pinChat`, keyed by `keyOf`): a
 * pinned chat, or every chat of a pinned character, is never evicted while a consumer works. Each
 * lifetime of a character's held chats has its own counters, so a release from before a reset never
 * takes a later pin.
 */
const pins = new Map<string, { count: number }>();

/** How many idle loaded chats a tab keeps (`trimLoadedChats`); busy, pinned, and selected ones do not count. */
export const MAX_LOADED_CHATS = 8;
/**
 * The keys of the loaded chats (kept by the list helpers below), so a trim with few loaded chats
 * costs nothing. A key here whose chat is no longer loaded is skipped by the trim.
 */
const loadedKeys = new Set<string>();
/** Per chat key: when it was last loaded, selected, or found loaded by `ensureChatLoaded` (eviction order). */
const lastUse = new Map<string, number>();
let useCounter = 0;
let trimTimer: ReturnType<typeof setTimeout> | null = null;
/** The loads of unloaded chats in flight, per chat key, with the owner lifetime they were issued in. */
/**
 * The loads in flight, per chat: concurrent loads of one chat share its read, and a reset of the
 * character's chats (`chatOwnerToken`) ends the load with nothing.
 */
const loading = new Map<string, { lifetime: string; promise: Promise<DeepReadonly<Chat> | undefined> }>();
/** How many times a load reads a chat again when the server answers older than the held revision. */
const MAX_LOAD_READS = 3;
/** Chats per read request of a load (well inside the server's per-request cap). */
const LOAD_CHUNK = 500;
/**
 * A read request (`deadlineChatRead`) aborts after this and rejects with `chatLoadTimedOut`;
 * a shared load drops, so the next request reads again.
 */
export const CHAT_READ_DEADLINE_MS = 60_000;

/**
 * Per character, the lifetime of its held chats: advanced whenever they are installed, forgotten, or
 * replaced by the boot assembly. A load fenced on it never applies across a reset of its owner.
 */
const lifetimes = new Map<string, number>();
let lifetimeCounter = 0;
/** Advanced by every boot assembly, which replaces every character's held chats at once. */
let assemblyEpoch = 0;

function renewLifetime(chaId: string) {
    lifetimeCounter += 1;
    lifetimes.set(chaId, lifetimeCounter);
}

function lifetimeOf(chaId: string): string {
    return `${assemblyEpoch}/${lifetimes.get(chaId) ?? 0}`;
}

/**
 * A token of the current lifetime of a character's held chats: it changes when they are installed
 * (an add or a replacement), forgotten, or replaced by a boot assembly. An operation that captures it
 * before an await and finds it changed afterwards works on another owner, even under the same ids.
 */
export function chatOwnerToken(chaId: string): string {
    return lifetimeOf(chaId);
}

export type ChatJournalKey = { scope: "chat" | "order"; target: string };
type JournalProjection =
    | { scope: "chat"; target: string; layers: Partial<ChatLayerValues>; splitGroupId?: string }
    | { scope: "order"; target: string; layers: Partial<OrderLayerValues> };
type LayerCache<T> = {
    generations: Partial<Record<keyof T, number>>;
    projected: Partial<Record<keyof T, number>>;
    layers: Partial<T>;
};
const journalChats = new Map<string, LayerCache<ChatLayerValues>>();
const journalOrders = new Map<string, LayerCache<OrderLayerValues>>();
let journalListener: ((key: ChatJournalKey) => void) | null = null;
let conflictListener: ((projection: JournalProjection) => void) | null = null;
// A create's serialized mirror is needed only while its unsent batch exists. Decode separate
// journal and wire copies so neither consumer can change the other.
const createSnapshots = new WeakMap<Pending, { chat: Chat; version: number; json: string }>();

function dirtyLayer<T>(views: Map<string, LayerCache<T>>, target: string, layer: keyof T) {
    let view = views.get(target);
    if (!view) {
        view = { generations: {}, projected: {}, layers: {} };
        views.set(target, view);
    }
    view.generations[layer] = (view.generations[layer] ?? 0) + 1;
}

function dirtyChatJournal(key: string, layer: keyof ChatLayerValues) {
    const [chaId, chatId] = key.split("\u0000");
    if (
        !journalChats.has(key) &&
        !pending.has(key) &&
        !inflight.has(key) &&
        !quarantined.has(key) &&
        !parkedResends.get(chaId)?.has(key)
    )
        return;
    dirtyLayer(journalChats, key, layer);
    // A compact in-flight write projects complete intent into the recovery-draft layer.
    if (layer === "resend") dirtyLayer(journalChats, key, "refused");
    journalListener?.({ scope: "chat", target: chatTarget(chaId, chatId) });
}

function dirtyOrderJournal(chaId: string, layer: keyof OrderLayerValues) {
    if (
        !journalOrders.has(chaId) &&
        !pendingOrders.has(chaId) &&
        !inflightOrders.has(chaId) &&
        !recoveringOrders.has(chaId) &&
        !quarantinedOrders.has(chaId)
    )
        return;
    dirtyLayer(journalOrders, chaId, layer);
    journalListener?.({ scope: "order", target: orderTarget(chaId) });
}

function projectedLayer<T, K extends keyof T>(view: LayerCache<T>, name: K, project: () => T[K] | undefined) {
    const generation = view.generations[name] ?? 0;
    if (view.projected[name] !== generation) {
        view.layers[name] = project();
        view.projected[name] = generation;
    }
}

function queuedChatLayer(key: string): ChatLayerValues["pending"] | undefined {
    const entry = pending.get(key);
    if (!entry || (!entry.create && entry.ops.length === 0)) return;
    const ops = journalOps(entry.ops);
    let createSnapshot: Chat | undefined;
    if (entry.create) {
        const chat = heldChat({ chaId: entry.characterId, chatId: entry.chatId });
        if (chat && isCompleteChat(chat)) {
            const version = versions.get(key) ?? 0;
            let cached = createSnapshots.get(entry);
            if (cached?.chat !== chat || cached.version !== version) {
                cached = { chat, version, json: JSON.stringify(withoutProjection(chat)) };
                createSnapshots.set(entry, cached);
            }
            createSnapshot = sendChat(chat, cached.json);
        }
    }
    return {
        ops,
        baseRevision: chatRevisions.get(key) ?? null,
        groupId: entry.groupId,
        ...(createSnapshot ? { createSnapshot } : {}),
        ...(entry.ops.some((op) => op.op === "delete") ? { delete: true } : {}),
    };
}

/** Take the WeakMap sidecar before cloning the original operation objects. */
function journalOps(ops: readonly ChatOp[]): JournalChatOp[] {
    return clone(
        ops.map((op) => ({ op: journalForm(op), ...(beforeValues.has(op) ? { before: beforeValues.get(op) } : {}) })),
    );
}

/** The befores Apply needs to merge a whole list by entry, kept beside ops that stay exactly as sent. */
function listBefores(ops: readonly ChatOp[]): { befores?: JournalBefores } {
    const befores = ops.map((op) => (replacesChatList(journalForm(op)) && beforeValues.get(op)) || null);
    return befores.some((before) => before !== null) ? { befores } : {};
}

function resendLayer(group: Resend | SentChatGroup): ChatLayerValues["resend"] {
    return clone({
        ops: group.ops.map(journalForm),
        ...listBefores(group.ops),
        baseRevision: group.baseRevision,
        groupId: group.groupId,
        seq: group.seq,
        inDoubt: !!group.inDoubt,
    });
}

/** All retained attempts, including a conflict response and a parked or compact resend. */
function retainedChatGroups(key: string, group?: SentChatGroup): (Resend | SentChatGroup)[] {
    const [chaId] = key.split("\u0000");
    return [
        ...new Map(
            [group, inflight.get(key), pending.get(key)?.resend, parkedResends.get(chaId)?.get(key)?.resend]
                .filter((entry) => entry != null)
                .map((entry) => [entry.groupId, entry]),
        ).values(),
    ];
}

/**
 * Capture only abandoned work, while its mirror and operation sidecars still exist. Conflict
 * replacement, gone/locally deleted chats, deferred reloads and collection removals reach here
 * before accepting the server copy. Pending befores, conflicted/in-flight/parked resends and refused
 * intent must survive that replacement. On parent removal or a lost same-id create, forgetCharacter
 * calls this for chat work and separately captures order intent through the conflict listener.
 * With fulfilledDelete, this capture omits delete operations already fulfilled by the parent removal.
 */
function captureChatConflict(
    key: string,
    options: { group?: SentChatGroup; gone?: boolean; fulfilledDelete?: boolean } = {},
) {
    if (!conflictListener) return;
    const [chaId, chatId] = key.split("\u0000");
    const entry = pending.get(key);
    const refusal = quarantined.get(key);
    const groups = retainedChatGroups(key, options.group);
    const keep = (op: ChatOp) => !options.fulfilledDelete || op.op !== "delete";
    const layers: Partial<ChatLayerValues> = {};
    for (const group of groups) {
        const ops = group.ops.filter(keep);
        if (!ops.length) continue;
        if (layers.resend) conflictListener({ scope: "chat", target: key, layers: { resend: layers.resend } });
        layers.resend = resendLayer({ ...group, ops });
    }
    const queued = queuedChatLayer(key);
    if (queued) {
        queued.ops = queued.ops.filter(({ op }) => keep(op));
        if (options.fulfilledDelete) delete queued.delete;
        if (queued.ops.length || queued.createSnapshot) layers.pending = queued;
    }
    if (refusal) {
        const ops = refusal.ops.filter(keep);
        if (ops.length || refusal.create)
            layers.refused = clone({
                ...refusal,
                ops: ops.map(journalForm),
                ...listBefores(ops),
                delete: !options.fulfilledDelete && refusal.delete,
            });
    }
    if (!Object.keys(layers).length) return;
    // The mirror lacks the message edits of recovered resends. A loaded server copy cannot stand in for
    // their final local transcript; those gone chats and partial mirrors retain operations for Export only.
    const mirrorHoldsIntent = !groups.some((group) => group.recoveredAt !== undefined) && !refusal?.recovered;
    if (options.gone && !mirrorHoldsIntent && layers.pending) delete layers.pending.createSnapshot;
    if (options.gone && mirrorHoldsIntent) {
        const chat = heldChat({ chaId, chatId });
        if (chat && isCompleteChat(chat))
            layers.pending = {
                ...(layers.pending ?? {
                    ops: [],
                    baseRevision: chatRevisions.get(key) ?? null,
                    groupId: entry?.groupId ?? groups[0]?.groupId ?? uuidv4(),
                }),
                createSnapshot: sendChat(chat),
            };
    }
    conflictListener({ scope: "chat", target: key, layers });
}

function captureQueuedOrder(chaId: string) {
    if (!conflictListener) return;
    const refused = quarantinedOrders.get(chaId);
    const layers: Partial<OrderLayerValues> = refused
        ? { refused: { ids: JSON.parse(refused.ids), reason: refused.reason } }
        : pendingOrders.has(chaId)
          ? { latest: { baseRevision: orderRevisions.get(chaId) ?? null, ids: [...memberIds(chaId)] } }
          : {};
    if (Object.keys(layers).length) conflictListener({ scope: "order", target: orderTarget(chaId), layers });
}

function captureSentOrder(order: SentChatOrder | undefined) {
    if (order)
        conflictListener?.({
            scope: "order",
            target: orderTarget(order.characterId),
            layers: { sent: { baseRevision: order.baseRevision, ids: [...order.ids] } },
        });
}

/**
 * Detached, cached journal layers owned by the chat module. Subscription includes work queued
 * before the adapter starts. Projection never takes work, clears a refusal, or changes the mirror.
 * A chat projects resend (exact ops/base/groupId/sequence/doubt; compact text writes retain
 * complete intent as recovery drafts), pending (real unsent ops and their
 * befores, held base, batch id, optional create snapshot/delete), and refused intent; an empty pending
 * shell is not intent. Resend and refused keep only the befores of whole lists (`listBefores`).
 * Each pending batch mints its groupId before journaling, shared by normal
 * dispatch and whole-batch keepalive so the server remembers the journaled identity.
 * Orders project in-flight/recovering sent, pending latest except the identical quarantined vector,
 * and refused. A lost order answer returns to the current pending vector, never an exact resend.
 * Create snapshots are reused until mirror content changes; a pending edit does not clone an
 * unchanged resend. Taken groups/orders must be projected after oversized groups are quarantined,
 * before dispatch; order rebases dirty sent again. Acks, Retry, refusal, discard, conflict repair,
 * collection acceptance and base changes must invalidate layers even without another local edit.
 * src/ts/storage/resourceSync.svelte.ts consumes these projections; it alone writes mutation rows.
 */
export const chatJournal = {
    /**
     * Receives only discarded intent for src/ts/storage/resourceSync.svelte.ts to queue as drafts.
     * Generating refusals capture only removed locked-message ops. Orders capture the discarded
     * sent/latest/refused vector (including acknowledgement rebase and keepPendingOrder losses),
     * never a surviving newer reorder; superseded parked groups are captured as resend. Explicit
     * discardRefused omits the user's chosen discard but still captures collateral losses.
     */
    setConflictListener(listener: ((projection: JournalProjection) => void) | null) {
        conflictListener = listener;
    },
    setListener(listener: ((key: ChatJournalKey) => void) | null) {
        journalListener = listener;
        if (listener) {
            for (const target of journalChats.keys()) listener({ scope: "chat", target });
            for (const target of journalOrders.keys()) listener({ scope: "order", target });
        }
    },
    project({ scope, target }: ChatJournalKey): JournalProjection {
        if (scope === "chat") {
            const view = journalChats.get(target);
            if (!view) return { scope, target, layers: {} };
            const [chaId] = target.split("\u0000");
            const resend =
                inflight.get(target) ?? pending.get(target)?.resend ?? parkedResends.get(chaId)?.get(target)?.resend;
            // A lore change names the entries it expects, so a later page can send it again as it was.
            const compactResend = resend?.ops.some((op) => op.op === "patchText");
            projectedLayer(view, "resend", () =>
                resend && !compactResend
                    ? clone({
                          ops: resend.ops,
                          ...listBefores(resend.ops),
                          baseRevision: resend.baseRevision,
                          groupId: resend.groupId,
                          seq: resend.seq,
                          inDoubt: !!resend.inDoubt,
                      })
                    : undefined,
            );
            projectedLayer(view, "pending", () => queuedChatLayer(target));
            projectedLayer(view, "refused", () => {
                const refused = quarantined.get(target);
                if (refused)
                    return clone({
                        ...refused,
                        ops: refused.ops.map(journalForm),
                        ...listBefores(refused.ops),
                    });
                if (resend && compactResend) {
                    // Older journal readers cannot replay these preconditions. Preserve complete
                    // intent for explicit recovery; replacing the wire op with an unconditional
                    // resend could overwrite another writer's text.
                    return clone({
                        ops: resend.ops.map(journalForm),
                        ...listBefores(resend.ops),
                        create: resend.ops.some((op) => op.op === "create"),
                        delete: resend.ops.some((op) => op.op === "delete"),
                        reason: language.chatSaveRefused,
                    });
                }
                return undefined;
            });
            return {
                scope,
                target,
                layers: { ...view.layers },
                ...(resend && "unconfirmed" in resend && resend.unconfirmed ? { splitGroupId: resend.groupId } : {}),
            };
        }
        const view = journalOrders.get(target);
        if (!view) return { scope, target, layers: {} };
        projectedLayer(view, "sent", () => {
            const sent = inflightOrders.get(target) ?? recoveringOrders.get(target);
            return sent ? { baseRevision: sent.baseRevision, ids: [...sent.ids] } : undefined;
        });
        projectedLayer(view, "latest", () =>
            pendingOrders.has(target) && quarantinedOrders.get(target)?.ids !== sendableOrderText(target)
                ? { baseRevision: orderRevisions.get(target) ?? null, ids: [...memberIds(target)] }
                : undefined,
        );
        projectedLayer(view, "refused", () => {
            const refused = quarantinedOrders.get(target);
            return refused ? { ids: JSON.parse(refused.ids) as string[], reason: refused.reason } : undefined;
        });
        return { scope, target, layers: { ...view.layers } };
    },
    splitGroupId(target: string): string | undefined {
        const [chaId] = target.split("\u0000");
        const resend = pending.get(target)?.resend ?? parkedResends.get(chaId)?.get(target)?.resend;
        return resend?.unconfirmed ? resend.groupId : undefined;
    },
    confirmSplit(target: string, groupId: string) {
        const [chaId] = target.split("\u0000");
        const resend = pending.get(target)?.resend ?? parkedResends.get(chaId)?.get(target)?.resend;
        if (resend?.unconfirmed && resend.groupId === groupId) {
            delete resend.unconfirmed;
            notifyWork();
        }
    },
};

/** Registers the save loop's wake-up; called when new chat work is queued. */
export function setChatWorkListener(listener: ((refreshCharacter?: string) => void) | null) {
    workListener = listener;
}

/** Registers a listener for chats replaced by a server copy (another tab or device wrote them). */
export function setRemoteChatListener(listener: ((ref: ChatRef) => void) | null) {
    remoteListener = listener;
}

export type ChatRemoval = { chaId: string; chatId: string | null };
const removalListeners = new Set<(removal: ChatRemoval) => void>();

/** Observes deletions here and on the server; null chatId means every chat of the character. */
export function onChatRemoved(listener: (removal: ChatRemoval) => void): () => void {
    removalListeners.add(listener);
    return () => removalListeners.delete(listener);
}

function notifyRemoval(removal: ChatRemoval) {
    for (const listener of removalListeners) {
        try {
            listener(removal);
        } catch (error) {
            console.warn("[Chat removal]", error);
        }
    }
}

export type ChatMessageRemoval = { chaId: string; chatId: string } & (
    { ids: readonly string[] } | { survivingIds: ReadonlySet<string> }
);
const messageRemovalListeners = new Set<(removal: ChatMessageRemoval) => void>();

/** Observes message deletions here and on the server, including full-copy projections onto a window. */
export function onMessagesRemoved(listener: (removal: ChatMessageRemoval) => void): () => void {
    messageRemovalListeners.add(listener);
    return () => messageRemovalListeners.delete(listener);
}

function notifyMessagesRemoved(removal: ChatMessageRemoval) {
    for (const listener of messageRemovalListeners) {
        try {
            listener(removal);
        } catch (error) {
            console.warn("[Chat message removal]", error);
        }
    }
}

function messageIdSet(messages: readonly Message[]): Set<string> {
    const ids = new Set<string>();
    for (const message of messages) {
        if (message.chatId) ids.add(message.chatId);
    }
    return ids;
}

function nextSeq() {
    localSeq += 1;
    return localSeq;
}

/** Records that a chat changed in the mirror (its version, and the drift check's token). */
function changed(key: string) {
    versions.set(key, (versions.get(key) ?? 0) + 1);
    if (pending.get(key)?.create) dirtyChatJournal(key, "pending");
    mutationToken += 1;
}

export function requestChatListRefresh(chaId: string) {
    workListener?.(chaId);
}

function notifyWork() {
    workListener?.();
}

/** A detached deep copy; a read-only input comes back mutable (pass `T` explicitly then). */
function clone<T>(value: T | DeepReadonly<T>): T {
    return value === undefined ? (value as T) : (JSON.parse(JSON.stringify(value)) as T);
}

/** A JSON object that is not an array (a map field's value, a patch's fields). */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The raw character, untracked; a matching index hint avoids searching for its id. */
function findCharacter(chaId: string, indexHint?: number): AnyCharacter | undefined {
    const characters = characterData();
    const hinted = indexHint === undefined ? undefined : characters[indexHint];
    const character = hinted?.chaId === chaId ? hinted : characters.find((entry) => entry?.chaId === chaId);
    return character as unknown as AnyCharacter | undefined;
}

function requireCharacter(chaId: string): AnyCharacter {
    const character = findCharacter(chaId);
    if (!character) {
        throw new Error(`No character ${chaId}`);
    }
    return character;
}

/** The held chats of a character, created empty for a write. */
function holdingOf(chaId: string): HeldChats {
    if (!held[slot(chaId)]) {
        held[slot(chaId)] = new HeldChats(chaId);
        bumpChatMembership(chaId);
    }
    return held[slot(chaId)];
}

/** The held chats of a character, or undefined when it holds none. */
function holdingAt(chaId: string): HeldChats | undefined {
    return held[slot(chaId)];
}

/** A detached copy of all member ids in order, including chats in the trash. */
export function memberIds(chaId: string): string[] {
    return [...(holdingAt(chaId)?.ids ?? [])];
}

/** Visibility is independent of the transcript's save base, including across eviction and busy reads. */
const trashRevisions = new Map<string, string>();
// List readers subscribe to the displayed mark, independently of revision-only deliveries.
const trashMarks = $state<Record<string, number | "absent">>({});
const unknownTrashMarks = new Set<string>();
// Keep a fence after removing a member so an older collection cannot resurrect its incarnation.
const deletedRevisions = new Map<string, string>();
const trashListeners = new Set<(ref: ChatRef) => void>();

/** Observes accepted trash state synchronously, before a late request can revive cancelled work. */
export function onChatTrashed(listener: (ref: ChatRef) => void): () => void {
    trashListeners.add(listener);
    return () => trashListeners.delete(listener);
}

function retiredChat(key: string, revision: string): boolean {
    if (!deletedRevisions.has(key)) return false;
    const deleted = parseRevisionToken(deletedRevisions.get(key));
    const next = parseRevisionToken(revision);
    return !!deleted && (!next || next.epoch !== deleted.epoch || next.seq <= deleted.seq);
}

export function isActiveChat(ref: ChatRef): boolean {
    return isMember(ref) && trashMarks[keyOf(ref.chaId, ref.chatId)] === undefined;
}

function latestChatRevision(key: string): string | undefined {
    const mark = trashRevisions.get(key);
    const body = chatRevisions.get(key);
    return mark && (!body || (compareRevision(mark, body) ?? -1) >= 0) ? mark : body;
}

/** Fence a missing read against both body installs and independent trash state deliveries. */
export function chatReadRevision(ref: ChatRef): string | null {
    return latestChatRevision(keyOf(ref.chaId, ref.chatId)) ?? null;
}

/** The acknowledged revision of the displayed mark, captured before asking the user. */
export function chatTrashRevision(ref: ChatRef): string | null {
    const key = keyOf(ref.chaId, ref.chatId);
    const entry = pending.get(key);
    if (
        !isMember(ref) ||
        !serverHolds(key) ||
        unknownTrashMarks.has(key) ||
        entry?.create ||
        isCreateResend(entry) ||
        inflight.get(key)?.ops[0]?.op === "create"
    )
        return null;
    return trashRevisions.get(key) ?? null;
}

function activeIds(chaId: string): string[] {
    return holdingAt(chaId)?.activeIds ?? [];
}

export function installChatTrashState(ref: ChatRef, revision: string, trashedAt: number | null | undefined) {
    const key = keyOf(ref.chaId, ref.chatId);
    if (!isMember(ref) || retiredChat(key, revision)) return;
    const prior = latestChatRevision(key);
    const order = prior === undefined ? 1 : compareRevision(revision, prior);
    if (order === null || order < 0) return;
    if (trashedAt === undefined) {
        if (revision === trashRevisions.get(key)) return;
        if (!chatRevisions.has(key)) return;
        trashRevisions.set(key, revision);
        unknownTrashMarks.add(key);
        notifyWork();
        return;
    }
    trashRevisions.set(key, revision);
    unknownTrashMarks.delete(key);
    if (trashedAt !== null) {
        for (const listener of trashListeners) {
            try {
                listener(ref);
            } catch (error) {
                console.warn("[Chat trash]", error);
            }
        }
    }
    if (trashMarks[key] === (trashedAt ?? undefined)) return;
    const wasOpen =
        selection.characterId === ref.chaId &&
        (selection.chatOpen || ref.chaId === "§playground") &&
        selectedChatId(ref.chaId) === ref.chatId;
    if (trashedAt === null) delete trashMarks[key];
    else trashMarks[key] = trashedAt;
    membershipVersions.set(ref.chaId, ++membershipVersionCounter);
    if (wasOpen && trashedAt !== null) {
        setChatOpen(false);
        if (ref.chaId === "§playground") {
            selectCharacter(null);
            PlaygroundStore.set(1);
        }
        alertReloadNotice(language.chatTrash.closed);
    }
    syncSelection(ref.chaId);
}

/** Whether the chat is a member of its character's list. */
function isMember(ref: ChatRef): boolean {
    const holding = holdingAt(ref.chaId);
    if (!holding) {
        return false;
    }
    let index = membershipIndexes.get(ref.chaId);
    if (!index) {
        index = buildMembershipIndex(holding);
        membershipIndexes.set(ref.chaId, index);
    }
    index.track();
    return index.ids.has(ref.chatId);
}

function buildMembershipIndex(holding: HeldChats): ChatMembershipIndex {
    const index: ChatMembershipIndex = {
        // Only the invalidation signal subscribes the caller, never every element of the ids array.
        ids: untrack(() => new Set(holding.ids)),
        track: createSubscriber((update) => {
            index.notify = () => untrack(update);
            return () => {
                index.notify = undefined;
            };
        }),
    };
    return index;
}

/** A character's loaded member chats in order, writable here only (unloaded members are left out). */
function chatsOf(chaId: string, activeOnly = false): Chat[] {
    const holding = holdingAt(chaId);
    if (!holding) {
        return [];
    }
    const ids = activeOnly ? activeIds(chaId) : holding.ids;
    return ids.map((id) => holding.chats[slot(id)]).filter((chat): chat is Chat => chat !== undefined);
}

/** A loaded chat, writable (this module only). */
function heldChat(ref: ChatRef): Chat | undefined {
    return holdingAt(ref.chaId)?.chats[slot(ref.chatId)];
}

/** Whether the mirror holds the chat body. A partial window counts as loaded. */
function isLoaded(ref: ChatRef): boolean {
    return heldChat(ref) !== undefined;
}

/** Whether all active chats have complete histories and metadata. */
export function chatsLoaded(chaId: string): boolean {
    const holding = holdingAt(chaId);
    return (
        !holding ||
        holding.activeIds.every((id) => {
            const chat = holding.chats[slot(id)];
            const state = chat && windowStates.get(chat);
            return chat !== undefined && (!state || (!state.hasOlder && !state.hasNewer && !state.omittedMeta.length));
        })
    );
}

/** Only the final message by position counts, even when an earlier message has a time. */
function lastMessageTime(
    chat: { message: readonly { time?: unknown }[] },
    window = windowStates.get(chat),
): number | undefined {
    const time = window?.hasNewer
        ? window.totalMessages > 0
            ? window.lastMessageAt
            : undefined
        : chat.message.at(-1)?.time;
    return typeof time === "number" && Number.isFinite(time) ? time : undefined;
}

/** Detached older windows retain the server summary's actual tail preview. */
function lastMessagePreview(
    chat: { message: readonly { data?: unknown }[] },
    window = windowStates.get(chat),
): string | undefined {
    return window?.hasNewer
        ? window.totalMessages > 0
            ? window.lastMessagePreview
            : undefined
        : formatChatMessagePreview(chat.message.at(-1)?.data);
}

/**
 * Summary fields from a chat or summary (`name` "", `fmIndex` -1, `pinned` only when true).
 * Lists omit activity so reading their metadata never subscribes to messages. `window` is the
 * coverage of a copy that is not installed yet: a detached copy's activity is its window's.
 */
function metaOf(
    source: {
        message?: readonly { time?: unknown; data?: unknown }[];
        lastMessageAt?: unknown;
        lastMessagePreview?: unknown;
        name?: unknown;
        pinned?: unknown;
        folderId?: unknown;
        bindedPersona?: unknown;
        promptPresetId?: unknown;
        modelPresetId?: unknown;
        bindingReview?: unknown;
        fmIndex?: unknown;
        characterVersionId?: unknown;
    } & ChatMemoryInput,
    includeActivity = true,
    window?: WindowState,
): ChatEntryMeta {
    const meta: ChatEntryMeta = {
        name: typeof source.name === "string" ? source.name : "",
        fmIndex: typeof source.fmIndex === "number" ? source.fmIndex : -1,
    };
    if (includeActivity) {
        const time =
            source.message !== undefined
                ? lastMessageTime(source as { message: readonly { time?: unknown }[] }, window)
                : source.lastMessageAt;
        if (typeof time === "number" && Number.isFinite(time)) {
            meta.lastMessageAt = time;
        }
        const preview =
            source.message !== undefined
                ? lastMessagePreview(source as { message: readonly { data?: unknown }[] }, window)
                : source.lastMessagePreview;
        if (typeof preview === "string") meta.lastMessagePreview = preview;
    }
    if (typeof source.folderId === "string") {
        meta.folderId = source.folderId;
    }
    if (typeof source.bindedPersona === "string") {
        meta.bindedPersona = source.bindedPersona;
    }
    if (typeof source.promptPresetId === "string") {
        meta.promptPresetId = source.promptPresetId;
    }
    if (typeof source.modelPresetId === "string") {
        meta.modelPresetId = source.modelPresetId;
    }
    if (typeof source.bindingReview === "boolean") {
        meta.bindingReview = source.bindingReview;
    }
    if (source.pinned === true) {
        meta.pinned = true;
    }
    if (typeof source.characterVersionId === "string" && source.characterVersionId !== "") {
        meta.characterVersionId = source.characterVersionId;
    }
    // List-editable translation and memory metadata, as the server summary carries them.
    Object.assign(meta, chatTranslationSummary(source as Record<string, unknown>), chatMemorySummary(source));
    return meta;
}

/** A member as an entry (loaded or summary), or undefined when it is not a member. */
function entryAt(chaId: string, id: string): ChatEntry | undefined {
    const holding = holdingAt(chaId);
    if (!holding || !isMember({ chaId, chatId: id })) {
        return undefined;
    }
    const chat = holding.chats[slot(id)];
    return chat ? { id, chat } : { id, meta: holding.summaries[slot(id)] ?? metaOf({}) };
}

/** Puts a chat into a character's list at `index` (loaded and a member); returns the held copy. */
function insertChat(chaId: string, index: number, chat: Chat): Chat {
    const holding = holdingOf(chaId);
    messagePositions.drop(keyOf(chaId, chat.id!));
    loadedKeys.add(keyOf(chaId, chat.id!));
    holding.chats[slot(chat.id!)] = chat;
    delete holding.summaries[slot(chat.id!)];
    holding.ids.splice(index, 0, chat.id!);
    bumpChatMembership(chaId);
    dirtyOrderJournal(chaId, "latest");
    return holding.chats[slot(chat.id!)];
}

/** Puts a chat into a character's list at `index` as its summary (not loaded). */
function insertSummary(chaId: string, index: number, id: string, meta: ChatEntryMeta) {
    const holding = holdingOf(chaId);
    messagePositions.drop(keyOf(chaId, id));
    loadedKeys.delete(keyOf(chaId, id));
    holding.summaries[slot(id)] = meta;
    delete holding.chats[slot(id)];
    holding.ids.splice(index, 0, id);
    bumpChatMembership(chaId);
    dirtyOrderJournal(chaId, "latest");
}

/** Takes a chat out of a character's list (loaded or not). */
function removeChat(chaId: string, chatId: string) {
    const holding = holdingAt(chaId);
    if (!holding) {
        return;
    }
    const index = holding.ids.indexOf(chatId);
    if (index !== -1) {
        holding.ids.splice(index, 1);
        bumpChatMembership(chaId);
    }
    loadedKeys.delete(keyOf(chaId, chatId));
    messagePositions.drop(keyOf(chaId, chatId));
    delete holding.chats[slot(chatId)];
    delete holding.summaries[slot(chatId)];
    dirtyOrderJournal(chaId, "latest");
    if (pending.get(keyOf(chaId, chatId))?.create) dirtyChatJournal(keyOf(chaId, chatId), "pending");
}

/** Drops everything held for a character (its list, loaded chats, and summaries). */
function dropHeld(chaId: string) {
    for (const id of holdingAt(chaId)?.ids ?? []) {
        loadedKeys.delete(keyOf(chaId, id));
        messagePositions.drop(keyOf(chaId, id));
    }
    delete held[slot(chaId)];
    bumpChatMembership(chaId);
    dirtyOrderJournal(chaId, "latest");
    for (const [key, entry] of pending) {
        if (entry.characterId === chaId && entry.create) dirtyChatJournal(key, "pending");
    }
}

/** Replaces a character's whole list (membership, order, loaded chats, and summaries) with `entries`. */
function setChatList(chaId: string, entries: readonly ChatEntry[]) {
    const holding = holdingOf(chaId);
    for (const id of holding.ids) {
        loadedKeys.delete(keyOf(chaId, id));
        messagePositions.drop(keyOf(chaId, id));
    }
    const chats: Record<string, Chat> = {};
    const summaries: Record<string, ChatEntryMeta> = {};
    for (const entry of entries) {
        messagePositions.drop(keyOf(chaId, entry.id));
        if (entry.chat) {
            chats[slot(entry.id)] = entry.chat;
            loadedKeys.add(keyOf(chaId, entry.id));
        } else {
            summaries[slot(entry.id)] = entry.meta ?? metaOf({});
        }
    }
    holding.chats = chats;
    holding.summaries = summaries;
    holding.ids = entries.map((entry) => entry.id);
    bumpChatMembership(chaId);
    dirtyOrderJournal(chaId, "latest");
    for (const entry of entries) {
        const key = keyOf(chaId, entry.id);
        if (pending.get(key)?.create) dirtyChatJournal(key, "pending");
    }
}

/** Loaded chats as list entries. */
function loadedEntries(chats: readonly Chat[]): ChatEntry[] {
    return chats.map((chat) => ({ id: chat.id!, chat }));
}

/** The loaded chat; read-only (change it through this module). Tracked when read reactively. */
export function findChat(ref: ChatRef): DeepReadonly<Chat> | undefined {
    return heldChat(ref);
}

// Bound misses independently of live rows. A long-lived chat can accumulate arbitrary old source ids.
const MAX_MISSING_SOURCES = 2048;
const sourceRows = new WeakMap<
    object,
    { revision: string; rows: SvelteMap<string, Message>; missing: Set<string>; unverified?: Set<string> }
>();

/** A job's window copy says nothing about detached rows. Keep them for display only until their new read lands. */
function carrySourcePreviews(current: Chat, next: Chat, base: string, revision: string) {
    const cached = sourceRows.get(current);
    if (!cached || cached.revision !== base) return;
    if (revision === base) {
        sourceRows.set(next, cached);
        return;
    }
    const before = parseRevisionToken(base);
    const after = parseRevisionToken(revision);
    if (!before || !after || before.epoch !== after.epoch || before.seq !== after.seq) return;
    sourceRows.set(next, { revision, rows: cached.rows, missing: new Set(), unverified: new Set(cached.rows.keys()) });
}

/** The held row by id. Only bookmark and memo previews may display a detached row awaiting revalidation. */
export function heldMessageById(ref: ChatRef, id: string, mode?: "preview"): DeepReadonly<Message> | undefined {
    const chat = heldChat(ref);
    const held = chat?.message[messagePositions.positionOf(keyOf(ref.chaId, ref.chatId), chat, id)];
    if (held || !chat) return held;
    if (!chatCoordinates(ref)?.partial) return;
    const cached = sourceRows.get(chat);
    if (!cached || cached.revision !== chatReadRevision(ref)) return;
    if (mode !== "preview" && cached.unverified?.has(id)) return;
    return cached.rows.get(id);
}

/** True only for absence proved by the held transcript or a successful named read at its current revision. */
export function isChatMessageMissing(ref: ChatRef, id: string): boolean {
    const chat = heldChat(ref);
    if (!chat || messagePositionOf(ref, id) >= 0) return false;
    if (!chatCoordinates(ref)?.partial) return true;
    const cache = sourceRows.get(chat);
    return cache?.revision === chatReadRevision(ref) && cache.missing.has(id);
}

/** The message's current position in the held chat, or -1 when either is absent. */
export function messagePositionOf(ref: ChatRef, id: string): number {
    const chat = heldChat(ref);
    return chat ? messagePositions.positionOf(keyOf(ref.chaId, ref.chatId), chat, id) : -1;
}

function requireChat(ref: ChatRef): Chat {
    // A write needs the chat's owner in the character list as well (never an orphan's chats).
    const chat = findCharacter(ref.chaId) ? heldChat(ref) : undefined;
    if (!chat) {
        throw new Error(`No chat ${ref.chatId} in character ${ref.chaId}`);
    }
    return chat;
}

/** The ref of a chat of a character. */
export function chatRef(character: { chaId: string }, chat: DeepReadonly<Chat>): ChatRef {
    return { chaId: character.chaId, chatId: chat.id! };
}

/**
 * The selected chat id of a character (this tab): its chosen chat while that is an active member, else
 * its first active chat; null when it holds none. Reactive; a read never writes the selection.
 */
export function selectedChatId(chaId: string): string | null {
    const holding = holdingAt(chaId);
    if (!holding || holding.ids.length === 0) {
        return null;
    }
    const id = chosen[slot(chaId)];
    return id !== undefined && isActiveChat({ chaId, chatId: id }) ? id : (activeIds(chaId)[0] ?? null);
}

/** The index of a character's selected chat in its list (the facade's `chatPage`); 0 when it holds none. */
export function selectedChatIndex(chaId: string): number {
    const id = selectedChatId(chaId);
    return id === null ? 0 : Math.max(0, activeIds(chaId).indexOf(id));
}

/**
 * The ref of the selected character's selected chat, or null (at home, or before its chats are held).
 * It names the chat also while that chat is still loading (`selectedChat()` is null then).
 */
export function currentChatRef(): ChatRef | null {
    const chaId = selection.characterId;
    const chatId = chaId === null ? null : selectedChatId(chaId);
    return chaId !== null && chatId !== null ? { chaId, chatId } : null;
}

/**
 * The selected character's selected chat, or null at home and while it loads (`selectedChatLoad`);
 * the selected chat is never evicted. Reactive.
 */
export function selectedChat(): DeepReadonly<Chat> | null {
    const ref = currentChatRef();
    return ref === null ? null : (heldChat(ref) ?? null);
}

/**
 * A detached legacy copy for plugins and hooks: `copy` (a chat-free character)
 * with its active chats as plain copies in order and `chatPage`, the index of
 * `chatId` when it is listed, else of the selected chat. Every active member must be loaded or supplied in
 * `detached` (plain server copies, used without copying again); throws otherwise. Loaded chats are
 * preferred and copied from the held store. The caller pins them across any preceding awaits.
 * Its `lastInteraction` is filled with the derived last-chatted time when positive, for plugins.
 */
export function withChatsCopy<T extends { chaId: string; lastInteraction?: unknown }>(
    copy: T,
    chatId?: string,
    detached?: ReadonlyMap<string, Chat>,
): T & { chats: Chat[]; chatPage: number } {
    const holding = holdingAt(copy.chaId);
    const chats = activeIds(copy.chaId).map((id) => {
        const held = holding!.chats[slot(id)];
        if (held) return clone<Chat>(held);
        const chat = detached?.get(id);
        if (!chat) throw new Error(`The chats of ${copy.chaId} are not loaded`);
        return chat;
    });
    const listed = chatId === undefined ? -1 : chats.findIndex((chat) => chat.id === chatId);
    let lastChatted: number;
    if (detached) {
        let newest: number | undefined;
        for (const chat of chats) {
            const held = holding!.chats[slot(chat.id!)];
            const time = held
                ? lastMessageTime(held, chatWindow({ chaId: copy.chaId, chatId: chat.id! }))
                : lastMessageTime(chat);
            if (time !== undefined) {
                newest = newest === undefined ? time : Math.max(newest, time);
            }
        }
        lastChatted =
            newest ??
            (typeof copy.lastInteraction === "number" && Number.isFinite(copy.lastInteraction)
                ? copy.lastInteraction
                : 0);
    } else {
        lastChatted = characterLastChattedAt(copy.chaId, copy.lastInteraction);
    }
    return {
        ...copy,
        ...(lastChatted > 0 ? { lastInteraction: lastChatted } : {}),
        chats,
        chatPage:
            listed !== -1
                ? listed
                : detached
                  ? Math.max(
                        0,
                        chats.findIndex((chat) => chat.id === selectedChatId(copy.chaId)),
                    )
                  : selectedChatIndex(copy.chaId),
    };
}

/** The selected chat's index among a character's loaded chats (the facade view's `chatPage`); -1 when it is not loaded. */
function compatChatPage(chaId: string): number {
    const id = selectedChatId(chaId);
    return id === null ? -1 : chatsOf(chaId, true).findIndex((chat) => chat.id === id);
}

/** How many chats a character has (its list's length; reactive over the membership only). */
export function chatCount(chaId: string): number {
    return holdingAt(chaId)?.ids.length ?? 0;
}

/**
 * A detached page of active member ids (trashed chats left out) in current order, sliced before building
 * the id-only entries.
 */
export function chatMemberPage(chaId: string, offset: number, end?: number): { id: string }[] {
    return untrack(() =>
        activeIds(chaId)
            .slice(offset, end)
            .map((id) => ({ id })),
    );
}

/** Untracked membership/order version, advanced synchronously on writes and holding creation/removal. */
export function chatMembershipVersion(chaId: string): number {
    return membershipVersions.get(chaId) ?? 0;
}

/**
 * The newest last-message time among a character's active chats (reactive). Loaded chats use their own
 * final message, including an undated one; detached older windows use their server summary's tail.
 * Summaries serve unloaded chats. The frozen legacy
 * value is a fallback only when no chat supplies a finite time, never part of the maximum, and the
 * stored `lastInteraction` is never written or migrated from it (`withChatsCopy` fills a derived copy
 * for plugins).
 */
export function characterLastChattedAt(chaId: string, fallback?: unknown): number {
    const holding = holdingAt(chaId);
    let newest: number | undefined;
    for (const id of activeIds(chaId)) {
        const chat = holding!.chats[slot(id)];
        const time = chat
            ? lastMessageTime(chat, chatWindow({ chaId, chatId: id }))
            : holding!.summaries[slot(id)]?.lastMessageAt;
        if (typeof time === "number" && Number.isFinite(time)) {
            newest = newest === undefined ? time : Math.max(newest, time);
        }
    }
    return newest ?? (typeof fallback === "number" && Number.isFinite(fallback) ? fallback : 0);
}

/**
 * Fresh summaries in member order, read only from this tab: loaded chats supply their name and
 * final message time (the server summary's time for detached older windows), unloaded chats their held summary.
 * Unknown times are omitted. Snapshots capture the preview immediately. With "live", a loaded
 * chat's text is read by the consuming row, so a stream update leaves the ordering alone.
 * Synchronous and read-only: never loads, pins, flushes, or changes a chat; returns no message counts.
 */
export function chatSummaryList(
    chaId: string,
    previewMode: "snapshot" | "live" = "snapshot",
): { id: string; name: string; lastMessageAt?: number; lastMessagePreview?: string }[] {
    const holding = holdingAt(chaId);
    return activeIds(chaId).map((id) => {
        const chat = holding!.chats[slot(id)];
        const summary = holding!.summaries[slot(id)];
        const name = (chat ?? summary)?.name;
        const window = chatWindow({ chaId, chatId: id });
        const time = chat ? lastMessageTime(chat, window) : summary?.lastMessageAt;
        const item = {
            id,
            name: typeof name === "string" ? name : "",
            ...(typeof time === "number" && Number.isFinite(time) ? { lastMessageAt: time } : {}),
        };
        if (chat && previewMode === "live") {
            return {
                ...item,
                get lastMessagePreview() {
                    return lastMessagePreview(chat, window);
                },
            };
        }
        const preview = chat ? lastMessagePreview(chat, window) : summary?.lastMessagePreview;
        return preview !== undefined ? { ...item, lastMessagePreview: preview } : item;
    });
}

/** One entry of a character's chat list (`chatList`): what a chat list shows, never a whole chat. */
export type ChatListEntry = { id: string; trashedAt?: number } & Omit<
    ChatEntryMeta,
    "lastMessageAt" | "lastMessagePreview"
>;

/**
 * A character's chats as list entries, in order (reactive over the listed fields and the
 * membership only, so a streamed message does not recompute it): from the loaded chat, or from the
 * summary of a chat that is not loaded. Includes `pinned` without loading messages. A summary is never a `Chat`.
 */
export function chatList(chaId: string): ChatListEntry[] {
    const holding = holdingAt(chaId);
    if (!holding) {
        return [];
    }
    return holding.ids.map((id) => listEntry(holding, id));
}

export function activeChatList(chaId: string): ChatListEntry[] {
    return activeIds(chaId).map((id) => listEntry(holdingAt(chaId)!, id));
}

/** Active chat pins in list order, without subscribing to names or other list fields. */
export function pinnedActiveChatIds(chaId: string): string[] {
    const holding = holdingAt(chaId);
    if (!holding) return [];
    return holding.activeIds.filter((id) => (holding.chats[slot(id)] ?? holding.summaries[slot(id)])?.pinned === true);
}

export function trashedChatList(chaId: string): (ChatListEntry & { trashedAt: number })[] {
    return chatList(chaId).filter(
        (entry): entry is ChatListEntry & { trashedAt: number } => entry.trashedAt !== undefined,
    );
}

export function activeChatCount(chaId: string): number {
    return activeIds(chaId).length;
}

/** A member's list entry, loaded or not, or undefined when it is not a member (reactive like `chatList`). */
export function chatEntry(ref: ChatRef): ChatListEntry | undefined {
    const holding = holdingAt(ref.chaId);
    return holding && isMember(ref) ? listEntry(holding, ref.chatId) : undefined;
}

/**
 * The character version snapshot a member chat is pinned to (`Chat.characterVersionId`), from the
 * loaded chat, else from its summary; undefined while it follows its owner's current card or is not
 * a member. Reactive over that one field: the readers that resolve a chat's card run for every row
 * and CBS variable, and `chatEntry` would subscribe each of them to every list field.
 */
export function chatCharacterVersionId(ref: ChatRef): string | undefined {
    const holding = holdingAt(ref.chaId);
    const id = (holding?.chats[slot(ref.chatId)] ?? holding?.summaries[slot(ref.chatId)])?.characterVersionId;
    return typeof id === "string" && id !== "" ? id : undefined;
}

/**
 * How many member chats of every held character pass `test`, each by its list entry (loaded or
 * summary). Untracked: a snapshot for a confirmation, not a live count.
 */
export function countChatEntries(test: (entry: ChatListEntry) => boolean): number {
    return untrack(() => {
        let count = 0;
        for (const holding of Object.values(held)) {
            for (const id of holding.ids) {
                if (test(listEntry(holding, id))) {
                    count += 1;
                }
            }
        }
        return count;
    });
}

function listEntry(holding: HeldChats, id: string): ChatListEntry {
    const chat = holding.chats[slot(id)];
    // Lists track metadata only; activity readers use `characterLastChattedAt` independently.
    const mark = trashMarks[keyOf(holding.chaId, id)];
    return {
        id,
        ...metaOf(chat ?? holding.summaries[slot(id)] ?? {}, false),
        ...(typeof mark === "number" ? { trashedAt: mark } : {}),
    };
}

/** A chat as the mirror holds it: a plain copy without the client-only streaming flags. */
function projectChat(chat: Chat, json?: string): Chat {
    const copy = json === undefined ? clone<Chat>(chat) : (JSON.parse(json) as Chat);
    delete copy.isStreaming;
    delete copy.activeStreamingDisplayOptimizationMode;
    copy.message ??= [];
    return copy;
}

/** Whether a chat field holds a projection: only a read gives it, and no write or journal takes it. */
function isProjection(field: string, value: unknown): boolean {
    return field === "hypaV3Data" && isSealedHypaV3Data(value);
}

/**
 * Whether a stored `value` of a chat field leaves the projection `held` in place: stored data never
 * holds one, and a stored value with no summaries owns nothing (`hypaV3DataHoldsSummaries`), absent or
 * empty alike. A value with summaries, or a read's sealed one, takes over.
 *
 * This rule applies to a job's copy and a patch's `meta` or field changes. Whole reads (`applyRemoteChat`,
 * `installRead`) take the field as answered instead: an absent field cannot preserve an old projection.
 */
function keepsProjection(field: string, held: unknown, value: unknown): boolean {
    return isProjection(field, held) && !isSealedHypaV3Data(value) && !hypaV3DataHoldsSummaries(value);
}

/**
 * A whole chat for a stored-data boundary, with any sealed `hypaV3Data` left out. This also guards the
 * recovered create converted to a replacement on refusal retry; its copy can predate the current mirror.
 */
function withoutProjection(chat: Chat): Chat {
    if (!isSealedHypaV3Data(chat.hypaV3Data)) {
        return chat;
    }
    const { hypaV3Data: _projected, ...stored } = chat;
    return stored;
}

/** Whether the mirror holds every message and all metadata required for a whole-chat snapshot. */
function isCompleteChat(chat: Chat): boolean {
    const window = windowStates.get(chat);
    return !window || (!window.hasOlder && !window.hasNewer && window.omittedMeta.length === 0);
}

/**
 * A chat built from the mirror for a write or journal snapshot: `projectChat` without a projection. Creates,
 * replacements, journal snapshots and retries of refused mirror writes all use this shape.
 * `projectChat` retains the value for `captureChatBaseline`, so a write's diff compares what it read.
 * Recovered resends replay their exact ops without passing through here.
 * `server/src/data/chatStore.ts` also strips sealed fields from writes a stale tab or recovered resend carries.
 */
function sendChat(chat: Chat, json?: string): Chat {
    if (!isCompleteChat(chat)) throw new Error("Load the complete chat before replacing it");
    return withoutProjection(projectChat(chat, json));
}

function validateChatMeta(meta: unknown, checkMemos = true) {
    const error = chatMetaError(meta, checkMemos);
    if (error !== null) throw new Error(error);
}

/** Candidate fields are optional. Skip the serialized size check for ordinary messages. */
function validateMessageInput(message: unknown) {
    if (!isPlainRecord(message)) throw new Error("message must be an object");
    if (message.role !== "user" && message.role !== "char") throw new Error("message.role must be user or char");
    if (typeof message.data !== "string") throw new Error("message.data must be a string");
    if (
        message.candidates !== undefined ||
        message.selected !== undefined ||
        message.candidatesRevision !== undefined ||
        message.scriptstateCheckpoint !== undefined
    ) {
        normalizeCandidateFields(message, (field) => {
            throw new Error(`message.${field} is malformed or exceeds its size limit`);
        });
    }
}

/** Imports check every chat before adding folders or chats. Repairable ids and translations stay untouched here. */
export function validateChatInput(chat: DeepReadonly<Partial<Chat>>) {
    validateChatMeta(chat);
    const messages = chat.message ?? [];
    if (!Array.isArray(messages)) throw new Error("chat.message must be an array");
    for (const message of messages) validateMessageInput(message);
}

/**
 * Checks incoming rows and prepares their owned copies as the server stores them. Missing, invalid
 * or duplicate ids get fresh ones and invalid translations are dropped. A hook's existing rows are
 * checked with their patches, since a removed row or a conflicting field can be skipped.
 */
function prepareMessages(
    messages: Message[],
    existing?: ReadonlyMap<string, number>,
    baseline?: ReadonlyMap<string, Message>,
) {
    if (!Array.isArray(messages)) throw new Error("chat.message must be an array");
    const taken = new Set<string>();
    for (const message of messages) {
        const id = message?.chatId;
        const assign = !isValidResourceId(id) || taken.has(id) || existing?.has(id);
        if (assign || !baseline?.has(id)) validateMessageInput(message);
        dropInvalidTranslation(message);
        if (assign) message.chatId = uuidv4();
        taken.add(message.chatId);
    }
}

function pendingFor(ref: ChatRef, newBatch = false): Pending {
    const key = keyOf(ref.chaId, ref.chatId);
    let entry = pending.get(key);
    if (!entry) {
        entry = {
            characterId: ref.chaId,
            chatId: ref.chatId,
            groupId: uuidv4(),
            create: false,
            resend: null,
            ops: [],
            seq: 0,
        };
        pending.set(key, entry);
    } else if (newBatch) {
        entry.groupId = uuidv4();
    }
    return entry;
}

/** The highest local sequence of a chat's queued or in-flight work. */
function workSeq(key: string): number {
    const entry = pending.get(key);
    return Math.max(entry?.seq ?? 0, entry?.resend?.seq ?? 0, inflight.get(key)?.seq ?? 0);
}

/**
 * Local metadata stays off the wire and follows copied ops through clones, reanchoring and
 * message-id acknowledgements. Coalescing retains the first before value or absence per touched
 * field, as defined by src/ts/storage/draftJournal.ts JournalBefore/JournalChatOp.
 */
const beforeValues = new WeakMap<ChatOp, JournalBefore>();
// Durable recovery keeps complete intent so it can compare/recover without the old text or lore array.
const journalForms = new WeakMap<ChatOp, ChatOp>();
const journalForm = (op: ChatOp): ChatOp => journalForms.get(op) ?? op;
/** Whole replacements that implicitly unset candidate fields on a retained message. */
const candidateFieldRemovals = new WeakSet<ChatOp>();

/** The part still owed; null is settled, with skipped content owned by Apply. Undefined is ambiguous. */
export type RecoveryChatWrite = {
    remaining: ChatOp | null | undefined;
    ignoredTranslation?: Extract<ChatOp, { op: "setTranslation" }>;
    missingTarget?: Extract<ChatOp, { op: "setText" | "setMessage" | "patchMessage" | "setTranslation" }>;
    answered?: true;
    onAnswer?: () => void;
};
const recoveryReceipts = new WeakMap<ChatOp, RecoveryChatWrite>();
let recoveryCapture: { ref: ChatRef; writes: RecoveryChatWrite[]; last?: ChatOp } | undefined;

/** Capture the actual by-id writes, after writer-side validation and omission of equal fields. */
export function captureRecoveryChatWrites<T>(ref: ChatRef, writes: RecoveryChatWrite[], apply: () => T): T {
    const previous = recoveryCapture;
    recoveryCapture = { ref, writes };
    try {
        return apply();
    } finally {
        recoveryCapture = previous;
    }
}

function fieldsBefore(target: object, fields: Iterable<string>): JournalBefore {
    const values = target as Record<string, unknown>;
    // A projection is left out: what an op overwrites on the server is no field at all.
    return {
        value: clone(
            Object.fromEntries(
                [...fields]
                    .filter((key) => Object.hasOwn(values, key) && !isProjection(key, values[key]))
                    .map((key) => [key, values[key]]),
            ),
        ),
    };
}

/**
 * Leaves the text of an `unstoredReplies` message out of what an edit replaces: the server holds another one, and
 * an edit that named the stream as the text it was made on would be refused.
 */
function withoutUnstoredText(ref: ChatRef, id: string, before: JournalBefore): JournalBefore {
    if ("value" in before && staleChats.has(keyOf(ref.chaId, ref.chatId)) && unstoredReplies.has(messageKeyOf(ref, id)))
        delete (before.value as Partial<Message>).data;
    return before;
}

/** Whether the mirror still shows a message from before a closed page's change of it, on its way or acknowledged. */
function lacksRecoveredEdit(ref: ChatRef, id: string): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    const resend = inflight.get(key) ?? pending.get(key)?.resend;
    const ops = resend?.recoveredAt === undefined ? recoveredOps.get(key) : resend.ops;
    return !!ops?.some((op) => targetsLocked(op, new Set([id])));
}

function touchedFields(op: ChatOp): string[] {
    if (op.op === "setText" || op.op === "patchText") return ["data"];
    if (op.op === "patchLore") return [op.field];
    if (op.op === "patchMessage" || op.op === "meta") {
        return [
            ...Object.keys(op.set ?? {}),
            ...(op.unset ?? []),
            ...(op.op === "meta" ? [...Object.keys(op.merge ?? {}), ...Object.keys(op.mergeUnset ?? {})] : []),
            ...(op.op === "meta" ? Object.keys({ ...op.listAdd, ...op.listRemove }) : []),
        ];
    }
    return [];
}

function coalescedBefore(last: ChatOp, next: ChatOp): JournalBefore | undefined {
    const before = beforeValues.get(last);
    const later = beforeValues.get(next);
    if (
        (last.op !== "patchMessage" && last.op !== "meta") ||
        !before ||
        !("value" in before) ||
        !later ||
        !("value" in later)
    )
        return before;
    const touched = new Set(touchedFields(last));
    const values =
        next.op === "setText" || next.op === "patchText"
            ? { data: later.value }
            : (later.value as Record<string, unknown>);
    return {
        value: {
            ...(before.value as object),
            ...Object.fromEntries(
                touchedFields(next)
                    .filter((key) => !touched.has(key) && Object.hasOwn(values, key))
                    .map((key) => [key, values[key]]),
            ),
        },
    };
}

function copyOpBefore<T extends ChatOp>(source: ChatOp, copy: T): T {
    if (journalForms.has(source)) journalForms.set(copy, clone<ChatOp>(journalForm(source)));
    if (candidateFieldRemovals.has(source)) candidateFieldRemovals.add(copy);
    const receipt = recoveryReceipts.get(source);
    if (receipt) recoveryReceipts.set(copy, receipt);
    const before = beforeValues.get(source);
    if (before) beforeValues.set(copy, clone<JournalBefore>(before));
    return copy;
}

/** Names on ops about to be sent what each one replaced here; in place, since the maps above know them by identity. */
function nameExpectations(ops: readonly ChatOp[]) {
    for (const op of ops) Object.assign(op, expectationOf(op, beforeValues.get(op)));
}

/** Queues an explicit local edit after its admitted mirror write; writers preflight with planChatRefusalRelease. */
function enqueueLocalEdit(ref: ChatRef, op: ChatOp, before?: JournalBefore) {
    if (before) beforeValues.set(op, before);
    if (releaseChatRefusal(ref) === "snapshot") {
        // The replacement/create already includes this edit, including an append's new ids.
        notifyWork();
        return;
    }
    const entry = pendingFor(ref);
    entry.seq = nextSeq();
    const last = entry.ops[entry.ops.length - 1];
    const capture = recoveryCapture?.ref === ref ? recoveryCapture : undefined;
    // Capture the touched-field union before coalesce changes the earlier op.
    const mergedBefore = last ? coalescedBefore(last, op) : undefined;
    if (last && (capture ? capture.last === last : !recoveryReceipts.has(last)) && coalesce(last, op)) {
        if (candidateFieldRemovals.has(op)) candidateFieldRemovals.add(last);
        if (mergedBefore) beforeValues.set(last, mergedBefore);
    } else {
        entry.ops.push(op);
        if (capture) {
            // Keep this op identifiable even when other edits share its eventual group.
            const receipt = { remaining: journalForm(op) };
            capture.last = op;
            capture.writes.push(receipt);
            recoveryReceipts.set(op, receipt);
        }
    }
    dirtyChatJournal(keyOf(ref.chaId, ref.chatId), "pending");
    notifyWork();
}

/**
 * Folds `next` into `last` (both unsent, consecutive) when the result is the same.
 * Compact text spans keep their separate baselines and wire representation.
 */
function coalesce(last: ChatOp, next: ChatOp): boolean {
    // Keep compare-and-set intent attached to the exact operation that observed it.
    if (
        (last.op === "meta" && (last.memoPins || last.expectFolderId !== undefined)) ||
        (next.op === "meta" && (next.memoPins || next.expectFolderId !== undefined))
    )
        return false;
    if (last.op === "patchLore" && next.op === "patchLore" && last.field === next.field) {
        // Keep the first patch's stored-id requirements. Adding a new set key would let a missing
        // entry through. Repeated edits of the same entries need only their final values.
        const whole = journalForms.get(next);
        if (
            !whole ||
            !journalForms.has(last) ||
            !last.set ||
            !next.set ||
            next.remove ||
            last.order.length !== next.order.length ||
            last.order.some((id, i) => next.order[i] !== id) ||
            Object.keys(next.set).some((id) => !Object.hasOwn(last.set!, id)) ||
            (last.field === "loreOverrides" && loreOverridesError(Object.values(last.set)))
        )
            return false;
        last.set = { ...last.set, ...next.set };
        journalForms.set(last, whole);
        const receipt = recoveryReceipts.get(last);
        if (receipt) receipt.remaining = whole;
        return true;
    }
    if (last.op === "setText" && next.op === "setText" && !last.generation && !next.generation && last.id === next.id) {
        // The second edit must accept the first edit's output for every row the first could accept.
        if (
            (next.expectBaseLength !== undefined && next.expectBaseLength !== last.text.length) ||
            (next.expectBaseHash !== undefined && next.expectBaseHash !== textHash(last.text)) ||
            (next.expectCandidateId !== undefined && next.expectCandidateId !== last.expectCandidateId) ||
            (next.expectCandidatesRevision !== undefined &&
                next.expectCandidatesRevision !== last.expectCandidatesRevision) ||
            // A write followed by a revert still invalidates derived data on the server.
            (last.expectBaseHash !== undefined &&
                textHash(next.text) === last.expectBaseHash &&
                last.text !== next.text)
        )
            return false;
        last.text = next.text;
        return true;
    }
    if (
        next.op === "setText" &&
        (next.expectBaseHash !== undefined ||
            next.expectBaseLength !== undefined ||
            next.expectCandidateId !== undefined ||
            next.expectCandidatesRevision !== undefined)
    )
        // A row replacement or field patch has no place for what this edit saw, which the server must check.
        return false;
    if (
        last.op === "setMessage" &&
        next.op === "setText" &&
        !last.generation &&
        !next.generation &&
        last.message.chatId === next.id
    ) {
        last.message = { ...last.message, data: next.text };
        return true;
    }
    if (
        last.op === "setMessage" &&
        next.op === "setMessage" &&
        !last.generation &&
        !next.generation &&
        last.message.chatId === next.message.chatId
    ) {
        last.message = next.message;
        return true;
    }
    // A field patch (never a generation write) folds only with writes that carry no generation; a
    // `setText` before a patch, or a `setMessage` after one, stays a separate op.
    if (last.op === "patchMessage" && next.op === "patchMessage" && last.id === next.id) {
        const set: Record<string, unknown> = { ...(last.set ?? {}) };
        const unset = new Set<string>(last.unset ?? []);
        for (const key of next.unset ?? []) {
            delete set[key];
            unset.add(key);
        }
        for (const key of Object.keys(next.set ?? {})) {
            unset.delete(key);
            set[key] = (next.set as Record<string, unknown>)[key];
        }
        last.set = set as typeof last.set;
        last.unset = [...unset] as typeof last.unset;
        return true;
    }
    if (last.op === "patchMessage" && next.op === "setText" && !next.generation && last.id === next.id) {
        last.set = { ...(last.set ?? {}), data: next.text };
        return true;
    }
    if (last.op === "setMessage" && next.op === "patchMessage" && !last.generation && last.message.chatId === next.id) {
        const message: Record<string, unknown> = { ...last.message };
        for (const key of next.unset ?? []) {
            delete message[key];
        }
        for (const key of Object.keys(next.set ?? {})) {
            message[key] = (next.set as Record<string, unknown>)[key];
        }
        last.message = message as unknown as Message;
        return true;
    }
    // Entry removals (`mergeUnset`) and list ids are not folded: each such op is sent as it was queued.
    // Nor are entries merged into a field an earlier op sets to something that is not a map: the server
    // replaces that value with the entries, a fold would spread it into them.
    if (
        last.op === "meta" &&
        next.op === "meta" &&
        last.ifOocUnanswered === undefined &&
        next.ifOocUnanswered === undefined &&
        !last.mergeUnset &&
        !next.mergeUnset &&
        [last, next].every((op) => !op.listAdd && !op.listRemove) &&
        Object.keys(next.merge ?? {}).every(
            (key) => !Object.hasOwn(last.set ?? {}, key) || isPlainRecord(last.set![key]),
        )
    ) {
        const set = { ...(last.set ?? {}) };
        const unset = new Set(last.unset ?? []);
        for (const key of next.unset ?? []) {
            delete set[key];
            unset.add(key);
        }
        // A map field's merged entries (`toolCalls`): a later set or unset of the field replaces them;
        // a later merge joins them, or goes into the value an earlier op of this pair sets.
        const merge: Record<string, Record<string, unknown>> = { ...(last.merge ?? {}) };
        for (const key of next.unset ?? []) {
            delete merge[key];
        }
        for (const [key, value] of Object.entries(next.set ?? {})) {
            unset.delete(key);
            delete merge[key];
            set[key] = value;
        }
        for (const [key, entries] of Object.entries(next.merge ?? {})) {
            if (Object.hasOwn(set, key)) {
                set[key] = { ...(set[key] as Record<string, unknown>), ...entries };
            } else if (unset.has(key)) {
                unset.delete(key);
                set[key] = { ...entries };
            } else {
                merge[key] = { ...(merge[key] ?? {}), ...entries };
            }
        }
        last.set = set;
        last.unset = [...unset];
        if (Object.keys(merge).length > 0) {
            last.merge = merge;
        } else {
            delete last.merge;
        }
        return true;
    }
    if (last.op === "append" && next.op === "append" && "end" in last.anchor && "end" in next.anchor) {
        last.messages = [...last.messages, ...next.messages];
        return true;
    }
    return false;
}

// ---------------------------------------------------------------------------------------------
// Locks and server generations

/**
 * Whether a message is locked by a server generation job (its edit, delete, and regenerate are off)
 * until the job releases it. Reactive; the chat id is part of the identity: a branched or copied
 * chat keeps its source's message ids, and its copy of the generating message is not locked.
 */
export function isMessageLocked(ref: ChatRef | null, messageId: string | undefined): boolean {
    void lockState.version;
    if (ref === null || messageId === undefined) {
        return false;
    }
    return isLockedKey(messageKeyOf(ref, messageId));
}

/** The generation that locks the message (reactive). Its finished reply carries the same id. */
export function lockingGeneration(ref: ChatRef, messageId: string): string | undefined {
    void lockState.version;
    const messageKey = messageKeyOf(ref, messageId);
    return (serverGenerations.get(messageKey) ?? feedLocks.get(messageKey))?.generationId;
}

/** A message key locked by this tab's job or by a job the change feed announced. */
function isLockedKey(messageKey: string): boolean {
    return serverGenerations.has(messageKey) || feedLocks.has(messageKey);
}

/** The message keys of every lock (this tab's jobs' and the change feed's). */
function lockedKeys(): string[] {
    return [...serverGenerations.keys(), ...feedLocks.keys()];
}

/**
 * Whether a locked message streams (reactive): a chunk of this tab's job reached it, or the change
 * feed announced a stored copy holding one. A reply that arrives whole, and a continue's `accepted`
 * before any text, do not count. Released messages are false.
 */
export function isMessageStreamed(ref: ChatRef | null, messageId: string | undefined): boolean {
    void lockState.version;
    void streamedState.version;
    if (ref === null || messageId === undefined) {
        return false;
    }
    const messageKey = messageKeyOf(ref, messageId);
    return (serverGenerations.get(messageKey)?.seq ?? 0) > 0 || !!feedLocks.get(messageKey)?.streamed;
}

/** The message `ref`'s chat shows as streaming, with its display optimization mode (reactive; null: none). */
export function streamingEntry(ref: ChatRef | null): StreamingEntry | null {
    const entry = ref === null ? undefined : streamingChats[keyOf(ref.chaId, ref.chatId)];
    return entry === undefined ? null : { messageId: entry.messageId, mode: entry.mode };
}

/**
 * Whether the chat screen shows `messageId` of `ref` as the message being generated (reactive, from
 * the chat's `streamingEntry`). The chat id is part of the identity: a branched or copied chat keeps
 * its source's message ids, and its copy of the generating message is not locked.
 */
export function isStreamingMessage(ref: ChatRef | null, messageId: string | undefined): boolean {
    return messageId !== undefined && streamingEntry(ref)?.messageId === messageId;
}

/** Whether any message of a chat is locked (reactive), by this tab's job or one the change feed announced. */
export function isChatGenerating(ref: ChatRef): boolean {
    void lockState.version;
    const prefix = `${keyOf(ref.chaId, ref.chatId)}\u0000`;
    return lockedKeys().some((key) => key.startsWith(prefix));
}

/**
 * Whether a job of this tab streams into a chat (a lock of its job events, not a feed lock): the
 * save loop's reads, patches, and reloads of the chat wait, since they would replace the streamed text.
 */
export function isChatStreamedHere(ref: ChatRef): boolean {
    const prefix = `${keyOf(ref.chaId, ref.chatId)}\u0000`;
    return [...serverGenerations.keys()].some((key) => key.startsWith(prefix));
}

/** The distinct chat keys with server generation locks, the change feed's included (reactive). */
export function lockedChatKeys(): ReadonlySet<string> {
    void lockState.version;
    return new Set(lockedKeys().map((key) => key.slice(0, key.lastIndexOf("\u0000"))));
}

/** Whether any chat of a character is locked by this tab's job or the change feed (reactive). */
export function isCharacterGenerating(chaId: string): boolean {
    void lockState.version;
    const prefix = `${chaId}\u0000`;
    return lockedKeys().some((key) => key.startsWith(prefix));
}

/** Whether this tab streams into a character, so its recovery must wait (reactive). */
export function isCharacterStreamedHere(chaId: string): boolean {
    void lockState.version;
    const prefix = `${chaId}\u0000`;
    return [...serverGenerations.keys()].some((key) => key.startsWith(prefix));
}

/** Throws when a server job locks any of these messages. */
function assertUnlocked(ref: ChatRef, messageIds: readonly (string | undefined)[]) {
    for (const id of messageIds) {
        if (id !== undefined && isLockedKey(messageKeyOf(ref, id))) {
            throw new Error("This message is being generated; wait until it finishes");
        }
    }
}

/**
 * Streamed messages whose newest text waits for the next frame: the mirror takes at most one
 * stream update per frame, so the chat screen parses a streaming message once per frame, not once
 * per chunk. The text itself is the message's stream buffer (`serverGenerations`). `hydrateChat` first
 * flushes its chat's held updates and `endServerJob` its job's, so later events apply in order.
 */
const heldStreamText = new Map<string, ChatRef & { messageId: string }>();
/** A frame flush is scheduled: until it runs, a stream update after the first is held. */
let streamFrameScheduled = false;

function scheduleStreamFrame() {
    streamFrameScheduled = true;
    let ran = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
        if (ran) {
            return;
        }
        ran = true;
        clearTimeout(timer);
        streamFrameScheduled = false;
        if (heldStreamText.size > 0) {
            flushStreamText();
            scheduleStreamFrame();
        }
    };
    // A hidden tab (also one hidden after this frame was asked for) runs no frames: the timer, which
    // the browser throttles there, still shows the text. Without frames the timer is the frame.
    const hasFrames = typeof requestAnimationFrame === "function";
    if (hasFrames) {
        requestAnimationFrame(run);
    }
    timer = setTimeout(run, hasFrames ? 250 : 16);
}

/** Writes a streamed message's buffer into the mirror, unless its lock is gone or a copy covers it. */
function showStreamText(target: ChatRef & { messageId: string }) {
    const messageKey = messageKeyOf(target, target.messageId);
    const entry = serverGenerations.get(messageKey);
    if (!entry || entry.seq < 0 || isRetiredGeneration(entry.generationId)) {
        return;
    }
    const mark = serverWatermarks.get(messageKey);
    if (mark && mark.generationId === entry.generationId && entry.seq <= mark.seq) {
        return;
    }
    const chat = heldChat(target);
    const message =
        chat?.message[messagePositions.positionOf(keyOf(target.chaId, target.chatId), chat, target.messageId)];
    if (message && message.data !== entry.text) {
        message.data = entry.text;
        changed(keyOf(target.chaId, target.chatId));
    }
}

/**
 * Writes the held stream updates `which` selects (all by default) now: before a hydration of their
 * chat or their job's end, which came after them. The others stay held for the frame.
 */
function flushStreamText(which?: (target: ChatRef & { messageId: string }, messageKey: string) => boolean) {
    for (const [messageKey, target] of [...heldStreamText]) {
        if (!which || which(target, messageKey)) {
            heldStreamText.delete(messageKey);
            showStreamText(target);
        }
    }
}

/** Clears the streaming entry `generationId` set (its lock was released); other chats' entries stay. */
function releaseStreaming(generationId: string) {
    for (const [key, entry] of Object.entries(streamingChats)) {
        if (entry.generationId === generationId) {
            delete streamingChats[key];
        }
    }
}

/**
 * Mirrors a server generation job's reply (an `accepted` or `chunk` event): locks the message for
 * the job and writes `text` into the mirror. Nothing is queued and the chat's revision does not
 * move: only stored chat copies or patches advance it. A chunk older than the last one
 * of its generation (`seq`) is dropped. The generation's first stream update makes its message the
 * streaming one of its chat (`streamingEntry`, with the configured display optimization mode). The mirror takes
 * at most one stream update per frame: the generation's first update, and one when no frame flush is
 * pending, are written at once; a later one stays in the stream buffer until the frame flush
 * (`heldStreamText`). Returns false when the chat or message is not in the mirror (its hydration
 * comes first) or the chunk is old.
 */
export function applyServerGeneration(
    ref: ChatRef,
    update: { jobId: string; messageId: string; generationId: string; text: string; seq: number },
): boolean {
    if (isRetiredGeneration(update.generationId)) {
        return false;
    }
    const chat = heldChat(ref);
    const message = chat?.message[messagePositions.positionOf(keyOf(ref.chaId, ref.chatId), chat, update.messageId)];
    if (!message) {
        return false;
    }
    const messageKey = messageKeyOf(ref, update.messageId);
    const existing = serverGenerations.get(messageKey);
    if (existing && existing.generationId !== update.generationId) {
        // A new generation of the message (a continue): the previous one's late events are dropped.
        if (retireGeneration(existing.generationId)) {
            lockState.version += 1;
        }
        storedGenerationText.delete(messageKey);
    } else if (existing && update.seq <= existing.seq) {
        return false;
    }
    // A placeholder lock from the job's chat event (sequence -1) has had no stream update yet.
    const firstUpdate = !existing || existing.generationId !== update.generationId || existing.seq < 0;
    // The stored copy may already hold this text or a later one (a processed checkpoint).
    const mark = serverWatermarks.get(messageKey);
    const older = mark?.generationId === update.generationId && update.seq <= mark.seq;
    serverGenerations.set(messageKey, {
        jobId: update.jobId,
        generationId: update.generationId,
        seq: update.seq,
        // The stream buffer always holds the newest chunk, shown or not (a lower claim later shows it).
        text: update.text,
    });
    if (!existing) {
        lockState.version += 1;
    }
    if (update.seq > 0 && !(existing?.generationId === update.generationId && existing.seq > 0)) {
        streamedState.version += 1;
    }
    if (firstUpdate) {
        streamingChats[keyOf(ref.chaId, ref.chatId)] = {
            messageId: update.messageId,
            mode: settings.ui.streamingDisplayOptimizationMode ?? "off",
            generationId: update.generationId,
        };
    }
    if (older) {
        return false;
    }
    if (streamFrameScheduled && !firstUpdate) {
        heldStreamText.set(messageKey, { ...ref, messageId: update.messageId });
        return true;
    }
    heldStreamText.delete(messageKey);
    message.data = update.text;
    changed(keyOf(ref.chaId, ref.chatId));
    if (!streamFrameScheduled) {
        scheduleStreamFrame();
    }
    return true;
}

/**
 * Reconstructs a wire chunk from the stream buffer, including text held for the next frame or
 * hidden by a stored checkpoint. False asks for the current reply only; retired generations and
 * messages not yet in the mirror drop silently. Applying a reconstructed text can leave the
 * displayed checkpoint in place.
 */
export function applyServerGenerationChunk(ref: ChatRef, jobId: string, chunk: GenerationChunkEvent): boolean {
    if (isRetiredGeneration(chunk.generationId)) {
        return true;
    }
    // A reply-only recovery cannot install a missing message. Wait for the job's chat copy;
    // its placeholder lock will make the next chunk request the full reply once it can apply.
    if (messagePositionOf(ref, chunk.messageId) === -1) {
        return true;
    }
    const held = serverGenerations.get(messageKeyOf(ref, chunk.messageId));
    if (
        !held ||
        held.generationId !== chunk.generationId ||
        held.seq < 0 ||
        held.seq !== chunk.base ||
        !Number.isSafeInteger(chunk.keep) ||
        chunk.keep < 0 ||
        chunk.keep > held.text.length
    ) {
        return false;
    }
    applyServerGeneration(ref, {
        jobId,
        messageId: chunk.messageId,
        generationId: chunk.generationId,
        seq: chunk.seq,
        text: held.text.slice(0, chunk.keep) + chunk.text,
    });
    return true;
}

/**
 * Releases and retires every generation a job still holds after its terminal, or once the server
 * no longer knows the job.
 * The terminal's chat hydration normally released them already; one still locked here may hold
 * streamed text instead of the stored final, so its chat is marked for an idle refresh. Losing
 * participation in a running job uses `detachServerJob` so the same generation can be followed again.
 */
export function endServerJob(jobId: string) {
    flushStreamText((_, messageKey) => serverGenerations.get(messageKey)?.jobId === jobId);
    let released = false;
    for (const [messageKey, entry] of [...serverGenerations]) {
        if (entry.jobId === jobId) {
            unstoredReplies.add(messageKey);
            serverGenerations.delete(messageKey);
            serverWatermarks.delete(messageKey);
            storedGenerationText.delete(messageKey);
            retireGeneration(entry.generationId);
            releaseStreaming(entry.generationId);
            const [chaId, chatId] = messageKey.split("\u0000");
            if (chatRevisions.has(keyOf(chaId, chatId))) {
                staleChats.add(keyOf(chaId, chatId));
            }
            released = true;
        }
    }
    if (released) {
        lockState.version += 1;
        notifyWork();
    } else if (staleChats.size > 0) {
        // A job that locked nothing (a command job) can still leave its chat stale (a patch that did
        // not fit): its end lets the idle refresh read it.
        notifyWork();
    }
}

/**
 * Releases this tab's participation without retiring the job's generations. Pending display
 * updates are discarded; a displayed stream overlay is replaced with its verified stored text so
 * later feed text diffs use the stored prefix. An unknown baseline leaves the chat stale for an
 * idle refresh. Existing stale marks and feed notices remain, as do other jobs' held messages.
 */
export function detachServerJob(jobId: string) {
    let released = false;
    for (const [messageKey, entry] of serverGenerations) {
        if (entry.jobId !== jobId) continue;
        heldStreamText.delete(messageKey);
        const [chaId, chatId, messageId] = messageKey.split("\u0000");
        const key = keyOf(chaId, chatId);
        const mark = serverWatermarks.get(messageKey);
        const seq = mark?.generationId === entry.generationId ? mark.seq : undefined;
        if (entry.seq >= 0 && (seq === undefined || entry.seq > seq)) {
            const stored = storedGenerationText.get(messageKey);
            const chat = heldChat({ chaId, chatId });
            const message = chat?.message[messagePositions.positionOf(key, chat, messageId)];
            if (message && stored?.generationId === entry.generationId && stored.seq === seq) {
                if (message.data !== stored.text) {
                    message.data = stored.text;
                    changed(key);
                }
            } else if (chatRevisions.has(key)) {
                staleChats.add(key);
            }
        }
        serverGenerations.delete(messageKey);
        serverWatermarks.delete(messageKey);
        storedGenerationText.delete(messageKey);
        releaseStreaming(entry.generationId);
        released = true;
    }
    if (released) lockState.version += 1;
    if (released || staleChats.size > 0) notifyWork();
}

/**
 * Marks a chat this client holds to be read whole by the idle refresh (or `refreshStaleChat`),
 * whether or not a job still locks anything in it: a server job's end this tab did not see (a lost
 * or gone follow, a kept outcome). The read applies under the idle refresh's rules (no local work,
 * the epoch and revision fences). False, marking nothing, for a chat the client does not hold.
 */
export function markChatStale(ref: ChatRef): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    if (!chatRevisions.has(key)) {
        return false;
    }
    staleChats.add(key);
    notifyWork();
    return true;
}

const remoteStreamingListeners = new Set<(streaming: readonly ChatStreaming[]) => void>();

/** Observes chats named by a job's feed write or end after their locks are replaced, even when empty. */
export function onRemoteStreaming(listener: (streaming: readonly ChatStreaming[]) => void): () => void {
    remoteStreamingListeners.add(listener);
    return () => remoteStreamingListeners.delete(listener);
}

/**
 * The generation locks a change-feed frame announces (`ChatStreaming`: every job's locks of a chat
 * after a job's write or end, `[]` when none is left), so a tab that does not follow the job (an
 * observer, or an owner whose follow was lost) shows the generating reply locked: its edit, delete,
 * and regenerate are off (`isMessageLocked`), and `assertUnlocked` refuses its edits. Each chat's
 * list replaces that chat's feed locks: a message no longer listed, or listed with another
 * generation, is released. The feed socket delivers these full lists in order, independently of
 * this tab's job events, so a list can still name a generation those events already retired: it is
 * not locked again (`retireGeneration`). The lock is by message id, so a message or chat the mirror does not hold
 * yet is locked when it arrives. `changes`: the frame's refs, whose revision
 * of the chat is the lock's for reads without snapshots (`dropFeedLocksOf`); none: null. Each named
 * chat advances its feed order even for an empty list, fencing snapshots of already-issued reads.
 * Call after the frame's refs went to the save loop. Nothing is queued, read, or discarded here;
 * `onRemoteStreaming` listeners then receive the named chats, including those without locks.
 */
export function noteRemoteStreaming(streaming: readonly ChatStreaming[], changes?: ChangeSet) {
    let moved = false;
    for (const chat of streaming) {
        const key = keyOf(chat.characterId, chat.id);
        feedChatOrders.set(key, ++feedLockOrder);
        const revision =
            changes?.chats.find((entry) => entry.characterId === chat.characterId && entry.id === chat.id)?.revision ??
            null;
        moved = replaceChatFeedLocks(key, revision, chat.streaming) || moved;
    }
    if (moved) {
        lockState.version += 1;
    }
    for (const listener of remoteStreamingListeners) {
        listener(streaming);
    }
}

/**
 * Replaces one chat's locks by id, preserving streamed status only within the same generation. A
 * retired generation is not locked again (`retireGeneration`).
 */
function replaceChatFeedLocks(key: string, revision: string | null, streaming: readonly StreamingMessage[]): boolean {
    const prefix = `${key}\u0000`;
    const listed = new Map(
        streaming.filter((entry) => !isRetiredGeneration(entry.generationId)).map((entry) => [entry.messageId, entry]),
    );
    let moved = false;
    for (const [messageKey, lock] of feedLocks) {
        if (
            messageKey.startsWith(prefix) &&
            listed.get(messageKey.slice(prefix.length))?.generationId !== lock.generationId
        ) {
            feedLocks.delete(messageKey);
            moved = true;
        }
    }
    for (const [messageId, { generationId, seq }] of listed) {
        const messageKey = `${prefix}${messageId}`;
        const current = feedLocks.get(messageKey);
        const streamed = seq > 0 || (current?.generationId === generationId && current.streamed);
        if (
            current?.generationId !== generationId ||
            current?.revision !== revision ||
            current?.streamed !== streamed
        ) {
            feedLocks.set(messageKey, { generationId, revision, streamed });
            moved = true;
        }
    }
    return moved;
}

/**
 * Replaces the feed's whole lock set with a `hello` snapshot, including chats the mirror does not
 * hold, leaving out generations this tab retired. Every call fences snapshots of already-issued reads, including an empty `hello`. Sampled
 * revisions serve only reads without stamped snapshots. This tab's job stream state is independent. The chat of a
 * lock that is gone awaits the reply's last text until its revision has been compared (`missedEnds`).
 */
export function replaceFeedLocks(snapshot: readonly ChatStreamingSnapshot[]) {
    feedHelloOrder = ++feedLockOrder;
    // The global fence now covers every older per-chat list and honored read.
    feedChatOrders.clear();
    feedReadOrders.clear();
    const desired = new Map<string, { generationId: string; revision: string | null; streamed: boolean }>();
    for (const chat of snapshot) {
        for (const { messageId, generationId, seq } of chat.streaming) {
            if (isRetiredGeneration(generationId)) {
                continue;
            }
            const messageKey = messageKeyOf({ chaId: chat.characterId, chatId: chat.id }, messageId);
            const current = feedLocks.get(messageKey);
            desired.set(messageKey, {
                generationId,
                revision: chat.revision,
                streamed: seq > 0 || (current?.generationId === generationId && current.streamed),
            });
        }
    }
    let moved = false;
    for (const messageKey of feedLocks.keys()) {
        if (!desired.has(messageKey)) {
            feedLocks.delete(messageKey);
            moved = true;
            const key = messageKey.slice(0, messageKey.lastIndexOf("\u0000"));
            if (chatRevisions.has(key)) missedEnds.add(key);
        }
    }
    for (const [messageKey, lock] of desired) {
        const current = feedLocks.get(messageKey);
        if (
            current?.generationId !== lock.generationId ||
            current?.revision !== lock.revision ||
            current?.streamed !== lock.streamed
        ) {
            feedLocks.set(messageKey, lock);
            moved = true;
        }
    }
    if (moved) {
        lockState.version += 1;
    }
}

/**
 * Releases every feed lock whose message key starts with `prefix` (all of them by default): the
 * chat or character is gone or forgotten. Clears matching per-chat ordering state and missed ends, even without
 * locks, so forgotten chats do not accumulate. Not retired.
 */
export function releaseFeedLocks(prefix = "") {
    let moved = false;
    for (const messageKey of [...feedLocks.keys()]) {
        if (messageKey.startsWith(prefix)) {
            feedLocks.delete(messageKey);
            moved = true;
        }
    }
    for (const state of [feedChatOrders, feedReadOrders, missedEnds]) {
        for (const key of state.keys()) {
            if (`${key}\u0000`.startsWith(prefix)) state.delete(key);
        }
    }
    if (moved) {
        lockState.version += 1;
    }
}

/**
 * An adopted whole read replaces this chat's feed locks with its snapshot (including `[]`) only
 * when its issue stamp is newer than the chat's latest feed list, the latest `hello`, and its last
 * honored read. A suppressed snapshot leaves locks unchanged. Without a snapshot or issue stamp,
 * the compatibility rule releases locks announced at an older revision (or with none). A gone chat
 * always releases all its locks and ordering state. Nothing retires a generation.
 */
function dropFeedLocksOf(
    key: string,
    revision: string | null,
    streaming?: readonly StreamingMessage[],
    readStamp?: number,
) {
    const prefix = `${key}\u0000`;
    if (revision === null) {
        releaseFeedLocks(prefix);
        return;
    }
    if (streaming !== undefined && readStamp !== undefined) {
        if (
            readStamp <= feedHelloOrder ||
            readStamp <= (feedChatOrders.get(key) ?? 0) ||
            readStamp <= (feedReadOrders.get(key) ?? 0)
        ) {
            return;
        }
        feedReadOrders.set(key, readStamp);
        if (replaceChatFeedLocks(key, revision, streaming)) {
            lockState.version += 1;
        }
        return;
    }
    let moved = false;
    for (const [messageKey, lock] of [...feedLocks]) {
        if (
            messageKey.startsWith(prefix) &&
            (lock.revision === null || (compareRevision(revision, lock.revision) ?? 1) > 0)
        ) {
            feedLocks.delete(messageKey);
            moved = true;
        }
    }
    if (moved) {
        lockState.version += 1;
    }
}

export type ChatHydrationJob = {
    jobId: string;
    streaming: readonly StreamingMessage[];
    /** The job also touched this chat while generating in a different one. */
    otherChat?: boolean;
};

/**
 * Applies a chat `resource` event of a server job: the server's copy replaces the mirror's
 * when its revision is at least the held one and the chat has no local work (pending, in flight,
 * deferred, quarantined, refused for a generating message); otherwise the chat is marked for an
 * idle refresh. A held tail window keeps its coverage when its first row survives in the copy.
 * A chat the mirror lacks, or one this client has not seen on
 * the server, is not hydrated; a member that is not loaded takes the copy's revision and summary only
 * (a server copy never loads a chat). Nothing is queued, discarded, or settled, and no notice is shown.
 *
 * A copy whose `hypaV3Data` holds no summaries leaves a projection held in place (`keepsProjection`):
 * a job's copy is stored data, which never holds one.
 *
 * `job` (a job's chat event): its `streaming` messages are still generating, each with the newest
 * chunk the copy holds; a streamed text with a higher `seq` is put back on its message, and its lock
 * stays. Every other lock of that job in the chat is released (the reply is final in the copy; if the
 * copy could not be applied for local work, the chat is marked for an idle refresh). Another job's
 * locks and newer streamed text are kept. A copy older than the held revision, or of another epoch,
 * changes nothing, its job metadata included; a copy that could not be applied releases locks but
 * records no watermark. Returns whether it applied.
 */
export function hydrateChat(
    server: { characterId: string; id: string; revision: string; data: Chat; trashedAt?: number | null },
    job?: ChatHydrationJob,
): boolean {
    // The chat's stream updates held for the next frame came before this event.
    flushStreamText((target) => target.chaId === server.characterId && target.chatId === server.id);
    // The server holds the generation target active for the job.
    const trashedAt = server.trashedAt === undefined && job && !job.otherChat ? null : server.trashedAt;
    installChatTrashState({ chaId: server.characterId, chatId: server.id }, server.revision, trashedAt);
    const prefix = `${keyOf(server.characterId, server.id)}\u0000`;
    const streamedIds = new Set(job?.streaming.map((entry) => entry.messageId));
    for (const key of serverGenerations.keys()) if (key.startsWith(prefix)) streamedIds.add(key.slice(prefix.length));
    const storedText = new Map(
        server.data.message
            .filter((message) => streamedIds.has(message.chatId!))
            .map((message) => [message.chatId!, message.data]),
    );
    const outcome = applyChatHydration(server, job);
    if (outcome === "old") {
        return false;
    }
    settleJobHydration(server, outcome, job, storedText);
    return outcome === "applied";
}

/** A job's window copy of a chat: the rows from `startIndex`, with the coverage a window read reports. */
export type ChatWindowHydration = {
    characterId: string;
    id: string;
    revision: string;
    data: Chat;
    trashedAt?: number | null;
    startIndex: number;
    totalMessages: number;
    hasOlder: boolean;
    hasNewer: boolean;
    omittedMeta: ("memos" | "oocLog")[];
    memoCount: number;
    oocCount: number;
};

/**
 * Applies a job's window copy of a chat under `hydrateChat`'s admission and job-lock rules: `"old"`
 * changes nothing; `"busy"` is local work (marked stale). A loaded chat takes the rows and coverage
 * as sent, and so does an unloaded member a consumer pinned (`hasChatPin`: a job follower whose chat
 * was never loaded here); any other unloaded member takes the revision and summary only.
 * `"mismatch"` (marked stale, locks settled as for local work) is a mirror that cannot take the
 * window: a complete chat is never replaced by a partial copy, and a copy of another revision that
 * omits metadata hydrated here is refused. At the held revision the hydrated field is kept instead.
 */
export function hydrateChatWindow(
    window: ChatWindowHydration,
    job?: ChatHydrationJob,
): "applied" | "busy" | "mismatch" | "old" {
    // The chat's stream updates held for the next frame came before this event.
    flushStreamText((target) => target.chaId === window.characterId && target.chatId === window.id);
    // The server holds the generation target active for the job.
    const trashedAt = window.trashedAt === undefined && job && !job.otherChat ? null : window.trashedAt;
    installChatTrashState({ chaId: window.characterId, chatId: window.id }, window.revision, trashedAt);
    const prefix = `${keyOf(window.characterId, window.id)}\u0000`;
    const streamedIds = new Set(job?.streaming.map((entry) => entry.messageId));
    for (const key of serverGenerations.keys()) if (key.startsWith(prefix)) streamedIds.add(key.slice(prefix.length));
    const storedText = new Map(
        window.data.message
            .filter((message) => streamedIds.has(message.chatId!))
            .map((message) => [message.chatId!, message.data]),
    );
    const outcome = applyChatWindowHydration(window, job);
    if (outcome === "old") {
        return outcome;
    }
    settleJobHydration(window, outcome === "applied" ? "applied" : "busy", job, storedText);
    if (outcome === "mismatch") {
        // Marked stale: the save loop runs its idle refresh once the chat is idle (after the job).
        notifyWork();
    }
    return outcome;
}

/**
 * Applies a job's `chatPatch` (`GenerationChatPatchEvent`): the change from `baseRevision` to
 * `revision` of a loaded chat, applied only when the mirror holds exactly one of the two revisions,
 * the chat is not marked stale, and it has no local work. Streamed entries are staged from a real,
 * matching job buffer at or above their checkpoint; a missing or behind buffer mismatches the patch.
 * Resolved messages are the stored rows (each
 * replaces the mirror's message of its id, or is inserted after `after`); every other message keeps
 * its object. Then `job` is handled as for `hydrateChat`. `"busy"`: local work (marked stale, as
 * `hydrateChat`); `"mismatch"`: the mirror cannot take it (marked stale: the caller asks the job for
 * the chat whole); `"old"`: older than the held revision, another epoch, or a chat this client lacks.
 */
export function hydrateChatPatch(
    patch: JobChatPatch,
    job?: { jobId: string; streaming: readonly StreamingMessage[] },
): "applied" | "busy" | "mismatch" | "old" {
    flushStreamText((target) => target.chaId === patch.characterId && target.chatId === patch.id);
    const storedText = new Map<string, string | null>();
    const outcome = applyChatPatch(patch, storedText, job);
    if (outcome === "old") {
        return outcome;
    }
    // The locks of a copy that did not apply: as for local work.
    settleJobHydration(patch, outcome === "applied" ? "applied" : "busy", job, storedText);
    if (outcome !== "applied") {
        // Marked stale: the save loop runs its idle refresh once the chat is idle (after the job).
        notifyWork();
    }
    return outcome;
}

/** Whether a chat needs a refresh (a stale acknowledgement or a hydration that did not apply). */
export function isChatStale(ref: ChatRef): boolean {
    return staleChats.has(keyOf(ref.chaId, ref.chatId));
}

/** Whether the mirror knows a chat is behind the server: marked stale, or a live notice not yet answered. */
export function isChatBehind(ref: ChatRef): boolean {
    // A field editor watches its chat's marks. Cleanup also visits notices for other chats.
    untrack(dropAnsweredNotices);
    const key = keyOf(ref.chaId, ref.chatId);
    return staleChats.has(key) || noticedChats.has(key);
}

/** Whether the last text of a generation that has ended may still be on its way to the mirror (reactive). */
export function awaitsLastText(ref: ChatRef): boolean {
    return isChatBehind(ref) || missedEnds.has(keyOf(ref.chaId, ref.chatId));
}

/** A server read or list confirmed this chat is gone, but its placeholder or local work is still held. */
export function isChatKnownAbsent(ref: ChatRef): boolean {
    return absentChats.has(keyOf(ref.chaId, ref.chatId));
}

/**
 * What keeps a job's whole chat from applying (`applyChatHydration`): `"saving"` (queued or in-flight
 * work, which a save settles), `"held"` (deferred behind a generation, quarantined, or refused for a
 * generating message: no save settles it), or `"none"`.
 */
export function chatHydrationHold(ref: ChatRef): "none" | "saving" | "held" {
    const key = keyOf(ref.chaId, ref.chatId);
    if (deferred.has(key) || quarantined.has(key) || jobBlocked.has(key)) {
        return "held";
    }
    return pending.has(key) || inflight.has(key) ? "saving" : "none";
}

/**
 * A guard for one callback-barrier read of a chat whose receipt neither the flush nor a remembered
 * job copy made held, at `revision` (the receipt's, or the newer job metadata the read reuses): no
 * copy at all, an older one, or one refused by the acknowledged floor. The chat must be a member
 * with a held revision of the same incarnation (and floor, when one is kept), no local work, and job
 * metadata no newer than `revision`. The guard fences the owner, chat incarnation, and job metadata
 * across the read; admission still goes through `hydrateChat`, which checks local work and the floor
 * again.
 */
export function prepareChatHydrationRefresh(ref: ChatRef, revision: string): ((server: ChatRecord) => boolean) | null {
    const { chaId, chatId } = ref;
    ref = { chaId, chatId };
    const key = keyOf(chaId, chatId);
    const heldRevision = chatRevisions.get(key);
    const held = parseRevisionToken(heldRevision);
    if (!held) {
        return null;
    }
    const sameChat = (token: string | undefined) => {
        const parsed = parseRevisionToken(token);
        return parsed?.epoch === held.epoch && parsed.seq === held.seq;
    };
    const metadata = jobMetadata.get(key);
    const floor = ackedRevisions.get(key);
    if (
        !findCharacter(chaId) ||
        !isMember(ref) ||
        absentChats.has(key) ||
        chatHydrationHold(ref) !== "none" ||
        !sameChat(revision) ||
        (floor !== undefined && !sameChat(floor)) ||
        (compareRevision(revision, heldRevision) ?? -1) < 0 ||
        (metadata && (compareRevision(revision, metadata.revision) ?? -1) < 0)
    ) {
        return null;
    }
    const owner = chatOwnerToken(chaId);
    return (server) =>
        server.characterId === chaId &&
        server.id === chatId &&
        chatOwnerToken(chaId) === owner &&
        !!findCharacter(chaId) &&
        isMember(ref) &&
        !absentChats.has(key) &&
        sameChat(chatRevisions.get(key)) &&
        sameChat(server.revision) &&
        jobMetadata.get(key) === metadata &&
        chatHydrationHold(ref) === "none";
}

/** A whole-row patch, shared by feed installation and resolved job hydration. */
export type ChatPatch = Omit<ChatPatchBody, "removed" | "messages"> & {
    characterId: string;
    id: string;
    revision: string;
    removed?: readonly string[];
    messages?: Readonly<ChatPatchBody["messages"]>;
};

/** Job hydration's input; streamed rows are resolved before the whole-row installer runs. */
export type JobChatPatch = Omit<ChatPatch, "messages"> & {
    metaFields?: ChatMetaFields;
    messages?: Readonly<GenerationChatPatchEvent["messages"]>;
};

/**
 * The job-lock part of a chat hydration (`hydrateChat`, `hydrateChatPatch`) after its copy was
 * applied (`applied`) or not (`busy`). Before restoring stream overlays, capture verified stored
 * text: all rows of a whole copy, or the patch's `storedText` (null means an ahead stream buffer).
 * Rows omitted from an applied patch retain a previously verified baseline; they did not change.
 */
function settleJobHydration(
    server: { characterId: string; id: string; revision: string },
    outcome: "applied" | "busy",
    job?: { jobId: string; streaming: readonly StreamingMessage[] },
    storedText?: ReadonlyMap<string, string | null>,
) {
    const key = keyOf(server.characterId, server.id);
    const prefix = `${key}\u0000`;
    let released = false;
    let locked = false;
    const metadataHeld = jobMetadata.get(key);
    const metadataCurrent = !metadataHeld || (compareRevision(server.revision, metadataHeld.revision) ?? -1) >= 0;
    if (job && metadataCurrent) {
        jobMetadata.set(key, { revision: server.revision });
        const streaming = new Map(job.streaming.map((entry) => [entry.messageId, entry]));
        for (const [messageKey, entry] of [...serverGenerations]) {
            if (!messageKey.startsWith(prefix) || entry.jobId !== job.jobId) {
                continue;
            }
            const still = streaming.get(messageKey.slice(prefix.length));
            if (!still || still.generationId !== entry.generationId) {
                if (outcome === "busy") unstoredReplies.add(messageKey);
                serverGenerations.delete(messageKey);
                serverWatermarks.delete(messageKey);
                storedGenerationText.delete(messageKey);
                retireGeneration(entry.generationId);
                releaseStreaming(entry.generationId);
                released = true;
            }
        }
        for (const entry of job.streaming) {
            const messageKey = `${prefix}${entry.messageId}`;
            const holder = serverGenerations.get(messageKey);
            if (holder && holder.generationId !== entry.generationId) {
                // The server says this generation owns the message now: an older owner is gone.
                serverGenerations.delete(messageKey);
                storedGenerationText.delete(messageKey);
                retireGeneration(holder.generationId);
                releaseStreaming(holder.generationId);
                released = true;
            }
            if (outcome === "applied") {
                // Only a copy in the mirror holds those chunks.
                serverWatermarks.set(messageKey, { generationId: entry.generationId, seq: entry.seq });
            }
            // The job's chat event can come before its `accepted`/`chunk` (a reply appended with
            // `begin`): the message is locked from here, so it is not rendered (or edited) as a
            // finished message before its stream starts. No stream update was received yet: the
            // sequence is below every protocol sequence (the first `accepted`/`chunk` fills the raw
            // buffer whatever its claim; the watermark above keeps a covering copy shown), and the
            // buffer starts as the mirror's text.
            const chat = heldChat({ chaId: server.characterId, chatId: server.id });
            const message = chat?.message[messagePositions.positionOf(key, chat, entry.messageId)];
            if (
                message &&
                serverGenerations.get(messageKey)?.generationId !== entry.generationId &&
                !isRetiredGeneration(entry.generationId)
            ) {
                serverGenerations.set(messageKey, {
                    jobId: job.jobId,
                    generationId: entry.generationId,
                    seq: -1,
                    text: message.data,
                });
                locked = true;
            }
        }
    }
    if (outcome === "applied") {
        for (const [messageKey, entry] of serverGenerations) {
            if (!messageKey.startsWith(prefix)) {
                continue;
            }
            const mark = serverWatermarks.get(messageKey);
            const seq = mark?.generationId === entry.generationId ? mark.seq : undefined;
            const messageId = messageKey.slice(prefix.length);
            const chat = heldChat({ chaId: server.characterId, chatId: server.id });
            const message = chat?.message[messagePositions.positionOf(key, chat, messageId)];
            const previous = storedGenerationText.get(messageKey);
            const text = !storedText
                ? message?.data
                : storedText.has(messageId)
                  ? storedText.get(messageId)
                  : previous?.generationId === entry.generationId
                    ? previous.text
                    : undefined;
            if (message && typeof text === "string") {
                storedGenerationText.set(messageKey, { generationId: entry.generationId, seq, text });
            } else {
                storedGenerationText.delete(messageKey);
            }
            if (mark && mark.generationId === entry.generationId && entry.seq <= mark.seq) {
                // The copy holds this text or a later one; the stream buffer is kept for a lower claim.
                continue;
            }
            if (message && entry.seq >= 0) {
                message.data = entry.text;
            }
        }
    }
    if (locked && !released) {
        lockState.version += 1;
    }
    if (released) {
        lockState.version += 1;
        if (outcome === "busy" && chatRevisions.has(key)) {
            staleChats.add(key);
        }
        notifyWork();
    }
}

/** Transfers a decoded response while retaining equal rows from the existing mirror. */
function ownChatRead(data: Chat, current?: Chat): Chat {
    if (!current) return data;
    const previous = new Map(current.message.map((message) => [message.chatId, message]));
    for (let index = 0; index < data.message.length; index++) {
        const held = previous.get(data.message[index].chatId);
        if (held && isEqual(held, data.message[index])) data.message[index] = held;
    }
    return data;
}

/** Recovery copies keep a held tail anchored by id; explicit full reads never use this projection. */
function projectChatTail(ref: ChatRef, data: Chat): { data: Chat; window?: WindowState } {
    const current = heldChat(ref);
    const state = current && windowStates.get(current);
    const first = current?.message[0]?.chatId;
    if (!state || state.hasNewer || !first) return { data };
    const startIndex = data.message.findIndex((message) => message.chatId === first);
    if (startIndex < 0) return { data };
    const copy = { ...data, message: data.message.slice(startIndex) };
    for (const field of state.omittedMeta) delete copy[field];
    return {
        data: copy,
        window: {
            startIndex,
            totalMessages: data.message.length,
            hasOlder: startIndex > 0,
            hasNewer: false,
            omittedMeta: [...state.omittedMeta],
            memoCount: Object.keys(data.memos ?? {}).length,
            oocCount: Object.keys(data.oocLog ?? {}).length,
        },
    };
}

/**
 * A job copy's rows whose stream buffer here is ahead of the copy's chunk (`job.streaming`) keep
 * the held row object when only that newer text differs, so the row does not render again.
 */
function keepStreamedRows(ref: ChatRef, data: Chat, job?: ChatHydrationJob) {
    const key = keyOf(ref.chaId, ref.chatId);
    const current = heldChat(ref);
    const active = new Map(job?.streaming.map((entry) => [entry.messageId, entry]));
    for (let index = 0; index < data.message.length; index++) {
        const raw = data.message[index];
        const id = raw.chatId;
        const buffer = id ? serverGenerations.get(messageKeyOf(ref, id)) : undefined;
        const mark = id ? active.get(id) : undefined;
        if (
            !buffer ||
            !mark ||
            mark.seq < 0 ||
            buffer.seq <= mark.seq ||
            buffer.jobId !== job?.jobId ||
            buffer.generationId !== mark.generationId ||
            isRetiredGeneration(buffer.generationId)
        )
            continue;
        const held = current?.message[messagePositions.positionOf(key, current, id!)];
        if (held && held.data === buffer.text && isEqual(held, { ...raw, data: buffer.text }))
            data.message[index] = held;
    }
}

function applyChatHydration(
    server: {
        characterId: string;
        id: string;
        revision: string;
        data: Chat;
    },
    job?: ChatHydrationJob,
): "applied" | "busy" | "old" {
    const key = keyOf(server.characterId, server.id);
    const ref = { chaId: server.characterId, chatId: server.id };
    const character = findCharacter(server.characterId);
    const heldRevision = chatRevisions.get(key);
    if (!character || !isMember(ref) || heldRevision === undefined) {
        return "old";
    }
    const order = compareRevision(server.revision, heldRevision);
    if (retiredChat(key, server.revision) || order === null || order < 0) {
        return "old";
    }
    if (
        pending.has(key) ||
        inflight.has(key) ||
        deferred.has(key) ||
        quarantined.has(key) ||
        jobBlocked.has(key) ||
        // Older than an acknowledgement of this client's edit: the copy lacks it (`ackedRevisions`).
        belowAckedRevision(key, server.revision)
    ) {
        staleChats.add(key);
        return "busy";
    }
    let survivingIds: Set<string> | undefined;
    if (isLoaded(ref)) {
        const current = heldChat(ref);
        keepStreamedRows(ref, server.data, job);
        const projected = projectChatTail(ref, server.data);
        const copy = ownChatRead(projected.data, current);
        const heldData = heldChat(ref)?.hypaV3Data;
        if (keepsProjection("hypaV3Data", heldData, copy.hypaV3Data)) {
            copy.hypaV3Data = heldData;
        }
        messagePositions.drop(key);
        holdingOf(server.characterId).chats[slot(server.id)] = copy;
        noteWindow(ref, projected.window);
        if (projected.window && (projected.window.hasOlder || projected.window.hasNewer)) {
            if (current) carrySourcePreviews(current, heldChat(ref)!, heldRevision, server.revision);
            survivingIds = messageIdSet(server.data.message);
        }
    } else {
        holdingOf(server.characterId).summaries[slot(server.id)] = metaOf(server.data);
    }
    holdChatRevision(key, server.revision);
    staleChats.delete(key);
    changed(key);
    if (heldRevision !== server.revision) {
        recordChatInstall(key);
    }
    if (survivingIds) {
        notifyMessagesRemoved({ chaId: server.characterId, chatId: server.id, survivingIds });
    }
    remoteListener?.(ref);
    return "applied";
}

/** `hydrateChatWindow`'s copy step: `applyChatHydration`'s fences, then the window as sent. */
function applyChatWindowHydration(
    server: ChatWindowHydration,
    job?: ChatHydrationJob,
): "applied" | "busy" | "mismatch" | "old" {
    const key = keyOf(server.characterId, server.id);
    const ref = { chaId: server.characterId, chatId: server.id };
    const heldRevision = chatRevisions.get(key);
    if (!findCharacter(server.characterId) || !isMember(ref) || heldRevision === undefined) {
        return "old";
    }
    const order = compareRevision(server.revision, heldRevision);
    if (retiredChat(key, server.revision) || order === null || order < 0) {
        return "old";
    }
    if (
        pending.has(key) ||
        inflight.has(key) ||
        deferred.has(key) ||
        quarantined.has(key) ||
        jobBlocked.has(key) ||
        // Older than an acknowledgement of this client's edit: the copy lacks it (`ackedRevisions`).
        belowAckedRevision(key, server.revision)
    ) {
        staleChats.add(key);
        return "busy";
    }
    const current = isLoaded(ref) ? heldChat(ref) : undefined;
    const state = current && windowStates.get(current);
    const omittedMeta = server.omittedMeta;
    if (current && !state && (server.hasOlder || server.hasNewer || omittedMeta.length > 0)) {
        staleChats.add(key);
        return "mismatch";
    }
    // The sender's view can lag a panel's metadata hydration: a hydrated field is never omitted again.
    const hydrated = state ? omittedMeta.filter((field) => !state.omittedMeta.includes(field)) : [];
    if (hydrated.length > 0 && server.revision !== heldRevision) {
        staleChats.add(key);
        return "mismatch";
    }
    const sameRevision = server.revision === heldRevision;
    const window: WindowState = {
        startIndex: server.startIndex,
        totalMessages: server.totalMessages,
        hasOlder: server.hasOlder,
        hasNewer: server.hasNewer,
        omittedMeta,
        memoCount: server.memoCount,
        oocCount: server.oocCount,
    };
    const holding = holdingOf(server.characterId);
    const install = current !== undefined || hasChatPin(ref);
    if (install) {
        if (server.hasNewer && sameRevision) {
            // The same revision has the same tail: its time and preview stay known.
            const summary = holding.summaries[slot(server.id)];
            window.lastMessageAt = current ? lastMessageTime(current, state) : summary?.lastMessageAt;
            window.lastMessagePreview = current ? lastMessagePreview(current, state) : summary?.lastMessagePreview;
        }
        if (current) keepStreamedRows(ref, server.data, job);
        const copy = ownChatRead(server.data, current);
        if (current) {
            for (const field of hydrated) {
                if (current[field] === undefined) delete copy[field];
                else Object.assign(copy, { [field]: current[field] });
            }
            window.omittedMeta = omittedMeta.filter((field) => !hydrated.includes(field));
            const heldData = current.hypaV3Data;
            if (keepsProjection("hypaV3Data", heldData, copy.hypaV3Data)) {
                copy.hypaV3Data = heldData;
            }
        }
        messagePositions.drop(key);
        holding.chats[slot(server.id)] = copy;
        if (current && (window.hasOlder || window.hasNewer)) {
            carrySourcePreviews(current, heldChat(ref)!, heldRevision, server.revision);
        }
        if (!current) {
            // A pinned follower's chat becomes a loaded chat, as a read of an unloaded member does.
            delete holding.summaries[slot(server.id)];
            loadedKeys.add(key);
            touch(key);
            scheduleTrim();
        }
        noteWindow(ref, window);
    } else {
        const meta = metaOf(server.data, true, window);
        if (server.hasNewer) {
            // The window does not say how the transcript ends: the held summary's activity stays.
            const held = holding.summaries[slot(server.id)];
            if (held?.lastMessageAt !== undefined) meta.lastMessageAt = held.lastMessageAt;
            if (held?.lastMessagePreview !== undefined) meta.lastMessagePreview = held.lastMessagePreview;
        }
        holding.summaries[slot(server.id)] = meta;
    }
    holdChatRevision(key, server.revision);
    staleChats.delete(key);
    changed(key);
    if (heldRevision !== server.revision || (install && !current)) {
        recordChatInstall(key);
    }
    remoteListener?.(ref);
    return "applied";
}

/**
 * `hydrateChatPatch`'s copy step. A patch is a diff of two stored states, so it fits a mirror that
 * holds exactly its base revision or its revision (its rows are their values at `revision`, which a
 * mirror already at `revision` holds too). Another held revision of the same incarnation (the
 * mirror missed changes), a held revision of an older incarnation, a chat marked stale or not
 * loaded, or a patch whose messages do not fit the mirror's is a mismatch. Nothing changes before
 * the whole result is checked.
 */
function applyChatPatch(
    patch: JobChatPatch,
    storedText: Map<string, string | null>,
    job?: { jobId: string; streaming: readonly StreamingMessage[] },
): "applied" | "busy" | "mismatch" | "old" {
    const key = keyOf(patch.characterId, patch.id);
    const ref = { chaId: patch.characterId, chatId: patch.id };
    const heldRevision = chatRevisions.get(key);
    if (!findCharacter(patch.characterId) || !isMember(ref) || heldRevision === undefined) {
        return "old";
    }
    const held = parseRevisionToken(heldRevision);
    const base = parseRevisionToken(patch.baseRevision);
    const next = parseRevisionToken(patch.revision);
    if (
        !held ||
        !base ||
        !next ||
        base.epoch !== next.epoch ||
        held.epoch !== next.epoch ||
        base.seq !== next.seq ||
        base.revision > next.revision
    ) {
        return "old";
    }
    if (held.seq > next.seq || (held.seq === next.seq && held.revision > next.revision)) {
        return "old";
    }
    if (
        pending.has(key) ||
        inflight.has(key) ||
        deferred.has(key) ||
        quarantined.has(key) ||
        jobBlocked.has(key) ||
        belowAckedRevision(key, patch.revision)
    ) {
        staleChats.add(key);
        return "busy";
    }
    const fits = held.seq === next.seq && (held.revision === base.revision || held.revision === next.revision);
    const chat = isLoaded(ref) ? heldChat(ref) : undefined;
    let resolved: ChatPatch | null = null;
    let patched: { start: number; tail: Message[] } | null = null;
    const ownedRows = new Set<object>();
    let fields: ReturnType<typeof stagedMetaFields> | undefined;
    try {
        if (fits && chat && !staleChats.has(key)) {
            fields = patch.metaFields === undefined ? undefined : stagedMetaFields(chat, patch.metaFields);
            resolved =
                fields === null || (patch.meta !== undefined && patch.metaFields !== undefined)
                    ? null
                    : resolveJobChatPatch(chat, patch, ownedRows, storedText, job);
            patched = resolved ? patchedTail(chat.message, localWindowPatch(chat, resolved), ownedRows) : null;
        }
    } catch (error) {
        // Anything unexpected in a server copy: read whole instead of failing the event.
        console.error("[Save]", error);
    }
    if (!chat || !resolved || !patched) {
        staleChats.add(key);
        return "mismatch";
    }
    staleChats.delete(key);
    installChatPatch(chat, resolved, patched, fields ?? undefined);
    return "applied";
}

/** New rows for stream references share unchanged held values; `ownedRows` keeps assembly from copying them again. */
function resolveJobChatPatch(
    chat: Chat,
    patch: JobChatPatch,
    ownedRows: Set<object>,
    storedText: Map<string, string | null>,
    job?: { jobId: string; streaming: readonly StreamingMessage[] },
): ChatPatch | null {
    const messages: NonNullable<ChatPatch["messages"]>[number][] = [];
    const ref = { chaId: patch.characterId, chatId: patch.id };
    const key = keyOf(ref.chaId, ref.chatId);
    const streaming = new Map(job?.streaming.map((entry) => [entry.messageId, entry]));
    for (const entry of patch.messages ?? []) {
        if (!("streamed" in entry)) {
            const message = entry.message as Message;
            const id = message.chatId;
            if (id) storedText.set(id, message.data);
            const buffer = id ? serverGenerations.get(messageKeyOf(ref, id)) : undefined;
            const active = id ? streaming.get(id) : undefined;
            const effective =
                buffer &&
                active &&
                buffer.jobId === job?.jobId &&
                buffer.generationId === active.generationId &&
                active.seq >= 0 &&
                buffer.seq > active.seq &&
                !isRetiredGeneration(buffer.generationId)
                    ? { ...message, data: buffer.text }
                    : message;
            ownedRows.add(effective);
            messages.push({ after: entry.after, message: effective });
            continue;
        }
        const { id, streamed } = entry;
        const buffer = serverGenerations.get(messageKeyOf(ref, id));
        const active = streaming.get(id);
        const row = chat.message[messagePositions.positionOf(key, chat, id)];
        if (
            !job ||
            !row ||
            !buffer ||
            buffer.jobId !== job.jobId ||
            buffer.generationId !== streamed.generationId ||
            buffer.seq < 0 ||
            isRetiredGeneration(streamed.generationId) ||
            !active ||
            active.generationId !== streamed.generationId ||
            active.seq !== streamed.seq ||
            !Number.isSafeInteger(streamed.seq) ||
            streamed.seq < 0 ||
            buffer.seq < streamed.seq
        ) {
            return null;
        }
        const message = { ...row };
        message.data = buffer.text;
        // An ahead buffer resolves the displayed row, but cannot reconstruct the stored prefix.
        storedText.set(id, buffer.seq === streamed.seq ? buffer.text : null);
        ownedRows.add(message);
        messages.push({ after: entry.after, message });
    }
    return { ...patch, messages };
}

/**
 * A feed delta's metadata change (`ChatMetaFields`) checked and prepared against a loaded chat at the
 * delta's base, before anything changes: the fields to remove, and the fields to set with their new
 * values (a merged map whole). Null when it is not well formed (a field named twice, `message`, or
 * `__proto__`) or does not fit the held copy (a merge into a field the chat does not hold as a
 * map). Set values and merged entries are owned copies; the entries a merge keeps are the mirror's
 * own. A map is built from entries (never assigned by name, never through `$state.snapshot`), so an
 * entry named `__proto__` stays an own entry. The result equals the stored metadata as JSON values,
 * not necessarily in key order.
 */
function stagedMetaFields(chat: Chat, fields: unknown): { remove: string[]; set: [string, unknown][] } | null {
    if (!isPlainRecord(fields)) {
        return null;
    }
    const set = Object.hasOwn(fields, "set") ? fields.set : undefined;
    const remove = Object.hasOwn(fields, "remove") ? fields.remove : undefined;
    const merge = Object.hasOwn(fields, "merge") ? fields.merge : {};
    const mergeUnset = Object.hasOwn(fields, "mergeUnset") ? fields.mergeUnset : {};
    if (!isPlainRecord(set) || !Array.isArray(remove) || !isPlainRecord(merge) || !isPlainRecord(mergeUnset)) {
        return null;
    }
    const named = new Set<string>();
    /**
     * Whether `field` may change: a string, not named before, other than `message` and `__proto__`
     * (stored metadata never has that as its own field; assigning it would replace the prototype).
     */
    const fresh = (field: unknown): field is string => {
        if (typeof field !== "string" || field === "message" || field === "__proto__" || named.has(field)) {
            return false;
        }
        named.add(field);
        return true;
    };
    const staged: { remove: string[]; set: [string, unknown][] } = { remove: [], set: [] };
    for (const field of remove as unknown[]) {
        if (!fresh(field)) {
            return null;
        }
        staged.remove.push(field);
    }
    for (const field of Object.keys(set)) {
        if (!fresh(field)) {
            return null;
        }
        staged.set.push([field, set[field]]); // Ownership transfers from the decoded feed/read.
    }
    const held = chat as unknown as Record<string, unknown>;
    for (const field of new Set([...Object.keys(mergeUnset), ...Object.keys(merge)])) {
        const removals: unknown = Object.hasOwn(mergeUnset, field) ? mergeUnset[field] : [];
        const entries: unknown = Object.hasOwn(merge, field) ? merge[field] : {};
        const current = Object.hasOwn(held, field) ? held[field] : undefined;
        if (
            !fresh(field) ||
            !Array.isArray(removals) ||
            !removals.every((id) => typeof id === "string") ||
            !isPlainRecord(entries) ||
            !isPlainRecord(current)
        ) {
            return null;
        }
        // The removals first, then the entries, as the server merged them.
        const dropped = new Set<string>(removals);
        const kept = Object.entries(current).filter(([id]) => !dropped.has(id));
        staged.set.push([field, Object.fromEntries([...kept, ...Object.entries(entries)])]);
    }
    return staged;
}

/**
 * A feed body's row diffs, checked and prepared before installation. Every id must be held once in
 * the diff list and absent from the body's whole rows and removals. Field changes exclude identity,
 * text, and `__proto__`; text reconstructs from the held UTF-16 prefix only when the held text is
 * the body's base, proven by length and hash when the body carries them.
 * New row objects own copies of changed values and share unchanged values with the outgoing held
 * rows. The shallow copy preserves own keys, including `__proto__`, and nested reactive proxies.
 */
function stagedRowDiffs(
    key: string,
    chat: Chat,
    patch: Pick<ChatPatch, "removed" | "messages">,
    diffs: unknown,
): { position: number; message: Message }[] | null {
    if (!Array.isArray(diffs)) return null;
    const named = new Set(patch.removed ?? []);
    for (const { message } of patch.messages ?? []) named.add((message as Message).chatId!);
    const staged: { position: number; message: Message }[] = [];
    for (const diff of diffs) {
        if (!isPlainRecord(diff) || typeof diff.id !== "string" || named.has(diff.id)) return null;
        named.add(diff.id);
        const position = messagePositions.positionOf(key, chat, diff.id);
        if (position < 0) return null;
        const held = chat.message[position];
        const unset: string[] = [];
        const set: [string, unknown][] = [];
        if (diff.fields !== undefined) {
            if (!isPlainRecord(diff.fields) || !isPlainRecord(diff.fields.set) || !Array.isArray(diff.fields.unset))
                return null;
            const fields = new Set<string>();
            const fresh = (name: unknown): name is string => {
                if (
                    typeof name !== "string" ||
                    name === "data" ||
                    name === "chatId" ||
                    name === "__proto__" ||
                    fields.has(name)
                )
                    return false;
                fields.add(name);
                return true;
            };
            for (const name of diff.fields.unset) {
                if (!fresh(name)) return null;
                unset.push(name);
            }
            for (const [name, value] of Object.entries(diff.fields.set)) {
                if (!fresh(name)) return null;
                set.push([name, clone(value)]);
            }
        }
        let data: string | undefined;
        if (diff.text !== undefined) {
            if (
                !isPlainRecord(diff.text) ||
                typeof diff.text.keep !== "number" ||
                !Number.isSafeInteger(diff.text.keep) ||
                diff.text.keep < 0 ||
                typeof diff.text.text !== "string" ||
                typeof held.data !== "string" ||
                held.data.length < diff.text.keep
            )
                return null;
            if (Object.hasOwn(diff.text, "base")) {
                const base = diff.text.base;
                if (
                    !isPlainRecord(base) ||
                    typeof base.length !== "number" ||
                    !Number.isSafeInteger(base.length) ||
                    base.length < 0 ||
                    typeof base.hash !== "string"
                )
                    return null;
                if (held.data.length !== base.length || textHash(held.data) !== base.hash) return null;
            }
            data = held.data.slice(0, diff.text.keep) + diff.text.text;
        }
        const message = { ...held };
        const target = message as unknown as Record<string, unknown>;
        for (const name of unset) delete target[name];
        for (const [name, value] of set) {
            Object.defineProperty(target, name, { value, enumerable: true, configurable: true, writable: true });
        }
        if (data !== undefined) message.data = data;
        staged.push({ position, message });
    }
    return staged;
}

/**
 * The checked row/meta/revision step shared by job hydration and idle change-feed patches. A whole
 * `meta` replaces the chat's fields; `fields` (a feed delta's, from `stagedMetaFields`) changes only
 * the fields it names. Diffed rows before the patched tail retain their positions.
 */
function installChatPatch(
    chat: Chat,
    patch: ChatPatch,
    patched: { start: number; tail: Message[] },
    fields?: { remove: string[]; set: [string, unknown][] },
    rowsBeforeTail: { position: number; message: Message }[] = [],
) {
    // Only the positions that changed are written (an append writes one; a removal or insertion
    // writes the positions after it), never the whole list as call arguments.
    const { start, tail } = patched;
    // Field/text-only checkpoints keep the lazy index: ids and their order are unchanged.
    if (
        chat.message.length !== start + tail.length ||
        tail.some((message, index) => chat.message[start + index]?.chatId !== message.chatId)
    ) {
        messagePositions.drop(keyOf(patch.characterId, patch.id));
    }
    for (const { position, message } of rowsBeforeTail)
        if (!isEqual(chat.message[position], message)) chat.message[position] = message;
    for (let index = 0; index < tail.length; index++) {
        if (chat.message[start + index] !== tail[index] && !isEqual(chat.message[start + index], tail[index])) {
            chat.message[start + index] = tail[index];
        }
    }
    if (chat.message.length !== start + tail.length) {
        chat.message.length = start + tail.length;
    }
    if (patch.meta) {
        // The chat's fields become the stored ones, as a whole copy replaces them, but for a
        // projection held, which stored fields replace only with summaries (`keepsProjection`).
        const fields = chat as unknown as Record<string, unknown>;
        for (const field of Object.keys(fields)) {
            if (
                field !== "message" &&
                !Object.hasOwn(patch.meta, field) &&
                !keepsProjection(field, fields[field], undefined)
            ) {
                delete fields[field];
            }
        }
        for (const [field, value] of Object.entries(patch.meta)) {
            if (field !== "message" && !keepsProjection(field, fields[field], value)) {
                if (!isEqual(fields[field], value)) fields[field] = value;
            }
        }
    } else if (fields) {
        const target = chat as unknown as Record<string, unknown>;
        for (const field of fields.remove) {
            if (!keepsProjection(field, target[field], undefined)) {
                delete target[field];
            }
        }
        for (const [field, value] of fields.set) {
            if (!keepsProjection(field, target[field], value)) {
                target[field] = value;
            }
        }
    }
    const ref = { chaId: patch.characterId, chatId: patch.id };
    const state = windowStates.get(chat);
    if (state) {
        // A checked window patch changes only held rows. The detached source rows at its
        // base still match, so a reply checkpoint needs no new reads for them.
        const sources = sourceRows.get(chat);
        if (sources?.revision === patch.baseRevision) {
            sources.revision = patch.revision;
            // A previously detached row may have entered the slice on a page change.
            for (const id of patch.removed ?? []) sources.rows.delete(id);
            for (const { message } of rowsBeforeTail) sources.rows.delete(message.chatId!);
            for (const message of tail) {
                sources.rows.delete(message.chatId!);
                sources.missing.delete(message.chatId!);
            }
        }
        const hydrated = new Set([...(fields?.set.map(([field]) => field) ?? []), ...(fields?.remove ?? [])]);
        noteWindow(ref, {
            ...state,
            totalMessages: patch.count,
            hasNewer: state.startIndex + chat.message.length < patch.count,
            omittedMeta: patch.meta ? [] : state.omittedMeta.filter((field) => !hydrated.has(field)),
        });
    }
    const key = keyOf(patch.characterId, patch.id);
    const heldRevision = chatRevisions.get(key);
    holdChatRevision(key, patch.revision);
    changed(key);
    if (heldRevision !== patch.revision) {
        recordChatInstall(key);
    }
    if (patch.removed?.length) {
        notifyMessagesRemoved({ chaId: patch.characterId, chatId: patch.id, ids: patch.removed });
    }
    remoteListener?.({ chaId: patch.characterId, chatId: patch.id });
}

/**
 * A feed body or completed row read is optional: a miss neither marks stale nor touches job locks.
 * Metadata fields and row diffs are checked against the held copy before anything changes; one
 * that does not fit is a miss.
 */
function applyRemoteChatPatch(
    ref: ChatRef,
    revision: string,
    body: ChatPatchBody | ChatDeltaBody | ChatRowDeltaBody,
): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    if (!isLoaded(ref) || !canRefreshChat(ref) || staleChats.has(key) || chatRevisions.get(key) !== body.baseRevision) {
        return false;
    }
    const base = parseRevisionToken(body.baseRevision);
    const next = parseRevisionToken(revision);
    if (
        !base ||
        !next ||
        base.epoch !== next.epoch ||
        base.seq !== next.seq ||
        next.revision <= base.revision ||
        belowAckedRevision(key, revision)
    ) {
        return false;
    }
    const chat = heldChat(ref);
    if (!chat) {
        return false;
    }
    let change: ChatPatchBody = body;
    let metaFields: ChatMetaFields | undefined;
    if ("metaFields" in body) {
        const { metaFields: fields, ...rest } = body;
        if (Object.hasOwn(rest, "meta")) {
            // The metadata both whole and by field: not a body this client knows.
            return false;
        }
        change = rest;
        metaFields = fields;
    }
    const patch: ChatPatch = { ...change, characterId: ref.chaId, id: ref.chatId, revision };
    let patched: { start: number; tail: Message[] } | null = null;
    let fields: ReturnType<typeof stagedMetaFields> | undefined = null;
    let rowDiffs: ReturnType<typeof stagedRowDiffs> = null;
    const rowsBeforeTail: { position: number; message: Message }[] = [];
    try {
        patched = patchedTail(chat.message, localWindowPatch(chat, patch));
        fields = metaFields === undefined ? undefined : stagedMetaFields(chat, metaFields);
        rowDiffs = "rowDiffs" in body ? stagedRowDiffs(key, chat, patch, body.rowDiffs) : [];
        if (patched && rowDiffs) {
            const inTail = rowDiffs.filter(({ position }) => position >= patched!.start);
            const tailPositions =
                inTail.length > 0
                    ? new Map(patched.tail.map((message, index) => [message.chatId, index]))
                    : new Map<string, number>();
            for (const row of rowDiffs) {
                if (row.position < patched.start) {
                    rowsBeforeTail.push(row);
                } else {
                    const index = tailPositions.get(row.message.chatId!);
                    if (index === undefined) return false;
                    patched.tail[index] = row.message;
                }
            }
        }
    } catch (error) {
        console.error("[Save]", error);
        return false;
    }
    if (!patched || fields === null || rowDiffs === null) {
        return false;
    }
    // The entire held tail was cut. Its checked removals still retire editor drafts, but the
    // surviving last row must come from a window refresh before we can adopt this revision.
    if (patch.count > 0 && patched.start === 0 && patched.tail.length === 0) {
        if (patch.removed?.length) notifyMessagesRemoved({ ...ref, ids: patch.removed });
        return false;
    }
    installChatPatch(chat, patch, patched, fields, rowsBeforeTail);
    return true;
}

/** A tail slice's count is local; revision and publication counts remain global. */
function localWindowPatch(chat: Chat, patch: ChatPatch): ChatPatch | null {
    const state = windowStates.get(chat);
    if (state && (state.hasOlder || state.hasNewer)) {
        const ids = new Set(chat.message.map((message) => message.chatId));
        if (patch.removed?.some((id) => !ids.has(id))) return null;
        for (const row of patch.messages ?? []) {
            if (row.after === null ? state.startIndex > 0 : !ids.has(row.after)) return null;
            if (!isPlainRecord(row.message) || typeof row.message.chatId !== "string") return null;
            ids.add(row.message.chatId);
        }
    }
    return state && !state.hasNewer ? { ...patch, count: patch.count - state.startIndex } : patch;
}

/**
 * The mirror's messages from `start` on with a patch applied (the messages before `start` stay), or
 * null when it does not fit. Only the end of the list is read: back from the last message to the
 * first one the patch touches (its first row's `after`, or a removed message), since a patch's rows
 * come in stored order and never move a message. Not fitting: no first anchor in the list, a
 * message without an id or with a repeated one in the part read, a null `after` on a row other
 * than the first, a patch row that is not a message,
 * names a removed id, or comes twice, an `after` that is neither a message kept nor an earlier
 * inserted row, a row of an existing message that is not right after its `after`, or a length that
 * is not the patch's `count`. Incoming rows are copied unless already owned by this patch. Owned
 * rows have new objects and owned changed fields, but may share unchanged values with outgoing held
 * rows. Every other message keeps its object. The part before `start` is the held copy at the patch's
 * base, which the patch says is unchanged.
 */
function patchedTail(
    current: readonly Message[],
    patch: ChatPatch | null,
    ownedRows?: ReadonlySet<object>,
): { start: number; tail: Message[] } | null {
    if (!patch) return null;
    const rows = patch.messages ?? [];
    const removed = new Set(patch.removed ?? []);
    if (rows.length === 0 && removed.size === 0) {
        return current.length === patch.count ? { start: current.length, tail: [] } : null;
    }
    if (rows.some((entry, index) => index > 0 && entry.after === null)) {
        // Only the first row of the stored order can be the chat's first message.
        return null;
    }
    // Back from the end to the first row's anchor (the start for a null one) and every removed id
    // the list holds.
    const anchor = rows.length > 0 ? rows[0].after : undefined;
    let start = anchor === null ? 0 : current.length;
    let anchorFound = anchor === undefined || anchor === null;
    let missing = removed.size;
    for (let index = current.length - 1; index >= 0 && (!anchorFound || missing > 0); index--) {
        const id = current[index].chatId;
        if (id === anchor) {
            anchorFound = true;
            start = Math.min(start, index);
        }
        if (typeof id === "string" && removed.has(id)) {
            missing -= 1;
            start = Math.min(start, index);
        }
    }
    if (!anchorFound) {
        return null;
    }
    const tail = patchedMessages(current.slice(start), rows, removed, ownedRows);
    return tail && start + tail.length === patch.count ? { start, tail } : null;
}

/** `patchedTail` on the part read: linear in its length. */
function patchedMessages(
    current: readonly Message[],
    rows: NonNullable<ChatPatch["messages"]>,
    removed: ReadonlySet<string>,
    ownedRows?: ReadonlySet<object>,
): Message[] | null {
    const seen = new Set<string>();
    const kept: Message[] = [];
    for (const message of current) {
        const id = message.chatId;
        if (typeof id !== "string" || seen.has(id)) {
            return null;
        }
        seen.add(id);
        if (!removed.has(id)) {
            kept.push(message);
        }
    }
    const keptIds = new Set(kept.map((message) => message.chatId!));
    /** Replacement rows of kept messages, with the `after` each must follow. */
    const replaced = new Map<string, { after: string | null; row: Message }>();
    /** Inserted rows by the id they follow (null: the start), in patch order. */
    const inserted = new Map<string | null, Message[]>();
    const placed = new Set<string>();
    for (const entry of rows) {
        const row = entry.message as Message | null;
        const id = row && typeof row === "object" ? row.chatId : undefined;
        if (typeof id !== "string" || removed.has(id) || placed.has(id)) {
            return null;
        }
        if (entry.after !== null && !keptIds.has(entry.after) && !placed.has(entry.after)) {
            // An anchor must be a kept message or a row placed before this one.
            return null;
        }
        placed.add(id);
        const message = row!; // Feed/job rows are single-use decoded values; unchanged held rows are retained below.
        if (keptIds.has(id)) {
            replaced.set(id, { after: entry.after, row: message });
        } else {
            const group = inserted.get(entry.after) ?? [];
            group.push(message);
            inserted.set(entry.after, group);
        }
    }
    const result: Message[] = [];
    // Each inserted row is followed by the rows anchored on it (iterative, any chain length).
    const emit = (anchor: string | null) => {
        const stack = [...(inserted.get(anchor) ?? [])].reverse();
        while (stack.length > 0) {
            const row = stack.pop()!;
            result.push(row);
            const next = inserted.get(row.chatId!);
            if (next) {
                for (let index = next.length - 1; index >= 0; index--) {
                    stack.push(next[index]);
                }
            }
        }
    };
    emit(null);
    for (const message of kept) {
        result.push(replaced.get(message.chatId!)?.row ?? message);
        emit(message.chatId!);
    }
    const positions = new Map(result.map((message, index) => [message.chatId!, index]));
    if (positions.size !== result.length) {
        return null;
    }
    for (const [id, { after }] of replaced) {
        // A null `after` is the chat's start: only a part read from the start can hold it.
        const expected = after === null ? 0 : (positions.get(after) ?? -2) + 1;
        if (positions.get(id) !== expected) {
            return null;
        }
    }
    return result;
}

/** The chat's revision this client holds (its saved base), or null when it has none (read only). */
export function heldChatRevision(ref: ChatRef): string | null {
    return chatRevisions.get(keyOf(ref.chaId, ref.chatId)) ?? null;
}

/** Whether a chat's work waits because the server refused it for a generating message. */
function isJobBlocked(key: string): boolean {
    const until = jobBlocked.get(key);
    if (until === undefined) {
        return false;
    }
    if (Date.now() >= until) {
        jobBlocked.delete(key);
        return false;
    }
    return true;
}

/** When the earliest chat refused for a generating message may be sent again, or null. */
export function chatJobRetryAt(): number | null {
    let earliest: number | null = null;
    for (const key of [...jobBlocked.keys()]) {
        if (isJobBlocked(key)) {
            const until = jobBlocked.get(key)!;
            earliest = earliest === null ? until : Math.min(earliest, until);
        }
    }
    return earliest;
}

/** Takes an unload request's ops out of the queue and marks its groups in flight (the request was sent). */
export function trackUnloadWork(work: ChatWork) {
    for (const group of work.groups) {
        pending.delete(group.key);
        inflight.set(group.key, group);
    }
}

/**
 * Records the answer to an unload request the page survived to receive (`results` in group order;
 * null: the request failed or was refused, and its ops go back in front of the queue). An answer is
 * an ordinary acknowledgement while the group is still the chat's work in flight. An answer to a
 * group that left it meanwhile changes nothing: its character the server confirmed gone
 * (`retireCharacterGroups`), or its chat's work an authoritative list discarded.
 */
export function settleUnloadWork(work: ChatWork, results: readonly ChatGroupResult[] | null) {
    work.groups.forEach((group, index) => {
        if (inflight.get(group.key)?.groupId !== group.groupId) {
            return;
        }
        const taken = { groups: [group], orders: [] };
        if (results?.[index]) {
            ackChatWork(taken, [results[index]], []);
        } else {
            // The keepalive request may have landed.
            requeueChatWork(taken, { lost: true });
        }
    });
    notifyWork();
}

/**
 * Pending by-id work for existing chats, one request per chat within the remaining shared budget.
 * Only whole eligible batches go: a remembered prefix id must never hide an unsent suffix.
 * Nothing leaves the queue until `trackUnloadWork` confirms the request was sent.
 */
export function unloadPendingChatWork(limitBytes: number): { body: string; work: ChatWork }[] {
    const requests: { body: string; work: ChatWork }[] = [];
    const encoder = new TextEncoder();
    for (const [key, entry] of pending) {
        const base = chatRevisions.get(key);
        if (
            !base ||
            entry.create ||
            entry.resend ||
            inflight.has(key) ||
            deferred.has(key) ||
            quarantined.has(key) ||
            isJobBlocked(key)
        ) {
            continue;
        }
        const ops = entry.ops;
        if (
            ops.length === 0 ||
            ops.length > 5000 ||
            !ops.every(
                (op) =>
                    op.op === "append" ||
                    op.op === "setText" ||
                    op.op === "patchText" ||
                    op.op === "patchLore" ||
                    op.op === "setMessage" ||
                    op.op === "patchMessage" ||
                    op.op === "setTranslation" ||
                    op.op === "selectCandidate" ||
                    op.op === "meta" ||
                    (op.op === "remove" && op.ids.length === 1),
            )
        ) {
            continue;
        }
        nameExpectations(ops);
        const group = sentGroup(key, entry, base, ops, entry.groupId);
        const work = { groups: [group], orders: [] };
        const body = `{"chats":[${chatWorkBody(work).chats.join(",")}]}`;
        const bytes = encoder.encode(body).length;
        if (bytes > limitBytes) {
            continue;
        }
        requests.push({ body, work });
        limitBytes -= bytes;
    }
    return requests;
}

// ---------------------------------------------------------------------------------------------
// Chat membership and selection

/**
 * A chat's defaults that come from its character: `fmIndex`, the greeting the chat
 * starts from, is the character's `firstMsgIndex` (-1: the first message) when absent, and `localLore`
 * is `[]` when absent. An explicit `fmIndex` (also 0 or -1) is kept. `loreOverrides` keep the first
 * per id, as the server stores them (an acknowledgement does not install the server's copy). Changes
 * `chat` in place.
 */
export function prepareChatInput(chat: Chat, character: { firstMsgIndex?: unknown }) {
    if (chat.fmIndex === undefined || chat.fmIndex === null) {
        chat.fmIndex = typeof character.firstMsgIndex === "number" ? character.firstMsgIndex : -1;
    }
    chat.localLore ??= [];
    if (Array.isArray(chat.loreOverrides)) {
        chat.loreOverrides = firstOverridePerId(chat.loreOverrides);
    }
}

/**
 * Creates a chat in a character at `index` (default: the end). Missing or duplicate chat and message
 * ids are assigned, and the character's chat defaults (`prepareChatInput`). Returns the mirror's chat.
 */
export function createChat(
    chaId: string,
    input: DeepReadonly<Chat>,
    options: { index?: number; select?: boolean } = {},
): DeepReadonly<Chat> {
    const character = requireCharacter(chaId);
    const ids = memberIds(chaId);
    const chat = clone<Chat>(input);
    prepareChatInput(chat, character);
    validateChatMeta(chat);
    delete chat.isStreaming;
    delete chat.activeStreamingDisplayOptimizationMode;
    if (!isValidResourceId(chat.id) || ids.includes(chat.id) || heldChat({ chaId, chatId: chat.id }) !== undefined) {
        chat.id = uuidv4();
    }
    chat.message ??= [];
    prepareMessages(chat.message);
    const key = keyOf(chaId, chat.id);
    const ref = { chaId, chatId: chat.id };
    planChatRefusalRelease(ref, chat);
    settleHypaV3Data(key, chat, undefined, chat.memoryMode);
    const index = Math.max(0, Math.min(options.index ?? ids.length, ids.length));
    const created = insertChat(chaId, index, chat);
    changed(key);
    if (!releaseChatRefusal(ref)) {
        const entry = pendingFor(ref);
        entry.create = true;
        entry.seq = nextSeq();
        dirtyChatJournal(key, "pending");
    }
    syncSelection(chaId);
    if (options.select) {
        selectChat(chaId, chat.id);
    }
    notifyWork();
    return created;
}

/** Gives a character without chats its first chat. */
export function ensureChat(chaId: string) {
    const character = findCharacter(chaId);
    if (character && memberIds(chaId).length === 0) {
        createChat(chaId, { message: [], note: "", name: "Chat 1", localLore: [] }, { index: 0 });
    }
}

/** Only supplied active members exchange places. Omitted members retain their original slots. */
export function reorderActiveChats(chaId: string, ids: readonly string[]) {
    const order = [...new Set(ids.filter((chatId) => isActiveChat({ chaId, chatId })))];
    const moved = new Set(order);
    let index = 0;
    reorderChats(
        chaId,
        memberIds(chaId).map((id) => (moved.has(id) ? order[index++] : id)),
    );
}

/** Reorders a character's chats to `ids` (a permutation of its chat ids). */
export function reorderChats(chaId: string, ids: readonly string[]) {
    requireCharacter(chaId);
    const current = memberIds(chaId);
    const members = new Set(current);
    if (ids.length !== current.length || !ids.every((id) => members.has(id)) || new Set(ids).size !== ids.length) {
        throw new Error("reorderChats needs a permutation of the character's chat ids");
    }
    if (ids.every((id, index) => current[index] === id)) {
        return;
    }
    holdingOf(chaId).ids = [...ids];
    bumpChatMembership(chaId);
    mutationToken += 1;
    pendingOrders.set(chaId, nextSeq());
    notifyWork();
}

function readSelectionPreference(): Record<string, string> {
    try {
        const parsed = JSON.parse(localStorage.getItem(SELECTION_STORAGE_KEY) ?? "{}");
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function writeSelectionPreference(chaId: string, chatId: string) {
    try {
        const stored = readSelectionPreference();
        stored[chaId] = chatId;
        localStorage.setItem(SELECTION_STORAGE_KEY, JSON.stringify(stored));
    } catch {}
}

/** Loads the browser's last selected chats (boot only; tabs do not follow each other). */
function loadSelectionPreference() {
    for (const key of Object.keys(chosen)) {
        delete chosen[key];
    }
    for (const [chaId, chatId] of Object.entries(readSelectionPreference())) {
        if (typeof chatId === "string") {
            chosen[slot(chaId)] = chatId;
        }
    }
}

/**
 * Selects a chat of a character by id or by its index in the list (nothing when it names none or a
 * chat that is not an active member). The selection is immediate, loaded or not: a selected chat that
 * is not loaded yet is loaded now (`selectedChat()` is null meanwhile and `selectedChatLoad` reports
 * it), so a slow load never selects anything and the latest selection is always the selection. An
 * optional character index hint avoids a character-list search when the id at that index still
 * matches; otherwise it is found by id.
 */
export function selectChat(chaId: string, idOrIndex: string | number, characterIndexHint?: number): boolean {
    if (!findCharacter(chaId, characterIndexHint)) {
        return false;
    }
    const id = typeof idOrIndex === "number" ? holdingAt(chaId)?.ids[idOrIndex] : idOrIndex;
    if (id === undefined || !isActiveChat({ chaId, chatId: id })) return false;
    choose(chaId, id);
    writeSelectionPreference(chaId, id);
    if (untrack(() => selection.characterId) === chaId) {
        loadSelectedChat();
    }
    return true;
}

/**
 * Keeps a character's selected chat a member after its membership changed: a chosen chat that left
 * falls back to the first active chat (the stored preference is kept). A reorder keeps the chosen id. The
 * selected character's new selected chat is loaded when it is not.
 */
function syncSelection(chaId: string) {
    const id = untrack(() => chosen[slot(chaId)]);
    if (id !== undefined && isActiveChat({ chaId, chatId: id })) return;
    const ids = activeIds(chaId);
    if (ids.length > 0) {
        choose(chaId, ids[0]);
        if (untrack(() => selection.characterId) === chaId) {
            loadSelectedChat();
        }
    }
}

/**
 * The selected chat's load (the chat screen's loading state): the chat key and owner lifetime it is
 * for, its request token, and the error of a load that ended without the chat (null while it runs).
 * Reactive.
 */
const selectedLoad = $state({ key: "", owner: "", token: 0, error: null as string | null });
let selectedLoadToken = 0;

/**
 * Loads the selected chat when it is not loaded (a character or chat selection, a membership
 * fallback), and marks it as just used. Only the latest request reports its end: a failed load, or
 * one that ended without the chat (it is gone, or kept back), is shown by `selectedChatLoad` until a
 * retry or another selection.
 */
function loadSelectedChat() {
    const ref = untrack(() => currentChatRef());
    scheduleTrim();
    if (!ref) {
        return;
    }
    const key = keyOf(ref.chaId, ref.chatId);
    touch(key);
    if (untrack(() => isLoaded(ref))) {
        return;
    }
    const owner = lifetimeOf(ref.chaId);
    if (selectedLoad.key === key && selectedLoad.owner === owner && loading.get(key)?.lifetime === owner) {
        // This chat's load is already running for the screen: its request reports its end.
        selectedLoad.error = null;
        return;
    }
    selectedLoadToken += 1;
    const token = selectedLoadToken;
    selectedLoad.key = key;
    selectedLoad.owner = owner;
    selectedLoad.token = token;
    selectedLoad.error = null;
    const finish = (error: string | null) => {
        if (selectedLoad.token === token) {
            selectedLoad.error = error;
        }
    };
    ensureChatWindowLoaded(ref).then(
        (chat) => {
            const now = untrack(() => currentChatRef());
            if (!chat && now?.chaId === ref.chaId && now.chatId === ref.chatId) {
                finish(language.chatUnavailable);
            }
        },
        (error: unknown) => {
            console.error("[Chat] The selected chat could not be loaded", error);
            finish(error instanceof Error ? error.message : String(error));
        },
    );
}

/**
 * The selected chat's loading state while it is not loaded: `{ error: null }` while its load runs,
 * `{ error }` after a load that failed or ended without it (`retrySelectedChatLoad` tries again);
 * null when it is loaded or nothing is selected. Reactive.
 */
export function selectedChatLoad(): { error: string | null } | null {
    const ref = currentChatRef();
    if (!ref) {
        const owner = selection.characterId;
        const absent = owner !== null && holdingAt(owner)?.ids.some((id) => trashMarks[keyOf(owner, id)] === "absent");
        return absent ? { error: language.chatUnavailable } : null;
    }
    if (isLoaded(ref)) {
        return null;
    }
    const current = selectedLoad.key === keyOf(ref.chaId, ref.chatId) && selectedLoad.owner === lifetimeOf(ref.chaId);
    return { error: current ? selectedLoad.error : null };
}

/**
 * Loads the selected chat again after a failed load. A load still running for it is joined (its
 * request reports its end), never replaced.
 */
export function retrySelectedChatLoad() {
    loadSelectedChat();
}

// A character selection (or home) loads that character's selected chat only (and may evict others).
onCharacterSelectionChanged(() => loadSelectedChat());

// ---------------------------------------------------------------------------------------------
// Messages and metadata

function indexOfMessage(ref: ChatRef, chat: Chat, id: string): number {
    return messagePositions.positionOf(keyOf(ref.chaId, ref.chatId), chat, id);
}

/** An owned copy of an anchor (a caller may reuse its object). */
function ownAnchor(anchor: MessageAnchor): MessageAnchor {
    if ("start" in anchor) {
        return { start: true };
    }
    if ("end" in anchor) {
        return { end: true };
    }
    return { after: anchor.after };
}

/**
 * Inserts messages at `anchor` (default: the end). Missing or duplicate ids are assigned. Returns
 * the ids of the inserted messages.
 */
export function appendMessage(
    ref: ChatRef,
    input: DeepReadonly<Message> | readonly DeepReadonly<Message>[],
    options: { anchor?: MessageAnchor } = {},
): string[] {
    const chat = requireChat(ref);
    const messages = clone<Message[]>(Array.isArray(input) ? input : [input as DeepReadonly<Message>]);
    const key = keyOf(ref.chaId, ref.chatId);
    const index = messagePositions.get(key) ?? messagePositions.build(key, chat);
    prepareMessages(messages, index.positions);
    const anchor = ownAnchor(options.anchor ?? { end: true });
    let position: number;
    if ("start" in anchor) {
        position = 0;
    } else if ("end" in anchor) {
        position = chat.message.length;
    } else {
        const after = indexOfMessage(ref, chat, anchor.after);
        if (after === -1) {
            throw new Error(`No message ${anchor.after} to insert after`);
        }
        position = after + 1;
    }
    planChatRefusalRelease(ref);
    const atEnd = position === chat.message.length;
    chat.message.splice(position, 0, ...messages);
    adjustWindowCount(ref, messages.length);
    if (atEnd) {
        messages.forEach((message, offset) => index.positions.set(message.chatId!, position + offset));
        index.notifyMissing?.();
    } else {
        messagePositions.drop(key);
    }
    changed(key);
    enqueueLocalEdit(ref, { op: "append", messages: clone(messages), anchor }, { absent: true });
    return messages.map((message) => message.chatId!);
}

/**
 * Replaces one message by its id (`message.chatId`) with a whole row (op `setMessage`): on an older
 * revision it reverts the fields another writer changed meanwhile, so a change of some fields is a
 * `patchMessage`. The held translation is kept, as the server's `setMessage` keeps it; `createChat`,
 * `appendMessage`, and `replaceChat` take in what their messages carry (`prepareMessages`).
 */
export function replaceMessage(ref: ChatRef, input: DeepReadonly<Message>) {
    const chat = requireChat(ref);
    const message = clone<Message>(input);
    const index = indexOfMessage(ref, chat, message.chatId!);
    if (index === -1) {
        throw new Error(`No message ${message.chatId}`);
    }
    assertUnlocked(ref, [message.chatId]);
    // The stored translation stays (the server's `setMessage` keeps it); `setMessageTranslation` changes it.
    delete message.translation;
    const current = chat.message[index].translation;
    if (current !== undefined) {
        message.translation = clone<MessageTranslation>(current);
    }
    planChatRefusalRelease(ref);
    const before = { value: clone(chat.message[index]) };
    chat.message[index] = message;
    messagePositions.drop(keyOf(ref.chaId, ref.chatId));
    changed(keyOf(ref.chaId, ref.chatId));
    enqueueLocalEdit(ref, { op: "setMessage", message: clone(message) }, before);
}

/** A message field patch as the server takes it (`patchMessage`): fields to set and fields to remove. */
type MessagePatch = { set: Record<string, unknown>; unset: string[] };

/**
 * A `patchMessage`'s fields, checked as the server's `preparePatchMessage` checks them: `set` is
 * taken as its JSON copy, `translation` is dropped from both sides (the stored one stays, as for
 * `replaceMessage`), `chatId` and `__proto__` are refused, `role` and `data` keep their message
 * shape and cannot be unset, and a field cannot be both set and unset. Null when no field is left.
 */
function prepareMessagePatch(set: unknown, unset: unknown): MessagePatch | null {
    const fields = set === undefined ? {} : clone<unknown>(set);
    if (!isPlainRecord(fields) || !Array.isArray(unset)) {
        throw new Error("patchMessage needs { set?: object, unset?: string[] }");
    }
    const removals = new Set<string>();
    for (let index = 0; index < unset.length; index++) {
        const key: unknown = unset[index];
        if (typeof key !== "string") {
            throw new Error("patchMessage needs { set?: object, unset?: string[] }");
        }
        removals.add(key);
    }
    for (const key of [...Object.keys(fields), ...removals]) {
        if (key === "chatId" || key === "__proto__") {
            throw new Error(`patchMessage cannot change ${key}`);
        }
    }
    delete fields.translation;
    removals.delete("translation");
    if (removals.has("role") || removals.has("data")) {
        throw new Error("patchMessage cannot unset role or data");
    }
    if ([...removals].some((key) => Object.hasOwn(fields, key))) {
        throw new Error("patchMessage sets and unsets the same field");
    }
    if (Object.hasOwn(fields, "role") && fields.role !== "user" && fields.role !== "char") {
        throw new Error("message.role must be user or char");
    }
    if (Object.hasOwn(fields, "data") && typeof fields.data !== "string") {
        throw new Error("message.data must be a string");
    }
    if (Object.keys(fields).length === 0 && removals.size === 0) {
        return null;
    }
    return { set: fields, unset: [...removals] };
}

/**
 * Applies a prepared patch to the message at `index` (already checked against the locks) and
 * queues it. The mirror changes where it differs; the op is queued as given either way, since the
 * server's copy may differ from this tab's (a patch equal to the mirror still lands, and still
 * closes the message's generation fence).
 */
function applyMessagePatch(ref: ChatRef, chat: Chat, index: number, id: string, patch: MessagePatch) {
    planChatRefusalRelease(ref);
    const row = chat.message[index] as unknown as Record<string, unknown>;
    const before = withoutUnstoredText(ref, id, fieldsBefore(row, [...Object.keys(patch.set), ...patch.unset]));
    let differs = false;
    for (const key of patch.unset) {
        if (Object.hasOwn(row, key)) {
            delete row[key];
            differs = true;
        }
    }
    for (const [key, value] of Object.entries(patch.set)) {
        // Serialized as it is (a `$state.snapshot` would drop a nested own `__proto__`).
        if (JSON.stringify(row[key]) !== JSON.stringify(value)) {
            row[key] = clone(value);
            differs = true;
        }
    }
    if (differs) {
        changed(keyOf(ref.chaId, ref.chatId));
    }
    const op: Extract<ChatOp, { op: "patchMessage" }> = { op: "patchMessage", id };
    if (Object.keys(patch.set).length > 0) {
        op.set = clone(patch.set) as typeof op.set;
    }
    if (patch.unset.length > 0) {
        op.unset = [...patch.unset] as typeof op.unset;
    }
    enqueueLocalEdit(ref, op, before);
}

/**
 * Sets and removes fields of one message by its id (op `patchMessage`): the server applies them to
 * the message as stored, so fields this call does not name keep another writer's values, also when
 * this tab's copy is behind. Use it for a change of some fields; `replaceMessage` is for a whole row.
 * The stored translation never changes here (`setMessageTranslation` does). Every given field is
 * sent, also one the mirror already holds; nothing is queued when no field is left.
 */
export function patchMessage(
    ref: ChatRef,
    id: string,
    set: Partial<DeepReadonly<Omit<Message, "chatId" | "translation">>> | Record<string, unknown> = {},
    unset: readonly string[] = [],
) {
    const chat = requireChat(ref);
    const index = indexOfMessage(ref, chat, id);
    if (index === -1) {
        throw new Error(`No message ${id}`);
    }
    const patch = prepareMessagePatch(set, unset);
    assertUnlocked(ref, [id]);
    if (patch) {
        applyMessagePatch(ref, chat, index, id, patch);
    }
}

/** Sets a message's text. */
export function setMessageText(ref: ChatRef, id: string, text: string, observed?: TextEditExpectation) {
    const chat = requireChat(ref);
    const index = indexOfMessage(ref, chat, id);
    if (index === -1) {
        throw new Error(`No message ${id}`);
    }
    assertUnlocked(ref, [id]);
    planChatRefusalRelease(ref);
    const before = { value: chat.message[index].data };
    if (chat.message[index].data !== text) {
        chat.message[index].data = text;
        changed(keyOf(ref.chaId, ref.chatId));
    }
    const message = chat.message[index];
    const expectation: TextEditExpectation = observed ?? {
        expectBaseLength: before.value.length,
        expectBaseHash: textHash(before.value),
        expectCandidateId: message.candidates?.[message.selected ?? 0]?.id ?? null,
    };
    const whole: ChatOp = { op: "setText", id, text, ...expectation };
    let op: ChatOp = whole;
    const previous = before.value;
    if (previous.length >= 256 && previous !== text) {
        let start = 0;
        while (start < previous.length && start < text.length && previous[start] === text[start]) start++;
        let end = 0;
        while (
            end < previous.length - start &&
            end < text.length - start &&
            previous[previous.length - 1 - end] === text[text.length - 1 - end]
        )
            end++;
        const insert = text.slice(start, text.length - end);
        const patch: ChatOp = {
            op: "patchText",
            id,
            start,
            deleteCount: previous.length - start - end,
            insert,
            baseLength: previous.length,
            baseHash: textHash(previous),
            ...expectation,
        };
        if (insert.length + 128 < text.length && JSON.stringify(patch).length < JSON.stringify(whole).length) {
            op = patch;
            journalForms.set(op, whole);
        }
    }
    enqueueLocalEdit(ref, op, before);
}

/**
 * Sets (or with `null` clears) a message's stored translation. A
 * translation whose `sourceHash` does not match the message's current text is not taken: nothing
 * changes and false is returned. True means taken here and queued, not saved: the server ignores it
 * when its copy of the text differs by then (`ChatGroupResult.translations`).
 */
export function setMessageTranslation(
    ref: ChatRef,
    id: string,
    translation: DeepReadonly<MessageTranslation> | null,
    expectTranslation?: DeepReadonly<MessageTranslation> | null,
): boolean {
    const chat = requireChat(ref);
    const index = indexOfMessage(ref, chat, id);
    if (index === -1) {
        throw new Error(`No message ${id}`);
    }
    // Checked as its JSON copy (what the mirror and the queue hold), never as the caller's object.
    const value = translation === null ? null : clone<MessageTranslation>(translation);
    if (value !== null && !isMessageTranslation(value)) {
        throw new Error("Not a message translation");
    }
    assertUnlocked(ref, [id]);
    const message = chat.message[index];
    if (expectTranslation !== undefined && !isEqual(message.translation ?? null, expectTranslation)) return false;
    if (value !== null && value.sourceHash !== translationSourceHash(message.data)) {
        return false;
    }
    planChatRefusalRelease(ref);
    const before: JournalBefore =
        message.translation === undefined ? { absent: true } : { value: clone(message.translation) };
    if (value === null) {
        delete message.translation;
    } else {
        message.translation = clone(value);
    }
    changed(keyOf(ref.chaId, ref.chatId));
    // Never coalesced: a set lands only on a matching text, so dropping an earlier op could change the result.
    enqueueLocalEdit(
        ref,
        {
            op: "setTranslation",
            id,
            translation: value,
            ...(expectTranslation !== undefined
                ? { expectTranslation: clone<MessageTranslation | null>(expectTranslation) }
                : {}),
        },
        before,
    );
    return true;
}

/** Optimistically switches a stored candidate; the server recomputes it against its row and variables. */
export function selectCandidate(ref: ChatRef, messageId: string, candidateId: string): void {
    const chat = requireChat(ref);
    const index = indexOfMessage(ref, chat, messageId);
    if (index === -1) throw new Error(language.rerollCandidateUnavailable);
    assertUnlocked(ref, [messageId]);
    const message = clone<Message>(chat.message[index]);
    const revision = message.candidatesRevision ?? 0;
    const shown = message.candidates?.[message.selected ?? 0]?.id;
    const change = selectCandidateChange(message, candidateId, clone(chat.scriptstate));
    if (!change) throw new Error(language.rerollCandidateUnavailable);
    planChatRefusalRelease(ref);
    if (JSON.stringify(change.message) !== JSON.stringify(message)) {
        change.message.candidatesRevision = revision + 1;
        chat.message[index] = change.message;
        if (Object.keys(change.merge).length || change.mergeUnset.length) {
            const map = { ...chat.scriptstate };
            for (const key of change.mergeUnset) delete map[key];
            for (const [key, value] of Object.entries(change.merge))
                Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true });
            if (chat.scriptstate !== undefined || Object.keys(change.merge).length) chat.scriptstate = map;
        }
        changed(keyOf(ref.chaId, ref.chatId));
    }
    // Keep the expectation attached to this single action, including on a lost-answer resend.
    const expect = { candidatesRevision: revision, candidateId: shown };
    enqueueLocalEdit(ref, { op: "selectCandidate", messageId, candidateId, expect });
}

/** The chat of `ref` and which of `ids` it holds; throws for a chat not held or a message locked. */
function removalTarget(ref: ChatRef, ids: readonly string[]): { chat: Chat; present: string[] } {
    const chat = requireChat(ref);
    const present = ids.filter((id) => indexOfMessage(ref, chat, id) !== -1);
    assertUnlocked(ref, present);
    return { chat, present };
}

/**
 * Removes messages by id: a person's delete. Removing several needs the chat's current revision on the
 * server. The checks throw here, in every chat. When this chat uses Structured Memory the removal itself comes later,
 * or not at all (`removeAfterAsking`), so the messages may still be there when this returns.
 */
export function removeMessages(ref: ChatRef, ids: readonly string[]) {
    const { chat, present } = removalTarget(ref, ids);
    if (present.length === 0) {
        return;
    }
    if (chatMemoryAlgorithm(chat) === STRUCTURED_MEMORY_ALGORITHM) {
        void removeAfterAsking(ref, present);
    } else {
        applyRemoval(ref, chat, present);
    }
}

/**
 * Removes messages by id now, asking nothing: for what no person answers, a command or a recovered
 * draft. Under Structured Memory what cites them reads as missing its source until someone repairs it,
 * unless `retract` carries a person's earlier yes.
 */
export function removeMessagesUnasked(ref: ChatRef, ids: readonly string[], options: { retract?: true } = {}) {
    const { chat, present } = removalTarget(ref, ids);
    if (present.length > 0) {
        applyRemoval(ref, chat, present, options);
    }
}

/**
 * How many of a chat's events that are not retracted cite any of `ids`. 0 when that cannot be read, so
 * a memory read that failed never stands in the way of a delete. The reader stays out of this module's
 * static graph.
 */
async function citingEvents(ref: ChatRef, ids: readonly string[]): Promise<number> {
    try {
        const { readStructuredMemoryCoverage } = await import("../process/structuredMemory.svelte");
        const coverage = await readStructuredMemoryCoverage(ref);
        if (coverage.outcome !== "ok") {
            return 0;
        }
        const removing = new Set(ids);
        return coverage.value.events.filter(
            ({ status, messageIds }) => status !== "retracted" && messageIds.some((id) => removing.has(id)),
        ).length;
    } catch {
        return 0;
    }
}

/**
 * The rest of a person's delete in a Structured Memory chat: asks when events cite the messages, then
 * removes them, marked so the server retracts those events. Declined removes nothing. The chat is
 * pinned while it waits, and what it waited through is checked again: another owner of the ids or a
 * chat no longer held removes nothing, messages already gone drop out, and a message a generation took
 * meanwhile refuses the whole delete. Its callers discard the result, so it owns its errors.
 */
async function removeAfterAsking(ref: ChatRef, ids: readonly string[]): Promise<void> {
    const owner = lifetimeOf(ref.chaId);
    const release = pinChat(ref);
    try {
        const citing = await citingEvents(ref, ids);
        if (citing > 0 && !(await alertConfirm(language.structuredMemory.removeRetracts(citing)))) {
            return;
        }
        const target = () =>
            lifetimeOf(ref.chaId) === owner && findCharacter(ref.chaId) && isActiveChat(ref)
                ? heldChat(ref)
                : undefined;
        let chat = target();
        if (!chat) return;
        // A jump can move a confirmed id outside the pinned window. Only a complete transcript can
        // distinguish that case from a concurrent deletion and supply the journal's original row.
        if (chatCoordinates(ref)?.partial && ids.some((id) => indexOfMessage(ref, chat, id) === -1)) {
            await ensureFullChatLoaded(ref);
            chat = target();
            if (!chat) return;
            if (chatCoordinates(ref)?.partial) throw new Error(language.chatUnavailable);
        }
        const present = ids.filter((id) => indexOfMessage(ref, chat, id) !== -1);
        if (present.length === 0) {
            return;
        }
        if (present.some((id) => isLockedKey(messageKeyOf(ref, id)))) {
            alertError(language.chatGenerating);
            return;
        }
        applyRemoval(ref, chat, present, citing > 0 ? { retract: true } : {});
    } catch (error) {
        alertError(error instanceof Error ? error : String(error));
    } finally {
        release();
    }
}

/**
 * Removes messages already checked against the locks, as one op (several need the current revision).
 * `mark` holds a person's yes to retracting what cites them.
 */
function applyRemoval(ref: ChatRef, chat: Chat, present: readonly string[], mark: { retract?: true } = {}) {
    planChatRefusalRelease(ref);
    const removing = new Set(present);
    const positions = [...removing].map((id) => indexOfMessage(ref, chat, id));
    const before =
        removing.size === 1
            ? withoutUnstoredText(ref, present[0], { value: clone(chat.message[positions[0]]) })
            : undefined;
    // A delete is meant for the message whatever it says. A rewrite made on the older text stays refused.
    if (before && "value" in before && lacksRecoveredEdit(ref, present[0]))
        delete (before.value as Partial<Message>).data;
    const removedPositions = new Set(positions.filter((position) => position >= 0));
    let first = chat.message.length;
    for (const position of removedPositions) first = Math.min(first, position);
    let write = first;
    for (let read = first; read < chat.message.length; read++) {
        if (!removedPositions.has(read)) chat.message[write++] = chat.message[read];
    }
    adjustWindowCount(ref, write - chat.message.length);
    chat.message.length = write;
    messagePositions.drop(keyOf(ref.chaId, ref.chatId));
    changed(keyOf(ref.chaId, ref.chatId));
    enqueueLocalEdit(ref, { op: "remove", ids: [...removing], ...mark }, before);
    if (removing.size > 0) {
        notifyMessagesRemoved({ chaId: ref.chaId, chatId: ref.chatId, ids: [...removing] });
    }
}

/**
 * Puts back the messages a reroll removed (`messages`, the tail it removed after `anchor`, null: the
 * start) when its send did not run and a matching removal is pending: the last `remove` naming
 * exactly those ids must also be the queue's last op. It is withdrawn whole and nothing is queued.
 * The restoration is provisional: a removal requeued after a lost response may have committed,
 * so the chat is marked stale and its idle read can remove the restored replies again. Nothing
 * changes when the character's chats were replaced since `owner` (`chatOwnerToken`), the anchor
 * is gone, something follows it now, a message is back already, or no matching pending removal
 * ends the queue (a dropped single removal comes back with the chat's read instead). Returns
 * whether the messages were put back.
 */
export function restoreUnsentRemoval(
    ref: ChatRef,
    owner: string,
    anchor: string | null,
    messages: DeepReadonly<Message[]>,
): boolean {
    const chat = heldChat(ref);
    const key = keyOf(ref.chaId, ref.chatId);
    const entry = pending.get(key);
    if (!chat || !entry || messages.length === 0 || lifetimeOf(ref.chaId) !== owner) {
        return false;
    }
    const ids = new Set(messages.map((message) => message.chatId!));
    const index = entry.ops.findLastIndex(
        (op) => op.op === "remove" && op.ids.length === ids.size && op.ids.every((id) => ids.has(id)),
    );
    const anchorIndex = anchor === null ? -1 : indexOfMessage(ref, chat, anchor);
    const heldIds = new Set(chat.message.map((message) => message.chatId!));
    if (
        index === -1 ||
        index !== entry.ops.length - 1 ||
        (anchor !== null && anchorIndex === -1) ||
        anchorIndex !== chat.message.length - 1 ||
        messages.some((message) => heldIds.has(message.chatId!))
    ) {
        return false;
    }
    entry.ops.splice(index, 1);
    dirtyChatJournal(key, "pending");
    const restored = clone<Message[]>(messages);
    restored.forEach((message) => dropInvalidTranslation(message));
    for (const message of restored) chat.message.push(message);
    adjustWindowCount(ref, restored.length);
    messagePositions.drop(key);
    changed(key);
    staleChats.add(key);
    if (entry.ops.length === 0 && !entry.create && !entry.resend && !inflight.has(key)) {
        pending.delete(key);
        settleKey(key, entry.seq);
        jobBlocked.delete(key);
    }
    notifyWork();
    return true;
}

/**
 * The chat fields the server's chat normalizer (`normalizeChatMeta`) defaults: removing one, or setting
 * it to `null`, stores the default, so the client writes the default itself and holds what the server
 * holds.
 */
const SERVER_META_DEFAULTS: Readonly<Record<string, () => unknown>> = {
    name: () => "",
    note: () => "",
    localLore: () => [],
    fmIndex: () => -1,
};

/** The chats that showed the notice of a refused `hypaV3Data`, so a plugin writing on every send stacks no toasts. */
const refusedProjectionChats = new Set<string>();

/**
 * Tells of a `hypaV3Data` dropped from a write whose other fields still apply: `console.warn` on each
 * notice, and one `alertToast` per chat until reload. This refusal throws nothing: the field alone is
 * dropped and the rest of the same write applies. `src/ts/plugins/apiV3/v3.svelte.ts`'s `warnRefused`
 * handles a thrown `MutationValidationError`, which stops that setter's write; it rolls nothing back.
 */
function noticeRefusedProjection(key: string) {
    console.warn(
        "[Plugin] Refused a change to hypaV3Data, which Structured Memory projects from its records; the previous value was kept",
    );
    if (!refusedProjectionChats.has(key)) {
        refusedProjectionChats.add(key);
        alertToast(language.structuredMemory.projectionWriteRefused);
    }
}

/**
 * Whether a write's `hypaV3Data` (`incoming`, undefined when it names none) leaves the field as `held`
 * holds it, before the mirror changes or a journal sidecar is captured. `held` is the chat, undefined
 * for a new chat; `baseline` the value the writer started from, the held one when it has none. Nothing
 * here authorizes: a seal only says a value is a projection.
 *
 * When the resulting mode selects Structured Memory the field is the projection's: a sealed value held, or on an existing
 * chat anything but a real value with summaries, the one thing that means HypaV3 owns the field
 * (`hypaV3DataHoldsSummaries`). Ownership comes from the held value before the write;
 * `modeAfter` is the mode the emitted operation leaves, including a metadata diff or unset.
 *
 * - A sealed value is never taken: it is a projection, this chat's or another's, or an older one a
 *   plugin read before a refresh. It raises the notice only when its seal is no longer intact and the
 *   value differs from `baseline`; an unchanged copy of an already altered baseline is silent too.
 * - An absent value leaves the field in place when it is the projection's, or a projection held or
 *   started from: a plugin's object without the field loses nothing. A real value goes as it always did.
 * - An unsealed value goes unless the field is the projection's, when a change is dropped with the
 *   notice, so it never becomes a stored owner. A new chat has no records. With another algorithm
 *   selected it is a real write, which replaces a projection held from before: HypaV3 owns the chat
 *   from then on when the value holds summaries.
 * Recovery suppresses the plugin notices; its caller preserves refused unsealed intent as a draft.
 * Sealed values are still dropped, without becoming recovery intent.
 */
function keepsHeldHypaV3Data(
    key: string,
    incoming: unknown,
    held: Chat | undefined,
    baseline: unknown,
    modeAfter: unknown,
    source: "write" | "recovery" = "write",
    notify = noticeRefusedProjection,
): boolean {
    const differs = () => JSON.stringify(incoming) !== JSON.stringify(baseline);
    if (isSealedHypaV3Data(incoming)) {
        if (source === "write" && !sealedHypaV3DataIntact(incoming) && differs()) {
            notify(key);
        }
        return true;
    }
    const heldValue = held?.hypaV3Data;
    const projectionsField = () =>
        (isSealedHypaV3Data(heldValue) || !hypaV3DataHoldsSummaries(heldValue)) &&
        chatMemoryAlgorithm({ memoryMode: modeAfter }) === STRUCTURED_MEMORY_ALGORITHM;
    if (incoming === undefined) {
        return (
            isSealedHypaV3Data(heldValue) ||
            isSealedHypaV3Data(baseline) ||
            (heldValue !== undefined && projectionsField())
        );
    }
    if (!held || !projectionsField()) {
        return false;
    }
    if (source === "write" && differs()) {
        notify(key);
    }
    return true;
}

/**
 * `keepsHeldHypaV3Data` for a whole copy: `chat`, the copy a write takes in, gets the held value when
 * the field stays, so whatever holds the copy next holds that. Returns whether it stayed.
 */
function settleHypaV3Data(
    key: string,
    chat: Chat,
    held: Chat | undefined,
    modeAfter: unknown,
    baseline = held,
    notify = noticeRefusedProjection,
): boolean {
    if (!keepsHeldHypaV3Data(key, chat.hypaV3Data, held, baseline?.hypaV3Data, modeAfter, "write", notify)) {
        return false;
    }
    if (held?.hypaV3Data === undefined) {
        delete chat.hypaV3Data;
    } else {
        chat.hypaV3Data = clone(held.hypaV3Data);
    }
    return true;
}

/** A loaded chat as a refresh of its projection found it, before its first await (`chatProjectionState`). */
export type ChatProjectionState = {
    /** The held chat and its `hypaV3Data`, compared by identity. */
    chat: Chat;
    value: Chat["hypaV3Data"];
    /** `chatOwnerToken` of its character. */
    owner: string;
    /** `heldChatRevision`: null for a chat not on the server yet. */
    chatRevision: string | null;
    /** The memory revision the held value was read at (`sealedHypaV3DataRevision`). */
    memoryRevision: string | undefined;
    /** The held value is a real one with summaries: nothing projects over it. */
    hypaV3Owned: boolean;
};

/** What `installChatProjection` is fenced on, undefined for a chat that is not loaded. */
export function chatProjectionState(ref: ChatRef): ChatProjectionState | undefined {
    const chat = heldChat(ref);
    if (!chat) {
        return undefined;
    }
    const value = chat.hypaV3Data;
    return {
        chat,
        value,
        owner: chatOwnerToken(ref.chaId),
        chatRevision: heldChatRevision(ref),
        memoryRevision: sealedHypaV3DataRevision(value),
        hypaV3Owned: !isSealedHypaV3Data(value) && hypaV3DataHoldsSummaries(value),
    };
}

/**
 * Takes a refresh's `answer` for a chat's `hypaV3Data` and says whether the field changed. Only a chat
 * still as `state` found it takes one: the same held object with the same value, the same owner, and a
 * held revision of the same epoch and `seq`. Every whole replacement changes the object or the value, and
 * `chatInstallVersion` does not see them all. A chat's revision may move within its `seq`, since the memory
 * revision says nothing of its messages.
 *
 * - A null answer removes a sealed value. A real value stays.
 * - A value goes in only when this chat resolves to Structured Memory, sealed intact, at the held revision's epoch and
 *   `seq`, and past the counter of a held token of that `seq`. `compareRevision` alone would take a larger
 *   `seq`, which is another chat under these ids.
 *
 * The field is written here directly: `keepsHeldHypaV3Data` refuses every sealed value, and `changed`
 * would dirty a queued create's journal and move the version a reorder compares, for a value that never
 * leaves the tab.
 */
export function installChatProjection(
    ref: ChatRef,
    state: ChatProjectionState,
    answer: SealedHypaV3Data | null,
): boolean {
    const chat = heldChat(ref);
    const revision = parseRevisionToken(heldChatRevision(ref));
    const captured = parseRevisionToken(state.chatRevision);
    if (
        !chat ||
        chat !== state.chat ||
        chat.hypaV3Data !== state.value ||
        chatOwnerToken(ref.chaId) !== state.owner ||
        revision?.epoch !== captured?.epoch ||
        revision?.seq !== captured?.seq
    ) {
        return false;
    }
    if (answer === null) {
        if (!isSealedHypaV3Data(state.value)) {
            return false;
        }
        delete chat.hypaV3Data;
    } else {
        const token = parseRevisionToken(sealedHypaV3DataRevision(answer));
        const heldToken = parseRevisionToken(state.memoryRevision);
        if (
            state.hypaV3Owned ||
            chatMemoryAlgorithm(chat) !== STRUCTURED_MEMORY_ALGORITHM ||
            !sealedHypaV3DataIntact(answer) ||
            !token ||
            !revision ||
            token.epoch !== revision.epoch ||
            token.seq !== revision.seq ||
            (heldToken?.epoch === token.epoch && heldToken.seq === token.seq && token.revision <= heldToken.revision)
        ) {
            return false;
        }
        chat.hypaV3Data = answer;
    }
    mutationToken += 1;
    return true;
}

/**
 * The chat fields a chat list writes (`ChatListEntry`'s): `setChatMeta` changes them also in a chat
 * that is not loaded (its summary), with the type the summary holds. Optional fields such as `pinned`
 * are removed on unset, including from a whole-chat read arriving while the edit is pending.
 */
const SUMMARY_FIELD_TYPES: Readonly<Record<string, "string" | "number" | "boolean">> = {
    name: "string",
    pinned: "boolean",
    folderId: "string",
    bindedPersona: "string",
    promptPresetId: "string",
    modelPresetId: "string",
    bindingReview: "boolean",
    fmIndex: "number",
    characterVersionId: "string",
    memoryEnabled: "boolean",
    memoryMode: "string",
    memoryPresetId: "string",
    memoryProfileId: "string",
    memoryTrimAck: "number",
    ...CHAT_TRANSLATION_FIELD_TYPES,
};

/**
 * A change of a lore list as the entries it touched, however short the whole list is: the server refuses it
 * while the stored list holds an entry this copy has not seen, where a whole list would drop that entry. An
 * unchanged entry keeps the name the stored list gives it. Null when either value is not a list.
 */
export function lorePatch(
    field: LoreListField,
    before: unknown,
    after: unknown,
): Extract<ChatOp, { op: "patchLore" }> | null {
    const base = before ?? [];
    if (!Array.isArray(base) || !Array.isArray(after)) return null;
    const names = loreEntryNames(field, base);
    const unchanged = new Map<string, string[]>();
    base.forEach((value, index) => {
        const text = JSON.stringify(value);
        unchanged.set(text, [...(unchanged.get(text) ?? []), names[index]]);
    });
    const order = after.map((value) => unchanged.get(JSON.stringify(value))?.shift());
    const used = new Set(order.filter((name) => name !== undefined));
    const set: [string, unknown][] = [];
    after.forEach((value, index) => {
        if (order[index] !== undefined) return;
        const id = loreEntryId(field, value);
        const name = id !== undefined && !used.has(id) ? id : loreContentName(value, used);
        order[index] = name;
        used.add(name);
        set.push([name, value]);
    });
    const remove = names.filter((name) => !used.has(name));
    return {
        op: "patchLore",
        field,
        order: order as string[],
        ...(set.length ? { set: Object.fromEntries(set) } : {}),
        ...(remove.length ? { remove } : {}),
    };
}

/**
 * Sets and removes chat fields (not `id`, `message`, or the streaming flags). Values equal to the
 * current ones are skipped, so a component can commit its whole editing copy without echo. A field the
 * server defaults (`SERVER_META_DEFAULTS`) is set to its default instead of removed or set to `null`.
 * A chat that is not loaded takes changes of its list fields only (`SUMMARY_FIELD_TYPES`: its summary
 * changes and the same op is queued); any other field needs it loaded. The whole change is checked
 * before anything changes. A `hypaV3Data` that stays as held (`keepsHeldHypaV3Data`) drops out, and
 * the other fields still apply. The recovery source suppresses plugin notices and returns any
 * refused unsealed value for its caller to preserve; sealed values and unsets are never returned.
 * Ordinary writes retain their existing notices and return nothing.
 */
export function setChatMeta(
    ref: ChatRef,
    set: Partial<DeepReadonly<Chat>> | Record<string, unknown>,
    unset: readonly string[] = [],
    source: "write" | "recovery" = "write",
    expectFolderId?: string,
): unknown {
    for (const field of chatWindow(ref)?.omittedMeta ?? []) {
        if (Object.hasOwn(set, field) || unset.includes(field)) throw new Error(`Load ${field} before writing it`);
    }
    const loaded = findCharacter(ref.chaId) ? heldChat(ref) : undefined;
    let summary: ChatEntryMeta | undefined;
    if (!loaded) {
        summary =
            findCharacter(ref.chaId) && isMember(ref) ? holdingAt(ref.chaId)!.summaries[slot(ref.chatId)] : undefined;
        if (!summary) {
            throw new Error(`No chat ${ref.chatId} in character ${ref.chaId}`);
        }
        for (const [key, value] of [...Object.entries(set), ...unset.map((key) => [key, undefined] as const)]) {
            const type = SUMMARY_FIELD_TYPES[key];
            if (!Object.hasOwn(SUMMARY_FIELD_TYPES, key)) {
                throw new Error(`The chat is not loaded; setChatMeta cannot change ${key} now`);
            }
            if (value !== undefined && value !== null && typeof value !== type) {
                throw new Error(`setChatMeta needs a ${type} ${key}`);
            }
        }
    }
    const chat = (loaded ?? summary) as unknown as Record<string, unknown>;
    if (expectFolderId !== undefined && chat.folderId !== expectFolderId) return;
    const changes: Record<string, unknown> = {};
    let refusedHypaV3Data: unknown;
    const requested: Record<string, unknown> = { ...set };
    for (const key of unset) {
        if (Object.hasOwn(SERVER_META_DEFAULTS, key) && requested[key] === undefined) {
            requested[key] = null;
        }
    }
    for (const [key, entry] of Object.entries(requested)) {
        let value = entry === null && Object.hasOwn(SERVER_META_DEFAULTS, key) ? SERVER_META_DEFAULTS[key]() : entry;
        // As the server stores it: an acknowledgement does not install the server's copy.
        if (key === "loreOverrides" && Array.isArray(value)) {
            value = firstOverridePerId(value as ChatLoreOverride[]);
        }
        if (forbiddenMetaKeys.has(key)) {
            throw new Error(`setChatMeta cannot change ${key}`);
        }
        if (value === undefined) {
            continue;
        }
        // Serialized as it is (a `$state.snapshot` would drop a nested own `__proto__`).
        if (JSON.stringify(chat[key]) === JSON.stringify(value)) {
            continue;
        }
        changes[key] = clone(value);
    }
    // Equal-valued sets have already dropped out. An unset of such a mode still applies, just as
    // it does in the emitted meta op; only a retained set wins over an unset.
    const modeAfter = Object.hasOwn(changes, "memoryMode")
        ? changes.memoryMode
        : unset.includes("memoryMode")
          ? undefined
          : chat.memoryMode;
    if (Object.hasOwn(changes, "hypaV3Data")) {
        const value = changes.hypaV3Data;
        if (keepsHeldHypaV3Data(keyOf(ref.chaId, ref.chatId), value, loaded, chat.hypaV3Data, modeAfter, source)) {
            delete changes.hypaV3Data;
            if (source === "recovery" && !isSealedHypaV3Data(value)) refusedHypaV3Data = value;
        }
    }
    const removals = unset.filter((key) => {
        if (forbiddenMetaKeys.has(key)) {
            throw new Error(`setChatMeta cannot change ${key}`);
        }
        // A field the server defaults is never removed: the loop above set it to its default.
        return (
            Object.hasOwn(chat, key) &&
            !Object.hasOwn(changes, key) &&
            !Object.hasOwn(SERVER_META_DEFAULTS, key) &&
            (key !== "hypaV3Data" ||
                !keepsHeldHypaV3Data(keyOf(ref.chaId, ref.chatId), undefined, loaded, chat[key], modeAfter, source))
        );
    });
    if (Object.keys(changes).length === 0 && removals.length === 0) {
        return refusedHypaV3Data;
    }
    planChatRefusalRelease(ref);
    const lore: { op: Extract<ChatOp, { op: "patchLore" }>; before: JournalBefore }[] = [];
    for (const field of ["localLore", "loreOverrides"] as const) {
        if (!Object.hasOwn(changes, field)) continue;
        const op = lorePatch(field, chat[field], changes[field]);
        if (op) {
            lore.push({ op, before: fieldsBefore(chat, [field]) });
            journalForms.set(op, { op: "meta", set: { [field]: changes[field] } });
        }
    }
    // A compact field has its own before value. Only the remaining fields belong to the meta op.
    const fields = [...Object.keys(changes).filter((key) => !lore.some(({ op }) => op.field === key)), ...removals];
    const before = fields.length ? fieldsBefore(chat, fields) : undefined;
    for (const [key, value] of Object.entries(changes)) {
        chat[key] = clone(value);
    }
    for (const key of removals) {
        delete chat[key];
    }
    changed(keyOf(ref.chaId, ref.chatId));
    for (const entry of lore) {
        delete changes[entry.op.field];
        enqueueLocalEdit(ref, entry.op, entry.before);
    }
    if (before)
        enqueueLocalEdit(
            ref,
            { op: "meta", set: changes, unset: removals, ...(expectFolderId !== undefined ? { expectFolderId } : {}) },
            before,
        );
    return refusedHypaV3Data;
}

/**
 * Adds entries to, and removes entry ids from, a chat map field named by `CHAT_META_MERGE_KEYS`.
 * The server applies them to the map as stored
 * (`merge`, `mergeUnset`; removals first), so the entries this call does not name keep what another
 * device wrote meanwhile (a `meta` set would replace the map; a named entry is still last writer
 * wins). An id both added and removed is added. A removal is sent also
 * when the mirror lacks the entry; removals alone leave a field that is not a map as it is, and
 * entries replace such a field with a map of them, as on the server.
 */
export function mergeChatMeta(
    ref: ChatRef,
    key: string,
    entries: Record<string, unknown>,
    removals: readonly string[] = [],
    ifOocUnanswered?: string,
    source: "write" | "recovery" = "write",
    memoPins?: Record<string, boolean>,
) {
    if (chatWindow(ref)?.omittedMeta.includes(key as "memos" | "oocLog"))
        throw new Error(`Load ${key} before writing it`);
    if (!CHAT_META_MERGE_KEYS.includes(key)) {
        throw new Error(`mergeChatMeta cannot merge ${key}`);
    }
    if (memoPins) {
        if (key !== "memos" || Object.keys(entries).length || removals.length || ifOocUnanswered !== undefined)
            throw new Error("Memo flags must be a separate targeted write");
        const chat = requireChat(ref);
        planChatRefusalRelease(ref);
        for (const [id, pinned] of Object.entries(memoPins)) {
            const memo = chat.memos?.[id];
            if (!memo) continue;
            if (pinned) memo.pinned = true;
            else delete memo.pinned;
        }
        changed(keyOf(ref.chaId, ref.chatId));
        enqueueLocalEdit(ref, { op: "meta", memoPins: clone(memoPins) });
        return;
    }
    // Their JSON copy (what is sent): an entry whose value is undefined is no entry.
    const added = clone<unknown>(entries);
    if (!isPlainRecord(added) || !Array.isArray(removals)) {
        throw new Error(`mergeChatMeta needs entries and entry ids for ${key}`);
    }
    const ids = new Set<string>();
    for (let index = 0; index < removals.length; index++) {
        const id: unknown = removals[index];
        if (typeof id !== "string") {
            throw new Error(`mergeChatMeta needs entries and entry ids for ${key}`);
        }
        ids.add(id);
    }
    const removed = [...ids].filter((id) => !Object.hasOwn(added, id));
    const adding = Object.keys(added).length > 0;
    if (!adding && removed.length === 0) {
        return;
    }
    const chat = requireChat(ref) as unknown as Record<string, unknown>;
    planChatRefusalRelease(ref);
    const stored = chat[key];
    const before = fieldsBefore(chat, [key]);
    if (isPlainRecord(stored) || adding) {
        // Built from entries (never assigned by name, never through `$state.snapshot`, which drops
        // an own `__proto__`), so any entry id stays an own entry; kept values are the mirror's own.
        const dropped = new Set(removed);
        const kept = isPlainRecord(stored) ? Object.entries(stored).filter(([id]) => !dropped.has(id)) : [];
        chat[key] = Object.fromEntries([...kept, ...Object.entries(clone(added))]);
        changed(keyOf(ref.chaId, ref.chatId));
    }
    const op: Extract<ChatOp, { op: "meta" }> = { op: "meta" };
    if (ifOocUnanswered !== undefined) {
        op.ifOocUnanswered = ifOocUnanswered;
        if (source === "recovery") op.acceptMatchingOocExchange = true;
    }
    if (adding) {
        op.merge = { [key]: clone(added) };
    }
    if (removed.length > 0) {
        op.mergeUnset = { [key]: removed };
    }
    enqueueLocalEdit(ref, op, before);
}

/**
 * Adds ids to, and removes ids from, a chat list field named by `CHAT_META_LIST_KEYS`. The server
 * does the same to the list as stored (`patchIdList`), so the ids this call does not name stay as
 * another device left them, where a `meta` set would replace the list.
 */
export function patchChatList(ref: ChatRef, key: string, added: readonly string[], removed: readonly string[] = []) {
    if (!CHAT_META_LIST_KEYS.includes(key)) {
        throw new Error(`patchChatList cannot change ${key}`);
    }
    if (added.length === 0 && removed.length === 0) {
        return;
    }
    const chat = requireChat(ref) as unknown as Record<string, unknown>;
    planChatRefusalRelease(ref);
    const before = fieldsBefore(chat, [key]);
    const list = patchIdList(chat[key], added, removed);
    if (list !== undefined) {
        chat[key] = list;
        changed(keyOf(ref.chaId, ref.chatId));
    }
    const op: Extract<ChatOp, { op: "meta" }> = { op: "meta" };
    if (added.length > 0) {
        op.listAdd = { [key]: [...added] };
    }
    if (removed.length > 0) {
        op.listRemove = { [key]: [...removed] };
    }
    enqueueLocalEdit(ref, op, before);
}

/** How a result changed a list of ids, or null when ids cannot say it: a new order, or a value that is no such list. */
function changedListIds(before: unknown, after: unknown): { added: string[]; removed: string[] } | null {
    const isIds = (list: unknown): list is string[] =>
        Array.isArray(list) && list.every((id) => typeof id === "string");
    if (!isIds(before) || !isIds(after)) return null;
    const added = after.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !after.includes(id));
    return isEqual(patchIdList(before, added, removed), after) ? { added, removed } : null;
}

/** Reject a partial window. The caller handles a missing chat. */
function assertCompleteChat(ref: ChatRef) {
    const chat = heldChat(ref);
    if (chat && !isCompleteChat(chat))
        throw new Error("Load the complete chat before reading or replacing its whole state");
}

/**
 * Replace all fields and messages of a complete chat at its current server revision.
 * A running generation prevents replacement because the write covers every message.
 */
export function replaceChat(ref: ChatRef, input: DeepReadonly<Chat>) {
    assertCompleteChat(ref);
    const character = requireCharacter(ref.chaId);
    if (!heldChat(ref)) {
        throw new Error(`No chat ${ref.chatId}`);
    }
    if (isChatGenerating(ref)) {
        throw new Error("This chat is being generated; wait until it finishes");
    }
    const chat = clone<Chat>(input);
    chat.id = ref.chatId;
    prepareChatInput(chat, character);
    // A legacy memo map may stay as stored. The server checks it only on a change.
    validateChatMeta(chat, !isEqual(chat.memos, heldChat(ref)?.memos));
    chat.message ??= [];
    prepareMessages(chat.message);
    delete chat.isStreaming;
    delete chat.activeStreamingDisplayOptimizationMode;
    planChatRefusalRelease(ref);
    settleHypaV3Data(keyOf(ref.chaId, ref.chatId), chat, heldChat(ref), chat.memoryMode);
    messagePositions.drop(keyOf(ref.chaId, ref.chatId));
    const retained = new Set(chat.message.map((message) => message.chatId));
    const removesCandidates = heldChat(ref)!.message.some(
        (message) =>
            retained.has(message.chatId) &&
            (Object.hasOwn(message, "candidates") || Object.hasOwn(message, "selected")),
    );
    holdingOf(ref.chaId).chats[slot(ref.chatId)] = chat;
    changed(keyOf(ref.chaId, ref.chatId));
    const op: ChatOp = { op: "replace", chat: sendChat(chat) };
    if (removesCandidates) candidateFieldRemovals.add(op);
    enqueueLocalEdit(ref, op);
}

/**
 * What a hook started from: a detached copy of the chat, the chat's version then, and its owner's
 * lifetime (`chatOwnerToken`; a result is never applied to a chat whose character's chats were
 * replaced meanwhile, even under the same ids).
 */
export type ChatBaseline = { ref: ChatRef; chat: Chat; version: number; owner?: string };

/** Captures a detached copy of the complete held chat before editing. */
export function captureChatBaseline(ref: ChatRef): ChatBaseline {
    assertCompleteChat(ref);
    return aliasedChatBaseline(ref, projectChat(requireChat(ref)));
}

/**
 * The baseline of an already assembled read copy, with the version and owner `captureChatBaseline`
 * records, without copying the chat. The baseline aliases `copy`: the caller serializes or otherwise
 * detaches it before `copy` changes.
 */
export function aliasedChatBaseline(ref: ChatRef, copy: Chat): ChatBaseline {
    return {
        ref,
        chat: copy,
        version: versions.get(keyOf(ref.chaId, ref.chatId)) ?? 0,
        owner: lifetimeOf(ref.chaId),
    };
}

const nonMetaKeys = new Set([
    "__risuReadToken",
    "message",
    "id",
    "isStreaming",
    "activeStreamingDisplayOptimizationMode",
]);

/** Explicit opt-in: ordinary hooks keep their existing merge policy. */
export type PluginChatConflictPolicy = {
    strict: boolean;
    membershipVersion?: number;
    knownChatIds?: ReadonlySet<string>;
    onConflict?: (field: string) => void;
    onSettled?: (ref: ChatRef) => void;
};
export type ChatResult = { applied: boolean; conflicts: string[] };

/**
 * Applies what a hook changed in its copy of a chat (`result`) against the copy it started from
 * (`baseline`), onto the chat as it is now: messages the hook removed are removed, added ones are
 * inserted after their predecessor, changed message fields are sent as a field patch of the current
 * message (`patchMessage`), changed chat fields are set or removed, a changed map field
 * (`CHAT_META_MERGE_KEYS`) entry by entry (`mergeChatMeta`), a changed id list (`CHAT_META_LIST_KEYS`)
 * id by id (`patchChatList`) unless it was reordered. A map or list the hook dropped is treated as an
 * emptied one: its baseline entries are removed, while entries others added meanwhile are kept.
 * Changes made meanwhile by others are kept. When the hook reordered surviving messages, the whole
 * chat is replaced, but only if it has not changed since the baseline and no generation runs in it
 * (otherwise the order change is dropped with a warning). The locks and the message patches are
 * checked before the mirror changes. A `hypaV3Data` that stays as held (`keepsHeldHypaV3Data`) is
 * dropped from the result alone: the rest of it still applies. `preserveFields` keeps the current
 * values of the named binding, memo, or version pin fields, both in a diff and in a whole-chat replacement.
 */
export function applyChatResult(
    baseline: ChatBaseline,
    result: DeepReadonly<Chat>,
    preserveFields: readonly (keyof ChatBindingFields | "memos" | "characterVersionId")[] = [],
    policy?: PluginChatConflictPolicy,
): ChatResult {
    const conflicts: string[] = [];
    const conflict = (field: string) => {
        conflicts.push(field);
        policy?.onConflict?.(field);
    };
    const refuse = (field: string): ChatResult => {
        conflict(field);
        return { applied: false, conflicts };
    };
    const { ref } = baseline;
    if (policy?.strict && result.id !== ref.chatId) return refuse("id");
    const current = heldChat(ref);
    if (!current || chatWindow(ref)) {
        return refuse("target");
    }
    if (baseline.owner !== undefined && baseline.owner !== lifetimeOf(ref.chaId)) {
        console.warn("[Chat] A change to a chat whose character's chats were replaced meanwhile is dropped");
        return refuse("target");
    }
    const baseMessages = new Map(baseline.chat.message.map((message) => [message.chatId!, message]));
    const { message: rows, ...metadata } = result;
    if (rows != null && !Array.isArray(rows)) throw new Error("chat.message must be an array");
    // Compare rows before copying them. Only the top level of an unchanged row can be touched by
    // id and translation repairs. Changed and inserted rows still need independent JSON copies.
    const changedRows: Message[] = [];
    const next: Chat = {
        ...clone<Omit<Chat, "message">>(metadata),
        message: Array.from(rows ?? [], (row) => {
            const before = baseMessages.get(row?.chatId!);
            if (!before) return clone<Message>(row);
            const original = JSON.stringify(before);
            const text = JSON.stringify(row);
            const copy: Message = original === text ? { ...before } : JSON.parse(text);
            const normalized = dropInvalidTranslation(copy) ? JSON.stringify(copy) : text;
            if (original !== normalized) changedRows.push(copy);
            return copy;
        }),
    };
    delete (next as Chat & { __risuReadToken?: string }).__risuReadToken;
    // A result without the character-derived defaults gets them (it never unsets them).
    prepareChatInput(next, requireCharacter(ref.chaId));
    const currentMessages = new Map(current.message.map((message) => [message.chatId!, message]));
    const currentIds = new Set(currentMessages.keys());
    prepareMessages(next.message, undefined, baseMessages);
    for (const message of next.message) {
        // A new message may not reuse an id the chat already has.
        if (!baseMessages.has(message.chatId!) && currentIds.has(message.chatId!)) {
            message.chatId = uuidv4();
        }
    }
    const resultIds = new Set(next.message.map((message) => message.chatId!));
    const removed = baseline.chat.message
        .map((message) => message.chatId!)
        .filter((id) => !resultIds.has(id) && currentIds.has(id))
        .filter((id) => {
            if (!policy?.strict || isEqual(currentMessages.get(id), baseMessages.get(id))) return true;
            conflict(`message.${id}.remove`);
            return false;
        });
    // A duplicate id repaired above makes that row an insertion.
    const changedMessages = changedRows.filter((message) => baseMessages.has(message.chatId!));
    const survivorsBefore = baseline.chat.message.map((message) => message.chatId!).filter((id) => resultIds.has(id));
    const survivorsAfter = next.message.map((message) => message.chatId!).filter((id) => baseMessages.has(id));
    const reordered = survivorsBefore.some((id, index) => survivorsAfter[index] !== id);
    assertUnlocked(ref, [...removed, ...changedMessages.map((message) => message.chatId!)]);
    // Each changed message the chat still has, as a patch of the fields the hook changed (prepared
    // before anything changes: an invalid field change refuses the whole result).
    const patches: { id: string; patch: MessagePatch }[] = [];
    for (const message of changedMessages) {
        const id = message.chatId!;
        if (!currentIds.has(id)) {
            if (policy?.strict) conflict(`message.${id}.deleted`);
            continue;
        }
        const beforeFields = baseMessages.get(id)! as unknown as Record<string, unknown>;
        const afterFields = message as unknown as Record<string, unknown>;
        const set: [string, unknown][] = [];
        const unset: string[] = [];
        for (const key of new Set([...Object.keys(beforeFields), ...Object.keys(afterFields)])) {
            if (key === "chatId" || JSON.stringify(beforeFields[key]) === JSON.stringify(afterFields[key])) {
                continue;
            }
            const currentValue = (currentMessages.get(id)! as unknown as Record<string, unknown>)[key];
            if (
                policy?.strict &&
                !isEqual(currentValue, beforeFields[key]) &&
                !isEqual(currentValue, afterFields[key])
            ) {
                conflict(`message.${id}.${key}`);
                continue;
            }
            if (Object.hasOwn(afterFields, key)) {
                set.push([key, afterFields[key]]);
            } else {
                unset.push(key);
            }
        }
        const patch = prepareMessagePatch(Object.fromEntries(set), unset);
        if (patch) {
            const updated = { ...currentMessages.get(id), ...patch.set };
            for (const key of patch.unset) delete updated[key];
            validateMessageInput(updated);
            patches.push({ id, patch });
        }
    }

    const replaces =
        reordered &&
        conflicts.length === 0 &&
        baseline.version === (versions.get(keyOf(ref.chaId, ref.chatId)) ?? 0) &&
        !isChatGenerating(ref);
    const modeAfter =
        replaces || JSON.stringify(next.memoryMode) !== JSON.stringify(baseline.chat.memoryMode)
            ? next.memoryMode
            : current.memoryMode;
    // A field refusal is worth a notice only if the rest of the write passes validation.
    let refusedProjection: string | undefined;
    const heldHypaV3Data = settleHypaV3Data(
        keyOf(ref.chaId, ref.chatId),
        next,
        current,
        modeAfter,
        baseline.chat,
        (key) => {
            refusedProjection = key;
        },
    );

    if (reordered) {
        if (replaces) {
            // A whole-chat replacement bypasses the metadata diff below.
            for (const key of preserveFields) {
                if (Object.hasOwn(current, key)) {
                    Object.assign(next, { [key]: current[key] });
                } else {
                    delete next[key];
                }
            }
            replaceChat(ref, next);
            if (refusedProjection) noticeRefusedProjection(refusedProjection);
            return { applied: true, conflicts };
        }
        if (policy?.strict) conflict("message.order");
        console.warn(
            "[Chat] A script reordered messages of a chat that changed meanwhile; the order change is dropped",
        );
    }

    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    const merges: { key: string; entries: Record<string, unknown>; removals: string[] }[] = [];
    const lists: { key: string; added: string[]; removed: string[] }[] = [];
    const baseFields = baseline.chat as unknown as Record<string, unknown>;
    const nextFields = next as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(baseFields), ...Object.keys(nextFields)])) {
        if (
            nonMetaKeys.has(key) ||
            preserveFields.some((field) => field === key) ||
            (key === "hypaV3Data" && heldHypaV3Data) ||
            JSON.stringify(baseFields[key]) === JSON.stringify(nextFields[key])
        ) {
            continue;
        }
        const before = baseFields[key];
        const after = nextFields[key];
        if (
            CHAT_META_MERGE_KEYS.includes(key) &&
            (before === undefined || isPlainRecord(before)) &&
            (isPlainRecord(after) || (after === undefined && isPlainRecord(before))) &&
            // An empty map of own OOC toggles is not a missing one, which leaves the preset's in force.
            (key !== "oocToggles" || (isPlainRecord(before) && isPlainRecord(after)))
        ) {
            // A map field (chat variables, toggles, tool calls) changed entry by entry: only the
            // entries the hook changed or removed are sent, so entries another writer changed
            // meanwhile are kept. A map the baseline lacked counts as an empty one.
            const was: Record<string, unknown> = isPlainRecord(before) ? before : {};
            const copy = isPlainRecord(after) ? after : {};
            const currentMap = (current as unknown as Record<string, unknown>)[key];
            const now = isPlainRecord(currentMap) ? currentMap : {};
            const allowed = (id: string, intended: unknown) => {
                if (!policy?.strict || isEqual(now[id], was[id]) || isEqual(now[id], intended)) return true;
                conflict(`${key}.${id}`);
                return false;
            };
            merges.push({
                key,
                entries: Object.fromEntries(
                    Object.entries(copy).filter(
                        ([id, value]) =>
                            (!Object.hasOwn(was, id) || JSON.stringify(was[id]) !== JSON.stringify(value)) &&
                            allowed(id, value),
                    ),
                ),
                removals: Object.keys(was).filter((id) => !Object.hasOwn(copy, id) && allowed(id, undefined)),
            });
            continue;
        }
        const now = (current as unknown as Record<string, unknown>)[key];
        if (policy?.strict && !isEqual(now, before) && !isEqual(now, after)) {
            conflict(key);
            continue;
        }
        const ids = CHAT_META_LIST_KEYS.includes(key) ? changedListIds(before ?? [], after ?? []) : null;
        if (ids) {
            lists.push({ key, ...ids });
        } else if (Object.hasOwn(nextFields, key) && after !== undefined) {
            set[key] = after;
        } else if (key === "loreOverrides") {
            // Removes the switches held here one by one: an unset would drop those saved elsewhere too.
            set[key] = [];
        } else {
            unset.push(key);
        }
    }
    // Validate the intended fields after conflict resolution and before changing any messages.
    // The resulting map matters for the OOC limit and for changes to legacy memo maps.
    const fields = { ...set };
    for (const { key, entries, removals } of merges) {
        if (key === "oocLog" || key === "memos") {
            if (!removals.length && !Object.keys(entries).length) continue;
            const map = { ...current[key], ...entries };
            for (const id of removals) delete map[id];
            fields[key] = map;
        } else {
            fields[key] = entries;
        }
    }
    validateChatMeta(fields);
    if (removed.length > 0) {
        // One op for all of them (checked per message above), so removing several keeps needing
        // the current revision.
        applyRemoval(ref, current, removed);
        for (const id of removed) currentIds.delete(id);
    }
    for (const { id, patch } of patches) {
        const index = indexOfMessage(ref, current, id);
        if (index !== -1) {
            applyMessagePatch(ref, current, index, id, patch);
        }
    }
    let previous: string | null = null;
    for (const message of next.message) {
        const id = message.chatId!;
        if (!baseMessages.has(id)) {
            const anchor: MessageAnchor =
                previous === null ? { start: true } : currentIds.has(previous) ? { after: previous } : { end: true };
            for (const added of appendMessage(ref, message, { anchor })) currentIds.add(added);
        }
        if (currentIds.has(id)) {
            previous = id;
        }
    }

    if (Object.keys(set).length > 0 || unset.length > 0) {
        setChatMeta(ref, set, unset);
    }
    for (const { key, entries, removals } of merges) {
        mergeChatMeta(ref, key, entries, removals);
    }
    for (const { key, added, removed } of lists) {
        patchChatList(ref, key, added, removed);
    }
    if (refusedProjection) noticeRefusedProjection(refusedProjection);
    return { applied: true, conflicts };
}

/**
 * Applies a whole character's chats handed back by a plugin: chats matched by id are diffed against
 * a supplied read baseline, else the current mirror; new ones are created, and supplied active members exchange slots in the incoming order. Changes to a
 * message being generated are skipped with a warning. Without a read baseline, omitted memory
 * preferences are kept even when a reorder replaces the whole chat. `preserveFields` keeps the named
 * binding, memo, or version pin fields on existing chats and strips them from new chats.
 */
export function reconcileCharacterChats(
    chaId: string,
    incoming: readonly DeepReadonly<Chat>[],
    chatPage?: number,
    takeBaseline?: (ref: ChatRef) => ChatBaseline | undefined,
    preserveFields: readonly (keyof ChatBindingFields | "memos" | "characterVersionId")[] = [],
    policy?: PluginChatConflictPolicy,
) {
    const character = findCharacter(chaId);
    if (!character || !Array.isArray(incoming)) {
        return;
    }
    if (!chatsLoaded(chaId)) {
        // The caller pins and loads them first (`loadChats`); a chat diffed against a summary would be lost.
        throw new Error(`The chats of ${chaId} are not loaded`);
    }
    const chats = clone<Chat[]>(incoming).filter((chat) => chat && typeof chat === "object");
    const seen = new Set<string>();
    for (const chat of chats) {
        if (!isValidResourceId(chat.id) || seen.has(chat.id)) {
            chat.id = uuidv4();
        }
        seen.add(chat.id);
    }
    const canReorder = !policy?.strict || policy.membershipVersion === chatMembershipVersion(chaId);
    for (const chat of chats) {
        delete (chat as Chat & { __risuReadToken?: string }).__risuReadToken;
        const ref = { chaId, chatId: chat.id! };
        if (isMember(ref)) {
            if (!isActiveChat(ref)) {
                policy?.onConflict?.(`chat.${chat.id}.inactive`);
                continue;
            }
            try {
                const retained = takeBaseline?.(ref);
                if (!retained && policy?.strict) {
                    policy.onConflict?.(`chat.${chat.id}.baseline`);
                    continue;
                }
                const baseline = retained ?? captureChatBaseline(ref);
                if (!retained) {
                    // A plugin without its read baseline cannot remove memory choices it never held.
                    for (const key of ["memoryEnabled", "memoryMode", "memoryPresetId", "memoryProfileId"] as const) {
                        if (!Object.hasOwn(chat, key) && Object.hasOwn(baseline.chat, key)) {
                            Object.assign(chat, { [key]: baseline.chat[key] });
                        }
                    }
                }
                const result = applyChatResult(
                    baseline,
                    chat,
                    preserveFields,
                    policy ? { ...policy, strict: policy.strict || !!retained } : undefined,
                );
                if (result.applied && result.conflicts.length === 0) policy?.onSettled?.(ref);
            } catch (error) {
                policy?.onConflict?.(`chat.${chat.id}.refused`);
                console.warn(
                    "[Chat] Skipped a plugin change to a chat (a message being generated, or a refused field)",
                    error,
                );
            }
        } else {
            if (policy?.knownChatIds?.has(chat.id!) || takeBaseline?.(ref)) {
                policy?.onConflict?.(`chat.${chat.id}.deleted`);
                continue;
            }
            for (const key of preserveFields) delete chat[key];
            createChat(chaId, chat);
            policy?.onSettled?.(ref);
        }
    }
    const selectedId = typeof chatPage === "number" ? chats[chatPage]?.id : undefined;
    if (canReorder) {
        reorderActiveChats(
            chaId,
            chats.map((chat) => chat.id!),
        );
    } else {
        const supplied = new Set(chats.map((chat) => chat.id!));
        const currentOrder = activeChatList(chaId)
            .map((chat) => chat.id)
            .filter((id) => supplied.has(id));
        const currentIds = new Set(currentOrder);
        const desired = chats.map((chat) => chat.id!).filter((id) => currentIds.has(id));
        if (!isEqual(currentOrder, desired)) policy?.onConflict?.("chats.order");
    }
    if (selectedId !== undefined) selectChat(chaId, selectedId);
}

// ---------------------------------------------------------------------------------------------
// Boot

/**
 * Puts a recovered resend's fields, map entries and lore entries in `chat`, its chat's fields as stored at `revision`.
 * An edit writes such a value whole, so one made on the older value would replace the recovered one. Only the revision
 * the resend was made on fits: on another one, a different writer may have changed the same value.
 */
function showRecoveredFields(key: string, chat: Record<string, unknown>, revision: string | undefined) {
    const resend = inflight.get(key) ?? pending.get(key)?.resend;
    if (resend?.recoveredAt === undefined || resend.baseRevision !== revision) return;
    for (const op of resend.ops) {
        if (op.op === "patchLore") {
            const { field, order, set = {} } = op;
            const stored: unknown[] = Array.isArray(chat[field]) ? chat[field] : [];
            const entries = new Map(loreEntryNames(field, stored).map((name, index) => [name, stored[index]]));
            const list = order.map((name) => (Object.hasOwn(set, name) ? set[name] : entries.get(name)));
            // The server refuses a list that names an entry it does not hold.
            if (!list.includes(undefined)) chat[field] = clone(list);
        } else if (op.op === "meta") {
            for (const field of op.unset ?? []) if (!isProjection(field, chat[field])) delete chat[field];
            for (const [field, value] of Object.entries(op.set ?? {}))
                if (!isProjection(field, chat[field])) chat[field] = clone(value);
            for (const field of Object.keys({ ...op.mergeUnset, ...op.merge })) {
                const stored = chat[field];
                const added = op.merge?.[field];
                if (!isPlainRecord(stored) && !added) continue;
                const dropped = new Set(op.mergeUnset?.[field]);
                const kept = isPlainRecord(stored) ? Object.entries(stored).filter(([id]) => !dropped.has(id)) : [];
                chat[field] = Object.fromEntries([...kept, ...Object.entries(clone(added ?? {}))]);
            }
        }
    }
}

/**
 * Installs classified boot intent under its original identity. Of a resend a held chat or the chat list shows the
 * fields at once, and a chat loaded before its acknowledgement with that read (`showRecoveredFields`). Its message
 * edits appear with the read after the acknowledgement.
 * Even pending batches may already have reached the server, so they become isolated in-doubt
 * resends with their original id/base and retry identity. src/ts/storage/journalRecovery.ts drafts
 * dependent pending work first. Creates install their original snapshot/id; deletes remove the
 * mirror only after the caller's whole read checked generation locks, and still require another chat.
 * Such a delete is a legacy batch hard delete: the server answers it from a remembered result and
 * otherwise refuses it `useTrash`, since user trash goes through `/api/chat-trash` (`chatTrash.ts`).
 * `befores` stay with a resend's ops, which can still end as a recovery draft.
 */
export function installRecoveredChat(
    ref: ChatRef,
    intent: { groupId: string; snapshot: Chat } | Pick<Resend, "groupId" | "ops" | "baseRevision">,
    createdAt: number,
    befores: JournalBefores = [],
) {
    requireCharacter(ref.chaId);
    const key = keyOf(ref.chaId, ref.chatId);
    if (pending.has(key) || inflight.has(key) || quarantined.has(key)) {
        throw new Error("Chat recovery requires a chat without local work");
    }
    const create = "snapshot" in intent;
    const deleting = !create && intent.ops.some((op) => op.op === "delete");
    if (create) {
        if (isMember(ref) || chatRevisions.has(key) || intent.snapshot.id !== ref.chatId) {
            throw new Error("Recovered create requires its original absent chat id");
        }
    } else if (!isMember(ref) || !chatRevisions.has(key)) {
        throw new Error("Recovered resend requires an existing chat");
    }
    if (deleting && (memberIds(ref.chaId).length <= 1 || isChatGenerating(ref))) {
        throw new Error("Recovered delete requires another chat and no generation");
    }
    const copy = clone<typeof intent>(intent);
    const seq = nextSeq();
    if ("ops" in copy)
        befores.forEach((before, index) => {
            if (before) beforeValues.set(copy.ops[index], clone<JournalBefore>(before));
        });
    if ("snapshot" in copy) {
        settleHypaV3Data(key, copy.snapshot, undefined, copy.snapshot.memoryMode);
        insertChat(ref.chaId, memberIds(ref.chaId).length, copy.snapshot);
        changed(key);
    } else if (deleting) {
        removeChat(ref.chaId, ref.chatId);
        notifyRemoval(ref);
        changed(key);
    }
    pending.set(key, {
        characterId: ref.chaId,
        chatId: ref.chatId,
        create,
        groupId: create ? intent.groupId : uuidv4(),
        ops: [],
        seq,
        ...("snapshot" in copy
            ? { resend: null, recoveredAt: createdAt }
            : { resend: { ...copy, seq, inDoubt: true, recoveredAt: createdAt } }),
    });
    if (!create && !deleting) {
        // The list shows an unloaded chat's fields from its summary.
        const { chats, summaries } = holdingOf(ref.chaId);
        const id = slot(ref.chatId);
        const fields = (chats[id] ?? { ...summaries[id] }) as unknown as Record<string, unknown>;
        showRecoveredFields(key, fields, chatRevisions.get(key));
        if (!chats[id]) summaries[id] = metaOf(fields);
        changed(key);
    }
    syncSelection(ref.chaId);
    notifyWork();
}

/** Queues the classified vector even when recovery's membership changes already put it in order. */
export function installRecoveredOrder(chaId: string, ids: readonly string[]) {
    reorderChats(chaId, ids);
    pendingOrders.set(chaId, nextSeq());
    notifyWork();
}

/** Records what the server holds (boot read: chats or their summaries), before anything queues work. */
export function seedChats(
    chats: readonly { characterId: string; id: string; revision: string }[],
    orders: readonly ChatOrderRecord[],
) {
    storedGenerationText.clear();
    clearChatRevisions();
    ackedRevisions.clear();
    absentChats.clear();
    parkedResends.clear();
    orderRevisions.clear();
    lostOrderAttempts.clear();
    staleChats.clear();
    noticedChats.clear();
    idleReadStamps.clear();
    for (const chat of chats) {
        setChatRevision(keyOf(chat.characterId, chat.id), chat.revision);
    }
    for (const order of orders) {
        orderRevisions.set(order.characterId, order.revision);
    }
}

/**
 * A character's chats in their server order: the order's ids that name a chat, then the chats the
 * order misses (each reported). The boot assembly's rule, also for detached reads.
 */
export function orderChats(chaId: string, chats: readonly ChatRecord[], ids: readonly string[]): ChatRecord[] {
    return orderRecords(chaId, chats, ids);
}

/** `orderChats` over any records with an id (full chats or summaries). */
function orderRecords<T extends { id: string }>(chaId: string, records: readonly T[], ids: readonly string[]): T[] {
    const available = new Map(records.map((record) => [record.id, record]));
    const ordered: T[] = [];
    for (const id of ids) {
        const record = available.get(id);
        if (record) {
            ordered.push(record);
            available.delete(id);
        } else {
            console.error(`[Chat] The chat order of ${chaId} names a missing chat ${id}`);
        }
    }
    for (const record of available.values()) {
        console.error(`[Chat] Chat ${record.id} of ${chaId} is missing from its chat order`);
        ordered.push(record);
    }
    return ordered;
}

/** A chat of a server read: a whole chat (`ChatRecord`) or its summary (`ChatSummary`). */
type ListedChat = ChatRecord | ChatSummary;

function listedData(record: ListedChat): Chat | undefined {
    return "data" in record && record.data ? record.data : undefined;
}

/** A listed chat's list fields (from the chat, or the summary's own fields). */
function listedMeta(record: ListedChat): ChatEntryMeta {
    return metaOf(listedData(record) ?? (record as ChatSummary));
}

/**
 * Holds every character's chats in their server order (the boot read), replacing whatever was held:
 * `characters` are the characters the boot read returned (only their `chaId` is read; chats of
 * other characters are not held). A summary is held as an unloaded chat (the boot reads summaries);
 * a whole chat is held loaded.
 */
export function assembleChats(
    characters: readonly ({ chaId: string } | null | undefined)[],
    chats: readonly ListedChat[],
    orders: readonly ChatOrderRecord[],
) {
    storedGenerationText.clear();
    deletedRevisions.clear();
    trashRevisions.clear();
    for (const key of Object.keys(trashMarks)) delete trashMarks[key];
    unknownTrashMarks.clear();
    const byCharacter = new Map<string, ListedChat[]>();
    for (const record of chats) {
        let list = byCharacter.get(record.characterId);
        if (!list) {
            list = [];
            byCharacter.set(record.characterId, list);
        }
        list.push(record);
    }
    const orderOf = new Map(orders.map((order) => [order.characterId, order.ids]));
    for (const key of Object.keys(held)) {
        delete held[key];
        bumpChatMembership(key.slice(1));
    }
    messagePositions.clear();
    loadedKeys.clear();
    pins.clear();
    lastUse.clear();
    loading.clear();
    selectedLoad.key = "";
    selectedLoad.token = 0;
    assemblyEpoch += 1;
    for (const character of characters) {
        if (!character) {
            continue;
        }
        const chaId = character.chaId;
        setChatList(
            chaId,
            orderRecords(chaId, byCharacter.get(chaId) ?? [], orderOf.get(chaId) ?? []).map((record) => {
                trashRevisions.set(keyOf(chaId, record.id), record.revision);
                if (record.trashedAt != null) trashMarks[keyOf(chaId, record.id)] = record.trashedAt;
                const data = listedData(record);
                return data ? { id: record.id, chat: data } : { id: record.id, meta: listedMeta(record) };
            }),
        );
    }
    mutationToken += 1;
}

/** Selects each character's remembered chat after boot (and gives chatless characters a chat). */
export function initializeChats() {
    windowVersions.clear();
    loadSelectionPreference();
    for (const character of characterData()) {
        if (!character) {
            continue;
        }
        const chaId = character.chaId as string;
        ensureChat(chaId);
        syncSelection(chaId);
    }
}

// ---------------------------------------------------------------------------------------------
// Save loop

/** Membership writes wait while a conflict read can still recognize a lost order's vector. */
function waitsForLostOrderRead(entry: Pending): boolean {
    if (!recoveringOrders.has(entry.characterId) || !lostOrderAttempts.has(entry.characterId)) return false;
    const ops = entry.resend?.ops ?? entry.ops;
    return (!entry.resend && entry.create) || ops.some((op) => op.op === "create" || op.op === "delete");
}

/** Whether any chat group or reorder outside quarantine still has an unanswered earlier attempt. */
export function hasChatWorkInDoubt(): boolean {
    for (const [key, entry] of pending) {
        if (entry.resend?.inDoubt && !quarantined.has(key)) return true;
    }
    for (const [key, group] of inflight) {
        if (group.inDoubt && !quarantined.has(key)) return true;
    }
    for (const groups of parkedResends.values()) {
        for (const [key, { resend }] of groups) {
            if (resend.inDoubt && !quarantined.has(key)) return true;
        }
    }
    for (const [chaId, attempts] of lostOrderAttempts) {
        const refused = quarantinedOrders.get(chaId);
        // Match the current refusal without pruning it or the lost vectors used by conflict reads.
        if (attempts.length > 0 && (!refused || refused.ids !== sendableOrderText(chaId))) return true;
    }
    return false;
}

/** Unsaved user work, including requests in flight. */
export function hasUnsavedChatWork(canSaveCharacter: (id: string) => boolean = () => true): boolean {
    for (const key of new Set([...pending.keys(), ...inflight.keys()])) {
        if (!quarantined.has(key) && canSaveCharacter(key.split("\u0000")[0])) {
            return true;
        }
    }
    return [...pendingOrders.keys(), ...inflightOrders.keys(), ...recoveringOrders.keys()].some(
        (id) => canSaveCharacter(id) && !isOrderQuarantined(id),
    );
}

function isOrderQuarantined(chaId: string): boolean {
    const refused = quarantinedOrders.get(chaId);
    if (refused === undefined) {
        return false;
    }
    // The ids `takeChatWork` would send now (before this batch's creates).
    if (sendableOrderText(chaId) === refused.ids) {
        return true;
    }
    clearOrderRefusal(chaId);
    return false;
}

function sendableOrderText(chaId: string): string {
    return JSON.stringify(memberIds(chaId).filter((id) => serverHolds(keyOf(chaId, id))));
}

export function quarantineChatOrder(order: SentChatOrder, reason = language.chatOrderRefused) {
    inflightOrders.delete(order.characterId);
    quarantinedOrders.set(order.characterId, { ids: JSON.stringify(order.ids), reason });
    notifyRefusals();
    if (!pendingOrders.has(order.characterId)) {
        pendingOrders.set(order.characterId, order.seq);
    }
    if (!orderAlerts.has(order.characterId)) {
        orderAlerts.add(order.characterId);
        alertError(`${language.chatOrderRefused}\n${reason}`);
    }
}

export type RefusedChatItem =
    | { kind: "chat"; key: string; reason: string; chaId: string; chatId: string }
    | { kind: "order"; key: string; reason: string; chaId: string };

/** Reactive, read-only refusal inventory. A refused delete still owns intent without a local chat. */
export function refusedChatItems(): RefusedChatItem[] {
    void refusalVersion;
    const items: RefusedChatItem[] = [];
    for (const [key, refused] of quarantined) {
        const [chaId, chatId] = key.split("\u0000");
        if (findCharacter(chaId) && (isMember({ chaId, chatId }) || refused.delete)) {
            items.push({ kind: "chat", key: `chats\u0000${key}`, reason: refused.reason, chaId, chatId });
        }
    }
    for (const [chaId, refused] of quarantinedOrders) {
        if (findCharacter(chaId) && sendableOrderText(chaId) === refused.ids) {
            items.push({ kind: "order", key: `chatOrder\u0000${chaId}`, reason: refused.reason, chaId });
        }
    }
    return items;
}

/** Refused local intent protects page close, but is not runnable save work. */
export function hasRefusedChatWork(): boolean {
    return refusedChatItems().length > 0;
}

/**
 * Plans release without changing the mirror, queue, sequence, or refusal identity. Writers call this
 * before their first mirror mutation; release checks again for Retry. An intended create counts as a
 * member already, so a refused deletion cannot select its gone-chat branch before insertion.
 * Snapshots are built only after the edit: enqueueLocalEdit omits an edit already in that snapshot.
 */
function planChatRefusalRelease(ref: ChatRef, creating?: Chat) {
    const key = keyOf(ref.chaId, ref.chatId);
    const refused = quarantined.get(key);
    if (!refused) return;
    const chat = creating ?? heldChat(ref);
    const mode =
        refused.recovered && chatRevisions.has(key)
            ? "recovered"
            : refused.delete && !creating && !isMember(ref)
              ? "delete"
              : chat && isCompleteChat(chat) && !refused.recovered
                ? "snapshot"
                : "ops";
    const rewritesLocked = (op: ChatOp): boolean => {
        switch (op.op) {
            case "create":
            case "replace":
            case "delete":
                return isChatGenerating(ref);
            case "remove":
                return op.ids.some((id) => isMessageLocked(ref, id));
            case "setMessage":
                return isMessageLocked(ref, op.message.chatId);
            case "selectCandidate":
                return isMessageLocked(ref, op.messageId);
            case "setText":
            case "patchText":
            case "patchMessage":
            case "setTranslation":
            case "begin":
                return isMessageLocked(ref, op.id);
            default:
                return false;
        }
    };
    if (((mode === "snapshot" || mode === "delete") && isChatGenerating(ref)) || refused.ops.some(rewritesLocked))
        throw new Error(language.chatGenerating);
    return { key, refused, chat, mode };
}

/**
 * Releases only at an explicit edit/retry. Complete local mirrors may send a snapshot on their held
 * revision; partial/unloaded chats and recovered refusals replay retained intent and its sidecars.
 * Recovered creates on an existing revision replace from their own payload, never the held window.
 */
function releaseChatRefusal(ref: ChatRef): "snapshot" | "ops" | false {
    const plan = planChatRefusalRelease(ref);
    if (!plan) return false;
    const { key, refused, chat, mode } = plan;
    const entry = pendingFor(ref, true);
    const seq = nextSeq();
    let snapshotRetry = mode === "snapshot";
    if (mode === "recovered") {
        entry.create = false;
        entry.resend = null;
        entry.ops = [
            ...refused.ops.map((op): ChatOp =>
                op.op === "create" ? copyOpBefore(op, { op: "replace", chat: withoutProjection(op.chat) }) : op,
            ),
            ...entry.ops,
        ];
        entry.seq = seq;
        staleChats.add(key);
    } else if (mode === "delete") {
        if (refused.create) {
            pending.delete(key);
            settleKey(key, seq);
        } else {
            entry.create = false;
            entry.resend = null;
            entry.ops = [{ op: "delete" }];
            entry.seq = seq;
        }
    } else {
        entry.create = refused.create;
        entry.resend = null;
        const replacement: ChatOp | undefined =
            snapshotRetry && !refused.create ? { op: "replace", chat: sendChat(chat!) } : undefined;
        const compact =
            !refused.create &&
            !refused.delete &&
            refused.ops.length > 0 &&
            refused.ops.every((op) => op.op !== "create" && op.op !== "replace" && op.op !== "delete");
        // Leave room for the mutation envelope, versions and retry identity. Retain the original
        // by-id ops if a full snapshot cannot fit; enqueueLocalEdit must still append the new edit.
        if (
            replacement &&
            compact &&
            journalValueSize({
                ops: [{ op: replacement }],
                baseRevision: chatRevisions.get(key) ?? null,
                groupId: entry.groupId,
            }) >
                MAX_JOURNAL_ENTRY_BYTES - 64 * 1024
        )
            snapshotRetry = false;
        entry.ops = snapshotRetry ? (replacement ? [replacement] : []) : [...refused.ops, ...entry.ops];
        entry.seq = seq;
    }
    clearChatRefusal(key);
    dirtyChatJournal(key, "pending");
    dirtyChatJournal(key, "resend");
    return snapshotRetry ? "snapshot" : "ops";
}

/** Detached retained intent for Export when the mirror cannot represent the refused chat. */
export function refusedChatOperations(ref: ChatRef) {
    void refusalVersion;
    const key = keyOf(ref.chaId, ref.chatId);
    const refusal = quarantined.get(key);
    const chat = heldChat(ref);
    const window = chatWindow(ref);
    if (!refusal || (chat && isCompleteChat(chat) && !refusal.recovered)) return;
    return clone({
        format: "retained-chat-operations",
        completeChatSnapshot: false,
        chaId: ref.chaId,
        chatId: ref.chatId,
        baseRevision: chatRevisions.get(key) ?? null,
        window: window ?? null,
        ...chatJournal.project({ scope: "chat", target: key }),
        // The journal's single resend layer can omit compact attempts or prefer an in-flight one.
        resends: retainedChatGroups(key).map(resendLayer),
    });
}

/** Explicit retry of one chat or order from the refusal inventory. */
export function retryRefusedChat(key: string): boolean {
    const item = refusedChatItems().find((item) => item.key === key);
    if (!item) return false;
    if (item.kind === "chat") {
        releaseChatRefusal(item);
    } else {
        pendingOrders.set(item.chaId, nextSeq());
        clearOrderRefusal(item.chaId);
    }
    notifyWork();
    return true;
}

/**
 * Applies a server copy only while this exact refusal and owner still survive the read. A refused
 * chat the server never held has no copy to take: it leaves the list (`discardUncommitted`).
 */
export async function discardRefusedChat(key: string, canApply: () => boolean): Promise<boolean> {
    const item = refusedChatItems().find((item) => item.key === key);
    if (!item) return false;
    const owner = chatOwnerToken(item.chaId);
    if (item.kind === "chat") {
        const chatKey = keyOf(item.chaId, item.chatId);
        const refused = quarantined.get(chatKey);
        const readStamp = issueChatReadStamp();
        const read = await deadlineChatRead((signal) =>
            readRefs([], { chats: [{ characterId: item.chaId, id: item.chatId }], signal }),
        );
        if (!canApply() || chatOwnerToken(item.chaId) !== owner || quarantined.get(chatKey) !== refused) return false;
        const server = read.chats?.find((chat) => chat.characterId === item.chaId && chat.id === item.chatId);
        if (!server) return false;
        acceptRemoteChat({ ...server, readStamp } as RemoteChat, 0, { capture: false, discardUncommitted: true });
        clearChatRefusal(chatKey);
    } else {
        const refused = quarantinedOrders.get(item.chaId);
        const seq = pendingOrders.get(item.chaId);
        const read = await deadlineChatRead((signal) => readRefs([], { chatSummaryCollections: [item.chaId], signal }));
        if (
            !canApply() ||
            chatOwnerToken(item.chaId) !== owner ||
            quarantinedOrders.get(item.chaId) !== refused ||
            pendingOrders.get(item.chaId) !== seq ||
            sendableOrderText(item.chaId) !== refused?.ids
        )
            return false;
        const collection = read.chatSummaryCollections?.find((collection) => collection.characterId === item.chaId);
        if (!collection || !chatCollectionIsCurrent(collection)) return false;
        acceptRemoteCollection(collection, { captureOrder: false });
        clearOrderRefusal(item.chaId);
    }
    notifyWork();
    return true;
}

/**
 * Prepares the chats a new character brings (an import, a plugin, a creation), in place: one chat
 * when it has none, valid and unique chat ids, message ids, and the character's chat defaults.
 */
function prepareCharacterChats(chats: Chat[], character: { firstMsgIndex?: unknown }): Chat[] {
    if (chats.length === 0) {
        chats.push({ id: uuidv4(), message: [], note: "", name: "Chat 1", localLore: [] });
    }
    const ids = new Set<string>();
    for (const chat of chats) {
        prepareChatInput(chat, character);
        validateChatMeta(chat);
        if (!isValidResourceId(chat.id) || ids.has(chat.id)) {
            chat.id = uuidv4();
        }
        ids.add(chat.id);
        chat.message ??= [];
        prepareMessages(chat.message);
        delete chat.isStreaming;
        delete chat.activeStreamingDisplayOptimizationMode;
    }
    return chats;
}

/**
 * Holds the chats of a character that is about to enter the character list (`characterStore`'s
 * add and replace), prepared (`prepareCharacterChats`), replacing anything held under `chaId`.
 * A new character's caller queues its creates with `adoptCharacter` after insertion. A reused
 * character id reconciles the chats the server holds or may receive from earlier work: its character record
 * stays an update, so the save loop will not adopt its replacement chats. The revisions stay held
 * until the server acknowledges the old character's deletion (`ackCharacterDelete`), so a re-add
 * after a deletion that failed or was refused reconciles the same way. Unsent work is superseded,
 * but an unacknowledged create keeps its payload for replay before the replacement or deletion, also
 * one the deletion's collection settled (`parkedResends`, restored here first). A reused id whose old
 * delete is in flight is created after that delete settles.
 * The caller has finished every check that can refuse the character first, and drops the held chats
 * (`forgetCharacterChats`) if insertion throws; the save loop then forgets the absent owner's work.
 *
 * A replacement based on a revision another tab changed follows the usual conflict reload, which
 * discards that chat's replacement with a notice. A chat another tab created that this client never
 * saw, and every omitted chat the server kept, rejoin the list through a collection refresh.
 */
export function installCharacterChats(chaId: string, chats: Chat[], character: { firstMsgIndex?: unknown }) {
    const prepared = prepareCharacterChats(chats, character);
    const prefix = `${chaId}\u0000`;
    restoreParkedResends(chaId);
    const known = new Set(
        [
            ...chatRevisions.keys(),
            ...quarantined.keys(),
            ...inflight.keys(),
            ...[...pending].filter(([, entry]) => entry.create || entry.resend).map(([key]) => key),
        ].filter((key) => key.startsWith(prefix)),
    );
    const reconcile =
        known.size > 0 || orderRevisions.has(chaId) || pendingOrders.has(chaId) || inflightOrders.has(chaId);
    renewLifetime(chaId);
    dropLoadState(chaId);
    for (const chat of prepared) {
        // Only a chat the mirror holds whole is an existing one here: of any other, nothing says what
        // the field is, and a value this drops would be lost with the chat's `replace`.
        settleHypaV3Data(keyOf(chaId, chat.id!), chat, heldChat({ chaId, chatId: chat.id! }), chat.memoryMode);
    }
    setChatList(chaId, loadedEntries(prepared));
    // Explicit recreation supersedes the refused intent; reconciliation below queues its replacement.
    for (const key of known) clearChatRefusal(key);
    if (reconcile) {
        const ids = new Set(memberIds(chaId));
        for (const key of known) {
            const chatId = key.slice(prefix.length);
            if (ids.has(chatId)) {
                continue;
            }
            const entry = pending.get(key);
            const seq = nextSeq();
            if (entry?.resend) {
                pending.set(key, { ...entry, create: false, ops: [], seq });
            } else {
                pending.delete(key);
                settleKey(key, seq);
            }
            staleChats.delete(key);
            noticedChats.delete(key);
            deferred.delete(key);
            jobBlocked.delete(key);
        }
        for (const chat of chatsOf(chaId)) {
            const key = keyOf(chaId, chat.id!);
            const entry = pendingFor({ chaId, chatId: chat.id! }, true);
            const sending = inflight.get(key);
            // A delete in flight will remove the base, so the reused id needs a create after it settles.
            entry.create =
                sending?.ops[0]?.op === "delete" ||
                !!entry.resend?.ops.some((op) => op.op === "delete") ||
                (!chatRevisions.has(key) && !sending && !entry.resend);
            entry.ops = entry.create ? [] : [{ op: "replace", chat: sendChat(chat) }];
            entry.seq = nextSeq();
            dirtyChatJournal(key, "pending");
        }
        // The collection refresh places surviving omitted members after the replacement chats.
        pendingOrders.set(chaId, nextSeq());
    }
    mutationToken += 1;
    syncSelection(chaId);
    if (reconcile) {
        notifyWork();
    }
    return reconcile;
}

/**
 * Puts the resends a deletion of the character parked (`parkedResends`) back in front of its chats'
 * work, so the re-add reconciles those chats; a chat that has a resend of its own keeps that one.
 */
function restoreParkedResends(chaId: string) {
    const parked = parkedResends.get(chaId);
    parkedResends.delete(chaId);
    for (const [key, { chatId, resend }] of parked ?? []) {
        const entry = pending.get(key);
        if (!entry) {
            pending.set(key, { characterId: chaId, chatId, groupId: uuidv4(), create: false, resend, ops: [], seq: 0 });
        } else if (!entry.resend) {
            entry.resend = resend;
            dirtyChatJournal(key, "resend");
        }
    }
}

/**
 * Keeps the resends of a character's chats whose group may have landed (`parkedResends`) before its
 * deletion settles them. A create resend that is not in doubt (no attempt of it can have landed; a
 * rollback keeps an earlier attempt's doubt) of a chat this client holds no revision of is not kept.
 */
function parkResends(chaId: string) {
    const prefix = `${chaId}\u0000`;
    const parked = parkedResends.get(chaId) ?? new Map<string, { chatId: string; resend: Resend }>();
    for (const [key, entry] of pending) {
        if (!key.startsWith(prefix) || !entry.resend) {
            continue;
        }
        if (isCreateResend(entry) && !entry.resend.inDoubt && !chatRevisions.has(key)) {
            continue;
        }
        parked.set(key, { chatId: entry.chatId, resend: entry.resend });
    }
    if (parked.size > 0) {
        parkedResends.set(chaId, parked);
    }
}

/**
 * The server confirmed a character gone (its deletion acknowledged, or another writer's): its chats'
 * groups still in flight (an unload request) are of the deleted chats. Their obligation is settled
 * now and they leave `inflight`, so their late answer is ignored (`settleUnloadWork`): it neither
 * holds a deleted chat's revision nor requeues work for it, and a chat of a character re-added under
 * the id meanwhile is not held back by them.
 */
function retireCharacterGroups(chaId: string) {
    const prefix = `${chaId}\u0000`;
    for (const [key, group] of [...inflight]) {
        if (key.startsWith(prefix)) {
            settleKey(key, group.seq);
            inflight.delete(key);
        }
    }
}

/**
 * Drops the chats held for a character that left the list (a local removal or replacement), or did
 * not enter it after all (its insertion threw): its chats, selection, and pins. The save loop settles
 * its chat work when it sends the character's deletion (`settleCharacterDelete`) and forgets the
 * revisions it holds of them when the server acknowledges it (`ackCharacterDelete`).
 */
export function forgetCharacterChats(chaId: string) {
    lostOrderAttempts.delete(chaId);
    dropHeld(chaId);
    delete chosen[slot(chaId)];
    dropLoadState(chaId);
    renewLifetime(chaId);
    notifyRemoval({ chaId, chatId: null });
}

/** Drops a character's pins (character and chat pins), recency stamps, and loads in flight (a reset of its chats). */
function dropLoadState(chaId: string) {
    const prefix = `${chaId}\u0000`;
    pins.delete(chaId);
    for (const map of [pins, lastUse, loading] as Map<string, unknown>[]) {
        for (const key of [...map.keys()]) {
            if (key.startsWith(prefix)) {
                map.delete(key);
            }
        }
    }
}

/**
 * Gives a character new to the list its first chat when it holds none, and its chats their message
 * ids and defaults, without queuing anything (`adoptCharacter` queues the creates after insertion).
 * A matching index hint avoids searching the character list.
 */
export function normalizeNewCharacter(chaId: string, indexHint?: number) {
    const character = findCharacter(chaId, indexHint);
    if (!character) {
        return;
    }
    if (memberIds(chaId).length === 0) {
        insertChat(chaId, 0, { id: uuidv4(), message: [], note: "", name: "Chat 1", localLore: [] });
    }
    for (const chat of chatsOf(chaId)) {
        messagePositions.drop(keyOf(chaId, chat.id!));
        prepareChatInput(chat, character);
        chat.message ??= [];
        prepareMessages(chat.message);
    }
    mutationToken += 1;
    syncSelection(chaId);
}

/**
 * Queues creates for a new character's chats on insertion and for unsaved chats found by the save
 * loop. A matching index hint avoids list searches here and during normalization.
 */
export function adoptCharacter(chaId: string, indexHint?: number) {
    if (!findCharacter(chaId, indexHint)) {
        return;
    }
    normalizeNewCharacter(chaId, indexHint);
    for (const chatId of memberIds(chaId)) {
        const key = keyOf(chaId, chatId);
        const entry = pending.get(key);
        if (
            !chatRevisions.has(key) &&
            !entry?.create &&
            !entry?.resend &&
            !inflight.has(key) &&
            !quarantined.has(key)
        ) {
            const created = pendingFor({ chaId, chatId });
            created.create = true;
            created.seq = nextSeq();
            dirtyChatJournal(key, "pending");
        }
    }
}

/**
 * Drops all local chat state after a character's deletion or a conflicting create. With `discard`
 * (another writer deleted it), the chats' unsent work and a queued reorder count as
 * discarded (the flush and `MutationScope` reports, `markDiscarded`); returns whether there was any.
 * A queued delete the deletion fulfils is settled. This tab's own deletion settles them all instead
 * (`ackCharacterDelete`, once the server acknowledged it). Groups still in flight are retired
 * (`retireCharacterGroups`) and the parked resends dropped, so late answers cannot restore that state.
 * With `capture`, keeps eligible work as drafts even when settling it: a conflicting parent create
 * supersedes its local chats, with the discard reported on the character itself.
 */
export function forgetCharacter(chaId: string, options: { discard?: boolean; capture?: boolean } = {}): boolean {
    if ((options.discard || options.capture) && conflictListener) {
        const prefix = `${chaId}\u0000`;
        const keys = new Set([
            ...pending.keys(),
            ...inflight.keys(),
            ...quarantined.keys(),
            ...(parkedResends.get(chaId)?.keys() ?? []),
        ]);
        for (const key of keys) {
            if (key.startsWith(prefix)) captureChatConflict(key, { gone: true, fulfilledDelete: true });
        }
        captureQueuedOrder(chaId);
        captureSentOrder(recoveringOrders.get(chaId));
        captureSentOrder(inflightOrders.get(chaId));
    }
    const discardedWork = dropCharacterWork(chaId, options.discard === true);
    retireCharacterGroups(chaId);
    parkedResends.delete(chaId);
    forgetCharacterRevisions(chaId);
    notifyRemoval({ chaId, chatId: null });
    return discardedWork;
}

/**
 * Drops a character's chat work and local chat state: its refresh marks and feed locks, its chats'
 * queued work and queued reorder (settled, or with `discard` reported as discarded), its held chats,
 * selection, and loads. What the server holds (`forgetCharacterRevisions`) is kept, and so are the
 * resends that may have landed (`parkResends`) unless another writer deleted the character
 * (`discard`).
 */
function dropCharacterWork(chaId: string, discard: boolean): boolean {
    const prefix = `${chaId}\u0000`;
    let discardedWork = false;
    if (!discard) {
        parkResends(chaId);
    }
    releaseFeedLocks(prefix);
    for (const key of [...staleChats, ...deferred, ...noticedChats.keys()]) {
        if (key.startsWith(prefix)) {
            staleChats.delete(key);
            noticedChats.delete(key);
            deferred.delete(key);
        }
    }
    // A remote deletion also counts work only in flight (an unload request that may still answer).
    for (const key of new Set([...pending.keys(), ...(discard ? inflight.keys() : [])])) {
        if (!key.startsWith(prefix)) {
            continue;
        }
        if (discard && (pending.get(key)?.create || !hasUnsentDelete(key))) {
            markDiscarded(key, workSeq(key));
            discardedWork = true;
        } else {
            settleKey(key, workSeq(key));
        }
        pending.delete(key);
    }
    const orderSeq = pendingOrders.get(chaId);
    if (orderSeq !== undefined) {
        if (discard) {
            markOrderDiscarded(chaId, orderSeq);
            discardedWork = true;
        } else {
            settleOrder(chaId, orderSeq);
        }
    }
    pendingOrders.delete(chaId);
    lostOrderAttempts.delete(chaId);
    const recoveringOrder = recoveringOrders.get(chaId);
    if (recoveringOrder) {
        if (discard) {
            markOrderDiscarded(chaId, recoveringOrder.seq);
            discardedWork = true;
        } else {
            settleOrder(chaId, recoveringOrder.seq);
        }
        recoveringOrders.delete(chaId);
    }
    dropHeld(chaId);
    delete chosen[slot(chaId)];
    dropLoadState(chaId);
    renewLifetime(chaId);
    return discardedWork;
}

/** Forgets what the server held of a character's chats: their revisions and retry blocks, its order. */
function forgetCharacterRevisions(chaId: string) {
    const prefix = `${chaId}\u0000`;
    for (const key of [...chatRevisions.keys(), ...ackedRevisions.keys(), ...jobBlocked.keys()]) {
        if (key.startsWith(prefix)) {
            dropChatRevision(key);
            jobBlocked.delete(key);
        }
    }
    orderRevisions.delete(chaId);
    lostOrderAttempts.delete(chaId);
    clearOrderRefusal(chaId);
    for (const key of quarantined.keys()) {
        if (key.startsWith(prefix)) clearChatRefusal(key);
    }
}

/**
 * This tab's deletion of a character is collected (the save loop sends it): its chats' work is
 * settled (the deletion removes those chats), but the revisions this client holds of them stay until
 * the server acknowledges the deletion (`ackCharacterDelete`). A deletion that fails, is refused for
 * a generating message, or is still in flight when the same id is added again leaves the server with
 * the character's chats, and the re-added character's chats are reconciled against them by chat id
 * (`installCharacterChats`) as for a re-add before the deletion was collected; the resends settled
 * here are kept for that (`parkedResends`).
 */
export function settleCharacterDelete(chaId: string) {
    dropCharacterWork(chaId, false);
}

/**
 * The server acknowledged this tab's deletion of a character (its chats and their order went with
 * it): its chat state is forgotten. A character added again under the id while the deletion was in
 * flight keeps its chats: the reconciliation queued against the deleted chats is replaced by a create
 * of every chat in mirror order, which goes with the character's own create (the save loop's next
 * cycle sends it, its saved record being gone). Groups of the deleted chats still in flight are
 * retired (`retireCharacterGroups`): their late answer changes nothing.
 */
export function ackCharacterDelete(chaId: string) {
    const prefix = `${chaId}\u0000`;
    for (const key of quarantined.keys()) {
        if (key.startsWith(prefix)) {
            // The refused chat was of the deleted incarnation: a chat of a later one under its id is
            // a new create.
            clearChatRefusal(key);
        }
    }
    if (!findCharacter(chaId)) {
        forgetCharacter(chaId);
        return;
    }
    releaseFeedLocks(prefix);
    for (const key of [...staleChats, ...deferred, ...noticedChats.keys()]) {
        if (key.startsWith(prefix)) {
            staleChats.delete(key);
            noticedChats.delete(key);
            deferred.delete(key);
        }
    }
    forgetCharacterRevisions(chaId);
    for (const [key, entry] of [...pending]) {
        if (!key.startsWith(prefix)) {
            continue;
        }
        if (isMember({ chaId, chatId: entry.chatId })) {
            // Its server copy is gone: the create sends the mirror's chat, which holds every change.
            pending.set(key, { ...entry, groupId: uuidv4(), create: true, resend: null, ops: [], seq: workSeq(key) });
        } else {
            // A delete of a chat the character's deletion removed.
            settleKey(key, workSeq(key));
            pending.delete(key);
        }
    }
    const orderSeq = pendingOrders.get(chaId);
    if (orderSeq !== undefined) {
        // The creates go in mirror order.
        settleOrder(chaId, orderSeq);
        pendingOrders.delete(chaId);
    }
    parkedResends.delete(chaId);
    const recoveringOrder = recoveringOrders.get(chaId);
    if (recoveringOrder) {
        settleOrder(chaId, recoveringOrder.seq);
        recoveringOrders.delete(chaId);
    }
    // After the conversion above (whose sequences cover these groups'), before the creates.
    retireCharacterGroups(chaId);
    adoptCharacter(chaId);
    notifyWork();
}

/** Whether the server knows a character's chats (its order exists) or this batch creates it. */
function isCharacterKnown(chaId: string, creating: ReadonlySet<string>): boolean {
    return orderRevisions.has(chaId) || creating.has(chaId);
}

/**
 * Takes the chat work for one batch and marks it in flight: first creates (never-sent chats as they
 * are in the mirror, per character in mirror order; sent-but-unacknowledged creates exactly as
 * sent), then every other chat with unsent work, then reorders. `creating` names characters the
 * same batch creates; chat work of characters not yet on the server waits. A chat with more unsent
 * ops than `maxOps` (the server's cap on one request) holds the first part as a resend until the
 * journal confirms the split. The rest follows its acknowledgement, on the revision it produces;
 * its work counts as saved only when the last part is. Reorders wait behind in-doubt membership
 * resends and `holdOrders` (characters whose chat list still needs a read after an acknowledgement):
 * their base may be stale.
 * Creates and deletes wait for a conflicting reorder's read if a lost vector could match it:
 * saving either first would change the vector the read sees.
 */
export function takeChatWork(
    creating: ReadonlySet<string>,
    options: { maxOps?: number; holdOrders?: ReadonlySet<string> } = {},
): ChatWork {
    const maxOps = options.maxOps ?? Infinity;
    // A quarantined character create may be removed or re-keyed before ever reaching the server.
    // There is no persisted character deletion to clear its old chat obligations in that case. A
    // saved character's deletion that waits (refused for a generating message) keeps the revisions
    // its re-add reconciles against (`settleCharacterDelete`).
    for (const id of new Set([...pending.values()].map((entry) => entry.characterId))) {
        if (!findCharacter(id)) {
            dropCharacterWork(id, false);
        }
    }
    const groups: SentChatGroup[] = [];
    const createdHere = new Set<string>();
    const deletedHere = new Set<string>();
    const eligible = [...pending.entries()].filter(
        ([key, entry]) =>
            !quarantined.has(key) &&
            !deferred.has(key) &&
            !inflight.has(key) &&
            !isJobBlocked(key) &&
            !waitsForLostOrderRead(entry),
    );
    // Membership stays fixed during this synchronous take; read each proxied list only once.
    const members = new Map<string, { ids: string[]; positions: Map<string, number>; cursor: number; index: number }>();
    function memberOrder(chaId: string) {
        let order = members.get(chaId);
        if (!order) {
            const ids = memberIds(chaId);
            const positions = new Map<string, number>();
            ids.forEach((id, index) => {
                if (!positions.has(id)) positions.set(id, index);
            });
            order = { ids, positions, cursor: 0, index: 0 };
            members.set(chaId, order);
        }
        return order;
    }
    const memberIndex = (entry: Pending) => memberOrder(entry.characterId).positions.get(entry.chatId) ?? -1;
    const creates = eligible
        .filter(([, entry]) => entry.create || entry.resend)
        .sort(([, a], [, b]) =>
            a.characterId === b.characterId ? memberIndex(a) - memberIndex(b) : a.characterId < b.characterId ? -1 : 1,
        );
    for (const [key, entry] of creates) {
        if (!isCharacterKnown(entry.characterId, creating)) {
            continue;
        }
        if (entry.resend) {
            // It may have landed: resend exactly what was sent, alone and with its own sequence and
            // id, so its replay can be recognized; later work follows once it is answered, in a
            // group of its own (a replay answered as a duplicate never carries it down).
            const { resend } = entry;
            if (resend.unconfirmed) continue;
            const group = sentGroup(key, entry, resend.baseRevision, resend.ops, resend.groupId, resend.seq, resend);
            inflight.set(key, group);
            if (entry.create || entry.ops.length > 0 || entry.seq > resend.seq) {
                // The newer work stays, also an empty entry whose newer sequence a flush may wait for.
                pending.set(key, { ...entry, resend: null });
            } else {
                pending.delete(key);
            }
            groups.push(group);
            if (resend.ops[0]?.op === "create") {
                createdHere.add(key);
            } else if (resend.ops.some((op) => op.op === "delete")) {
                deletedHere.add(key);
            }
            continue;
        }
        const base = chatRevisions.get(key);
        if (queuesDelete(entry) && base !== undefined) {
            // Delete the old incarnation alone. The recreation keeps its sequence until its own
            // create is answered, even when this deletion needs a replay or conflict recovery.
            const group = sentGroup(key, entry, base, [{ op: "delete" }], entry.groupId, 0);
            inflight.set(key, group);
            pending.set(key, { ...entry, groupId: uuidv4(), ops: [] });
            groups.push(group);
            deletedHere.add(key);
            continue;
        }
        const ref = { chaId: entry.characterId, chatId: entry.chatId };
        const chat = isMember(ref) ? heldChat(ref) : undefined;
        if (!chat) {
            pending.delete(key);
            settleKey(key, entry.seq);
            continue;
        }
        const order = memberOrder(entry.characterId);
        const position = order.positions.get(entry.chatId)!;
        // Creates follow member order, so each preceding member only needs counting once.
        while (order.cursor < position) {
            const otherKey = keyOf(entry.characterId, order.ids[order.cursor++]);
            if (serverHolds(otherKey) || createdHere.has(otherKey)) order.index++;
        }
        const index = order.index;
        // The mirror copy already holds every queued change.
        const cached = createSnapshots.get(entry);
        const json = cached?.chat === chat && cached.version === (versions.get(key) ?? 0) ? cached.json : undefined;
        const snapshot = sendChat(chat, json);
        if (cached) createSnapshots.delete(entry);
        const group = sentGroup(key, entry, null, [{ op: "create", chat: snapshot, index }], entry.groupId);
        inflight.set(key, group);
        pending.delete(key);
        groups.push(group);
        createdHere.add(key);
    }
    for (const [key, entry] of eligible) {
        if (entry.create || entry.resend || !isCharacterKnown(entry.characterId, creating)) {
            continue;
        }
        const base = chatRevisions.get(key);
        if (base === undefined) {
            // Not on the server yet: its create is in flight or waits for its character; drop work
            // for a chat that is gone and was never created.
            if (!isMember({ chaId: entry.characterId, chatId: entry.chatId }) && !inflight.has(key)) {
                pending.delete(key);
                settleKey(key, entry.seq);
            }
            continue;
        }
        if (entry.ops.length === 0) {
            pending.delete(key);
            settleKey(key, entry.seq);
            continue;
        }
        const deleting = entry.ops.some((op) => op.op === "delete");
        if (deleting) {
            deletedHere.add(key);
        }
        const ops = deleting ? [{ op: "delete" } as ChatOp] : entry.ops;
        nameExpectations(ops);
        if (ops.length > maxOps) {
            // The old id must not reach the server as a prefix while its recoverable row still
            // names the whole batch. Journal the split before sending the prefix, whose sequence
            // settles nothing; the remainder keeps the original flush obligation.
            pending.set(key, {
                ...entry,
                groupId: uuidv4(),
                ops: ops.slice(maxOps),
                resend: {
                    ops: ops.slice(0, maxOps),
                    baseRevision: base,
                    groupId: entry.groupId,
                    seq: 0,
                    inDoubt: false,
                    unconfirmed: true,
                },
            });
            continue;
        }
        const group = sentGroup(key, entry, base, ops, entry.groupId);
        inflight.set(key, group);
        pending.delete(key);
        groups.push(group);
    }
    const orders: SentChatOrder[] = [];
    for (const [chaId, seq] of pendingOrders) {
        const base = orderRevisions.get(chaId);
        if (
            base === undefined ||
            !findCharacter(chaId) ||
            inflightOrders.has(chaId) ||
            recoveringOrders.has(chaId) ||
            isOrderQuarantined(chaId) ||
            options.holdOrders?.has(chaId) ||
            groups.some(
                (group) =>
                    group.characterId === chaId &&
                    group.inDoubt &&
                    group.ops.some((op) => op.op === "create" || op.op === "delete"),
            )
        ) {
            continue;
        }
        const visible = new Set(memberOrder(chaId).ids);
        const prefix = `${chaId}\u0000`;
        const candidateKeys = new Set<string>(characterRevisionKeys.get(chaId));
        for (const key of createdHere) {
            if (key.startsWith(prefix)) candidateKeys.add(key);
        }
        const serverAfter = [...candidateKeys].filter(
            (key) => !deletedHere.has(key) && (serverHolds(key) || createdHere.has(key)),
        );
        if (serverAfter.some((key) => !visible.has(key.slice(prefix.length)))) {
            // The server will still hold a chat the mirror no longer shows (its delete is not in
            // this batch): the reorder waits until the list can be a permutation of the server's.
            continue;
        }
        const ids = memberOrder(chaId).ids.filter((id) => {
            const key = keyOf(chaId, id);
            return (serverHolds(key) || createdHere.has(key)) && !deletedHere.has(key);
        });
        const order = { characterId: chaId, baseRevision: base, ids, seq };
        orders.push(order);
        inflightOrders.set(chaId, order);
        pendingOrders.delete(chaId);
    }
    return { groups, orders };
}

function sentGroup(
    key: string,
    entry: Pending,
    baseRevision: string | null,
    ops: ChatOp[],
    groupId: string,
    seq = entry.seq,
    resend: Resend | null = null,
): SentChatGroup {
    const create = ops[0]?.op === "create" ? ops[0].chat : null;
    const group: SentChatGroup = {
        key,
        characterId: entry.characterId,
        chatId: entry.chatId,
        baseRevision,
        ops,
        seq,
        groupId,
        ...(resend ? { resent: true as const } : {}),
        ...(resend?.inDoubt ? { inDoubt: true as const } : {}),
        ...((resend?.recoveredAt ?? entry.recoveredAt) !== undefined
            ? { recoveredAt: resend?.recoveredAt ?? entry.recoveredAt }
            : {}),
    };
    // Only conflict recovery compares the create. Capture the detached payload as first sent,
    // independent of later mirror edits and replacements of the group's ops.
    if (create) Object.defineProperty(group, "expected", { enumerable: true, get: () => canonicalChat(create) });
    return group;
}

/** A chat in the form the server stores it (the defaults it adds), for comparisons. */
function canonicalChat(chat: Chat): string {
    const copy = withoutProjection(clone(chat) as Chat);
    delete copy.isStreaming;
    delete copy.activeStreamingDisplayOptimizationMode;
    copy.name ??= "";
    copy.note ??= "";
    copy.localLore ??= [];
    copy.fmIndex ??= -1;
    copy.message?.forEach((message) => dropInvalidTranslation(message));
    return sortedJson(copy);
}

/** The JSON of the `chats` and `chatOrders` parts of a batch body. */
export function chatWorkBody(work: ChatWork): { chats: string[]; chatOrders: string[] } {
    return {
        chats: work.groups.map((group) =>
            JSON.stringify({
                characterId: group.characterId,
                chatId: group.chatId,
                baseRevision: group.baseRevision,
                groupId: group.groupId,
                ...(group.inDoubt ? { retry: true } : {}),
                ...(group.ops.some((op) => op.op === "create" || op.op === "replace")
                    ? { omitUnchangedMessageIds: true }
                    : {}),
                ops: group.ops,
            }),
        ),
        chatOrders: work.orders.map((order) =>
            JSON.stringify({ characterId: order.characterId, baseRevision: order.baseRevision, ids: order.ids }),
        ),
    };
}

/**
 * Puts taken reorders on the order revision this client knows now. A cycle that needs several
 * requests acknowledges the creates and deletes of an earlier request before a later one goes out;
 * that acknowledgement moved the order revision, and the reorder taken with them would otherwise
 * conflict with this client's own write. Only own acknowledgements move it here (a reorder another
 * tab made still conflicts and recovers).
 */
export function rebaseChatOrders(work: ChatWork) {
    for (const order of work.orders) {
        const current = orderRevisions.get(order.characterId);
        if (current !== undefined) {
            order.baseRevision = current;
            dirtyOrderJournal(order.characterId, "sent");
        }
    }
}

function settleKey(key: string, seq: number) {
    if ((settled.get(key) ?? 0) < seq) {
        settled.set(key, seq);
    }
}

function settleOrder(chaId: string, seq: number) {
    if ((ordersSettled.get(chaId) ?? 0) < seq) {
        ordersSettled.set(chaId, seq);
    }
}

/** Whole-chat writes still learn store-owned candidate counters through a read. */
function writesWholeChatCandidateFields(op: ChatOp): boolean {
    if (op.op !== "create" && op.op !== "replace") return false;
    if (candidateFieldRemovals.has(op)) return true;
    return op.chat.message.some(
        (message) => Object.hasOwn(message, "candidates") || Object.hasOwn(message, "selected"),
    );
}

function clearCandidateSnapshots(message: Pick<Message, "candidates" | "scriptstateCheckpoint">, checkpoint = true) {
    if (checkpoint) delete message.scriptstateCheckpoint;
    for (const candidate of message.candidates ?? []) delete candidate.scriptstateAfter;
}

/** Installs store-owned corrections without queuing work or changing a sent group's bytes. */
function adoptCandidateRows(group: SentChatGroup, result: ChatGroupResult, previousRevision: string | undefined) {
    if (!result.candidateRows?.length) return;
    const chat = heldChat({ chaId: group.characterId, chatId: group.chatId });
    const entry = pending.get(group.key);
    const previous = parseRevisionToken(previousRevision);
    const revision = parseRevisionToken(result.revision);
    if (
        result.stale ||
        !chat ||
        entry?.create ||
        chatRevisions.get(group.key) !== result.revision ||
        (previousRevision !== undefined && (previous?.epoch !== revision?.epoch || previous?.seq !== revision?.seq))
    ) {
        staleChats.add(group.key);
        return;
    }
    const ops = entry?.ops ?? [];
    const selecting = new Set(ops.filter((op) => op.op === "selectCandidate").map((op) => op.messageId));
    let updated = false;
    let queuedChanged = false;
    for (const correction of result.candidateRows) {
        const message = chat.message[messagePositions.positionOf(group.key, chat, correction.id)];
        if (!message) continue;
        if (correction.cleared) {
            clearCandidateSnapshots(message);
            for (const op of ops) {
                if (op.op === "setMessage" && op.message.chatId === correction.id) {
                    clearCandidateSnapshots(op.message);
                } else if (op.op === "patchMessage" && op.id === correction.id) {
                    // A patch's explicit checkpoint is intent; candidate snapshots are inherited copies.
                    if (op.set) clearCandidateSnapshots(op.set, false);
                } else {
                    continue;
                }
                const before = beforeValues.get(op);
                if (before && "value" in before && isPlainRecord(before.value)) {
                    clearCandidateSnapshots(before.value as Pick<Message, "candidates" | "scriptstateCheckpoint">);
                }
                queuedChanged = true;
            }
            updated = true;
        }
        // A queued selection owns an optimistic increment and keeps its captured expectation.
        if (!selecting.has(correction.id)) {
            if (correction.candidatesRevision === null) delete message.candidatesRevision;
            else message.candidatesRevision = correction.candidatesRevision;
            updated = true;
        }
    }
    if (updated) changed(group.key);
    if (queuedChanged) dirtyChatJournal(group.key, "pending");
}

function settleRecoveryWrites(group: SentChatGroup, result: ChatGroupResult) {
    const refused = result.refusedMeta && new Map(result.refusedMeta.map((detail) => [detail.index, detail]));
    const legacyOoc =
        !refused && result.oocAnswerRefusals?.length
            ? group.ops.filter((op) => op.op === "meta" && op.ifOocUnanswered !== undefined)
            : [];
    const legacyMemory =
        !refused && result.memoryRefused
            ? ["supaMemoryData", "hypaV2Data"].filter((key) =>
                  group.ops.some(
                      (op) => op.op === "meta" && (Object.hasOwn(op.set ?? {}, key) || op.unset?.includes(key)),
                  ),
              )
            : [];
    let translationIndex = 0;
    let targetIndex = 0;
    let listeners: Set<() => void> | undefined;
    group.ops.forEach((op, index) => {
        const translation = op.op === "setTranslation" ? result.translations?.[translationIndex++] : undefined;
        const target =
            op.op === "setText" ||
            op.op === "patchText" ||
            op.op === "setMessage" ||
            op.op === "patchMessage" ||
            op.op === "setTranslation"
                ? op
                : undefined;
        const missing = target && result.targets?.[targetIndex++] === "missing";
        const receipt = recoveryReceipts.get(op);
        if (!receipt) return;
        if (receipt.onAnswer) (listeners ??= new Set()).add(receipt.onAnswer);
        receipt.answered = true;
        if (op.op === "setTranslation" && translation === "ignored") receipt.ignoredTranslation = op;
        if (missing && !receipt.ignoredTranslation)
            receipt.missingTarget = journalForm(target) as RecoveryChatWrite["missingTarget"];
        const detail = refused?.get(index);
        const fields =
            detail?.memoryFields ??
            (op.op === "meta" && legacyMemory.length
                ? legacyMemory.filter((key) => Object.hasOwn(op.set ?? {}, key) || op.unset?.includes(key))
                : []);
        if (op.op === "meta" && fields.length) {
            if (legacyMemory.length > 1) {
                receipt.remaining = undefined;
                return;
            }
            receipt.remaining = {
                op: "meta",
                set: Object.fromEntries(Object.entries(op.set ?? {}).filter(([key]) => fields.includes(key))),
                unset: op.unset?.filter((key) => fields.includes(key)),
            };
        } else if (op.op === "meta" && op.ifOocUnanswered !== undefined && legacyOoc.length) {
            // A legacy aggregate identifies a sole candidate, but cannot distinguish several.
            receipt.remaining = legacyOoc.length === 1 ? op : undefined;
        } else {
            receipt.remaining = detail ? op : null;
        }
    });
    listeners?.forEach((listener) => listener());
}

/**
 * Records the server's answer to chat work that was saved. Returns the characters whose chat list
 * on the server differs from this client's membership, or whose membership replay acknowledgement
 * lacks an order result: their list is to be read again before any reorder is sent.
 */
export function ackChatWork(
    work: ChatWork,
    results: readonly ChatGroupResult[],
    orders: readonly ChatOrderResult[],
): string[] {
    const refresh = new Set<string>();
    const placedByOrders = new Map(orders.map((order) => [order.characterId, new Set(order.ids)]));
    work.groups.forEach((group, index) => {
        const previousRevision = chatRevisions.get(group.key);
        const result = results[index];
        // A lost response can make the replay the first receipt this tab actually sees.
        const current = inflight.get(group.key)?.groupId === group.groupId;
        if (current && result) settleRecoveryWrites(group, result);
        const refusedMeta = current && (result?.memoryRefused || result?.oocAnswerRefusals?.length);
        const ignoredTranslations = result?.translations?.includes("ignored");
        const refusedOps: ChatOp[] = [];
        let refusedTranslation = false;
        if (current && (ignoredTranslations || result?.targets?.includes("missing"))) {
            let targetIndex = 0;
            let translationIndex = 0;
            for (const op of group.ops) {
                if (
                    op.op !== "setText" &&
                    op.op !== "patchText" &&
                    op.op !== "setMessage" &&
                    op.op !== "patchMessage" &&
                    op.op !== "setTranslation"
                )
                    continue;
                const missing = result?.targets?.[targetIndex++] === "missing";
                const ignored = op.op === "setTranslation" && result?.translations?.[translationIndex++] === "ignored";
                const receipt = recoveryReceipts.get(op);
                if (receipt?.missingTarget || receipt?.ignoredTranslation) continue;
                if (missing) {
                    refusedOps.push(op);
                } else if (ignored && (op.expectTranslation !== undefined || op.translation?.edited === true)) {
                    refusedOps.push(op);
                    refusedTranslation = true;
                }
            }
        }
        inflight.delete(group.key);
        jobBlocked.delete(group.key);
        if (result) {
            if (refusedMeta) {
                if (result.memoryRefused) alertReloadNotice(language.memoryEditRefused);
                for (const reason of result.oocAnswerRefusals ?? []) {
                    alertReloadNotice(
                        reason === "answered" ? language.ooc.alreadyAnswered : language.ooc.oocExchangeGone,
                    );
                }
            }
            if (refusedTranslation) alertReloadNotice(language.translationEditStale);
            if (ignoredTranslations) staleChats.add(group.key);
            if (!conflictListener) {
                // The next read takes the missing message off the screen, and no draft keeps the text typed into it.
                const typed = refusedOps.filter((op) => op.op !== "setTranslation");
                noteRefusedOps({ chaId: group.characterId, chatId: group.chatId }, typed);
            }
            if (refusedOps.length) {
                conflictListener?.({
                    scope: "chat",
                    target: group.key,
                    layers: {
                        pending: {
                            ops: journalOps(refusedOps),
                            baseRevision: group.baseRevision,
                            groupId: group.groupId,
                        },
                    },
                });
            }
            if (
                group.inDoubt &&
                group.ops.some((op) => op.op === "create" || op.op === "delete") &&
                !placedByOrders.has(group.characterId)
            ) {
                // A membership replay can answer only its chat revision. Read the order before
                // sending a queued reorder on the revision from before that membership change.
                refresh.add(group.characterId);
            }
            if (result.revision !== null) {
                // A successful edit or create was admitted while the chat was active.
                installChatTrashState({ chaId: group.characterId, chatId: group.chatId }, result.revision, null);
            }
            if (result.revision === null) {
                dropChatRevision(group.key);
                staleChats.delete(group.key);
                noticedChats.delete(group.key);
            } else if (
                (!result.stale || !chatRevisions.has(group.key)) &&
                (compareRevision(result.revision, chatRevisions.get(group.key) ?? result.revision) ?? 1) >= 0
            ) {
                // A group applied on an older revision leaves the older base: this client has not
                // seen every change up to the new revision. A newer revision held already (a load
                // installed a later read while the group was in flight) is not moved back.
                holdChatRevision(group.key, result.revision);
            }
            if (result.revision !== null && group.ops[0]?.op === "create" && absentChats.has(group.key)) {
                if (placedByOrders.get(group.characterId)?.has(group.chatId)) {
                    absentChats.delete(group.key);
                } else {
                    // A replay can lack an order result: the list must decide membership.
                    refresh.add(group.characterId);
                }
            }
            const held = chatRevisions.get(group.key);
            if (
                held !== undefined &&
                (compareRevision(result.revision, held) ?? -1) > 0 &&
                !belowAckedRevision(group.key, result.revision)
            ) {
                // The base stays older than this group's result: no copy below the result may replace
                // the mirror, which holds this group's edit (`ackedRevisions`).
                ackedRevisions.set(group.key, result.revision);
            }
            if (
                (group.recoveredAt !== undefined ||
                    result.stale ||
                    result.targets?.includes("missing") ||
                    result.selections?.includes("refused") ||
                    group.ops.some(
                        (op) =>
                            op.op === "selectCandidate" && result.candidateRows?.some(({ id }) => id === op.messageId),
                    ) ||
                    result.oocAnswerRefusals?.length ||
                    group.ops.some(writesWholeChatCandidateFields)) &&
                result.revision !== null
            ) {
                // A `missing` target changed nothing and is kept as a draft, without a discard:
                // the idle read removes its local message. Recovered message edits were never applied to
                // the boot mirror, so even a fresh or duplicate acknowledgement needs the whole read.
                // Refused selections and whole-chat candidate writes also need that read. So does a switch on a
                // corrected row: this tab may have restored variables from copies the server had dropped.
                staleChats.add(group.key);
                if (group.recoveredAt !== undefined) recoveredOps.set(group.key, group.ops);
            }
            if (result.messageIds) {
                adoptMessageIds(group, result.messageIds);
            }
            adoptCandidateRows(group, result, previousRevision);
        }
        if (refusedMeta || refusedTranslation) {
            // Recovery Apply keeps its source draft when the scoped flush reports a discarded edit.
            markDiscarded(group.key, group.seq);
        } else {
            settleKey(group.key, group.seq);
        }
        if (
            result &&
            !pending.has(group.key) &&
            !inflight.has(group.key) &&
            (!result.stale || chatRevisions.get(group.key) !== previousRevision)
        ) {
            recordChatInstall(group.key);
        }
    });
    for (const order of orders) {
        const prefix = `${order.characterId}\u0000`;
        const known = new Set<string>();
        for (const key of characterRevisionKeys.get(order.characterId) ?? []) {
            if (serverHolds(key)) known.add(key.slice(prefix.length));
        }
        if (order.ids.length === known.size && order.ids.every((id) => known.has(id))) {
            orderRevisions.set(order.characterId, order.revision);
        } else {
            // The older revision stays, so a reorder conflicts (and recovers) instead of being refused.
            refresh.add(order.characterId);
        }
    }
    for (const order of work.orders) {
        inflightOrders.delete(order.characterId);
        const remaining = lostOrderAttempts.get(order.characterId)?.filter((attempt) => attempt.seq > order.seq);
        if (remaining?.length) {
            lostOrderAttempts.set(order.characterId, remaining);
        } else {
            lostOrderAttempts.delete(order.characterId);
        }
        settleOrder(order.characterId, order.seq);
    }
    return [...refresh];
}

/**
 * The server renamed messages of the group's last create or replace (a missing, invalid, or
 * duplicate id): rename them in the mirror (all at once, by occurrence), in queued ops, and in the
 * chat's streaming entry.
 */
function adoptMessageIds(group: SentChatGroup, ids: readonly string[]) {
    const last = [...group.ops].reverse().find((op) => op.op === "create" || op.op === "replace") as
        { chat: Chat } | undefined;
    const sent = last?.chat.message ?? [];
    const renames = new Map<string, string[]>();
    let any = false;
    sent.forEach((message, index) => {
        const next = ids[index] ?? message.chatId!;
        const list = renames.get(message.chatId!) ?? [];
        list.push(next);
        renames.set(message.chatId!, list);
        any ||= next !== message.chatId;
    });
    if (!any) {
        return;
    }
    const ref = { chaId: group.characterId, chatId: group.chatId };
    const chat = heldChat(ref);
    messagePositions.drop(group.key);
    const firstRename = new Map([...renames].map(([id, values]) => [id, values[0]]));
    if (chat) {
        for (const message of chat.message) {
            const list = renames.get(message.chatId!);
            const next = list?.shift();
            if (next !== undefined && next !== message.chatId) {
                message.chatId = next;
            }
        }
        changed(group.key);
    }
    const rename = (id: string) => firstRename.get(id) ?? id;
    const entry = pending.get(group.key);
    for (const op of entry?.ops ?? []) {
        const before = beforeValues.get(op);
        if (
            (op.op === "setMessage" || (op.op === "remove" && op.ids.length === 1)) &&
            before &&
            "value" in before &&
            isPlainRecord(before.value) &&
            typeof before.value.chatId === "string"
        ) {
            before.value.chatId = rename(before.value.chatId);
        }
        if (op.op === "setText" || op.op === "patchText" || op.op === "setTranslation" || op.op === "patchMessage") {
            op.id = rename(op.id);
            const durable = journalForms.get(op);
            if (durable?.op === "setText") durable.id = op.id;
        } else if (op.op === "selectCandidate") {
            op.messageId = rename(op.messageId);
        } else if (op.op === "setMessage") {
            op.message = { ...op.message, chatId: rename(op.message.chatId!) };
        } else if (op.op === "remove") {
            op.ids = op.ids.map(rename);
        } else if (op.op === "append" && "after" in op.anchor) {
            op.anchor = { after: rename(op.anchor.after) };
        }
    }
    dirtyChatJournal(group.key, "pending");
    const streamed = streamingChats[keyOf(ref.chaId, ref.chatId)];
    if (streamed !== undefined) {
        streamed.messageId = rename(streamed.messageId);
    }
}

function sameOrderIds(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * Puts chat work that was not saved (a failed or rolled-back request) back in front of newer work.
 * With `lost` (no answer came: the request may have landed) every group becomes a resend of exactly
 * what was sent, with its id (`Resend.inDoubt`); so does a create, a group that was itself a resend
 * (it keeps its doubt), and a group with a newer create behind it. Any other group is merged in front
 * of the newer ops. A lost reorder's sent vectors and sequences stay in memory for conflict readback.
 * The queued order keeps the latest sequence and builds its vector from membership when sent.
 */
export function requeueChatWork(work: ChatWork, options: { lost?: boolean } = {}) {
    for (const group of work.groups) {
        inflight.delete(group.key);
        const newer = pending.get(group.key);
        if (group.ops[0]?.op === "create" || options.lost || group.resent || newer?.create) {
            // Kept apart and resent as it was; newer work (a recreation included) waits behind it.
            pending.set(group.key, {
                characterId: group.characterId,
                chatId: group.chatId,
                groupId: newer?.groupId ?? uuidv4(),
                create: newer?.create ?? false,
                resend: {
                    ops: group.ops,
                    seq: group.seq,
                    baseRevision: group.baseRevision,
                    groupId: group.groupId,
                    inDoubt: !!options.lost || !!group.inDoubt,
                    ...(group.recoveredAt !== undefined ? { recoveredAt: group.recoveredAt } : {}),
                },
                ops: newer?.ops ?? [],
                seq: newer?.seq ?? 0,
            });
            continue;
        }
        pending.set(group.key, {
            characterId: group.characterId,
            chatId: group.chatId,
            groupId: group.groupId,
            create: false,
            resend: newer?.resend ?? null,
            ops: [...group.ops, ...(newer?.ops ?? [])],
            seq: Math.max(group.seq, newer?.seq ?? 0),
        });
    }
    for (const { characterId, seq, ids } of work.orders) {
        inflightOrders.delete(characterId);
        if (options.lost) {
            const attempts = lostOrderAttempts.get(characterId) ?? [];
            if (!attempts.some((attempt) => attempt.seq === seq && sameOrderIds(attempt.ids, ids))) {
                attempts.push({ seq, ids: [...ids] });
                lostOrderAttempts.set(characterId, attempts);
            }
        }
        if (!pendingOrders.has(characterId)) {
            pendingOrders.set(characterId, seq);
        }
    }
}

/**
 * Holds refused work until an explicit release, reporting it discarded to flush callers. Alerts
 * once per chat/session unless `repeatAlert` surfaces each oversized pre-dispatch attempt.
 */
export function quarantineChat(
    group: Pick<SentChatGroup, "key" | "seq" | "ops" | "recoveredAt">,
    reason = language.chatSaveRefused,
    alertText = `${language.chatSaveRefused}\n${reason}`,
    repeatAlert = false,
) {
    const entry = pending.get(group.key);
    const ops = [...group.ops, ...(entry?.resend?.ops ?? []), ...(entry?.ops ?? [])];
    const seq = Math.max(group.seq, workSeq(group.key));
    inflight.delete(group.key);
    jobBlocked.delete(group.key);
    const [chaId, chatId] = group.key.split("\u0000");
    quarantined.set(group.key, {
        reason,
        ops: clone(ops).map((op, index) => copyOpBefore(ops[index], op)),
        create: (!chatRevisions.has(group.key) && !!entry?.create) || ops.some((op) => op.op === "create"),
        delete: !isMember({ chaId, chatId }) && ops.some((op) => op.op === "delete"),
        ...(group.recoveredAt !== undefined ? { recovered: true as const } : {}),
    });
    notifyRefusals();
    deferred.delete(group.key);
    staleChats.delete(group.key);
    pending.delete(group.key);
    markDiscarded(group.key, seq);
    if (repeatAlert || !chatAlerts.has(group.key)) {
        chatAlerts.add(group.key);
        alertError(alertText);
    }
}

/**
 * A new chat whose character is gone. The character read that follows removes both here, so the alert
 * points to Recovered changes, where the draft journal, if there is one, keeps the chat.
 */
function quarantineRefusedCreate(group: SentChatGroup) {
    const reason = language.chatCreateRefused;
    quarantineChat(group, reason, conflictListener ? `${reason} ${language.chatChangesRefused.recovered}` : reason);
}

function markDiscarded(key: string, seq: number) {
    discardSequence += 1;
    discarded.set(key, discardSequence);
    settleKey(key, seq);
}

/**
 * A queued reorder replaced by the server's order: keyed by the character id alone, as the order
 * obligations are, so the flush report names it `chats/<characterId>`.
 */
function markOrderDiscarded(chaId: string, seq: number) {
    discardSequence += 1;
    discarded.set(chaId, discardSequence);
    settleOrder(chaId, seq);
}

/**
 * A server chat read (revision and data null: gone). `streaming`, when present, is authoritative
 * even when empty; `readStamp` is client-only, captured at issue to fence it against later feed lists,
 * `hello`, and honored reads. Without both, adoption keeps the revision-based lock release rule.
 */
export type RemoteChat = {
    trashedAt?: number | null;
    characterId: string;
    id: string;
    revision: string | null;
    data: Chat | null;
    streaming?: StreamingMessage[];
    readStamp?: number;
    /** A window read's coverage, carried only by window-aware refresh callers. */
    window?: WindowState;
};

/**
 * Handles the chat part of a 409 (the whole batch was rolled back). Work that did not conflict is
 * queued again. For each conflicting chat, with the server's copy read back: our own create or
 * delete that already landed (a replay) keeps the local state and the rest of its work; a chat a
 * server job locks is deferred (excluded from batches, reloaded when the job ends); a chat that is
 * gone is dropped with its work and its character's chat list is to be refreshed (`refresh`); a group
 * refused for an `append` whose anchor is gone is retried at the end (`reanchorGoneAppends`), unless
 * its id expired (`expired`: `reason: "expired"`) and it may already have landed; any
 * other is replaced by the server copy and its local work discarded. Expired recovered groups
 * quarantine their ops and newer work for explicit Retry/Discard and durable journaling.
 * Reorders that conflicted keep
 * their sent vectors until a collection read distinguishes a lost answer from a discarded reorder.
 * A group refused for a generating message (`generating`: `reason: "generating"`) is kept and retried
 * after `JOB_RETRY_MS`, not reloaded, except its edits of the locked messages the conflict names
 * (`lockedMessages`, see `dropLockedEdits`). Returns `{ reloaded, refresh, refreshOrders, blocked }`:
 * `reloaded` decides the reload notice (named refused changes have their own, `takeRefusedChanges`),
 * `refresh` names the lists to read, `refreshOrders` the lists to read while keeping a queued reorder,
 * and `blocked` signals retained work blocked by a generation.
 * A refused create's quarantine has its own alert.
 */
export function recoverChatConflicts(
    work: ChatWork,
    conflicted: ReadonlySet<string>,
    conflictedOrders: ReadonlySet<string>,
    remote: readonly RemoteChat[],
    generating: ReadonlySet<string> = new Set(),
    lockedMessages: ReadonlyMap<string, readonly string[]> = new Map(),
    expired: ReadonlySet<string> = new Set(),
    trashConflicts: ReadonlyMap<string, "useTrash" | "chatTrashed"> = new Map(),
): { reloaded: boolean; refresh: Set<string>; refreshOrders: Set<string>; blocked: boolean } {
    const byKey = new Map(remote.map((chat) => [keyOf(chat.characterId, chat.id), chat]));
    const retry: SentChatGroup[] = [];
    const refresh = new Set<string>();
    const refreshOrders = new Set<string>();
    let reloaded = false;
    let blocked = false;
    for (const group of work.groups) {
        inflight.delete(group.key);
        if (group.recoveredAt !== undefined && expired.has(group.key)) {
            quarantineChat(group, language.chatRecoveryExpired);
            continue;
        }
        const ref = { chaId: group.characterId, chatId: group.chatId };
        if (generating.has(group.key)) {
            const outcome = dropLockedEdits(group, new Set(lockedMessages.get(group.key) ?? []));
            // Lost edits of the locked reply get the general notice. A reply that was to come back is named.
            if (replySwaps(outcome.refused).size > 0) noteRefusedOps(ref, outcome.refused);
            else if (outcome.refused.length > 0) reloaded = true;
            if (outcome.kept.length > 0) {
                // Refused, so not applied (the server answers a known id before the lock check):
                // no longer in doubt, and a new id once its ops changed.
                retry.push({
                    ...group,
                    ops: outcome.kept,
                    inDoubt: undefined,
                    groupId: outcome.kept === group.ops ? group.groupId : uuidv4(),
                });
            }
            if (outcome.waiting) {
                jobBlocked.set(group.key, Date.now() + JOB_RETRY_MS);
                blocked = true;
            }
            continue;
        }
        const server = byKey.get(group.key);
        if (!conflicted.has(group.key) || !server) {
            retry.push(group);
            continue;
        }
        const create = group.ops[0]?.op === "create";
        if (server.revision !== null) installChatTrashState(ref, server.revision, server.trashedAt);
        // A refused hard delete (`useTrash`) keeps the chat at its server position, which a
        // same-id recreation here moved: the character's list is read again for that order.
        if (trashConflicts.get(group.key) === "useTrash") refreshOrders.add(group.characterId);
        if (
            !trashConflicts.has(group.key) &&
            !expired.has(group.key) &&
            create &&
            server.revision !== null &&
            server.data &&
            group.expected === canonicalChat(server.data)
        ) {
            // Our create (and the rest of its group) landed before the answer was lost: the whole
            // group is settled at the server's revision, so none of its ops applies a second time.
            holdChatRevision(group.key, server.revision);
            if (group.recoveredAt !== undefined) staleChats.add(group.key);
            settleKey(group.key, group.seq);
            refreshOrders.add(group.characterId);
            continue;
        }
        if (group.ops.some((op) => op.op === "delete") && server.revision === null) {
            dropChatRevision(group.key);
            refreshOrders.add(group.characterId);
            if (pending.get(group.key)?.create) {
                // The chat was created again under its id: that create follows.
                settleKey(group.key, group.seq);
            } else {
                settleKey(group.key, Math.max(group.seq, workSeq(group.key)));
                pending.delete(group.key);
            }
            continue;
        }
        if (create && server.revision === null) {
            // This create never landed. Keep the local chat; a missing parent is recovered by
            // the character read, and retrying this same group would loop.
            quarantineRefusedCreate(group);
            refresh.add(group.characterId);
            continue;
        }
        const reanchored =
            !trashConflicts.has(group.key) && !expired.has(group.key) && server.revision !== null && server.data
                ? reanchorGoneAppends(group, server)
                : null;
        if (reanchored) {
            // An append whose anchor another writer removed: retried at the end, nothing discarded
            // (also while a job streams here, since the chat is not replaced), alone and on its
            // base, so newer work that needs the current revision cannot make it conflict again.
            // The chat is read whole once its work has landed, which puts the messages in the
            // server's order.
            retry.push({ ...group, ops: reanchored, groupId: uuidv4(), resent: true, inDoubt: undefined });
            staleChats.add(group.key);
            continue;
        }
        if (isChatStreamedHere(ref)) {
            // A server job streams into it: replacing the chat now would drop the streamed text.
            deferred.add(group.key);
            retry.push(group);
            continue;
        }
        if (server.revision === null) {
            // Gone on the server (another tab deleted it): the character's list is read again. Its
            // work is discarded now, with the notice, also when that read waits for a generation.
            captureChatConflict(group.key, { group, gone: true });
            discardChatWork(group.key, group.seq);
            // The recovery collection settles membership after any sibling generation releases it.
            dropChatRevision(group.key, isMember(ref));
            refresh.add(group.characterId);
            reloaded = true;
            continue;
        }
        if (!isMember(ref)) {
            // Deleted here but kept on the server (the delete conflicted): the character's list is
            // read again, which puts the chat back at its server position.
            captureChatConflict(group.key, { group });
            discardChatWork(group.key, group.seq);
            holdChatRevision(group.key, server.revision);
            refresh.add(group.characterId);
            reloaded = true;
            continue;
        }
        if (!noteRefusedChanges(ref, group)) reloaded = true;
        acceptRemoteChat(server, group.seq, { group });
    }
    requeueRecovered(retry);
    const orders = work.orders.filter((order) => !conflictedOrders.has(order.characterId));
    requeueChatWork({ groups: [], orders });
    for (const order of work.orders) {
        if (conflictedOrders.has(order.characterId)) {
            // Keep the sent vector for comparison with the collection read.
            inflightOrders.delete(order.characterId);
            recoveringOrders.set(order.characterId, order);
            refresh.add(order.characterId);
        }
    }
    return { reloaded, refresh, refreshOrders, blocked };
}

const refusedChanges: { key: string; change: RefusedChange; notice: string }[] = [];
/** How much refused text a notice carries when nothing else keeps it. */
const MAX_REFUSED_TEXT = 2000;
/** How many characters of a message name it in a notice. */
const MAX_REPLY_LABEL = 40;
/** The first words of a message or memo, which name it in a notice. */
export const firstWords = (text: string) =>
    truncateGraphemes(visibleResponseText(text).replace(/\s+/g, " ").trim(), MAX_REPLY_LABEL);

/** The changes refused since the last call: each with its chat's key and the notice to show when no draft holds it. */
export function takeRefusedChanges() {
    return refusedChanges.splice(0);
}

/** One text for all of `refused`: what was not saved of which chat, and that other data (null) was not saved. */
export function refusedNotice(refused: readonly (RefusedChange | null)[]): string {
    const named = refused.filter((change) => change !== null);
    const chats = [...new Set(named.map(({ chat }) => chat))];
    const lines = named.flatMap(({ chat, changes }) =>
        changes.map((change) => (chats.length > 1 ? `- ${chat}: ${change}` : `- ${change}`)),
    );
    const notices: string[] = [];
    // The text puts quotation marks around the name.
    if (named.length > 0)
        notices.push(language.chatChangesRefused.notice(chats.join("”, “"), [...new Set(lines)].join("\n")));
    if (named.length < refused.length) notices.push(`${language.resourceReloaded} ${language.resourceRecoveryDrafts}`);
    return notices.join("\n\n");
}

/** An entry's label in the lorebook. Undefined for a value that is no entry. */
export function loreLabel(chaId: string, field: LoreListField, value: unknown): string | undefined {
    const own = field === "loreOverrides" && isPlainRecord(value) ? value.entry : value;
    if (!isPlainRecord(own)) return undefined;
    // A link has no name of its own: the lorebook shows the entry it names.
    const linked = own.mode === "child" && findCharacter(chaId)?.globalLore?.find((entry) => entry?.id === own.id);
    const { mode, comment, key } = (linked || own) as Partial<loreBook>;
    const { unnamedEntry, unnamedFolder } = language.chatLoreOverrides;
    return comment || (mode === "folder" ? unnamedFolder : key || unnamedEntry);
}

/** The entries a lore change adds, edits or removes: each one's name in the patch and its label in the lorebook. */
function changedLoreLabels(chaId: string, op: Extract<ChatOp, { op: "patchLore" }>): [string, string][] {
    const before = beforeValues.get(op);
    const held: readonly unknown[] = (before && "value" in before && (before.value as Partial<Chat>)[op.field]) || [];
    const names = loreEntryNames(op.field, held);
    const removed = (op.remove ?? []).map((name): [string, unknown] => [name, held[names.indexOf(name)]]);
    return [...removed, ...Object.entries(op.set ?? {})].flatMap(([name, value]): [string, string][] => {
        const label = loreLabel(chaId, op.field, value);
        return label === undefined ? [] : [[name, label]];
    });
}

/**
 * What the notice calls refused work, by chat field (`data`: a message's text), op or swap (`returnedReply`, see
 * `replySwaps`). Work without a title is another change.
 */
export const refusedTitles: Record<string, () => string> = {
    localLore: () => language.chatChangesRefused.localLore,
    loreOverrides: () => language.chatLoreOverrides.title,
    data: () => language.chatChangesRefused.messageText,
    returnedReply: () => language.chatChangesRefused.returnedReply,
    remove: () => language.chatChangesRefused.deletion,
    note: () => language.authorNote,
    name: () => language.openChat.name,
    memos: () => language.chatMemos.title,
    hypaV3Data: () => language.chatChangesRefused.hypaV3Data,
    oocToggles: () => language.oocToggles.title,
    characterVersionId: () => language.characterVersions.field,
};

function refusedFields(op: ChatOp): string[] {
    if (op.op === "patchMessage") return [op.set?.data === undefined ? op.op : "data"];
    const fields = touchedFields(op);
    return fields.length > 0 ? fields : [op.op];
}

const summaryTexts = (memory: unknown): unknown[] =>
    isPlainRecord(memory) && Array.isArray(memory.summaries)
        ? memory.summaries.map((summary) => isPlainRecord(summary) && summary.text)
        : [];

const loreTexts = (entries: unknown): unknown[] =>
    Array.isArray(entries)
        ? entries.map((value) => {
              const own = isPlainRecord(value) && isPlainRecord(value.entry) ? value.entry : value;
              return isPlainRecord(own) && own.content;
          })
        : [];

/** The texts a person wrote in refused work, each as it was last. */
function refusedText(chaId: string, ops: readonly ChatOp[]): string {
    const texts = new Map<string, unknown>();
    // An override starts as a copy of the character's entry, which is no loss.
    const original = loreTexts(findCharacter(chaId)?.globalLore);
    for (const sent of ops) {
        // A compact edit names only the span it changed.
        const op = sent.op === "patchText" ? journalForm(sent) : sent;
        // A list is saved whole or by entry. The texts that stayed as they were are no loss either.
        const before = beforeValues.get(sent);
        const held = (before && "value" in before ? before.value : {}) as Partial<Chat>;
        const addLore = (field: LoreListField, names: readonly string[], entries: readonly unknown[]) => {
            const known = [...original, ...loreTexts(held[field])];
            for (const [index, text] of loreTexts(entries).entries()) {
                if (!known.includes(text)) texts.set(`${field} ${names[index]}`, text);
            }
        };
        switch (op.op) {
            case "setText":
                texts.set(`message ${op.id}`, op.text);
                break;
            case "patchMessage":
                if (op.set?.data !== undefined) texts.set(`message ${op.id}`, op.set.data);
                break;
            case "append":
                for (const message of op.messages) texts.set(`message ${message.chatId}`, message.data);
                break;
            case "patchLore":
                addLore(op.field, Object.keys(op.set ?? {}), Object.values(op.set ?? {}));
                break;
            case "meta": {
                for (const field of ["name", "note"]) {
                    if (Object.hasOwn(op.set ?? {}, field)) texts.set(field, op.set![field]);
                }
                for (const field of ["localLore", "loreOverrides"] as const) {
                    const list = op.set?.[field];
                    if (Array.isArray(list)) addLore(field, loreEntryNames(field, list), list);
                }
                const summaries = summaryTexts(held.hypaV3Data);
                for (const [index, text] of summaryTexts(op.set?.hypaV3Data).entries()) {
                    if (!summaries.includes(text)) texts.set(`summary ${index}`, text);
                }
                for (const [id, memo] of Object.entries(op.merge?.memos ?? {})) {
                    if (isPlainRecord(memo)) texts.set(`memo ${id}`, memo.text);
                }
            }
        }
    }
    const text = [...texts.values()].filter((value) => typeof value === "string" && value.trim()).join("\n\n");
    return text.length > MAX_REFUSED_TEXT ? `${text.slice(0, MAX_REFUSED_TEXT)}…` : text;
}

/** The notice with the text of a recovery draft of chat `target` that could not be stored; null when it holds none. */
export function unkeptChatWork(target: string, layers: Partial<ChatLayerValues>): string | null {
    const [chaId, chatId] = target.split("\u0000");
    const now = heldChat({ chaId, chatId });
    const items = [
        ...[layers.refused, layers.resend].flatMap((layer) =>
            (layer?.ops ?? []).map((op, index) => ({ op, before: layer?.befores?.[index] })),
        ),
        ...(layers.pending?.ops ?? []),
    ];
    for (const { op, before } of items) {
        // Most sent changes keep no value from before. What the chat shows now is no loss either.
        const known = before ?? (now && { value: now });
        if (known) beforeValues.set(op, known);
    }
    const text = refusedText(
        chaId,
        items.map(({ op }) => op),
    );
    return text ? language.chatChangesRefused.notKept(text) : null;
}

/**
 * Keeps a notice that names what a chat's refused work changed: a stored value that moved on refuses the
 * whole group. False when nothing in it has a title, which the reload notice covers.
 */
function noteRefusedChanges(ref: ChatRef, group?: SentChatGroup): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    const sent = retainedChatGroups(key, group).flatMap(({ ops }) => ops);
    return noteRefusedOps(ref, [...sent, ...(pending.get(key)?.ops ?? [])]);
}

function noteRefusedOps(ref: ChatRef, ops: readonly ChatOp[]): boolean {
    const lore = ops.filter((op) => op.op === "patchLore");
    const swaps = replySwaps(ops);
    const returning = [...swaps.values()].flat();
    const fields = new Set(
        ops.flatMap((op) => {
            if (swaps.has(op)) return "returnedReply";
            // The title of the reply covers its variables, but not a field folded into their op since.
            const ofReply = returning.includes(op) ? ["append", "scriptstate"] : [];
            return refusedFields(op).filter((field) => !ofReply.includes(field));
        }),
    );
    // After several swaps only the last reply was on screen.
    const shown = returning
        .flatMap((op) => (op.op === "append" ? op.messages : []))
        .findLast((message) => message.discarded);
    const reply = firstWords(shown?.data ?? "");
    // The version picker sets the greeting along with the version.
    if (fields.has("characterVersionId")) fields.delete("fmIndex");
    const lines = Object.keys(refusedTitles)
        .filter((field) => fields.delete(field))
        .map((field) => {
            const title = refusedTitles[field]();
            if (field === "returnedReply" && reply) return `${title}: ${reply}`;
            const patches = lore.filter((op) => op.field === field);
            // An entry typed into over several patches counts once, under its last label.
            const labels = [...new Set(new Map(patches.flatMap((op) => changedLoreLabels(ref.chaId, op))).values())];
            const more = labels.length > 5 ? ` (+${labels.length - 5})` : "";
            return labels.length ? `${title}: ${labels.slice(0, 5).join(", ")}${more}` : title;
        });
    if (lines.length === 0) return false;
    const text = language.chatChangesRefused;
    if (fields.size > 0) lines.push(text.other);
    const change = { chat: chatEntry(ref)?.name || language.recentChats.unnamed, changes: lines };
    const notice = refusedNotice([change]);
    // Without the draft journal nothing but the notice keeps the refused work.
    const written = conflictListener ? "" : refusedText(ref.chaId, ops);
    refusedChanges.push({
        key: keyOf(ref.chaId, ref.chatId),
        change,
        notice: conflictListener
            ? `${notice} ${text.recovered}`
            : written
              ? `${notice}\n\n${text.notKept(written)}`
              : notice,
    });
    return true;
}

/**
 * A group refused because an `append`'s `after` anchor is gone on the server (another writer removed
 * it; the server copy was read back): rewrites each such append, in the refused group and in the
 * chat's newer unsent work, to `{ end: true }`. Anchors are checked against the message ids as the
 * ops in order leave them (appends add theirs, a single-id `remove` takes its id away). Only for
 * by-id work on the same chat incarnation: a group holding an op that needs the current revision
 * (`create`, `delete`, `replace`, a multi-id `remove`) or a `begin` would conflict again on the older
 * base, so it is left to the ordinary recovery, as is a group with a recreation queued behind it.
 * The repaired group is resent alone, so the newer work, whatever it holds, follows in a
 * group of its own and takes its own chances. Returns the refused group's rewritten ops, or null
 * when none of its appends had a gone anchor (the conflict has another cause; the newer work is then
 * left as it is). A retried group whose conflict has another cause finds no gone anchor on its next
 * recovery.
 */
function reanchorGoneAppends(group: SentChatGroup, server: RemoteChat): ChatOp[] | null {
    const newer = pending.get(group.key);
    const base = parseRevisionToken(group.baseRevision);
    const read = parseRevisionToken(server.revision);
    if (
        !base ||
        !read ||
        base.epoch !== read.epoch ||
        base.seq !== read.seq ||
        newer?.create ||
        newer?.resend ||
        group.ops.some(
            (op) =>
                op.op === "create" ||
                op.op === "delete" ||
                op.op === "replace" ||
                op.op === "begin" ||
                (op.op === "remove" && op.ids.length > 1),
        )
    ) {
        return null;
    }
    const present = new Set(server.data!.message.map((message) => message.chatId!));
    const reanchor = (ops: ChatOp[]): boolean => {
        let rewritten = false;
        ops.forEach((op, index) => {
            if (op.op === "append") {
                if ("after" in op.anchor && !present.has(op.anchor.after)) {
                    ops[index] = copyOpBefore(op, { ...op, anchor: { end: true } });
                    rewritten = true;
                }
                for (const message of op.messages) {
                    present.add(message.chatId!);
                }
            } else if (op.op === "remove") {
                present.delete(op.ids[0]);
            }
        });
        return rewritten;
    };
    const ops = [...group.ops];
    if (!reanchor(ops)) {
        return null;
    }
    if (newer && reanchor(newer.ops)) {
        dirtyChatJournal(group.key, "pending");
    }
    return ops;
}

/** Whether an op rewrites or removes one of `locked` by id (a multi-id `remove` does not count). */
function targetsLocked(op: ChatOp, locked: ReadonlySet<string>): boolean {
    switch (op.op) {
        case "setText":
        case "patchText":
        case "patchMessage":
        case "setTranslation":
        case "begin":
            return locked.has(op.id);
        case "selectCandidate":
            return locked.has(op.messageId);
        case "setMessage":
            return locked.has(op.message.chatId!);
        case "remove":
            return op.ids.length === 1 && locked.has(op.ids[0]);
        default:
            return false;
    }
}

/**
 * The swaps of Undo Reroll in `ops`: the removal of a reply → the ops right after it, which bring an earlier turn back
 * with its variables. A reply of that turn holds what the removed one had cost.
 */
function replySwaps(ops: readonly ChatOp[]): Map<ChatOp, ChatOp[]> {
    const swaps = new Map<ChatOp, ChatOp[]>();
    ops.forEach((removal, index) => {
        if (removal.op !== "remove") return;
        const turn: Message[] = [];
        let end = index + 1;
        for (let op = ops[end]; op?.op === "append"; op = ops[++end]) {
            const { anchor } = op;
            if (turn.length > 0 && !("after" in anchor && turn.some(({ chatId }) => chatId === anchor.after))) break;
            turn.push(...op.messages);
        }
        if (!turn.some(({ discarded }) => discarded)) return;
        const next = ops[end];
        if (next?.op === "meta" && (next.merge?.scriptstate || next.mergeUnset?.scriptstate)) end += 1;
        swaps.set(removal, ops.slice(index + 1, end));
    });
    return swaps;
}

/**
 * The ops that fall with the `locked` messages: the by-id edits of those, and a swap that takes one of them away, with
 * the edits of the returning turn since. Beside the locked reply, what that one had cost would count twice, and the
 * variables of the other would replace its own.
 */
function opsLostWith(ops: readonly ChatOp[], locked: ReadonlySet<string>): Set<ChatOp> {
    const swaps = replySwaps(ops);
    const lost = new Set<ChatOp>();
    const gone = new Set(locked);
    for (const op of ops) {
        if (!targetsLocked(op, gone)) continue;
        lost.add(op);
        for (const returning of swaps.get(op) ?? []) {
            lost.add(returning);
            if (returning.op === "append") for (const { chatId } of returning.messages) gone.add(chatId!);
        }
    }
    return lost;
}

/**
 * A group the server refused because a generation job owns messages it touches (`locked`, the
 * conflict's `messageIds`): what falls with those messages (`opsLostWith`), also of the chat's newer unsent
 * work, is dropped, since a retry after the job would land over the finished reply. It counts as
 * discarded (the flush report and the reload notice), and the chat is marked stale, so it is read
 * whole once its remaining work has landed (the mirror then shows the server's message again; the
 * split itself leaves the held revision unchanged). Everything else (chat-level ops, a multi-id `remove`,
 * which needs the current revision, ops on other messages) stays on the retry-after-job path:
 * `kept` is requeued and `waiting` says whether the chat is to be blocked until the retry. With
 * nothing named, or nothing dropped, the whole group waits, as before. The sent group's sequence is
 * settled when none of it is kept; newer work keeps its own.
 */
function dropLockedEdits(
    group: SentChatGroup,
    locked: ReadonlySet<string>,
): { kept: ChatOp[]; refused: ChatOp[]; waiting: boolean } {
    const newer = pending.get(group.key);
    const lost = opsLostWith([...group.ops, ...(newer?.ops ?? [])], locked);
    if (lost.size === 0) {
        return { kept: group.ops, refused: [], waiting: true };
    }
    const removed = group.ops.filter((op) => lost.has(op));
    const kept = removed.length === 0 ? group.ops : group.ops.filter((op) => !lost.has(op));
    const newerKept = newer?.ops.filter((op) => !lost.has(op)) ?? [];
    if (conflictListener) {
        const removedPending = newer?.ops.filter((op) => lost.has(op)) ?? [];
        conflictListener({
            scope: "chat",
            target: group.key,
            layers: {
                ...(removed.length ? { resend: resendLayer({ ...group, ops: removed }) } : {}),
                ...(removedPending.length
                    ? {
                          pending: {
                              ops: journalOps(removedPending),
                              baseRevision: chatRevisions.get(group.key) ?? null,
                              groupId: newer!.groupId,
                          },
                      }
                    : {}),
            },
        });
    }
    discardSequence += 1;
    discarded.set(group.key, discardSequence);
    staleChats.add(group.key);
    if (kept.length === 0) {
        settleKey(group.key, group.seq);
    }
    if (newer) {
        newer.ops = newerKept;
        dirtyChatJournal(group.key, "pending");
        if (newerKept.length === 0 && !newer.create && !newer.resend && kept.length === 0) {
            pending.delete(group.key);
            settleKey(group.key, newer.seq);
        }
    }
    return { kept, refused: [...lost], waiting: kept.length > 0 || pending.has(group.key) };
}

/**
 * Requeues recovered groups: ordinary work is merged in front of the newer ops. A group sent or
 * repaired as a resend stays one (the 409 rolled it back unanswered, or recovery isolated it), as does
 * a create (a recognized create is settled, never requeued).
 */
function requeueRecovered(groups: readonly SentChatGroup[]) {
    for (const group of groups) {
        if (
            group.baseRevision !== null &&
            group.ops[0]?.op !== "create" &&
            !group.resent &&
            !pending.get(group.key)?.create
        ) {
            const newer = pending.get(group.key);
            pending.set(group.key, {
                characterId: group.characterId,
                chatId: group.chatId,
                groupId: group.groupId,
                create: false,
                resend: null,
                ops: [...group.ops, ...(newer?.ops ?? [])],
                seq: Math.max(group.seq, newer?.seq ?? 0),
            });
        } else {
            requeueChatWork({ groups: [group], orders: [] });
        }
    }
}

function discardChatWork(key: string, seq: number) {
    const highest = Math.max(seq, workSeq(key));
    pending.delete(key);
    inflight.delete(key);
    staleChats.delete(key);
    jobBlocked.delete(key);
    markDiscarded(key, highest);
}

/**
 * Discard local work and apply the server copy. If the server removed the character's only
 * remaining chat, the mirror keeps it marked absent until a refreshed list supplies its replacement.
 * With `discardUncommitted` (the user discarded a refused chat), a chat the server has no copy of and
 * this client holds no revision of is removed as well (`removeRemoteChat`); without it such a chat
 * stays, since its create may still be sent.
 */
export function acceptRemoteChat(
    server: RemoteChat,
    seq = 0,
    options: { group?: SentChatGroup; capture?: boolean; discardUncommitted?: boolean } = {},
) {
    const key = keyOf(server.characterId, server.id);
    if (options.capture !== false) captureChatConflict(key, { group: options.group, gone: server.revision === null });
    discardChatWork(key, seq);
    applyRemoteChat(server, true, options.discardUncommitted);
}

/**
 * Applies a server copy without settling or discarding any work (callers establish eligibility). A
 * loaded chat takes the copy; a member that is not loaded, or a chat new to the list, takes its
 * summary only (a server copy never loads a chat). A detached window copy's summary takes the
 * window's activity, never its last held row's. The copy is an authoritative read, so unlike a job's it
 * speaks for `hypaV3Data` too: without a projection of its own, one held is gone (the records are, or
 * another algorithm is selected). Feed locks reconcile from its stamped snapshot, with the
 * revision-based fallback only when the snapshot or stamp is absent. A copy the server no longer has
 * removes a member this client holds a revision of, and with `discardUncommitted` one it holds none
 * of (`removeRemoteChat`); a chat that stays a member afterwards asks for its character's chat list.
 */
function applyRemoteChat(server: RemoteChat, preserveTail = false, discardUncommitted = false) {
    const key = keyOf(server.characterId, server.id);
    if (server.revision !== null && retiredChat(key, server.revision)) return;
    const ref = { chaId: server.characterId, chatId: server.id };
    if (server.revision === null || !server.data) {
        if (isMember(ref)) removeRemoteChat(ref.chaId, ref.chatId, discardUncommitted);
        else dropChatRevision(key);
        if (isMember(ref)) requestChatListRefresh(ref.chaId);
        return;
    }
    staleChats.delete(key);
    dropFeedLocksOf(key, server.revision, server.streaming, server.readStamp);
    let survivingIds: Set<string> | undefined;
    if (findCharacter(server.characterId)) {
        if (!isMember(ref)) {
            insertSummary(
                server.characterId,
                memberIds(server.characterId).length,
                server.id,
                metaOf(server.data, true, server.window),
            );
        } else if (isLoaded(ref)) {
            const copy = server.window
                ? { data: server.data, window: server.window }
                : preserveTail
                  ? projectChatTail(ref, server.data)
                  : { data: server.data, window: undefined };
            messagePositions.drop(key);
            holdingOf(server.characterId).chats[slot(server.id)] = ownChatRead(copy.data, heldChat(ref));
            noteWindow(ref, copy.window);
            if (!server.window && copy.window && (copy.window.hasOlder || copy.window.hasNewer)) {
                survivingIds = messageIdSet(server.data.message);
            }
        } else {
            holdingOf(server.characterId).summaries[slot(server.id)] = metaOf(server.data, true, server.window);
        }
        installChatTrashState(ref, server.revision, server.trashedAt);
        changed(key);
        syncSelection(server.characterId);
        recordChatInstall(key);
    }
    holdChatRevision(key, server.revision);
    if (survivingIds) {
        notifyMessagesRemoved({ chaId: server.characterId, chatId: server.id, survivingIds });
    }
    remoteListener?.({ chaId: server.characterId, chatId: server.id });
}

/**
 * Whether a held chat may take a server copy now: no pending or in-flight work, generation of this
 * tab, deferral, quarantine, or unexpired retry block.
 */
function canRefreshChat(ref: ChatRef): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    return (
        !pending.has(key) &&
        !inflight.has(key) &&
        !isChatStreamedHere(ref) &&
        !deferred.has(key) &&
        !quarantined.has(key) &&
        !isJobBlocked(key)
    );
}

/** The stale and noticed chats as refs. */
function refreshMarks(): ChatRef[] {
    dropAnsweredNotices();
    return [...new Set([...staleChats, ...noticedChats.keys(), ...unknownTrashMarks])].map((key) => {
        const [chaId, chatId] = key.split("\u0000");
        return { chaId, chatId };
    });
}

/** Whether a refresh mark is of a member that is not loaded (refreshed through its character's summaries). */
function isUnloadedMember(ref: ChatRef): boolean {
    return isMember(ref) && !isLoaded(ref);
}

function isIdleChatRefresh(ref: ChatRef): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    return (staleChats.has(key) || noticedChats.has(key)) && canRefreshChat(ref) && !isUnloadedMember(ref);
}

function isIdleSummaryRefresh(ref: ChatRef): boolean {
    if (!isMember(ref) || !findCharacter(ref.chaId)) return false;
    if (unknownTrashMarks.has(keyOf(ref.chaId, ref.chatId))) return !isIdleChatRefresh(ref);
    return !isLoaded(ref) && canRefreshChat(ref) && canApplyRemoteCollection(ref.chaId);
}

/** Whether either idle refresh list has work, without building the lists or their union of marks. */
export function hasIdleRefresh(): boolean {
    // Like refreshMarks, settle all answered notices even when the first mark is eligible.
    dropAnsweredNotices();
    for (const marks of [staleChats, noticedChats.keys(), unknownTrashMarks]) {
        for (const key of marks) {
            const [chaId, chatId] = key.split("\u0000");
            const ref = { chaId, chatId };
            if (isIdleChatRefresh(ref) || isIdleSummaryRefresh(ref)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Stale and noticed chats eligible for an idle read inside the save cycle, never alongside a
 * batch: loaded ones (and ones no longer listed). A member that is not loaded is refreshed through
 * its character's summary list instead (`idleSummaryRefreshes`).
 */
export function idleChatRefreshes(): ChatRef[] {
    return refreshMarks().filter(isIdleChatRefresh);
}

/**
 * The characters whose summary list is to be read inside the save cycle: they have a stale or noticed
 * member that is not loaded and is idle here, and no order work (`canApplyRemoteCollection`).
 * A named read suffices for a member whose membership and order are still known.
 */
export function idleSummaryRefreshes(): string[] {
    const ids = new Set<string>();
    for (const ref of refreshMarks()) {
        if (isIdleSummaryRefresh(ref)) {
            ids.add(ref.chaId);
        }
    }
    return [...ids];
}

/** Only existing unloaded members need named reads; structural changes still read their collection. */
export function idleSummaryRefs(): ChatRef[] {
    return refreshMarks().filter((ref) => !isLoaded(ref) && isIdleSummaryRefresh(ref));
}

/** Install a named summary only while the read's membership, order and held copy still apply. */
export function applyNamedChatSummary(
    summary: ChatSummary,
    issuedRevision: string | undefined,
    order: string | null,
): boolean {
    const ref = { chaId: summary.characterId, chatId: summary.id };
    const key = keyOf(ref.chaId, ref.chatId);
    if (
        isLoaded(ref) ||
        !isIdleSummaryRefresh(ref) ||
        heldOrderRevision(ref.chaId) !== order ||
        latestChatRevision(key) !== issuedRevision ||
        !issuedRevision ||
        (compareRevision(summary.revision, issuedRevision) ?? -1) < 0 ||
        belowAckedRevision(key, summary.revision)
    )
        return false;
    holdingAt(ref.chaId)!.summaries[slot(ref.chatId)] = listedMeta(summary);
    installChatTrashState(ref, summary.revision, summary.trashedAt ?? null);
    holdChatRevision(key, summary.revision);
    staleChats.delete(key);
    settleNotice(key, summary.revision);
    changed(key);
    remoteListener?.(ref);
    scheduleTrim();
    return true;
}

/** The notice sequences of the refresh-marked chats of `chaIds`, taken when their summary lists are read. */
export function summaryRefreshNotices(chaIds: readonly string[]): Map<string, number> {
    const wanted = new Set(chaIds);
    const notices = new Map<string, number>();
    for (const [key, notice] of noticedChats) {
        if (wanted.has(key.split("\u0000")[0])) {
            notices.set(key, notice.seq);
        }
    }
    return notices;
}

/**
 * Ends the refresh marks of a character's idle unloaded members that its summary list, read after
 * those marks (`notices`: each mark's notice sequence when the read was issued) and applied, answers:
 * a member the list shows at or below its held revision (the list's newer summaries were adopted), or
 * one the list no longer has (its removal, or the list's last-chat rule, settles it; a replacement
 * comes with its own notice). A list older than the held order answers nothing; a notice that arrived
 * during the read, or announces a revision the held one does not cover, keeps its mark.
 */
export function settleSummaryRefresh(
    collection: { characterId: string; order: ChatOrderRecord | null; chats: readonly ListedChat[] },
    notices: ReadonlyMap<string, number>,
) {
    const chaId = collection.characterId;
    const heldOrder = orderRevisions.get(chaId);
    if (
        collection.order &&
        heldOrder !== undefined &&
        (compareRevision(collection.order.revision, heldOrder) ?? 0) < 0
    ) {
        return;
    }
    const byId = new Map(collection.chats.map((chat) => [chat.id, chat]));
    for (const id of memberIds(chaId)) {
        const ref = { chaId, chatId: id };
        const key = keyOf(chaId, id);
        if (!isUnloadedMember(ref) || !canRefreshChat(ref) || (!staleChats.has(key) && !noticedChats.has(key))) {
            continue;
        }
        const record = byId.get(id);
        const heldRevision = chatRevisions.get(key);
        const covers = (revision: string) =>
            heldRevision !== undefined && (compareRevision(revision, heldRevision) ?? 1) <= 0;
        if (record && (!covers(record.revision) || ackedRevisions.has(key))) {
            // Not adopted, or the held copy is older than an acknowledgement of this client's edit.
            continue;
        }
        staleChats.delete(key);
        const notice = noticedChats.get(key);
        if (
            notice &&
            notice.seq <= (notices.get(key) ?? 0) &&
            (notice.revision === null || !record || covers(notice.revision))
        ) {
            noticedChats.delete(key);
        }
    }
    scheduleTrim();
}

/** The sequence of a chat's latest notice (0 without one), taken before its read for `finishIdleChatRefresh`. */
export function chatNoticeSeq(ref: ChatRef): number {
    return noticedChats.get(keyOf(ref.chaId, ref.chatId))?.seq ?? 0;
}

/** The manifest and notice captured when an idle row read is issued. */
export type IdleChatRows = { revision: string; rows: ChatRowsManifest; notice: number };

/** The slice each refresh request was built for (`chatRefreshWindow`), checked when its answer installs. */
const refreshViews = new WeakMap<ChatWindowRequest, SliceView>();

/**
 * The bounded refresh of a held window, with the held window's omitted metadata so hydrated maps
 * stay fresh and omitted ones stay out. A live tail reads from its first held row through the newest
 * row: the server admits up to 2000 rows while that row survives and the newest 80 when it is gone.
 * A detached older window reads forward from its first held row (from its start index when that row
 * is gone) and keeps its length. A complete or unloaded chat has no window request.
 */
export function chatRefreshWindow(ref: ChatRef): ChatWindowRequest | undefined {
    const state = chatWindow(ref);
    const chat = heldChat(ref);
    if (!state || !chat) return undefined;
    const first = chat.message[0]?.chatId;
    const target = { characterId: ref.chaId, id: ref.chatId };
    const omitMeta = [...state.omittedMeta];
    const request: ChatWindowRequest = state.hasNewer
        ? {
              ...target,
              ...(first ? { fromMessageId: first } : {}),
              startIndex: state.startIndex,
              limit: Math.min(2000, Math.max(80, chat.message.length)),
              omitMeta,
          }
        : first
          ? { ...target, tailFromMessageId: first, omitMeta }
          : { ...target, limit: Math.min(2000, chat.message.length + 80), omitMeta };
    refreshViews.set(request, sliceView(ref));
    return request;
}

/**
 * What a window refresh's answer is installed against: the request it was read for
 * (`chatRefreshWindow`), and the named summaries the same read answered (absent when the server
 * answered none).
 */
export type ChatWindowRefreshContext = {
    request?: ChatWindowRequest;
    summaries?: ResourceReadRefsResult["chatSummaries"];
};

/**
 * Turns a window refresh's answer into the copy to install, or null when it must not install: the
 * held slice is no longer the one the request was built for, the chat became a complete mirror
 * meanwhile (marked stale, so it is read whole next), the answer omits metadata hydrated meanwhile,
 * or a detached answer's summary is missing or of another revision. An idle refresh at the held body
 * revision keeps the hydrated field instead; a deferred reload never does, since it discards local
 * work the held field may carry. A held live tail keeps its first row when the answer starts before
 * it; a detached answer installs as returned, with the summary's tail time and preview.
 */
function windowRefreshCopy(
    server: ChatWindowReadResult,
    readStamp: number,
    context: ChatWindowRefreshContext,
    deferredReload: boolean,
): RemoteChat | null {
    if (!("totalMessages" in server)) return { ...server, readStamp };
    let { startIndex, hasOlder } = server;
    const { totalMessages, hasNewer, memoCount, oocCount } = server;
    let omittedMeta = server.omittedMeta;
    const ref = { chaId: server.characterId, chatId: server.id };
    const key = keyOf(ref.chaId, ref.chatId);
    const held = heldChat(ref);
    const state = held && windowStates.get(held);
    let data = server.data as Chat;
    if (held && !state && (hasOlder || hasNewer || omittedMeta.length > 0)) {
        staleChats.add(key);
        return null;
    }
    const view = context.request && refreshViews.get(context.request);
    if (view && !sameSliceView(ref, view)) return null;
    const hydrated = state ? omittedMeta.filter((field) => !state.omittedMeta.includes(field)) : [];
    if (held && hydrated.length > 0) {
        if (deferredReload) return null;
        if (server.revision !== chatRevisions.get(key) || !canRefreshChat(ref)) {
            staleChats.add(key);
            return null;
        }
        data = { ...data };
        for (const field of hydrated) {
            if (held[field] === undefined) delete data[field];
            else Object.assign(data, { [field]: held[field] });
        }
        omittedMeta = omittedMeta.filter((field) => !hydrated.includes(field));
    }
    const first = state && !state.hasNewer ? held?.message[0]?.chatId : undefined;
    const offset = first ? data.message.findIndex((message) => message.chatId === first) : -1;
    // An answer that starts before the first held row keeps the reader's loaded history as it was.
    if (offset > 0) {
        data = { ...data, message: data.message.slice(offset) };
        startIndex += offset;
        hasOlder = startIndex > 0;
    }
    const window: WindowState = { startIndex, totalMessages, hasOlder, hasNewer, omittedMeta, memoCount, oocCount };
    if (hasNewer && context.summaries !== undefined) {
        const summary = context.summaries.find((entry) => entry.characterId === ref.chaId && entry.id === ref.chatId);
        // Another revision's tail time and preview never attach to this window.
        if (!summary || summary.revision !== server.revision) return null;
        if ("lastMessageAt" in summary) window.lastMessageAt = summary.lastMessageAt;
        if ("lastMessagePreview" in summary) window.lastMessagePreview = summary.lastMessagePreview;
    }
    return { ...server, data, readStamp, window };
}

/** Window answers use the same notice, revision, trash, and read-stamp admission as whole idle reads. */
export function finishIdleChatWindowRefresh(
    server: ChatWindowReadResult,
    readStamp: number,
    notice = 0,
    issued?: string | null,
    context: ChatWindowRefreshContext = {},
): boolean {
    const copy = windowRefreshCopy(server, readStamp, context, false);
    return copy !== null && finishIdleChatRefresh(copy, notice, issued);
}

/**
 * Deferred refreshes capture and discard work even when their replacement is a window. An answer that
 * must not install (`windowRefreshCopy`) keeps the deferral for the next read.
 */
export function finishDeferredChatWindowReload(
    server: ChatWindowReadResult,
    readStamp: number,
    context: ChatWindowRefreshContext = {},
): string | null {
    const copy = windowRefreshCopy(server, readStamp, context, true);
    return copy === null ? null : finishDeferredReload(copy);
}

/** A noticed manifest still applies only to the loaded, idle, non-stale copy at its exact base. */
export function idleChatRows(ref: ChatRef): IdleChatRows | undefined {
    const key = keyOf(ref.chaId, ref.chatId);
    const notice = noticedChats.get(key);
    if (
        !notice?.rows ||
        notice.revision === null ||
        (notice.rows.changed.length === 0 && notice.rows.meta.length === 0) ||
        !isLoaded(ref) ||
        !canRefreshChat(ref) ||
        staleChats.has(key) ||
        chatRevisions.get(key) !== notice.rows.baseRevision
    )
        return undefined;
    return { revision: notice.revision, rows: notice.rows, notice: notice.seq };
}

/**
 * Completes a row read only for the notice captured at issue, checking every requested row before
 * the staged feed-patch installer runs. A miss keeps the notice and read stamp for a chat-refresh
 * fallback. Success retires only that notice, and leaves job hydration and locks alone.
 */
export function finishIdleChatRows(
    ref: ChatRef,
    request: IdleChatRows,
    server: ChatRowsReadResult | undefined,
    readStamp: number,
): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    const current = idleChatRows(ref);
    if (
        !current ||
        current.notice !== request.notice ||
        current.rows !== request.rows ||
        !server ||
        "moved" in server ||
        server.revision !== request.revision ||
        server.characterId !== ref.chaId ||
        server.id !== ref.chatId ||
        !Array.isArray(server.rows)
    )
        return false;
    const fields = server.metaFields;
    const names = new Set(request.rows.meta);
    if (fields !== undefined) {
        if (
            !isPlainRecord(fields) ||
            !isPlainRecord(fields.set) ||
            !Array.isArray(fields.remove) ||
            fields.merge ||
            fields.mergeUnset
        )
            return false;
        for (const name of [...Object.keys(fields.set), ...fields.remove]) {
            if (!names.delete(name)) return false;
        }
    }
    if (names.size > 0) return false;
    const missing = new Set(request.rows.changed);
    if (server.rows.length !== missing.size) return false;
    for (const row of server.rows) {
        if (!row || !missing.delete(row.id) || !isPlainRecord(row.message) || row.message.chatId !== row.id)
            return false;
    }
    if (
        missing.size > 0 ||
        !applyRemoteChatPatch(ref, server.revision, {
            baseRevision: request.rows.baseRevision,
            count: request.rows.count,
            removed: request.rows.removed,
            messages: server.rows.map(({ after, message }) => ({ after, message })),
            ...(server.metaFields !== undefined ? { metaFields: server.metaFields } : {}),
        })
    )
        return false;
    if (noticedChats.get(key)?.seq === request.notice) noticedChats.delete(key);
    if (laterIdleReadOut(key, readStamp)) staleChats.add(key);
    return true;
}

/**
 * Rechecks eligibility after the read's await; busy chats retain their refresh mark for later. A
 * notice that arrived during the read (a later sequence than `notice`) keeps its mark: the read
 * may predate the change it announced. A chat the read found gone is removed only if the revision
 * held when the read was issued (`issued`) is still the held one (a job's chat event may have
 * installed a newer copy meanwhile: the mark stays and the chat is read again); it is removed
 * without creating a replacement chat (that would be a write), and the last chat of a character is
 * left in place for the writer's own new chat to replace through the character's chat list.
 */
export function finishIdleChatRefresh(server: RemoteChat, notice = 0, issued?: string | null): boolean {
    const key = keyOf(server.characterId, server.id);
    if (!staleChats.has(key) && !noticedChats.has(key) && !unknownTrashMarks.has(key)) {
        laterIdleReadOut(key, server.readStamp);
        return false;
    }
    const taken = adoptChatRead(server, notice, issued, true);
    if (taken && server.revision !== null && laterIdleReadOut(key, server.readStamp)) {
        // A later read of this chat is out: the copy that took may predate what that read was asked
        // for (a job's end), so the mark stays for its copy.
        staleChats.add(key);
    }
    return taken;
}

/**
 * Whether an idle read of the chat issued after the one `readStamp` answers is still out; the newest
 * read's answer ends the bookkeeping, whether or not its copy took.
 */
function laterIdleReadOut(key: string, readStamp: number | undefined): boolean {
    const newest = idleReadStamps.get(key);
    if (newest === undefined || readStamp === undefined) {
        return false;
    }
    if (newest <= readStamp) {
        idleReadStamps.delete(key);
        return false;
    }
    return true;
}

/** The newest idle read stamp issued per chat (`noteIdleChatRead`), until that read answers. */
const idleReadStamps = new Map<string, number>();

/**
 * An idle read of the chat was issued with `readStamp` (`readIdleChats`): an earlier read's copy that
 * takes before this one answers leaves the stale mark, so this read's copy, asked for later, can take
 * too (`finishIdleChatRefresh` adopts only a stale or noticed chat).
 */
export function noteIdleChatRead(ref: ChatRef, readStamp: number): void {
    const key = keyOf(ref.chaId, ref.chatId);
    if ((idleReadStamps.get(key) ?? 0) < readStamp) {
        idleReadStamps.set(key, readStamp);
    }
}

/** Applies a chat read by ref under the idle refresh's safeguards (`finishIdleChatRefresh`, without its mark). */
function adoptChatRead(
    server: RemoteChat,
    notice: number,
    issued: string | null | undefined,
    preserveTail = false,
): boolean {
    const key = keyOf(server.characterId, server.id);
    if (server.revision !== null && retiredChat(key, server.revision)) return false;
    if (server.revision !== null)
        installChatTrashState({ chaId: server.characterId, chatId: server.id }, server.revision, server.trashedAt);
    if (!canRefreshChat({ chaId: server.characterId, chatId: server.id })) {
        return false;
    }
    const heldRevision = chatRevisions.get(key);
    if (
        server.revision !== null &&
        heldRevision !== undefined &&
        server.revision !== heldRevision &&
        (compareRevision(server.revision, heldRevision) ?? -1) < 0
    ) {
        // A read older than a hydration that arrived meanwhile.
        return false;
    }
    if (server.revision !== null && belowAckedRevision(key, server.revision)) {
        // A read issued before an acknowledgement of this client's edit came back (a stale one, so
        // the held base is older): the copy lacks that edit. The marks stay for a newer read.
        return false;
    }
    if (server.revision === null && issued !== undefined && (latestChatRevision(key) ?? null) !== issued) {
        return false;
    }
    if ((noticedChats.get(key)?.seq ?? 0) <= notice || server.revision === null) {
        noticedChats.delete(key);
    }
    if (server.revision === null) {
        return removeRemoteChat(server.characterId, server.id);
    }
    applyRemoteChat(server, preserveTail);
    return true;
}

/** Record the removed incarnation before draft listeners see its removal. */
function recordRemoval(ref: ChatRef, revision: string) {
    const key = keyOf(ref.chaId, ref.chatId);
    if (retiredChat(key, revision)) return false;
    deletedRevisions.set(key, revision);
    unknownTrashMarks.delete(key);
    return true;
}

/** A delete answer names its pre-deletion incarnation. A later local create has no such revision. */
export function settleDeletedChat(ref: ChatRef, revision: string) {
    const key = keyOf(ref.chaId, ref.chatId);
    const current = latestChatRevision(key);
    if (
        !current ||
        !chatRevisions.has(key) ||
        pending.get(key)?.create ||
        !isMember(ref) ||
        retiredChat(key, revision) ||
        (compareRevision(revision, current) ?? -1) < 0 ||
        parseRevisionToken(revision)?.seq !== parseRevisionToken(current)?.seq
    )
        return;
    removeRemoteChat(ref.chaId, ref.chatId);
    if (isMember(ref)) void refreshChatEntry(ref).catch(() => requestChatListRefresh(ref.chaId));
}

/**
 * Removes a chat another writer deleted, found by an idle read: no replacement chat is created and
 * nothing is queued. The character's only chat stays (its writer created another one, which its chat
 * list brings, and the list then drops this one). A member this client holds no revision of stays:
 * the server never had it, and its create may still be sent.
 *
 * With `discardUncommitted` (the user discarded a refused chat) such a never-saved member is removed,
 * whatever the number of chats. No writer deleted it, so there is no incarnation to record, and no
 * list will bring a replacement: a character left without chats gets its first chat in the same step
 * (`ensureChat`, which queues that chat's create and selects it). The removal then asks for the
 * character's chat list, because creates wait until a list read supplies the order revision of a
 * character none of whose chats was saved (`isCharacterKnown`).
 */
function removeRemoteChat(chaId: string, chatId: string, discardUncommitted = false) {
    const key = keyOf(chaId, chatId);
    staleChats.delete(key);
    dropFeedLocksOf(key, null);
    const ids = findCharacter(chaId) ? memberIds(chaId) : [];
    const index = ids.indexOf(chatId);
    const revision = latestChatRevision(key);
    if (index === -1) return false;
    if (revision ? !recordRemoval({ chaId, chatId }, revision) : !discardUncommitted) return false;
    noticedChats.delete(key);
    if (revision && ids.length === 1) {
        absentChats.add(key);
        trashMarks[key] = "absent";
        membershipVersions.set(chaId, ++membershipVersionCounter);
    } else {
        removeChat(chaId, chatId);
        dropChatRevision(key);
        changed(key);
        if (!revision) ensureChat(chaId);
    }
    syncSelection(chaId);
    notifyRemoval({ chaId, chatId });
    remoteListener?.({ chaId, chatId });
    if (!revision) requestChatListRefresh(chaId);
    return true;
}

/** The held chat revisions by character, used as a collection read's deletion fence. */
export function heldChatRevisionsByCharacter(chaIds: readonly string[]): Map<string, Map<string, string>> {
    const byCharacter = new Map(chaIds.map((chaId) => [chaId, new Map<string, string>()]));
    for (const [key, revision] of chatRevisions) {
        byCharacter.get(key.slice(0, key.indexOf("\u0000")))?.set(key, latestChatRevision(key) ?? revision);
    }
    return byCharacter;
}

/** A queued or in-flight delete of this chat (the mirror no longer shows it). */
function hasUnsentDelete(key: string): boolean {
    return queuesDelete(pending.get(key)) || !!inflight.get(key)?.ops.some((op) => op.op === "delete");
}

/** Drops a chat's notice once `revision` covers what it announced. */
function settleNotice(key: string, revision: string) {
    const notice = noticedChats.get(key);
    if (notice && notice.revision !== null && (compareRevision(notice.revision, revision) ?? 1) <= 0) {
        noticedChats.delete(key);
    }
}

/**
 * A notice whose revision this client now holds (its own save landed, or a job's chat event applied
 * it) needs no read: dropped, unless the chat waits for an idle read anyway (`staleChats`).
 */
function dropAnsweredNotices() {
    for (const [key, notice] of noticedChats) {
        const heldRevision = chatRevisions.get(key);
        if (
            notice.revision !== null &&
            heldRevision !== undefined &&
            !staleChats.has(key) &&
            (compareRevision(notice.revision, heldRevision) ?? 1) <= 0
        ) {
            noticedChats.delete(key);
        }
    }
}

/**
 * A feed entry's summary knowledge for a member held only as its summary (not loaded): with
 * `summary` (the chat's summary at `revision`), that summary is held; with `summaryBase` equal to
 * the held revision, the held summary is still the chat's. Either way the chat's held revision
 * becomes `revision` and its notice is settled, with no summary list read. Only that summary and
 * revision change (membership, order, and order work are left alone). False, for the ordinary
 * notice: a loaded chat, a revision that is not newer, local work or a generation of this tab
 * (`canRefreshChat`), a chat marked stale, a revision below an acknowledgement of this client's
 * edit, a `summary` of another chat or revision, or a `summaryBase` that is not the held revision.
 */
function applyRemoteSummary(
    ref: ChatRef,
    revision: string,
    known: { summary?: ChatSummary; summaryBase?: string },
): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    const heldRevision = chatRevisions.get(key);
    if (
        !isMember(ref) ||
        isLoaded(ref) ||
        heldRevision === undefined ||
        (compareRevision(revision, heldRevision) ?? 0) <= 0 ||
        !canRefreshChat(ref) ||
        staleChats.has(key) ||
        belowAckedRevision(key, revision)
    ) {
        return false;
    }
    const summary: unknown = known.summary;
    if (summary !== undefined) {
        if (
            !isPlainRecord(summary) ||
            summary.characterId !== ref.chaId ||
            summary.id !== ref.chatId ||
            summary.revision !== revision
        ) {
            return false;
        }
        holdingAt(ref.chaId)!.summaries[slot(ref.chatId)] = listedMeta(summary as ChatSummary);
    } else if (known.summaryBase !== heldRevision) {
        return false;
    }
    holdChatRevision(key, revision);
    settleNotice(key, revision);
    changed(key);
    remoteListener?.(ref);
    return true;
}

/**
 * A live update says the server committed this chat at `revision` (null: deleted). A chat the mirror
 * holds at an older revision is read again once it is idle here (no local work, generation, retry
 * block, deferral, or quarantine; `idleChatRefreshes`); a notice at or below the held revision is
 * dropped (this tab's own save, or a job's chat event that applied it first). A chat the mirror does
 * not hold, of a character it holds, is a new chat: `"collection"` asks for the character's chat list
 * (`applyRemoteCollection`). A member that is not loaded is noticed too and also answers
 * `"noticed"`: a named summary read refreshes it, unless the entry's
 * summary knowledge (`known`: `summary` or `summaryBase`) settles it at once (`applyRemoteSummary`).
 * An optional by-id change (`patch`: a `ChatPatchBody`, `ChatDeltaBody`, or `ChatRowDeltaBody`)
 * applies without a notice or read only to a loaded, idle, non-stale chat held at exactly its base
 * revision. A miss follows the ordinary notice path. A row manifest is kept with that notice only
 * under the same eligibility checks; the idle read rechecks them before requesting named rows.
 * Nothing is queued or discarded.
 */
export function noteRemoteChat(
    ref: ChatRef,
    revision: string | null,
    patch?: ChatPatchBody | ChatDeltaBody | ChatRowDeltaBody,
    known?: { summary?: ChatSummary; summaryBase?: string; trashedAt?: number | null },
    rows?: ChatRowsManifest,
    characterIndexHint?: number,
): "noticed" | "collection" | "ignored" {
    const key = keyOf(ref.chaId, ref.chatId);
    missedEnds.delete(key);
    if (!findCharacter(ref.chaId, characterIndexHint)) {
        return "ignored";
    }
    const heldRevision = chatRevisions.get(key);
    if (revision === null ? trashMarks[key] === "absent" : retiredChat(key, revision)) return "ignored";
    if (!isMember(ref)) {
        return revision === null || heldRevision !== undefined ? "ignored" : "collection";
    }
    if (heldRevision === undefined) {
        // A chat this client created and has not saved yet: its own save settles it.
        return "ignored";
    }
    if (revision !== null) {
        const summary = known?.summary;
        const valid =
            summary?.id === ref.chatId &&
            summary.characterId === ref.chaId &&
            summary.revision === revision &&
            typeof summary.name === "string" &&
            Number.isFinite(summary.fmIndex);
        installChatTrashState(
            ref,
            revision,
            known?.trashedAt !== undefined ? known.trashedAt : valid ? (summary.trashedAt ?? null) : undefined,
        );
    }
    if (revision !== null && (compareRevision(revision, heldRevision) ?? 0) <= 0) {
        return "ignored";
    }
    if (revision !== null && patch && applyRemoteChatPatch(ref, revision, patch)) {
        return "ignored";
    }
    if (revision !== null && known && applyRemoteSummary(ref, revision, known)) {
        return "ignored";
    }
    noticeSeq += 1;
    const manifest =
        revision !== null &&
        rows &&
        isLoaded(ref) &&
        canRefreshChat(ref) &&
        !staleChats.has(key) &&
        heldRevision === rows.baseRevision
            ? rows
            : undefined;
    noticedChats.set(key, { seq: noticeSeq, revision, ...(manifest ? { rows: manifest } : {}) });
    notifyWork();
    return revision !== null || isLoaded(ref) ? "noticed" : "collection";
}

/** The chat-order revision this client holds for a character, or null (read only). */
export function heldOrderRevision(chaId: string): string | null {
    return orderRevisions.get(chaId) ?? null;
}

/** Every chat this client holds a revision for (the live-update reconcile compares them). */
export function heldChatRefs(): { ref: ChatRef; revision: string }[] {
    return [...chatRevisions].map(([key, revision]) => {
        const [chaId, chatId] = key.split("\u0000");
        return { ref: { chaId, chatId }, revision };
    });
}

/** Whether a character's chat list can take a live update now: no order work pending or in flight. */
export function canApplyRemoteCollection(chaId: string): boolean {
    return !pendingOrders.has(chaId) && !inflightOrders.has(chaId) && !recoveringOrders.has(chaId);
}

export function chatCollectionIsCurrent(
    collection: { characterId: string; chats: readonly ListedChat[] },
    issued?: ReadonlyMap<string, string>,
): boolean {
    if (collection.chats.some((row) => retiredChat(keyOf(collection.characterId, row.id), row.revision))) return false;
    if (!issued) return true;
    const listed = new Set(collection.chats.map((row) => row.id));
    return memberIds(collection.characterId).every((id) => {
        const key = keyOf(collection.characterId, id);
        return listed.has(id) || !chatRevisions.has(key) || issued.get(key) === latestChatRevision(key);
    });
}

function installCollectionMarks(chaId: string, records: readonly ListedChat[]) {
    for (const record of records) {
        if (record.characterId === chaId)
            installChatTrashState({ chaId, chatId: record.id }, record.revision, record.trashedAt ?? null);
    }
}

/**
 * Applies a character's chat list from a live update (another writer created, deleted, or reordered
 * its chats), keeping local work except for the reorder below: callers check
 * `canApplyRemoteCollection`, and an older order than the held one is ignored. The list's chats are
 * whole chats or summaries (the save loop reads summaries). A chat with unsent or in-flight work, a
 * running generation, a deferral, or a quarantine keeps its local copy; a chat deleted here and not
 * yet on the server stays out; a local chat not on the server yet stays (after the server's). An
 * idle local chat the server no longer has is removed, only while its held revision is the one in
 * `issued` (the revisions held when the list was read). A newer server chat that is not loaded here
 * (or new to the list) takes the summary and revision; a loaded one takes a whole chat when the
 * list has it, else keeps its copy and held revision and is marked stale (the next cycle reads it
 * whole). A kept chat with a held revision the list lacks, and a held chat deleted here whose delete
 * is not acknowledged, are marked as gone from the server's order (`absentChats`): reorders leave
 * them out. A chat's notice is dropped only when the adopted state covers it. Nothing is queued.
 * Returns false when the character's order work is busy or a held chat the list lacks changed while
 * it was read (`issued`; the caller reads the list again later). A list that would empty the
 * character's chats is left as it is; an empty list on both sides holds its order, so this client's
 * chat is saved.
 *
 * With `keepPendingOrder` (the membership refresh after this client's own acknowledgement), a queued
 * reorder does not refuse the list: the chats this client listed keep its order, the chats new to it
 * follow in the server's order, and the reorder stays queued, so it is sent next on the new order
 * revision as a permutation of the server's list. When a chat this client keeps and holds a revision
 * of is missing from the server's list, the reorder (arranged with that chat still listed) is
 * discarded and reported as `chats/<characterId>` (the caller shows the notice), and the
 * server's order and revision are adopted. An order in flight still refuses.
 */
export function applyRemoteCollection(
    collection: {
        characterId: string;
        order: ChatOrderRecord | null;
        chats: readonly ListedChat[];
    },
    issued?: ReadonlyMap<string, string>,
    options: { keepPendingOrder?: boolean } = {},
): boolean {
    const chaId = collection.characterId;
    if (!chatCollectionIsCurrent(collection)) return false;
    installCollectionMarks(chaId, collection.chats);
    const rebase =
        options.keepPendingOrder === true &&
        pendingOrders.has(chaId) &&
        !inflightOrders.has(chaId) &&
        !recoveringOrders.has(chaId);
    if (!canApplyRemoteCollection(chaId) && !rebase) {
        return false;
    }
    if (!collection.order || !findCharacter(chaId)) {
        return true;
    }
    const heldOrder = orderRevisions.get(chaId);
    if (parseRevisionToken(heldOrder) && (compareRevision(collection.order.revision, heldOrder) ?? -1) < 0) {
        return true;
    }
    const byId = new Map(collection.chats.map((chat) => [chat.id, chat]));
    const localIds = memberIds(chaId);
    const next: ChatEntry[] = [];
    const placed = new Set<string>();
    const adopted: { key: string; revision: string; whole: boolean }[] = [];
    const outdated: string[] = [];
    for (const id of collection.order.ids) {
        const record = byId.get(id);
        if (!record || record.characterId !== chaId || placed.has(id)) {
            continue;
        }
        placed.add(id);
        const key = keyOf(chaId, id);
        const mine = entryAt(chaId, id);
        const heldRevision = chatRevisions.get(key);
        if (!mine && hasUnsentDelete(key)) {
            // Deleted here, not yet on the server: stays out of the mirror (its delete settles it).
            continue;
        }
        if (mine && (!canRefreshChat({ chaId, chatId: id }) || pending.get(key)?.create)) {
            next.push(mine);
            continue;
        }
        if (
            mine &&
            ((heldRevision !== undefined && (compareRevision(record.revision, heldRevision) ?? 0) <= 0) ||
                belowAckedRevision(key, record.revision))
        ) {
            // Below an acknowledgement of this client's edit, the copy lacks it: the chat keeps its
            // copy and its stale mark.
            next.push(mine);
            continue;
        }
        const data = listedData(record);
        if (mine?.chat && !data) {
            // A newer summary of a loaded chat: the copy is not replaced by less than a whole chat.
            next.push(mine);
            outdated.push(key);
            continue;
        }
        next.push(mine?.chat && data ? { id, chat: data } : { id, meta: listedMeta(record) });
        adopted.push({ key, revision: record.revision, whole: !!(mine?.chat && data) });
    }
    const removed: string[] = [];
    const absent: string[] = [];
    const local = new Set(localIds);
    const prefix = `${chaId}\u0000`;
    for (const id of localIds) {
        if (placed.has(id)) {
            continue;
        }
        const key = keyOf(chaId, id);
        if (!chatRevisions.has(key)) {
            // Not on the server yet: kept; its own save settles it.
            next.push(entryAt(chaId, id)!);
            continue;
        }
        if (issued && issued.get(key) !== latestChatRevision(key)) {
            // A newer copy arrived while the list was read (a job's chat event, an acknowledgement):
            // the list may predate it, so neither a removal nor an absence follows from it. Read the
            // list again.
            return false;
        }
        if (!canRefreshChat({ chaId, chatId: id })) {
            // Busy here: kept, its own save (or a conflict) settles it; the server's order no longer
            // holds it (`absentChats`).
            next.push(entryAt(chaId, id)!);
            absent.push(key);
            continue;
        }
        removed.push(key);
    }
    for (const key of chatRevisions.keys()) {
        const id = key.slice(prefix.length);
        if (!key.startsWith(prefix) || placed.has(id) || local.has(id)) {
            continue;
        }
        // Held but no longer in the mirror (deleted here, the delete not acknowledged): the server's
        // order does not hold it either, so a reorder need not wait for that delete.
        if (issued && issued.get(key) !== latestChatRevision(key)) {
            return false;
        }
        absent.push(key);
    }
    if (next.length === 0) {
        // Every chat is gone on the server (the writer's own new chat follows in a later change):
        // the list is left as it is rather than creating a chat here, which would be a write. A
        // character with no chats on either side (another writer created it without one) has its
        // empty order held, so the chat this client gives it can be saved.
        if (localIds.length === 0) {
            orderRevisions.set(chaId, collection.order.revision);
        }
        for (const key of removed) {
            removeRemoteChat(chaId, key.slice(prefix.length));
        }
        return true;
    }
    let entries = next;
    if (rebase) {
        if (next.some((entry) => !placed.has(entry.id) && chatRevisions.has(keyOf(chaId, entry.id)))) {
            captureQueuedOrder(chaId);
            markOrderDiscarded(chaId, pendingOrders.get(chaId)!);
            pendingOrders.delete(chaId);
            lostOrderAttempts.delete(chaId);
        } else {
            const localIndex = new Map(localIds.map((id, index) => [id, index]));
            entries = [
                ...next
                    .filter((entry) => localIndex.has(entry.id))
                    .sort((a, b) => localIndex.get(a.id)! - localIndex.get(b.id)!),
                ...next.filter((entry) => !localIndex.has(entry.id)),
            ];
        }
    }
    orderRevisions.set(chaId, collection.order.revision);
    for (const id of placed) {
        absentChats.delete(keyOf(chaId, id));
    }
    for (const key of absent) {
        absentChats.add(key);
    }
    for (const { key, revision } of adopted) {
        holdChatRevision(key, revision);
        staleChats.delete(key);
        settleNotice(key, revision);
        changed(key);
    }
    for (const key of outdated) {
        staleChats.add(key);
    }
    const removals: ChatRef[] = [];
    for (const key of removed) {
        const ref = { chaId, chatId: key.slice(prefix.length) };
        if (recordRemoval(ref, latestChatRevision(key)!)) removals.push(ref);
        dropChatRevision(key);
        staleChats.delete(key);
        noticedChats.delete(key);
        changed(key);
    }
    setChatList(chaId, entries);
    for (const ref of removals) notifyRemoval(ref);
    for (const { key, whole } of adopted) {
        if (whole) recordChatInstall(key);
    }
    installCollectionMarks(chaId, collection.chats);
    mutationToken += 1;
    syncSelection(chaId);
    remoteListener?.({ chaId, chatId: "" });
    if (outdated.length > 0) {
        notifyWork();
    }
    return true;
}

/**
 * Replaces a character's chat list with the server's (an order conflict, a chat another tab deleted,
 * or a character the mirror learns about): the server order and chats (whole chats or summaries). A
 * chat with unsent or in-flight work or a running generation keeps its local copy; an unresolved
 * create keeps its exact resend until answered; a never-sent local chat stays (after the server's).
 * A local chat the server no longer has is dropped with its work, unless a generation runs in it
 * (its reload waits). An idle chat takes the server's state: a whole chat when it is loaded and the
 * list has one, the summary and revision when it is not loaded (or new to the list); a loaded chat the list gives
 * only a newer summary of keeps its copy and held revision and is marked stale (read whole next).
 * A kept chat with a held revision the list lacks (quarantined, a create, streamed here), and a held
 * chat deleted here whose delete is not acknowledged, are marked as gone from the server's order
 * (`absentChats`): reorders leave them out. A conflicting reorder settles quietly when its sent
 * vector equals the server's. If the server instead holds a kept vector from a lost answer, matching
 * older sequences settle quietly and the latest reorder stays queued on the learned revision, in
 * local order. A newer reorder already queued behind a conflict keeps its own sequence and local order.
 * Other queued reorders and a dropped chat's work count as discarded (`markOrderDiscarded`,
 * `markDiscarded`: the flush and `MutationScope` reports); returns whether there was any.
 * A dropped idle chat discards nothing.
 */
export function acceptRemoteCollection(
    collection: {
        characterId: string;
        order: ChatOrderRecord | null;
        chats: readonly ListedChat[];
    },
    options: { captureOrder?: boolean } = {},
): boolean {
    const chaId = collection.characterId;
    if (!chatCollectionIsCurrent(collection)) return false;
    installCollectionMarks(chaId, collection.chats);
    const character = findCharacter(chaId);
    const recoveringOrder = recoveringOrders.get(chaId);
    let orderSeq = pendingOrders.get(chaId);
    const lostAttempts = lostOrderAttempts.get(chaId);
    lostOrderAttempts.delete(chaId);
    if (!collection.order || !character) {
        if (orderSeq === undefined && !recoveringOrder) {
            return false;
        }
        if (options.captureOrder !== false) {
            captureQueuedOrder(chaId);
            captureSentOrder(recoveringOrder);
        }
        markOrderDiscarded(chaId, Math.max(orderSeq ?? 0, recoveringOrder?.seq ?? 0));
        pendingOrders.delete(chaId);
        recoveringOrders.delete(chaId);
        return true;
    }
    let discardedWork = false;
    if (recoveringOrder) {
        const serverIds = collection.order.ids;
        const matchingLost = lostAttempts?.filter((attempt) => sameOrderIds(attempt.ids, serverIds));
        if (sameOrderIds(recoveringOrder.ids, serverIds)) {
            settleOrder(chaId, recoveringOrder.seq);
        } else if (matchingLost?.length) {
            for (const attempt of matchingLost) {
                if (attempt.seq < recoveringOrder.seq) settleOrder(chaId, attempt.seq);
            }
            if (orderSeq === undefined || orderSeq < recoveringOrder.seq) {
                orderSeq = recoveringOrder.seq;
                pendingOrders.set(chaId, orderSeq);
            }
        } else {
            if (options.captureOrder !== false) captureSentOrder(recoveringOrder);
            markOrderDiscarded(chaId, recoveringOrder.seq);
            discardedWork = true;
        }
        recoveringOrders.delete(chaId);
    } else if (orderSeq !== undefined) {
        if (options.captureOrder !== false) captureQueuedOrder(chaId);
        markOrderDiscarded(chaId, orderSeq);
        pendingOrders.delete(chaId);
        discardedWork = true;
    }
    // The list cannot establish whether a parked group landed; preserve its exact identity.
    for (const [key, { resend }] of parkedResends.get(chaId) ?? []) {
        conflictListener?.({ scope: "chat", target: key, layers: { resend: resendLayer(resend) } });
    }
    parkedResends.delete(chaId);
    orderRevisions.set(chaId, collection.order.revision);
    const byId = new Map(collection.chats.map((chat) => [chat.id, chat]));
    const localIds = memberIds(chaId);
    const next: ChatEntry[] = [];
    const placed = new Set<string>();
    const installed: string[] = [];
    let outdated = false;
    for (const id of collection.order.ids) {
        const record = byId.get(id);
        if (!record || record.characterId !== chaId || placed.has(id)) {
            continue;
        }
        placed.add(id);
        const key = keyOf(chaId, id);
        const mine = entryAt(chaId, id);
        const entry = pending.get(key);
        const busy = !canRefreshChat({ chaId, chatId: id });
        if (entry?.create || isCreateResend(entry) || inflight.get(key)?.ops[0]?.op === "create") {
            // Membership alone acknowledges no create. Keep its exact replay and the old base of
            // later edits; a same-id recreation also stays behind its old incarnation's delete.
            if (mine) {
                next.push(mine);
            }
            continue;
        }
        if (queuesDelete(entry)) {
            // Deleted here, not yet on the server: stays out of the mirror. The delete keeps its
            // own base revision (this tab has not seen the server's copy), so it conflicts if the
            // chat changed.
            continue;
        }
        const data = listedData(record);
        const heldRevision = chatRevisions.get(key);
        if (mine && busy) {
            next.push(mine);
            if (heldRevision === undefined) {
                holdChatRevision(key, record.revision);
            }
        } else if (mine?.chat && !data) {
            next.push(mine);
            if (heldRevision === undefined) {
                holdChatRevision(key, record.revision);
            } else if ((compareRevision(record.revision, heldRevision) ?? 1) !== 0) {
                // Not replaced by less than a whole chat: read whole in the next cycle.
                staleChats.add(key);
                outdated = true;
            }
        } else if (mine && belowAckedRevision(key, record.revision)) {
            // Older than an acknowledgement of this client's edit (`ackedRevisions`): read again.
            next.push(mine);
            staleChats.add(key);
            outdated = true;
        } else {
            next.push(mine?.chat && data ? { id, chat: data } : { id, meta: listedMeta(record) });
            if (mine?.chat && data) installed.push(key);
            holdChatRevision(key, record.revision);
            staleChats.delete(key);
            changed(key);
        }
    }
    const absent: string[] = [];
    for (const id of localIds) {
        if (placed.has(id)) {
            continue;
        }
        const key = keyOf(chaId, id);
        const entry = pending.get(key);
        const mine = entryAt(chaId, id)!;
        if (
            quarantined.has(key) ||
            entry?.create ||
            isCreateResend(entry) ||
            inflight.get(key)?.ops[0]?.op === "create"
        ) {
            // Not on the server yet (never sent, or a create whose attempt was rolled back or is
            // unresolved): it stays and its create goes out. A quarantined chat stays as it is.
            next.push(mine);
            absent.push(key);
        } else if (isChatStreamedHere({ chaId, chatId: id })) {
            next.push(mine);
            deferred.add(key);
            absent.push(key);
        } else {
            if (pending.has(key) || inflight.has(key)) {
                captureChatConflict(key, { gone: true });
                discardChatWork(key, 0);
                discardedWork = true;
            } else {
                staleChats.delete(key);
                jobBlocked.delete(key);
            }
            const gone = latestChatRevision(key);
            if (gone && recordRemoval({ chaId, chatId: id }, gone)) notifyRemoval({ chaId, chatId: id });
            dropChatRevision(key);
            changed(key);
        }
    }
    const local = new Set(localIds);
    const prefix = `${chaId}\u0000`;
    for (const key of chatRevisions.keys()) {
        const id = key.slice(prefix.length);
        if (key.startsWith(prefix) && !placed.has(id) && !local.has(id)) {
            // Held but no longer in the mirror (deleted here, the delete not acknowledged).
            absent.push(key);
        }
    }
    for (const id of placed) {
        absentChats.delete(keyOf(chaId, id));
    }
    for (const key of absent) {
        if (chatRevisions.has(key)) {
            // Kept with a held revision the server's order no longer holds (`absentChats`).
            absentChats.add(key);
        }
    }
    if (recoveringOrder && orderSeq !== undefined) {
        // The queued reorder keeps the local order of the chats that remain.
        const localIndex = new Map(localIds.map((id, index) => [id, index]));
        next.sort((a, b) => (localIndex.get(a.id) ?? Infinity) - (localIndex.get(b.id) ?? Infinity));
    }
    setChatList(chaId, next);
    installCollectionMarks(chaId, collection.chats);
    for (const key of installed) recordChatInstall(key);
    mutationToken += 1;
    if (
        !pendingOrders.has(chaId) &&
        next.some((chat) => !chatRevisions.has(keyOf(chaId, chat.id)) && !quarantined.has(keyOf(chaId, chat.id)))
    ) {
        // Local chats still to be created were placed after the server's; a reorder sent after
        // their creates makes the server's order match the mirror.
        pendingOrders.set(chaId, nextSeq());
    }
    ensureChat(chaId);
    syncSelection(chaId);
    remoteListener?.({ chaId, chatId: "" });
    if (outdated) {
        notifyWork();
    }
    return discardedWork;
}

// ---------------------------------------------------------------------------------------------
// Loading and eviction (chats load on demand; idle loaded chats are evicted)

/** Whether a chat has local work or a protection that keeps its local copy as it is. */
function isBusy(key: string): boolean {
    return pending.has(key) || inflight.has(key) || quarantined.has(key) || deferred.has(key) || jobBlocked.has(key);
}

/** Marks a chat as just used (the eviction order). */
function touch(key: string) {
    useCounter += 1;
    lastUse.set(key, useCounter);
}

/**
 * Reads a chat from the server and adopts it. A loaded chat is refreshed under the idle refresh's
 * safeguards (`adoptChatRead`): a chat with local work, a generation, a deferral, a quarantine, or a
 * retry block keeps its copy, a read older than the held revision changes nothing, a deletion applies
 * only while the revision held when the read was issued is still held, and a notice that arrived
 * during the read keeps its mark. A member that is not loaded is loaded (`readUnloaded`). A chat that
 * is not in its character's list is never appended: the character's summary list is read and applied
 * (`applyRemoteCollection`, which leaves a list with order work alone), then the chat is loaded if it
 * is listed now. Every step is fenced on the owner's lifetime: a load issued before its character's
 * chats were reset resolves to `undefined`. Resolves to the loaded chat, or `undefined` when there is
 * none; a failed read rejects.
 */
export async function loadChat(ref: ChatRef): Promise<DeepReadonly<Chat> | undefined> {
    const lifetime = lifetimeOf(ref.chaId);
    if (!isMember(ref)) {
        await readSummaryList(ref.chaId, lifetime);
        if (lifetimeOf(ref.chaId) !== lifetime || !isMember(ref)) {
            return undefined;
        }
        return heldChat(ref) ?? (await loadUnloaded(ref, lifetime));
    }
    if (!isLoaded(ref)) {
        return await loadUnloaded(ref, lifetime);
    }
    const notice = chatNoticeSeq(ref);
    const issued = chatReadRevision(ref);
    const readStamp = issueChatReadStamp();
    const read = await deadlineChatRead((signal) =>
        readRefs([], { chats: [{ characterId: ref.chaId, id: ref.chatId }], signal }),
    );
    const server = read.chats?.find((chat) => chat.characterId === ref.chaId && chat.id === ref.chatId);
    if (lifetimeOf(ref.chaId) !== lifetime) {
        return undefined;
    }
    if (server && findCharacter(ref.chaId) && isMember(ref)) {
        if (isLoaded(ref)) {
            if (
                adoptChatRead({ ...server, readStamp } as RemoteChat, notice, issued) &&
                server.revision === null &&
                isMember(ref)
            ) {
                await readSummaryList(ref.chaId, lifetime);
            }
        } else {
            // Evicted during the read: loaded again as an unloaded chat is.
            return await loadUnloaded(ref, lifetime);
        }
    }
    return heldChat(ref);
}

/** Bounds on-demand reads even when the transport does not settle after an abort. */
async function deadlineChatRead<T>(read: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const cancel = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error(language.chatLoadTimedOut)), CHAT_READ_DEADLINE_MS);
    let aborted!: () => void;
    const cancellation = new Promise<never>((_, reject) => {
        aborted = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", aborted, { once: true });
    });
    try {
        return await Promise.race([read(controller.signal), cancellation]);
    } finally {
        signal?.removeEventListener("abort", cancel);
        controller.signal.removeEventListener("abort", aborted);
        clearTimeout(timeout);
    }
}

/** The context meter's digest before the last reply. A moved or unavailable chat leaves the estimate hidden. */
export async function readChatHistoryDigest(
    ref: ChatRef,
    revision: string,
    signal: AbortSignal,
): Promise<string | null> {
    const owner = lifetimeOf(ref.chaId);
    const epoch = getResourceEpoch();
    const release = pinChat(ref);
    try {
        const read = await deadlineChatRead(
            (signal) =>
                readRefs([], {
                    chatRows: [
                        {
                            characterId: ref.chaId,
                            id: ref.chatId,
                            revision,
                            messageIds: [],
                            meta: [],
                            historyDigestBeforeLast: true,
                        },
                    ],
                    signal,
                }),
            signal,
        );
        const answer = read.chatRows?.find((row) => row.characterId === ref.chaId && row.id === ref.chatId);
        if (
            signal.aborted ||
            epoch !== getResourceEpoch() ||
            owner !== lifetimeOf(ref.chaId) ||
            heldChatRevision(ref) !== revision ||
            chatHasUnackedWork(ref) ||
            !answer ||
            "moved" in answer ||
            answer.revision !== revision
        )
            return null;
        return answer.historyDigestBeforeLast ?? null;
    } catch {
        return null;
    } finally {
        release();
    }
}

export type DetachedChatRows =
    | {
          status: "ok";
          revision: string;
          startIndex: number;
          totalMessages: number;
          messages: readonly DeepReadonly<Message>[];
      }
    | { status: "gone" | "cancelled" | "unavailable" };

/** Reads server rows without adopting metadata, revisions, locks, or transcript coverage. Callers retain their pin. */
export async function readDetachedChatRows(
    ref: ChatRef,
    options: Pick<ChatWindowRequest, "limit" | "beforeIndex">,
    signal?: AbortSignal,
): Promise<DetachedChatRows> {
    const owner = lifetimeOf(ref.chaId);
    const epoch = getResourceEpoch();
    const key = keyOf(ref.chaId, ref.chatId);
    const seq = workSeq(key);
    const refusal = (): Exclude<DetachedChatRows, { status: "ok" }> | undefined => {
        if (signal?.aborted || getResourceEpoch() !== epoch) return { status: "cancelled" };
        if (lifetimeOf(ref.chaId) !== owner || !isMember(ref)) return { status: "gone" };
        if (isBusy(key) || isChatStreamedHere(ref) || workSeq(key) !== seq) return { status: "unavailable" };
    };
    const refused = refusal();
    if (refused) return refused;
    try {
        const read = await deadlineChatRead(
            (readSignal) =>
                readRefs([], {
                    chatWindows: [{ characterId: ref.chaId, id: ref.chatId, ...options, omitAllMeta: true }],
                    signal: readSignal,
                }),
            signal,
        );
        const refused = refusal();
        if (refused) return refused;
        const answer = read.chatWindows?.find((chat) => chat.characterId === ref.chaId && chat.id === ref.chatId);
        if (answer?.revision === null) return { status: "gone" };
        if (!answer || !("totalMessages" in answer) || !answer.data || !answer.revision)
            return { status: "unavailable" };
        return {
            status: "ok",
            revision: answer.revision,
            startIndex: answer.startIndex,
            totalMessages: answer.totalMessages,
            messages: answer.data.message as Message[],
        };
    } catch (error) {
        return refusal() ?? { status: error instanceof ResourceEpochMismatchError ? "cancelled" : "unavailable" };
    }
}

const summaryReads = new Map<string, { lifetime: string; promise: Promise<void> }>();

/** Reload a held chat. For an absent or unloaded entry, refresh the character's summary list. */
export async function refreshChatEntry(ref: ChatRef) {
    if (isLoaded(ref) && !isChatKnownAbsent(ref)) await loadChat(ref);
    else await readSummaryList(ref.chaId, lifetimeOf(ref.chaId));
}

/** Share an in-flight summary read only within the same character lifetime. */
function readSummaryList(chaId: string, lifetime: string): Promise<void> {
    const running = summaryReads.get(chaId);
    if (running?.lifetime === lifetime) return running.promise;
    const promise = fetchSummaryList(chaId, lifetime).finally(() => {
        if (summaryReads.get(chaId)?.promise === promise) summaryReads.delete(chaId);
    });
    summaryReads.set(chaId, { lifetime, promise });
    return promise;
}

/** Apply the list as a live update if the owner still exists in the lifetime that requested it. */
async function fetchSummaryList(chaId: string, lifetime: string) {
    const revisions = heldChatRevisionsByCharacter([chaId]).get(chaId)!;
    const read = await deadlineChatRead((signal) => readRefs([], { chatSummaryCollections: [chaId], signal }));
    const collection = read.chatSummaryCollections?.find((entry) => entry.characterId === chaId);
    if (collection && findCharacter(chaId) && lifetimeOf(chaId) === lifetime) {
        if (!applyRemoteCollection(collection, revisions)) requestChatListRefresh(chaId);
    }
}

/** Loads one unloaded member, sharing a load of the same chat in flight in the same owner lifetime. */
function loadUnloaded(ref: ChatRef, lifetime: string): Promise<DeepReadonly<Chat> | undefined> {
    const key = keyOf(ref.chaId, ref.chatId);
    const running = loading.get(key);
    if (running && running.lifetime === lifetime) {
        return running.promise;
    }
    const full = fullLoads.get(key);
    if (full?.owner === lifetime) return full.promise;
    const promise = (async () => {
        try {
            await readUnloaded(ref.chaId, [ref.chatId], lifetime, true);
        } finally {
            if (loading.get(key)?.promise === promise) {
                loading.delete(key);
            }
        }
        return lifetimeOf(ref.chaId) === lifetime ? heldChat(ref) : undefined;
    })();
    loading.set(key, { lifetime, promise });
    return promise;
}

/**
 * Reads unloaded members of a character (`LOAD_CHUNK` per request) and installs them (`installRead`).
 * A read older than the held revision is read again, at most `MAX_LOAD_READS` times, then the load
 * fails (rejects). A chat the server reports gone is removed under the issued-revision fence, and the
 * character's summary list is read so a replacement is found. Stops when the owner's lifetime changed.
 */
async function readUnloaded(chaId: string, ids: readonly string[], lifetime: string, windowed = false) {
    let wanted = [...ids];
    for (let attempt = 0; attempt < MAX_LOAD_READS && wanted.length > 0; attempt++) {
        const issued = new Map(wanted.map((id) => [id, chatReadRevision({ chaId, chatId: id })]));
        const records = new Map<string, RemoteChat>();
        const windows = new Map<string, Extract<ChatWindowReadResult, { totalMessages: number }>>();
        for (let start = 0; start < wanted.length; start += LOAD_CHUNK) {
            const readStamp = issueChatReadStamp();
            const read = await deadlineChatRead((signal) =>
                readRefs([], {
                    ...(windowed
                        ? {
                              chatWindows: wanted.slice(start, start + LOAD_CHUNK).map((id) => ({
                                  characterId: chaId,
                                  id,
                                  limit: Math.min(2000, getInitialChatLoadPages(settings.ui)),
                                  omitHeavyMeta: true,
                              })),
                          }
                        : { chats: wanted.slice(start, start + LOAD_CHUNK).map((id) => ({ characterId: chaId, id })) }),
                    signal,
                }),
            );
            if (lifetimeOf(chaId) !== lifetime) {
                return;
            }
            // Older servers can still answer the legacy contract.
            if (windowed && read.chatWindows === undefined && !read.chats?.length) {
                await readUnloaded(chaId, wanted.slice(start, start + LOAD_CHUNK), lifetime, false);
                continue;
            }
            for (const chat of [...(read.chats ?? []), ...(read.chatWindows ?? [])]) {
                if ("totalMessages" in chat)
                    windows.set(chat.id, chat as Extract<ChatWindowReadResult, { totalMessages: number }>);
                if (chat.characterId === chaId) {
                    records.set(chat.id, { ...chat, readStamp } as RemoteChat);
                }
            }
        }
        if (!findCharacter(chaId)) {
            return;
        }
        const retry: string[] = [];
        let gone = false;
        for (const id of wanted) {
            const win = windows.get(id);
            const windowState: WindowState | undefined = win
                ? {
                      startIndex: win.startIndex,
                      totalMessages: win.totalMessages,
                      hasOlder: win.hasOlder,
                      hasNewer: win.hasNewer,
                      omittedMeta: win.omittedMeta,
                      memoCount: win.memoCount,
                      oocCount: win.oocCount,
                  }
                : undefined;
            const outcome = installRead(chaId, id, records.get(id), issued.get(id) ?? null, windowState);
            if (outcome === "retry") {
                retry.push(id);
            } else if (outcome === "gone") {
                gone = true;
            }
        }
        if (gone) {
            await readSummaryList(chaId, lifetime);
            if (lifetimeOf(chaId) !== lifetime) {
                return;
            }
        }
        wanted = retry.filter((id) => isUnloadedMember({ chaId, chatId: id }));
    }
    if (wanted.length > 0) {
        throw new Error("The chat could not be loaded: the server kept answering an older copy");
    }
}

/**
 * Installs a read of an unloaded member: "installed"; "skip" (no longer an unloaded member, or busy
 * with a deletion pending here); "gone" (removed: the server no longer has it); "retry" (the read is
 * older than the held revision or than an acknowledgement of this client's edit, or an overtaken
 * deletion). A chat with local work keeps its list fields: an unloaded chat's summary is the local
 * truth of those fields, laid over the read. A recovered resend's fields are laid over it as well
 * (`showRecoveredFields`). Its work keeps the held base revision so the server
 * can still reject edits from before a checkpoint restore. Feed locks take the read's stamped
 * snapshot independently of that held base, using the same ordering fence as a loaded chat.
 */
function installRead(
    chaId: string,
    id: string,
    server: RemoteChat | undefined,
    issued: string | null,
    window?: WindowState,
): "installed" | "skip" | "gone" | "retry" {
    const ref = { chaId, chatId: id };
    const key = keyOf(chaId, id);
    if (server?.revision && retiredChat(key, server.revision)) return "skip";
    if (server?.revision) installChatTrashState(ref, server.revision, server.trashedAt);
    if (!isUnloadedMember(ref)) {
        return "skip";
    }
    if (!server) {
        return "retry";
    }
    const heldRevision = chatRevisions.get(key);
    if (server.revision === null || !server.data) {
        if ((latestChatRevision(key) ?? null) !== issued) {
            return "retry";
        }
        if (isBusy(key)) {
            return "skip";
        }
        noticedChats.delete(key);
        removeRemoteChat(chaId, id);
        return "gone";
    }
    if (
        (heldRevision !== undefined && (compareRevision(server.revision, heldRevision) ?? -1) < 0) ||
        belowAckedRevision(key, server.revision)
    ) {
        return "retry";
    }
    const chat = server.data; // Single-use decoded response: ownership transfers to the store.
    const holding = holdingOf(chaId);
    const busy = isBusy(key);
    if (busy) {
        const summary = holding.summaries[slot(id)] ?? metaOf({});
        const fields = chat as unknown as Record<string, unknown>;
        // Before the list fields, which can be newer. A map the window leaves out must not be held in part.
        showRecoveredFields(key, fields, server.revision);
        for (const field of window?.omittedMeta ?? []) delete fields[field];
        for (const field of Object.keys(SUMMARY_FIELD_TYPES)) {
            const value = (summary as Record<string, unknown>)[field];
            if (value === undefined) {
                delete fields[field];
            } else {
                fields[field] = value;
            }
        }
        // The copy is not all the server's at this revision (its list fields are ours): read whole
        // again once the local work settles, whatever the acknowledgement says.
        staleChats.add(key);
    } else {
        staleChats.delete(key);
    }
    messagePositions.drop(key);
    holding.chats[slot(id)] = chat;
    noteWindow(ref, window);
    delete holding.summaries[slot(id)];
    loadedKeys.add(key);
    if (!busy) {
        holdChatRevision(key, server.revision);
    }
    dropFeedLocksOf(key, server.revision, server.streaming, server.readStamp);
    if (!busy) {
        settleNotice(key, server.revision);
    }
    changed(key);
    touch(key);
    recordChatInstall(key);
    scheduleTrim();
    return "installed";
}

/**
 * A chat of its character's list, loaded: at once when it is (and marked as just used), else through
 * `loadChat`. A chat that is not in the list (deleted, or not known here yet) resolves to `undefined`
 * without a read: the list's membership comes from its own reads. Pin the chat (`pinChat`) to keep
 * it loaded across a later await.
 */
export async function ensureChatWindowLoaded(ref: ChatRef): Promise<DeepReadonly<Chat> | undefined> {
    if (!isMember(ref)) {
        return undefined;
    }
    const chat = heldChat(ref);
    if (chat) {
        touch(keyOf(ref.chaId, ref.chatId));
        return chat;
    }
    return await loadUnloaded(ref, lifetimeOf(ref.chaId));
}

/** Legacy consumers need all history. Viewing uses ensureChatWindowLoaded instead. */
export async function ensureChatLoaded(ref: ChatRef): Promise<DeepReadonly<Chat> | undefined> {
    return ensureFullChatLoaded(ref);
}

/** Full hydration is explicit for exports, plugins, branches and whole-chat writers. */
export async function ensureFullChatLoaded(ref: ChatRef): Promise<DeepReadonly<Chat> | undefined> {
    const chat = await loadFullChat(ref);
    if (chat && chat === heldChat(ref)) touch(keyOf(ref.chaId, ref.chatId));
    return chat;
}

const fullLoads = new Map<string, { owner: string; promise: Promise<DeepReadonly<Chat> | undefined> }>();
function loadFullChat(ref: ChatRef): Promise<DeepReadonly<Chat> | undefined> {
    const key = keyOf(ref.chaId, ref.chatId);
    const owner = lifetimeOf(ref.chaId);
    const running = fullLoads.get(key);
    if (running?.owner === owner) return running.promise;
    const promise = readFullChat(ref).finally(() => {
        if (fullLoads.get(key)?.promise === promise) fullLoads.delete(key);
    });
    fullLoads.set(key, { owner, promise });
    return promise;
}
async function readFullChat(ref: ChatRef): Promise<DeepReadonly<Chat> | undefined> {
    const owner = lifetimeOf(ref.chaId);
    const release = pinChat(ref);
    try {
        if (!isMember(ref)) return undefined;
        const running = loading.get(keyOf(ref.chaId, ref.chatId));
        if (running?.lifetime === owner) {
            await running.promise;
            if (owner !== lifetimeOf(ref.chaId)) return undefined;
        }
        if (!isLoaded(ref)) await readUnloaded(ref.chaId, [ref.chatId], owner);
        if (owner !== lifetimeOf(ref.chaId)) return undefined;
        const state = chatWindow(ref);
        if (state?.hasOlder || state?.hasNewer) {
            await loadChat(ref);
            if (owner !== lifetimeOf(ref.chaId)) return undefined;
            const remaining = chatWindow(ref);
            if (remaining?.hasOlder || remaining?.hasNewer) throw new Error(language.chatLoadPendingWrites);
        }
        await ensureChatMetaLoaded(ref, ["memos", "oocLog"]);
        if (owner !== lifetimeOf(ref.chaId)) return undefined;
        return heldChat(ref);
    } finally {
        release();
    }
}

/**
 * Named metadata hydration is revision-, lifetime-, and local-write-fenced. An answer that fails a
 * fence is read again, after `loadChat` when the chat may take the server's copy. A `moved` answer
 * for a chat that may not, on a held revision that did not change, would only repeat: the load
 * fails at once.
 */
export async function ensureChatMetaLoaded(ref: ChatRef, fields: readonly ("memos" | "oocLog")[]): Promise<void> {
    const release = pinChat(ref);
    const owner = lifetimeOf(ref.chaId);
    try {
        for (let round = 0; round < MAX_LOAD_READS; round++) {
            const state = chatWindow(ref);
            const missing = fields.filter((field) => state?.omittedMeta.includes(field));
            if (!missing.length) return;
            const revision = chatReadRevision(ref);
            const chat = heldChat(ref);
            const seq = workSeq(keyOf(ref.chaId, ref.chatId));
            if (!revision || !chat) return;
            const read = await deadlineChatRead((signal) =>
                readRefs([], {
                    chatRows: [{ characterId: ref.chaId, id: ref.chatId, revision, messageIds: [], meta: missing }],
                    signal,
                }),
            );
            if (owner !== lifetimeOf(ref.chaId) || chat !== heldChat(ref)) return;
            const answer = read.chatRows?.[0];
            if (
                !answer ||
                "moved" in answer ||
                chatReadRevision(ref) !== revision ||
                workSeq(keyOf(ref.chaId, ref.chatId)) !== seq
            ) {
                if (canRefreshChat(ref)) await loadChat(ref);
                else if (answer && "moved" in answer && chatReadRevision(ref) === revision) {
                    // The server moved past the held revision and this chat cannot take its copy now,
                    // so the same read would get the same answer.
                    break;
                }
                continue;
            }
            const stored: Record<string, unknown> = { ...answer.metaFields?.set };
            showRecoveredFields(keyOf(ref.chaId, ref.chatId), stored, revision);
            for (const field of missing) {
                const value = stored[field];
                if (value === undefined) delete chat[field];
                else Object.assign(chat, { [field]: value });
            }
            const latest = chatWindow(ref);
            if (latest)
                noteWindow(ref, {
                    ...latest,
                    omittedMeta: latest.omittedMeta.filter((field) => !missing.includes(field)),
                });
            return;
        }
        throw new Error("Chat metadata changed while loading; try again");
    } finally {
        release();
    }
}

/** Hydrates source previews without changing the transcript window. */
export async function loadChatMessageRows(ref: ChatRef, ids: readonly string[]): Promise<void> {
    const release = pinChat(ref);
    const owner = lifetimeOf(ref.chaId);
    const chat = heldChat(ref);
    const revision = chatReadRevision(ref);
    try {
        if (!chat || !revision || !chatCoordinates(ref)?.partial) return;
        const cached = sourceRows.get(chat);
        const absent = cached?.revision === revision ? cached.missing : undefined;
        const missing = [...new Set(ids)].filter((id) => !absent?.has(id) && !heldMessageById(ref, id));
        for (let start = 0; start < missing.length; start += 50) {
            const messageIds = missing.slice(start, start + 50);
            const read = await deadlineChatRead((signal) =>
                readRefs([], {
                    chatRows: [
                        {
                            characterId: ref.chaId,
                            id: ref.chatId,
                            revision,
                            messageIds,
                            meta: [],
                        },
                    ],
                    signal,
                }),
            );
            if (owner !== lifetimeOf(ref.chaId) || heldChat(ref) !== chat || chatReadRevision(ref) !== revision) return;
            const answer = read.chatRows?.[0];
            if (
                !answer ||
                "moved" in answer ||
                answer.revision !== revision ||
                answer.characterId !== ref.chaId ||
                answer.id !== ref.chatId
            )
                return;
            let cache = sourceRows.get(chat);
            if (cache?.revision !== revision) {
                cache = { revision, rows: new SvelteMap(), missing: new Set() };
                sourceRows.set(chat, cache);
            }
            // A successful read also confirms which of the requested sources have gone.
            for (const id of messageIds) {
                if (cache.unverified?.delete(id)) cache.rows.delete(id);
            }
            for (const { id, message } of answer.rows) cache.rows.set(id, message as unknown as Message);
            for (const id of messageIds) {
                if (cache.rows.has(id)) continue;
                cache.missing.add(id);
                if (cache.missing.size > MAX_MISSING_SOURCES)
                    cache.missing.delete(cache.missing.values().next().value!);
            }
            noteWindow(ref, windowStates.get(chat));
        }
    } finally {
        release();
    }
}

const windowReadTokens = new Map<string, object>();

/**
 * The rows a window read installs: a message a generation still streams into keeps its buffer's text
 * when that is ahead of the read's chunk, else the stored text a hydration verified, and a row equal
 * to the held one keeps its object. `answer.streaming` raises the watermark of the rows it read.
 */
function windowReadRows(
    ref: ChatRef,
    chat: Chat,
    rows: Message[],
    answer: { data: Chat; streaming?: readonly StreamingMessage[] },
): Message[] {
    const previous = new Map(chat.message.map((row) => [row.chatId, row]));
    const incoming = new Map(answer.data.message.map((row) => [row.chatId, row]));
    const streaming = new Map(answer.streaming?.map((entry) => [entry.messageId, entry]));
    return rows.map((row) => {
        const id = row.chatId;
        const messageKey = id ? messageKeyOf(ref, id) : undefined;
        const buffer = messageKey ? serverGenerations.get(messageKey) : undefined;
        const active = id ? streaming.get(id) : undefined;
        let effective = row;
        if (
            messageKey &&
            buffer &&
            !isRetiredGeneration(buffer.generationId) &&
            (!active || active.generationId === buffer.generationId)
        ) {
            const watermark = serverWatermarks.get(messageKey);
            let seq = watermark?.generationId === buffer.generationId ? watermark.seq : -1;
            const raw = incoming.get(id);
            if (raw && active && active.seq >= 0 && active.seq >= seq) {
                seq = active.seq;
                serverWatermarks.set(messageKey, { generationId: buffer.generationId, seq });
                storedGenerationText.set(messageKey, { generationId: buffer.generationId, seq, text: raw.data });
            }
            const stored = storedGenerationText.get(messageKey);
            // Equal-revision reads still carry stored prefixes. Keep an ahead stream buffer,
            // or the verified stored text when a hydration watermark already covers it.
            const text =
                buffer.seq >= 0 && buffer.seq > seq
                    ? buffer.text
                    : stored?.generationId === buffer.generationId && stored.seq === seq
                      ? stored.text
                      : row.data;
            if (text !== row.data) effective = { ...row, data: text };
        }
        const held = previous.get(id);
        return held && isEqual(held, effective) ? held : effective;
    });
}

/**
 * Read a neighboring page or a detached target window without loading intervening history. The
 * metadata and the join with the held rows follow the held body revision, not the trash state's: an
 * answer at the held body revision keeps the held metadata (the server leaves it out), any other
 * replaces it. The trash state the answer carries is installed, also when its body is refused.
 */
export async function loadChatWindow(
    ref: ChatRef,
    options: Pick<ChatWindowRequest, "startIndex" | "beforeIndex" | "messageId" | "limit"> = {},
    merge = false,
    isCurrent: () => boolean = () => true,
): Promise<boolean> {
    const release = pinChat(ref);
    const owner = lifetimeOf(ref.chaId);
    const key = keyOf(ref.chaId, ref.chatId);
    // Fences concurrent notices and older answers; it also moves with the trash state alone.
    const issued = chatReadRevision(ref);
    // The revision the held rows and metadata belong to.
    const issuedBody = chatRevisions.get(key) ?? null;
    const seq = workSeq(key);
    const held = heldChat(ref);
    const token = {};
    windowReadTokens.set(key, token);
    try {
        const read = await deadlineChatRead((signal) =>
            readRefs([], {
                chatWindows: [
                    {
                        characterId: ref.chaId,
                        id: ref.chatId,
                        limit: 80,
                        ...options,
                        omitHeavyMeta: true,
                        ...(issuedBody !== null ? { metaIfNotRevision: issuedBody } : {}),
                    },
                ],
                chatSummaries: [{ characterId: ref.chaId, id: ref.chatId }],
                signal,
            }),
        );
        if (
            !isCurrent() ||
            windowReadTokens.get(key) !== token ||
            heldChat(ref) !== held ||
            owner !== lifetimeOf(ref.chaId) ||
            chatReadRevision(ref) !== issued ||
            workSeq(key) !== seq ||
            isBusy(key)
        )
            return false;
        const answer = read.chatWindows?.[0];
        const chat = heldChat(ref);
        if (
            !chat ||
            !answer ||
            !("totalMessages" in answer) ||
            !answer.data ||
            answer.revision === null ||
            belowAckedRevision(key, answer.revision) ||
            (issued && (compareRevision(answer.revision, issued) ?? -1) < 0)
        )
            return false;
        // Taken here, after the fence on `issued` it would trip, and before the body can be refused:
        // once the body is held at this revision, an older trash notice is dropped as older.
        installChatTrashState(ref, answer.revision, answer.trashedAt);
        const sameBody = answer.revision === issuedBody;
        // An answer without metadata never replaces the held metadata.
        if (!sameBody && answer.metaOmitted) return false;
        // A newer snapshot may only replace an idle mirror; equal-revision neighbors can join.
        if (!sameBody && !canRefreshChat(ref)) return false;
        const state = chatWindow(ref);
        const previousStart = state?.startIndex ?? 0;
        let startIndex = answer.startIndex;
        let messages = answer.data.message;
        if (
            merge &&
            sameBody &&
            startIndex <= previousStart + chat.message.length &&
            startIndex + messages.length >= previousStart
        ) {
            const start = Math.min(startIndex, previousStart);
            const end = Math.max(startIndex + messages.length, previousStart + chat.message.length);
            const joined: Message[] = new Array(end - start);
            for (let i = 0; i < messages.length; i++) joined[startIndex + i - start] = messages[i];
            for (let i = 0; i < chat.message.length; i++) joined[previousStart + i - start] = chat.message[i];
            messages = joined;
            startIndex = start;
        }
        const hasNewer = startIndex + messages.length < answer.totalMessages;
        const summary = read.chatSummaries?.find(
            ({ characterId, id }) => characterId === ref.chaId && id === ref.chatId,
        );
        // Continuation reads can cross revisions; never attach another revision's activity to this window.
        if (hasNewer && read.chatSummaries !== undefined && (!summary || summary.revision !== answer.revision)) {
            return false;
        }
        const lastMessageAt =
            summary && "lastMessageAt" in summary
                ? summary.lastMessageAt
                : read.chatSummaries === undefined && sameBody
                  ? state?.hasNewer
                      ? state.lastMessageAt
                      : lastMessageTime(chat, state)
                  : undefined;
        const preview =
            summary && "lastMessagePreview" in summary
                ? summary.lastMessagePreview
                : read.chatSummaries === undefined && sameBody
                  ? lastMessagePreview(chat, state)
                  : undefined;
        // Keep the chat identity so open panels and jump ownership survive page changes.
        chat.message = windowReadRows(ref, chat, messages, answer);
        if (!sameBody) {
            for (const field of Object.keys(chat))
                if (field !== "message" && !answer.omittedMeta.includes(field as "memos" | "oocLog"))
                    delete (chat as unknown as Record<string, unknown>)[field];
            const { message: _message, ...meta } = answer.data;
            Object.assign(chat, meta);
            recordChatInstall(key);
        }
        holdChatRevision(key, answer.revision);
        messagePositions.drop(key);
        noteWindow(ref, {
            startIndex,
            totalMessages: answer.totalMessages,
            hasOlder: startIndex > 0,
            hasNewer,
            lastMessageAt,
            lastMessagePreview: preview,
            omittedMeta: sameBody ? [...(state?.omittedMeta ?? [])] : answer.omittedMeta,
            memoCount: answer.memoCount,
            oocCount: answer.oocCount,
        });
        noteSliceReplaced(key);
        changed(key);
        return true;
    } finally {
        if (windowReadTokens.get(key) === token) windowReadTokens.delete(key);
        release();
    }
}

/**
 * A send's live tail: resolves to the held chat at once when it is loaded and its rows reach the
 * newest one (a complete chat stays complete), loads an unloaded chat as a selection does, and puts
 * a bounded tail window in place of a detached older window, keeping the chat object, the metadata
 * hydrated so far, and live stream text. The caller saves local work first: a chat with local work,
 * or one streamed here, is not replaced. The server leaves the metadata out of an answer at the held
 * body revision. A read that a later revision, acknowledgement, or metadata hydration overtook, or
 * one whose answer left the metadata out for a revision no longer held, is read again, at most
 * `MAX_LOAD_READS` times; a navigation that started meanwhile keeps its slice. Rejects when the tail
 * could not be installed.
 */
export async function ensureChatTailLoaded(ref: ChatRef): Promise<DeepReadonly<Chat>> {
    const release = pinChat(ref);
    const owner = lifetimeOf(ref.chaId);
    const key = keyOf(ref.chaId, ref.chatId);
    try {
        if (!isMember(ref)) throw new Error(language.error);
        const running = loading.get(key);
        if (running?.lifetime === owner) await running.promise;
        if (!isLoaded(ref)) await loadUnloaded(ref, owner);
        // `isBusy` does not cover a generation streamed here, which a replaced slice would overwrite.
        const assertIdle = () => {
            if (isChatStreamedHere(ref) || deferred.has(key) || jobBlocked.has(key))
                throw new Error(language.chatGenerating);
            if (isBusy(key)) throw new Error(language.error);
        };
        for (let attempt = 0; attempt < MAX_LOAD_READS; attempt++) {
            const chat = heldChat(ref);
            if (owner !== lifetimeOf(ref.chaId) || !chat) throw new Error(language.error);
            const state = windowStates.get(chat);
            if (!state?.hasNewer) {
                touch(key);
                return chat;
            }
            assertIdle();
            const seq = workSeq(key);
            const issuedBody = chatRevisions.get(key) ?? null;
            const token = {};
            windowReadTokens.set(key, token);
            try {
                const read = await deadlineChatRead((signal) =>
                    readRefs([], {
                        chatWindows: [
                            {
                                characterId: ref.chaId,
                                id: ref.chatId,
                                limit: Math.min(2000, Math.max(80, getInitialChatLoadPages(settings.ui))),
                                omitMeta: [...state.omittedMeta],
                                ...(issuedBody !== null ? { metaIfNotRevision: issuedBody } : {}),
                            },
                        ],
                        signal,
                    }),
                );
                if (owner !== lifetimeOf(ref.chaId) || windowReadTokens.get(key) !== token)
                    throw new Error(language.error);
                assertIdle();
                if (workSeq(key) !== seq) throw new Error(language.error);
                const answer = read.chatWindows?.find(
                    (entry) => entry.characterId === ref.chaId && entry.id === ref.chatId,
                );
                if (!answer || !("totalMessages" in answer) || !answer.data || answer.hasNewer)
                    throw new Error(language.error);
                if (retiredChat(key, answer.revision)) throw new Error(language.error);
                installChatTrashState(ref, answer.revision, answer.trashedAt);
                // Another install replaced the chat or completed it during the read: decide again on
                // what is held now.
                const latest = windowStates.get(chat);
                if (heldChat(ref) !== chat || !latest?.hasNewer) continue;
                const known = latestChatRevision(key);
                const body = chatRevisions.get(key);
                if (
                    belowAckedRevision(key, answer.revision) ||
                    (known !== undefined && (compareRevision(answer.revision, known) ?? -1) < 0)
                )
                    continue;
                const sameRevision = answer.revision === body;
                if (!sameRevision) {
                    // The metadata was left out for a revision that is no longer the held one.
                    if (answer.metaOmitted) continue;
                    // A newer copy replaces the metadata too, so it must cover every field hydrated here.
                    if (!canRefreshChat(ref)) throw new Error(language.error);
                    if (answer.omittedMeta.some((field) => !latest.omittedMeta.includes(field))) continue;
                }
                chat.message = windowReadRows(ref, chat, answer.data.message, answer);
                if (!sameRevision) {
                    for (const field of Object.keys(chat))
                        if (field !== "message" && !answer.omittedMeta.includes(field as "memos" | "oocLog"))
                            delete (chat as unknown as Record<string, unknown>)[field];
                    const { message: _message, ...meta } = answer.data;
                    Object.assign(chat, meta);
                    recordChatInstall(key);
                }
                holdChatRevision(key, answer.revision);
                messagePositions.drop(key);
                noteWindow(ref, {
                    startIndex: answer.startIndex,
                    totalMessages: answer.totalMessages,
                    hasOlder: answer.startIndex > 0,
                    hasNewer: false,
                    // The same revision keeps the held metadata, and with it the fields hydrated so far.
                    omittedMeta: sameRevision ? [...latest.omittedMeta] : answer.omittedMeta,
                    memoCount: answer.memoCount,
                    oocCount: answer.oocCount,
                });
                noteSliceReplaced(key);
                changed(key);
                touch(key);
                return chat;
            } finally {
                if (windowReadTokens.get(key) === token) windowReadTokens.delete(key);
            }
        }
        throw new Error(language.error);
    } finally {
        release();
    }
}

/**
 * A character's active chats in order, every one loaded: unloaded members are read (pinned while this
 * works, `LOAD_CHUNK` per request), again while the list changes meanwhile (at most
 * `MAX_LOAD_READS` rounds). Rejects when they could not all be loaded; resolves to an empty list when
 * the character's chats were reset meanwhile. Pin the character (`pinChats`) first to keep them
 * loaded after it resolves.
 */
export async function loadChats(chaId: string): Promise<readonly DeepReadonly<Chat>[]> {
    const lifetime = lifetimeOf(chaId);
    const release = pinChats(chaId);
    try {
        for (let round = 0; round < MAX_LOAD_READS; round++) {
            if (lifetimeOf(chaId) !== lifetime) {
                return [];
            }
            const missing = activeIds(chaId).filter((id) => !isLoaded({ chaId, chatId: id }));
            if (missing.length === 0) {
                const partial = activeIds(chaId).filter((id) => {
                    const chat = heldChat({ chaId, chatId: id });
                    const state = chat && windowStates.get(chat);
                    return (
                        !chat ||
                        (state !== undefined && (state.hasOlder || state.hasNewer || state.omittedMeta.length > 0))
                    );
                });
                for (let start = 0; start < partial.length; start += LOAD_CHUNK) {
                    await Promise.all(
                        partial.slice(start, start + LOAD_CHUNK).map((id) => loadFullChat({ chaId, chatId: id })),
                    );
                    if (lifetimeOf(chaId) !== lifetime) return [];
                }
                if (chatsLoaded(chaId)) return chatsOf(chaId, true);
                continue;
            }
            await readUnloaded(chaId, missing, lifetime);
        }
        if (lifetimeOf(chaId) !== lifetime) {
            return [];
        }
        if (!chatsLoaded(chaId)) {
            throw new Error("The chats of this character could not be loaded");
        }
        return chatsOf(chaId, true);
    } finally {
        release();
    }
}

/** Takes a pin under `key` (a `chaId`, or a chat's `keyOf`); the release is idempotent and schedules a trim. */
function pinKey(key: string): () => void {
    let counter = pins.get(key);
    if (!counter) {
        counter = { count: 0 };
        pins.set(key, counter);
    }
    const pinned = counter;
    pinned.count += 1;
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        pinned.count -= 1;
        if (pinned.count <= 0 && pins.get(key) === pinned) {
            pins.delete(key);
        }
        scheduleTrim();
    };
}

/**
 * Pins a character's chats (none of its loaded chats is evicted while a consumer that needs the whole
 * set works); call it before awaiting a load. Returns the release (idempotent).
 */
export function pinChats(chaId: string): () => void {
    return pinKey(chaId);
}

/** Pins one chat (it is not evicted while a consumer works with it); call it before awaiting its load. */
export function pinChat(ref: ChatRef): () => void {
    return pinKey(keyOf(ref.chaId, ref.chatId));
}

/** Whether a consumer pinned this chat (`pinChat`) or all chats of its character (`pinChats`). */
export function hasChatPin(ref: ChatRef): boolean {
    return (pins.get(keyOf(ref.chaId, ref.chatId))?.count ?? 0) > 0 || (pins.get(ref.chaId)?.count ?? 0) > 0;
}

/** Whether a loaded chat may be evicted (`trimLoadedChats`). */
function isEvictable(ref: ChatRef, current: ChatRef | null, trimNoticed: boolean): boolean {
    const key = keyOf(ref.chaId, ref.chatId);
    return (
        chatRevisions.has(key) &&
        !(current !== null && current.chaId === ref.chaId && current.chatId === ref.chatId) &&
        (pins.get(ref.chaId)?.count ?? 0) === 0 &&
        (pins.get(key)?.count ?? 0) === 0 &&
        !isBusy(key) &&
        !isChatGenerating(ref) &&
        !staleChats.has(key) &&
        (trimNoticed || !noticedChats.has(key)) &&
        streamingChats[key] === undefined
    );
}

/**
 * Evicts the least recently used idle loaded chats beyond `MAX_LOADED_CHATS`: each is kept as its
 * summary, with its revision and version. Never the selected chat, a pinned one (or one of a pinned
 * character), one with local work or a protection, a generating one, one waiting for a refresh, or
 * one not saved yet. The background refresh pass may trim noticed chats first (`trimNoticed`),
 * preserving their notices for summary refresh instead of reading their whole contents. Stale
 * chats remain protected. Nothing is written.
 */
export function trimLoadedChats(trimNoticed = false) {
    if (loadedKeys.size <= MAX_LOADED_CHATS) {
        return;
    }
    untrack(() => {
        const current = currentChatRef();
        const candidates: { chaId: string; id: string; use: number }[] = [];
        for (const key of [...loadedKeys]) {
            const [chaId, id] = key.split("\u0000");
            const ref = { chaId, chatId: id };
            if (!heldChat(ref) || !isMember(ref)) {
                messagePositions.drop(key);
                loadedKeys.delete(key);
                continue;
            }
            if (isEvictable(ref, current, trimNoticed) && findCharacter(chaId)) {
                candidates.push({ chaId, id, use: lastUse.get(key) ?? 0 });
            }
        }
        if (candidates.length <= MAX_LOADED_CHATS) {
            return;
        }
        candidates.sort((a, b) => a.use - b.use);
        for (const { chaId, id } of candidates.slice(0, candidates.length - MAX_LOADED_CHATS)) {
            const holding = holdingAt(chaId)!;
            holding.summaries[slot(id)] = metaOf(holding.chats[slot(id)]);
            messagePositions.drop(keyOf(chaId, id));
            delete holding.chats[slot(id)];
            loadedKeys.delete(keyOf(chaId, id));
        }
        mutationToken += 1;
    });
}

/** Schedules `trimLoadedChats` once, after the current task (a caller reading right after a release still finds its chat). */
export function scheduleTrim() {
    if (trimTimer !== null) {
        return;
    }
    trimTimer = setTimeout(() => {
        trimTimer = null;
        trimLoadedChats();
    }, 0);
}

/**
 * The compatibility view of a character's chats (a character wrapper's `chats`/`chatPage`) for the
 * shared CBS host and evaluator, which read that legacy shape: the loaded chats in order and the selected chat's index among them (-1 when it is not loaded). Those
 * readers find a chat by its ref's id or the selected one; an unloaded chat is not found. Read-only
 * by contract; not enforced.
 */
setCharacterChatView({
    chats: (chaId) => chatsOf(chaId, true),
    chatPage: (chaId) => compatChatPage(chaId),
});

/** Deferred chats whose server job has ended: their reload can run. */
export function deferredReloads(): ChatRef[] {
    return [...deferred]
        .map((key) => {
            const [chaId, chatId] = key.split("\u0000");
            return { chaId, chatId };
        })
        .filter((ref) => !isChatStreamedHere(ref) && !inflight.has(keyOf(ref.chaId, ref.chatId)));
}

/** Applies a deferred chat's reload (after a successful read) and ends its deferral. */
export function finishDeferredReload(server: RemoteChat): string | null {
    const key = keyOf(server.characterId, server.id);
    const ref = { chaId: server.characterId, chatId: server.id };
    // A new job may have locked the chat while the read was in flight.
    if (!deferred.has(key) || isChatStreamedHere(ref) || inflight.has(key)) {
        return null;
    }
    deferred.delete(key);
    if (server.revision === null) {
        const entry = pending.get(key);
        if (entry?.create || isCreateResend(entry)) {
            // Only the chat is known to be gone: it stays in the list, beside the refusal banner.
            quarantineChat({ key, seq: workSeq(key), ops: [] }, language.chatSaveRefused, language.chatSaveRefused);
        } else {
            captureChatConflict(key, { gone: true });
            discardChatWork(key, 0);
        }
        dropChatRevision(key, isMember(ref));
        return server.characterId;
    }
    noteRefusedChanges(ref);
    acceptRemoteChat(server);
    return null;
}

/** Work tracked by `flushResources`; a refused order is skipped while checking settlement. */
export function captureChatObligations(): { chats: Map<string, number>; orders: Map<string, number> } {
    const chats = new Map<string, number>();
    for (const key of new Set([...pending.keys(), ...inflight.keys()])) {
        chats.set(key, workSeq(key));
    }
    const orders = new Map(pendingOrders);
    for (const [chaId, order] of inflightOrders) {
        orders.set(chaId, Math.max(orders.get(chaId) ?? 0, order.seq));
    }
    for (const [chaId, order] of recoveringOrders) {
        orders.set(chaId, Math.max(orders.get(chaId) ?? 0, order.seq));
    }
    return { chats, orders };
}

export function unsettledChatObligations(obligations: ReturnType<typeof captureChatObligations>): string[] {
    const open: string[] = [];
    for (const [key, seq] of obligations.chats) {
        if ((settled.get(key) ?? 0) < seq) {
            open.push(key);
        }
    }
    for (const [chaId, seq] of obligations.orders) {
        if (!isOrderQuarantined(chaId) && (ordersSettled.get(chaId) ?? 0) < seq) {
            open.push(chaId);
        }
    }
    return open;
}

/**
 * Whether an obligation waits on a deferred chat a server job still streams into, or on a chat the
 * server refused for a generating message (until its retry).
 */
export function isChatDeferred(key: string): boolean {
    if (!key.includes("\u0000")) {
        // A reorder obligation (by character): it waits on a chat of it refused for a generating message.
        return [...jobBlocked.keys()].some((chatKey) => chatKey.startsWith(`${key}\u0000`) && isJobBlocked(chatKey));
    }
    if (isJobBlocked(key)) {
        return true;
    }
    if (!deferred.has(key)) {
        return false;
    }
    const [chaId, chatId] = key.split("\u0000");
    return isChatStreamedHere({ chaId, chatId });
}

/** Chat keys discarded after `sequence` (for `flushResources`' report). */
export function chatDiscardsSince(sequence: number): string[] {
    return [...discarded].filter(([, value]) => value > sequence).map(([key]) => key.replace("\u0000", "/"));
}

export function chatDiscardSequence(): number {
    return discardSequence;
}

const DRIFT_CHECK_INTERVAL_MS = 2000;

/**
 * Development check: a write into the selected character's chats that did not come through this
 * module is logged (it would not be saved). Never saves anything.
 */
export function startChatDriftCheck() {
    if (!import.meta.env.DEV) {
        return () => {};
    }
    // Polled, not an effect: a deep snapshot on every change makes a long stream quadratic. A
    // change outside the module in the same interval as a module write goes unnoticed (a dev aid).
    let lastCharacter: string | undefined;
    let lastText: string | undefined;
    let lastToken = -1;
    const interval = setInterval(() => {
        const id = selection.characterId ?? undefined;
        const text = JSON.stringify($state.snapshot(id === undefined ? undefined : holdingAt(id)));
        if (id === lastCharacter && lastText !== undefined && text !== lastText && mutationToken === lastToken) {
            console.error(
                "[Chat] The chats of the selected character changed outside the chat module; the change is not saved",
            );
        }
        lastCharacter = id;
        lastText = text;
        lastToken = mutationToken;
    }, DRIFT_CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
}

/** Tells the drift check that a mirror change outside the module is expected (hydration, restore). */
export function noteMirrorReplaced() {
    mutationToken += 1;
}

// The settings views read the selected chat's binding first:
// the selected chat as `currentChatRef` names it (also while it loads; a summary has the list fields).
// Only the four binding fields are read, so a view does not track the chat's other fields.
setOpenChatBindingSource(() => {
    const ref = currentChatRef();
    const holding = ref ? holdingAt(ref.chaId) : undefined;
    if (!ref || !holding || !isMember(ref)) {
        return undefined;
    }
    return readChatBindingIds(holding.chats[slot(ref.chatId)] ?? holding.summaries[slot(ref.chatId)] ?? {});
});
