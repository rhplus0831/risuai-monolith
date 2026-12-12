import type { RPCToolCallContent } from "./request.ts";
import type { LLMModel } from "../llm.ts";
import { isPlainObject } from "../valueKinds.ts";

/** Whether a provider descriptor carries the `LLMModel` fields the server reads (`shared/llm.ts`). */
export function isModelDescriptor(model: unknown): model is LLMModel {
    if (!isPlainObject(model)) {
        return false;
    }
    const strings = ["id", "name", "internalID"] as const;
    return (
        strings.every((field) => typeof model[field] === "string") &&
        typeof model.provider === "number" &&
        typeof model.format === "number" &&
        typeof model.tokenizer === "number" &&
        Array.isArray(model.flags) &&
        model.flags.every((flag) => typeof flag === "number") &&
        Array.isArray(model.parameters) &&
        model.parameters.every((parameter) => typeof parameter === "string")
    );
}

/** A new MCP block type may be skipped. A malformed known block still invalidates the answer. */
function checkToolContent(entry: unknown): "valid" | "invalid" | "unknown" {
    if (!isPlainObject(entry) || typeof entry.type !== "string" || !entry.type.trim()) return "invalid";
    switch (entry.type) {
        case "text":
            return typeof entry.text === "string" ? "valid" : "invalid";
        case "image":
        case "audio":
            return typeof entry.data === "string" && typeof entry.mimeType === "string" ? "valid" : "invalid";
        case "resource":
            return entry.resource && typeof entry.resource === "object" ? "valid" : "invalid";
        case "resource_link":
            return typeof entry.uri === "string" &&
                typeof entry.name === "string" &&
                (entry.mimeType === undefined || typeof entry.mimeType === "string")
                ? "valid"
                : "invalid";
        default:
            return "unknown";
    }
}

/** Remembered tool records contain only recognized blocks. */
export function isToolContentEntry(entry: unknown): boolean {
    return checkToolContent(entry) === "valid";
}

/** Both job and tab callbacks keep supported parts of an answer from a newer MCP server. */
export function readToolContent(value: unknown): RPCToolCallContent[] | undefined {
    if (!Array.isArray(value)) return;
    const content: RPCToolCallContent[] = [];
    for (const entry of value) {
        const status = checkToolContent(entry);
        if (status === "invalid") return;
        if (status === "valid") content.push(entry);
    }
    return content;
}
