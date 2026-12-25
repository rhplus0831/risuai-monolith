import type { ChatMemorySummary } from "./chatMemory.ts";
import type { Chat, Message, MessageTranslation } from "./database.ts";
import { textHash } from "./textHash.ts";
import type { ChatTranslationFields } from "./translation/chatSettings.ts";
import { isPlainObject } from "./valueKinds.ts";

/**
 * The chat wire contract. A chat is stored as its metadata plus one row per message, addressed by
 * `Message.chatId`; each character's chat order is a record of its own. Chat changes travel in the
 * resource batch (`POST /api/resources/batch`) beside resource ops.
 */

/** Chat fields a `meta` op may not set or unset: identity, the messages, client-only state, and prototype keys. */
export const CHAT_META_FORBIDDEN_KEYS = [
    "id",
    "message",
    "isStreaming",
    "activeStreamingDisplayOptimizationMode",
    "__proto__",
];

/**
 * The chat fields a `meta` op may `merge` entries into (and remove entries from with `mergeUnset`):
 * every stored chat field that is a map keyed by an id, so a writer that changes one entry never
 * replaces another writer's entries (`bookmarkNames` uses message ids; `oocLog` uses exchange ids;
 * `memos` uses memo ids; `oocToggles` uses toggle keys).
 */
export const CHAT_META_MERGE_KEYS = [
    "toolCalls",
    "GLGlobalVariables",
    "scriptstate",
    "bookmarkNames",
    "oocLog",
    "memos",
    "oocToggles",
];

/** The chat fields that are lists of ids: a `meta` op adds and removes single ids (`listAdd`, `listRemove`). */
export const CHAT_META_LIST_KEYS = ["bookmarks", "modules"];

/**
 * A list field without the removed ids and with the added ones it lacks at its end. An id in both ends up in
 * the list. A value that is not a list is an empty one for an addition, and stays as it is for removals alone.
 */
export function patchIdList(stored: unknown, added: readonly string[] = [], removed: readonly string[] = []): unknown {
    if (!Array.isArray(stored) && added.length === 0) return stored;
    const list: unknown[] = Array.isArray(stored) ? stored : [];
    const kept = list.filter((id) => added.includes(id as string) || !removed.includes(id as string));
    return [...kept, ...new Set(added.filter((id) => !kept.includes(id)))];
}

/** The largest remembered tool call (`toolCalls[id]`), as serialized JSON, in UTF-8 bytes. */
export const MAX_TOOL_CALL_RECORD_BYTES = 1024 * 1024;

/** The chat fields a `patchLore` op writes entry by entry. */
export type LoreListField = "localLore" | "loreOverrides";

/** The id of a lore list's entry: a chat entry's own, an override's `entry.id`. */
export function loreEntryId(field: LoreListField, value: unknown): string | undefined {
    const entry = field === "localLore" || !isPlainObject(value) ? value : value.entry;
    return isPlainObject(entry) && typeof entry.id === "string" && entry.id.length > 0 ? entry.id : undefined;
}

/** An entry's name from its content, not among `taken`: for one without an id, or whose id another entry has. */
export function loreContentName(value: unknown, taken: ReadonlySet<string>): string {
    const hash = `#${textHash(JSON.stringify(value) ?? "")}`;
    let name = hash;
    for (let count = 2; taken.has(name); count += 1) name = `${hash}:${count}`;
    return name;
}

/**
 * The names a `patchLore` op uses for the entries of a stored list, in list order: the id, or the content
 * name while an entry has no id or shares it. The tab and the server derive them from the same list, so an
 * older entry can be kept, moved or removed as it is, and one that changed meanwhile no longer matches.
 */
export function loreEntryNames(field: LoreListField, entries: readonly unknown[]): string[] {
    const ids = entries.map((value) => loreEntryId(field, value));
    const uses = new Map<string, number>();
    for (const id of ids) if (id !== undefined) uses.set(id, (uses.get(id) ?? 0) + 1);
    const taken = new Set(uses.keys());
    return entries.map((value, index) => {
        const id = ids[index];
        if (id !== undefined && uses.get(id) === 1) return id;
        const name = loreContentName(value, taken);
        taken.add(name);
        return name;
    });
}

