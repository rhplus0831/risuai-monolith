import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { normalizeCandidateFields } from "../../../shared/rerollCandidates.ts";
import { readChatBindingIds } from "../../../shared/chatBinding.ts";
import { chatMemosError } from "../../../shared/chatMemos.ts";
import type { ChatHistoryRestoreAnswer } from "../../../shared/chatHistory.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import {
    isSealedHypaV3Data,
    memoryAnchorState,
    type MemoryEvent,
    type MemoryFact,
    type MemoryPage,
    type MemorySource,
} from "../../../shared/structuredMemory.ts";
import { resolveTranslatorPreset } from "../../../shared/translation/chatSettings.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { isMessageTranslation } from "../../../shared/translation/messageTranslation.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { characterVersionsKind, overlayPinnedVersion } from "../jobs/effectiveCharacter.ts";
import { parseRestoredRecords } from "../prompt/memory/structured/restore.ts";
import { isValidResourceId, RESOURCE_KIND } from "../../../shared/resources.ts";
import { CAPTURED_MEMORY_KINDS as memoryKinds, parseHistoryMemoryManifest } from "./chatHistoryStore.ts";
import { contentPageHash } from "./contentPages.ts";
import type { ResourceKindRegistry } from "./kinds.ts";
import { checkMemoryRow, memoryRowClaims, messageSourceHash } from "./memoryStore.ts";
import type { ResourceBatchOperation, ResourceStore } from "./resourceStore.ts";
import type { MaintenanceGate } from "./snapshots.ts";

