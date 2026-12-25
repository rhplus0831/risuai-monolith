import { changeLanguage, language } from "src/lang";
import { v4 as uuidv4 } from "uuid";
import {
    applyFieldPatch,
    applyItemPatch,
    checkRecordWritePatch,
    type CheckedRecordWritePatch,
} from "../../../shared/recordPatch.ts";
import { chatMemoryAlgorithm, type ChatMemoryInput } from "../../../shared/chatMemory.ts";
import { isValidCharacterTrashTime } from "../../../shared/characters.ts";
import { isArchivedGroup } from "./archivedGroup";
import type { ChatOp } from "../../../shared/chats.ts";
import {
    CHAT_META_FORBIDDEN_KEYS,
    CHAT_META_LIST_KEYS,
    CHAT_META_MERGE_KEYS,
    heldField,
    heldHash,
    loreEntryNames,
    patchIdList,
} from "../../../shared/chats.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import { isMessageTranslation, dropInvalidTranslation } from "../../../shared/translation/messageTranslation.ts";
import { isValidResourceId, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import {
    COLLECTION_KIND,
    COLLECTION_SELECTION_FIELDS,
    SECTION_FIELDS,
    SECTION_KIND,
} from "../../../shared/sections.ts";
import { textHash } from "../../../shared/textHash.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import {
    hypaV3DataHoldsSummaries,
    isSealedHypaV3Data,
    STRUCTURED_MEMORY_ALGORITHM,
} from "../../../shared/structuredMemory.ts";
import { recordClientEvent } from "../diagnostics/collector";
import { applyDisplaySettings } from "../gui/displayApply";
import { getLabel, languageText } from "../setting/utils";
import { sleep } from "../util";
import { checkCharOrder } from "./characterOrder";
import {
    characterList,
    addCharacter,
    checkCharacterInput,
    findCharacter,
    removeCharacters,
    replaceCharacterFields,
    writeCharacterFieldsAt,
    type AnyClientCharacter,
} from "./characterStore.svelte";
import {
    appendMessage,
    captureRecoveryChatWrites,
    chatEntry,
    chatHydrationHold,
    chatOwnerToken,
    chatWindow,
    createChat,
    ensureChatLoaded,
    findChat,
    firstWords,
    heldChatRevision,
    heldOrderRevision,
    installRecoveredChat,
    installRecoveredOrder,
    isCharacterGenerating,
    isChatBehind,
    isChatGenerating,
    isChatKnownAbsent,
    loadChat,
    loreLabel,
    lorePatch,
    memberIds,
    mergeChatMeta,
    messagePositionOf,
    patchChatList,
    patchMessage,
    pinChat,
    refusedTitles,
    removeMessagesUnasked,
    reorderChats,
    replaceMessage,
    setChatMeta,
    setMessageText,
    setMessageTranslation,
    type ChatRef,
    type RecoveryChatWrite,
} from "./chatStore.svelte";
import { expectationOf } from "./chatExpectation";
import {
    CHAT_LIST_FIELDS,
    chatTarget,
    isExpired,
    JOURNAL_ENTRY_TTL_MS,
    JOURNAL_FORMAT,
    pageDraftJournal,
    type ChatLayerValues,
    type DraftEntry,
    type DraftJournal,
    type ChatDraftRetry,
    type DraftMove,
    type KeyedEntry,
    type MutationEntry,
    type RecordLayerValues,
    type StoredLayers,
    type JournalBefore,
    type JournalBefores,
    type JournalChatOp,
    type JournalRelease,
} from "./draftJournal";
import { isJournalEligible } from "./journalEligibility";
import { ABSENT, ENTRY_UNIT, lostWrite, mergeRecordDraft, ORDER_UNIT } from "./recordMerge";
import { replaceRecord, type RecordKind } from "./records.svelte";
import {
    composerDraftLanded,
    forgetRecoveryAttempt,
    recoveryApplyAttempts,
    recoveryDrafts,
} from "./recoveryDrafts.svelte";
import { getResourceEpoch } from "./resourceClient";
import { waitForResourceFlush } from "./resourceFlushWait";
import {
    adoptRecoveredRecord,
    adoptRecoveredChat,
    MAX_BATCH_OPERATIONS,
    assertSaveAdmission,
    beginMutationScope,
    currentRecordText,
    flushResources,
    hasChatJournal,
    heldRecordSnapshot,
    refreshStaleChat,
    sameJson,
    STATIC_COUNTS,
    watchRecoverySave,
} from "./resourceSync.svelte";
import { reconcileSelection, settings } from "./settingsViews.svelte";

/**
 * Classifies durable record, chat and order intent against the untouched server boot snapshot.
 * Only safe current-epoch intent replays; ambiguous or other-epoch rows become drafts, while
 * ineligible content is removed without copying it. Record decisions establish surviving parents
 * before chat/order decisions. A row's decision and draft move precede its installation.
 *
 * A row older than `JOURNAL_ENTRY_TTL_MS` is never sent, since other devices can have moved on for
 * days. Before any row becomes a draft, its changes are looked for in the server's copy, because only
 * the answer to its save may have been lost. A row whose changes are there (`recordHolds`, `chatHolds`,
 * `orderHolds`) is settled instead, unless a save that can still arrive would undo them.
 *
 * One 5 s deadline covers src/ts/storage/draftJournal.ts startup, orphan adoption, expiry purge,
 * reads, classification, draft moves and handoff. Installation is synchronous: characters, other
 * records, characterOrder, chats, orders, then selection and language. Local intent never seeds the
 * server baseline or the boot cache's captured texts. src/ts/storage/resourceSync.svelte.ts adopts
 * the stored layers and versions before saving starts; its first flush reconciles them durably.
 *
 * Rows that need a chat's whole text come after that installation, each chat on its own. Boot waits
 * for them until the deadline; a chat still unread then keeps its row and is read again while the
 * page lives. The decision compares the revision that read installed, and a row whose chat this page
 * has edited since becomes a draft.
 *
 * Mutation rows handed back to saving remain reserved until synchronous installation and adapter
 * adoption succeed, then release frees them. Failed installations retain their reservations.
 * Committed whole-row moves to drafts also free reservations; partial moves retain reservations for
 * remaining layers. A whole chat/order row that cannot move aborts recovery, unless no boot sends it any
 * more: then it stays reserved, as a record's does, and the others go on. Apply is explicit,
 * through normal writers; another epoch's draft remains exportable but cannot be applied.
 */

type RecordEntry = Extract<MutationEntry, { scope: "record" }>;
type ServerRecord = ReturnType<typeof heldRecordSnapshot>;
type Intent = RecordLayerValues["latest"];
type Decision =
    | { action: "draft" }
    | { action: "satisfied" }
    | { action: "replay"; text: string | null; unresolvedSent?: RecordLayerValues["sent"] };

function validIntent(intent: Intent): boolean {
    return (
        (intent.baseRevision === null || (typeof intent.baseRevision === "string" && intent.baseRevision.length > 0)) &&
        (intent.op === "delete"
            ? intent.text === null
            : typeof intent.text === "string" &&
              (intent.op === "create"
                  ? intent.baseRevision === null
                  : intent.op === "update" && intent.baseRevision !== null))
    );
}

/**
 * Classifies adapter-produced compact JSON against the untouched boot snapshot. Layer roles order
 * intent; versions only fence storage. A sent update can still land after this snapshot was read.
 * Refusals, unsupported intent, absent update targets, dispatched creates still absent, and moved
 * bases without a matching value are drafted. Undispatched creates and unchanged-base updates or
 * deletes can replay. A non-null sent value matching the server settles that layer and admits
 * coherent newer intent on the current revision; an absent target satisfies a delete unless a
 * newer re-add depends on it.
 * An unresolved sent update must resend before a newer value or revert, even a final no-op. A
 * matching re-add behind an unresolved delete is drafted: a no-op cannot protect it, and the save
 * adapter cannot seed a null in-doubt value.
 */
export function decideRecordRecovery(layers: StoredLayers<"record">, server: ServerRecord): Decision {
    const sent = layers.sent?.value;
    const latest = layers.latest?.value;
    const draft: Decision = { action: "draft" };
    const satisfied: Decision = { action: "satisfied" };
    if (sent?.op === "create" && !server) return draft;
    if (layers.refused || (!sent && !latest)) return draft;
    if (
        (sent && (!validIntent(sent) || sent.dispatched !== true || typeof sent.inDoubt !== "boolean")) ||
        (latest && !validIntent(latest))
    )
        return draft;

    const final = latest ?? sent!;
    // An update cannot authorize resurrection, including a re-add behind an unanswered delete.
    if (!server && (sent?.op === "update" || final.op === "update")) return draft;
    if (sent?.op === "delete" && !server) return final.text === null ? satisfied : draft;

    const sentMatches = sent?.text != null && server !== null && sameJson(sent.text, server.text);
    if (sent && latest) {
        // Newer intent is based on the original request, or on its recognized current value.
        if (latest.baseRevision !== sent.baseRevision && !(sentMatches && latest.baseRevision === server!.revision))
            return draft;
        if (latest.op === "create" && sent.op !== "create") return draft;
    }
    const finalMatches = final.text === null ? server === null : server !== null && sameJson(final.text, server.text);
    if (sentMatches) {
        return finalMatches ? satisfied : { action: "replay", text: final.text };
    }
    if (sent?.op === "update" && server?.revision === sent.baseRevision) {
        // Even a final value equal to the snapshot must wait behind the unresolved sent value.
        return { action: "replay", text: final.text, unresolvedSent: sent };
    }
    if (sent?.op === "delete" && server?.revision === sent.baseRevision && finalMatches) {
        // The unanswered delete can still remove this revision. A re-add equal to the snapshot
        // produces no local diff, and the adapter cannot hold a null in-doubt value: preserve it.
        return draft;
    }
    if (finalMatches) return satisfied;
    if (sent && (!server || sent.baseRevision !== server.revision)) return draft;
    if (!server) {
        return final.op === "create" && !sent ? { action: "replay", text: final.text } : draft;
    }
    return final.baseRevision === server.revision ? { action: "replay", text: final.text } : draft;
}

type ChatDecision =
    | { action: "draft" }
    | { action: "satisfied" }
    | { action: "load" }
    | { action: "create"; snapshot: Chat; groupId: string }
    | { action: "replay"; ops: ChatOp[]; baseRevision: string | null; groupId: string; splitPending: boolean };
type RecoveryChatState = { revision: string; data?: DeepReadonly<Chat> } | null;
type OrderDecision = { action: "draft" | "satisfied" } | { action: "replay"; ids: string[] };

const recoveryId = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f]/.test(value);
const revisionOrNull = (value: unknown) => value === null || (typeof value === "string" && value.length > 0);
const strings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((id) => typeof id === "string");
const ids = (value: unknown): value is string[] =>
    strings(value) && value.every(recoveryId) && new Set(value).size === value.length;
const equal = (a: unknown, b: unknown) => {
    const left = JSON.stringify(a);
    const right = JSON.stringify(b);
    return left === right || (left !== undefined && right !== undefined && sameJson(left, right));
};
const copyJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function validMessage(value: unknown): value is Message {
    return (
        isPlainObject(value) &&
        recoveryId(value.chatId) &&
        (value.role === "user" || value.role === "char") &&
        typeof value.data === "string"
    );
}

function validChat(value: unknown, chatId: string): value is Chat {
    return (
        isPlainObject(value) &&
        value.id === chatId &&
        Array.isArray(value.message) &&
        value.message.every(validMessage) &&
        new Set(value.message.map((message) => message.chatId)).size === value.message.length &&
        (value.name == null || typeof value.name === "string") &&
        (value.note == null || typeof value.note === "string") &&
        (value.localLore == null || Array.isArray(value.localLore)) &&
        (value.fmIndex == null || typeof value.fmIndex === "number")
    );
}

function validRecoveryOp(value: unknown, chatId: string): value is ChatOp {
    if (!isPlainObject(value)) return false;
    if (
        value.generation !== undefined &&
        (!isPlainObject(value.generation) ||
            !recoveryId(value.generation.id) ||
            !Number.isSafeInteger(value.generation.seq) ||
            (value.generation.seq as number) < 0 ||
            (value.generation.final !== undefined && typeof value.generation.final !== "boolean"))
    )
        return false;
    switch (value.op) {
        case "create":
            return (
                validChat(value.chat, chatId) &&
                (value.index === undefined || (Number.isSafeInteger(value.index) && (value.index as number) >= 0))
            );
        case "replace":
            return validChat(value.chat, chatId);
        case "delete":
            return true;
        case "begin":
            return recoveryId(value.id) && recoveryId(value.generationId);
        case "setText":
            return recoveryId(value.id) && typeof value.text === "string";
        case "setMessage":
            return validMessage(value.message);
        case "selectCandidate":
            return (
                recoveryId(value.messageId) &&
                typeof value.candidateId === "string" &&
                value.candidateId.length > 0 &&
                value.candidateId.length <= 32 &&
                isPlainObject(value.expect) &&
                Number.isSafeInteger(value.expect.candidatesRevision) &&
                (value.expect.candidatesRevision as number) >= 0
            );
        case "setTranslation":
            return recoveryId(value.id) && (value.translation === null || isMessageTranslation(value.translation));
        case "remove":
            return ids(value.ids) && value.ids.length > 0 && (value.retract === undefined || value.retract === true);
        case "append": {
            const anchor = value.anchor;
            return (
                Array.isArray(value.messages) &&
                value.messages.length > 0 &&
                value.messages.every(validMessage) &&
                new Set(value.messages.map((message) => message.chatId)).size === value.messages.length &&
                isPlainObject(anchor) &&
                Object.keys(anchor).length === 1 &&
                (anchor.start === true || anchor.end === true || recoveryId(anchor.after))
            );
        }
        case "meta":
        case "patchMessage": {
            const set = value.set ?? {};
            const unset = value.unset ?? [];
            if (!isPlainObject(set) || !strings(unset) || unset.some((key) => Object.hasOwn(set, key))) return false;
            const fields = [...Object.keys(set), ...unset];
            if (fields.includes("__proto__")) return false;
            if (value.op === "patchMessage") {
                return (
                    recoveryId(value.id) &&
                    fields.length > 0 &&
                    !fields.some((field) => field === "chatId" || field === "translation") &&
                    !unset.some((field) => field === "role" || field === "data") &&
                    (!Object.hasOwn(set, "data") || typeof set.data === "string") &&
                    (!Object.hasOwn(set, "role") || set.role === "user" || set.role === "char")
                );
            }
            const merge = value.merge ?? {};
            const mergeUnset = value.mergeUnset ?? {};
            if (value.memoPins !== undefined)
                return (
                    isPlainObject(value.memoPins) &&
                    Object.entries(value.memoPins).every(
                        ([id, flag]) => isValidResourceId(id) && typeof flag === "boolean",
                    ) &&
                    !fields.length &&
                    isPlainObject(merge) &&
                    !Object.keys(merge).length &&
                    isPlainObject(mergeUnset) &&
                    !Object.keys(mergeUnset).length
                );
            return (
                !fields.some((field) => CHAT_META_FORBIDDEN_KEYS.includes(field)) &&
                isPlainObject(merge) &&
                isPlainObject(mergeUnset) &&
                Object.entries(merge).every(
                    ([key, map]) => CHAT_META_MERGE_KEYS.includes(key) && !fields.includes(key) && isPlainObject(map),
                ) &&
                Object.entries(mergeUnset).every(
                    ([key, keys]) => CHAT_META_MERGE_KEYS.includes(key) && !fields.includes(key) && strings(keys),
                ) &&
                [value.listAdd ?? {}, value.listRemove ?? {}].every(
                    (lists) =>
                        isPlainObject(lists) &&
                        Object.entries(lists).every(
                            ([key, keys]) =>
                                CHAT_META_LIST_KEYS.includes(key) && !fields.includes(key) && strings(keys),
                        ),
                )
            );
        }
        case "patchLore": {
            const { field, order, set = {}, remove = [] } = value;
            return (
                (field === "localLore" || field === "loreOverrides") &&
                strings(order) &&
                isPlainObject(set) &&
                Object.keys(set).every((name) => order.includes(name)) &&
                strings(remove)
            );
        }
        default:
            return false;
    }
}