/** A chat as stored, without its messages and the client-only streaming flags. */
export type ChatMeta = Omit<Chat, "message" | "isStreaming" | "activeStreamingDisplayOptimizationMode">;

/** Where `append` inserts: before the first message, after the last, or after a message id. */
export type MessageAnchor = { start: true } | { end: true } | { after: string };

/**
 * A write made by a running generation. `seq` increases with every checkpoint of that generation;
 * `final` closes it, after which no write of that generation applies.
 */
export type MessageGeneration = { id: string; seq: number; final?: boolean };

/**
 * The message that a text edit, a plugin or a delete saw, down to its reroll. Without it a write is unconditional,
 * and a whole text that is already stored needs none.
 */
export type TextEditExpectation = {
    expectBaseLength?: number;
    expectBaseHash?: string;
    expectCandidateId?: string | null;
    /** Only older pages name it. The server also raises it for this writer's own work, such as a message added below. */
    expectCandidatesRevision?: number;
};

/**
 * What a chat change replaces: by name, the hash (`heldHash`) of the value its writer saw. The group conflicts
 * while the server stores another one, so a device that is behind cannot undo a change it has not seen. A change
 * that sets what is stored passes: another device made it too. One without a hash is unconditional.
 */
export type HeldExpectation = Record<string, string>;

/** JSON with object keys sorted, for comparing stored values whatever their key order. */
export function sortedJson(value: unknown): string {
    return JSON.stringify(value, (_key, entry: unknown) =>
        isPlainObject(entry)
            ? Object.fromEntries(
                  Object.keys(entry)
                      .sort()
                      .map((key) => [key, entry[key]]),
              )
            : entry,
    );
}

/** A stored value's hash for `HeldExpectation`. A missing value, null and an empty text are the same. */
export function heldHash(value: unknown): string {
    return textHash(typeof value === "string" ? value : value == null ? "" : sortedJson(value));
}

/** What an expectation compares of a chat field: not the `metrics` of HypaV3 memory, which every reply rewrites. */
export function heldField(field: string, value: unknown): unknown {
    if (field !== "hypaV3Data" || !isPlainObject(value)) return value;
    const { metrics: _metrics, ...held } = value;
    return held;
}

/**
 * One chat operation. `create`, `delete`, `replace`, and a `remove` of several ids need the chat's
 * current revision; the others apply on a stale revision, except a `begin` that starts a generation
 * the message does not know yet: it needs the current revision unless the message was inserted by
 * the same group. A `begin` of the message's current or an earlier generation is a replay and
 * changes nothing.
 *
 * A `setText`, `patchText`, `setMessage`, `patchMessage`, or `setTranslation` whose message is gone when it runs
 * changes nothing and is reported `missing` (`ChatGroupResult.targets`); the rest of the group still
 * applies. A single-id `remove` of a missing message is a no-op. These still conflict (the whole
 * batch rolls back): an op whose expectation (`TextEditExpectation`, `HeldExpectation`) the stored
 * value does not meet, an `append` whose `after` anchor is gone, a `remove` of several ids one of which
 * is missing, and a `begin` of a missing message (its writer, a generation job, takes the message's
 * lock before the write and needs the refusal to give it back).
 *
 * `setMessage` replaces the whole row, also on a stale revision: a sender whose copy is behind
 * reverts every field another writer changed meanwhile, so it needs the current revision for the
 * fields it does not own (not enforced). A change of some fields of a message is a `patchMessage`.
 */
