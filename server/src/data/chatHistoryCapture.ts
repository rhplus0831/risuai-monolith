import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { normalizeCandidateFields } from "../../../shared/rerollCandidates.ts";
import { readChatBindingIds } from "../../../shared/chatBinding.ts";
import { chatMemosError } from "../../../shared/chatMemos.ts";
import type { ChatHistoryRestoreAnswer } from "../../../shared/chatHistory.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import { isSealedHypaV3Data } from "../../../shared/structuredMemory.ts";
import { resolveTranslatorPreset } from "../../../shared/translation/chatSettings.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { parseRestoredRecords } from "../prompt/memory/structured/restore.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { validHistoryDependencies } from "./chatHistoryStore.ts";
import { contentPageHash } from "./contentPages.ts";
import type { ResourceKindRegistry } from "./kinds.ts";
import { checkMemoryRow, memoryRowClaims } from "./memoryStore.ts";
import type { ResourceStore } from "./resourceStore.ts";
import type { MaintenanceGate } from "./snapshots.ts";

const memoryKinds = ["pages", "events", "threads"] as const;
type MemoryKind = (typeof memoryKinds)[number];
type Manifest = Record<MemoryKind, string[]>;

export class CaptureRefusal extends Error {
    readonly code: "missing" | "corrupt" | "characterGone" | "groupArchived" | "maintenance" | "epochMismatch";
    constructor(code: CaptureRefusal["code"]) {
        super(code);
        this.code = code;
    }
}

function parse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        throw new CaptureRefusal("corrupt");
    }
}
function hashes(value: unknown): string[] {
    if (!Array.isArray(value) || !value.every((hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))) {
        throw new CaptureRefusal("corrupt");
    }
    return value;
}
function list(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new CaptureRefusal("corrupt");
    return value;
}

/** A private WAL snapshot keeps preflight and consumption on the same pages through concurrent cleanup/import. */
export function openCapture(file: string, id: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        db.exec("BEGIN");
        const row = db
            .prepare(
                "SELECT c.fields, c.pages, c.memory, c.memoryRows, l.characterId, l.chatId, l.chatName " +
                    "FROM historyCaptures c JOIN historyChats l ON l.seq = c.lineageSeq WHERE c.id = ?",
            )
            .get(id) as
            | {
                  fields: string;
                  pages: string;
                  memory: string;
                  memoryRows: number;
                  characterId: string;
                  chatId: string;
                  chatName: string;
              }
            | undefined;
        if (!row) throw new CaptureRefusal("missing");
        const fields = parse(row.fields);
        if (!isPlainObject(fields) || Object.hasOwn(fields, "message") || ![0, 1].includes(row.memoryRows)) {
            throw new CaptureRefusal("corrupt");
        }
        hashes(Object.values(fields));
        const pages = hashes(parse(row.pages));
        const query = db.prepare("SELECT text FROM historyPages WHERE hash = ?");
        const read = (hash: string): unknown => {
            const page = query.get(hash) as { text: string } | undefined;
            if (!page || contentPageHash(page.text) !== hash) throw new CaptureRefusal("corrupt");
            return parse(page.text);
        };
        const manifest = read(row.memory);
        if (
            !isPlainObject(manifest) ||
            Object.keys(manifest).some((key) => ![...memoryKinds, "dependencies"].includes(key)) ||
            (manifest.dependencies !== undefined && !validHistoryDependencies(manifest.dependencies))
        )
            throw new CaptureRefusal("corrupt");
        const dependencies = validHistoryDependencies(manifest.dependencies) ? manifest.dependencies : undefined;
        for (const kind of memoryKinds) hashes(manifest[kind]);
        const memory = manifest as Manifest;
        let closed = false;
        const close = () => {
            if (!closed) {
                closed = true;
                db.close();
            }
        };
        const turn = async (signal: AbortSignal) => {
            await setImmediate();
            signal.throwIfAborted();
        };
        async function* fieldValues(signal: AbortSignal) {
            for (const [key, hash] of Object.entries(fields as Record<string, string>)) {
                await turn(signal);
                yield [key, read(hash)] as const;
            }
        }
        async function* messages(signal: AbortSignal) {
            for (const hash of pages) {
                await turn(signal);
                const entries = list(read(hash));
                const normalized = entries.map((entry) => {
                    if (!isPlainObject(entry)) throw new CaptureRefusal("corrupt");
                    const message = normalizeCandidateFields(entry) as unknown as Message;
                    if (row!.memoryRows === 1) {
                        delete message.generationInfo?.memory;
                        for (const candidate of message.candidates ?? []) delete candidate.generationInfo?.memory;
                    }
                    return message;
                });
                yield normalized;
            }
        }
        async function* records(kind: MemoryKind, signal: AbortSignal) {
            for (const hash of memory[kind]) {
                await turn(signal);
                yield list(read(hash)).map((text) => {
                    if (typeof text !== "string") throw new CaptureRefusal("corrupt");
                    return parse(text);
                });
            }
        }
        return {
            dependencies,
            characterId: row.characterId,
            chatName: row.chatName,
            close,
            fieldValues,
            messages,
            records,
            async preflight(signal: AbortSignal) {
                for await (const _field of fieldValues(signal)) {
                    /* Read and verify even omitted fields. */
                }
                for await (const _page of messages(signal)) {
                    /* Validate before sending headers. */
                }
                let hasMemory = false;
                for (const kind of memoryKinds) {
                    for await (const recordsPage of records(kind, signal)) hasMemory ||= recordsPage.length > 0;
                }
                return hasMemory;
            },
            async *json(includeMemos: boolean, hasMemory: boolean, signal: AbortSignal) {
                let chatId = row.chatId;
                yield '{"type":"risuChat","ver":2,"data":{';
                for await (const [key, value] of fieldValues(signal)) {
                    if (key === "id" && typeof value === "string") chatId = value;
                    if ((key === "memos" && !includeMemos) || (key === "hypaV3Data" && isSealedHypaV3Data(value)))
                        continue;
                    yield `${JSON.stringify(key)}:${JSON.stringify(value)},`;
                }
                yield '"message":[';
                let comma = "";
                for await (const page of messages(signal)) {
                    for (const message of page) {
                        yield comma + JSON.stringify(message);
                        comma = ",";
                    }
                }
                yield ']},"folders":[]';
                if (hasMemory) {
                    yield `,"structuredMemory":[{"chatId":${JSON.stringify(chatId)}`;
                    for (const kind of memoryKinds) {
                        yield `,"${kind}":[`;
                        comma = "";
                        for await (const page of records(kind, signal)) {
                            for (const record of page) {
                                yield comma + JSON.stringify(record);
                                comma = ",";
                            }
                        }
                        yield "]";
                    }
                    yield "}]";
                }
                yield "}";
            },
        };
    } catch (error) {
        db.close();
        throw error;
    }
}