/**
 * Checks before values in operation order and the final touched values, without changing the boot
 * mirror: matching befores permit replay only without evidence the chat moved on; matching final
 * values recognize landed work. An absent appended id is ambiguous only when the revision moved
 * on; on an unchanged base it is a never-sent append. Predicates need the whole pinned chat. Combinations whose
 * ordering or normalization the sidecars cannot prove are drafted, including mixed append/remove
 * membership edits, translations, and candidate selections.
 */
export function decideChatOpsRecovery(
    ops: JournalChatOp[],
    chat: DeepReadonly<Chat>,
    movedOn = false,
): "replay" | "satisfied" | "draft" {
    const observed = copyJson<Chat>(chat as Chat);
    const scratch = { ...observed };
    const indexMessages = (rows: Message[]) => {
        const indices = new Map<string, number>();
        rows.forEach(({ chatId }, index) => {
            if (chatId !== undefined && !indices.has(chatId)) indices.set(chatId, index);
        });
        return indices;
    };
    const observedIndices = indexMessages(observed.message);
    let scratchIndices = new Map(observedIndices);
    const scratchMessage = (id: string) => scratch.message[scratchIndices.get(id) ?? -1];
    const writeMessage = (id: string, row: Message) => {
        if (scratch.message === observed.message) scratch.message = observed.message.slice();
        scratch.message[scratchIndices.get(id)!] = row;
    };
    const touched = new Map<string, Set<string> | null>();
    const appended = new Set<string>();
    let append: Extract<ChatOp, { op: "append" }> | undefined;
    let notApplied = true;
    const touch = (id: string, fields?: string[]) => {
        if (!fields) {
            touched.set(id, null);
        } else {
            const known = touched.get(id);
            if (known === null) return;
            const combined = known ?? new Set<string>();
            for (const field of fields) combined.add(field);
            touched.set(id, combined);
        }
    };
    const fieldsOf = (value: object, fields: string[]) =>
        Object.fromEntries(
            fields
                .filter((field) => Object.hasOwn(value, field))
                .map((field) => [field, (value as Record<string, unknown>)[field]]),
        );
    for (const item of ops) {
        const { op, before } = item;
        if (!validRecoveryOp(op, chat.id!) || !before || !isPlainObject(before)) return "draft";
        if (
            op.op === "selectCandidate" ||
            op.op === "setTranslation" ||
            op.op === "begin" ||
            op.op === "patchLore" ||
            ("generation" in op && op.generation !== undefined)
        )
            return "draft";
        if (op.op === "append") {
            // Mixed membership edits need an order history that the before sidecars do not carry.
            if (
                append ||
                ops.some(({ op: other }) => other.op === "remove") ||
                !("absent" in before) ||
                before.absent !== true
            )
                return "draft";
            append = op;
            for (const row of op.messages) {
                if (touched.has(row.chatId!)) return "draft";
                appended.add(row.chatId!);
                if (scratchIndices.has(row.chatId!)) notApplied = false;
                touch(row.chatId!);
            }
            scratch.message = scratch.message.filter((row) => !appended.has(row.chatId!));
            scratchIndices = indexMessages(scratch.message);
            const at =
                "start" in op.anchor
                    ? 0
                    : "end" in op.anchor
                      ? scratch.message.length
                      : (scratchIndices.get(op.anchor.after) ?? -1) + 1;
            if ("after" in op.anchor && at === 0) return "draft";
            const added = copyJson(op.messages);
            added.forEach(dropInvalidTranslation);
            scratch.message.splice(at, 0, ...added);
            scratchIndices = indexMessages(scratch.message);
            continue;
        }
        if (!("value" in before)) return "draft";
        if (op.op === "meta" || op.op === "patchMessage") {
            const target = op.op === "meta" ? scratch : scratchMessage(op.id);
            const id = op.op === "meta" ? "" : op.id;
            if (!target || appended.has(id) || !isPlainObject(before.value)) return "draft";
            const fields = [
                ...new Set([
                    ...Object.keys(op.set ?? {}),
                    ...(op.unset ?? []),
                    ...(op.op === "meta" ? [...Object.keys(op.merge ?? {}), ...Object.keys(op.mergeUnset ?? {})] : []),
                    ...(op.op === "meta" ? Object.keys({ ...op.listAdd, ...op.listRemove }) : []),
                ]),
            ];
            if (fields.length === 0 || Object.keys(before.value).some((key) => !fields.includes(key))) return "draft";
            // These fields have server defaults or normalization beyond a plain assignment.
            if (
                op.op === "meta" &&
                (fields.includes("loreOverrides") ||
                    fields.some(
                        (field) =>
                            ["name", "note", "localLore", "fmIndex"].includes(field) &&
                            ((op.unset ?? []).includes(field) || op.set?.[field] == null),
                    ))
            )
                return "draft";
            if (!equal(fieldsOf(target, fields), before.value)) notApplied = false;
            const updated = op.op === "meta" ? target : { ...target };
            const record = updated as unknown as Record<string, unknown>;
            for (const key of op.unset ?? []) delete record[key];
            for (const [key, value] of Object.entries(op.set ?? {})) record[key] = copyJson(value);
            if (op.op === "meta") {
                for (const key of new Set([...Object.keys(op.merge ?? {}), ...Object.keys(op.mergeUnset ?? {})])) {
                    const prior = before.value[key];
                    if (!isPlainObject(prior) && !Object.hasOwn(op.merge ?? {}, key)) {
                        if (Object.hasOwn(before.value, key)) record[key] = copyJson(prior);
                        else delete record[key];
                        continue;
                    }
                    const map = isPlainObject(prior) ? copyJson(prior) : {};
                    for (const name of op.mergeUnset?.[key] ?? []) delete map[name];
                    record[key] = { ...map, ...copyJson(op.merge?.[key] ?? {}) };
                }
                for (const key of Object.keys({ ...op.listAdd, ...op.listRemove })) {
                    const list = patchIdList(before.value[key], op.listAdd?.[key], op.listRemove?.[key]);
                    if (list === undefined) delete record[key];
                    else record[key] = list;
                }
            } else writeMessage(op.id, updated as Message);
            touch(id, fields);
            continue;
        }
        if (op.op === "create" || op.op === "replace" || op.op === "delete") return "draft";
        const id = op.op === "setMessage" ? op.message.chatId! : op.op === "remove" ? op.ids[0] : op.id;
        if (appended.has(id)) return "draft";
        const row = scratchMessage(id);
        if (op.op === "remove") {
            if (op.ids.length !== 1 || !validMessage(before.value) || before.value.chatId !== id) return "draft";
            if (!equal(row, before.value)) notApplied = false;
            // Without an append, later predicates only need membership and values. Keep slots
            // stable and remove the id from the index so later edits cannot see the removed row.
            scratchIndices.delete(id);
            touch(id);
        } else if (!row) return "draft";
        else if (op.op === "setText") {
            if (typeof before.value !== "string") return "draft";
            if (row.data !== before.value) notApplied = false;
            writeMessage(id, { ...row, data: op.text });
            touch(id, ["data"]);
        } else if (op.op === "setMessage") {
            if (
                !validMessage(before.value) ||
                before.value.chatId !== id ||
                [row, before.value, op.message].some((value) => Object.hasOwn(value, "translation"))
            )
                return "draft";
            if (!equal(row, before.value)) notApplied = false;
            writeMessage(id, copyJson(op.message));
            touch(id);
        } else return "draft";
    }
    const landed =
        [...touched].every(([id, fields]) => {
            const current = id ? observed.message[observedIndices.get(id) ?? -1] : observed;
            const final = id ? scratchMessage(id) : scratch;
            return fields === null
                ? equal(current, final)
                : !!current && !!final && equal(fieldsOf(current, [...fields]), fieldsOf(final, [...fields]));
        }) &&
        (!append || [...appended].every((id) => observedIndices.get(id) === scratchIndices.get(id)));
    return landed ? "satisfied" : notApplied && !movedOn ? "replay" : "draft";
}

/** An object's fields, or a list's entries by id. Null for a list that does not tell its entries apart. */
function partsOf(value: unknown, idOf: (entry: unknown) => unknown): Map<unknown, unknown> | null {
    if (isPlainObject(value)) return new Map(Object.entries(value));
    if (!Array.isArray(value)) return null;
    const parts = new Map(value.map((entry) => [idOf(entry), entry]));
    const named = [...parts.keys()].every((id) => typeof id === "string" && id !== "");
    return named && parts.size === value.length ? parts : null;
}

/**
 * Whether `held` has all that changed from `from` to `to` as `to` has it, by field and by entry at any depth.
 * What cannot be told apart, or has no value to compare with (ABSENT), counts only while `held` is the same:
 * a row counted as saved is gone for good, one that is listed for nothing is only discarded.
 */
function holdsChange(
    from: unknown,
    to: unknown,
    held: unknown,
    idOf = (entry: unknown) => (isPlainObject(entry) ? entry.id : undefined),
): boolean {
    if (equal(to, held) || (from !== ABSENT && equal(from, to))) return true;
    const isList = Array.isArray(to);
    const sides = [from ?? (isList ? [] : {}), to, held];
    if (sides.some((side) => Array.isArray(side) !== isList)) return false;
    const [before, after, now] = sides.map((side) => partsOf(side, idOf));
    if (!before || !after || !now) return false;
    const shared = (parts: Map<unknown, unknown>, other: Map<unknown, unknown>) =>
        [...parts.keys()].filter((id) => other.has(id));
    // Where entries were added or moved, their order counts too.
    const ordered = isList && !equal([...after.keys()], shared(before, after));
    if (ordered && !equal(shared(after, now), shared(now, after))) return false;
    return [...new Set([...before.keys(), ...after.keys()])].every((id) =>
        holdsChange(before.get(id), after.get(id), now.get(id)),
    );
}

/** Operations whose result a chat shows. A deletion, a whole copy or a generation's own write is always listed. */
const SHOWN_OPS: ReadonlySet<string> = new Set<ChatOp["op"]>([
    "create",
    "append",
    "remove",
    "setText",
    "patchMessage",
    "setTranslation",
    "selectCandidate",
    "patchLore",
    "meta",
]);

/**
 * Whether the chat holds what `items` leave behind: made once more, they would change nothing. It stands in for
 * sending the work again, where the server would know its group id. Where an item does not tell what it changed,
 * only the same value counts (`holdsChange`).
 */
function chatHolds(chat: DeepReadonly<Chat>, items: JournalChatOp[]): boolean {
    const { message: messages, ...held } = chat;
    const fields: Record<string, unknown> = copyJson(held);
    const rows = new Map<string, unknown>(messages.map((row) => [row.chatId!, row]));
    const removed = new Set<string>();
    const put = (target: Record<string, unknown>, field: string, value: unknown) => {
        if (heldHash(heldField(field, target[field])) !== heldHash(heldField(field, value))) target[field] = value;
    };
    // An edit of a message that is gone is not held, unless the same work removes the message later.
    const rowOf = (id: string) => {
        const row: Record<string, unknown> = { chatId: id, ...(rows.get(id) as object | undefined) };
        rows.set(id, row);
        return row;
    };
    // The server counts the rerolls of a message by itself. Fields that others added to it since do not matter.
    const add = (added: Message[]) => {
        for (const { candidatesRevision: _counter, ...message } of added) {
            const row = rowOf(message.chatId!);
            for (const [field, value] of Object.entries(message)) put(row, field, value);
        }
    };
    for (const { op, before } of items) {
        if (!validRecoveryOp(op, chat.id!)) return false;
        switch (op.op) {
            case "create": {
                const { message, ...created } = op.chat;
                for (const [field, value] of Object.entries(created)) put(fields, field, value);
                add(message);
                break;
            }
            case "append":
                // The chat does not tell whether a message that was put back was moved.
                if (op.messages.some(({ chatId }) => removed.has(chatId!))) return false;
                add(op.messages);
                break;
            case "remove":
                for (const id of op.ids) {
                    rows.delete(id);
                    removed.add(id);
                }
                break;
            case "setText":
            case "patchMessage": {
                // Another reroll than the one shown can have the same text by chance.
                const edit = before ? { ...op, ...expectationOf(op, before) } : op;
                if (rows.has(op.id) && editsOtherReroll(edit, rows.get(op.id) as Message, false)) return false;
                const row = rowOf(op.id);
                if (op.op === "setText") put(row, "data", op.text);
                else {
                    for (const field of op.unset ?? []) put(row, field, undefined);
                    for (const [field, value] of Object.entries(op.set ?? {})) put(row, field, value);
                }
                break;
            }
            case "setTranslation":
                put(rowOf(op.id), "translation", op.translation);
                break;
            case "selectCandidate": {
                const row = rowOf(op.messageId) as Partial<Message>;
                const index = row.candidates?.findIndex(({ id }) => id === op.candidateId) ?? -1;
                if (index === -1) return false;
                if ((row.selected ?? 0) !== index) row.selected = index;
                break;
            }
            case "patchLore": {
                const list = (fields[op.field] ?? []) as unknown[];
                const names = loreEntryNames(op.field, list);
                // An entry without an id goes by its content: a removed one can be there as another device changed it.
                const mayRemain = op.remove?.some((name) => name.startsWith("#") && !names.includes(name));
                if (mayRemain && names.some((name) => !op.order.includes(name) && !op.remove!.includes(name)))
                    return false;
                put(fields, op.field, patchedLore(op, list));
                break;
            }
            case "meta": {
                for (const [id, pinned] of Object.entries(op.memoPins ?? {})) {
                    const memo = (fields.memos as Record<string, Record<string, unknown>> | undefined)?.[id];
                    if (!memo) return false;
                    put(memo, "pinned", pinned || undefined);
                }
                const prior = before && "value" in before && isPlainObject(before.value) ? before.value : undefined;
                for (const field of [...Object.keys(op.set ?? {}), ...(op.unset ?? [])]) {
                    const value = op.set?.[field];
                    if (!holdsChange(prior ? prior[field] : ABSENT, value, fields[field], CHAT_LIST_FIELDS[field]))
                        put(fields, field, value);
                }
                for (const field of Object.keys({ ...op.merge, ...op.mergeUnset })) {
                    const map = isPlainObject(fields[field]) ? { ...fields[field] } : {};
                    for (const id of op.mergeUnset?.[field] ?? []) delete map[id];
                    // An empty entry is not a missing one: a chat variable that is missing has its default.
                    Object.assign(map, op.merge?.[field]);
                    if (isPlainObject(fields[field]) || Object.keys(map).length > 0) fields[field] = map;
                }
                for (const field of Object.keys({ ...op.listAdd, ...op.listRemove }))
                    put(fields, field, patchIdList(fields[field], op.listAdd?.[field], op.listRemove?.[field]));
                break;
            }
            default:
                return false;
        }
    }
    return (
        equal(fields, held) &&
        rows.size === messages.length &&
        messages.every((row) => rows.get(row.chatId!) === row || equal(rows.get(row.chatId!), row))
    );
}

/**
 * The decision for a chat's row that is not sent: settled while the chat holds its work, else a draft. A chat that
 * only its copy (`createSnapshot`) tells of has edits in it that no operation names, so it has to be that copy.
 */
export function decideUnsentChatRecovery(
    layers: StoredLayers<"chat">,
    server: RecoveryChatState,
    parent: boolean,
): ChatDecision {
    const { resend, refused, pending } = layers;
    const items = chatItems(layers);
    const snapshot = pending?.value.createSnapshot;
    if (
        !parent ||
        !server ||
        // Nothing tells which of the two came first, or what a refused creation or deletion held.
        (resend && refused) ||
        refused?.value.create ||
        refused?.value.delete ||
        (!snapshot && (items.length === 0 || !items.every(({ op }) => SHOWN_OPS.has(op?.op))))
    )
        return { action: "draft" };
    if (!server.data) return { action: "load" };
    const holds = snapshot ? equal(snapshot, server.data) : chatHolds(server.data, items);
    return { action: holds ? "satisfied" : "draft" };
}