export type ChatOp =
    | { op: "create"; chat: Chat; index?: number }
    | { op: "delete" }
    | { op: "replace"; chat: Chat }
    /**
     * `merge` adds entries to a field that is a map (`CHAT_META_MERGE_KEYS`): each named field keeps
     * its other entries as stored, so two writers adding different entries do not replace each
     * other's. `mergeUnset` removes entries from such a field as stored, before `merge` adds its
     * entries (an id in both ends up added); removals alone leave a field that is not a map as it is.
     * `listAdd` and `listRemove` do the same for the ids of a field that is a list
     * (`CHAT_META_LIST_KEYS`, `patchIdList`), so two devices that each change one do not undo each other.
     * A field named by one of the four may not also be in `set` or `unset`.
     */
    | {
          op: "meta";
          set?: Record<string, unknown>;
          unset?: string[];
          /** What `set` and `unset` replace, by field. For a field in `merge` only that it is a map: the hash of `{}`. */
          expect?: HeldExpectation;
          merge?: Record<string, Record<string, unknown>>;
          mergeUnset?: Record<string, string[]>;
          /** The memos `merge` and `mergeUnset` replace, by id. Removing one that is already gone never conflicts. */
          expectMemos?: HeldExpectation;
          listAdd?: Record<string, string[]>;
          listRemove?: Record<string, string[]>;
          /** Apply this single OOC answer merge only to an existing, unanswered exchange. */
          ifOocUnanswered?: string;
          /** Remove only the folder assignment the caller observed. */
          expectFolderId?: string;
          /** Change only existing memo flags; never replace memo text or recreate a deleted memo. */
          memoPins?: Record<string, boolean>;
          /** Recovery Apply is also satisfied when the entire conditional exchange is already stored. */
          acceptMatchingOocExchange?: true;
      }
    | { op: "append"; messages: Message[]; anchor: MessageAnchor }
    | { op: "setMessage"; message: Message; generation?: MessageGeneration }
    | ({ op: "setText"; id: string; text: string; generation?: MessageGeneration } & TextEditExpectation)
    /** A manual text replacement span, applied only to the exact text named by length and hash. */
    | ({
          op: "patchText";
          id: string;
          start: number;
          deleteCount: number;
          insert: string;
          baseLength: number;
          baseHash: string;
      } & TextEditExpectation)
    /**
     * The entries a lore change added, edited (`set`), or removed, and the resulting `order`, each by its name
     * in the stored list (`loreEntryNames`). A missing list is an empty one. A stored entry the op does not
     * name conflicts, so a sender whose copy is behind cannot drop it.
     */
    | {
          op: "patchLore";
          field: LoreListField;
          /** This operation has no message target. */
          id?: never;
          order: string[];
          set?: Record<string, unknown>;
          remove?: string[];
          /**
           * What `set` and `remove` replace, by name. An entry that is gone conflicts with an edit, not with a
           * removal. A content name removed beside a `set` of an entry the list lacks is an edit: the first one gives
           * the entry its id.
           */
          expect?: HeldExpectation;
      }
    /**
     * Sets and unsets fields of one message on the row as stored: fields it does not name keep
     * another writer's values, also on a stale revision. A manual write, like a `setMessage` or
     * `setText` without a generation: it closes an open generation fence and carries no generation.
     * It never changes a stored translation (`translation` named in `set` or `unset` is ignored);
     * `chatId` cannot be named, `role` and `data` cannot be unset, and it must name another field.
     * The expectation names the text that a `data` in `set` replaces.
     */
    | ({
          op: "patchMessage";
          id: string;
          set?: Partial<Omit<Message, "chatId" | "translation">>;
          unset?: Exclude<keyof Message, "chatId" | "translation" | "role" | "data">[];
      } & Pick<TextEditExpectation, "expectBaseLength" | "expectBaseHash">)
    /**
     * `retract`: a person confirmed that what cites these messages is retracted. Without it what cites
     * them stays as it is and reads as missing its source. The expectation goes with a single id.
     */
    | ({ op: "remove"; ids: string[]; retract?: true } & TextEditExpectation)
    | { op: "begin"; id: string; generationId: string }
    /**
     * Sets or clears a message's stored translation. A translation lands only while its
     * `sourceHash` matches the message's current `data`, else the op is `ignored`
     * (`ChatGroupResult.translations`); `null` always clears. `replace` and `selectCandidate` also
     * change a stored translation (`setMessage` keeps it).
     */
    | {
          op: "setTranslation";
          id: string;
          translation: MessageTranslation | null;
          expectTranslation?: MessageTranslation | null;
      }
    /**
     * Switches the newest reply by stored candidate id, also on a stale chat revision. The candidate
     * it leaves (`expect.candidateId`) must still be the shown one. An older page names none: then the
     * stored candidatesRevision must match (absent counts as zero), which a message added below raises
     * too. A missing message, non-carrier, missing candidate, stale expectation, or invalid resulting
     * row is refused without changing anything; the rest of the group still applies. Does not
     * participate in `targets`.
     */
    | {
          op: "selectCandidate";
          messageId: string;
          candidateId: string;
          expect: { candidatesRevision: number; candidateId?: string };
      };

