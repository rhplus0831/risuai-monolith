import { normalizeCandidateFields } from "../../../shared/rerollCandidates.ts";
import { randomUUID } from "node:crypto";
import { CHAT_META_FORBIDDEN_KEYS } from "../../../shared/chats.ts";
import { normalizeLegacyChatMemos } from "../../../shared/chatMemos.ts";
import {
    chatMetaError,
    loreOverridesError,
    toolCallRecordError,
    toolCallsError,
} from "../../../shared/chatValidation.ts";
import { firstOverridePerId } from "../../../shared/lore/overrides.ts";
import { dropInvalidTranslation, isMessageTranslation } from "../../../shared/translation/messageTranslation.ts";
import { isValidResourceId, ResourceValidationError } from "./storePrimitives.ts";

/**
 * Pure normalizers for chats. Minimum shapes only, as for the plain record kinds: the client
 * keeps building chats and messages; the server checks what it needs to store and address them and
 * fills the defaults readers rely on (`name`, `note`, `localLore`, `fmIndex`). Lore overrides, tool
 * calls, memos, and OOC metadata are checked when present because their readers rely on their stored shapes.
 */

/** Version of the stored chat metadata, kept in `chats.schemaVersion`. */
export const CHAT_SCHEMA_VERSION = 1;

const messageRoles = new Set(["user", "char"]);
const forbiddenMetaKeys = new Set(CHAT_META_FORBIDDEN_KEYS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The stored metadata of chat `id`: every field of the input except `message` and the client-only
 * streaming flags, with `id` set and `name`, `note`, `localLore`, `fmIndex` (-1) defaulted. A present `id`
 * must equal the chat id. Present lore overrides, tool calls, memos, OOC log, segment, toggles, and the version pin
 * (`characterVersionId`, a resource id) are validated.
 * Live writes may defer the memo check until they can compare with stored metadata.
 */
export function normalizeChatMeta(
    input: unknown,
    id: string,
    { checkMemos = true, recoverMemos = false }: { checkMemos?: boolean; recoverMemos?: boolean } = {},
): Record<string, unknown> {
    if (!isPlainObject(input)) {
        throw new ResourceValidationError("chat must be an object");
    }
    if (Object.hasOwn(input, "id") && input.id !== id) {
        throw new ResourceValidationError("chat.id must equal the chat id");
    }
    const meta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
        if (!forbiddenMetaKeys.has(key)) {
            Object.defineProperty(meta, key, {
                value,
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
    }
    if (!Object.hasOwn(meta, "name") || meta.name == null) meta.name = "";
    if (!Object.hasOwn(meta, "note") || meta.note == null) meta.note = "";
    if (!Object.hasOwn(meta, "localLore") || meta.localLore == null) meta.localLore = [];
    // The greeting the chat starts from (-1: the first message). The client gives a chat it creates its
    // character's `firstMsgIndex` (`prepareChatInput`); a chat written without one starts from the first
    // message, as a selection's formatter gave it before characters were normalized by the shared
    // `normalizeCharacter`.
    if (!Object.hasOwn(meta, "fmIndex") || meta.fmIndex == null) meta.fmIndex = -1;
    if (recoverMemos && Object.hasOwn(meta, "memos") && meta.memos !== undefined) {
        const memos = normalizeLegacyChatMemos(meta.memos);
        if (memos === undefined) delete meta.memos;
        else meta.memos = memos;
    }
    const error = chatMetaError(meta, checkMemos);
    if (error !== null) throw new ResourceValidationError(error);
    if (Array.isArray(meta.loreOverrides)) meta.loreOverrides = firstOverridePerId(meta.loreOverrides);
    // Last, after the defaults: the copy above drops `id`, so a chat normalized again keeps its key
    // order and stored string.
    meta.id = id;
    return meta;
}

/**
 * `chat.toolCalls`: a map of call id to `{ call: { id, name, arg }, response: [...] }`, each under
 * its own call id (the request adapters read these fields without checking them).
 */
export function assertToolCalls(value: unknown): void {
    const error = toolCallsError(value);
    if (error !== null) throw new ResourceValidationError(error);
}

/** `chat.loreOverrides`: full lore copies linked to their owner's entries by non-empty ids. */
export function assertLoreOverrides(value: unknown): asserts value is { entry: { id: string }; off: boolean }[] {
    const error = loreOverridesError(value);
    if (error !== null) throw new ResourceValidationError(error);
}

/** One entry of `chat.toolCalls`, and its size (`MAX_TOOL_CALL_RECORD_BYTES`). */
function assertToolCallRecord(id: string, record: unknown): void {
    const error = toolCallRecordError(id, record);
    if (error !== null) throw new ResourceValidationError(error);
}

/** Checks a `meta` op's field names: no identity, messages, or streaming flags. */
export function assertPatchableMetaKeys(keys: readonly string[]) {
    for (const key of keys) {
        if (forbiddenMetaKeys.has(key)) {
            throw new ResourceValidationError(`chat meta cannot change ${key}`);
        }
    }
}

/**
 * One message as stored: a `user` or `char` role, string `data`, and a valid `chatId`. A `translation`
 * that is not a `MessageTranslation` is dropped (a copy without it is returned), never refused: an
 * imported chat keeps its messages (the tab's chat module drops it the same way, `prepareMessages`).
 * Candidate fields are checked independently: op writes refuse invalid fields; imports drop them.
 */
export function normalizeMessage(input: unknown, strictCandidates = false): Record<string, unknown> {
    if (!isPlainObject(input)) {
        throw new ResourceValidationError("message must be an object");
    }
    if (typeof input.role !== "string" || !messageRoles.has(input.role)) {
        throw new ResourceValidationError("message.role must be user or char");
    }
    if (typeof input.data !== "string") {
        throw new ResourceValidationError("message.data must be a string");
    }
    if (!isValidResourceId(input.chatId)) {
        throw new ResourceValidationError("message.chatId must be a valid id");
    }
    const message = normalizeCandidateFields(
        input,
        strictCandidates
            ? (field) => {
                  throw new ResourceValidationError(`message.${field} is malformed or exceeds its size limit`);
              }
            : undefined,
    );
    if (Object.hasOwn(message, "translation") && !isMessageTranslation(message.translation)) {
        const copy = { ...message };
        dropInvalidTranslation(copy);
        return copy;
    }
    return message;
}

/**
 * The messages of a whole-chat payload (`create`, `replace`): a message without a valid `chatId`
 * gets a new one, and a later duplicate within the list is renamed (the first keeps its id). Returns
 * copies; the input is not changed.
 */
export function normalizeMessageList(input: unknown, strictCandidates = false): Record<string, unknown>[] {
    if (input === undefined) {
        return [];
    }
    if (!Array.isArray(input)) {
        throw new ResourceValidationError("chat.message must be an array");
    }
    const seen = new Set<string>();
    return input.map((entry) => {
        if (!isPlainObject(entry)) {
            throw new ResourceValidationError("message must be an object");
        }
        const message = { ...entry };
        if (!isValidResourceId(message.chatId) || seen.has(message.chatId)) {
            message.chatId = randomUUID();
        }
        seen.add(message.chatId as string);
        return normalizeMessage(message, strictCandidates);
    });
}