type MemoryKind = (typeof memoryKinds)[number];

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
        const manifest = parseHistoryMemoryManifest(read(row.memory));
        if (!manifest) throw new CaptureRefusal("corrupt");
        const { dependencies, ...memory } = manifest;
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
                        yield comma + JSON.stringify({ ...message, discarded: undefined });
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
    const texts: Record<MemoryKind | "runs", string[]> = { pages: [], events: [], threads: [], facts: [], runs: [] };
    let memoryOutcome: ChatHistoryRestoreAnswer["memoryOutcome"] = hasMemory ? "restored" : "none";
    const skipMemory = () => {
        for (const kind of memoryKinds) texts[kind].length = 0;
        return "skipped" as const;
    };
    for (const kind of memoryKinds) {
        const claims = memoryRowClaims();
        for await (const page of capture.records(kind, signal)) {
            if (memoryOutcome === "skipped") continue;
            const parsed = parseRestoredRecords({ pages: [], events: [], threads: [], facts: [], [kind]: page });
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
    // The chat is created under the capture's character. Its captured pin stays only while that
    // character lists the snapshot and the snapshot's record is its own; otherwise the chat follows
    // the character's current card instead of naming a card that is gone.
    const effective = overlayPinnedVersion(store, characterVersionsKind(kinds), character, chat);
    if (effective.versionId === undefined) delete chat.characterVersionId;
    // A capture without a greeting index starts from the default of the card the chat uses.
    const card = effective.character ?? character;
    chat.fmIndex ??= typeof card.firstMsgIndex === "number" ? card.firstMsgIndex : -1;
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
    const ops: ResourceBatchOperation[] = [];
    const remapped = new Map<string, string>();
    const inlayKind = kinds.get(RESOURCE_KIND.inlays);
    const inlays = capture.dependencies?.inlays ?? {};
    const reserved = new Set(Object.keys(inlays));
    if (inlayKind) {
        for (const [id, data] of Object.entries(inlays)) {
            let exists = false;
            let live: unknown;
            try {
                const record = store.get(inlayKind, id);
                exists = record !== null;
                live = record?.data;
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                // Unparseable live data still owns its id; restore never replaces it.
                exists = true;
            }
            const liveInlay = isPlainObject(live) ? live : undefined;
            if (
                exists &&
                liveInlay &&
                (["type", "asset", "text", "name", "ext", "width", "height", "size"] as const).every(
                    (field) => liveInlay[field] === data[field],
                )
            )
                continue;
            let restoredId = id;
            if (exists) {
                do {
                    restoredId = randomUUID();
                } while (
                    !isValidResourceId(restoredId) ||
                    reserved.has(restoredId) ||
                    store.revisionOf(inlayKind, restoredId) !== null
                );
                reserved.add(restoredId);
                remapped.set(id, restoredId);
            }
            ops.push({ kind: inlayKind, id: restoredId, baseRevision: null, data });
        }
    }
    if (remapped.size) {
        const markers = new Map<string, string>();
        for (const [from, to] of remapped) {
            for (const name of ["inlay", "inlayed", "inlayeddata"])
                markers.set(`{{${name}::${from}}}`, `{{${name}::${to}}}`);
        }
        const pattern = new RegExp(
            [...markers.keys()].map((marker) => marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
            "g",
        );
        const rewrite = (text: string) => text.replace(pattern, (marker) => markers.get(marker)!);
        // Select text by its schema, including dictionary values but never their keys. References,
        // identifiers, cached hashes and unknown extension fields keep their captured values.
        type TextFields = true | { [field: string]: TextFields };
        const rewriteFields = (value: unknown, fields: TextFields): unknown => {
            if (fields === true && typeof value === "string") return rewrite(value);
            if (Array.isArray(value)) {
                for (let i = 0; i < value.length; i++) value[i] = rewriteFields(value[i], fields);
            } else if (fields !== true && isPlainObject(value)) {
                for (const key of Object.keys(value)) {
                    const selected = Object.hasOwn(fields, key) ? fields[key] : fields["*"];
                    if (selected) value[key] = rewriteFields(value[key], selected);
                }
            }
            return value;
        };
        const loreText: TextFields = { key: true, secondkey: true, comment: true, content: true };
        const variables: TextFields = { "*": true };
        rewriteFields(chat, {
            name: true,
            note: true,
            structuredMemoryLanguage: true,
            suggestMessages: true,
            memos: { "*": { text: true } },
            localLore: loreText,
            loreOverrides: { entry: loreText },
            scriptstate: variables,
            message: {
                scriptstateCheckpoint: { before: variables, after: variables },
                candidates: { scriptstateAfter: variables },
            },
            bookmarkNames: { "*": true },
            GLGlobalVariables: { "*": true },
            oocToggles: { "*": true },
            oocLog: { "*": { question: true, answer: true } },
            hypaV2Data: { mainChunks: { text: true }, chunks: { text: true } },
            hypaV3Data: { summaries: { text: true, tags: true }, categories: { name: true } },
            toolCalls: { "*": { response: { text: true, resource: { text: true } } } },
        });
        if (typeof chat.supaMemoryData === "string") {
            // Legacy memory's first line is a message cursor or format tag, not summary text.
            const boundary = chat.supaMemoryData.indexOf("\n");
            if (boundary !== -1) {
                const prefix = chat.supaMemoryData.slice(0, boundary + 1);
                const body = chat.supaMemoryData.slice(boundary + 1);
                if (prefix.startsWith("hypa:")) {
                    try {
                        const rows: unknown = JSON.parse(body);
                        const before = JSON.stringify(rows);
                        rewriteFields(rows, { supa: true, hypa: true });
                        const after = JSON.stringify(rows);
                        if (after !== before) chat.supaMemoryData = prefix + after;
                    } catch {
                        // Leave an unreadable legacy payload intact, including any embedded ids.
                    }
                } else chat.supaMemoryData = prefix + rewrite(body);
            }
        }
        const originalMessages = chat.message.map(({ chatId, role, data, saying }) => ({ chatId, role, data, saying }));
        const originals = new Map(originalMessages.map((message) => [message.chatId, message]));
        const messages = new Map(chat.message.map((message) => [message.chatId, message]));
        for (const message of chat.message) {
            for (const entry of [message, ...(message.candidates ?? [])]) {
                const original = entry.data;
                if (typeof original === "string") entry.data = rewrite(original);
                if (isMessageTranslation(entry.translation)) {
                    entry.translation.text = rewrite(entry.translation.text);
                    if (entry.data !== original && entry.translation.sourceHash === translationSourceHash(original))
                        entry.translation.sourceHash = translationSourceHash(entry.data);
                }
            }
        }
        const repairSources = (sources: MemorySource[]) => {
            for (const source of sources) {
                const original = originals.get(source.messageId);
                const message = messages.get(source.messageId);
                if (
                    source.hash !== null &&
                    original &&
                    message &&
                    original.data !== message.data &&
                    source.hash === messageSourceHash(original, source.hash)
                )
                    source.hash = messageSourceHash(message, source.hash);
            }
        };
        const entryText: TextFields = { label: true, text: true };
        const memoryText: Record<MemoryKind, TextFields> = {
            pages: {
                title: true,
                aliases: true,
                // Headings also address sections from history and event state changes.
                sections: { body: true },
                entries: entryText,
                relationships: { standing: true, target: { name: true, fallbackName: true } },
                history: {
                    before: { body: true },
                    entryBefore: entryText,
                    relationshipBefore: { standing: true, target: { name: true, fallbackName: true } },
                },
            },
            events: {
                title: true,
                summary: true,
                storyTime: { text: true },
                keyLines: { speaker: true, text: true },
                stateChanges: { before: true, after: true, quote: true },
                knowledge: { fact: true, quote: true },
                relationshipShifts: { direction: true, note: true },
                openThreads: { add: { title: true } },
                pendingPatch: { targets: { reason: true } },
            },
            threads: { title: true },
            facts: { fact: true, quote: true },
        };
        try {
            for (const kind of memoryKinds) {
                const claims = memoryRowClaims();
                for (let index = 0; index < texts[kind].length; index++) {
                    const record = JSON.parse(texts[kind][index]);
                    rewriteFields(record, memoryText[kind]);
                    if (kind === "events") {
                        const event = record as MemoryEvent;
                        const kept =
                            event.keptState !== undefined &&
                            event.keptState === memoryAnchorState(event.sources, originalMessages, messageSourceHash);
                        repairSources(event.sources);
                        if (kept) event.keptState = memoryAnchorState(event.sources, chat.message, messageSourceHash);
                    } else if (kind === "facts") {
                        repairSources((record as MemoryFact).sources);
                    } else if (kind === "pages") {
                        const page = record as MemoryPage;
                        for (const section of page.sections) repairSources(section.sources);
                        for (const entry of page.entries ?? []) repairSources(entry.sources);
                        for (const relationship of page.relationships ?? []) repairSources(relationship.sources);
                        for (const entry of page.history) {
                            if (entry.before) repairSources(entry.before.sources);
                            if (entry.entryBefore) repairSources(entry.entryBefore.sources);
                            if (entry.relationshipBefore) repairSources(entry.relationshipBefore.sources);
                        }
                    }
                    const text = JSON.stringify(record);
                    checkMemoryRow("capture", kind, text, claims, 1);
                    texts[kind][index] = text;
                }
            }
        } catch {
            memoryOutcome = skipMemory();
        }
    }
    store.applyChanges(
        {
            ops,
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