/**
 * Every change to one chat in one batch. `baseRevision` is null only for a group starting with `create`.
 *
 * `groupId`: the client's id of the group, the same on a resend. The chat remembers the ids of the
 * last `MAX_CHAT_GROUP_IDS` (server) groups it applied, answered or not, so a resend of one of them
 * is answered with that group's result (`ChatGroupResult`) and changes nothing, before any lock,
 * revision, or anchor check. `retry`: this is a resend of a group whose answer was lost; when the
 * chat no longer remembers its id and may have dropped it (the group's base is not newer than the
 * oldest id it kept), the group conflicts with `reason: "expired"` instead of applying a second
 * time. The ids belong to a chat incarnation: a chat deleted and created again remembers none.
 */
export type ChatGroup = {
    characterId: string;
    chatId: string;
    baseRevision: string | null;
    ops: ChatOp[];
    groupId?: string;
    retry?: true;
    /** Omit the create or replace id list when every sent id was kept, also on replay. */
    omitUnchangedMessageIds?: true;
};

/** A reorder: `ids` must be a permutation of the character's chats. */
export type ChatOrderChange = { characterId: string; baseRevision: string; ids: string[] };

/**
 * What a generation-carrying write did: `applied`; `duplicate` (a replay of a write of the message's
 * current generation, whose seq is not higher: that generation still owns the message; or a write of
 * a group the chat already applied, `ChatGroup.groupId`, whatever generation owns the message now);
 * or `ignored` (another generation took the message over, it was closed, or the message is gone).
 */
export type CheckpointOutcome = "applied" | "duplicate" | "ignored";

/**
 * What a `setTranslation` did: `applied` (stored, cleared, or already stored as given) or `ignored`
 * (the message's text no longer matches the translation's `sourceHash`, or the message is gone).
 */
export type TranslationOutcome = "applied" | "ignored";

/**
 * Whether the message a `setText`, `patchText`, `setMessage`, `patchMessage`, or `setTranslation` names was there
 * when the op ran: `applied` (it was; what the op then did is in `checkpoints` or `translations`) or
 * `missing` (it was gone: the op changed nothing, and the group's other ops still applied).
 */
export type TargetOutcome = "applied" | "missing";

/**
 * A group's answer. For a group whose `groupId` the chat already applied, the answer that group got:
 * `revision` as of that group (older than the chat's current one when others wrote since), its
 * `stale`, `messageIds`, `translations`, `selections`, `candidateRows`, and `targets`, and every
 * `checkpoints` entry `duplicate`.
 */
export type ChatGroupResult = {
    characterId: string;
    id: string;
    /** The chat's token after the group, or null when the group deleted it. */
    revision: string | null;
    /** Stored ids by position for the last create or replace, subject to `ChatGroup.omitUnchangedMessageIds`. */
    messageIds?: string[];
    /** One entry per op carrying a `generation`, in op order. */
    checkpoints?: CheckpointOutcome[];
    /** One entry per `setTranslation` op, in op order. */
    translations?: TranslationOutcome[];
    /** The reasons any conditional OOC answers in the group were skipped. Other ops still applied. */
    oocAnswerRefusals?: ("answered" | "missing")[];
    /** A whole HypaV2 or SupaMemory field was skipped because a job wrote it after the group's base. */
    memoryRefused?: true;
    /** Index in the sent ops. A conditional OOC merge was refused whole; a memory refusal names only skipped fields. */
    refusedMeta?: { index: number; memoryFields?: string[] }[];
    /** One entry per `selectCandidate` op, in op order; present whenever the group has one. */
    selections?: ("applied" | "refused")[];
    /**
     * Final candidate state for surviving rows cleaned by append, refusing snapshot reintroduction,
     * or needing counter correction, in first-write order. `cleared` means append cleanup or a refused
     * reintroduction left no scriptstateCheckpoint or candidate scriptstateAfter after all ops,
     * even when the stored row did not change. null means no stored counter; the writer drops its own.
     * Omitted when empty; replayed unchanged at this group's revision.
     */
    candidateRows?: { id: string; candidatesRevision: number | null; cleared?: true }[];
    /**
     * One entry per `setText`, `patchText`, `setMessage`, `patchMessage`, and `setTranslation` op, in op order;
     * present only when one of them was `missing` (absent: every such op found its message).
     */
    targets?: TargetOutcome[];
    /**
     * The group was applied on an older revision (by-id ops allow that): the chat holds changes the
     * client has not seen. The client keeps its older base until an idle read refreshes the mirror
     * and revision together; revision-bound work can still conflict before that refresh.
     */
    stale?: true;
};