/**
 * Classifies a chat against the boot revision, requesting a whole read for by-id predicates.
 * Existing-chat resends retain exact ops, base and groupId for server retry; dependent pending work
 * must be atomically drafted before that resend is installed. A dispatched create still absent
 * is drafted; an undispatched create uses its snapshot and original id. Pending batches over
 * MAX_BATCH_OPERATIONS (5,000) are drafted because a prefix may have landed under their id.
 * Pending whole-chat and generation ops require the unchanged boot revision. By-id replay also
 * requires it after checking for satisfied work. The caller also loads
 * deletes to check generation locks, and refuses deletion of the last chat. Other uncertain work is drafted.
 * A replayed delete is a legacy batch hard delete: the server answers it from a remembered result and
 * otherwise refuses it `useTrash`, since user trash goes through `/api/chat-trash` (`chatTrash.ts`).
 */
export function decideChatRecovery(
    layers: StoredLayers<"chat">,
    server: RecoveryChatState,
    context: { parent: boolean; chatId: string; canDelete: boolean },
): ChatDecision {
    const draft: ChatDecision = { action: "draft" };
    const resend = layers.resend?.value;
    const pending = layers.pending?.value;
    if (!context.parent || layers.refused || (!resend && !pending)) return draft;
    const validBatch = (batch: { groupId: string; baseRevision: string | null }, ops: unknown[]) =>
        recoveryId(batch.groupId) &&
        revisionOrNull(batch.baseRevision) &&
        Array.isArray(ops) &&
        ops.every((op) => validRecoveryOp(op, context.chatId));
    if (
        resend &&
        (!validBatch(resend, resend.ops) ||
            resend.ops.length === 0 ||
            typeof resend.inDoubt !== "boolean" ||
            !Number.isSafeInteger(resend.seq))
    )
        return draft;
    if (
        pending &&
        (!Array.isArray(pending.ops) ||
            pending.ops.some((item) => !isPlainObject(item)) ||
            !validBatch(
                pending,
                pending.ops.map((item) => item.op),
            ) ||
            (pending.delete !== undefined && typeof pending.delete !== "boolean") ||
            (pending.createSnapshot !== undefined && !validChat(pending.createSnapshot, context.chatId)))
    )
        return draft;
    if (resend) {
        if (
            !server ||
            (resend.ops[0].op === "create") !== (resend.baseRevision === null) ||
            resend.ops.slice(1).some((op) => op.op === "create") ||
            (resend.ops.some((op) => op.op === "delete") && !context.canDelete)
        )
            return draft;
        return {
            action: "replay",
            ops: resend.ops,
            baseRevision: resend.baseRevision,
            groupId: resend.groupId,
            splitPending: !!pending,
        };
    }
    if (pending!.ops.length > MAX_BATCH_OPERATIONS) return draft;
    // A selection is a click against the list seen then, never fresh intent against a recovered list.
    if (pending!.ops.some(({ op }) => op.op === "selectCandidate")) return draft;
    if (pending!.createSnapshot) {
        return !server &&
            pending!.baseRevision === null &&
            !pending!.delete &&
            !pending!.ops.some(
                ({ op }) =>
                    op.op === "delete" ||
                    op.op === "create" ||
                    op.op === "begin" ||
                    ("generation" in op && op.generation !== undefined),
            )
            ? { action: "create", snapshot: pending!.createSnapshot, groupId: pending!.groupId }
            : draft;
    }
    const ops = pending!.ops.map((item) => item.op);
    if (!server || pending!.baseRevision === null || ops.some((op) => op.op === "create")) return draft;
    if (pending!.delete && !ops.some((op) => op.op === "delete")) return draft;
    if (ops.some((op) => op.op === "delete") && !context.canDelete) return draft;
    const whole = ops.some(
        (op) =>
            op.op === "replace" ||
            op.op === "delete" ||
            op.op === "begin" ||
            (op.op === "remove" && op.ids.length > 1) ||
            ("generation" in op && op.generation !== undefined),
    );
    if (whole) {
        if (server.revision !== pending!.baseRevision) return draft;
    } else {
        if (!server.data) return { action: "load" };
        const action = decideChatOpsRecovery(pending!.ops, server.data, server.revision !== pending!.baseRevision);
        if (action !== "replay") return { action };
    }
    return {
        action: "replay",
        ops: pending!.ops.map(replayedOp),
        baseRevision: pending!.baseRevision,
        groupId: pending!.groupId,
        splitPending: false,
    };
}

/**
 * An unsent op as it goes out now, naming what it replaced: another device can write between the boot read and
 * this send. A lore list goes as the entries it changed, since whole it would drop one saved elsewhere.
 */
function replayedOp({ op, before }: JournalChatOp): ChatOp {
    const naming = (sent: ChatOp) => ({ ...sent, ...expectationOf(sent, before) }) as ChatOp;
    if (op.op !== "meta" || !op.set?.localLore || !before || !("value" in before)) return naming(op);
    // An older page can have journaled other fields in the same op, which then goes out as it is.
    if (Object.keys(op.set).length > 1 || op.unset?.length || op.merge || op.mergeUnset) return naming(op);
    return naming(lorePatch("localLore", (before.value as Partial<Chat>).localLore, op.set.localLore) ?? op);
}

/**
 * Orders use the untouched server vector and revision, with membership after recovered creates/deletes.
 * An unresolved sent vector can replay only itself; a landed one settles or admits latest intent
 * based on its current revision. Latest-only intent settles when already held, otherwise it needs
 * its unchanged base. Mismatched membership, missing parents and refusals become drafts.
 */
export function decideOrderRecovery(
    layers: StoredLayers<"order">,
    server: { revision: string | null; ids: string[] },
    membership: string[],
    parent: boolean,
): OrderDecision {
    const draft: OrderDecision = { action: "draft" };
    const sent = layers.sent?.value;
    const latest = layers.latest?.value;
    if (
        !parent ||
        layers.refused ||
        (!sent && !latest) ||
        [sent, latest].some((value) => value && (!revisionOrNull(value.baseRevision) || !ids(value.ids)))
    )
        return draft;
    const final = latest ?? sent!;
    if (final.ids.length !== membership.length || !final.ids.every((id) => membership.includes(id))) return draft;
    const replay: OrderDecision = { action: "replay", ids: final.ids };
    if (sent) {
        if (server.revision === sent.baseRevision) return equal(final.ids, sent.ids) ? replay : draft;
        if (!equal(server.ids, sent.ids)) return draft;
        if (!latest) return { action: "satisfied" };
        return latest.baseRevision === server.revision ? replay : draft;
    }
    if (equal(server.ids, final.ids)) return { action: "satisfied" };
    return final.baseRevision === server.revision ? replay : draft;
}

/** Whether the server lists all chats of an order's row in that order. Others between them were made since. */
function orderHolds(layers: StoredLayers<"order">, held: string[]): boolean {
    const wanted = (layers.latest ?? layers.sent ?? layers.refused)?.value.ids;
    return (
        ids(wanted) &&
        equal(
            wanted,
            held.filter((id) => wanted.includes(id)),
        )
    );
}

const singletonKinds = new Set<string>([
    ...Object.values(SECTION_KIND),
    ...Object.values(COLLECTION_KIND),
    "presets",
    "modules",
]);
const objectKinds = new Set<string>([...Object.values(SECTION_KIND), "globalChatVariables", "statics"]);

/** Validate without normalizing: the normal save collector owns character canonicalization. */
function checkedValue(kind: string, id: string, text: string): unknown {
    const value: unknown = JSON.parse(text);
    if (kind === "characters") {
        checkCharacterInput(value);
        if (value.chaId !== id || ["chats", "chatPage", "reloadKeys"].some((key) => Object.hasOwn(value, key))) {
            throw new Error("Recovery requires a character's own fields with the exact target id");
        }
    } else if (Object.hasOwn(COLLECTION_SELECTION_FIELDS, kind)) {
        if (!isPlainObject(value) || !Array.isArray(value.items) || typeof value.selectedId !== "string") {
            throw new Error("Recovery requires the whole selectable collection");
        }
    } else if (objectKinds.has(kind) ? !isPlainObject(value) : !Array.isArray(value)) {
        throw new Error("Unsupported recovered record shape");
    }
    return value;
}

type Installation = {
    entry: RecordEntry;
    kind: string;
    id: string;
    server: ServerRecord;
    decision: Exclude<Decision, { action: "draft" }>;
    value?: unknown;
};

function recordAddress(target: string): { kind: string; id: string } | null {
    const [kind, id, extra] = target.split("\u0000");
    if (
        !kind ||
        !id ||
        extra !== undefined ||
        (kind !== "characters" && (!singletonKinds.has(kind) || id !== SINGLETON_RESOURCE_ID))
    ) {
        return null;
    }
    return { kind, id };
}

function prepare(entry: RecordEntry, old: boolean): Installation | null {
    const address = recordAddress(entry.target);
    if (!address) return null;
    const { kind, id } = address;
    // Use the existing boundary for every layer, including an earlier sent value. Ineligible rows
    // go through moveToDrafts, which removes them without copying their content into a draft.
    for (const layer of Object.values(entry.layers)) {
        if (!isJournalEligible({ scope: "record", kind, text: layer.value.text })) return null;
        if (layer.value.text === null) {
            if (kind !== "characters") return null;
        } else {
            checkedValue(kind, id, layer.value.text);
        }
    }
    const server = heldRecordSnapshot(kind, id);
    const { sent } = entry.layers;
    let decision: Decision = old ? { action: "draft" } : decideRecordRecovery(entry.layers, server);
    if (decision.action === "draft") {
        // A write without an answer can still arrive while the record is as it was, and undo what is held now.
        const undecided = !old && sent && sent.value.baseRevision === (server?.revision ?? null);
        if (undecided || !recordHolds(entry, server)) return null;
        decision = { action: "satisfied" };
    }
    const text = decision.action === "replay" ? decision.text : server?.text;
    const value = text != null ? checkedValue(kind, id, text) : undefined;
    return {
        entry,
        kind,
        id,
        server,
        decision,
        value,
    };
}

function install(item: Installation) {
    const { entry, kind, id, server, decision, value } = item;
    // A satisfied whole record also wins over any first-boot overlay. It still compares equal to
    // the server baseline, so the initial save pass sends nothing for it.
    if (decision.action === "replay" || server) {
        if (kind === "characters") {
            const characters = characterList();
            const index = characters.findIndex((character) => character.chaId === id);
            if (index >= 0 !== (server !== null)) throw new Error("Recovered character membership changed");
            if (decision.action === "replay" && decision.text === null) {
                if (!removeCharacters([id]).includes(id)) throw new Error("Recovered character could not be removed");
            } else {
                // The index is resolved and used in this task, with no asynchronous gap. Appending
                // fields avoids import transforms; chat recovery or initializeChats supplies its chats.
                writeCharacterFieldsAt(index < 0 ? characters.length : index, value as AnyClientCharacter);
            }
        } else {
            replaceRecord(kind as RecordKind, value);
        }
    }
    adoptRecoveredRecord(entry, decision.action === "replay" ? decision.unresolvedSent : undefined);
}

type RecordDraft = Extract<DraftEntry, { scope: "record" }>;
type ChatDraft = Extract<DraftEntry, { scope: "chat" }>;

function draftRecord(entry: Pick<RecordDraft, "target" | "layers">) {
    const address = recordAddress(entry.target);
    if (!address) throw new Error(language.recoveryDrafts.invalid);
    const { kind, id } = address;
    for (const layer of Object.values(entry.layers)) {
        if (
            !isJournalEligible({ scope: "record", kind, text: layer.value.text }) ||
            (layer.value.text === null && kind !== "characters")
        ) {
            throw new Error(language.recoveryDrafts.invalid);
        }
        if (layer.value.text !== null) checkedValue(kind, id, layer.value.text);
    }
    const intent = (entry.layers.latest ?? entry.layers.sent ?? entry.layers.refused)?.value;
    if (!intent || (intent.text === null && kind !== "characters")) {
        throw new Error(language.recoveryDrafts.invalid);
    }
    return {
        ...address,
        intent,
        sent: entry.layers.sent?.value,
        text: intent.text,
        value: intent.text === null ? undefined : checkedValue(kind, id, intent.text),
    };
}

/**
 * The saved copy a record draft's edit was made on: the held one at the same revision, else what the draft's
 * `before` leads back to. ABSENT when neither tells, as for a row of an older version.
 */
function draftBase(kind: string, id: string, intent: ReturnType<typeof draftRecord>["intent"]): unknown {
    const held = heldRecordSnapshot(kind, id);
    if (held && "baseRevision" in intent && intent.baseRevision === held.revision) return JSON.parse(held.text);
    if (typeof intent.before !== "string" || intent.text === null) return ABSENT;
    const draft: unknown = JSON.parse(intent.text);
    if (intent.before === "") return draft;
    try {
        const patch: CheckedRecordWritePatch = checkRecordWritePatch(JSON.parse(intent.before));
        return patch.type === "fields" ? applyFieldPatch(draft, patch) : applyItemPatch(draft, patch);
    } catch {
        return ABSENT;
    }
}

/** A record draft merged into the record as this tab holds it now (`mergeRecordDraft`), if there is one. */
function mergeDraft({ kind, id, intent, sent, text, value }: ReturnType<typeof draftRecord>) {
    const held = text === null ? undefined : currentRecordText(kind, id);
    if (held === undefined) return { data: value, overruled: [], current: undefined, maybeDeleted: [] };
    const current: unknown = JSON.parse(held);
    const base = draftBase(kind, id, intent);
    const saved = heldRecordSnapshot(kind, id);
    // The write before the draft's newest text may have landed: what it left is no other device's change.
    const lost =
        saved && typeof sent?.text === "string"
            ? lostWrite({ ...sent, text: sent.text }, { ...saved, data: JSON.parse(saved.text) })
            : undefined;
    if (kind === "characters" && isPlainObject(current)) {
        // The server keeps its own trash mark and version list, whatever a draft says.
        for (const record of [base, value, lost?.sent]) {
            if (!isPlainObject(record)) continue;
            for (const field of ["trashTime", "versions"]) {
                if (Object.hasOwn(current, field)) record[field] = current[field];
                else delete record[field];
            }
        }
    }
    const merged = mergeRecordDraft(kind, base, current, value, lost);
    // Without a base an entry the draft lacks can have been added since, so the merge keeps it.
    const kept = base === ABSENT ? itemsOf(merged.data).filter((item) => !itemOf(value, item?.id)) : [];
    return { ...merged, current, maybeDeleted: kept.map(({ name }) => name || language.unnamedCharacter) };
}

/**
 * Whether the server's record holds what a row changed (`holdsChange`): against the saved copy its edits were made
 * on, and what was sent before the newest text too. That text can set a value back, which the copy does not show.
 */
function recordHolds(entry: RecordEntry, server: ServerRecord): boolean {
    const { sent, latest, refused } = entry.layers;
    // Newer text does not tell what a refused one held.
    if (refused && (sent || latest)) return false;
    const { kind, id, intent, value } = draftRecord(entry);
    if (value === undefined || !server) return value === undefined && !server;
    const held: unknown = JSON.parse(server.text);
    if (kind === COLLECTION_KIND.statics && isPlainObject(value) && isPlainObject(held)) {
        // Every send raises a count, so that of a saved send is soon passed by those of other devices.
        for (const name of STATIC_COUNTS) if (Number(value[name]) <= Number(held[name])) value[name] = held[name];
    }
    const earlier = [draftBase(kind, id, intent)];
    if (sent && latest) earlier.push(sent.value.text === null ? ABSENT : JSON.parse(sent.value.text));
    return earlier.every((from) => holdsChange(from, value, held));
}

/** Language keys of card fields that are labelled under another name. */
const FIELD_LABEL_KEYS: Readonly<Record<string, string>> = {
    desc: "description",
    emotionImages: "emotionImage",
    globalLore: "loreBook",
    customscript: "regexScript",
    triggerscript: "triggerScript",
    depth_prompt: "depthPrompt",
};

/** The items of a list, or of a list that carries its selection. */
function itemsOf(record: unknown): { id?: string; name?: string }[] {
    const list = isPlainObject(record) ? record.items : record;
    return Array.isArray(list) ? list : [];
}

