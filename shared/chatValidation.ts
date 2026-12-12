import { chatMemosError } from "./chatMemos.ts";
import { MAX_TOOL_CALL_RECORD_BYTES } from "./chats.ts";
import { isToolContentEntry } from "./llm/validate.ts";
import { oocLogError, oocSegmentError, oocTogglesError } from "./ooc.ts";
import { isValidResourceId } from "./resources.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks a whole chat or the fields a write supplies. Nullish values of defaulted fields take their defaults. */
export function chatMetaError(meta: unknown, checkMemos = true): string | null {
    if (!isRecord(meta)) return "chat must be an object";
    if (typeof (meta.name ?? "") !== "string" || typeof (meta.note ?? "") !== "string")
        return "chat.name and chat.note must be strings";
    if (meta.localLore != null && !Array.isArray(meta.localLore)) return "chat.localLore must be an array";
    if (meta.loreOverrides !== undefined) {
        const error = loreOverridesError(meta.loreOverrides);
        if (error) return error;
    }
    if (typeof (meta.fmIndex ?? -1) !== "number") return "chat.fmIndex must be a number";
    if (meta.firstMessageDisabled !== undefined && typeof meta.firstMessageDisabled !== "boolean")
        return "chat.firstMessageDisabled must be a boolean";
    if (meta.characterVersionId !== undefined && !isValidResourceId(meta.characterVersionId))
        return "chat.characterVersionId must be a resource id";
    return (
        (meta.toolCalls !== undefined ? toolCallsError(meta.toolCalls) : null) ??
        (checkMemos && meta.memos !== undefined ? chatMemosError(meta.memos) : null) ??
        (meta.oocLog !== undefined ? oocLogError(meta.oocLog) : null) ??
        (meta.oocSegment !== undefined ? oocSegmentError(meta.oocSegment) : null) ??
        (meta.oocToggles !== undefined ? oocTogglesError(meta.oocToggles) : null)
    );
}

export function loreOverridesError(value: unknown): string | null {
    if (!Array.isArray(value)) return "chat.loreOverrides must be an array";
    for (const override of value) {
        if (
            !isRecord(override) ||
            !isRecord(override.entry) ||
            typeof override.entry.id !== "string" ||
            override.entry.id.length === 0 ||
            typeof override.off !== "boolean"
        ) {
            return "chat.loreOverrides must be an array of { entry: { id: non-empty string }, off: boolean }";
        }
    }
    return null;
}

export function toolCallsError(value: unknown): string | null {
    if (!isRecord(value)) return "chat.toolCalls must be an object";
    for (const id of Object.keys(value)) {
        const error = toolCallRecordError(id, value[id]);
        if (error) return error;
    }
    return null;
}

/** The request adapters read each response piece. The provider owns the shape of call.arg. */
export function toolCallRecordError(id: string, record: unknown): string | null {
    const call = isRecord(record) ? record.call : undefined;
    if (
        !isRecord(record) ||
        !isRecord(call) ||
        call.id !== id ||
        id === "" ||
        typeof call.name !== "string" ||
        !Array.isArray(record.response) ||
        !record.response.every(isToolContentEntry)
    ) {
        return "chat.toolCalls entries must be { call: { id, name, arg }, response: [tool content] }";
    }
    const text = JSON.stringify(record);
    // At most three UTF-8 bytes per UTF-16 code unit. Only large records need a byte count.
    if (
        text.length > MAX_TOOL_CALL_RECORD_BYTES ||
        (text.length * 3 > MAX_TOOL_CALL_RECORD_BYTES &&
            new TextEncoder().encode(text).length > MAX_TOOL_CALL_RECORD_BYTES)
    )
        return `a chat.toolCalls entry must be at most ${MAX_TOOL_CALL_RECORD_BYTES} bytes`;
    return null;
}