/** A batch's final stored chat order and revision, including membership changes from creates or deletes. */
export type ChatOrderResult = { characterId: string; revision: string; ids: string[] };

/** A chat as read: metadata plus `message` in order. */
export type ChatRecord = { characterId: string; id: string; revision: string; trashedAt: number | null; data: Chat };

/** A character's separately stored chat order as read: its revision and chat ids in display order. */
export type ChatOrderRecord = { characterId: string; revision: string; ids: string[] };

/** Bump when the server's chat summary projection changes, including derived fields. */
export const CHAT_SUMMARY_FORMAT = 5;

/** Compact plain text for chat lists; non-text and blank messages have no preview. */
export function formatChatMessagePreview(data: unknown, maxLength = 120): string | undefined {
    if (typeof data !== "string") return undefined;
    const text = data.replace(/\s+/g, " ").trim();
    if (!text) return undefined;
    if (text.length > maxLength) {
        const preview = text.slice(0, maxLength - 1).trimEnd();
        return preview.replace(/[\uD800-\uDBFF]+$/, "") + "…";
    }
    return text;
}

/**
 * A chat's summary: what a chat list shows, projected from the stored metadata and the memoized
 * time of its last message by position. It carries no messages, memory (`hypaV2Data`, `hypaV3Data`, `supaMemoryData`),
 * bookmarks, or `toolCalls`; it is never a `Chat`. `fmIndex` and `name` arrive defaulted (the
 * server's chat normalizer stores both); `pinned` is projected only when true.
 */
export type ChatSummary = {
    characterId: string;
    id: string;
    revision: string;
    /** The last message by position has this finite numeric `time`; absent otherwise. */
    lastMessageAt?: number;
    /** Whitespace-collapsed text of the last message by position. */
    lastMessagePreview?: string;
    /** Server time in milliseconds when this chat entered the trash. */
    trashedAt?: number;
    name: string;
    pinned?: boolean;
    folderId?: string;
    bindedPersona?: string;
    promptPresetId?: string;
    modelPresetId?: string;
    bindingReview?: boolean;
    fmIndex: number;
    /** The version snapshot the chat is pinned to; absent while it follows its owner's current card. */
    characterVersionId?: string;
} & ChatTranslationFields &
    ChatMemorySummary;

export type ChatTrashAction = "trash" | "restore" | "delete";
export type ChatTrashRequest = { characterId: string; chatId: string; revision: string };
/** Permanent deletion returns the state immediately before the cascade. */
export type ChatTrashAnswer = {
    characterId: string;
    id: string;
    revision: string;
    trashedAt: number | null;
    summary: ChatSummary;
};
export type ChatTrashConflict =
    | { error: "stale"; revision: null }
    | { error: "stale" | "generating" | "lastActiveChat" | "notTrashed"; revision: string; trashedAt: number | null };

/**
 * A 409 entry for a chat group (revision null: the chat or its character is gone). `reason: "generating"`: the group
 * touches a message a server generation job owns; discard by-id edits of the named locked messages
 * and reload the chat when idle, retrying retained work after the job ends. `reason: "expired"`:
 * the chat may have forgotten a retry's id; it may already have landed, so reload and discard with
 * the notice instead of repairing it or giving it a new identity.
 */
export type ChatConflict = {
    kind: "chat";
    characterId: string;
    id: string;
    revision: string | null;
    reason?: "generating" | "expired" | "useTrash" | "chatTrashed";
    /**
     * With `reason: "generating"`: the messages the group's ops rewrite or remove that a generation
     * job owns (the refusal's evidence, not every lock of the chat); absent when there is none (a
     * whole-chat `replace` or `delete` of a chat holding a lock). The client drops its edits of these
     * messages and retries the rest after the job.
     */
    messageIds?: string[];
};

/** A 409 entry for a reorder or a chat whose parent order is gone. */
export type ChatOrderConflict = { kind: "chatOrder"; characterId: string; revision: string | null };