export type CaptureReader = ReturnType<typeof openCapture>;

export function captureCharacter(store: ResourceStore, id: string, maintenance: MaintenanceGate) {
    if (maintenance.active) throw new CaptureRefusal("maintenance");
    const character = store.readCharacter(id);
    if (!character) throw new CaptureRefusal("characterGone");
    if (character.type === "group") throw new CaptureRefusal("groupArchived");
    return character;
}

/** Assemble one chat and serialized memory rows; parsing and validation release each page before the next turn. */
export async function restoreCapture(
    capture: CaptureReader,
    hasMemory: boolean,
    label: string | undefined,
    store: ResourceStore,
    admissionEpoch: string,
    kinds: ResourceKindRegistry,
    maintenance: MaintenanceGate,
    signal: AbortSignal,
): Promise<ChatHistoryRestoreAnswer> {
    const chat = Object.create(null) as Chat;
    for await (const [key, value] of capture.fieldValues(signal))
        Object.defineProperty(chat, key, { value, writable: true, configurable: true, enumerable: true });
    chat.message = [];
    for await (const page of capture.messages(signal)) for (const message of page) chat.message.push(message);
    const chatId = randomUUID();
    chat.id = chatId;
    const name = typeof chat.name === "string" ? chat.name : capture.chatName;
    chat.name = label ? `${name} (${label})` : name;
    delete chat.pinned;
    delete chat.isStreaming;
    delete chat.activeStreamingDisplayOptimizationMode;
    if (chat.memos !== undefined && chatMemosError(chat.memos) !== null) delete chat.memos;
    if (isSealedHypaV3Data(chat.hypaV3Data)) delete chat.hypaV3Data;
    const texts: Record<MemoryKind | "runs", string[]> = { pages: [], events: [], threads: [], runs: [] };
    let memoryOutcome: ChatHistoryRestoreAnswer["memoryOutcome"] = hasMemory ? "restored" : "none";
    const skipMemory = () => {
        for (const kind of memoryKinds) texts[kind].length = 0;
        return "skipped" as const;
    };
    for (const kind of memoryKinds) {
        const claims = memoryRowClaims();
        for await (const page of capture.records(kind, signal)) {
            if (memoryOutcome === "skipped") continue;
            const parsed = parseRestoredRecords({ pages: [], events: [], threads: [], [kind]: page });
            if (!parsed) {
                memoryOutcome = skipMemory();
                continue;
            }
            try {
                for (const record of parsed[kind]) {
                    const text = JSON.stringify(kind === "events" ? { ...record, createdRevision: 1 } : record);
                    checkMemoryRow("capture", kind, text, claims, 1);
                    texts[kind].push(text);
                }
            } catch {
                memoryOutcome = skipMemory();
            }
        }
    }
    signal.throwIfAborted();
    if (store.epoch() !== admissionEpoch) throw new CaptureRefusal("epochMismatch");
    const character = captureCharacter(store, capture.characterId, maintenance);
    chat.fmIndex ??= typeof character.firstMsgIndex === "number" ? character.firstMsgIndex : -1;
    chat.localLore ??= [];
    if (chat.folderId != null && !character.chatFolders?.some((folder) => folder.id === chat.folderId))
        delete chat.folderId;
    const collection = (name: string): unknown[] => {
        const kind = kinds.get(name);
        const data = kind ? store.get(kind, "main")?.data : undefined;
        return Array.isArray(data) ? data : isPlainObject(data) && Array.isArray(data.items) ? data.items : [];
    };
    const has = (name: string, id: unknown) => collection(name).some((item) => isPlainObject(item) && item.id === id);
    const ids = readChatBindingIds(chat);
    if (ids.modelPresetId === null || !has("modelPresets", ids.modelPresetId)) delete chat.modelPresetId;
    if (ids.promptPresetId === null || !has("presets", ids.promptPresetId)) delete chat.promptPresetId;
    if (ids.personaId === null || !has("personas", ids.personaId)) delete chat.bindedPersona;
    chat.bindingReview = true;
    if (resolveTranslatorPreset(chat, collection("translatorPresets"), null).source !== "chat")
        delete chat.translatorPresetId;
    if (typeof chat.togglePresetId !== "string" || !has("togglePresets", chat.togglePresetId))
        delete chat.togglePresetId;
    if (!has("hypaV3Presets", chat.memoryPresetId)) delete chat.memoryPresetId;
    if (!has("modelProfiles", chat.memoryProfileId)) delete chat.memoryProfileId;
    store.applyChanges(
        {
            ops: Object.entries(capture.dependencies?.inlays ?? {})
                .filter(([id]) => {
                    const kind = kinds.get(RESOURCE_KIND.inlays);
                    return kind && !store.get(kind, id);
                })
                .map(([id, data]) => ({ kind: kinds.get(RESOURCE_KIND.inlays)!, id, baseRevision: null, data })),
            chats: [
                {
                    characterId: capture.characterId,
                    chatId,
                    baseRevision: null,
                    ops: [{ op: "create", chat, index: 0 }],
                },
            ],
        },
        {
            epoch: admissionEpoch,
            inTransaction: {
                before() {
                    store.assertEpoch(admissionEpoch);
                    captureCharacter(store, capture.characterId, maintenance);
                },
                after(_applied, tx) {
                    if (memoryOutcome === "restored") tx.restoreMemory(capture.characterId, chatId, texts);
                },
            },
        },
    );
    return { characterId: capture.characterId, chatId, name: chat.name, memoryOutcome };
}

/** Backpressure, cancellation, and shutdown all release the snapshot and tracked request lifetime. */
export function captureStream(source: AsyncGenerator<string>, signal: AbortSignal, finish: () => void) {
    const encoder = new TextEncoder();
    let ended = false;
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const end = () => {
        if (ended) return;
        ended = true;
        signal.removeEventListener("abort", abort);
        void source.return(undefined).catch(() => {});
        finish();
    };
    const abort = () => {
        if (!ended) {
            controller.error(signal.reason);
            end();
        }
    };
    return new ReadableStream<Uint8Array>({
        start(value) {
            controller = value;
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
        },
        async pull() {
            try {
                const next = await source.next();
                if (ended) return;
                if (next.done) {
                    controller.close();
                    end();
                } else controller.enqueue(encoder.encode(next.value));
            } catch (error) {
                if (!ended) {
                    controller.error(error);
                    end();
                }
            }
        },
        cancel: end,
    });
}