/** The item of such a list with `id`. */
const itemOf = (record: unknown, id?: string) => itemsOf(record).find((item) => item?.id === id);

/** A readable name of a list entry without an id of its own: a character, a module, a script, a shortcut. */
function entryName(entry: unknown): string {
    if (typeof entry === "string") {
        return findCharacter(entry)?.name || itemOf(settings.modules, entry)?.name || entry;
    }
    const { name, comment, action } = isPlainObject(entry) ? entry : {};
    return String(name || comment || action || language.unnamedCharacter);
}

/**
 * What applying a draft replaces although it changed there after the draft's edit: `units`, which
 * `applyRecoveryDraft` compares with right before it writes, and their `names` for the question before
 * it. A draft that cannot tell its edit from the rest names everything that differs. Reads a chat that is not held
 * as the server has it, and rejects when it cannot.
 */
export async function recoveryDraftReplacements(entry: DraftEntry): Promise<{ units: string[]; names: string[] }> {
    if (entry.scope === "order" && replacesNewerOrder(entry))
        return { units: [ORDER_UNIT], names: [language.recoveryDrafts.replacedOrder] };
    if (entry.scope === "chat") {
        const { ref, ops: drafted } = draftChat(entry);
        const retry = (await pageDraftJournal().readChatDraftRetry(entry.id))?.retry;
        const ops = retry?.ops ?? drafted;
        // A chat that Apply makes anew, or already did, has nothing to replace.
        if (ops.length > 0 && (retry || (chatEntry(ref) && !chatEntry({ chaId: ref.chaId, chatId: entry.id })))) {
            const owner = chatOwnerToken(ref.chaId);
            const release = pinChat(ref);
            try {
                await loadChatForApply(ref, () => waitForResourceFlush(flushResources()));
                assertCurrentChatForApply(ref, owner, entry.epoch);
                const replaced = chatReplacements(ref, ops);
                return { units: [...replaced.keys()], names: [...new Set(replaced.values())] };
            } finally {
                release();
            }
        }
    }
    if (entry.scope !== "record") return { units: [], names: [] };
    const draft = draftRecord(entry);
    const { data, overruled, current } = mergeDraft(draft);
    if (overruled.length === 0) return { units: [], names: [] };
    const isSection = Object.hasOwn(SECTION_FIELDS, draft.kind);
    // The settings pages know what their fields are called; without them the stored name has to do.
    const settingItems = isSection
        ? await import("../setting/searchIndex").then(
              (index) => index.getFullSettingsData(),
              () => [],
          )
        : [];
    const names = overruled.map((unit) => {
        if (unit === ORDER_UNIT) return language.recoveryDrafts.replacedOrder;
        if (unit.startsWith(ENTRY_UNIT)) return entryName(JSON.parse(unit.slice(ENTRY_UNIT.length)));
        const item = itemOf(draft.value, unit) ?? itemOf(current, unit);
        if (item) {
            const name = item.name || language.unnamedCharacter;
            return itemOf(data, unit) ? name : language.recoveryDrafts.replacedRemoved(name);
        }
        // The keys of any other record are the user's own, such as chat variables.
        if (!isSection && draft.kind !== "characters") return unit;
        const setting = settingItems.find((other) => other.bindKey === unit && getLabel(other));
        return (setting && getLabel(setting)) || languageText(FIELD_LABEL_KEYS[unit] ?? unit) || unit;
    });
    return { units: overruled, names: [...new Set(names)] };
}

/** What the ops of a draft replaced, for `mergeChatLists`. */
const draftBefores = new WeakMap<ChatOp, JournalBefore>();

/** A layer's exact ops with the befores stored beside them. */
const withBefores = (layer?: { value: { ops: ChatOp[]; befores?: JournalBefores } }): JournalChatOp[] =>
    (layer?.value.ops ?? []).map((op, index) => ({ op, before: layer?.value.befores?.[index] ?? undefined }));

/** A chat's ops of all layers, in the order they were made. */
const chatItems = ({ resend, refused, pending }: StoredLayers<"chat">): JournalChatOp[] => [
    ...withBefores(resend),
    ...withBefores(refused),
    ...(pending ? pending.value.ops : []),
];

/**
 * A pending createSnapshot already contains every queued edit; applying those queued operations
 * again would duplicate work.
 */
function draftChat(entry: ChatDraft) {
    const [chaId, chatId, extra] = entry.target.split("\u0000");
    if (!chaId || !chatId || extra !== undefined) throw new Error(language.recoveryDrafts.invalid);
    const items = chatItems(entry.layers);
    const ops = items.map((item) => item.op);
    for (const { op, before } of items) if (before) draftBefores.set(op, before);
    let snapshot = entry.layers.pending?.value.createSnapshot;
    let snapshotEnd = ops.length;
    if (!snapshot) {
        for (const [index, op] of ops.entries()) {
            if (op.op === "create" || op.op === "replace") {
                snapshot = op.chat;
                snapshotEnd = index + 1;
            }
        }
    }
    // A pending create snapshot already projects every edit in the live mirror.
    return { ref: { chaId, chatId }, ops, snapshot, tail: ops.slice(snapshotEnd) };
}

function draftOrder(entry: Extract<DraftEntry, { scope: "order" }>) {
    const ids = (entry.layers.latest ?? entry.layers.sent ?? entry.layers.refused)?.value.ids;
    if (!entry.target || entry.target.includes("\u0000") || !ids || !ids.every((id) => typeof id === "string")) {
        throw new Error(language.recoveryDrafts.invalid);
    }
    return ids;
}

/** The character's chats as an order draft puts them: without those that are gone, and with the ones it lacks behind. */
function orderAfter(entry: Extract<DraftEntry, { scope: "order" }>): string[] {
    const current = memberIds(entry.target);
    const listed = new Set(draftOrder(entry).filter((id) => current.includes(id)));
    return [...listed, ...current.filter((id) => !listed.has(id))];
}

/** Whether an order draft changes an order that was saved since its edit and is not its own earlier one. */
function replacesNewerOrder(entry: Extract<DraftEntry, { scope: "order" }>): boolean {
    const { latest, sent } = entry.layers;
    const base = (latest ?? sent)?.value.baseRevision;
    if (base && base === heldOrderRevision(entry.target)) return false;
    return ![sent?.value.ids, orderAfter(entry)].some((ids) => equal(ids, memberIds(entry.target)));
}

/** The character of a chat's or order's draft. One made offline can still be a draft itself, which has to go first. */
function draftOwner(chaId: string): { name: string; reason?: string } {
    const { missingCharacter, applyCharacterFirst } = language.recoveryDrafts;
    const character = findCharacter(chaId);
    if (character)
        return {
            name: character.name || language.unnamedCharacter,
            reason: isArchivedGroup(character) ? missingCharacter : undefined,
        };
    const draft = recoveryDrafts.entries
        .filter((entry) => entry.scope === "record" && entry.target === `characters\u0000${chaId}`)
        .map(recoveryDraftDetails)
        .find(({ canApply, deletion }) => canApply && !deletion);
    if (!draft) return { name: language.unnamedCharacter, reason: missingCharacter };
    return { name: draft.name, reason: applyCharacterFirst(draft.name) };
}

/**
 * Names drafts and reports Apply restrictions; this does not validate every chat operation.
 * Rows that draftRecord/draftChat/draftOrder cannot read, and ineligible records, cannot Apply.
 * An archived group cannot receive a draft. Chat/order drafts need a live parent, and name the draft that can bring it
 * back (`draftOwner`); a missing chat needs a snapshot unless a prior Apply destination exists. Non-delete
 * character-record intent can recreate an absent character.
 * Generation blocks character-record writes and edits of an existing source chat, not order
 * drafts or the flush-only destination retry. Other epochs and saved-but-not-removed drafts
 * cannot Apply. Reporting these restrictions leaves drafts available for Export and Discard.
 * `deletion` marks a draft that Apply turns into the hard delete of a character and its chats.
 */
export function recoveryDraftDetails(entry: DraftEntry): {
    name: string;
    canApply: boolean;
    blocked: boolean;
    deletion?: boolean;
    reason?: string;
} {
    if (entry.scope === "composer") {
        const { editor } = entry.value;
        if (editor !== undefined)
            return { name: editor, canApply: false, blocked: false, reason: language.recoveryDrafts.fromEditor };
        const [chaId, chatId] = entry.chatKey.split("\u0000");
        const ref = { chaId, chatId };
        const chat = chatEntry(ref);
        const character = findCharacter(chaId);
        const name = `${chat?.name || chatId} · ${character?.name || chaId}`;
        if (isArchivedGroup(character))
            return { name, canApply: false, blocked: false, reason: language.recoveryDrafts.missingCharacter };
        if (!chat) return { name, canApply: false, blocked: false, reason: language.recoveryDrafts.noSnapshot };
        if (composerDraftLanded(entry))
            return { name, canApply: false, blocked: false, reason: language.recoveryDrafts.unavailable };
        if (isValidCharacterTrashTime(character?.trashTime))
            return { name, canApply: false, blocked: false, reason: language.recoveryDrafts.characterTrashed };
        if (chat.trashedAt != null)
            return { name, canApply: false, blocked: false, reason: language.recoveryDrafts.chatTrashed };
        return { name, canApply: true, blocked: false };
    }
    const [recordKind] = entry.target.split("\u0000");
    const kindNames: Readonly<Record<string, string>> = language.refusedData.recordKinds;
    let name = Object.hasOwn(kindNames, recordKind) ? kindNames[recordKind] : recordKind;
    let reason: string | undefined;
    let deletion = false;
    try {
        if (entry.scope === "record") {
            const address = recordAddress(entry.target);
            if (address?.kind === "characters") {
                const intent = (entry.layers.latest ?? entry.layers.sent ?? entry.layers.refused)?.value;
                let draftName: unknown;
                try {
                    draftName = intent?.text ? JSON.parse(intent.text).name : undefined;
                } catch {
                    // A malformed text can still use the live character's name.
                }
                name =
                    (typeof draftName === "string" && draftName) ||
                    findCharacter(address.id)?.name ||
                    language.unnamedCharacter;
            }
            const { kind, id, text } = draftRecord(entry);
            if (kind === "characters") {
                deletion = text === null;
                if (isArchivedGroup(findCharacter(id))) reason = language.recoveryDrafts.missingCharacter;
                else if (isCharacterGenerating(id)) reason = language.chatGenerating;
            }
        } else if (entry.scope === "chat") {
            const { ref, snapshot } = draftChat(entry);
            const owner = draftOwner(ref.chaId);
            const destination = chatEntry({ chaId: ref.chaId, chatId: entry.id });
            const chat = destination ?? chatEntry(ref);
            name = `${chat?.name || snapshot?.name || language.unnamedCharacter} · ${owner.name}`;
            // Without its copy the chat stays gone, also once its character is back.
            if (owner.reason) reason = snapshot ? owner.reason : language.recoveryDrafts.missingCharacter;
            else if (!destination && !recoveryApplyAttempts.get(entry.id)?.confirm && chat?.trashedAt != null)
                reason = language.recoveryDrafts.chatTrashed;
            else if (!destination && chat && isChatGenerating(ref)) reason = language.chatGenerating;
            else if (!chat && !snapshot) reason = language.recoveryDrafts.noSnapshot;
        } else {
            const owner = draftOwner(entry.target);
            name = `${owner.name} · ${language.recoveryDrafts.chatOrder}`;
            draftOrder(entry);
            reason = owner.reason;
        }
    } catch {
        reason = language.recoveryDrafts.invalid;
    }
    reason = recoveryDrafts.appliedReason(entry.id) ?? reason;
    if (entry.epoch !== getResourceEpoch()) reason = language.recoveryDrafts.otherEpoch;
    return { name, canApply: reason === undefined, blocked: reason === language.chatGenerating, deletion, reason };
}

/**
 * Whether an edit of a reply's text was made on another of its rerolls than the one shown. One made before the reply
 * had any belongs to the first. A field patch names only the text it replaced: the reroll that holds this text tells,
 * or an earlier edit of the draft that is skipped too (`follows`). An older op that names nothing applies.
 */
function editsOtherReroll(op: ChatOp, row: DeepReadonly<Message>, follows: boolean): boolean {
    const rerolls = row.candidates ?? [];
    const shown = row.selected ?? 0;
    if (op.op === "patchMessage") {
        const replaced = (text: string) => textHash(text) === op.expectBaseHash;
        if (op.expectBaseHash === undefined || replaced(row.data)) return false;
        return follows || rerolls.some(({ data }, index) => index !== shown && replaced(data));
    }
    let made: string | null | undefined;
    if (op.op === "setText") made = op.expectCandidateId;
    else if (op.op === "setMessage") made = op.message.candidates?.[op.message.selected ?? 0]?.id ?? null;
    return made !== undefined && (made ?? rerolls[0]?.id ?? null) !== (rerolls[shown]?.id ?? null);
}

/**
 * Explicit Apply makes fresh by-id writes: append only absent messages and remove only present ids.
 * Returns skipped strings for reporting and narrowed ops for content that did not land, so the
 * caller can keep that content after saving. A conflicting whole-chat replacement is retained, and so is a
 * summary list that replaced another one than the chat holds now (`staleHypaV3Data`) or an edit of a reroll that is
 * not shown (`editsOtherReroll`, reported as `otherReroll`);
 * control/create/delete skips and removals of absent or rewritten messages are report-only, as are
 * appends whose exact content is already present. Memo pins target current cards and keep missing ids for review.
 * Whole lists are merged into the current ones by entry (`mergeChatLists`).
 * Metadata uses the recovery source, without plugin notices. The last meta naming hypaV3Data wins, including
 * an unset; only a final refused unsealed value is returned for the caller to preserve as a draft.
 * `draftOutcome` follows these rules for the question before Apply.
 */
