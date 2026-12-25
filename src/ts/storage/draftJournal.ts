import type { ChatOp } from "../../../shared/chats.ts";
import type { Chat } from "../../../shared/database.ts";
import type { DiagnosticEventInput, SYNC_REASONS } from "../../../shared/diagnostics.ts";
import { newId } from "../../../shared/ids.ts";
import { recordClientEvent } from "../diagnostics/collector";
import { isJournalEligible } from "./journalEligibility";

/**
 * The draft journal: an IndexedDB copy of what this tab changed and the server has not acknowledged,
 * so the change survives the loss of the page (a killed PWA, a crash, a reload during an outage), and
 * the local version kept at a conflict (a recovery draft). This module is the store alone: keys,
 * layers, versions, budgets, expiry, and the tab ownership protocol. The composer uses the page's
 * shared journal; its browser-wide rows keep main and draft text, translation, attachments, and a
 * send's retry ids and sent-box marker. Composer rows with draft text or that marker use format 2;
 * partially applied chat drafts use format 3 so an older reader cannot replay their original layers.
 * Other rows keep format 1. Older readers leave unfamiliar formats untouched.
 * A chat has two active composer rows: the editable draft, and the hand-off of the send that consumed the
 * composer, so typing during that send never replaces what was sent. Each write of the user's own edit
 * or send starts the row's lifetime (`createdAt`) again, so text still being worked on never expires; a
 * write the app makes by itself (request ids, a settled send, `keepAge`) keeps it while the row is live.
 * A landed send deletes only a hand-off still carrying its id and drops that id from the draft, keeping
 * the draft's text. An editable row that has `state` too is a failed send put back and not changed since,
 * so it goes whole; without it, other boxes may hold later text (`besideSent`). A draft typed before the
 * composer has shown the stored one moves that one to a recovery draft, in the form of a displaced send,
 * which every version lists and applies. Text that another window's draft has replaced is filed so too
 * (`fileComposer`).
 * A new hand-off records the sending tab. Other tabs leave it alone during automatic restore until
 * the attempt settles or its owner lock becomes available. A page reclaiming a tab id releases
 * that tab's old send markers during startup. Older hand-offs have no owner.
 * A displaced hand-off moves unchanged to a recovery draft key, where draft eviction and expiry apply.
 * The text of an open editor (`putEditorText`) is filed there in the same form, under no chat: `editor` names
 * the editor and `tabId` its page. It is a recovery draft only once that page is gone.
 * `listComposerValues` reads all unexpired editable, hand-off, and displaced composer values without
 * mutating rows or writer fences, and includes this page's fallback hand-offs and recovery drafts.
 * Claim renewal uses that read-only listing; a failed read returns null to preserve its prior owners.
 *
 * - Database `risu-draft-journal`, stores `entries` (string keys, below) and `meta` (reserved), one
 *   connection per page kept open. A database missing a store or an index is upgraded to the next
 *   version with only the missing parts created; existing rows are kept. A row this version cannot read
 *   (another `format`, or a shape that fails `checkJournalRow`) is kept, never overwritten, moved, or
 *   evicted (it may be the only copy), and reported (`sync` `journalSkipped` `format`).
 * - Keys: a mutation entry `<epoch>\0<tabId>\0<scope>\0<target>` (scope `record`, `chat`, `order`); a
 *   recovery draft `draft\0<id>`; a composer draft `composer\0<chatKey>` and its send hand-off
 *   `composer\0<chatKey>\0send` (both browser-wide; `<chatKey>` is `<chaId>\0<chatId>`). A record target
 *   is `<kind>\0<id>`, both non-empty; malformed record targets are not written or transferred.
 * - Layers: an entry holds what the adapter holds at once (`RecordLayerValues`, `ChatLayerValues`,
 *   `OrderLayerValues`), each layer stamped with the per-tab `version` it was last written at
 *   (`nextVersion`). Each record layer carries its own `op` (`create`, `update`, `delete`), so sent and
 *   newer local intent can differ. A write of a layer lands only when it is newer than the stored layer
 *   and than every removal through a later version (in-memory fences: a late write never resurrects an
 *   acknowledged layer); a removal deletes a layer only through the version it captured, so a late
 *   delete never erases newer work. Versions only order the work of one page: a new page starts above
 *   its stored rows, and a page that is gone sends nothing late.
 *   `write(items, removals, drafts)` applies captured-version removals and writes in one transaction.
 *   A replaced entry keeps its creation time.
 *   Conflict captures use stable draft ids, and their creation time is the capture's own, however long
 *   the change waited in its entry. These drafts cannot evict one another or be evicted by this
 *   transaction's writes.
 *   An over-budget draft is skipped and reported while the surrounding cleanup still commits.
 *   Startup and adopted mutation keys are reserved until recovery installs them and calls
 *   `release`. A committed whole move to drafts also frees the reservation; a partial move atomically
 *   drafts only its named layers and leaves the remaining row reserved. Recovery ends with
 *   `yieldReserved`: a later write takes the key of a row still reserved and moves that row to a
 *   recovery draft in the same transaction. If the write is not admitted, the row stays as it was.
 * - Eligibility: every record text goes through `isJournalEligible`. An ineligible layer is not
 *   written and its older value is removed (the journal never holds an older text than the one the tab
 *   would send); a kind that is never journaled loses its whole entry.
 * - Budgets (16 MiB per entry, 64 MiB total; UTF-8 bytes, `journalValueSize`): an entry over
 *   `MAX_JOURNAL_ENTRY_BYTES`, or a write that would take the store over `MAX_JOURNAL_TOTAL_BYTES` after
 *   eviction, is not written (`journalSkipped` `tooLarge` or `budget`; the layers it named are
 *   removed, except that same-key removals paired with a replacement are retained if it cannot fit).
 *   Eviction for space removes recovery drafts, and expired editor texts and composer drafts, oldest first;
 *   never a mutation entry (its owner is alive or its rows wait for adoption) and never an unreadable
 *   row. `putDraft` and `putEditorText` reclaim only expired drafts and composer drafts. A row without a finite,
 *   nonnegative `size` is not counted. What leads a record layer back to its saved copy
 *   (`RecordBefore`) is left out of a row that fits only without it.
 * - Expiry: `JOURNAL_ENTRY_TTL_MS` after `createdAt`, which every change (the user's own composer edits
 *   and sends excepted) and adoption keep. Age never deletes a mutation entry: it may hold the only copy
 *   of a change, so recovery files an older one as a draft instead of sending it. The time of a draft
 *   starts when it is filed; `changedAt` keeps the entry's. Reads leave expired drafts and composer rows
 *   out, and `purgeExpired` deletes them.
 * - Ownership (Web Locks): a tab's id lives in `sessionStorage` (`risu-journal-tab`) and the tab holds
 *   `risu-journal-owner:<tabId>` for the page's life (`start`). A refused lock (a duplicated tab copied
 *   the id) mints a new id. Rows of a tab whose owner lock can be taken under `risu-journal-recover`
 *   are a closed tab's: `adoptOrphans` re-keys them to this tab in one transaction while holding that
 *   lock. Without IndexedDB, Web Locks or usable `sessionStorage`, only page-local hand-offs and
 *   displaced sends remain. Startup's seed and orphan transactions use the open deadline; expiry
 *   aborts the transaction and reports `journalFailed` `timeout`. A failed start releases ownership.
 *   Closing drains calls within the same bound, aborts remaining transactions, closes the connection,
 *   and releases ownership. A hand-off the journal could not write can still be offered as a recovery
 *   draft on this page if a later send displaces it.
 *
 * Inside a transaction only IndexedDB requests are awaited, so it never commits early. Every method
 * resolves (never rejects); failures are reported as `sync` events (`journalFailed`), and events about
 * what a transaction did are reported once it committed.
 */

export const JOURNAL_DB_NAME = "risu-draft-journal";
/** The ordinary rows' layout; unsupported formats are kept untouched. */
export const JOURNAL_FORMAT = 1;
const COMPOSER_DRAFT_FORMAT = 2;
const PARTIAL_CHAT_DRAFT_FORMAT = 3;
export const JOURNAL_ENTRY_TTL_MS = 48 * 60 * 60 * 1000;
export const MAX_JOURNAL_ENTRY_BYTES = 16 * 1024 * 1024;
export const MAX_JOURNAL_TOTAL_BYTES = 64 * 1024 * 1024;
/** The deadline for an open, a startup or recovery transaction, and draining calls at close. */
export const JOURNAL_OPEN_TIMEOUT_MS = 3000;
/** How long `adoptOrphans` waits for the recover lock another tab holds. */
export const JOURNAL_RECOVER_TIMEOUT_MS = 5000;
export const JOURNAL_TAB_KEY = "risu-journal-tab";
export const JOURNAL_OWNER_LOCK_PREFIX = "risu-journal-owner:";
export const JOURNAL_RECOVER_LOCK = "risu-journal-recover";
/** Owner ids tried before the journal gives up (each refusal mints a new one). */
const MAX_CLAIM_ATTEMPTS = 3;

const ENTRIES = "entries";
const META = "meta";
const INDEXES = { tabId: "tabId", size: "size", format: "format" } as const;
const DRAFT_PREFIX = "draft\u0000";
const COMPOSER_PREFIX = "composer\u0000";

// --- Payloads ---

export type JournalScope = "record" | "chat" | "order";
export type RecordOp = "create" | "update" | "delete";

/**
 * What leads from a layer's text back to the saved copy its edit was made on: a record patch
 * (`shared/recordPatch.ts`) as JSON, empty when the text is that copy. Once the saved record has moved on, only
 * this tells the edit from the rest of a draft (`mergeRecordDraft`). Absent for a create, a delete, a record
 * without patches, a copy that may not be journaled, a text typed after an unanswered save that may not be, a row
 * without room for it and a row of an older version.
 */
type RecordBefore = { before?: string };

/** A record's layers: the write in flight, the newest local text, and the text the server refused. */
export type RecordLayerValues = {
    sent: RecordBefore & {
        op: RecordOp;
        baseRevision: string | null;
        text: string | null;
        dispatched: true;
        inDoubt: boolean;
    };
    latest: RecordBefore & { op: RecordOp; baseRevision: string | null; text: string | null };
    refused: RecordBefore & { op: RecordOp; text: string | null; reason: string };
};

/**
 * A local by-id edit's target before the mirror changed. Appends use `absent` for all appended ids;
 * setText holds data, setMessage and a single-id remove the whole message, setTranslation its
 * translation (or `absent`). patchMessage/meta hold only touched fields that existed, including
 * whole prior maps for merge/mergeUnset; omitted touched fields were absent. Coalescing preserves
 * the first before for each touched field. An unloaded summary can omit a raw value (pinned:false),
 * so its before may conservatively fail a later recovery comparison.
 */
export type JournalBefore = { absent: true } | { value: unknown };

/**
 * A pending op with its local before; never sent as this envelope. Whole-chat ops and multi-id
 * removes carry none. Generation ops have no local producer and no invented before value.
 */
export type JournalChatOp = { op: ChatOp; before?: JournalBefore };

/**
 * The chat fields a `meta` op replaces as a whole list although their entries have ids, with the id of an
 * entry. Only the list before such an edit tells which entries it removed, so every layer keeps that one.
 */
export const CHAT_LIST_FIELDS: Readonly<Record<string, (entry: unknown) => unknown>> = {
    localLore: (entry) => (isPlainObject(entry) ? entry.id : undefined),
    loreOverrides: (entry) => (isPlainObject(entry) && isPlainObject(entry.entry) ? entry.entry.id : undefined),
    bookmarks: (id) => id,
    modules: (id) => id,
};
export const replacesChatList = (op: ChatOp): boolean =>
    op.op === "meta" &&
    [...Object.keys(op.set ?? {}), ...(op.unset ?? [])].some((field) => Object.hasOwn(CHAT_LIST_FIELDS, field));
/** Beside exact ops, by index: what each op that `replacesChatList` replaced, null for the others. */
export type JournalBefores = (JournalBefore | null)[];

/** A chat's layers: the earlier group to resend, the queued batch (with its pre-minted id), and refused intent. */
export type ChatLayerValues = {
    resend: {
        ops: ChatOp[];
        befores?: JournalBefores;
        baseRevision: string | null;
        groupId: string;
        seq: number;
        inDoubt: boolean;
    };
    pending: {
        ops: JournalChatOp[];
        baseRevision: string | null;
        groupId: string;
        createSnapshot?: Chat;
        delete?: boolean;
    };
    refused: { ops: ChatOp[]; befores?: JournalBefores; create: boolean; delete: boolean; reason: string };
};

/** A character's chat order: the vector in flight, the newest local one, and the refused one. */
export type OrderLayerValues = {
    sent: { baseRevision: string | null; ids: string[] };
    latest: { baseRevision: string | null; ids: string[] };
    refused: { ids: string[]; reason: string };
};

export type LayerValuesOf = { record: RecordLayerValues; chat: ChatLayerValues; order: OrderLayerValues };

export const JOURNAL_LAYER_NAMES = {
    record: ["sent", "latest", "refused"],
    chat: ["resend", "pending", "refused"],
    order: ["sent", "latest", "refused"],
} as const satisfies { [S in JournalScope]: readonly (keyof LayerValuesOf[S])[] };

export type StoredLayer<T> = { version: number; value: T };
export type StoredLayers<S extends JournalScope> = {
    [L in keyof LayerValuesOf[S]]?: StoredLayer<LayerValuesOf[S][L]>;
};

/** The layers a write names: a value replaces the layer, `null` removes it; an omitted layer is kept. */
export type LayerWrites<S extends JournalScope> = { [L in keyof LayerValuesOf[S]]?: LayerValuesOf[S][L] | null };

type ScopedLayers =
    | { scope: "record"; layers: StoredLayers<"record"> }
    | { scope: "chat"; layers: StoredLayers<"chat"> }
    | { scope: "order"; layers: StoredLayers<"order"> };

type RowBase = { format: typeof JOURNAL_FORMAT; createdAt: number; size: number };

