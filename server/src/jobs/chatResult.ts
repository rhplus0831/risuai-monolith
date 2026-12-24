import { randomUUID } from "node:crypto";
import {
    CHAT_META_MERGE_KEYS,
    type ChatOp,
    type MessageAnchor,
    type MessageGeneration,
} from "../../../shared/chats.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import { isValidResourceId, type ResourceStore } from "../data/resourceStore.ts";
import { GenerationRunnerError, JobWriteConflictError, type RunningJob } from "./generationJobs.ts";
import type { MessageGuard } from "./generationLock.ts";
import { flushChatMetadata, type JobScope, refreshChat, refreshChatAfterWrite, scopeChat } from "./jobScope.ts";

/** A message the job is generating: its id and the next checkpoint of its generation (`seq` advanced). */
export type OwnedGeneration = {
    messageId: string;
    /** Removing an in-place carrier ends the attempt without deleting its candidates. */
    reroll?: boolean;
    next(): MessageGeneration;
    /**
     * The newest streamed chunk the message's stored text includes (a completed stream's last one):
     * each generation write claims it, so the tab does not put older streamed text over the write.
     */
    covers?(): { generationId: string; seq: number } | undefined;
};

/** What a trigger started from: the job's chat as stored then, with its revision. */
export type ChatBaseline = { chat: Chat; revision: string };

const nonMetaKeys = new Set(["message", "id", "isStreaming", "activeStreamingDisplayOptimizationMode"]);

// Unchanged rows and metadata are shared with the trigger baseline. A replacement
// can still have the same stored value, including an edit that was undone.
const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Inserts beside a hidden carrier follow it, using the last stored predecessor still present in the view. */
export function historyInsertionAnchor(
    chat: Chat,
    hidden: string | undefined,
    previous: string | null,
    present: ReadonlySet<string>,
): MessageAnchor {
    const carrierIndex = hidden ? chat.message.findIndex((entry) => entry.chatId === hidden) : -1;
    const carrierPredecessor =
        carrierIndex >= 0
            ? (chat.message.slice(0, carrierIndex).findLast((entry) => present.has(entry.chatId!))?.chatId ?? null)
            : undefined;
    return carrierIndex >= 0 && previous === carrierPredecessor
        ? { after: hidden! }
        : previous === null
          ? { start: true }
          : present.has(previous)
            ? { after: previous }
            : { end: true };
}

/**
 * `applyChatResult` of `src/ts/storage/chatStore.svelte.ts` as one job write: what a trigger changed in its
 * copy of the job's chat (`result`) against the copy it started from (`baseline`), onto the chat as stored
 * now. Removed rows are deleted only while unchanged; added ones are inserted after their predecessor,
 * changed message fields apply only while their stored values match the baseline. Map fields
 * (`CHAT_META_MERGE_KEYS`) merge by key with the same check; concurrent key edits stay intact.
 * Other metadata fields are set or removed whole only while still matching the baseline. A reorder of surviving messages replaces the whole chat, but only when the chat has not
 * changed since the baseline and no message of it is being generated; otherwise the order change is dropped
 * with a warning and the rest applies. Every op goes in one group on the stored revision, so the write is
 * atomic: a change to a message another generation owns fails it whole (the client throws before any write),
 * and the job ends with that error. A gone chat applies nothing. A reroll carrier's removal instead
 * returns an explicit no-reply outcome. Inserts beside a hidden carrier anchor after that carrier.
 */