function applyChatOps(
    ref: ChatRef,
    ops: ChatOp[],
): { skipped: string[]; skippedOps: ChatOp[]; refusedHypaV3Data: unknown; otherReroll?: true } {
    const skipped: string[] = [];
    const skippedOps: ChatOp[] = [];
    const otherRerolls = new Set<string>();
    let refusedHypaV3Data: unknown;
    const rows = findChat(ref)!.message;
    const present = new Map<string, DeepReadonly<Message>>();
    for (const row of rows) {
        if (row.chatId !== undefined && !present.has(row.chatId)) present.set(row.chatId, row);
    }
    for (const op of ops) {
        if (op.op === "begin") continue;
        if (op.op === "selectCandidate") {
            skipped.push(`${op.op}: ${op.messageId}`);
            continue;
        }
        if (op.op === "create" || op.op === "replace" || op.op === "delete") {
            skipped.push(op.op);
            if (op.op === "replace") skippedOps.push(op);
            continue;
        }
        if (op.op === "append") {
            const existing = op.messages.filter((message) => present.has(message.chatId!));
            if (existing.length > 0) skipped.push(`${op.op}: ${existing.map((message) => message.chatId).join(", ")}`);
            const messages = op.messages.filter((message) => !present.has(message.chatId!));
            // An exact copy already landed, including a retry after a lost save answer.
            const kept = new Set(
                existing.filter((message) => {
                    const normalized = copyJson(message);
                    dropInvalidTranslation(normalized);
                    return !equal(normalized, present.get(message.chatId!));
                }),
            );
            if (messages.length > 0) {
                if ("after" in op.anchor && !present.has(op.anchor.after)) {
                    skipped.push(`${op.op}: ${op.anchor.after}`);
                    for (const message of messages) kept.add(message);
                } else {
                    const length = rows.length;
                    const at =
                        "after" in op.anchor
                            ? messagePositionOf(ref, op.anchor.after) + 1
                            : "start" in op.anchor
                              ? 0
                              : length;
                    try {
                        appendMessage(ref, messages, { anchor: op.anchor });
                    } catch {
                        skipped.push(`${op.op}: ${messages.map((message) => message.chatId).join(", ")}`);
                        for (const message of messages) kept.add(message);
                    } finally {
                        // The writer splices normalized copies into the live array and can assign ids.
                        const end = at + rows.length - length;
                        for (let index = at; index < end; index++) {
                            const row = rows[index];
                            present.set(row.chatId!, row);
                        }
                    }
                }
            }
            if (kept.size > 0) skippedOps.push({ ...op, messages: op.messages.filter((message) => kept.has(message)) });
        } else if (op.op === "remove") {
            // A message whose text changed since the delete was made stays, and is reported like a missing one.
            const text = op.expectBaseHash ?? expectationOf(op, draftBefores.get(op)).expectBaseHash;
            const removable = (id: string) =>
                present.has(id) && (text === undefined || textHash(present.get(id)!.data) === text);
            const ids = op.ids.filter(removable);
            const missing = op.ids.filter((id) => !removable(id));
            if (missing.length > 0) skipped.push(`${op.op}: ${missing.join(", ")}`);
            if (ids.length > 0) {
                removeMessagesUnasked(ref, ids, op.retract ? { retract: true } : {});
                for (const id of ids) present.delete(id);
            }
        } else if (op.op === "patchLore") {
            if (!validRecoveryOp(op, ref.chatId)) throw new Error(language.recoveryDrafts.invalid);
            setChatMeta(ref, { [op.field]: patchedLore(op, findChat(ref)![op.field] ?? []) }, [], "recovery");
        } else if (op.op === "meta") {
            if (op.memoPins !== undefined) {
                if (!validRecoveryOp(op, ref.chatId)) throw new Error(language.recoveryDrafts.invalid);
                const memos = findChat(ref)!.memos ?? {};
                const pins = Object.entries(op.memoPins);
                const found = pins.filter(([id]) => Object.hasOwn(memos, id));
                const missing = pins.filter(([id]) => !Object.hasOwn(memos, id));
                if (found.length) mergeChatMeta(ref, "memos", {}, [], undefined, "recovery", Object.fromEntries(found));
                if (missing.length) {
                    skipped.push(`memoPins: ${missing.map(([id]) => id).join(", ")}`);
                    skippedOps.push({ op: "meta", memoPins: Object.fromEntries(missing) });
                }
                continue;
            }
            const lists = mergeChatLists(findChat(ref)!, op, draftBefores.get(op));
            if (lists.unclear.length > 0) skipped.push(`${op.op}: ${lists.unclear.join(", ")}`);
            const staleMemory = staleHypaV3Data(op, findChat(ref)!.hypaV3Data);
            if (staleMemory) {
                skipped.push(`${op.op}: hypaV3Data`);
                skippedOps.push(staleMemory);
                delete lists.set.hypaV3Data;
                lists.unset = lists.unset.filter((field) => field !== "hypaV3Data");
            }
            try {
                const refused = setChatMeta(ref, lists.set, lists.unset, "recovery");
                if (namesHypaV3Data(op)) refusedHypaV3Data = refused;
            } catch {
                // The metadata writer checks the whole set before applying it. Recover memory
                // independently if an unrelated field made that set fail.
                if (namesHypaV3Data(op) && !staleMemory) {
                    refusedHypaV3Data = setChatMeta(
                        ref,
                        Object.hasOwn(op.set ?? {}, "hypaV3Data") ? { hypaV3Data: op.set!.hypaV3Data } : {},
                        (op.unset ?? []).filter((key) => key === "hypaV3Data"),
                        "recovery",
                    );
                }
                const set = Object.fromEntries(Object.entries(op.set ?? {}).filter(([key]) => key !== "hypaV3Data"));
                const unset = (op.unset ?? []).filter((key) => key !== "hypaV3Data");
                if (Object.keys(set).length === 0 && unset.length === 0)
                    throw new Error(language.recoveryDrafts.invalid);
                skipped.push(`${op.op}: ${[...Object.keys(set), ...unset].join(", ")}`);
                skippedOps.push({ op: "meta", set, unset });
            }
            const fields = new Set([...Object.keys(op.merge ?? {}), ...Object.keys(op.mergeUnset ?? {})]);
            for (const field of fields)
                mergeChatMeta(
                    ref,
                    field,
                    op.merge?.[field] ?? {},
                    op.mergeUnset?.[field] ?? [],
                    op.ifOocUnanswered,
                    "recovery",
                );
            for (const field of Object.keys({ ...op.listAdd, ...op.listRemove }))
                patchChatList(ref, field, op.listAdd?.[field] ?? [], op.listRemove?.[field] ?? []);
        } else {
            const id = op.op === "setMessage" ? op.message.chatId : op.id;
            if (!id || !present.has(id)) {
                skipped.push(`${op.op}: ${id ?? ""}`);
                skippedOps.push(op);
                continue;
            }
            // Unsent work names what it replaced in its `before`, which a kept op goes without.
            const before = draftBefores.get(op);
            const edit: ChatOp = before ? Object.assign({ ...op }, expectationOf(op, before)) : op;
            if (editsOtherReroll(edit, present.get(id)!, otherRerolls.has(id))) {
                otherRerolls.add(id);
                skipped.push(`${op.op}: ${id}`);
                skippedOps.push(edit);
                continue;
            }
            try {
                switch (op.op) {
                    case "setText":
                        setMessageText(ref, id, op.text);
                        break;
                    case "setMessage": {
                        // Text, field and translation edits mutate the held row. A whole-row edit
                        // replaces it in the same slot, preserving the current translation.
                        const at = messagePositionOf(ref, id);
                        try {
                            replaceMessage(ref, op.message);
                        } finally {
                            if (at >= 0) present.set(id, rows[at]);
                        }
                        break;
                    }
                    case "patchMessage":
                        patchMessage(ref, id, op.set, op.unset);
                        break;
                    case "setTranslation":
                        if (!setMessageTranslation(ref, id, op.translation)) {
                            skipped.push(`${op.op}: ${id}`);
                            skippedOps.push(op);
                        }
                        break;
                }
            } catch {
                skipped.push(`${op.op}: ${id}`);
                skippedOps.push(op);
            }
        }
    }
    return { skipped, skippedOps, refusedHypaV3Data, ...(otherRerolls.size > 0 ? { otherReroll: true } : {}) };
}

/**
 * Pairs versions of a lore entry that share no id: a folder keeps its key, any other entry its name. Answers the
 * next of `items` that is a version of an entry. One without a name has none.
 */
function lorePairs<T>(items: (readonly [T, unknown])[]): (entry: unknown) => T | undefined {
    const title = (entry: unknown) => {
        if (!isPlainObject(entry)) return "";
        return entry.mode === "folder" ? `folder ${entry.key}` : entry.comment ? `entry ${entry.comment}` : "";
    };
    const waiting = new Map<string, T[]>();
    for (const [item, entry] of items) {
        const same = waiting.get(title(entry));
        if (same) same.push(item);
        else waiting.set(title(entry), [item]);
    }
    waiting.delete("");
    return (entry) => waiting.get(title(entry))?.shift();
}

/** The lorebook lists an entry only inside its folder, so one whose folder is not in `list` goes to the top level. */
function withoutLostFolders(lore: unknown[], list = lore): unknown[] {
    const folders = new Set(list.map((entry) => isPlainObject(entry) && entry.mode === "folder" && entry.key));
    return lore.map((entry) => {
        if (!isPlainObject(entry) || !entry.folder || folders.has(entry.folder)) return entry;
        const { folder: _lost, ...listed } = entry;
        return listed;
    });
}

/**
 * The entries of a whole list (`CHAT_LIST_FIELDS`), or of the names kept beside `bookmarks`, by id. A lore entry
 * without an id that changed since `base` keeps the key it has there, also when the change gave it an id.
 */
function chatListEntries(
    field: string,
    value: unknown,
    base?: Map<string, unknown> | null,
): Map<string, unknown> | null {
    const names = field === "bookmarkNames";
    if (!names && !Object.hasOwn(CHAT_LIST_FIELDS, field)) return null;
    if (value === undefined || value === null) return new Map();
    if (names) return isPlainObject(value) ? new Map(Object.entries(value)) : null;
    if (!Array.isArray(value)) return null;
    const entries = new Map<string, unknown>();
    for (const entry of value) {
        const id = CHAT_LIST_FIELDS[field](entry);
        // An entry without an id is told apart by its content, and equal ones by their number.
        let key = typeof id === "string" && id ? id : `\u0000${JSON.stringify(entry)}`;
        while (entries.has(key)) key += "\u0000";
        entries.set(key, entry);
    }
    if (!base) return entries;
    const earlierKey = lorePairs([...base].filter(([key]) => key.startsWith("\u0000") && !entries.has(key)));
    return new Map([...entries].map(([key, entry]) => [(!base.has(key) && earlierKey(entry)) || key, entry]));
}

/**
 * A draft holds a chat's lists whole, as they were at its edit. Applies only what that edit changed,
 * added, removed or reordered to the current list, so entries added since stay. Without the value before
 * the edit (a draft of an older version, or the rest of a partly saved Apply) nothing counts as removed;
 * `unclear` names the lists such an edit cleared, which stay as they are.
 */
function mergeChatLists(chat: DeepReadonly<Chat>, op: Extract<ChatOp, { op: "meta" }>, before?: JournalBefore) {
    const set: Record<string, unknown> = { ...op.set };
    const unset = new Set(op.unset);
    const unclear: string[] = [];
    const held = chat as unknown as Record<string, unknown>;
    const prior = before && "value" in before && isPlainObject(before.value) ? before.value : undefined;
    for (const field of [...Object.keys(set), ...unset]) {
        const base = chatListEntries(field, prior?.[field]);
        const draft = chatListEntries(field, set[field], base);
        const current = chatListEntries(field, held[field], base);
        // A list nobody else changed takes the draft's as it is.
        if (!draft || !current || !base || (prior && equal(prior[field], held[field]))) continue;
        if (!prior && unset.has(field)) {
            unset.delete(field);
            if (current.size > 0) unclear.push(field);
            continue;
        }
        const merged = new Map(current);
        for (const [id, entry] of base) {
            // An entry paired by its name alone stays when it was changed since.
            if (!draft.has(id) && (!id.startsWith("\u0000") || equal(current.get(id), entry))) merged.delete(id);
        }
        for (const [id, entry] of draft) if (!base.has(id) || !equal(base.get(id), entry)) merged.set(id, entry);
        const reordered = !equal(
            [...draft.keys()].filter((id) => base.has(id)),
            [...base.keys()].filter((id) => draft.has(id)),
        );
        const ids = new Set(!prior || reordered ? [...draft.keys(), ...merged.keys()] : merged.keys());
        const entries = [...ids].filter((id) => merged.has(id)).map((id) => [id, merged.get(id)] as const);
        unset.delete(field);
        set[field] = field === "bookmarkNames" ? Object.fromEntries(entries) : entries.map(([, entry]) => entry);
        if (field === "localLore") set[field] = withoutLostFolders(set[field] as unknown[]);
    }
    return { set, unset: [...unset], unclear };
}

/** A lore list with a recovered change applied: an entry the change does not know stays behind its neighbor. */
function patchedLore(op: Extract<ChatOp, { op: "patchLore" }>, entries: readonly unknown[]): unknown[] {
    const names = loreEntryNames(op.field, entries);
    // An entry without an id that both sides changed has a new name on each. The change's version replaces the other.
    const held = new Set(names);
    const known = new Set([...op.order, ...(op.remove ?? [])]);
    const otherVersion = lorePairs(
        names.flatMap((name, index) => (known.has(name) ? [] : [[index, entries[index]] as const])),
    );
    let gone = (op.remove ?? []).filter((name) => !held.has(name)).length;
    for (const [name, entry] of Object.entries(op.set ?? {})) {
        const index = gone > 0 && !held.has(name) ? otherVersion(entry) : undefined;
        if (index === undefined) continue;
        names[index] = name;
        gone -= 1;
    }
    const values = new Map([
        ...names.map((name, index) => [name, entries[index]] as const),
        ...Object.entries(op.set ?? {}),
    ]);
    const order = op.order.filter((name) => values.has(name));
    let at = 0;
    for (const name of names) {
        const index = order.indexOf(name);
        if (index >= 0) at = index + 1;
        else if (!op.remove?.includes(name)) order.splice(at++, 0, name);
    }
    const list = order.map((name) => values.get(name));
    return op.field === "localLore" ? withoutLostFolders(list) : list;
}

function namesHypaV3Data(op: Extract<ChatOp, { op: "meta" }>): boolean {
    return Object.hasOwn(op.set ?? {}, "hypaV3Data") || (op.unset ?? []).includes("hypaV3Data");
}

/**
 * The part of a recovered change that would put an older HypaV3 list over the one held now. Summaries have no ids to
 * merge the two by, so it stays in the draft. Over a projection nothing is written: the writer hands the list back.
 */
function staleHypaV3Data(op: Extract<ChatOp, { op: "meta" }>, held: unknown): Extract<ChatOp, { op: "meta" }> | null {
    const replaced = (op.expect ?? expectationOf(op, draftBefores.get(op)).expect)?.hypaV3Data;
    if (!namesHypaV3Data(op) || replaced === undefined || isSealedHypaV3Data(held)) return null;
    const { hypaV3Data } = op.set ?? {};
    // The chat can hold the draft's own list by now: another device or this person made the edit again.
    const now = heldHash(heldField("hypaV3Data", held));
    if (replaced === now || heldHash(heldField("hypaV3Data", hypaV3Data)) === now) return null;
    return {
        op: "meta",
        ...(hypaV3Data === undefined ? { unset: ["hypaV3Data"] } : { set: { hypaV3Data } }),
        expect: { hypaV3Data: replaced },
    };
}

/** What the question before Apply calls chat fields that the notice of refused changes has no title for. */
const replacedTitles: Record<string, () => string> = {
    translation: () => language.chatTranslation.title,
    scriptstate: () => language.var,
    GLGlobalVariables: () => language.var,
    bookmarkNames: () => language.bookmark,
    fmIndex: () => language.firstMessage,
    bindedPersona: () => language.chatBinding.fields.personaId,
    promptPresetId: () => language.chatBinding.fields.promptPresetId,
    modelPresetId: () => language.chatBinding.fields.modelPresetId,
    memoryMode: () => language.chatBinding.fields.memoryMode,
};

function replacedName(field: string, label?: string): string {
    const titles = Object.hasOwn(replacedTitles, field) ? replacedTitles : refusedTitles;
    const title = Object.hasOwn(titles, field) ? titles[field]() : language.chatChangesRefused.other;
    return label ? `${title}: ${label}` : title;
}

/** The entries of a lore list or a map, which are replaced one by one. Null for any other chat field. */
function chatFieldEntries(field: string, value: unknown): Map<string, unknown> | null {
    if (field === "localLore" || field === "loreOverrides") {
        const list = Array.isArray(value) ? value : [];
        return new Map(loreEntryNames(field, list).map((name, index) => [name, list[index]]));
    }
    return CHAT_META_MERGE_KEYS.includes(field) ? new Map(Object.entries(isPlainObject(value) ? value : {})) : null;
}

/** What tells such an entry from the others of its field. */
function chatEntryLabel(chaId: string, field: string, key: string, value: unknown): string | undefined {
    if (field === "localLore" || field === "loreOverrides") return loreLabel(chaId, field, value);
    if (field === "scriptstate" || field === "GLGlobalVariables") return key.replace(/^\$/, "");
    if (field === "bookmarkNames") return String(value);
    return field === "memos" && isPlainObject(value) ? firstWords(String(value.text)) : undefined;
}

/** The fields an op writes in `row`, undefined for one it removes. Null for a translation that Apply leaves out. */
function writtenFields(
    op: Extract<ChatOp, { op: "setText" | "setMessage" | "patchMessage" | "setTranslation" }>,
    row: DeepReadonly<Message>,
): Record<string, unknown> | null {
    const without = (names: string[]) => Object.fromEntries(names.map((name) => [name, undefined]));
    if (op.op === "setText") return { data: op.text };
    if (op.op === "patchMessage") return { ...without(op.unset ?? []), ...op.set };
    if (op.op === "setTranslation") {
        const fits = !op.translation || op.translation.sourceHash === translationSourceHash(row.data);
        return fits ? { translation: op.translation } : null;
    }
    // The stored translation stays, and the server counts the rerolls by itself.
    const { translation, candidatesRevision, ...written } = { ...without(Object.keys(row)), ...op.message };
    return written;
}