/** A mutation entry: this tab's unacknowledged work on one target, under the epoch it was made in. */
export type MutationEntry = RowBase & {
    type: "mutation";
    epoch: string;
    tabId: string;
    target: string;
    /** The newest version any of its layers was written at. */
    version: number;
    updatedAt: number;
} & ScopedLayers;

/**
 * A recovery draft: work that is not replayed on its own, kept for the user (the entry's layers as they were).
 * `changedAt` is when the change was made, if that was before the draft was filed. Older readers ignore it.
 */
type ResourceDraft = RowBase & {
    type: "draft";
    id: string;
    epoch: string;
    target: string;
    changedAt?: number;
} & ScopedLayers;

export type ChatDraftRetry = { ops: ChatOp[]; skipped: string[]; skippedOps: ChatOp[]; memoryKept?: "filed" };
type PartialChatDraft = Omit<Extract<ResourceDraft, { scope: "chat" }>, "format"> & {
    format: typeof PARTIAL_CHAT_DRAFT_FORMAT;
    retryVersion: number;
    retry: ChatDraftRetry;
};

/** What a chat's composer held, with an uncertain send's request identity scoped to its epoch. */
export type ComposerValue = {
    input: string;
    draft?: string;
    translate: string;
    files: string[];
    state?: "sending";
    userMessageId?: string;
    sent?: "draft";
    requestId?: string;
    requestEpoch?: string;
    writerId?: string;
    writerVersion?: number;
    /** Not a composer's text but one from the editor named here, to copy and never to apply. */
    editor?: string;
    /**
     * The boxes belong together (`ReverseDraft`). Without `language` the main box still lacks its translation. Text
     * files attached behind the translation end that box: their length tells them (`fileTagsOf`).
     */
    pair?: { fileTagsLength: number; language?: string };
    /** The Draft is still as its hook wrote it. */
    hookDraft?: true;
};

/**
 * What a composer holds beside the send under its ids: not the sent box and the attachments. Under `state`
 * nothing was typed since, so the other boxes went with it too, except the Draft box beside an ordinary send.
 */
export function besideSent(value: ComposerValue) {
    const unchanged = value.state === "sending";
    const draftSent = value.sent === "draft";
    return {
        input: draftSent && !unchanged ? value.input : "",
        draft: draftSent ? "" : (value.draft ?? ""),
        translate: unchanged ? "" : value.translate,
        files: [] as string[],
    };
}

/** The text files attached behind the translation, as they stand in the main box. */
export function fileTagsOf({ input, pair }: ComposerValue): string {
    return pair ? input.slice(input.length - pair.fileTagsLength) : "";
}

/** The exact editable row observed or written by a composer; legacy rows compare their whole value. */
export type ComposerMatch = { writerId: string; writerVersion: number } | { legacy: ComposerValue };
/** An editable row that held exactly the draft `match` names, for a later look at what another window did to it. */
export type StoredComposer = { match: ComposerMatch; createdAt: number };

/** A composer draft of one chat, shared by the browser's tabs. */
export type ComposerEntry = Omit<RowBase, "format"> & {
    format: typeof JOURNAL_FORMAT | typeof COMPOSER_DRAFT_FORMAT;
    type: "composer";
    chatKey: string;
    updatedAt: number;
    /** Indexed with mutation owners so startup can release this tab's previous page's sends. */
    tabId?: string;
    value: ComposerValue;
};

/** A send hand-off listed from a recovery key, using the original row and its original expiry. */
export type ComposerRecovery = ComposerEntry & {
    scope: "composer";
    target: string;
    id: string;
    value: ComposerSend;
    epoch?: never;
    layers?: never;
    changedAt?: never;
};
export type DraftEntry = ResourceDraft | ComposerRecovery;
export type JournalRow = MutationEntry | ResourceDraft | PartialChatDraft | ComposerEntry;

// --- Keys ---

const NUL = "\u0000";

export function mutationKey(epoch: string, tabId: string, scope: JournalScope, target: string): string {
    return [epoch, tabId, scope, target].join(NUL);
}
export const draftKey = (id: string) => `${DRAFT_PREFIX}${id}`;
export const composerKey = (chatKey: string) => `${COMPOSER_PREFIX}${chatKey}`;
const composerRecoveryId = (chatKey: string, id: string) => `${composerKey(chatKey)}${NUL}${id}`;
/** An editor's text belongs to no chat's composer. */
const EDITOR_CHAT_KEY = NUL;
export const composerSendKey = (chatKey: string) => `${composerKey(chatKey)}${NUL}send`;
/** Resource ids hold no control character, so these targets cannot collide. */
export const recordTarget = (kind: string, id: string) => `${kind}${NUL}${id}`;
export const chatTarget = (chaId: string, chatId: string) => `${chaId}${NUL}${chatId}`;
export const orderTarget = (chaId: string) => chaId;
export const ownerLockName = (tabId: string) => `${JOURNAL_OWNER_LOCK_PREFIX}${tabId}`;

export const isExpired = (createdAt: number, now: number) => now - createdAt >= JOURNAL_ENTRY_TTL_MS;

/** The UTF-8 length of `text`, without encoding it. */
function utf8Length(text: string): number {
    let length = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            length += 1;
        } else if (code < 0x800) {
            length += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                length += 4;
                i++;
            } else {
                length += 3;
            }
        } else {
            length += 3;
        }
    }
    return length;
}

/** What a value costs in the journal's budgets: the UTF-8 bytes of its strings and keys, 8 per other value. */
export function journalValueSize(value: unknown): number {
    if (typeof value === "string") {
        return utf8Length(value);
    }
    if (Array.isArray(value)) {
        return value.reduce((sum: number, item) => sum + journalValueSize(item), 8);
    }
    if (typeof value === "object" && value !== null) {
        let size = 8;
        for (const [key, item] of Object.entries(value)) {
            size += utf8Length(key) + journalValueSize(item);
        }
        return size;
    }
    return 8;
}

// --- Row checks ---

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
const isString = (value: unknown): value is string => typeof value === "string";
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isVersion = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const isSize = (value: unknown): value is number => isTime(value) && value >= 0;
const RECORD_OPS: readonly unknown[] = ["create", "update", "delete"];
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";

/** A layer's value as far as the store relies on it: an object, a record layer's op and string or null text. */
function checkLayerValue(scope: JournalScope, value: unknown): boolean {
    return isPlainObject(value) && (scope !== "record" || (RECORD_OPS.includes(value.op) && isTextOrNull(value.text)));
}

function checkLayers(scope: unknown, layers: unknown): boolean {
    if ((scope !== "record" && scope !== "chat" && scope !== "order") || !isPlainObject(layers)) {
        return false;
    }
    const names: readonly string[] = JOURNAL_LAYER_NAMES[scope];
    return Object.entries(layers).every(
        ([name, layer]) =>
            names.includes(name) &&
            isPlainObject(layer) &&
            isVersion(layer.version) &&
            checkLayerValue(scope, layer.value),
    );
}

/** A stored row this version can read, or null (an unknown row: kept as it is). */
export function checkJournalRow(value: unknown): JournalRow | null {
    if (
        !isPlainObject(value) ||
        (value.format !== JOURNAL_FORMAT &&
            !(value.type === "composer" && value.format === COMPOSER_DRAFT_FORMAT) &&
            !(value.type === "draft" && value.scope === "chat" && value.format === PARTIAL_CHAT_DRAFT_FORMAT)) ||
        !isTime(value.createdAt) ||
        !isSize(value.size)
    ) {
        return null;
    }
    switch (value.type) {
        case "mutation":
            return isString(value.epoch) &&
                isString(value.tabId) &&
                isString(value.target) &&
                isVersion(value.version) &&
                isTime(value.updatedAt) &&
                checkLayers(value.scope, value.layers) &&
                (value.scope !== "record" || recordKind(value.target) !== null)
                ? (value as JournalRow)
                : null;
        case "draft":
            if (
                value.format === PARTIAL_CHAT_DRAFT_FORMAT &&
                (!isVersion(value.retryVersion) ||
                    value.retryVersion < 1 ||
                    !isPlainObject(value.retry) ||
                    !Array.isArray(value.retry.ops) ||
                    !value.retry.ops.every(isPlainObject) ||
                    !Array.isArray(value.retry.skippedOps) ||
                    !value.retry.skippedOps.every(isPlainObject) ||
                    !Array.isArray(value.retry.skipped) ||
                    !value.retry.skipped.every(isString) ||
                    (value.retry.memoryKept !== undefined && value.retry.memoryKept !== "filed"))
            )
                return null;
            return isString(value.id) &&
                isString(value.epoch) &&
                isString(value.target) &&
                checkLayers(value.scope, value.layers) &&
                (value.scope !== "record" || recordKind(value.target) !== null)
                ? (value as JournalRow)
                : null;
        case "composer":
            return isString(value.chatKey) &&
                isTime(value.updatedAt) &&
                (value.tabId === undefined || isString(value.tabId)) &&
                checkComposerValue(value.value)
                ? (value as JournalRow)
                : null;
        default:
            return null;
    }
}

/**
 * Request identity is an optional pair tied to a message id, as is the draft-send marker. Missing
 * draft text reads as empty. Older rows, including a sending hand-off in the draft row, remain readable.
 */
function checkComposerValue(value: unknown): value is ComposerValue {
    return (
        isPlainObject(value) &&
        isString(value.input) &&
        (value.draft === undefined || isString(value.draft)) &&
        (value.editor === undefined || isString(value.editor)) &&
        (value.pair === undefined ||
            (isPlainObject(value.pair) &&
                Number.isSafeInteger(value.pair.fileTagsLength) &&
                (value.pair.language === undefined || isString(value.pair.language)))) &&
        (value.hookDraft === undefined || value.hookDraft === true) &&
        (value.sent === undefined || (value.sent === "draft" && isString(value.userMessageId))) &&
        isString(value.translate) &&
        Array.isArray(value.files) &&
        Array.from(value.files).every(isString) &&
        (value.state === undefined || value.state === "sending") &&
        (value.userMessageId === undefined || isString(value.userMessageId)) &&
        (value.state !== "sending" || isString(value.userMessageId)) &&
        ((value.writerId === undefined && value.writerVersion === undefined) ||
            (isString(value.writerId) &&
                value.writerId.length > 0 &&
                isVersion(value.writerVersion) &&
                value.writerVersion > 0)) &&
        ((value.requestId === undefined && value.requestEpoch === undefined) ||
            (isString(value.requestId) && isString(value.requestEpoch) && isString(value.userMessageId)))
    );
}

/** Whether every record text of `layers` may be journaled (chat and order layers always may). */
function layersEligible(entry: ScopedLayers & { target: string }): boolean {
    if (entry.scope !== "record") {
        return true;
    }
    const kind = recordKind(entry.target);
    return (
        kind !== null &&
        Object.values(entry.layers).every(
            (layer) =>
                !layer ||
                isJournalEligible({ scope: "record", kind, text: layer.value.text, before: layer.value.before }),
        )
    );
}

/** A record target has exactly one separator, with a non-empty kind and id. */
function recordKind(target: string): string | null {
    const separator = target.indexOf(NUL);
    return separator > 0 && separator < target.length - 1 && target.indexOf(NUL, separator + 1) === -1
        ? target.slice(0, separator)
        : null;
}

function sizeOf(row: Omit<JournalRow, "size">): number {
    return journalValueSize({ ...row, size: 0 });
}

/**
 * `row` as it fits beside `others` bytes of the store: without what leads back to the saved copies
 * (`RecordBefore`) when there is no room for it, so that it never costs the edit or another row its place.
 */
function fitBefores<R extends MutationEntry | ResourceDraft>(row: R, others: number): R {
    const fits = row.size <= MAX_JOURNAL_ENTRY_BYTES && others + row.size <= MAX_JOURNAL_TOTAL_BYTES;
    if (fits || row.scope !== "record") return row;
    const layers = Object.fromEntries(
        Object.entries(row.layers).map(([name, layer]) => {
            const { before: _before, ...value } = layer.value;
            return [name, { ...layer, value }];
        }),
    );
    const slim = { ...row, layers } as R;
    slim.size = sizeOf(slim);
    return slim;
}

// --- The API ---

export type JournalLocks = Pick<LockManager, "request" | "query">;

export type DraftJournalDeps = {
    /** The IndexedDB factory; null or missing: the journal is off. */
    indexedDB?: IDBFactory | null;
    /** Web Locks; null or missing: the journal is off. */
    locks?: JournalLocks | null;
    /** This tab's `sessionStorage`; a throwing getter, null, or a throwing access: the journal is off. */
    storage?: () => Storage | null;
    now?: () => number;
    newId?: () => string;
    report?: (event: DiagnosticEventInput) => void;
    openTimeoutMs?: number;
    recoverTimeoutMs?: number;
};

export type JournalWrite =
    | { epoch: string; scope: "record"; target: string; version: number; layers: LayerWrites<"record"> }
    | { epoch: string; scope: "chat"; target: string; version: number; layers: LayerWrites<"chat"> }
    | { epoch: string; scope: "order"; target: string; version: number; layers: LayerWrites<"order"> };

/**
 * What became of one write: `written` (some named layer changed), `stale` (newer work or a later removal
 * covers every named layer), `ineligible` (a record text the journal may not hold: its layer was
 * removed), `skipped` (over a budget, or the key holds an unknown or reserved row), `failed` (the transaction or the
 * database failed), `off` (no journal).
 */
export type WriteOutcome = "written" | "stale" | "ineligible" | "skipped" | "failed" | "off";

/** Removes `layers` (all when omitted) of one entry through `version`: a layer written later stays. */
export type JournalRemoval = { epoch: string; scope: JournalScope; target: string; version: number; layers?: string[] };

/** A mutation entry with its key, as recovery reads it. */
export type KeyedEntry<T extends JournalRow> = T & { key: string };

export type DraftInput = { epoch: string; target: string; createdAt?: number; changedAt?: number } & (
    | { scope: "record"; layers: LayerWrites<"record"> }
    | { scope: "chat"; layers: LayerWrites<"chat"> }
    | { scope: "order"; layers: LayerWrites<"order"> }
);