export function applyTriggerChat(
    deps: { job: RunningJob; store: ResourceStore; scope: JobScope; lock: MessageGuard },
    baseline: ChatBaseline,
    result: Chat,
    options: { generation?: OwnedGeneration } = {},
): { noReply: true } | undefined {
    const { job, store, scope, lock } = deps;
    flushChatMetadata(job);
    if (!refreshChat(store, scope)) {
        return;
    }
    const current = scopeChat(scope) as Chat;
    const currentMessages = new Map(current.message.map((message) => [message.chatId!, message]));
    const currentIds = new Set(currentMessages.keys());

    const baseMessages = new Map(baseline.chat.message.map((message) => [message.chatId!, message]));
    const resultIds = new Set<string>();
    const messages = (result.message ?? []).map((message) => {
        const id = message.chatId;
        // Copy only the occurrence that needs a new id. Even two slots of the result may share a row.
        if (!isValidResourceId(id) || resultIds.has(id) || (!baseMessages.has(id) && currentIds.has(id))) {
            message = { ...message, chatId: randomUUID() };
        }
        resultIds.add(message.chatId!);
        return message;
    });
    const removed = baseline.chat.message
        .map((message) => message.chatId!)
        .filter(
            (id) =>
                !resultIds.has(id) && currentIds.has(id) && sameValue(currentMessages.get(id), baseMessages.get(id)),
        );
    const noReply = !!options.generation?.reroll && removed.includes(options.generation.messageId);
    if (noReply) removed.splice(removed.indexOf(options.generation!.messageId), 1);
    const changedMessages = messages.filter((message) => {
        const before = baseMessages.get(message.chatId!);
        return before !== undefined && !sameValue(before, message);
    });
    const survivorsBefore = baseline.chat.message.map((message) => message.chatId!).filter((id) => resultIds.has(id));
    const survivorsAfter = messages.map((message) => message.chatId!).filter((id) => baseMessages.has(id));
    const reordered = survivorsBefore.some((id, index) => survivorsAfter[index] !== id);

    const write = (ops: ChatOp[]) => {
        if (ops.length === 0) {
            return;
        }
        let applied;
        try {
            const cover = options.generation?.covers?.();
            applied = job.write(
                () => ({
                    chats: [
                        { characterId: scope.characterId, chatId: scope.chatId, baseRevision: scope.chatRevision, ops },
                    ],
                }),
                cover ? { covers: [{ messageId: options.generation!.messageId, ...cover }] } : undefined,
            );
        } catch (error) {
            if (
                error instanceof JobWriteConflictError &&
                error.conflicts.some((conflict) => conflict.kind === "chat" && conflict.reason === "generating")
            ) {
                throw new GenerationRunnerError(409, "The trigger changed a message that is being generated", {
                    stage: "persist",
                });
            }
            throw error;
        }
        refreshChatAfterWrite(store, scope, applied.chats[0], applied.written?.chats[0]);
        job.emitRecords({ chats: [{ characterId: scope.characterId, id: scope.chatId }] });
    };

    if (reordered) {
        const unchanged = scope.chatRevision === baseline.revision;
        const generating = lock.chatHolders(scope.characterId, scope.chatId).size > 0;
        if (unchanged && !generating) {
            write([{ op: "replace", chat: { ...result, message: messages } }]);
            return;
        }
        console.warn(
            "[Trigger] A trigger reordered messages of a chat that changed meanwhile; the order change is dropped",
        );
    }

    const ops: ChatOp[] = [];
    if (removed.length > 0) {
        ops.push({ op: "remove", ids: removed });
    }
    const present = new Set([...currentIds].filter((id) => !removed.includes(id)));
    for (const message of changedMessages) {
        const before = baseMessages.get(message.chatId!)!;
        const stored = currentMessages.get(message.chatId!);
        if (!stored || !present.has(message.chatId!)) {
            continue;
        }
        const merged = structuredClone(stored) as unknown as Record<string, unknown>;
        const beforeFields = before as unknown as Record<string, unknown>;
        const afterFields = message as unknown as Record<string, unknown>;
        for (const key of new Set([...Object.keys(beforeFields), ...Object.keys(afterFields)])) {
            if (!sameValue(beforeFields[key], afterFields[key]) && sameValue(merged[key], beforeFields[key])) {
                if (Object.hasOwn(afterFields, key)) {
                    merged[key] = afterFields[key];
                } else {
                    delete merged[key];
                }
            }
        }
        // The message the job generates (a continue's) is written as a checkpoint of that generation,
        // so the edit keeps its generation open (the client's `applyChatResult` with its capability).
        const owned = options.generation;
        const generation = owned && owned.messageId === message.chatId ? owned.next() : undefined;
        ops.push({ op: "setMessage", message: merged as unknown as Message, ...(generation ? { generation } : {}) });
    }
    // New messages after their predecessor as the chat holds it, counting the ones inserted before.
    let previous: string | null = null;
    for (const message of messages) {
        const id = message.chatId!;
        if (!baseMessages.has(id)) {
            const anchor = historyInsertionAnchor(current, scope.rerollHistoryMessageId, previous, present);
            ops.push({ op: "append", messages: [message], anchor });
            present.add(id);
        }
        if (present.has(id)) {
            previous = id;
        }
    }

    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    const merge: Record<string, Record<string, unknown>> = Object.create(null);
    const mergeUnset: Record<string, string[]> = Object.create(null);
    const baseFields = baseline.chat as unknown as Record<string, unknown>;
    const nextFields = result as unknown as Record<string, unknown>;
    const currentFields = current as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(baseFields), ...Object.keys(nextFields)])) {
        if (nonMetaKeys.has(key)) {
            continue;
        }
        const before = baseFields[key];
        const after = nextFields[key];
        if (before === after) continue;
        const stored = currentFields[key];
        if (
            CHAT_META_MERGE_KEYS.includes(key) &&
            (before === undefined || isPlainRecord(before)) &&
            (isPlainRecord(after) || (after === undefined && isPlainRecord(before))) &&
            // An empty map of own OOC toggles is not a missing one, which leaves the preset's in force.
            (key !== "oocToggles" || (isPlainRecord(before) && isPlainRecord(after)))
        ) {
            if (!isPlainRecord(stored) && (stored !== undefined || before !== undefined)) continue;
            const was = isPlainRecord(before) ? before : {};
            const copy = isPlainRecord(after) ? after : {};
            const currentMap = isPlainRecord(stored) ? stored : {};
            const entries: Record<string, unknown> = Object.create(null);
            for (const id of Object.keys(copy)) {
                const value = copy[id];
                if (
                    value !== undefined &&
                    (!Object.hasOwn(was, id) || !sameValue(was[id], value)) &&
                    sameValue(currentMap[id], was[id])
                ) {
                    entries[id] = value;
                }
            }
            const removals = Object.keys(was).filter(
                (id) =>
                    (!Object.hasOwn(copy, id) || copy[id] === undefined) &&
                    Object.hasOwn(currentMap, id) &&
                    sameValue(currentMap[id], was[id]),
            );
            if (Object.keys(entries).length > 0) {
                merge[key] = entries;
            }
            if (removals.length > 0) {
                mergeUnset[key] = removals;
            }
            continue;
        }
        if (sameValue(before, after) || !sameValue(stored, before)) {
            continue;
        }
        if (Object.hasOwn(nextFields, key) && nextFields[key] !== undefined) {
            set[key] = nextFields[key];
        } else {
            unset.push(key);
        }
    }
    if (
        Object.keys(set).length > 0 ||
        unset.length > 0 ||
        Object.keys(merge).length > 0 ||
        Object.keys(mergeUnset).length > 0
    ) {
        ops.push({
            op: "meta",
            ...(Object.keys(set).length > 0 ? { set } : {}),
            ...(unset.length > 0 ? { unset } : {}),
            ...(Object.keys(merge).length > 0 ? { merge } : {}),
            ...(Object.keys(mergeUnset).length > 0 ? { mergeUnset } : {}),
        });
    }
    write(ops);
    return noReply ? { noReply: true } : undefined;
}
