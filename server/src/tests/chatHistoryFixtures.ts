import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import type { Chat, Message } from "../../../shared/database.ts";
import type { MemoryFact, StructuredMemoryFileEntry } from "../../../shared/structuredMemory.ts";
import { openCapture } from "../data/chatHistoryCapture.ts";
import type { ChatHistoryStore } from "../data/chatHistoryStore.ts";
import { messageSourceHash } from "../data/memoryStore.ts";

export function historyFact(first: Message): MemoryFact {
    return {
        id: "harbor-location",
        fact: "The party reached the harbor.",
        visibility: "common",
        holders: [],
        quote: first.data,
        provenance: [],
        sources: [{ messageId: first.chatId!, index: 0, hash: messageSourceHash(first) }],
        locked: true,
        updatedAt: 123,
    };
}

/** The single-chat file produced by a history download. */
export type ChatHistoryEnvelope = {
    type: "risuChat";
    ver: 2;
    data: Chat;
    folders: [];
    structuredMemory?: StructuredMemoryFileEntry[];
};

export function newestCapture(history: ChatHistoryStore, characterId: string, chatId: string) {
    const result = history.listCaptures(characterId, chatId, { limit: 1 });
    if (result.outcome !== "ok" || !result.captures.length) throw new Error("Expected a listed capture");
    return result.captures[0];
}

export function takeCapture(
    history: ChatHistoryStore,
    characterId: string,
    chatId: string,
    reason: "timed" | "beforeLoss" = "timed",
) {
    expect(history.examine(characterId, chatId, reason)).toEqual({ outcome: "captured" });
    return newestCapture(history, characterId, chatId);
}

function historyFile(history: ChatHistoryStore) {
    if (!history.file) throw new Error("Expected file-backed history");
    return history.file;
}

/** Exercise the download reader, including preflight and memo consent. */
export async function readCapture(history: ChatHistoryStore, id: string): Promise<ChatHistoryEnvelope> {
    const capture = openCapture(historyFile(history), id);
    try {
        const signal = new AbortController().signal;
        const hasMemory = await capture.preflight(signal);
        let json = "";
        for await (const chunk of capture.json(true, hasMemory, signal)) json += chunk;
        return JSON.parse(json);
    } finally {
        capture.close();
    }
}

/** Runs count toward this persisted flag even when the download contains no memory records. */
export function captureMemoryRows(history: ChatHistoryStore, id: string) {
    const db = new DatabaseSync(historyFile(history), { readOnly: true });
    try {
        const row = db.prepare("SELECT memoryRows FROM historyCaptures WHERE id = ?").get(id);
        if (!row) throw new Error("Expected a stored capture");
        return row.memoryRows;
    } finally {
        db.close();
    }
}