/**
 * A copy of `chat` with `ops` as `applyChatOps` applies them, without what that skips. `own` has the hashes of a
 * draft's own values by unit, those its ops replaced and those they write. An op that does not tell what it replaced
 * counts as made on nothing. `orders` has a lore list's entries in the orders the draft knows.
 */
function draftOutcome(chat: DeepReadonly<Chat>, ops: ChatOp[]) {
    const { message, ...held } = chat;
    const fields: Record<string, unknown> = { ...held };
    const rows = new Map(message.map((row) => [row.chatId!, row]));
    const otherRerolls = new Set<string>();
    const orders: Record<string, string[][]> = { localLore: [], loreOverrides: [] };
    const own = new Map<string, Set<string>>();
    const note = (unit: string, replaced: string | undefined, written: unknown) =>
        own.set(unit, (own.get(unit) ?? new Set()).add(replaced ?? heldHash(undefined)).add(heldHash(written)));
    for (const op of ops) {
        const before = draftBefores.get(op);
        // A text or translation is its own `before`, any other op has one by field.
        const prior = (before && "value" in before ? before.value : undefined) as Record<string, unknown> | undefined;
        const edit = before ? ({ ...op, ...expectationOf(op, before) } as ChatOp) : op;
        switch (edit.op) {
            case "append":
                // A new message replaces nothing, whether Apply finds its place or not.
                for (const row of edit.messages) {
                    for (const [field, value] of Object.entries(row))
                        note(`message\0${row.chatId}\0${field}`, undefined, value);
                    if (!rows.has(row.chatId!)) rows.set(row.chatId!, row);
                }
                break;
            case "remove":
                for (const id of edit.ids) {
                    const text = edit.expectBaseHash;
                    if (!rows.has(id) || (text !== undefined && textHash(rows.get(id)!.data) !== text)) continue;
                    note(`message\0${id}\0data`, text, undefined);
                    rows.delete(id);
                }
                break;
            case "setText":
            case "setMessage":
            case "patchMessage":
            case "setTranslation": {
                const id = edit.op === "setMessage" ? edit.message.chatId! : edit.id;
                const row = rows.get(id);
                const written = row && writtenFields(edit, row);
                if (!written) break;
                for (const [field, value] of Object.entries(written)) {
                    const whole = edit.op === "setText" || edit.op === "setTranslation";
                    let replaced = before && heldHash(whole ? prior : prior?.[field]);
                    // What the person saw while editing counts, which can be older than what the edit replaced.
                    if (field === "data" && "expectBaseHash" in edit) replaced = edit.expectBaseHash ?? replaced;
                    if (edit.op === "setTranslation" && edit.expectTranslation !== undefined)
                        replaced = heldHash(edit.expectTranslation);
                    note(`message\0${id}\0${field}`, replaced, value);
                }
                if (editsOtherReroll(edit, row, otherRerolls.has(id))) otherRerolls.add(id);
                else rows.set(id, { ...row, ...written } as Message);
                break;
            }
            case "patchLore":
                if (!validRecoveryOp(edit, chat.id!)) throw new Error(language.recoveryDrafts.invalid);
                for (const name of [...Object.keys(edit.set ?? {}), ...(edit.remove ?? [])])
                    note(`${edit.field}\0${name}`, edit.expect?.[name], edit.set?.[name]);
                orders[edit.field].push(edit.order);
                fields[edit.field] = patchedLore(edit, (fields[edit.field] ?? []) as unknown[]);
                break;
            case "meta": {
                // The server takes an answer only for an open question, so it replaces none.
                if (edit.ifOocUnanswered !== undefined) break;
                const lists = mergeChatLists(fields as unknown as Chat, edit, before);
                const staleMemory = staleHypaV3Data(edit, fields.hypaV3Data);
                for (const field of [...Object.keys(lists.set), ...lists.unset]) {
                    // A list of ids has one or not, so nothing in it can be newer either.
                    if (CHAT_META_LIST_KEYS.includes(field) || (field === "hypaV3Data" && staleMemory)) continue;
                    const [was, written] = [prior?.[field], edit.set?.[field]].map((value) => heldField(field, value));
                    note(field, prior ? heldHash(was) : edit.expect?.[field], written);
                    const [earlier, later] = [was, written].map((value) => chatFieldEntries(field, value));
                    for (const key of new Set([...(earlier?.keys() ?? []), ...(later?.keys() ?? [])]))
                        note(`${field}\0${key}`, prior && heldHash(earlier!.get(key)), later!.get(key));
                    if (prior && earlier) orders[field]?.push([...earlier.keys()]);
                    fields[field] = lists.set[field];
                }
                for (const field of Object.keys({ ...edit.merge, ...edit.mergeUnset })) {
                    const added = edit.merge?.[field] ?? {};
                    const earlier = chatFieldEntries(field, prior?.[field])!;
                    const map = chatFieldEntries(field, fields[field])!;
                    for (const key of new Set([...(edit.mergeUnset?.[field] ?? []), ...Object.keys(added)])) {
                        const told = field === "memos" ? edit.expectMemos?.[key] : undefined;
                        note(`${field}\0${key}`, prior ? heldHash(earlier.get(key)) : told, added[key]);
                        map.set(key, added[key]);
                    }
                    fields[field] = Object.fromEntries(map);
                }
            }
        }
    }
    return { fields, rows, own, orders };
}

/**
 * What applying `ops` replaces in the chat held now although it was changed there since the edits, by unit, with its
 * name for the question before it: a value that changes and is not the draft's own (`draftOutcome`).
 */
function chatReplacements(ref: ChatRef, ops: ChatOp[]): Map<string, string> {
    const chat = findChat(ref)!;
    const { fields, rows, own, orders } = draftOutcome(chat, ops);
    const { replacedOrder, replacedRemoved } = language.recoveryDrafts;
    const found = new Map<string, string>();
    const isNewer = (unit: string, now: unknown, next: unknown) => {
        const value = heldHash(now);
        return value !== heldHash(next) && !(own.get(unit)?.has(value) ?? value === heldHash(undefined));
    };
    for (const [field, result] of Object.entries(fields)) {
        const current = (chat as unknown as Record<string, unknown>)[field];
        if (result === current) continue;
        const [now, next] = [current, result].map((value) => heldField(field, value));
        const [entries, left] = [now, next].map((value) => chatFieldEntries(field, value));
        if (!entries || !left) {
            // A list without summaries, or the server's own copy of its records, is nothing to lose.
            const empty = field === "hypaV3Data" && (isSealedHypaV3Data(now) || !hypaV3DataHoldsSummaries(now));
            if (!empty && isNewer(field, now, next)) found.set(field, replacedName(field));
            continue;
        }
        if (own.get(field)?.has(heldHash(now))) continue;
        const added = [...left].flatMap(([key, entry]) => (entries.has(key) ? [] : [[entry, entry] as const]));
        // Without an id a lore entry goes by its content, so its other version has another key.
        const otherVersion = lorePairs(added);
        for (const key of new Set([...entries.keys(), ...left.keys()])) {
            const [entry, after] = [entries.get(key), left.get(key)];
            if (!isNewer(`${field}\0${key}`, entry, after)) continue;
            // One whose folder goes only moves to the top level.
            const [moved] = field === "localLore" ? withoutLostFolders([entry], next as unknown[]) : [];
            if (moved && [...left.values()].some((other) => equal(other, moved))) continue;
            const label = chatEntryLabel(ref.chaId, field, key, entry ?? after);
            const name = replacedName(field, label);
            const stays = !label || after !== undefined || otherVersion(entry) !== undefined;
            found.set(`${field}\0${key}`, stays ? name : replacedRemoved(name));
        }
        const common = [...entries.keys()].filter((key) => left.has(key));
        const inOrder = (keys: string[]) =>
            equal(
                keys.filter((key) => common.includes(key)),
                common.filter((key) => keys.includes(key)),
            );
        if (orders[field] && !inOrder([...left.keys()]) && !orders[field].some(inOrder))
            found.set(`${field}${ORDER_UNIT}`, replacedName(field, replacedOrder));
    }
    for (const row of chat.message) {
        const [now, next] = [row, rows.get(row.chatId!)] as (Record<string, unknown> | undefined)[];
        if (next === now) continue;
        for (const field of next ? Object.keys({ ...now, ...next }) : ["data"]) {
            const unit = `message\0${row.chatId}\0${field}`;
            if (!isNewer(unit, now![field], next?.[field])) continue;
            const name = replacedName(field === "data" || field === "translation" ? field : "", firstWords(row.data));
            found.set(unit, next ? name : replacedRemoved(name));
        }
    }
    return found;
}

function finalHypaV3Data(ops: ChatOp[]): unknown {
    const op = ops.findLast((op) => op.op === "meta" && namesHypaV3Data(op));
    return op?.op === "meta" ? op.set?.hypaV3Data : undefined;
}

/**
 * Every distinct real summary value a replay may lose to the server's projection guard, in write
 * order. This is a scratch walk: ops, snapshots and retry identity are never changed. Each write
 * uses its resulting mode and the summary ownership before it; accepted writes and removals update
 * that ownership for later ops. Only a loaded Structured chat with neither a seal nor real
 * summaries proves no projection exists. Real summaries prove ownership, not absence of dormant
 * records after those summaries are removed.
 */
export function replayedHypaV3Data(
    ops: readonly ChatOp[],
    context: {
        held?: DeepReadonly<Chat>;
        entry?: ChatMemoryInput;
    } = {},
): unknown[] {
    const { held, entry } = context;
    const realSummaries = (value: unknown) => !isSealedHypaV3Data(value) && hypaV3DataHoldsSummaries(value);
    let mode: unknown = (held ?? entry)?.memoryMode;
    let ownsSummaries = realSummaries(held?.hypaV3Data);
    let noProjection =
        held !== undefined &&
        !ownsSummaries &&
        !isSealedHypaV3Data(held.hypaV3Data) &&
        chatMemoryAlgorithm(held) === STRUCTURED_MEMORY_ALGORITHM;
    const values: unknown[] = [];
    for (const op of ops) {
        if (op.op === "create") {
            // A new chat has no pre-existing records. Its summaries and subsequent writes are safe.
            mode = op.chat.memoryMode;
            noProjection = true;
            ownsSummaries = realSummaries(op.chat.hypaV3Data);
            continue;
        }
        if (op.op !== "meta" && op.op !== "replace") continue;
        if (op.op === "replace") mode = op.chat.memoryMode;
        else if (Object.hasOwn(op.set ?? {}, "memoryMode")) mode = op.set!.memoryMode;
        else if (op.unset?.includes("memoryMode")) mode = undefined;

        const incoming = op.op === "replace" ? op.chat.hypaV3Data : op.set?.hypaV3Data;
        const hasSet =
            (op.op === "replace" ? Object.hasOwn(op.chat, "hypaV3Data") : Object.hasOwn(op.set ?? {}, "hypaV3Data")) &&
            !isSealedHypaV3Data(incoming);
        const structured = chatMemoryAlgorithm({ memoryMode: mode }) === STRUCTURED_MEMORY_ALGORITHM;
        const refused = hasSet && structured && !ownsSummaries && !noProjection;
        if (refused && realSummaries(incoming) && !values.some((value) => equal(value, incoming)))
            values.push(incoming);

        // A refused meta set leaves its old field; a replacement omits the refused field entirely.
        // Sealed sets are stripped before server application, while unsets still remove ownership.
        if (op.op === "replace" || op.unset?.includes("hypaV3Data")) ownsSummaries = false;
        if (hasSet && !refused) ownsSummaries = realSummaries(incoming);
    }
    return values;
}

function onlyHypaV3Data(ops: ChatOp[]): boolean {
    return ops.every(
        (op) =>
            op.op === "begin" ||
            (op.op === "meta" &&
                [...Object.keys(op.set ?? {}), ...(op.unset ?? [])].every((key) => key === "hypaV3Data") &&
                Object.keys(op.merge ?? {}).length === 0 &&
                Object.keys(op.mergeUnset ?? {}).length === 0 &&
                !op.listAdd &&
                !op.listRemove),
    );
}

/**
 * Keeps refused memory before flushing, with the times of `entry`. Durable drafts make retries
 * idempotent even after reload; the source itself cannot stand in for a draft that outlives removal.
 * A recreated destination retry files missing tail memory too: an earlier filing may have failed
 * while the create went on to save. It does not replay the tail over later edits.
 */
async function keepRecoveryMemory(
    entry: Pick<ChatDraft, "id" | "epoch" | "createdAt" | "changedAt">,
    ref: ChatRef,
    hypaV3Data: unknown,
    retry = false,
    journal = pageDraftJournal(),
    { existingDrafts, refresh = true }: { existingDrafts?: DraftEntry[]; refresh?: boolean } = {},
): Promise<boolean> {
    const target = `${ref.chaId}\u0000${ref.chatId}`;
    const text = JSON.stringify(hypaV3Data);
    const existing = (existingDrafts ?? (await journal.listDrafts())).some((draft) => {
        if (draft.id === entry.id || draft.scope !== "chat" || draft.epoch !== entry.epoch || draft.target !== target) {
            return false;
        }
        const value = finalHypaV3Data(draftChat(draft).ops);
        return value !== undefined && sameJson(JSON.stringify(value), text);
    });
    if (!existing) {
        const held = findChat(ref)?.hypaV3Data;
        if (retry && held !== undefined && sameJson(JSON.stringify(held), text)) return false;
        const pending: ChatLayerValues["pending"] = {
            ops: [{ op: { op: "meta", set: { hypaV3Data } } }],
            baseRevision: heldChatRevision(ref) ?? null,
            groupId: uuidv4(),
        };
        const id = await journal.putDraft({
            scope: "chat",
            epoch: entry.epoch,
            target,
            createdAt: entry.createdAt,
            changedAt: entry.changedAt,
            layers: { pending },
        });
        if (id === null) throw new Error(language.recoveryDrafts.memoryDraftFailed);
        // This row is only used for deduplication. The final read supplies the stored row and size.
        existingDrafts?.push({
            format: JOURNAL_FORMAT,
            type: "draft",
            scope: "chat",
            id,
            epoch: entry.epoch,
            target,
            createdAt: entry.createdAt,
            layers: { pending: { version: 0, value: pending } },
            size: 0,
        });
    }
    if (refresh) await recoveryDrafts.refresh();
    return true;
}

/** A loaded mirror can still contain an optimistic edit that a previous Apply lost. */
async function loadChatForApply(ref: ChatRef, flush: () => Promise<unknown>) {
    if (!(await ensureChatLoaded(ref))) throw new Error(language.recoveryDrafts.unavailable);
    if (!isChatBehind(ref)) return;
    // A recovered resend must settle before the idle read can replace its optimistic copy.
    if (chatHydrationHold(ref) === "saving") await flush();
    await refreshStaleChat(ref);
}

function assertCurrentChatForApply(ref: ChatRef, owner: string, epoch: string) {
    if (isArchivedGroup(findCharacter(ref.chaId))) throw new Error(language.recoveryDrafts.missingCharacter);
    if (chatOwnerToken(ref.chaId) !== owner || !findChat(ref) || isChatKnownAbsent(ref)) {
        throw new Error(language.recoveryDrafts.unavailable);
    }
    assertSaveAdmission();
    if (epoch !== getResourceEpoch()) throw new Error(language.recoveryDrafts.otherEpoch);
    if (isChatGenerating(ref)) throw new Error(language.chatGenerating);
    if (isChatBehind(ref)) throw new Error(language.recoveryDrafts.notSaved);
}

type ApplyResult = {
    skipped: string[];
    memoryKept?: "filed" | "kept";
    kept?: true;
    /** Something skipped was made on another reroll of its reply: Apply can place it once that one is shown. */
    otherReroll?: true;
    superseded?: true;
    applied?: false;
    /** Entries that a record draft lacks without telling whether they were deleted. They stay. */
    maybeDeleted?: string[];
};
export type RecoveryApplyAttempt = {
    expiresAt: number;
    running?: Promise<ApplyResult>;
    confirm?: () => Promise<ApplyResult>;
    retry?: ChatDraftRetry;
    content?: ReturnType<typeof watchRecoverySave>;
};