/** A conflict capture has a stable id across failed flushes and a restore snapshot. */
export type ConflictDraft = DraftInput & { id: string };
export type JournalWriteResult = {
    committed: boolean;
    writes: WriteOutcome[];
    drafts: WriteOutcome[];
    /** How many keys the writes took from rows recovery had left reserved; absent when none. */
    displaced?: number;
};

/** Moves the named layers (all when omitted) to a draft unless one was written after `version`. */
export type DraftMove = JournalRemoval;

export type JournalRelease = { epoch: string; scope: JournalScope; target: string };

/** A send's hand-off: the consumed composer with the attempt's ids. */
export type ComposerSend = ComposerValue & { state: "sending"; userMessageId: string };
type ComposerRecoveryChecks = {
    landed(userMessageId: string): boolean;
    notify(): void;
    /** This send displaced an earlier one that only the page held, and that one is stored or has landed now. */
    released?(userMessageId: string): void;
};
type ComposerPutOptions = {
    /** The draft holds no edit by the user since its row was written, so a live row keeps its `createdAt`. */
    keepAge?: boolean;
    /**
     * The chat's row may hold a draft this composer has not shown. Unless it is the composer's own, the row
     * `observed` names or an earlier version of that, a written draft moves it to a recovery draft instead of
     * replacing it, then calls `moved`.
     */
    unseen?: { observed?: ComposerMatch; moved(): void };
};
type ComposerUpdate = (row: ComposerEntry | null, time: number) => ComposerValue | undefined;

export interface DraftJournal {
    /** Claims this tab's id and owner lock and opens the database; false: the journal stays off. Single-flight. */
    start(): Promise<boolean>;
    readonly enabled: boolean;
    /** This tab's journal id, once `start` succeeded. */
    readonly tabId: string | null;
    /** The keys of the mutation rows recovery has not settled yet: reserved, and neither released nor moved. */
    readonly reserved: ReadonlySet<string>;
    /** Recovery is over: newer work may take the keys it left reserved, moving their rows to recovery drafts. */
    yieldReserved(): void;
    /** The next per-tab version; a caller captures it with what it writes. */
    nextVersion(): number;
    /**
     * Applies captured-version removals and writes in one transaction; values are copied at the call.
     * Uncloneable layers (including state proxies or functions) fail with `journalFailed` `uncloneable`
     * and lose their older stored values, so recovery cannot replay replaced intent. Other items continue.
     *
     * Conflict drafts commit with cleanup, returning `{ committed, writes, drafts }`; `drafts` answers
     * each input draft at its own index. Capture-minted ids keep retries and restore snapshots on the
     * same draft key, where an earlier draft keeps its time. Ineligible captures return `ineligible`;
     * `tooLarge` or `budget` skips still commit cleanup. An uncloneable draft is reported as
     * `journalFailed` `uncloneable`, answers `failed`, and stays out of the transaction: the cleanup, the
     * writes and the other drafts still commit.
     */
    write(items: JournalWrite[], removals: JournalRemoval[], drafts: ConflictDraft[]): Promise<JournalWriteResult>;
    /** This tab's mutations of any age; recovery can also reserve rows added since startup. */
    readOwn(options?: { reserve?: boolean }): Promise<KeyedEntry<MutationEntry>[]>;
    /**
     * Re-keys closed tabs' rows, one transaction per tab under the recover lock (at most 5 s waiting
     * for it). A destination already held here drafts the orphan; ineligible rows are deleted.
     * A refused owner lock means the other tab is alive, even hidden or frozen, so its rows stay there.
     * Answers how many rows were adopted or made drafts.
     */
    adoptOrphans(): Promise<number>;
    /** Converts entries to drafts, each in the same transaction as its removal; answers each draft's id or null. */
    moveToDrafts(items: DraftMove[]): Promise<(string | null)[]>;
    /**
     * Startup and adopted mutation keys are reserved; writes (until `yieldReserved`) and removals skip
     * the whole key, rechecking after the transaction's row read. Release reads chat/order layers and
     * versions before freeing installed keys after commit; failure keeps them reserved. Empty answer on
     * failure or off.
     */
    release(items: JournalRelease[]): Promise<(StoredLayers<"chat"> | StoredLayers<"order"> | null)[]>;
    /** Stores a draft (reclaiming only expired drafts and composer rows); its id, or null when not stored. */
    putDraft(input: DraftInput): Promise<string | null>;
    readChatDraftRetry(id: string): Promise<{ version: number; retry?: ChatDraftRetry } | null>;
    saveChatDraftRetry(id: string, version: number, retry: ChatDraftRetry): Promise<boolean>;
    listDrafts(): Promise<DraftEntry[]>;
    /**
     * True once deleted or already absent, false on failure. While off, only a displaced send
     * held on this page can be deleted and return true.
     */
    removeDraft(id: string): Promise<boolean>;
    /** Restores this recovery into the empty composer only while its mounted owner accepts placement. */
    restoreComposerDraft(
        entry: ComposerRecovery,
        place: (value: ComposerValue) => boolean,
        missingFiles?: ReadonlySet<string>,
    ): Promise<boolean>;
    /** Composer calls start the journal on first use. Reads omit expired and unreadable rows. */
    readComposer(chatKey: string): Promise<ComposerValue | null>;
    /** The live editable row if it still holds exactly the draft `match` names, else null. */
    storedComposer(chatKey: string, match: ComposerMatch): Promise<StoredComposer | null>;
    /**
     * What became of such a row: "same", another writer's value, or "gone" if it was removed before it expired.
     * Live composer rows are never evicted, so a gone one was sent or cleared in another window. Undefined once
     * it has expired, or when it cannot be read.
     */
    recheckComposer(chatKey: string, stored: StoredComposer): Promise<ComposerValue | "same" | "gone" | undefined>;
    /**
     * Files text that no row holds any more as a recovery draft of the time it was typed, or of now if that has
     * expired; its id, or null when not stored.
     */
    fileComposer(chatKey: string, value: ComposerValue, typedAt: number): Promise<string | null>;
    /** All unexpired composer-related values, including memory fallbacks; null means the read failed. */
    listComposerValues(): Promise<ComposerValue[] | null>;
    /** Omits another live tab's in-flight send. The sending page also checks its own active sends. */
    readComposerSend(chatKey: string): Promise<ComposerSend | null>;
    /**
     * Writes the chat's draft. With `takeOver`, a written draft also deletes the hand-off still carrying
     * that message id in the same transaction: the draft now holds the send's text. This page's own
     * copies of that hand-off (one the journal could not write, a displaced one kept on the page) go
     * only after the draft was written, so a write that failed, was skipped or was stale leaves them as
     * the send's remaining copy. Without a journal only the hand-off the call found is dropped.
     * With `unseen`, a stored draft the user has not seen and the new one are both kept, or the new one
     * is skipped.
     */
    putComposer(
        chatKey: string,
        value: ComposerValue,
        takeOver?: string,
        options?: ComposerPutOptions,
    ): Promise<WriteOutcome>;
    /** The consumed draft, displaced hand-off and new hand-off change in one transaction. */
    putComposerSend(
        chatKey: string,
        value: ComposerSend,
        recovery?: ComposerRecoveryChecks,
        expected?: ComposerMatch,
    ): Promise<WriteOutcome>;
    /**
     * Checks the hand-off, editable draft and displaced recovery row in one write transaction,
     * matching the message id, any stored request id and any sending tab. Releases matching ownership.
     * Clears a known attempt's identity or adds retained identity only to a matching row without it;
     * absent, expired, unreadable and newer-attempt rows stay untouched. Composer fields and createdAt
     * survive; ordinary write budgets and failure reporting still apply.
     */
    updateComposerRequest(
        chatKey: string,
        attempt: { userMessageId: string; requestId?: string },
        retained?: { requestId: string; requestEpoch: string },
    ): Promise<void>;
    /**
     * A landed send deletes its matching hand-off and displaced recovery row in one transaction.
     * The editable draft loses the send's ids but keeps text typed again during the send.
     * A draft row with `state` and the same id is the sent text itself and is deleted too.
     */
    settleComposerSend(chatKey: string, userMessageId: string): Promise<void>;
    /**
     * Files the text of the editor named `editor`, replacing the one filed under `id` before; null deletes it.
     * Calls take effect in their order.
     */
    putEditorText(id: string, editor: string, text: string | null): Promise<WriteOutcome>;
    /** Deletes only the observed editable row, additionally checking `userMessageId` when supplied. */
    removeComposer(chatKey: string, condition?: { userMessageId?: string; expected?: ComposerMatch }): Promise<void>;
    /** Deletes the draft and hand-off of one chat, or of every chat of the character. */
    removeComposersOf(chaId: string, chatId?: string): Promise<void>;
    /** Deletes every expired draft and composer row, never a mutation entry; answers how many. */
    purgeExpired(): Promise<number>;
    /**
     * Ends the journal for this page: drains calls within the open deadline, aborts remaining
     * transactions, closes the connection, and releases the owner lock. Later calls answer as if off.
     * Once enabled, calls admitted before close are tracked synchronously, including in the same tick.
     * Composer calls still waiting for startup are not yet admitted and may answer off if close intervenes.
     */
    close(): Promise<void>;
}

type SyncReason = (typeof SYNC_REASONS)[number];

class JournalFailure extends Error {
    readonly reason: SyncReason;
    constructor(reason: SyncReason, message: string) {
        super(message);
        this.name = "JournalFailure";
        this.reason = reason;
    }
}

const failureReason = (error: unknown, fallback: SyncReason): SyncReason => {
    if (error instanceof JournalFailure) {
        return error.reason;
    }
    return error instanceof DOMException && error.name === "QuotaExceededError" ? "quota" : fallback;
};

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

/** Runs `step` for each cursor position (no other await may happen in between), resolving at the end. */
function eachCursor<C extends IDBCursor>(request: IDBRequest<C | null>, step: (cursor: C) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve();
                return;
            }
            try {
                step(cursor);
                cursor.continue();
            } catch (error) {
                reject(error);
            }
        };
        request.onerror = () => reject(request.error);
    });
}

/** Runs `body` in one transaction over `entries`; resolves with its result once the transaction committed. */
async function inTransaction<T>(
    db: IDBDatabase,
    mode: IDBTransactionMode,
    body: (store: IDBObjectStore) => Promise<T>,
    transactions: Map<IDBTransaction, () => void>,
    timeoutMs?: number,
): Promise<T> {
    const tx = db.transaction([ENTRIES], mode);
    let expire!: () => void;
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new JournalFailure("write", "The journal transaction was aborted"));
        tx.onerror = () => reject(tx.error ?? new JournalFailure("write", "The journal transaction failed"));
        expire = () => {
            reject(new JournalFailure("timeout", "The journal transaction did not finish in time"));
            try {
                tx.abort();
            } catch {}
        };
    });
    // An already aborted transaction can throw while obtaining its store, before work is raced.
    void done.catch(() => {});
    transactions.set(tx, expire);
    const timer = timeoutMs === undefined ? undefined : setTimeout(expire, timeoutMs);
    try {
        const work = body(tx.objectStore(ENTRIES)).catch((error: unknown) => {
            try {
                tx.abort();
            } catch {}
            throw error;
        });
        const [result] = await Promise.all([work, done]);
        return result;
    } finally {
        clearTimeout(timer);
        transactions.delete(tx);
    }
}

function schemaComplete(db: IDBDatabase): boolean {
    if (!db.objectStoreNames.contains(ENTRIES) || !db.objectStoreNames.contains(META)) {
        return false;
    }
    const tx = db.transaction([ENTRIES], "readonly");
    const indexNames = tx.objectStore(ENTRIES).indexNames;
    const complete = Object.values(INDEXES).every((name) => indexNames.contains(name));
    // No data was requested; do not leave this transaction queued behind another connection.
    tx.abort();
    return complete;
}

/** Creates whatever of the schema is missing; never deletes or recreates a store. */
function createMissing(db: IDBDatabase, tx: IDBTransaction): void {
    if (!db.objectStoreNames.contains(ENTRIES)) {
        db.createObjectStore(ENTRIES);
    }
    if (!db.objectStoreNames.contains(META)) {
        db.createObjectStore(META);
    }
    const entries = tx.objectStore(ENTRIES);
    for (const [name, keyPath] of Object.entries(INDEXES)) {
        if (!entries.indexNames.contains(name)) {
            entries.createIndex(name, keyPath);
        }
    }
}

function openOnce(factory: IDBFactory, version: number | undefined, onBlocked: () => void): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        let request: IDBOpenDBRequest;
        try {
            request = version === undefined ? factory.open(JOURNAL_DB_NAME) : factory.open(JOURNAL_DB_NAME, version);
        } catch (error) {
            reject(error);
            return;
        }
        request.onupgradeneeded = () => {
            if (request.transaction) {
                createMissing(request.result, request.transaction);
            }
        };
        request.onblocked = onBlocked;
        request.onerror = () => reject(request.error ?? new JournalFailure("unavailable", "The journal did not open"));
        request.onsuccess = () => resolve(request.result);
    });
}

/**
 * Opens the journal at its current version, and when a store or an index is missing, at the next one
 * with the missing parts created. Another tab's upgrade in between (`VersionError`) starts over.
 */
async function openJournalDatabase(factory: IDBFactory, onBlocked: () => void): Promise<IDBDatabase> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const db = await openOnce(factory, undefined, onBlocked);
        if (schemaComplete(db)) {
            return db;
        }
        const next = db.version + 1;
        db.close();
        let upgraded: IDBDatabase;
        try {
            upgraded = await openOnce(factory, next, onBlocked);
        } catch (error) {
            if (error instanceof DOMException && error.name === "VersionError") {
                continue;
            }
            throw error;
        }
        if (schemaComplete(upgraded)) {
            return upgraded;
        }
        upgraded.close();
    }
    throw new JournalFailure("unavailable", "The journal's stores could not be created");
}

function defaultStorage(): Storage | null {
    return globalThis.sessionStorage ?? null;
}