/**
 * Applies confirmed intent through the normal writers, retaining the draft until saving succeeds.
 * `confirmed` are the `units` of `recoveryDraftReplacements` the user was asked about: a draft that would
 * replace another newer change writes nothing and answers `superseded`.
 * Admission and expiry are checked before opening a mutation scope. Record priority is latest,
 * sent, refused; chat order is resend, refused, pending. Existing chats are loaded and pinned, then
 * admission, epoch, owner lifetime and generation are checked again before fresh by-id writes.
 * A missing chat is created under the draft id, stable across retries and reloads; an existing
 * destination under that id preserves any unapplied tail memory, then only flushes and removes the
 * draft. Refused unsealed memory is filed separately before flushing, deduplicated by target/value
 * and retaining the source's expiry. A memory-only refusal keeps the source without flushing;
 * failed filing also keeps it. The result reports whether memory was filed or the source kept.
 * src/ts/storage/resourceSync.svelte.ts
 * flushResources must confirm the scope without relevant discarded/refused keys before deletion.
 * Skipped content is filed as ops alone, under the applied chat's ref and with the source's epoch
 * and expiry, before removing the source. If filing or deletion fails after saving,
 * src/ts/storage/recoveryDrafts.svelte.ts marks Apply off for this page: appliedNotFiled names the items
 * only the source still holds, and appliedNotRemoved advises discarding it. After reload the durable
 * draft is available again.
 */
export async function applyRecoveryDraft(entry: DraftEntry, confirmed: readonly string[] = []): Promise<ApplyResult> {
    assertSaveAdmission();
    const details = recoveryDraftDetails(entry);
    if (!details.canApply) throw new Error(details.reason);
    if (entry.createdAt + JOURNAL_ENTRY_TTL_MS <= Date.now()) throw new Error(language.recoveryDrafts.expired);
    if (entry.scope === "composer") {
        const { hasEmptyBox, restoreComposerDraft } = await import("../process/composerDrafts.svelte");
        if (!(await restoreComposerDraft(entry))) {
            const { needsEmptyBox, unavailable } = language.recoveryDrafts;
            const boxMissing = recoveryDraftDetails(entry).canApply && !hasEmptyBox(entry.chatKey);
            throw new Error(boxMissing ? needsEmptyBox : unavailable);
        }
        await recoveryDrafts.refresh();
        return { skipped: [] };
    }
    const attempt: RecoveryApplyAttempt = recoveryApplyAttempts.get(entry.id) ?? {
        expiresAt: entry.createdAt + JOURNAL_ENTRY_TTL_MS,
    };
    if (attempt.running) return attempt.running;
    recoveryApplyAttempts.set(entry.id, attempt);
    try {
        attempt.running = attempt.confirm ? attempt.confirm() : writeRecoveryDraft(entry, attempt, confirmed);
        return await attempt.running;
    } finally {
        delete attempt.running;
        if (!attempt.confirm && !attempt.retry) forgetRecoveryAttempt(entry.id);
    }
}

async function writeRecoveryDraft(
    entry: Exclude<DraftEntry, { scope: "composer" }>,
    attempt: RecoveryApplyAttempt,
    confirmed: readonly string[],
): Promise<ApplyResult> {
    const progress = entry.scope === "chat" ? await pageDraftJournal().readChatDraftRetry(entry.id) : null;
    if (entry.scope === "chat") {
        if (!progress) throw new Error(language.recoveryDrafts.unavailable);
        assertSaveAdmission();
        const details = recoveryDraftDetails(entry);
        if (!details.canApply) throw new Error(details.reason);
    }
    const scope = beginMutationScope();
    const flush = () => waitForResourceFlush(flushResources({ scope }));
    const keys = new Set<string>();
    const changedMembership = new Set<string>();
    const writes: RecoveryChatWrite[] = [];
    const retry = progress?.retry;
    let skipped: string[] = [];
    let skippedOps: ChatOp[] = [];
    let otherReroll: true | undefined;
    let maybeDeleted: string[] = [];
    let appliedChatRef: ChatRef | undefined;
    let memoryKept = retry?.memoryKept;
    let release: (() => void) | undefined;
    // Something else changed since the question: nothing is written before it was named.
    const unasked = (units: string[]) => units.some((unit) => !confirmed.includes(unit));
    try {
        if (entry.scope === "record") {
            const draft = draftRecord(entry);
            const { kind, id, text } = draft;
            const merged = mergeDraft(draft);
            const { data, overruled } = merged;
            maybeDeleted = merged.maybeDeleted;
            if (unasked(overruled)) return { skipped: [], superseded: true };
            keys.add(`${kind}/${id}`);
            if (kind === "characters") {
                if (isCharacterGenerating(id)) throw new Error(language.chatGenerating);
                if (text === null) {
                    changedMembership.add(id);
                    keys.add(`characterOrder/${SINGLETON_RESOURCE_ID}`);
                    if (!removeCharacters([id]).includes(id)) throw new Error(language.recoveryDrafts.missingCharacter);
                } else if (findCharacter(id)) {
                    if (!replaceCharacterFields(data)) throw new Error(language.recoveryDrafts.missingCharacter);
                } else {
                    addCharacter(data);
                    changedMembership.add(id);
                    keys.add(`characterOrder/${SINGLETON_RESOURCE_ID}`);
                }
            } else replaceRecord(kind as RecordKind, data);
            // The sidebar shows only what the order lists, and the draft does not know characters added since.
            if (kind === COLLECTION_KIND.characterOrder) checkCharOrder();
            reconcileSelection();
            void changeLanguage(settings.ui.language);
            if (kind === SECTION_KIND.ui) applyDisplaySettings();
            attempt.content = watchRecoverySave({ kind, id });
        } else if (entry.scope === "order") {
            const ids = orderAfter(entry);
            if (replacesNewerOrder(entry) && unasked([ORDER_UNIT])) return { skipped: [], superseded: true };
            keys.add(`chats/${entry.target}`);
            reorderChats(entry.target, ids);
            attempt.content = watchRecoverySave({ characterId: entry.target, ids });
        } else {
            const source = draftChat(entry);
            const { ref, snapshot, tail } = source;
            const ops = retry?.ops ?? source.ops;
            const destination = { chaId: ref.chaId, chatId: entry.id };
            let appliedRef = ref;
            let refusedHypaV3Data: unknown;
            keys.add(`chats/${ref.chaId}`);
            if (!retry && chatEntry(destination)) {
                // A previous Apply queued the complete create; its lost answer only needs a flush.
                keys.add(`chats/${destination.chaId}/${destination.chatId}`);
                const memory = finalHypaV3Data(tail);
                const checkMemory = memory !== undefined && !isSealedHypaV3Data(memory);
                if (checkMemory || isChatBehind(destination) || isChatKnownAbsent(destination)) {
                    const owner = chatOwnerToken(destination.chaId);
                    release = pinChat(destination);
                    await loadChatForApply(destination, flush);
                    assertCurrentChatForApply(destination, owner, entry.epoch);
                    if (checkMemory && (await keepRecoveryMemory(entry, destination, memory, true)))
                        memoryKept = "filed";
                }
            } else if (!retry && !chatEntry(ref)) {
                if (!snapshot) throw new Error(language.recoveryDrafts.noSnapshot);
                const chat = createChat(ref.chaId, { ...snapshot, id: entry.id });
                keys.add(`chats/${ref.chaId}/${chat.id}`);
                appliedRef = { chaId: ref.chaId, chatId: chat.id };
                ({ skipped, skippedOps, refusedHypaV3Data, otherReroll } = applyChatOps(appliedRef, tail));
            } else {
                // A copy whose edits no operation names is all there is of them.
                if (!retry && snapshot && ops.length === 0) return { skipped: ["create"], kept: true, applied: false };
                const owner = chatOwnerToken(ref.chaId);
                release = pinChat(ref);
                await loadChatForApply(ref, flush);
                assertCurrentChatForApply(ref, owner, entry.epoch);
                // Fresh writes require restoration; an earlier destination's confirmation still only flushes.
                if (chatEntry(ref)?.trashedAt != null) throw new Error(language.recoveryDrafts.chatTrashed);
                if (unasked([...chatReplacements(ref, ops).keys()])) return { skipped: [], superseded: true };
                keys.add(`chats/${ref.chaId}/${ref.chatId}`);
                ({ skipped, skippedOps, refusedHypaV3Data, otherReroll } = captureRecoveryChatWrites(ref, writes, () =>
                    applyChatOps(ref, ops),
                ));
                if (retry) {
                    skipped = retry.skipped.concat(skipped);
                    skippedOps = retry.skippedOps.concat(skippedOps);
                }
                // Keep the source when there is no write for a whole-chat conflict, missing memos, an older
                // summary list or an edit of another reroll.
                if (
                    writes.length === 0 &&
                    (otherReroll ||
                        skippedOps.some(
                            (op) => op.op === "replace" || (op.op === "meta" && (op.memoPins || namesHypaV3Data(op))),
                        ))
                )
                    return { skipped, kept: true, otherReroll, applied: false };
                if (refusedHypaV3Data !== undefined && !snapshot && onlyHypaV3Data(ops)) {
                    return { skipped, memoryKept: "kept" };
                }
            }
            if (refusedHypaV3Data !== undefined) {
                await keepRecoveryMemory(entry, appliedRef, refusedHypaV3Data);
                memoryKept = "filed";
            }
            appliedChatRef = appliedRef;
        }
        // Keep the answer past the UI deadline. If the first flush is still backing off, another
        // cycle may already have saved its writes, so Apply can check the same scope again.
        let receipt: Awaited<ReturnType<typeof flushResources>> | undefined;
        const affected = (key: string) => {
            const normalized = key.replaceAll("\u0000", "/");
            return (
                keys.has(normalized) ||
                [...changedMembership].some(
                    (id) => normalized === `chats/${id}` || normalized.startsWith(`chats/${id}/`),
                )
            );
        };
        let retryVersion = progress?.version ?? 0;
        let partial: ChatDraftRetry | undefined;
        let retryWrite: Promise<boolean> | undefined;
        let contentSaved: Promise<boolean> | undefined;
        const remainingWork = (): ChatDraftRetry => {
            const ignored = writes.flatMap(({ ignoredTranslation, missingTarget }) =>
                ignoredTranslation ? [ignoredTranslation] : missingTarget ? [missingTarget] : [],
            );
            return {
                ops: writes.flatMap(({ remaining }) => (remaining ? [remaining] : [])),
                skipped: skipped.concat(
                    ignored.map((op) => `${op.op}: ${op.op === "setMessage" ? op.message.chatId : op.id}`),
                ),
                skippedOps: skippedOps.concat(ignored),
                memoryKept,
            };
        };
        const persist = (next: ChatDraftRetry) => {
            partial = next;
            const write = async () => {
                if (!(await pageDraftJournal().saveChatDraftRetry(entry.id, retryVersion, next))) return false;
                retryVersion++;
                return true;
            };
            retryWrite = retryWrite ? retryWrite.then(write) : write();
        };
        // Another key can hold the flush open after this group answered. Store each narrowed
        // remainder at acknowledgement, including subsequent groups from a split Apply.
        const onAnswer = () => {
            if (writes.some((write) => write.remaining === undefined)) return;
            if (
                partial ||
                retry ||
                writes.some(
                    (write) => write.answered && (write.remaining || write.ignoredTranslation || write.missingTarget),
                )
            )
                persist(remainingWork());
        };
        for (const write of writes) write.onAnswer = onAnswer;
        if (writes.some((write) => write.answered)) onAnswer();
        const recordAnswer = async (answer: Awaited<ReturnType<typeof flushResources>>) => {
            if (!receipt) {
                receipt = answer;
                if (
                    !partial &&
                    (answer.discarded.some(affected) || answer.refused.some(affected)) &&
                    writes.some((write) => write.answered) &&
                    !writes.some((write) => write.remaining === undefined)
                )
                    persist(remainingWork());
            }
            if (attempt.content) {
                contentSaved ??= attempt.content.saved();
                try {
                    await contentSaved;
                } catch (error) {
                    contentSaved = undefined;
                    throw error;
                }
            }
            if (partial) {
                if (!retryWrite) persist(partial);
                if (!(await retryWrite)) {
                    retryWrite = undefined;
                    throw new Error(language.recoveryDrafts.progressFailed);
                }
                attempt.retry = partial;
            }
            return receipt;
        };
        attempt.confirm = async () => {
            const result = await waitForResourceFlush(
                (receipt ? Promise.resolve(receipt) : flushResources({ scope })).then(recordAnswer),
            );
            if (result.discarded.some(affected) || result.refused.some(affected)) {
                if (writes.some((write) => write.remaining === undefined))
                    throw new Error(language.recoveryDrafts.notSaved);
                delete attempt.confirm;
                throw new Error(language.recoveryDrafts.notSaved);
            }
            if (contentSaved && !(await contentSaved)) {
                delete attempt.confirm;
                return { skipped: [], superseded: true };
            }
            if (partial) ({ skipped, skippedOps } = partial);
            let reason: string = language.recoveryDrafts.appliedNotRemoved;
            try {
                if (skippedOps.length > 0 && appliedChatRef) {
                    // Until they are filed, the source holds the only copy of these items.
                    reason = language.recoveryDrafts.appliedNotFiled(skipped.join("\n"));
                    const id = await pageDraftJournal().putDraft({
                        scope: "chat",
                        epoch: entry.epoch,
                        createdAt: entry.createdAt,
                        changedAt: entry.changedAt,
                        target: `${appliedChatRef.chaId}\u0000${appliedChatRef.chatId}`,
                        layers: {
                            pending: {
                                ops: skippedOps.map((op) => ({ op })),
                                baseRevision: heldChatRevision(appliedChatRef) ?? null,
                                groupId: uuidv4(),
                            },
                        },
                    });
                    if (id === null) throw new Error(reason);
                    reason = language.recoveryDrafts.appliedNotRemoved;
                }
                await recoveryDrafts.remove(entry.id);
            } catch {
                // The changes are saved; applying the kept draft again would repeat them.
                recoveryDrafts.markApplied(entry.id, reason);
                forgetRecoveryAttempt(entry.id);
                // Filed items are a new entry beside the kept one. A failed read must not hide the reason.
                await recoveryDrafts.refresh().catch(() => {});
                throw new Error(reason);
            }
            if (skippedOps.length > 0) await recoveryDrafts.refresh();
            return {
                skipped,
                ...(memoryKept ? { memoryKept } : {}),
                ...(skippedOps.length > 0 ? { kept: true } : {}),
                otherReroll,
                ...(maybeDeleted.length > 0 ? { maybeDeleted } : {}),
            };
        };
        return await attempt.confirm();
    } finally {
        release?.();
    }
}

class RecoveryTimeout extends Error {}

/** Rows that wait until the whole text of `refs` was read. */
type UnreadRows = { refs: ChatRef[]; rows: KeyedEntry<MutationEntry>[] };
/** The first pause after a failed chat read, doubling up to the longest one. */
const READ_RETRY_MS = 5000;
const MAX_READ_RETRY_MS = 60_000;

/**
 * Claims and classifies durable intent before any recovered local write. The deadline covers all
 * reads, moves, and handoff. Once opened, the journal outlives this boot walk: unresolved mutations
 * remain reserved while composer durability stays available, including after a recovery timeout.
 * Lifetime checks after awaits prevent late results from installing intent after timeout or failure,
 * except for the chats read later; journalFailed is reported and boot continues. Malformed rows are
 * isolated from other targets. `recoveryDrafts.waiting` counts what is still reserved.
 * Successful decisions emit journalRecovered with entries, separately from adoption's orphan event.
 */
export async function recoverJournal(
    options: { journal?: DraftJournal; timeoutMs?: number; now?: () => number } = {},
): Promise<void> {
    const journal = options.journal ?? pageDraftJournal();
    const now = options.now ?? Date.now;
    const timeoutMs = options.timeoutMs ?? 5000;
    const deadline = now() + timeoutMs;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
        if (!active || now() >= deadline) throw new RecoveryTimeout();
    };
    const recover = async () => {
        const enabled = await journal.start();
        check();
        if (!enabled || !journal.enabled) return;
        await journal.adoptOrphans();
        check();
        await journal.purgeExpired();
        check();
        const rows = await journal.readOwn({ reserve: true });
        check();
        const unread = await settle(rows, check);
        await Promise.all(
            unread.map(async (chats) => {
                await settleRead(chats).catch(() =>
                    recordClientEvent({ kind: "sync", phase: "journalFailed", reason: "readFailed" }),
                );
                void retryRead(chats);
            }),
        );
    };
    /**
     * Decides, files and installs `rows`, and answers the rows that need a chat's whole text first.
     * With `read` (that text by target) nothing is left out, and saving may already have started: a chat
     * this page has edited since keeps its old row as a draft.
     */
    const settle = async (
        rows: KeyedEntry<MutationEntry>[],
        check: () => void,
        read?: ReadonlyMap<string, DeepReadonly<Chat> | undefined>,
    ) => {
        const epoch = getResourceEpoch();
        const isOld = (entry: MutationEntry) => isExpired(entry.createdAt, now());
        const moves: DraftMove[] = [];
        const installations: Installation[] = [];
        const chatOwners = new Set<string>();
        for (const entry of rows) {
            check();
            if (entry.epoch === epoch && entry.scope !== "record") {
                chatOwners.add(entry.scope === "order" ? entry.target : entry.target.split("\u0000", 1)[0]);
                continue;
            }
            let item: Installation | null = null;
            if (entry.epoch === epoch && entry.scope === "record") {
                try {
                    item = prepare(entry, isOld(entry));
                } catch {
                    // One malformed row becomes a draft; it never blocks another target's recovery.
                }
            }
            if (item) installations.push(item);
            else moves.push({ epoch: entry.epoch, scope: entry.scope, target: entry.target, version: entry.version });
        }
        // Only these rows need membership. Snapshot their full order, including trash, before any chat loads.
        const membership = new Map<string, string[]>();
        if (chatOwners.size) {
            const parents = new Set<string>();
            for (const { chaId } of characterList()) if (chatOwners.has(chaId)) parents.add(chaId);
            for (const item of installations) {
                if (item.kind !== "characters" || item.decision.action !== "replay" || !chatOwners.has(item.id))
                    continue;
                if (item.decision.text === null) parents.delete(item.id);
                else parents.add(item.id);
            }
            for (const id of parents) membership.set(id, memberIds(id));
        }
        const orders = rows
            .filter((entry) => entry.epoch === epoch && entry.scope === "order")
            .map((entry) => ({
                entry: entry as KeyedEntry<Extract<MutationEntry, { scope: "order" }>>,
                server: {
                    revision: heldOrderRevision(entry.target) ?? null,
                    ids: [...(membership.get(entry.target) ?? [])],
                },
            }));
        const chats: {
            entry: Extract<MutationEntry, { scope: "chat" }>;
            ref: ChatRef;
            revision: string | null;
            decision: Exclude<ChatDecision, { action: "draft" | "satisfied" | "load" }> | { action: "satisfied" };
            splitIndex?: number;
        }[] = [];
        const unread: UnreadRows[] = [];
        // A character's order depends on which of its deletes are replayed: they wait together.
        const unreadDeletes = new Map<string, UnreadRows>();
        const candidates = rows
            .filter((entry) => entry.epoch === epoch && entry.scope === "chat")
            .map((entry) => {
                const [chaId, chatId, extra] = entry.target.split("\u0000");
                const ref = { chaId, chatId };
                const revision = heldChatRevision(ref);
                return { entry: entry as KeyedEntry<Extract<MutationEntry, { scope: "chat" }>>, ref, extra, revision };
            });
        let existingDrafts: DraftEntry[] | undefined;
        for (const { entry, ref, extra, revision } of candidates) {
            check();
            const context = {
                parent: membership.has(ref.chaId),
                chatId: ref.chatId,
                // After boot the chat is back in the list, so its deletion is only offered as a draft.
                canDelete: active && (membership.get(ref.chaId)?.length ?? 0) > 1 && !isChatGenerating(ref),
            };
            let decision: ChatDecision = { action: "draft" };
            if (
                recoveryId(ref.chaId) &&
                recoveryId(ref.chatId) &&
                extra === undefined &&
                !hasChatJournal(entry.target)
            ) {
                const decide = (server: RecoveryChatState): ChatDecision => {
                    try {
                        if (!isOld(entry)) {
                            const decision = decideChatRecovery(entry.layers, server, context);
                            // An earlier group without an answer can still arrive, and undo what is held now.
                            if (decision.action !== "draft" || Object.keys(entry.layers).length > 1) return decision;
                        }
                        return decideUnsentChatRecovery(entry.layers, server, context.parent);
                    } catch {
                        return { action: "draft" };
                    }
                };
                decision = decide(revision ? { revision } : null);
                const deleting = decision.action === "replay" && decision.ops.some((op) => op.op === "delete");
                if (decision.action === "load" || deleting) {
                    if (!read) {
                        const deletes = deleting ? unreadDeletes.get(ref.chaId) : undefined;
                        const waiting = deletes ?? { refs: [], rows: [] };
                        waiting.refs.push(ref);
                        waiting.rows.push(entry);
                        if (!deletes) unread.push(waiting);
                        if (deleting) unreadDeletes.set(ref.chaId, waiting);
                        continue;
                    }
                    const data = read.get(entry.target);
                    decision = data ? decide({ revision: revision!, data }) : { action: "draft" };
                }
            }
            if (decision.action === "draft" || decision.action === "load") {
                moves.push({ epoch, scope: entry.scope, target: entry.target, version: entry.version });
                continue;
            }
            // File each possibly refused summary write before installing the unchanged replay. A
            // later mode change or field removal cannot recover a value refused by an earlier op.
            // If any filing fails, keep the row whole as a draft, preserving all retry identity.
            if (decision.action === "replay") {
                const values = replayedHypaV3Data(decision.ops, {
                    held: findChat(ref),
                    entry: chatEntry(ref),
                });
                let kept = true;
                for (const value of values) {
                    try {
                        existingDrafts ??= await journal.listDrafts();
                        check();
                        await keepRecoveryMemory(
                            { id: "", epoch: entry.epoch, createdAt: now(), changedAt: entry.createdAt },
                            ref,
                            value,
                            false,
                            journal,
                            { existingDrafts, refresh: false },
                        );
                    } catch (error) {
                        console.warn("[Recovery] Could not keep a replayed chat's HypaV3 memory as a draft", error);
                        kept = false;
                    }
                    check();
                    if (!kept) break;
                }
                if (!kept) {
                    moves.push({ epoch, scope: entry.scope, target: entry.target, version: entry.version });
                    continue;
                }
            }
            let splitIndex: number | undefined;
            if (decision.action === "replay" && decision.splitPending) {
                splitIndex = moves.length;
                moves.push({ epoch, scope: "chat", target: entry.target, version: entry.version, layers: ["pending"] });
            }
            chats.push({ entry, ref, revision, decision, splitIndex });
            if (decision.action === "create") membership.get(ref.chaId)!.push(ref.chatId);
            if (decision.action === "replay" && decision.ops.some((op) => op.op === "delete")) {
                membership.set(
                    ref.chaId,
                    membership.get(ref.chaId)!.filter((id) => id !== ref.chatId),
                );
            }
        }
        // A whole read can discover a remote deletion. Build the order's membership from that
        // mirror plus the staged installations, and recheck deletes against the remaining chats.
        if (candidates.length) {
            for (const id of membership.keys()) membership.set(id, memberIds(id));
        }
        for (let index = 0; index < chats.length;) {
            const item = chats[index];
            const { entry, ref, decision, splitIndex } = item;
            const members = membership.get(ref.chaId)!;
            if (decision.action === "create") members.push(ref.chatId);
            if (decision.action === "replay" && decision.ops.some((op) => op.op === "delete")) {
                if (!members.includes(ref.chatId) || members.length <= 1 || isChatGenerating(ref)) {
                    const move: DraftMove = { epoch, scope: "chat", target: entry.target, version: entry.version };
                    if (splitIndex !== undefined) moves[splitIndex] = move;
                    else moves.push(move);
                    chats.splice(index, 1);
                    continue;
                }
                membership.set(
                    ref.chaId,
                    members.filter((id) => id !== ref.chatId),
                );
            }
            index += 1;
        }
        const recoveredOrders: { entry: Extract<MutationEntry, { scope: "order" }>; decision: OrderDecision }[] = [];
        for (const { entry, server } of orders) {
            const deletes = unreadDeletes.get(entry.target);
            if (deletes) {
                deletes.rows.push(entry);
                continue;
            }
            const parent = membership.has(entry.target) && recoveryId(entry.target);
            const old = isOld(entry);
            let decision: OrderDecision =
                active && !old
                    ? decideOrderRecovery(entry.layers, server, membership.get(entry.target) ?? [], parent)
                    : { action: "draft" };
            // As for a record, an unanswered reorder can still arrive.
            const undecided = !old && entry.layers.sent?.value.baseRevision === server.revision;
            if (decision.action === "draft" && parent && !undecided && orderHolds(entry.layers, server.ids))
                decision = { action: "satisfied" };
            if (decision.action === "draft")
                moves.push({ epoch, scope: "order", target: entry.target, version: entry.version });
            else recoveredOrders.push({ entry, decision });
        }
        check();
        const moved = moves.length ? await journal.moveToDrafts(moves) : [];
        check();
        const rowOf = (move: DraftMove) =>
            rows.find((row) => row.scope === move.scope && row.epoch === move.epoch && row.target === move.target)!;
        // What could not move is still reserved for another boot. Null also means that ineligible content was removed.
        const failed = moves.filter(
            (move, index) => !move.layers && !moved[index] && journal.reserved.has(rowOf(move).key),
        );
        // Nothing else waits for a record, or for work that no boot sends any more.
        if (failed.some((move) => move.scope !== "record" && move.epoch === epoch && !isOld(rowOf(move))))
            throw new Error("Chat recovery could not preserve its drafts");
        if (failed.length > 0)
            recordClientEvent({ kind: "sync", phase: "journalFailed", reason: "write", entries: failed.length });
        // Adoption may itself have drafted a collision, even when this tab has no mutation rows.
        const drafts = read ? undefined : await journal.listDrafts();
        check();

        // Install synchronously before handing reservations over. The server baseline and the boot
        // cache's captured snapshot stay untouched.
        installations.sort((a, b) => rank(a.kind) - rank(b.kind));
        let recovered = moved.filter((id) => id !== null).length;
        const failedParents = new Set<string>();
        const released: JournalRelease[] = [];
        for (const item of installations) {
            try {
                install(item);
                released.push(item.entry);
                recovered += 1;
            } catch {
                if (item.kind === "characters") failedParents.add(item.id);
                // A local writer can refuse a malformed row. Keep its durable layers for another
                // boot, continue the other targets, and never claim that this row was recovered.
                recordClientEvent({ kind: "sync", phase: "journalSkipped", reason: "format", entries: 1 });
            }
        }
        for (const { entry, ref, revision, decision, splitIndex } of chats) {
            try {
                if (failedParents.has(ref.chaId) || !findCharacter(ref.chaId))
                    throw new Error("Recovered parent was not installed");
                if (hasChatJournal(entry.target) || heldChatRevision(ref) !== revision)
                    throw new Error("The chat changed after its recovery was decided");
                if (splitIndex !== undefined && !moved[splitIndex]) {
                    // The newer work could not move to its draft, so the resend may not be installed
                    // ahead of it. That is a storage failure of this chat alone: its row stays
                    // reserved for another boot and the other chats and orders are still recovered.
                    recordClientEvent({ kind: "sync", phase: "journalFailed", reason: "write", entries: 1 });
                    continue;
                }
                if (decision.action === "create")
                    installRecoveredChat(
                        ref,
                        { groupId: decision.groupId, snapshot: decision.snapshot },
                        entry.createdAt,
                    );
                else if (decision.action === "replay") {
                    const { resend, pending } = entry.layers;
                    const items = resend ? withBefores(resend) : pending!.value.ops;
                    const befores = items.map(({ before }) => before ?? null);
                    installRecoveredChat(ref, decision, entry.createdAt, befores);
                }
                const layers = { ...entry.layers };
                if (splitIndex !== undefined) delete layers.pending;
                adoptRecoveredChat(entry, layers);
                released.push(entry);
                recovered += 1;
            } catch {
                recordClientEvent({ kind: "sync", phase: "journalSkipped", reason: "format", entries: 1 });
            }
        }
        for (const { entry, decision } of recoveredOrders) {
            try {
                if (failedParents.has(entry.target) || !findCharacter(entry.target))
                    throw new Error("Recovered parent was not installed");
                if (decision.action === "replay") {
                    const current = memberIds(entry.target);
                    if (decision.ids.length !== current.length || !decision.ids.every((id) => current.includes(id)))
                        throw new Error("Recovered chat membership was not installed");
                    installRecoveredOrder(entry.target, decision.ids);
                }
                adoptRecoveredChat(entry, entry.layers);
                released.push(entry);
                recovered += 1;
            } catch {
                recordClientEvent({ kind: "sync", phase: "journalSkipped", reason: "format", entries: 1 });
            }
        }
        if (drafts) {
            reconcileSelection();
            void changeLanguage(settings.ui.language);
            recoveryDrafts.replace(drafts, epoch);
        }
        if (released.length > 0) {
            const layers = await journal.release(released);
            check();
            if (layers.length !== released.length) throw new Error("Recovery could not release installed rows");
        }
        // Adoption has its own reason: orphan. This count describes only this boot's decisions.
        if (recovered > 0) recordClientEvent({ kind: "sync", phase: "journalRecovered", entries: recovered });
        if (read) await recoveryDrafts.refresh();
        return unread;
    };
    const checkPage = () => {
        assertSaveAdmission();
        if (!journal.enabled) throw new Error("The draft journal is closed");
    };
    /** Reads the chats, then settles the rows that still wait. A failure leaves them reserved. */
    const settleRead = async ({ refs, rows }: UnreadRows) => {
        const unpin = refs.map((ref) => pinChat(ref));
        try {
            const read = new Map(
                await Promise.all(
                    refs.map(async (ref) => {
                        // A copy held whole would answer as it is, also when another device changed the chat since.
                        if (findChat(ref) && !chatWindow(ref)) await loadChat(ref);
                        return [chatTarget(ref.chaId, ref.chatId), await ensureChatLoaded(ref)] as const;
                    }),
                ),
            );
            const waiting = rows.filter(({ key }) => journal.reserved.has(key));
            if (waiting.length > 0) await settle(waiting, checkPage, read);
        } finally {
            for (const release of unpin) release();
            recoveryDrafts.noteWaiting(journal);
        }
    };
    /** Boot no longer waits for these chats: reads them again, at growing intervals, while the page lives. */
    const retryRead = async (unread: UnreadRows) => {
        const waits = () => journal.enabled && unread.rows.some(({ key }) => journal.reserved.has(key));
        for (let pause = READ_RETRY_MS; waits(); pause = Math.min(pause * 2, MAX_READ_RETRY_MS)) {
            await sleep(pause);
            if (waits()) await settleRead(unread).catch(() => {});
        }
    };
    try {
        await Promise.race([
            recover(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    active = false;
                    reject(new RecoveryTimeout());
                }, timeoutMs);
            }),
        ]);
    } catch (error) {
        active = false;
        recordClientEvent({
            kind: "sync",
            phase: "journalFailed",
            reason: error instanceof RecoveryTimeout ? "timeout" : "readFailed",
        });
        // A late read cannot pass check(). Healthy IDB remains available for this page's writes;
        // startup/adopted mutations stay reserved until a later boot or newer work for their target.
        if (!journal.enabled) await journal.close();
    } finally {
        active = false;
        clearTimeout(timer);
        journal.yieldReserved();
        recoveryDrafts.noteWaiting(journal);
    }
}

function rank(kind: string) {
    return kind === "characters" ? 0 : kind === "characterOrder" ? 2 : 1;
}