/** A draft journal for this page (`deps` default to the page's IndexedDB, Web Locks, and `sessionStorage`). */
export function createDraftJournal(deps: DraftJournalDeps = {}): DraftJournal {
    const factory = deps.indexedDB === undefined ? (globalThis.indexedDB ?? null) : deps.indexedDB;
    const locks = deps.locks === undefined ? (globalThis.navigator?.locks ?? null) : deps.locks;
    const storage = deps.storage ?? defaultStorage;
    const now = deps.now ?? Date.now;
    const mintId = deps.newId ?? newId;
    const openTimeoutMs = deps.openTimeoutMs ?? JOURNAL_OPEN_TIMEOUT_MS;
    const recoverTimeoutMs = deps.recoverTimeoutMs ?? JOURNAL_RECOVER_TIMEOUT_MS;
    const reportTo = deps.report ?? recordClientEvent;

    let enabled = false;
    /** No call is admitted once set; calls admitted before it still reach the database while `close` drains. */
    let closed = false;
    /** Set when `close` has drained (or stopped waiting): no call reaches the database after it. */
    let ended = false;
    let tabId: string | null = null;
    let counter = 0;
    let db: IDBDatabase | null = null;
    let opening: Promise<IDBDatabase> | null = null;
    let blocked = false;
    let started: Promise<boolean> | null = null;
    let closing: Promise<void> | null = null;
    let releaseOwner: (() => void) | null = null;
    let ownerHeld: Promise<unknown> | null = null;
    const recoverAborts = new Set<AbortController>();
    const inFlight = new Set<Promise<unknown>>();
    const transactions = new Map<IDBTransaction, () => void>();
    /** Removal fences: `key` (every layer) or `key\0layer` → the version removed through. */
    const fences = new Map<string, number>();
    /** Mutation rows held before this page's writes still belong to recovery. */
    const reserved = new Set<string>();
    /** Set when recovery is over (`yieldReserved`). */
    let yielding = false;

    const report = (event: DiagnosticEventInput) => {
        try {
            reportTo(event);
        } catch {}
    };
    const reportFailure = (error: unknown, fallback: SyncReason) => {
        console.warn("[Draft journal]", error);
        report({ kind: "sync", phase: "journalFailed", reason: failureReason(error, fallback) });
    };

    function raiseFence(name: string, version: number) {
        if ((fences.get(name) ?? -Infinity) < version) {
            fences.set(name, version);
        }
    }
    const fenceOf = (key: string, layer: string) =>
        Math.max(fences.get(key) ?? -Infinity, fences.get(`${key}${NUL}${layer}`) ?? -Infinity);

    /** The open connection, opening it once at a time; a caller waits at most `openTimeoutMs`. */
    function connection(): Promise<IDBDatabase> {
        if (ended || !factory) {
            return Promise.reject(new JournalFailure("unavailable", "The journal is closed"));
        }
        if (db) {
            return Promise.resolve(db);
        }
        if (!opening) {
            blocked = false;
            opening = openJournalDatabase(factory, () => {
                blocked = true;
            }).then(
                (opened) => {
                    opening = null;
                    if (ended) {
                        opened.close();
                        throw new JournalFailure("unavailable", "The journal is closed");
                    }
                    opened.onversionchange = () => {
                        opened.close();
                        if (db === opened) {
                            db = null;
                        }
                    };
                    opened.onclose = () => {
                        if (db === opened) {
                            db = null;
                        }
                    };
                    db = opened;
                    return opened;
                },
                (error: unknown) => {
                    opening = null;
                    throw error;
                },
            );
            // A caller that stopped waiting leaves the open to finish; nobody else may be listening.
            opening.catch(() => {});
        }
        const pending = opening;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(
                () => reject(new JournalFailure(blocked ? "blocked" : "timeout", "The journal did not open in time")),
                openTimeoutMs,
            );
            pending.then(
                (value) => {
                    clearTimeout(timer);
                    resolve(value);
                },
                (error: unknown) => {
                    clearTimeout(timer);
                    reject(error);
                },
            );
        });
    }

    /** Runs `body` as a tracked call while the journal is on; `fallback` when it is off. */
    function tracked<T>(fallback: T, body: () => Promise<T>): Promise<T> {
        if (!enabled || closed) {
            return Promise.resolve(fallback);
        }
        const run = body();
        inFlight.add(run);
        void run.finally(() => inFlight.delete(run)).catch(() => {});
        return run;
    }

    /**
     * `tracked`, starting the journal first; tracked at once when it already started, so a call made
     * before `close` in the same tick is drained like any other.
     */
    function afterStart<T>(fallback: T, body: () => Promise<T>): Promise<T> {
        if (enabled) {
            return tracked(fallback, body);
        }
        return (started ??= start()).then(() => tracked(fallback, body));
    }

    /** `body` over the open connection, unless the journal ended while it opened. */
    async function withDatabase<T>(
        mode: IDBTransactionMode,
        body: (store: IDBObjectStore) => Promise<T>,
        timeoutMs?: number,
    ): Promise<T> {
        const opened = await connection();
        if (ended) {
            throw new JournalFailure("unavailable", "The journal is closed");
        }
        return inTransaction(opened, mode, body, transactions, timeoutMs);
    }

    function readTabId(store: Storage): string | null {
        const saved = store.getItem(JOURNAL_TAB_KEY);
        return saved && saved.length > 0 ? saved : null;
    }

    /** Takes `name` if no one holds it, keeping it until the returned release runs; null when refused. */
    function claimOwner(name: string): Promise<{ release: () => void; held: Promise<unknown> } | null> {
        return new Promise((resolve, reject) => {
            let release!: () => void;
            const until = new Promise<void>((done) => {
                release = done;
            });
            let granted = false;
            const held = locks!.request(name, { ifAvailable: true }, (lock) => {
                if (!lock) {
                    resolve(null);
                    return null;
                }
                granted = true;
                resolve({ release, held });
                return until;
            });
            held.catch((error: unknown) => {
                if (!granted) {
                    reject(error);
                }
            });
        });
    }

    async function seed(reclaimed: boolean): Promise<void> {
        const own = tabId!;
        const { highest, unknown } = await withDatabase(
            reclaimed ? "readwrite" : "readonly",
            async (store) => {
                const total = await requestValue(store.count());
                let current = await requestValue(store.index(INDEXES.format).count(JOURNAL_FORMAT));
                await eachCursor(
                    store.index(INDEXES.format).openCursor(IDBKeyRange.only(COMPOSER_DRAFT_FORMAT)),
                    (cursor) => {
                        if (checkJournalRow(cursor.value)?.type === "composer") current++;
                    },
                );
                await eachCursor(
                    store.index(INDEXES.format).openCursor(IDBKeyRange.only(PARTIAL_CHAT_DRAFT_FORMAT)),
                    (cursor) => {
                        if (checkJournalRow(cursor.value)?.format === PARTIAL_CHAT_DRAFT_FORMAT) current++;
                    },
                );
                let highest = 0;
                let malformed = 0;
                await eachCursor(store.index(INDEXES.tabId).openCursor(IDBKeyRange.only(own)), (cursor) => {
                    const row = checkJournalRow(cursor.value);
                    if (row?.type === "mutation") {
                        highest = Math.max(highest, row.version);
                        reserved.add(String(cursor.primaryKey));
                    } else if (reclaimed && row?.type === "composer" && row.value.state === "sending") {
                        // This page holds the tab lock and has not admitted writes yet. The old
                        // page's attempt ended even if the reloaded page opens a different chat.
                        delete row.tabId;
                        row.size = sizeOf(row);
                        cursor.update(row);
                    } else if (isPlainObject(cursor.value) && cursor.value.format === JOURNAL_FORMAT) {
                        malformed++;
                    }
                });
                return { highest, unknown: total - current + malformed };
            },
            openTimeoutMs,
        );
        counter = Math.max(counter, highest);
        if (unknown > 0) {
            report({ kind: "sync", phase: "journalSkipped", reason: "format", entries: unknown });
        }
    }

    async function start(): Promise<boolean> {
        let store: Storage | null;
        let savedId: string | null = null;
        try {
            store = storage();
            // Touch it: a storage that throws on access (a blocked one) counts as missing.
            if (store) {
                savedId = readTabId(store);
            }
        } catch {
            store = null;
        }
        if (!factory || !locks || !store || closed) {
            report({ kind: "sync", phase: "journalFailed", reason: "unavailable" });
            return false;
        }
        let claimed: { release: () => void; held: Promise<unknown> } | null = null;
        try {
            let id = savedId;
            for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS && !claimed; attempt++) {
                if (!id || attempt > 0) {
                    id = mintId();
                    store.setItem(JOURNAL_TAB_KEY, id);
                }
                claimed = await claimOwner(ownerLockName(id));
                if (claimed) {
                    tabId = id;
                }
            }
        } catch (error) {
            reportFailure(error, "unavailable");
            return false;
        }
        if (!claimed) {
            report({ kind: "sync", phase: "journalFailed", reason: "unavailable" });
            return false;
        }
        releaseOwner = claimed.release;
        ownerHeld = claimed.held;
        if (closed) {
            releaseOwner();
            return false;
        }
        try {
            await seed(tabId === savedId);
        } catch (error) {
            reportFailure(error, "readFailed");
            releaseOwner?.();
            releaseOwner = null;
            db?.close();
            db = null;
            return false;
        }
        if (closed) {
            return false;
        }
        enabled = true;
        return true;
    }

    /** Stamps and merges one write into `existing`; the names it removed and whether anything changed. */
    function applyWrite(
        existing: MutationEntry | null,
        key: string,
        item: JournalWrite,
        eligible: Set<string>,
        createdAt?: number,
        removals: { version: number; layers: readonly string[] | null }[] = [],
    ): { row: MutationEntry | null; changed: boolean; ineligible: boolean; touched: string[] } {
        const layers: Record<string, StoredLayer<unknown>> = { ...(existing?.layers ?? {}) };
        let changed = false;
        let ineligible = false;
        const touched: string[] = [];
        for (const [name, value] of Object.entries(item.layers as Record<string, unknown>)) {
            if (value === undefined) {
                continue;
            }
            const stored = layers[name];
            const removing = value === null || !eligible.has(name);
            if (value !== null && !eligible.has(name)) {
                ineligible = true;
            }
            if (removing) {
                if (stored && stored.version < item.version) {
                    delete layers[name];
                    changed = true;
                }
                continue;
            }
            const removalFence = Math.max(
                -Infinity,
                ...removals
                    .filter(({ layers }) => layers === null || layers.includes(name))
                    .map(({ version }) => version),
            );
            if (
                item.version <= Math.max(fenceOf(key, name), removalFence) ||
                (stored && stored.version >= item.version)
            ) {
                continue;
            }
            layers[name] = { version: item.version, value };
            touched.push(name);
            changed = true;
        }
        if (!changed) {
            return { row: existing ?? null, changed, ineligible, touched };
        }
        const versions = Object.values(layers).map((layer) => layer.version);
        if (versions.length === 0) {
            return { row: null, changed, ineligible, touched };
        }
        const time = now();
        const base = {
            format: JOURNAL_FORMAT,
            type: "mutation" as const,
            epoch: item.epoch,
            tabId: tabId!,
            target: item.target,
            version: Math.max(...versions),
            createdAt: existing?.createdAt ?? createdAt ?? time,
            updatedAt: time,
            size: 0,
        };
        const row = { ...base, scope: item.scope, layers } as MutationEntry;
        row.size = sizeOf(row);
        return { row, changed, ineligible, touched };
    }

    /** The bytes the readable rows' `size` index sums to. */
    async function totalSize(store: IDBObjectStore): Promise<number> {
        let total = 0;
        await eachCursor(store.index(INDEXES.size).openKeyCursor(), (cursor) => {
            if (isSize(cursor.key)) {
                total += cursor.key;
            }
        });
        return total;
    }

    /**
     * Evicts recovery drafts, and expired editor texts and composer drafts, oldest first, until at least `needed`
     * bytes are freed; answers the bytes freed. Evicts nothing when they cannot free that much. `keep` is never
     * evicted; `expiredOnly` also protects live recovery drafts.
     */
    async function evict(
        store: IDBObjectStore,
        needed: number,
        keep: ReadonlySet<string>,
        expiredOnly = false,
    ): Promise<number> {
        return (await prepareEviction(store, keep, expiredOnly))(needed);
    }

    /** Collects candidates once so repeated admissions can use the remaining bytes without rescanning. */
    async function prepareEviction(store: IDBObjectStore, keep: ReadonlySet<string>, expiredOnly: boolean) {
        const candidates: { key: string; createdAt: number; size: number }[] = [];
        let available = 0;
        const time = now();
        const collect = (prefix: string, expiredOnly: boolean) =>
            eachCursor(store.openCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`)), (cursor) => {
                const row = checkJournalRow(cursor.value);
                const key = String(cursor.primaryKey);
                // The page that filed an editor's text no longer asks before it closes.
                const editor = row?.type === "composer" && row.value.editor !== undefined;
                if (row && !keep.has(key) && (!(expiredOnly || editor) || isExpired(row.createdAt, time))) {
                    candidates.push({ key, createdAt: row.createdAt, size: row.size });
                    available += row.size;
                }
            });
        await collect(DRAFT_PREFIX, expiredOnly);
        await collect(COMPOSER_PREFIX, true);
        candidates.sort((a, b) => a.createdAt - b.createdAt);
        let next = 0;
        return (needed: number): number => {
            if (available < needed) return 0;
            let freed = 0;
            while (freed < needed) {
                const candidate = candidates[next++];
                store.delete(candidate.key);
                freed += candidate.size;
            }
            available -= freed;
            return freed;
        };
    }

    function writeBatch(
        items: JournalWrite[],
        removals: JournalRemoval[],
        drafts: ConflictDraft[],
    ): Promise<JournalWriteResult> {
        const outcome = (value: WriteOutcome): JournalWriteResult => ({
            committed: false,
            writes: items.map(() => value),
            drafts: drafts.map(() => value),
        });
        if (!enabled || closed) {
            return Promise.resolve(outcome("off"));
        }
        // Each draft is copied on its own: one that cannot be cloned fails alone (null here), so the
        // cleanup and the other drafts of the batch are not held back by it.
        const preparedDrafts = drafts.map((input): { row: ResourceDraft; eligible: boolean } | null => {
            try {
                const layers = Object.fromEntries(
                    Object.entries(input.layers)
                        .filter(([, value]) => value != null)
                        .map(([name, value]) => [name, { version: 0, value }]),
                );
                const row = draftOf(
                    { ...input, layers, createdAt: input.createdAt ?? now() } as ScopedLayers & {
                        epoch: string;
                        target: string;
                        createdAt: number;
                    },
                    input.id,
                    { measure: false },
                );
                if (!layersEligible(row)) return { row, eligible: false };
                return { row: structuredClone(row), eligible: true };
            } catch (error) {
                reportFailure(error, "uncloneable");
                return null;
            }
        });
        // Copy at the call (the caller's objects may change while the database opens) and decide
        // eligibility and fences now, in call order.
        const prepared = items.map((item) => {
            let copy: JournalWrite;
            try {
                copy = { ...item, layers: structuredClone(item.layers) } as JournalWrite;
            } catch (error) {
                // As for a skipped write, the older values of its layers go too: recovery must not replay
                // a value this one replaced.
                reportFailure(error, "uncloneable");
                const key = mutationKey(item.epoch, tabId!, item.scope, item.target);
                let names: string[] = [];
                try {
                    names = Object.entries(item.layers)
                        .filter(([, value]) => value !== undefined)
                        .map(([name]) => name);
                } catch {}
                for (const name of names) {
                    raiseFence(`${key}${NUL}${name}`, item.version);
                }
                return { uncloneable: true as const, key, version: item.version, names };
            }
            const key = mutationKey(copy.epoch, tabId!, copy.scope, copy.target);
            const eligible = new Set<string>();
            let excluded = false;
            if (copy.scope === "record") {
                const kind = recordKind(copy.target);
                excluded = kind === null || !isJournalEligible({ scope: "record", kind, text: null });
                for (const [name, value] of Object.entries(copy.layers)) {
                    if (
                        !excluded &&
                        kind !== null &&
                        value &&
                        isJournalEligible({ scope: "record", kind, text: value.text, before: value.before })
                    ) {
                        eligible.add(name);
                    }
                }
            } else {
                for (const name of Object.keys(copy.layers)) {
                    eligible.add(name);
                }
            }
            if (excluded) {
                raiseFence(key, copy.version);
            }
            for (const [name, value] of Object.entries(copy.layers)) {
                if (value === null || (value !== undefined && !eligible.has(name))) {
                    raiseFence(`${key}${NUL}${name}`, copy.version);
                }
            }
            return { item: copy, key, eligible, excluded };
        });
        // A replacement must pass admission before its same-key cleanup becomes durable or fenced.
        // Ineligible and uncloneable writes retain their existing removal semantics.
        const replacements = new Set(
            prepared.flatMap((entry) =>
                "item" in entry &&
                !entry.excluded &&
                Object.entries(entry.item.layers).some(([name, value]) => value != null && entry.eligible.has(name))
                    ? [entry.key]
                    : [],
            ),
        );
        const preparedRemovals = prepareRemovals(removals, replacements);
        const groups = new Map<string, { entry: (typeof prepared)[number]; index: number }[]>();
        prepared.forEach((entry, index) => {
            const group = groups.get(entry.key) ?? [];
            group.push({ entry, index });
            groups.set(entry.key, group);
        });
        return tracked(outcome("off"), async (): Promise<JournalWriteResult> => {
            const events: DiagnosticEventInput[] = [];
            const taken: string[] = [];
            try {
                const outcomes = await withDatabase("readwrite", async (store) => {
                    // A draft's two days start with the conflict: a page can wait longer than that for its server,
                    // and the notice points to the draft only now. A retry of the same draft keeps them.
                    const captures = [];
                    for (const draft of preparedDrafts) {
                        if (!draft) {
                            captures.push(null);
                            continue;
                        }
                        const row = draft.row;
                        const key = draftKey(row.id);
                        const raw: unknown = await requestValue(store.get(key));
                        const previous = checkJournalRow(raw);
                        if (previous?.type === "draft") row.createdAt = previous.createdAt;
                        row.size = sizeOf(row);
                        captures.push({
                            ...draft,
                            key,
                            previous,
                            blocked:
                                raw !== undefined &&
                                (previous?.type !== "draft" || previous.format === PARTIAL_CHAT_DRAFT_FORMAT),
                        });
                    }
                    const removed = await removeRows(
                        store,
                        preparedRemovals.filter(({ key }) => !replacements.has(key)),
                    );
                    let total: number | undefined;
                    const answers: WriteOutcome[] = new Array(items.length);
                    const draftAnswers: WriteOutcome[] = [];
                    const protectedDrafts = new Set(captures.flatMap((capture) => (capture ? [capture.key] : [])));
                    // This batch only writes mutations and protected drafts, so no new candidates can appear.
                    let reclaim: Awaited<ReturnType<typeof prepareEviction>> | undefined;
                    for (const capture of captures) {
                        if (!capture) {
                            draftAnswers.push("failed");
                            continue;
                        }
                        const { key, previous, eligible, blocked } = capture;
                        if (blocked || !eligible) {
                            draftAnswers.push(blocked ? "skipped" : "ineligible");
                            continue;
                        }
                        total ??= await totalSize(store);
                        const row = fitBefores(capture.row, total - (previous?.size ?? 0));
                        let skipped: SyncReason | null = row.size > MAX_JOURNAL_ENTRY_BYTES ? "tooLarge" : null;
                        if (!skipped) {
                            const needed = total - (previous?.size ?? 0) + row.size - MAX_JOURNAL_TOTAL_BYTES;
                            if (needed > 0) {
                                reclaim ??= await prepareEviction(store, protectedDrafts, false);
                                total -= reclaim(needed);
                            }
                            if (total - (previous?.size ?? 0) + row.size > MAX_JOURNAL_TOTAL_BYTES) skipped = "budget";
                        }
                        if (skipped) {
                            // Budgets bound recovery too: cleanup still commits when a draft cannot fit.
                            events.push({ kind: "sync", phase: "journalSkipped", reason: skipped, entries: 1 });
                            draftAnswers.push("skipped");
                            continue;
                        }
                        store.put(row, key);
                        if (total !== undefined) total += row.size - (previous?.size ?? 0);
                        draftAnswers.push("written");
                    }
                    for (const [key, group] of groups) {
                        const deferred = replacements.has(key)
                            ? preparedRemovals.filter((item) => item.key === key)
                            : [];
                        const raw: unknown = await requestValue(store.get(key));
                        const checked = checkJournalRow(raw);
                        const stored = checked?.type === "mutation" ? checked : null;
                        const unknown = raw !== undefined && !stored;
                        // A row recovery left behind makes room for newer work, and a draft keeps what it held.
                        const takesOver = yielding && !unknown && reserved.has(key) && replacements.has(key);
                        const displaced = takesOver && stored && layersEligible(stored) ? filedDraft(stored) : null;
                        const original = takesOver ? null : stored;
                        const replacedSize = (stored?.size ?? 0) - (displaced?.size ?? 0);
                        // Adoption may have reserved the key while the transaction waited. Unknown rows stay intact.
                        const blocked = unknown || (reserved.has(key) && !takesOver);
                        // Stage this key's edits in order. Until admission, both the store and total still
                        // include the original row, even if a removal would have cleared its last layer.
                        let current = original;
                        for (const { version, layers } of deferred) {
                            if (blocked || !current) break;
                            const kept = trimThrough(current, version, layers);
                            if (!kept) removed.set(key, current.createdAt);
                            current = kept;
                        }
                        const groupAnswers: WriteOutcome[] = [];
                        let budgetSkipped = false;
                        for (const { entry } of group) {
                            if ("uncloneable" in entry) {
                                if (!blocked && current) current = trimThrough(current, entry.version, entry.names);
                                groupAnswers.push("failed");
                                continue;
                            }
                            if (blocked) {
                                groupAnswers.push("skipped");
                                continue;
                            }
                            const { item, eligible, excluded } = entry;
                            if (excluded) {
                                if (current) current = trimThrough(current, item.version, null);
                                groupAnswers.push("ineligible");
                                continue;
                            }
                            const result = applyWrite(current, key, item, eligible, removed.get(key), deferred);
                            let { row } = result;
                            let skipped: SyncReason | null = null;
                            if (row && result.touched.length > 0) {
                                total ??= await totalSize(store);
                                row = fitBefores(row, total - replacedSize);
                            }
                            if (row && result.touched.length > 0 && row.size > MAX_JOURNAL_ENTRY_BYTES) {
                                skipped = "tooLarge";
                            } else if (row && result.touched.length > 0) {
                                total ??= await totalSize(store);
                                const after = total - replacedSize + row.size;
                                if (after > MAX_JOURNAL_TOTAL_BYTES) {
                                    reclaim ??= await prepareEviction(store, protectedDrafts, false);
                                    total -= reclaim(after - MAX_JOURNAL_TOTAL_BYTES);
                                    if (total - replacedSize + row.size > MAX_JOURNAL_TOTAL_BYTES) {
                                        skipped = "budget";
                                    }
                                }
                            }
                            if (skipped && deferred.length > 0) {
                                // Roll back this key's entire swap, including earlier writes in this batch.
                                // Its compact source is still the last durable copy of the refused edits.
                                budgetSkipped = true;
                                events.push({ kind: "sync", phase: "journalSkipped", reason: skipped, entries: 1 });
                                break;
                            }
                            if (skipped) {
                                // The newer values are not written; their older values go too.
                                for (const name of result.touched) {
                                    raiseFence(`${key}${NUL}${name}`, item.version);
                                }
                                row = row ? trimThrough(row, item.version, result.touched) : null;
                                events.push({ kind: "sync", phase: "journalSkipped", reason: skipped, entries: 1 });
                            }
                            if (!result.changed && !skipped) {
                                groupAnswers.push(result.ineligible ? "ineligible" : "stale");
                                continue;
                            }
                            current = row;
                            groupAnswers.push(skipped ? "skipped" : result.ineligible ? "ineligible" : "written");
                        }
                        if (budgetSkipped) {
                            for (const { index } of group) answers[index] = "skipped";
                        } else {
                            if (current !== original) {
                                if (total !== undefined) total -= replacedSize;
                                if (takesOver) taken.push(key);
                                if (displaced) {
                                    const id = draftKey(displaced.id);
                                    protectedDrafts.add(id);
                                    store.put(displaced, id);
                                }
                                if (current) {
                                    if (current.size === 0) current.size = sizeOf(current);
                                    store.put(current, key);
                                    if (total !== undefined) total += current.size;
                                } else store.delete(key);
                            }
                            for (const removal of deferred) fenceRemoval(removal);
                            group.forEach(({ index }, offset) => {
                                answers[index] = groupAnswers[offset];
                            });
                        }
                    }
                    return {
                        committed: true,
                        writes: answers,
                        drafts: draftAnswers,
                        ...(taken.length > 0 ? { displaced: taken.length } : {}),
                    };
                });
                for (const key of taken) reserved.delete(key);
                events.forEach(report);
                return outcomes;
            } catch (error) {
                reportFailure(error, "write");
                return outcome("failed");
            }
        });
    }

    /**
     * `row` without the layers of `names` (all when null) written at or before `version`; null when no
     * layer is left. Trimmed rows have size zero until persisted so a replacement need only measure its final row.
     */
    function trimThrough<R extends MutationEntry>(row: R, version: number, names: readonly string[] | null): R | null {
        const layers: Record<string, StoredLayer<unknown>> = { ...row.layers };
        let changed = false;
        for (const [name, layer] of Object.entries(layers)) {
            if ((names === null || names.includes(name)) && layer.version <= version) {
                delete layers[name];
                changed = true;
            }
        }
        if (!changed) {
            return row;
        }
        const versions = Object.values(layers).map((layer) => layer.version);
        if (versions.length === 0) {
            return null;
        }
        return { ...row, layers, version: Math.max(...versions), updatedAt: now(), size: 0 } as R;
    }

    function fenceRemoval({
        key,
        version,
        layers,
    }: {
        key: string;
        version: number;
        layers: readonly string[] | null;
    }) {
        for (const name of layers ?? [null]) raiseFence(name === null ? key : `${key}${NUL}${name}`, version);
    }

    function prepareRemovals(items: JournalRemoval[], deferred: ReadonlySet<string>) {
        return items.map((item) => {
            const key = mutationKey(item.epoch, tabId!, item.scope, item.target);
            const removal = { key, version: item.version, layers: item.layers ? [...item.layers] : null };
            if (!deferred.has(key)) fenceRemoval(removal);
            return removal;
        });
    }

    /** Returns creation times of removed rows so a combined write preserves their retention window. */
    async function removeRows(store: IDBObjectStore, items: ReturnType<typeof prepareRemovals>) {
        const removed = new Map<string, number>();
        for (const { key, version, layers } of items) {
            const existing = checkJournalRow(await requestValue(store.get(key)));
            if (reserved.has(key) || existing?.type !== "mutation") {
                continue;
            }
            const kept = trimThrough(existing, version, layers);
            if (!kept) {
                removed.set(key, existing.createdAt);
                store.delete(key);
            } else if (kept !== existing) {
                kept.size = sizeOf(kept);
                store.put(kept, key);
            }
        }
        return removed;
    }

    function readOwn({ reserve = false }: { reserve?: boolean } = {}): Promise<KeyedEntry<MutationEntry>[]> {
        return tracked([], async () => {
            const own = tabId!;
            try {
                return await withDatabase("readonly", async (store) => {
                    const rows: KeyedEntry<MutationEntry>[] = [];
                    await eachCursor(store.index(INDEXES.tabId).openCursor(IDBKeyRange.only(own)), (cursor) => {
                        const row = checkJournalRow(cursor.value);
                        if (row?.type === "mutation") {
                            if (reserve) reserved.add(String(cursor.primaryKey));
                            rows.push({ ...row, key: String(cursor.primaryKey) });
                        }
                    });
                    return rows;
                });
            } catch (error) {
                reportFailure(error, "readFailed");
                return [];
            }
        });
    }

    /** A draft row of `entry`'s layers, keeping its times. */
    function draftOf(
        entry: ScopedLayers & { epoch: string; target: string; createdAt: number; changedAt?: number },
        id: string,
        { measure = true } = {},
    ): ResourceDraft {
        const base = {
            format: JOURNAL_FORMAT,
            type: "draft" as const,
            id,
            epoch: entry.epoch,
            target: entry.target,
            createdAt: entry.createdAt,
            ...(entry.changedAt === undefined ? {} : { changedAt: entry.changedAt }),
            size: 0,
        };
        const row = { ...base, scope: entry.scope, layers: entry.layers } as ResourceDraft;
        if (measure) row.size = sizeOf(row);
        return row;
    }

    /** The draft a stored entry becomes. The list shows it from now on, so its time starts now, however old it is. */
    const filedDraft = (row: MutationEntry) =>
        draftOf({ ...row, createdAt: now(), changedAt: row.createdAt }, mintId());

    /** Re-keys `other`'s rows to this tab in one transaction; answers how many it took. */
    async function transfer(other: string): Promise<number> {
        const own = tabId!;
        const time = now();
        const { taken, adoptedTargets } = await withDatabase(
            "readwrite",
            async (store) => {
                const rows: { key: string; row: MutationEntry }[] = [];
                await eachCursor(store.index(INDEXES.tabId).openCursor(IDBKeyRange.only(other)), (cursor) => {
                    const row = checkJournalRow(cursor.value);
                    if (row?.type === "mutation") {
                        rows.push({ key: String(cursor.primaryKey), row });
                    }
                });
                let taken = 0;
                const adoptedTargets: string[] = [];
                for (const { key, row } of rows) {
                    if (!layersEligible(row)) {
                        store.delete(key);
                        continue;
                    }
                    const version = ++counter;
                    const layers = Object.fromEntries(
                        Object.entries(row.layers).map(([name, layer]) => [name, { version, value: layer.value }]),
                    );
                    const target = mutationKey(row.epoch, own, row.scope, row.target);
                    const occupied = (await requestValue(store.getKey(target))) !== undefined;
                    if (occupied) {
                        const draft = filedDraft(row);
                        store.put(draft, draftKey(draft.id));
                    } else {
                        const adopted = { ...row, tabId: own, version, layers, updatedAt: time } as MutationEntry;
                        adopted.size = sizeOf(adopted);
                        store.put(adopted, target);
                        adoptedTargets.push(target);
                    }
                    store.delete(key);
                    taken++;
                }
                return { taken, adoptedTargets };
            },
            openTimeoutMs,
        );
        // Only committed rows belong to this page's recovery reservation set.
        for (const target of adoptedTargets) reserved.add(target);
        return taken;
    }

    function adoptOrphans(): Promise<number> {
        return tracked(0, async () => {
            const own = tabId!;
            const abort = new AbortController();
            recoverAborts.add(abort);
            const timer = setTimeout(() => abort.abort(), recoverTimeoutMs);
            let taken = 0;
            const events: DiagnosticEventInput[] = [];
            try {
                await locks!.request(JOURNAL_RECOVER_LOCK, { mode: "exclusive", signal: abort.signal }, async () => {
                    clearTimeout(timer);
                    const others = await withDatabase(
                        "readonly",
                        async (store) => {
                            const ids: string[] = [];
                            await eachCursor(store.index(INDEXES.tabId).openKeyCursor(null, "nextunique"), (cursor) => {
                                if (typeof cursor.key === "string" && cursor.key !== own) {
                                    ids.push(cursor.key);
                                }
                            });
                            return ids;
                        },
                        openTimeoutMs,
                    );
                    for (const other of others) {
                        if (closed) {
                            break;
                        }
                        await locks!.request(ownerLockName(other), { ifAvailable: true }, async (lock) => {
                            // Refused: that tab is alive (hidden or frozen included); its rows stay.
                            if (!lock || closed) {
                                return;
                            }
                            const count = await transfer(other);
                            if (count > 0) {
                                taken += count;
                                events.push({
                                    kind: "sync",
                                    phase: "journalRecovered",
                                    reason: "orphan",
                                    entries: count,
                                });
                            }
                        });
                    }
                });
            } catch (error) {
                if (!closed) {
                    reportFailure(
                        abort.signal.aborted
                            ? new JournalFailure("timeout", "The recover lock was not granted in time")
                            : error,
                        "write",
                    );
                }
            } finally {
                clearTimeout(timer);
                recoverAborts.delete(abort);
            }
            events.forEach(report);
            return taken;
        });
    }

    function moveToDrafts(items: DraftMove[]): Promise<(string | null)[]> {
        if (!enabled || closed) {
            return Promise.resolve(items.map(() => null));
        }
        const prepared = items.map((item) => {
            const key = mutationKey(item.epoch, tabId!, item.scope, item.target);
            return { key, version: item.version, layers: item.layers ? [...item.layers] : null };
        });
        return tracked(
            items.map(() => null),
            async () => {
                try {
                    const freed: string[] = [];
                    const ids = await withDatabase("readwrite", async (store) => {
                        const answers: (string | null)[] = [];
                        for (const { key, version, layers } of prepared) {
                            const row = checkJournalRow(await requestValue(store.get(key)));
                            for (const name of layers ?? [null])
                                raiseFence(name === null ? key : `${key}${NUL}${name}`, version);
                            if (
                                row?.type !== "mutation" ||
                                Object.entries(row.layers).some(
                                    ([name, layer]) => (!layers || layers.includes(name)) && layer.version > version,
                                )
                            ) {
                                answers.push(null);
                                continue;
                            }
                            if (!layersEligible(row)) {
                                store.delete(key);
                                freed.push(key);
                                answers.push(null);
                                continue;
                            }
                            const selected = Object.fromEntries(
                                Object.entries(row.layers).filter(([name]) => !layers || layers.includes(name)),
                            );
                            if (layers && Object.keys(selected).length === 0) {
                                answers.push(null);
                                continue;
                            }
                            const draft = filedDraft({ ...row, layers: selected } as MutationEntry);
                            store.put(draft, draftKey(draft.id));
                            const remaining = Object.fromEntries(
                                Object.entries(row.layers).filter(([name]) => layers && !layers.includes(name)),
                            );
                            if (Object.keys(remaining).length > 0) {
                                const kept = { ...row, layers: remaining };
                                kept.size = journalValueSize(kept);
                                store.put(kept, key);
                            } else {
                                store.delete(key);
                                freed.push(key);
                            }
                            answers.push(draft.id);
                        }
                        return answers;
                    });
                    for (const key of freed) reserved.delete(key);
                    return ids;
                } catch (error) {
                    reportFailure(error, "write");
                    return prepared.map(() => null);
                }
            },
        );
    }

    function release(items: JournalRelease[]): Promise<(StoredLayers<"chat"> | StoredLayers<"order"> | null)[]> {
        const keys = items.map((item) => mutationKey(item.epoch, tabId!, item.scope, item.target));
        return tracked([], async () => {
            try {
                const layers = await withDatabase("readonly", async (store) => {
                    const answers: (StoredLayers<"chat"> | StoredLayers<"order"> | null)[] = [];
                    for (const key of keys) {
                        const row = checkJournalRow(await requestValue(store.get(key)));
                        answers.push(row?.type === "mutation" && row.scope !== "record" ? row.layers : null);
                    }
                    return answers;
                });
                for (const key of keys) reserved.delete(key);
                return layers;
            } catch (error) {
                reportFailure(error, "write");
                return [];
            }
        });
    }

    /** Filing a recovery draft may reclaim expired rows, while live drafts keep their place. */
    async function fitsNewDraft(store: IDBObjectStore, size: number): Promise<boolean> {
        const needed = (await totalSize(store)) + size - MAX_JOURNAL_TOTAL_BYTES;
        return needed <= 0 || (await evict(store, needed, new Set(), true)) >= needed;
    }

    function putDraft(input: DraftInput): Promise<string | null> {
        if (!enabled || closed) {
            return Promise.resolve(null);
        }
        let layers: Record<string, StoredLayer<unknown>>;
        try {
            layers = Object.fromEntries(
                Object.entries(structuredClone(input.layers) as Record<string, unknown>)
                    .filter(([, value]) => value !== null && value !== undefined)
                    .map(([name, value]) => [name, { version: 0, value }]),
            );
        } catch (error) {
            reportFailure(error, "uncloneable");
            return Promise.resolve(null);
        }
        const id = mintId();
        const scoped = { scope: input.scope, layers } as ScopedLayers;
        const row = draftOf(
            {
                ...scoped,
                epoch: input.epoch,
                target: input.target,
                createdAt: input.createdAt ?? now(),
                changedAt: input.changedAt,
            },
            id,
        );
        if (!layersEligible(row)) {
            return Promise.resolve(null);
        }
        if (row.size > MAX_JOURNAL_ENTRY_BYTES) {
            report({ kind: "sync", phase: "journalSkipped", reason: "tooLarge", entries: 1 });
            return Promise.resolve(null);
        }
        return tracked(null, async () => {
            let skipped = false;
            try {
                await withDatabase("readwrite", async (store) => {
                    if (!(await fitsNewDraft(store, row.size))) {
                        skipped = true;
                        return;
                    }
                    store.put(row, draftKey(id));
                });
            } catch (error) {
                reportFailure(error, "write");
                return null;
            }
            if (skipped) {
                report({ kind: "sync", phase: "journalSkipped", reason: "budget", entries: 1 });
                return null;
            }
            return id;
        });
    }

    // A later send can displace an uncommitted hand-off even after its screen unmounts.
    const handoffs = new Map<string, { value: ComposerSend; createdAt: number; durable: boolean }>();
    const memoryDrafts = new Map<string, ComposerRecovery>();

    function unwrittenHandoff(chatKey: string) {
        const handoff = handoffs.get(chatKey);
        if (handoff && isExpired(handoff.createdAt, now())) handoffs.delete(chatKey);
        else return handoff;
    }

    function recoveryOf(row: ComposerEntry): ComposerRecovery | undefined {
        if (row.value.state !== "sending" || row.value.userMessageId === undefined) return;
        return {
            ...row,
            scope: "composer",
            target: row.chatKey,
            id: composerRecoveryId(row.chatKey, row.value.userMessageId),
            value: row.value as ComposerSend,
        };
    }

    async function readChatDraftRetry(id: string) {
        return tracked(null, async () => {
            try {
                return await withDatabase(
                    "readonly",
                    async (store) => {
                        const row = checkJournalRow(await requestValue(store.get(draftKey(id))));
                        if (
                            row?.type !== "draft" ||
                            row.scope !== "chat" ||
                            row.id !== id ||
                            isExpired(row.createdAt, now())
                        )
                            return null;
                        return row.format === PARTIAL_CHAT_DRAFT_FORMAT
                            ? { version: row.retryVersion, retry: row.retry }
                            : { version: 0 };
                    },
                    openTimeoutMs,
                );
            } catch (error) {
                reportFailure(error, "readFailed");
                return null;
            }
        });
    }

    /** Replace only the progress we read. A late answer cannot recreate a discarded row or widen a newer retry. */
    async function saveChatDraftRetry(id: string, version: number, retry: ChatDraftRetry) {
        return tracked(false, async () => {
            try {
                return await withDatabase(
                    "readwrite",
                    async (store) => {
                        const key = draftKey(id);
                        const row = checkJournalRow(await requestValue(store.get(key)));
                        if (
                            row?.type !== "draft" ||
                            row.scope !== "chat" ||
                            row.id !== id ||
                            isExpired(row.createdAt, now())
                        )
                            return false;
                        if ((row.format === PARTIAL_CHAT_DRAFT_FORMAT ? row.retryVersion : 0) !== version) return false;
                        const next: PartialChatDraft = {
                            ...row,
                            format: PARTIAL_CHAT_DRAFT_FORMAT,
                            retryVersion: version + 1,
                            retry,
                        };
                        next.size = sizeOf(next);
                        if (
                            next.size > MAX_JOURNAL_ENTRY_BYTES ||
                            (next.size > row.size && !(await fitsNewDraft(store, next.size - row.size)))
                        )
                            return false;
                        store.put(next, key);
                        return true;
                    },
                    openTimeoutMs,
                );
            } catch (error) {
                reportFailure(error, "write");
                return false;
            }
        });
    }

    async function listComposerValues(): Promise<ComposerValue[] | null> {
        const rows = await afterStart<ComposerValue[] | null>([], async () => {
            try {
                return await withDatabase(
                    "readonly",
                    async (store) => {
                        const time = now();
                        const values: ComposerValue[] = [];
                        const active = IDBKeyRange.bound(COMPOSER_PREFIX, `${COMPOSER_PREFIX}\uffff`);
                        // Stop after the trailing NUL's entire range, including displaced ids starting with U+FFFF.
                        const prefix = draftKey(COMPOSER_PREFIX);
                        const displaced = IDBKeyRange.bound(prefix, prefix.slice(0, -1) + "\u0001", false, true);
                        for (const range of [active, displaced]) {
                            await eachCursor(store.openCursor(range), (cursor) => {
                                const row = checkJournalRow(cursor.value);
                                if (row?.type !== "composer" || isExpired(row.createdAt, time)) return;
                                const key = cursor.primaryKey;
                                const recovery = range === displaced ? recoveryOf(row) : undefined;
                                if (
                                    key === composerKey(row.chatKey) ||
                                    key === composerSendKey(row.chatKey) ||
                                    (recovery && key === draftKey(recovery.id))
                                )
                                    values.push(row.value);
                            });
                        }
                        return values;
                    },
                    openTimeoutMs,
                );
            } catch (error) {
                reportFailure(error, "readFailed");
                return null;
            }
        });
        if (rows === null) return null;
        const time = now();
        for (const row of handoffs.values()) if (!isExpired(row.createdAt, time)) rows.push(structuredClone(row.value));
        for (const row of memoryDrafts.values())
            if (!isExpired(row.createdAt, time)) rows.push(structuredClone(row.value));
        return rows;
    }

    /** The page that filed this editor text is still there with it: this page, or a tab that holds its lock. */
    function editorIsOpen(row: DraftEntry, held: LockInfo[]): boolean {
        if (row.scope !== "composer" || row.value.editor === undefined || !row.tabId) return false;
        if (row.tabId === tabId) return true;
        const holderOf = (name: string) => held.find((lock) => lock.name === name);
        const owner = holderOf(ownerLockName(row.tabId));
        // A tab that starts holds the lock of each gone tab for a moment (`adoptOrphans`).
        const starting = holderOf(JOURNAL_RECOVER_LOCK);
        return owner !== undefined && !(starting && starting.clientId === owner.clientId);
    }

    async function listDrafts(): Promise<DraftEntry[]> {
        const rows = await tracked<DraftEntry[]>([], async () => {
            try {
                const stored = await withDatabase("readonly", async (store) => {
                    const time = now();
                    const drafts: DraftEntry[] = [];
                    await eachCursor(
                        store.openCursor(IDBKeyRange.bound(DRAFT_PREFIX, `${DRAFT_PREFIX}\uffff`)),
                        (cursor) => {
                            const row = checkJournalRow(cursor.value);
                            if (!row || isExpired(row.createdAt, time)) return;
                            if (row.type === "draft")
                                drafts.push(row.format === PARTIAL_CHAT_DRAFT_FORMAT ? draftOf(row, row.id) : row);
                            if (row.type === "composer") {
                                const entry = recoveryOf(row);
                                if (entry && cursor.primaryKey === draftKey(entry.id)) drafts.push(entry);
                            }
                        },
                    );
                    return drafts;
                });
                // Taking the locks to see which are free would hide a gone page's text from another listing meanwhile.
                const { held = [] } = await locks!.query();
                return stored.filter((row) => !editorIsOpen(row, held));
            } catch (error) {
                reportFailure(error, "readFailed");
                return [];
            }
        });
        const durable = new Set(rows.map((row) => row.id));
        for (const [id, row] of memoryDrafts) {
            if (isExpired(row.createdAt, now())) memoryDrafts.delete(id);
            else if (!durable.has(id)) rows.push(row);
        }
        return rows;
    }

    async function removeDraft(id: string): Promise<boolean> {
        const removed = await tracked(memoryDrafts.has(id), async () => {
            try {
                await withDatabase("readwrite", async (store) => {
                    const key = draftKey(id);
                    const row = checkJournalRow(await requestValue(store.get(key)));
                    if (row?.type === "draft" || (row?.type === "composer" && recoveryOf(row)?.id === id))
                        store.delete(key);
                });
                return true;
            } catch (error) {
                reportFailure(error, "write");
                return false;
            }
        });
        if (removed) memoryDrafts.delete(id);
        return removed;
    }

    async function restoreComposerDraft(
        entry: ComposerRecovery,
        place: (value: ComposerValue) => boolean,
        missingFiles?: ReadonlySet<string>,
    ): Promise<boolean> {
        function editableValue({ state, ...value }: ComposerValue): ComposerValue {
            if (!missingFiles?.size) return value;
            const files = value.files.filter((id) => !missingFiles.has(id));
            if (files.length === value.files.length) return value;
            // A changed attachment list sends different input and cannot retry the original request.
            const { userMessageId, requestId, requestEpoch, sent, ...draft } = value;
            return { ...draft, files };
        }
        const { id, chatKey } = entry;
        if (!enabled) {
            const memory = memoryDrafts.get(id);
            if (!memory || isExpired(memory.createdAt, now()) || unwrittenHandoff(chatKey)) return false;
            if (!place(editableValue(memory.value))) return false;
            memoryDrafts.delete(id);
            return true;
        }
        const restored = await composerTransaction(false, false, async (store, skip) => {
            const key = draftKey(id);
            const raw: unknown = await requestValue(store.get(key));
            const source = checkJournalRow(raw);
            const row = source?.type === "composer" && recoveryOf(source)?.id === id ? source : undefined;
            if (raw !== undefined && !row) return false;
            for (const target of [composerKey(chatKey), composerSendKey(chatKey)]) {
                const raw: unknown = await requestValue(store.get(target));
                const existing = checkJournalRow(raw);
                if (raw !== undefined && (existing?.type !== "composer" || !isExpired(existing.createdAt, now())))
                    return false;
            }
            const saved = row ?? memoryDrafts.get(id);
            if (!saved || saved.chatKey !== chatKey || isExpired(saved.createdAt, now()) || unwrittenHandoff(chatKey))
                return false;
            const value = editableValue(saved.value);
            if (!place(value)) return false;
            if (row) {
                // Removing the sending marker makes this move smaller than its source, even at the budget limit.
                const editable = { ...row, updatedAt: now(), value };
                delete editable.tabId;
                editable.size = sizeOf(editable);
                store.put(editable, composerKey(chatKey));
                store.delete(key);
            } else {
                await putComposerRow(store, composerKey(chatKey), chatKey, () => value, skip);
            }
            return true;
        });
        if (restored) memoryDrafts.delete(id);
        return restored;
    }

    function readComposerRow(key: string): Promise<ComposerValue | null> {
        return afterStart(null, async () => {
            try {
                const read = () =>
                    withDatabase("readonly", async (store) => {
                        const row = checkJournalRow(await requestValue(store.get(key)));
                        return row?.type === "composer" && !isExpired(row.createdAt, now()) ? row : null;
                    });
                const row = await read();
                const owner = row?.tabId;
                if (!owner || owner === tabId) return row?.value ?? null;
                // Only probe outside IndexedDB. The owner may have settled or another send may have
                // replaced this row between our read and the lock grant.
                return await locks!.request(ownerLockName(owner), { ifAvailable: true }, async (lock) => {
                    if (!lock) return null;
                    const current = await read();
                    return current?.tabId === owner ? current.value : null;
                });
            } catch (error) {
                reportFailure(error, "readFailed");
                return null;
            }
        });
    }

    function readComposer(chatKey: string): Promise<ComposerValue | null> {
        return readComposerRow(composerKey(chatKey));
    }

    function storedComposer(chatKey: string, match: ComposerMatch): Promise<StoredComposer | null> {
        return afterStart(null, async () => {
            try {
                const row = await withDatabase("readonly", (store) =>
                    composerRowIf(store, composerKey(chatKey), (value) => matchesComposer(value, match)),
                );
                return row && !isExpired(row.createdAt, now()) ? { match, createdAt: row.createdAt } : null;
            } catch (error) {
                reportFailure(error, "readFailed");
                return null;
            }
        });
    }

    function recheckComposer(
        chatKey: string,
        stored: StoredComposer,
    ): Promise<ComposerValue | "same" | "gone" | undefined> {
        return afterStart<ComposerValue | "same" | "gone" | undefined>(undefined, async () => {
            try {
                const raw: unknown = await withDatabase("readonly", (store) =>
                    requestValue(store.get(composerKey(chatKey))),
                );
                if (raw === undefined) return isExpired(stored.createdAt, now()) ? undefined : "gone";
                const row = checkJournalRow(raw);
                if (row?.type !== "composer" || isExpired(row.createdAt, now())) return undefined;
                return matchesComposer(row.value, stored.match) ? "same" : row.value;
            } catch (error) {
                reportFailure(error, "readFailed");
                return undefined;
            }
        });
    }

    async function readComposerSend(chatKey: string): Promise<ComposerSend | null> {
        const value = await readComposerRow(composerSendKey(chatKey));
        const memory = unwrittenHandoff(chatKey);
        if (memory) return copyComposer(memory.value) ?? null;
        return value?.state === "sending" ? (value as ComposerSend) : null;
    }

    function copyComposer<T extends ComposerValue>(value: T): T | undefined {
        try {
            return structuredClone(value);
        } catch (error) {
            reportFailure(error, "uncloneable");
            return undefined;
        }
    }

    function putComposer(
        chatKey: string,
        value: ComposerValue,
        takeOver?: string,
        { keepAge = false, unseen }: ComposerPutOptions = {},
    ): Promise<WriteOutcome> {
        const copy = copyComposer(value);
        if (!copy) return Promise.resolve("failed");
        let moved: { row: ComposerEntry; key: string } | null = null;
        // The entry held at the call: a retry can reuse the message id, and `putComposerSend` registers
        // its new entry under the same chat while this transaction is pending.
        const held = handoffs.get(chatKey);
        const handoff = takeOver !== undefined && held?.value.userMessageId === takeOver ? held : undefined;
        const written = composerTransaction<WriteOutcome>("off", "failed", async (store, skip) => {
            const editable = composerKey(chatKey);
            let sourceKey = composerSendKey(chatKey);
            let replaced: ComposerEntry | null = null;
            if (takeOver !== undefined) {
                const matches = (sent: ComposerValue) => sent.userMessageId === takeOver;
                replaced = await composerRowIf(store, sourceKey, matches);
                if (!replaced) {
                    // Another tab may have displaced the hand-off before this screen placed it.
                    sourceKey = draftKey(composerRecoveryId(chatKey, takeOver));
                    replaced = await composerRowIf(store, sourceKey, matches);
                }
            }
            const observed = unseen?.observed;
            const seen = (row: ComposerValue) =>
                row.writerId === copy.writerId ||
                matchesComposer(row, observed) ||
                (!!observed &&
                    "writerId" in observed &&
                    row.writerId === observed.writerId &&
                    (row.writerVersion ?? 0) < observed.writerVersion);
            const stored = unseen ? await composerRowIf(store, editable, (row) => !seen(row)) : null;
            if (stored && !isExpired(stored.createdAt, now())) {
                store.delete(editable);
                const id = await fileDraft(store, stored);
                if (id === null) {
                    store.put(stored, editable);
                    skip("budget");
                    return "skipped";
                }
                moved = { row: stored, key: draftKey(id) };
            }
            const outcome = await putComposerRow(
                store,
                editable,
                chatKey,
                (row) =>
                    row &&
                    row.value.writerId === copy.writerId &&
                    copy.writerVersion !== undefined &&
                    (row.value.writerVersion ?? 0) >= copy.writerVersion
                        ? undefined
                        : copy,
                skip,
                replaced,
                moved ? [sourceKey, moved.key] : [sourceKey],
                undefined,
                !keepAge,
            );
            if (outcome === "written") {
                if (replaced) store.delete(sourceKey);
            } else if (moved) {
                store.put(moved.row, editable);
                store.delete(moved.key);
            }
            return outcome;
        }).then((outcome) => {
            if (moved && outcome === "written") unseen?.moved();
            return outcome;
        });
        if (takeOver === undefined) return written;
        const recovered = composerRecoveryId(chatKey, takeOver);
        return written.then((outcome) => {
            // Until the draft is durable these copies are all that is left of the send's text. Without
            // a journal the draft is never stored, so the displaced copy stays for the page to offer.
            if (outcome === "written" || outcome === "off") {
                if (handoff && handoffs.get(chatKey) === handoff) handoffs.delete(chatKey);
                if (outcome === "written") memoryDrafts.delete(recovered);
            }
            return outcome;
        });
    }

    /**
     * Files a draft that no composer shows as a displaced send, the form every version lists, applies and
     * expires; answers its id, or null when it does not fit. A failed send's ids stay only while nothing
     * else is in the row: the landing of that send removes a displaced one whole.
     */
    async function fileDraft(store: IDBObjectStore, row: ComposerEntry): Promise<string | null> {
        const { writerId, writerVersion, ...value } = row.value;
        const { userMessageId, requestId, requestEpoch, sent, ...boxes } = value;
        const idFor = (id: string) => composerRecoveryId(row.chatKey, id);
        const onlySent =
            userMessageId !== undefined &&
            Object.values(besideSent(value)).every((part) => part.length === 0) &&
            (await requestValue(store.getKey(draftKey(idFor(userMessageId))))) === undefined;
        const id = onlySent ? userMessageId : mintId();
        const draft: ComposerSend = { ...(onlySent ? value : boxes), state: "sending", userMessageId: id };
        const recovery = composerRow(row.chatKey, draft, row.createdAt, row.updatedAt);
        if (recovery.size > MAX_JOURNAL_ENTRY_BYTES || !(await fitsNewDraft(store, recovery.size))) return null;
        store.put(recovery, draftKey(idFor(id)));
        return idFor(id);
    }

    function fileComposer(chatKey: string, value: ComposerValue, typedAt: number): Promise<string | null> {
        return composerTransaction<string | null>(null, null, async (store, skip) => {
            const time = isExpired(typedAt, now()) ? now() : typedAt;
            const id = await fileDraft(store, composerRow(chatKey, value, time, time));
            if (id === null) skip("budget");
            return id;
        });
    }

    async function putComposerSend(
        chatKey: string,
        value: ComposerSend,
        recovery?: ComposerRecoveryChecks,
        expected?: ComposerMatch,
    ): Promise<WriteOutcome> {
        const copy = copyComposer(value);
        if (!copy) return "failed";
        if (copy.state !== "sending" || !checkComposerValue(copy)) {
            report({ kind: "sync", phase: "journalSkipped", reason: "format", entries: 1 });
            return "skipped";
        }
        const previous = unwrittenHandoff(chatKey);
        const current = { value: copy, createdAt: now(), durable: false };
        handoffs.set(chatKey, current);
        const fallback =
            previous &&
            previous.value.userMessageId !== copy.userMessageId &&
            !recovery?.landed(previous.value.userMessageId)
                ? composerRow(chatKey, previous.value, previous.createdAt, previous.createdAt)
                : undefined;
        let movedId: string | undefined;
        let filedFallback = false;
        const outcome = await composerTransaction<WriteOutcome>("off", "failed", async (store, skip) => {
            const sendKey = composerSendKey(chatKey);
            const previousRow = await composerRowIf(store, sendKey, (v) => v.userMessageId !== value.userMessageId);
            const displaced = previousRow && !isExpired(previousRow.createdAt, now()) && recoveryOf(previousRow);
            if (displaced && !recovery?.landed(displaced.value.userMessageId)) {
                const key = draftKey(displaced.id);
                if ((await requestValue(store.getKey(key))) !== undefined) {
                    skip("format");
                    return "skipped";
                }
                // Moving the same bytes always fits. Protect them from eviction by this send's write.
                store.put(previousRow, key);
                store.delete(sendKey);
                movedId = displaced.id;
            }
            const editable = composerKey(chatKey);
            const consumed = await composerRowIf(store, editable, (draft) => matchesComposer(draft, expected));
            const result = await putComposerRow(
                store,
                sendKey,
                chatKey,
                () => copy,
                skip,
                consumed,
                movedId === undefined ? [] : [draftKey(movedId)],
                tabId!,
                true,
            );
            if (result === "written" && consumed) store.delete(editable);
            if (fallback && !previous.durable) {
                const id = composerRecoveryId(chatKey, previous.value.userMessageId);
                if (id !== movedId && fallback.size <= MAX_JOURNAL_ENTRY_BYTES) {
                    const key = draftKey(id);
                    if (
                        (await requestValue(store.getKey(key))) === undefined &&
                        (await fitsNewDraft(store, fallback.size))
                    ) {
                        store.put(fallback, key);
                        filedFallback = true;
                    }
                }
            }
            return result;
        });
        current.durable = outcome === "written";
        if (current.durable && handoffs.get(chatKey) === current) handoffs.delete(chatKey);
        if (fallback && !previous.durable) {
            const entry = recoveryOf(fallback)!;
            if (outcome === "failed" || (!filedFallback && movedId !== entry.id)) memoryDrafts.set(entry.id, entry);
        }
        const earlier = previous?.value.userMessageId;
        if (earlier && earlier !== copy.userMessageId && !memoryDrafts.has(composerRecoveryId(chatKey, earlier)))
            recovery?.released?.(earlier);
        if ((movedId && outcome !== "failed") || (fallback && !previous.durable)) recovery?.notify();
        return outcome;
    }

    function updateComposerRequest(
        chatKey: string,
        { userMessageId, requestId }: { userMessageId: string; requestId?: string },
        retained?: { requestId: string; requestEpoch: string },
    ): Promise<void> {
        const identity = retained && { ...retained };
        const handoff = handoffs.get(chatKey)?.value;
        const recoveredKey = composerRecoveryId(chatKey, userMessageId);
        const pending = handoff?.userMessageId === userMessageId ? handoff : memoryDrafts.get(recoveredKey)?.value;
        // The page's copy follows the stored rows' rule below: a stored id and epoch are never replaced.
        if (pending?.userMessageId === userMessageId) {
            if (identity) {
                if (pending.requestId === undefined) Object.assign(pending, identity);
            } else if (pending.requestId !== undefined && pending.requestId === requestId) {
                delete pending.requestId;
                delete pending.requestEpoch;
            }
        }
        const update: ComposerUpdate = (row, time) => {
            if (!row || isExpired(row.createdAt, time) || row.value.userMessageId !== userMessageId) return;
            if (row.tabId && row.tabId !== tabId) return;
            if (row.value.requestId !== undefined && row.value.requestId !== requestId) return;
            if (identity && row.value.requestId === undefined) return { ...row.value, ...identity };
            // Even a retained request or a send without a request id has now stopped running.
            if (identity || row.value.requestId === undefined) return row.tabId ? row.value : undefined;
            const { requestId: previousId, requestEpoch: previousEpoch, ...value } = row.value;
            return value;
        };
        return composerTransaction<void>(undefined, undefined, async (store, skip) => {
            await putComposerRow(store, composerSendKey(chatKey), chatKey, update, skip);
            await putComposerRow(store, composerKey(chatKey), chatKey, update, skip);
            await putComposerRow(store, draftKey(recoveredKey), chatKey, update, skip);
        });
    }

    function putEditorText(id: string, editor: string, text: string | null): Promise<WriteOutcome> {
        const key = draftKey(composerRecoveryId(EDITOR_CHAT_KEY, id));
        return composerTransaction<WriteOutcome>("off", "failed", async (store, skip) => {
            if (text === null) {
                store.delete(key);
                return "written";
            }
            const sent = { translate: "", files: [], state: "sending" as const, userMessageId: id };
            const row = composerRow(EDITOR_CHAT_KEY, { input: text, editor, ...sent }, now(), now(), tabId!);
            const replaced = await composerRowIf(store, key, () => true);
            if (row.size > MAX_JOURNAL_ENTRY_BYTES) {
                skip("tooLarge");
                return "skipped";
            }
            if (!(await fitsNewDraft(store, row.size - (replaced?.size ?? 0)))) {
                skip("budget");
                return "skipped";
            }
            store.put(row, key);
            return "written";
        });
    }

    function settleComposerSend(chatKey: string, userMessageId: string): Promise<void> {
        if (handoffs.get(chatKey)?.value.userMessageId === userMessageId) handoffs.delete(chatKey);
        const recovered = composerRecoveryId(chatKey, userMessageId);
        memoryDrafts.delete(recovered);
        return composerTransaction<void>(undefined, undefined, async (store, skip) => {
            await deleteComposerRow(store, composerSendKey(chatKey), (sent) => sent.userMessageId === userMessageId);
            await deleteComposerRow(store, draftKey(recovered), (sent) => sent.userMessageId === userMessageId);
            // With `state` the draft row is the sent text itself: put back unchanged, or an older page's hand-off.
            await deleteComposerRow(
                store,
                composerKey(chatKey),
                (draft) => draft.state === "sending" && draft.userMessageId === userMessageId,
            );
            await putComposerRow(
                store,
                composerKey(chatKey),
                chatKey,
                (row, time) => {
                    if (!row || isExpired(row.createdAt, time) || row.value.userMessageId !== userMessageId) return;
                    const { userMessageId: sentId, requestId, requestEpoch, sent, ...draft } = row.value;
                    return draft;
                },
                skip,
            );
        });
    }

    /** One composer transaction; report the number of skipped rows per reason after commit. */
    function composerTransaction<T>(
        off: T,
        failed: T,
        body: (store: IDBObjectStore, skip: (reason: SyncReason) => void) => Promise<T>,
    ): Promise<T> {
        return afterStart<T>(off, async () => {
            try {
                const skipped = new Map<SyncReason, number>();
                const result = await withDatabase("readwrite", (store) =>
                    body(store, (reason) => {
                        skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
                    }),
                );
                for (const [reason, entries] of skipped) {
                    report({ kind: "sync", phase: "journalSkipped", reason, entries });
                }
                return result;
            } catch (error) {
                reportFailure(error, "write");
                return failed;
            }
        });
    }

    function composerRow(
        chatKey: string,
        copy: ComposerValue,
        createdAt: number,
        updatedAt: number,
        sendOwner?: string,
    ): ComposerEntry {
        const { draft, sent, ...ordinary } = copy;
        const row: ComposerEntry = {
            format: draft || sent ? COMPOSER_DRAFT_FORMAT : JOURNAL_FORMAT,
            type: "composer",
            chatKey,
            createdAt,
            updatedAt,
            ...(sendOwner ? { tabId: sendOwner } : {}),
            value: { ...ordinary, ...(draft ? { draft } : {}), ...(sent ? { sent } : {}) },
            size: 0,
        };
        row.size = sizeOf(row);
        return row;
    }

    /**
     * Puts the row `update` makes of the stored one (none: "stale") inside the caller's transaction.
     * `replaced` is a row the caller deletes once this one is written; the budget counts it as gone.
     * `renew` starts the row's lifetime again: the user's own edit or send.
     * Both composer keys are protected from eviction during a swap. A skipped write must leave the
     * consumed draft or hand-off intact; callers delete it only after `written`.
     */
    async function putComposerRow(
        store: IDBObjectStore,
        key: string,
        chatKey: string,
        update: ComposerUpdate,
        skip: (reason: SyncReason) => void,
        replaced: ComposerEntry | null = null,
        protectedDrafts: readonly string[] = [],
        sendOwner?: string,
        renew = false,
    ): Promise<WriteOutcome> {
        const raw: unknown = await requestValue(store.get(key));
        const existing = checkJournalRow(raw);
        if (raw !== undefined && existing?.type !== "composer") {
            skip("format");
            return "skipped";
        }
        const time = now();
        const copy = update(existing?.type === "composer" ? existing : null, time);
        if (copy === undefined) return "stale";
        if (!checkComposerValue(copy)) {
            skip("format");
            return "skipped";
        }
        const createdAt = !renew && existing && !isExpired(existing.createdAt, time) ? existing.createdAt : time;
        const row = composerRow(chatKey, copy, createdAt, time, sendOwner);
        if (row.size > MAX_JOURNAL_ENTRY_BYTES) {
            skip("tooLarge");
            return "skipped";
        }
        let total = (await totalSize(store)) - (existing?.size ?? 0) - (replaced?.size ?? 0) + row.size;
        if (total > MAX_JOURNAL_TOTAL_BYTES) {
            // The replaced row is already counted as gone.
            const kept = new Set([key, composerKey(chatKey), composerSendKey(chatKey), ...protectedDrafts]);
            total -= await evict(store, total - MAX_JOURNAL_TOTAL_BYTES, kept);
        }
        if (total > MAX_JOURNAL_TOTAL_BYTES) {
            skip("budget");
            return "skipped";
        }
        store.put(row, key);
        return "written";
    }

    async function composerRowIf(
        store: IDBObjectStore,
        key: string,
        matches: (value: ComposerValue) => boolean,
    ): Promise<ComposerEntry | null> {
        const row = checkJournalRow(await requestValue(store.get(key)));
        return row?.type === "composer" && matches(row.value) ? row : null;
    }

    async function deleteComposerRow(
        store: IDBObjectStore,
        key: string,
        matches: (value: ComposerValue) => boolean,
    ): Promise<void> {
        if (await composerRowIf(store, key, matches)) store.delete(key);
    }

    function matchesComposer(value: ComposerValue, expected?: ComposerMatch): boolean {
        if (!expected) return false;
        if ("writerId" in expected)
            return value.writerId === expected.writerId && value.writerVersion === expected.writerVersion;
        if (value.writerId !== undefined || value.writerVersion !== undefined) return false;
        const observed = expected.legacy;
        return (
            value.input === observed.input &&
            (value.draft ?? "") === (observed.draft ?? "") &&
            value.translate === observed.translate &&
            value.files.length === observed.files.length &&
            value.files.every((id, index) => id === observed.files[index]) &&
            value.state === observed.state &&
            value.sent === observed.sent &&
            value.userMessageId === observed.userMessageId &&
            value.requestId === observed.requestId &&
            value.requestEpoch === observed.requestEpoch
        );
    }

    function removeComposer(
        chatKey: string,
        { userMessageId, expected }: { userMessageId?: string; expected?: ComposerMatch } = {},
    ): Promise<void> {
        return composerTransaction<void>(undefined, undefined, (store) =>
            deleteComposerRow(
                store,
                composerKey(chatKey),
                (draft) =>
                    matchesComposer(draft, expected) &&
                    (userMessageId === undefined || draft.userMessageId === userMessageId),
            ),
        );
    }

    function removeComposersOf(chaId: string, chatId?: string): Promise<void> {
        for (const key of handoffs.keys()) {
            if (chatId === undefined ? key.startsWith(`${chaId}${NUL}`) : key === `${chaId}${NUL}${chatId}`) {
                handoffs.delete(key);
            }
        }
        const lower = composerKey(chatId === undefined ? `${chaId}${NUL}` : `${chaId}${NUL}${chatId}`);
        const upper = chatId === undefined ? `${lower}￿` : `${lower}${NUL}￿`;
        return composerTransaction<void>(undefined, undefined, (store) =>
            eachCursor(store.openCursor(IDBKeyRange.bound(lower, upper)), (cursor) => {
                if (checkJournalRow(cursor.value)?.type === "composer") {
                    cursor.delete();
                }
            }),
        );
    }

    function purgeExpired(): Promise<number> {
        return tracked(0, async () => {
            try {
                return await withDatabase("readwrite", async (store) => {
                    const time = now();
                    let expired = 0;
                    for (const prefix of [DRAFT_PREFIX, COMPOSER_PREFIX]) {
                        await eachCursor(store.openCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`)), (cursor) => {
                            const row = checkJournalRow(cursor.value);
                            if (!row || !isExpired(row.createdAt, time)) return;
                            cursor.delete();
                            expired++;
                        });
                    }
                    return expired;
                });
            } catch (error) {
                reportFailure(error, "write");
                return 0;
            }
        });
    }

    function close(): Promise<void> {
        if (closing) {
            return closing;
        }
        closed = true;
        enabled = false;
        for (const abort of recoverAborts) {
            abort.abort();
        }
        closing = (async () => {
            let timer: ReturnType<typeof setTimeout>;
            const deadline = new Promise<void>((resolve) => {
                timer = setTimeout(() => {
                    reportFailure(new JournalFailure("timeout", "The journal did not close in time"), "timeout");
                    resolve();
                }, openTimeoutMs);
            });
            try {
                await Promise.race([Promise.allSettled([started, ...inFlight]), deadline]);
                ended = true;
                for (const abort of transactions.values()) {
                    abort();
                }
                db?.close();
                db = null;
                releaseOwner?.();
                releaseOwner = null;
                await Promise.race([ownerHeld?.catch(() => {}), deadline]);
            } finally {
                clearTimeout(timer!);
            }
        })();
        return closing;
    }

    return {
        start: () => (started ??= start()),
        get enabled() {
            return enabled;
        },
        get tabId() {
            return tabId;
        },
        reserved,
        yieldReserved() {
            yielding = true;
        },
        nextVersion: () => ++counter,
        write: writeBatch,
        readOwn,
        adoptOrphans,
        moveToDrafts,
        release,
        putDraft,
        readChatDraftRetry,
        saveChatDraftRetry,
        listDrafts,
        removeDraft,
        restoreComposerDraft,
        readComposer,
        storedComposer,
        recheckComposer,
        fileComposer,
        listComposerValues,
        readComposerSend,
        putComposer,
        putComposerSend,
        updateComposerRequest,
        settleComposerSend,
        putEditorText,
        removeComposer,
        removeComposersOf,
        purgeExpired,
        close,
    };
}

let pageJournal: DraftJournal | undefined;

/** One connection and owner lock for the page; screen destruction does not close it. */
export function pageDraftJournal(): DraftJournal {
    return (pageJournal ??= createDraftJournal());
}
