import { randomUUID } from "node:crypto";
import { resolveEffectiveCharacter } from "../jobs/effectiveCharacter.ts";
import { effectiveTemplateHasDynamicSlot } from "../prompt/assemble.ts";
import { writerGreeting } from "../prompt/memory/structured/window.ts";
import { readChatBindingIds } from "../../../shared/chatBinding.ts";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Chat, Message } from "../../../shared/database.ts";
import { isModelDescriptor } from "../../../shared/llm/validate.ts";
import { selectedHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { RESOURCE_KIND, RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import {
    type MemoryGreetingSource,
    storedMemoryGreeting,
    isWriterRun,
    normalizeStructuredMemorySettings,
    hypaV3DataHoldsSummaries,
    isSealedHypaV3Data,
    MEMORY_FIND_EXCERPT_CHARS,
    MEMORY_FIND_HITS_MAX,
    recentMemoryPageHits,
    MEMORY_FIND_QUERY_CHARS,
    MEMORY_HEALTH_CHATS_MAX,
    MEMORY_REMOVE_EVENTS_MAX,
    memoryEventAdoptedLineage,
    MEMORY_HEALTH_ROUND_BYTES,
    MEMORY_KNOWLEDGE_STANCES,
    MEMORY_FACT_VISIBILITIES,
    type MemoryFactHolder,
    type StructuredMemoryFactsRound,
    MEMORY_RECORD_KINDS,
    MEMORY_REVISION_CHATS_MAX,
    MEMORY_RUNS_ROUND_ROWS,
    MEMORY_THREAD_STATES,
    STRUCTURED_MEMORY_LIMITS,
    STRUCTURED_MEMORY_PATH,
    STRUCTURED_MEMORY_REBUILD_MODES,
    storedMemorySources,
    parseLegacyRelationshipLines,
    type MemoryEvent,
    type MemoryPage,
    type StructuredMemoryAbandonAnswer,
    type StructuredMemoryAdoptAnswer,
    type StructuredMemoryChapterCostAnswer,
    type StructuredMemoryChapterRemoveAnswer,
    type StructuredMemoryChaptersAnswer,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryCostAnswer,
    type StructuredMemoryCostMode,
    type StructuredMemoryCoverageEvent,
    type StructuredMemoryCoverageRound,
    type StructuredMemoryCoverageRun,
    type StructuredMemoryClearAnswer,
    type StructuredMemoryDeclineAnswer,
    type StructuredMemoryRemoveEventsAnswer,
    type StructuredMemoryDefaultPromptsAnswer,
    type StructuredMemoryEdit,
    type StructuredMemoryEditAnswer,
    type StructuredMemoryFileSummary,
    type StructuredMemoryFindHit,
    type StructuredMemoryFindRound,
    type StructuredMemoryHealthAnswer,
    type StructuredMemoryHeldAction,
    type StructuredMemoryHeldAnswer,
    type StructuredMemoryImportAnswer,
    type StructuredMemoryImportFile,
    type StructuredMemoryInheritAnswer,
    type StructuredMemoryLogRun,
    type StructuredMemoryPackageRound,
    type StructuredMemoryPageMention,
    type StructuredMemoryPageToolAnswer,
    type StructuredMemoryProjectionAnswer,
    type StructuredMemoryRecordAnswer,
    type StructuredMemoryRecordKind,
    type StructuredMemoryRecordOf,
    type StructuredMemoryResetAnswer,
    type StructuredMemoryRestoreAnswer,
    type StructuredMemoryRevertAnswer,
    type StructuredMemoryRevisionsAnswer,
    type StructuredMemoryRunDetail,
    type StructuredMemoryRunsRound,
    type StructuredMemoryStoryEvent,
    type StructuredMemoryStoryRound,
    type StructuredMemoryRelationshipEvent,
    type StructuredMemoryRelationshipsRound,
    type StructuredMemoryRelationshipStanding,
    type StructuredMemoryRelationshipStandingsRound,
    type StructuredMemoryThreadsRound,
    type StructuredMemoryTrashPruneAnswer,
} from "../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import { messageSourceHash, type MemoryChatRef, type MemoryContents } from "../data/memoryStore.ts";
import { isValidResourceId, ResourceConflictError, type ResourceStore } from "../data/resourceStore.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import { compressedJson } from "../http/compressedJson.ts";
import {
    admitProviderModels,
    CharacterVersionGoneError,
    loadJobScope,
    requireEffectiveCharacter,
    scopeChat,
} from "../jobs/jobScope.ts";
import { jobChatTokenCounter, jobMemoryBlockingReason } from "../prompt/memory/jobHost.ts";
import type { TokenCounter } from "../prompt/tokens.ts";
import { countCardLanes } from "../prompt/memory/structured/card.ts";
import { readBudget, type ReadEntry } from "../prompt/memory/structured/lanes.ts";
import { prepareRetrieval, RETRIEVAL_LIMITS } from "../prompt/memory/structured/retrieve.ts";
import { adoptedEvents } from "../prompt/memory/structured/adopt.ts";
import { chapterUnits } from "../prompt/memory/structured/chapters.ts";
import {
    addedThread,
    addedFact,
    applyFactEdit,
    applyEventRepair,
    applyEventRelease,
    applyEventText,
    applyPageEdit,
    applyThreadEdit,
    flagUnsupportedSections,
    MemoryEditRefusal,
    parseMemoryEdit,
    parseRelationshipTarget,
} from "../prompt/memory/structured/edits.ts";
import { factKey, readFacts } from "../prompt/memory/structured/facts.ts";
import { parseMemoryPackage } from "../prompt/memory/structured/importPackage.ts";
import { inheritedRecords } from "../prompt/memory/structured/inherit.ts";
import {
    applyPageTool,
    laterEventCount,
    MemoryPageToolRefusal,
    MemoryRevertRefusal,
    pageToolIds,
    parseMemoryPageTool,
    promoteHeldCandidate,
    revertChange,
    samePageNames,
} from "../prompt/memory/structured/pages.ts";
import { defaultPrompts } from "../prompt/memory/structured/prompts.ts";
import { actionablePatchPage } from "../prompt/memory/structured/patches.ts";
import { memoryWorkCost, rebuildCost } from "../prompt/memory/structured/rebuild.ts";
import { removeRetractedEvents, withRetractedEvidence } from "../prompt/memory/structured/reconcile.ts";
import { parseRestoredRecords } from "../prompt/memory/structured/restore.ts";
import { allowsAdoption, chatAdoptionHold } from "../prompt/memory/structured/writer.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";
import { storeErrorResponse } from "./resources.ts";
import { characterVersionGoneBody, type CharacterKinds } from "../jobs/effectiveCharacter.ts";

export { STRUCTURED_MEMORY_PATH };

/** Stored pending-target status, reading each referenced live page at most once and no chat messages. */
function pendingPatchStatus(
    store: ResourceStore,
    characterId: string,
    chatId: string,
    contents: MemoryContents,
): NonNullable<StructuredMemoryContentsAnswer["pendingPatchStatus"]> {
    const pages = new Map<string, MemoryPage | undefined>();
    const livePageIds = new Set(contents.pages.map(({ id }) => id));
    const trashedPageIds = new Set(contents.trash.map(({ id }) => id));
    const counts = { actionable: 0, held: 0 };
    for (const row of contents.events) {
        if (row.status !== "active" || !row.pendingPatch) continue;
        const pending: unknown = store.memory.readRecord(characterId, chatId, "events", row.id)?.data.pendingPatch;
        if (!isPlainObject(pending) || !Array.isArray(pending.targets)) continue;
        let existing = false;
        let actionable = false;
        for (const target of pending.targets) {
            if (!isPlainObject(target) || typeof target.pageId !== "string") continue;
            if (trashedPageIds.has(target.pageId)) {
                existing = true;
                continue;
            }
            if (!livePageIds.has(target.pageId)) continue;
            if (!pages.has(target.pageId)) {
                pages.set(target.pageId, store.memory.readRecord(characterId, chatId, "pages", target.pageId)?.data);
            }
            const page = pages.get(target.pageId);
            existing ||= page !== undefined;
            if (actionablePatchPage(page)) {
                actionable = true;
                break;
            }
        }
        if (actionable) counts.actionable++;
        else if (existing) counts.held++;
    }
    return counts;
}

/** An edit holds one section at `sectionBodyChars`, which JSON's escapes can lengthen, and its ids. */
const MAX_EDIT_BODY_BYTES = 64 * 1024;
const MAX_CHAPTER_REMOVE_IDS = 256;

/** A revisions request holds `MEMORY_REVISION_CHATS_MAX` chats named by two UUIDs, about 200 KiB of JSON. */
const MAX_REVISIONS_BODY_BYTES = 256 * 1024;

const REFUSAL_TEXT = {
    chatGone: "Chat not found",
    changed: "The chat's memory changed",
    recordGone: "Record not found",
    fenced: "Something is writing this chat's memory",
    tooLarge: "The chat's memory is too large to project",
    chaptersTooLarge: "The chat's chapters are too large to read",
    chapterIds: `ids must contain 1 to ${MAX_CHAPTER_REMOVE_IDS} valid chapter ids`,
    trashed: "This page is in the trash",
    eventIds: `ids must contain 1 to ${MEMORY_REMOVE_EVENTS_MAX} valid event ids`,
} as const;

/** Use the same bound prompt, model and memory presets as a send. */
function boundMemoryScope(store: ResourceStore, kinds: ResourceKindRegistry, characterId: string, chatId: string) {
    const chat = store.chatMeta(characterId, chatId);
    if (!chat) return undefined;
    // The scope checks these ids against the same settings lists it projects.
    const { promptPresetId: presetId, modelPresetId, personaId, review } = readChatBindingIds(chat.data);
    if (review || !presetId || !modelPresetId || !personaId) return undefined;
    return loadJobScope(
        store,
        kinds,
        {
            characterId,
            chatId,
            presetId,
            modelPresetId,
            personaId,
            chatRevision: chat.revision,
            input: "",
        },
        { memoryPanel: chat },
    );
}

/** The current bound writer rule, without message reads; an unresolvable binding leaves contents readable. */
function writerBlockingReason(
    store: ResourceStore,
    kinds: ResourceKindRegistry,
    characterId: string,
    chatId: string,
): StructuredMemoryContentsAnswer["writerBlockingReason"] {
    try {
        const scope = boundMemoryScope(store, kinds, characterId, chatId);
        return scope && jobMemoryBlockingReason(scope);
    } catch {
        // This optional settings observation must not prevent reading the chat's memory records.
        return undefined;
    }
}

/** Count only the required lines of the saved chat, before optional retrieval or embeddings. */
async function savedSceneBudget(
    store: ResourceStore,
    kinds: ResourceKindRegistry,
    tokens: TokenCounter,
    characterId: string,
    chatId: string,
    scene: MemoryPage,
    pluginModel: string | undefined,
    signal: AbortSignal,
): Promise<StructuredMemoryRecordAnswer["sceneBudget"]> {
    signal.throwIfAborted();
    const scope = boundMemoryScope(store, kinds, characterId, chatId);
    const chat = scope && scopeChat(scope);
    const preset = scope && selectedHypaV3Preset(scope.db);
    if (!scope || !chat || !preset) return undefined;
    if (scope.db.aiModel.startsWith("pluginmodel:::")) {
        // A send gets registered provider descriptors from the tab that owns the job.
        if (!pluginModel) return undefined;
        let model: unknown;
        try {
            model = JSON.parse(pluginModel);
        } catch {
            return undefined;
        }
        if (!isModelDescriptor(model) || model.id !== scope.db.aiModel) return undefined;
        admitProviderModels(scope, [{ name: model.id.slice("pluginmodel:::".length), model }]);
    }
    const listed = store.memory.readKinds(characterId, chatId, ["pages", "events", "facts"]);
    if (!listed?.pages.some(({ id }) => id === scene.id)) return undefined;
    const pages: MemoryPage[] = [];
    for (const { id } of listed.pages) {
        const page = id === scene.id ? scene : store.memory.readRecord(characterId, chatId, "pages", id)?.data;
        if (!page) return undefined;
        pages.push(page);
    }
    // Only name matching uses the transcript in the required lane. A full tail crowds out any greeting.
    const { pageNameMessages } = RETRIEVAL_LIMITS;
    const { messages, reset } = store.readRecentHistory(characterId, chatId, pageNameMessages);
    const entries: ReadEntry[] = messages.map(({ chatId: messageId, role, data: text }) => ({ messageId, role, text }));
    const owner =
        resolveEffectiveCharacter(store, kinds, characterId, chat)?.character ??
        scope.db.characters.find(({ chaId }) => chaId === characterId);
    if (!reset && entries.length < pageNameMessages) {
        const greeting = writerGreeting(owner, chat);
        if (greeting)
            entries.unshift({ messageId: undefined, role: "char", text: greeting.text, greeting: greeting.source });
    }
    const settings = normalizeStructuredMemorySettings(preset.settings.structured);
    const { required } = await prepareRetrieval({
        pages,
        trash: listed.trash.flatMap(({ id }) => store.memory.readRecord(characterId, chatId, "pages", id)?.data ?? []),
        events: [],
        facts: readFacts(store.memory, { chaId: characterId, chatId }, listed).facts,
        entries,
        stage: scene.participants ?? [],
        threads: [],
        settings,
        targets: readBudget(preset.settings, scope.db.maxContext, scope.db.maxResponse).targets,
        window: { start: 0, dropped: new Set() },
        useDynamicSlot: effectiveTemplateHasDynamicSlot(scope.db, owner),
    });
    const counter = jobChatTokenCounter(
        { tokens: { ...tokens, count: (text, tokenScope) => tokens.count(text, tokenScope, signal) } },
        scope,
    );
    const [countedRequired] = await countCardLanes(counter, [
        { lane: "required", target: settings.requiredCap, items: required.items },
    ]);
    const charges = countedRequired.items.map(({ tokens: itemTokens }) => itemTokens);
    return {
        tokens: charges[required.items.findIndex(({ id }) => id === scene.id)] ?? 0,
        requiredTokens: charges.reduce((sum, charge) => sum + charge, 0),
        limit: settings.requiredCap,
    };
}

/** The files an import request holds, or null for a body of another shape. */
function parseImportFiles(value: unknown): StructuredMemoryImportFile[] | null {
    if (!Array.isArray(value)) {
        return null;
    }
    const files: StructuredMemoryImportFile[] = [];
    for (const file of value as unknown[]) {
        if (!isPlainObject(file) || typeof file.path !== "string" || typeof file.text !== "string") {
            return null;
        }
        files.push({ path: file.path, text: file.text });
    }
    return files;
}

/** Whether a chat's contents list a row of any kind, the trash and the runs included. */
function holdsRows(contents: MemoryContents): boolean {
    return [contents.pages, contents.trash, contents.events, contents.threads, contents.runs, contents.facts].some(
        ({ length }) => length > 0,
    );
}

function parseHeldAction({ action, id, useReason }: Record<string, unknown>): StructuredMemoryHeldAction | null {
    if (action === "clearDismissed") return { action };
    if (!isValidResourceId(id)) return null;
    switch (action) {
        case "dismiss":
        case "restore":
        case "remove":
            return { action, id };
        case "promote":
            return useReason === undefined || typeof useReason === "boolean" ? { action, id, useReason } : null;
        default:
            return null;
    }
}

function isRecordKind(kind: string): kind is StructuredMemoryRecordKind {
    return (MEMORY_RECORD_KINDS as readonly string[]).includes(kind);
}

const COST_MODES = [...STRUCTURED_MEMORY_REBUILD_MODES, "record"] as const;

function isCostMode(mode: string | undefined): mode is StructuredMemoryCostMode {
    return COST_MODES.some((entry) => entry === mode);
}

/** The chats a revisions or health request names, or null for a body of another shape, a bad id, or a list past `max`. */
function parseChatRefs(body: unknown, max: number): MemoryChatRef[] | null {
    const chats = isPlainObject(body) ? body.chats : undefined;
    if (!Array.isArray(chats) || chats.length > max) {
        return null;
    }
    const refs: MemoryChatRef[] = [];
    for (const chat of chats as unknown[]) {
        if (!isPlainObject(chat) || !isValidResourceId(chat.characterId) || !isValidResourceId(chat.chatId)) {
            return null;
        }
        refs.push({ characterId: chat.characterId, chatId: chat.chatId });
    }
    return refs;
}

/** A round's cursor: 0 when absent, null for anything but a non-negative safe integer. */
function parseCursor(value: string | undefined): number | null {
    if (value === undefined) {
        return 0;
    }
    const cursor = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(cursor) ? cursor : null;
}

function requestedIds(c: Context<AppEnv>, max: number): string[] | null | undefined {
    const values = c.req.queries("ids");
    if (!values) return undefined;
    const ids = values[0].split(",");
    if (values.length !== 1 || ids.length > max || !ids.every(isValidResourceId)) return null;
    return [...new Set(ids)];
}

function windowOptions(c: Context<AppEnv>) {
    const directions = c.req.queries("direction");
    const limits = c.req.queries("limit");
    if (!directions && !limits) return { direction: null };
    const direction = directions?.[0] ?? "asc";
    const limit = limits ? Number(limits[0]) : 500;
    if (
        (directions && directions.length !== 1) ||
        (direction !== "asc" && direction !== "desc") ||
        (limits && (limits.length !== 1 || !/^\d+$/.test(limits[0]) || limit < 1 || limit > 500))
    )
        return null;
    return { direction, rowCap: limit } as const;
}

function withoutBytes<Row extends { bytes: number }>({ bytes, ...row }: Row) {
    return row;
}

function logRun(run: StructuredMemoryRecordOf["runs"]): StructuredMemoryLogRun {
    const { input, settingsFingerprint, analysisFingerprint, ...logged } = run;
    return logged;
}

function summarizeLogRun(run: StructuredMemoryRecordOf["runs"]) {
    const { analysis, patches, patchInput, answer, rawAnalysis, rawPatch, changes, receipt, ...summary } = logRun(
        run,
    ) as StructuredMemoryLogRun & { rawAnalysis?: unknown; rawPatch?: unknown; changes?: unknown };
    const displayReceipt = isPlainObject(receipt)
        ? {
              state: receipt.state,
              reason: receipt.reason,
              eventId: receipt.eventId,
              patchDeferred: receipt.patchDeferred,
              warnings: receipt.warnings,
              customPrompt: receipt.customPrompt,
          }
        : undefined;
    return { ...summary, receipt: displayReceipt, detailOmitted: true as const };
}

/**
 * The rows of one round over `listed` from position `cursor`, each charged its stored `bytes` before
 * anything reads its record: the first is served whatever its size, and the round stops before the row
 * that would pass `budget` or `rowCap`. `next` is the position to continue from, null at the list's end.
 */
function roundOf<Row extends { bytes: number }>(
    listed: readonly Row[],
    cursor: number,
    budget: number,
    rowCap = Infinity,
): { rows: Row[]; next: number | null } {
    let charged = 0;
    let index = cursor;
    for (; index < listed.length; index += 1) {
        const { bytes } = listed[index];
        if (index > cursor && (index - cursor >= rowCap || charged + bytes > budget)) {
            break;
        }
        charged += bytes;
    }
    return { rows: listed.slice(cursor, index), next: index < listed.length ? index : null };
}

/** The message ids of a stored source list, which the store does not check the shape of. */
function sourceIds(sources: unknown): string[] {
    return storedMemorySources(sources).map(({ messageId }) => messageId);
}

/** The first source position, resolved against current messages when `positions` is supplied. */
function firstSourceIndex(
    sources: unknown,
    positions?: ReadonlyMap<string, number>,
    greeting?: unknown,
): number | null {
    if (storedMemoryGreeting(greeting)) return -1;
    let first: number | null = null;
    for (const source of Array.isArray(sources) ? sources : []) {
        const index: unknown = isPlainObject(source)
            ? positions
                ? positions.get(source.messageId as string)
                : source.index
            : null;
        if (Number.isSafeInteger(index) && (first === null || (index as number) < first)) {
            first = index as number;
        }
    }
    return first;
}

type PositionRequest = { hit: { sourceIndex: number | null }; sources: unknown };

/** Recording indexes survive prefix deletions. Resolve just this round's citations against today's chat. */
function resolveSourceIndexes(store: ResourceStore, characterId: string, chatId: string, pending: PositionRequest[]) {
    const ids = new Set<string>();
    for (const { sources } of pending) {
        for (const source of Array.isArray(sources) ? sources : []) {
            if (isPlainObject(source) && typeof source.messageId === "string") ids.add(source.messageId);
        }
    }
    if (!ids.size) return;
    const indexes = store.readMessageIndexes(characterId, chatId, ids);
    for (const { hit, sources } of pending) hit.sourceIndex = firstSourceIndex(sources, indexes);
}

/** Per-code-point lowercase, with each resulting code unit mapped to its original code point's start. */
function lowerFindText(value: string): { text: string; offsets: number[] } {
    let text = "";
    let offset = 0;
    const offsets: number[] = [];
    for (const point of value) {
        const lower = point.toLowerCase();
        text += lower;
        for (let index = 0; index < lower.length; index += 1) {
            offsets.push(offset);
        }
        offset += point.length;
    }
    return { text, offsets };
}

/** A bounded display field, with neither edge cutting between the halves of a surrogate pair. */
function findTextWindow(value: unknown, start = 0, max: number = MEMORY_FIND_EXCERPT_CHARS): string {
    if (typeof value !== "string") {
        return "";
    }
    const splitsPair = (index: number) =>
        index > 0 &&
        value.charCodeAt(index - 1) >= 0xd800 &&
        value.charCodeAt(index - 1) <= 0xdbff &&
        value.charCodeAt(index) >= 0xdc00 &&
        value.charCodeAt(index) <= 0xdfff;
    start = Math.max(0, Math.min(start, value.length - max));
    if (splitsPair(start)) {
        start -= 1;
    }
    let end = Math.min(value.length, start + max);
    if (splitsPair(end)) {
        end -= 1;
    }
    return value.slice(start, end);
}

/** A plain substring match's excerpt, centered on its original position even when lowercase expands. */
function findExcerpt(value: unknown, query: string): string | null {
    if (typeof value !== "string") {
        return null;
    }
    const lowered = lowerFindText(value);
    const index = lowered.text.indexOf(query);
    if (index < 0) {
        return null;
    }
    const start = lowered.offsets[index];
    const end = lowered.offsets[index + query.length] ?? value.length;
    return findTextWindow(value, start - Math.floor(Math.max(0, MEMORY_FIND_EXCERPT_CHARS - (end - start)) / 2));
}

/** Title and aliases share one hit. Each matching section, relationship or entry adds one up to the cap. */
function findPageHits(
    id: string,
    page: unknown,
    query: string,
    pageTitles: ReadonlyMap<string, string>,
): StructuredMemoryFindHit[] {
    if (!isPlainObject(page)) {
        return [];
    }
    const title = findTextWindow(page.title);
    const hits: StructuredMemoryFindHit[] = [];
    for (const field of [page.title, ...(Array.isArray(page.aliases) ? page.aliases : [])]) {
        const excerpt = findExcerpt(field, query);
        if (excerpt !== null) {
            hits.push({ kind: "page", id, title, heading: null, excerpt });
            break;
        }
    }
    for (const section of Array.isArray(page.sections) ? page.sections : []) {
        if (!isPlainObject(section)) {
            continue;
        }
        const excerpt = findExcerpt(section.body, query);
        if (excerpt !== null) {
            hits.push({ kind: "page", id, title, heading: findTextWindow(section.heading), excerpt });
            if (hits.length === MEMORY_FIND_HITS_MAX) {
                break;
            }
        }
    }
    if (hits.length < MEMORY_FIND_HITS_MAX && Array.isArray(page.relationships)) {
        for (const rel of page.relationships) {
            if (!isPlainObject(rel) || !isPlainObject(rel.target) || typeof rel.standing !== "string") {
                continue;
            }
            let label: string;
            if (rel.target.kind === "page" && typeof rel.target.pageId === "string") {
                label =
                    pageTitles.get(rel.target.pageId) ??
                    (typeof rel.target.fallbackName === "string" ? rel.target.fallbackName : rel.target.pageId);
            } else if (rel.target.kind === "name" && typeof rel.target.name === "string") {
                label = rel.target.name;
            } else {
                continue;
            }
            const excerpt = findExcerpt(`${label}: ${rel.standing}`, query);
            if (excerpt !== null) {
                hits.push({
                    kind: "page",
                    id,
                    title,
                    heading: "relationships",
                    excerpt,
                    ...(typeof rel.id === "string" ? { relationshipId: rel.id } : {}),
                });
                if (hits.length === MEMORY_FIND_HITS_MAX) {
                    break;
                }
            }
        }
    }
    if (Array.isArray(page.entries)) {
        for (const entry of page.entries) {
            if (hits.length >= MEMORY_FIND_HITS_MAX) break;
            if (
                !isPlainObject(entry) ||
                typeof entry.label !== "string" ||
                typeof entry.text !== "string" ||
                typeof entry.slot !== "string" ||
                typeof entry.id !== "string"
            )
                continue;
            const excerpt = findExcerpt(`${entry.label}: ${entry.text}`, query);
            if (excerpt !== null)
                hits.push({ kind: "page", id, title, heading: entry.slot, excerpt, entryId: entry.id });
        }
    }
    return hits;
}

/** An event names a page through participants, state, knowledge (including knowers), or relationships. */
function eventNamesPage(event: Record<string, unknown>, pageId: string): boolean {
    return (
        (Array.isArray(event.participants) && event.participants.includes(pageId)) ||
        (Array.isArray(event.stateChanges) &&
            event.stateChanges.some((item) => isPlainObject(item) && item.pageId === pageId)) ||
        (Array.isArray(event.knowledge) &&
            event.knowledge.some(
                (item) =>
                    isPlainObject(item) &&
                    (item.pageId === pageId || (Array.isArray(item.knowers) && item.knowers.includes(pageId))),
            )) ||
        (Array.isArray(event.relationshipShifts) &&
            event.relationshipShifts.some(
                (item) => isPlainObject(item) && (item.from === pageId || item.to === pageId),
            ))
    );
}

/**
 * What `event` says of `pageId` for that page's view. A knowledge item counts when the page learned it
 * or is one of a secret's knowers; a shift counts in either direction. Lists and texts are bounded as
 * `StructuredMemoryPageMention` says, whatever a restored record holds.
 */
function pageMention(event: Record<string, unknown>, pageId: string): StructuredMemoryPageMention {
    const { factChars, labelChars, knowledgePerEvent, relationshipShiftsPerEvent } = STRUCTURED_MEMORY_LIMITS;
    const items = (value: unknown) => (Array.isArray(value) ? value.filter(isPlainObject) : []);
    const knowledge = items(event.knowledge)
        .flatMap((item): StructuredMemoryPageMention["knowledge"] => {
            const knowers = Array.isArray(item.knowers) ? item.knowers : [];
            const stance = MEMORY_KNOWLEDGE_STANCES.find((known) => known === item.stance);
            return stance !== undefined && (item.pageId === pageId || knowers.includes(pageId))
                ? [{ fact: findTextWindow(item.fact, 0, factChars), stance, secret: knowers.length > 0 }]
                : [];
        })
        .slice(0, knowledgePerEvent);
    const shifts = items(event.relationshipShifts)
        .flatMap(({ from, to, direction, note }): StructuredMemoryPageMention["shifts"] =>
            typeof from === "string" && typeof to === "string" && (from === pageId || to === pageId)
                ? [
                      {
                          from,
                          to,
                          direction: findTextWindow(direction, 0, labelChars),
                          note: findTextWindow(note, 0, factChars),
                      },
                  ]
                : [],
        )
        .slice(0, relationshipShiftsPerEvent);
    const storyTime = isPlainObject(event.storyTime) ? findTextWindow(event.storyTime.text, 0, labelChars) : "";
    return { grade: Number.isSafeInteger(event.grade) ? (event.grade as number) : null, storyTime, knowledge, shifts };
}

function findFactHits(id: string, fact: unknown, query: { q: string } | { page: string }): StructuredMemoryFindHit[] {
    if (!isPlainObject(fact) || typeof fact.fact !== "string" || !Array.isArray(fact.holders)) return [];
    const visibility = MEMORY_FACT_VISIBILITIES.find((known) => known === fact.visibility);
    if (!visibility) return [];
    const holders = fact.holders.flatMap((holder): MemoryFactHolder[] => {
        if (!isPlainObject(holder) || typeof holder.pageId !== "string") return [];
        const stance = MEMORY_KNOWLEDGE_STANCES.find((known) => known === holder.stance);
        return stance
            ? [
                  {
                      pageId: holder.pageId,
                      stance,
                      ...(typeof holder.sinceEventId === "string" ? { sinceEventId: holder.sinceEventId } : {}),
                  },
              ]
            : [];
    });
    const subjectPageId = typeof fact.subjectPageId === "string" ? fact.subjectPageId : undefined;
    const excerpt =
        "q" in query
            ? findExcerpt(fact.fact, query.q)
            : subjectPageId === query.page || holders.some(({ pageId }) => pageId === query.page)
              ? findTextWindow(fact.fact)
              : null;
    return excerpt === null
        ? []
        : [
              {
                  kind: "fact",
                  id,
                  fact: fact.fact,
                  visibility,
                  holders,
                  ...(subjectPageId ? { subjectPageId } : {}),
                  excerpt,
              },
          ];
}

/** A thread hit when its `who` names the page. */
function findThreadHits(id: string, thread: unknown, pageId: string): StructuredMemoryFindHit[] {
    if (!isPlainObject(thread) || !Array.isArray(thread.who) || !thread.who.includes(pageId)) {
        return [];
    }
    const state = MEMORY_THREAD_STATES.find((known) => known === thread.state);
    return state === undefined ? [] : [{ kind: "thread", id, title: findTextWindow(thread.title), state }];
}

/**
 * One hit per event; text excerpts prefer summary, then key lines, then the already displayed title. A
 * page lookup's hit carries what the event says of that page.
 */
function findEventHits(
    id: string,
    event: unknown,
    query: { q: string } | { page: string },
    pending: PositionRequest[],
): StructuredMemoryFindHit[] {
    if (!isPlainObject(event)) {
        return [];
    }
    let excerpt: string | null = null;
    let mention: StructuredMemoryPageMention | undefined;
    if ("page" in query) {
        if (eventNamesPage(event, query.page)) {
            excerpt = "";
            mention = pageMention(event, query.page);
        }
    } else {
        excerpt = findExcerpt(event.summary, query.q);
        for (const line of Array.isArray(event.keyLines) ? event.keyLines : []) {
            if (excerpt !== null) {
                break;
            }
            if (isPlainObject(line)) {
                excerpt = findExcerpt(line.text, query.q);
            }
        }
        excerpt ??= findExcerpt(event.title, query.q);
    }
    if (excerpt === null) return [];
    const hit = {
        kind: "event" as const,
        id,
        title: findTextWindow(event.title),
        sourceIndex:
            "page" in query
                ? storedMemoryGreeting(event.greeting)
                    ? -1
                    : null
                : firstSourceIndex(event.sources, undefined, event.greeting),
        excerpt,
        ...(mention ? { mention } : {}),
    };
    if ("page" in query && hit.sourceIndex === null) pending.push({ hit, sources: event.sources });
    return [hit];
}

/** The id of the record `edit` addresses. */
function editedRecordId(edit: Exclude<StructuredMemoryEdit, { kind: "threadAdd" | "factAdd" }>): string {
    if ("factId" in edit) return edit.factId;
    switch (edit.kind) {
        case "thread":
            return edit.threadId;
        case "event":
        case "eventText":
        case "eventRelease":
            return edit.eventId;
        default:
            return edit.pageId;
    }
}

/** A round's chat, memory revision, cursor, and a reader for records admitted by its metadata listing. */
type RoundRead = {
    characterId: string;
    chatId: string;
    revision: string;
    logGeneration: number;
    cursor: number;
    read: <K extends StructuredMemoryRecordKind>(kind: K, id: string) => StructuredMemoryRecordOf[K];
};

/**
 * The per-chat structured memory routes (`shared/structuredMemory.ts`):
 *
 * - `GET /api/memory/structured/:characterId/:chatId`: the table of contents, answered
 *   `StructuredMemoryContentsAnswer`, with `adoption`, what the panel offers for the chat's stored HypaV3
 *   summaries as the server sees them, `rebuild`, the chat's rebuild if it holds one, `recordedLanguage`,
 *   the language of the newest recorded run, one record read, and `health`, the chat's health entry as the
 *   health route answers it. Health is `"unavailable"` when live pages, events, facts and runs exceed
 *   `MEMORY_HEALTH_ROUND_BYTES` in stored bytes; 404 `chatGone`. Pages in the trash are listed apart
 *   (`trash`), so every round and route that starts from `pages` leaves them out; the record route still
 *   reads one by id. The lists omit row sizes and fact text. `trashBytes` counts the stored bytes of
 *   trashed pages, including history. `unsupportedPages` and `overBudgetPages`
 *   list live flagged and over-budget pages in contents order, computed in SQLite
 *   without parsing records whenever live pages alone fit the health budget (`overBudgetPages` is
 *   omitted when empty). Otherwise the lists are empty
 *   with `unsupportedPagesUnavailable: true`. When health is available, `pendingPatchStatus` counts
 *   actionable and held active pending events by reading only marked events and their distinct target
 *   pages, without messages. Events with only permanently deleted targets count as neither.
 *   `view=export` answers only the revision and row presence for chat files (`StructuredMemoryFileSummary`).
 *   With `writer=omit` a title reader skips the optional bound writer check.
 * - `GET /api/memory/structured/:characterId/:chatId/records/:kind/:id`: one record as stored, answered
 *   `StructuredMemoryRecordAnswer`; 400 for an unknown kind, 404 `chatGone` or `recordGone`. With
 *   `sceneBudget=1` a scene page also carries `sceneBudget`, its required-lane line counted by the chat's
 *   bound tokenizer (`savedSceneBudget`), and is answered without it when no count can be made. With
 *   `sceneBudget=only` the answer is `{ revision, sceneBudget }` without `data`, after the same refusals:
 *   the record's revision and that count, `sceneBudget: null` when no count can be made or the record is
 *   not a scene page.
 * - `GET /api/memory/structured/:characterId/:chatId/package?cursor=N&revision=R`: one round of the
 *   list of the chat's pages followed by its events, in contents order from position `cursor` (default
 *   0), answered `StructuredMemoryPackageRound`. Records are sent whole. Each is charged its stored
 *   bytes: a round's first record is served whatever its size, and the round stops before the record
 *   that would pass `packageRoundBytes`. `next` is null when the list is done, and a cursor past its
 *   end answers empty lists. 400 for a cursor that is not a non-negative safe integer, 404 `chatGone`,
 *   and 409 `{ error, revision }` when `revision` is given and is not the current token, compared
 *   whole.
 * - `GET /api/memory/structured/:characterId/:chatId/coverage?cursor=N&revision=R`: one round of the
 *   list of the chat's events followed by its runs that are not `recorded`, in contents order, answered
 *   `StructuredMemoryCoverageRound`: message and greeting citations, with no error or source text. An
 *   event includes its normalized `greeting` and `greetingKept`; a run says whether it read the greeting.
 *   Events also carry message sources as `storedMemorySources` reads them (malformed entries dropped, a
 *   partial anchor unanchored), and `keptState` and `rerecord` as stored: the tab reconciles
 *   them with the messages it holds, so this reads no chat. The list comes from the contents, so a
 *   recorded run's body is never read. Bytes, `cursor`, `revision`, and the refusals work as in the
 *   package round. With direction/limit, `next` is the event seq cursor and `runsNext` separately
 *   continues the initial window's unrecorded runs via `runsCursor`, without rereading events.
 *   Timeline requests `eventsOnly=1` on windows to skip runs and their continuation entirely.
 * - `GET /api/memory/structured/:characterId/:chatId/story?cursor=N&revision=R`: one round of the chat's
 *   events in contents order, including retracted events, answered `StructuredMemoryStoryRound`: each
 *   event's id, summary, story time, participants, and optional grade as stored, without cutting or
 *   normalizing. Title, status, and order are not repeated: the tab joins by id with the coverage facts
 *   it holds. Rounds charge stored bytes like the package round. Bytes, `cursor`, `revision`, and
 *   refusals work as in the package round. Without `ids`, either `direction` or `limit` selects a seq
 *   window as on coverage. Explicit `ids` on story, threads, and facts use the same byte budget.
 *   Cursor and next are positions in the deduplicated request list, skipping missing ids.
 * - `GET /api/memory/structured/:characterId/:chatId/relationships?cursor=N&revision=R`: bounded
 *   relationship shifts of non-retracted events, in storage order. Charges stored bytes through
 *   `roundOf` before reading bodies. Skips events without valid shifts; `next` still advances over
 *   those rows. Titles, story time, direction and notes are bounded display text. Source indexes
 *   resolve against the current chat (-1 for greetings, null when unknown). Same revision fencing
 *   and package round byte budget as `/find`.
 * - `GET /api/memory/structured/:characterId/:chatId/relationship-standings?cursor=N&revision=R`
 *   returns current standings from live character pages in storage order, skipping suppressed entries.
 *   Pages without structured relationships supply visible legacy relationship lines, whose names match
 *   live pages by title or stored alias: a round with such a page reads every live page's aliases once.
 *   The package round's byte budget and cursor apply to character pages, including those yielding no
 *   standings.
 * - `GET /api/memory/structured/:characterId/:chatId/find?cursor=N&revision=R`: exactly one of `q` (trimmed,
 *   1..MEMORY_FIND_QUERY_CHARS characters) and `page` (a resource id), otherwise 400. Text search walks
 *   live pages, events, then facts. Page lookup walks events, threads, then facts. Both use contents
 *   order within each kind and skip retracted events before charging bytes or reading records.
 *   Plain substring matching lowercases per code point. Pages give one title/alias hit together, then
 *   one per matching section body, relationship (target and standing) or entry (label and text). Events
 *   give one hit, preferring summary, key lines, then title. Facts match their text.
 *   Page lookup matches participants, state pageIds, knowledge pageIds/knowers and relationship from/to,
 *   with an empty excerpt and a `mention` (`pageMention`), then threads whose `who` names the page and
 *   facts with that subject or holder. `StructuredMemoryFindRound` includes the whole text of a fact hit.
 *   Excerpts are capped at MEMORY_FIND_EXCERPT_CHARS and center on the first text match mapped to
 *   original offsets, with no split surrogate pairs. A page adds
 *   at most MEMORY_FIND_HITS_MAX hits; a round ends after the row that reaches that cap, with next at
 *   the following row (null at the end), so an answer has fewer than twice the cap. A page lookup with
 *   `view=recent` can keep scanning one kind within the byte budget, returning only its newest hits and
 *   signaling omitted events with `more`. Older clients still receive every hit across rounds. Stored bytes,
 *   cursor, revision, and refusals work as in the package round; keep the same query on every round.
 * - `GET /api/memory/structured/:characterId/:chatId/runs?cursor=N&revision=R&logGeneration=G`: one round of the chat's
 *   runs, newest first, answered `StructuredMemoryRunsRound`, each without `input` and the two
 *   settings digests. A round also stops at `MEMORY_RUNS_ROUND_ROWS` runs. Cursor 0 starts at the
 *   newest run; otherwise it is the inclusive starting `seq`, descending. `next` is the first unserved
 *   older seq, or null when done. `total` counts all the chat's runs. Only this kind's metadata is read,
 *   stopping in SQL at the row or byte budget. Bytes, `revision`, and refusals work as in the package round.
 *   Both list views and `GET .../runs/:runId` return `logGeneration` and refuse a stale supplied generation with 409.
 *   Log details omit `patches` and `patchInput`, which plain `/runs` retains for export.
 * - `GET /api/memory/structured/:characterId/:chatId/threads?cursor=N&revision=R`: one round of the chat's
 *   threads, in ascending storage order, whole as stored, answered `StructuredMemoryThreadsRound`: what
 *   a chat file takes beside the package rounds. Cursor is the inclusive starting `seq` (0 starts the
 *   list); `next` is the first unserved seq, or null when done. Only thread metadata is read, stopping
 *   in SQL at the byte budget. Bytes, `revision`, and refusals work as in the package round. A cursor
 *   past the end of a seq-cursored list answers an empty list and null `next`.
 * - `GET /api/memory/structured/:characterId/:chatId/facts?cursor=N&revision=R` returns whole fact
 *   records and rebuild status (`StructuredMemoryFactsRound`). It uses the threads route's ascending
 *   seq cursor and byte budget, or a position cursor with 1 to 20 explicit `ids` as on story.
 *   With `sceneParticipants=1`, cursor zero includes the current scene's participant IDs.
 * - `POST /api/memory/structured/revisions` `{ chats: { characterId, chatId }[] }`: at most
 *   `MEMORY_REVISION_CHATS_MAX` chats' memory revisions, answered `StructuredMemoryRevisionsAnswer`, by
 *   position. An entry is null unless the algorithm is selected, the chat exists, its stored `hypaV3Data`
 *   holds no summaries, and it has an event row: what a whole read projects. It reads no message, so a
 *   plugin read that finds nothing new costs this request alone. 400 for a body of another shape, a list
 *   past the cap, or an id that is not a resource id. The body is read after authentication and capped at
 *   256 KiB.
 * - `POST /api/memory/structured/health` `{ chats: { characterId, chatId }[] }`: at most
 *   `MEMORY_HEALTH_CHATS_MAX` chats' health entries (`StructuredMemoryHealthEntry`), answered
 *   `StructuredMemoryHealthAnswer`: a prefix of the request, by position, null for a chat that does not
 *   exist. Each chat is charged the stored bytes of its live pages, events, facts and runs. A chat over
 *   `MEMORY_HEALTH_ROUND_BYTES` answers `"unavailable"` without a scan or charge, and the round continues.
 *   After at least one entry, the list stops before the chat whose charge would take the scan past that
 *   budget, so a tab asks again from there. Live tables only, pages in the trash left out, and no message
 *   read: what the memory health badge shows for the pinned chats and the open one. Refusals and the
 *   body cap are the revisions route's.
 * - `GET /api/memory/structured/:characterId/:chatId/projection`: the chat's projection as a whole read
 *   would overlay it, reconciled against its stored messages, answered
 *   `StructuredMemoryProjectionAnswer`; `hypaV3Data` is null for a chat that read leaves as stored, and
 *   `revision` too under another algorithm, which reads no memory table. Stored events over
 *   `packageRoundBytes` are 413 `{ error, reason: "tooLarge" }` before any message is read. 404 `chatGone`.
 * - `GET /api/memory/structured/:characterId/:chatId/chapters` answers `StructuredMemoryChaptersAnswer`:
 *   the current memory revision and well-shaped chapters in storage order. 404 `chatGone`, or 413
 *   `tooLarge` if the chapters' total stored bytes exceed `packageRoundBytes`, checked before reading bodies.
 * - `GET /api/memory/structured/:characterId/:chatId/chapters/cost` counts the eligible chapter units
 *   (`StructuredMemoryChapterCostAnswer`) from stored events, chapters and writer settings. 404 `chatGone`.
 * - `POST /api/memory/structured/:characterId/:chatId/chapters/remove` accepts `{ ids }`, 1 to 256
 *   resource ids under the 64 KiB edit body cap. Other shapes or invalid ids are 400. After the epoch,
 *   fence and maintenance checks, it removes matching rows and answers `StructuredMemoryChapterRemoveAnswer`
 *   with the number removed (possibly zero). 404 `chatGone`, 409 `fenced`. The memory revision stays.
 * - `POST /api/memory/structured/:characterId/:chatId/trash/prune` `{ revision, mode, maxAgeDays? }`
 *   permanently removes trashed pages and their history. `all` empties the trash and `olderThan`
 *   requires an age of 1 to 3650 days. Answers `StructuredMemoryTrashPruneAnswer` after the epoch,
 *   fence, maintenance and revision checks. The revision moves only when a page is removed.
 * - `POST /api/memory/structured/:characterId/:chatId/edits` `{ revision, edit }`: one person's edit
 *   (`StructuredMemoryEdit`, `server/src/prompt/memory/structured/edits.ts`), answered
 *   `StructuredMemoryEditAnswer`. Admission checks ids, the body, then the edit shape (`parseMemoryEdit`,
 *   including blank or over-long section and event text) before the epoch and fence; only then is the record read,
 *   edited, and written. An edit that changes nothing still names a revision, so a stale one is refused
 *   like any other. An event's repair reads the chat as stored, a `retract` excepted, which reads none.
 *   A `sectionKeep` clears the unsupported flag and retracted provenance using contents' event statuses,
 *   optionally marks it user-corrected for a rebuild, and changes no body, timestamp, or history.
 *   A `sectionRelease` takes that mark off and changes nothing else.
 *   A `sectionAdd` appends a user-corrected section with empty evidence and an `edit` history entry
 *   with no prior text or event; scene pages, existing headings, and full pages refuse it. Characters
 *   accept only missing fixed slots other than relationships. A `sectionDelete` keeps the removed
 *   section's content and marks in an `edit` entry and refuses scene pages.
 *   An `eventText` changes only title, summary, and `userCorrected`, refusing retracted events; an
 *   `eventRelease` removes only the mark, including on retracted events. Neither reads the chat or
 *   reconciles evidence.
 *   A `thread` edit can change title, state, or reminder. A title is trimmed, non-blank, and at most
 *   `threadTitleChars` long. A rename that leaves the thread unresolved or a reopen refuses 400 if
 *   another unresolved thread uses the same title after trimming and lowercasing. This refusal and
 *   the same collision on `threadAdd` return `{ error, reason: "duplicateThreadTitle" }`.
 *   A `threadAdd` names no record: it reads contents and writes an open thread with no opening event
 *   (`addedThread`), refusing 400 a `who` id that is not a live non-scene page, a title an unresolved
 *   thread goes by, and a chat where `chatAdoptionHold` waits for a choice, in the same synchronous step
 *   as the write.
 *   `factAdd` creates a user-corrected fact, refusing 400 while adoption waits or at the fact limit. The
 *   chat's first also stores the facts only its old events hold (`factsFromEvents`), and edits the one of
 *   its own text rather than adding a second.
 *   `factEdit` marks a correction. Both check subject and holder ids against live non-scene pages.
 *   `factLock`, `factSuppress`, `factKeep` and `factRelease` use `applyFactEdit`. `factDelete` removes
 *   the record and returns null for its data.
 *   400 for a malformed edit or one the record refuses, a page in the trash included, 404 `chatGone` or
 *   `recordGone` (a heading the page lacks too), 409 `{ error, reason: "fenced" }` while `fenced` holds,
 *   409 `{ error, reason: "changed" }` when a `keep` names a state the chat has left, and
 *   409 `{ error, revision }` when `revision` is not the current token. The body is read after
 *   authentication and capped at 64 KiB.
 * - `POST /api/memory/structured/:characterId/:chatId/events/remove` `{ revision, ids, orphans? }`: removes the
 *   retracted events `ids` name for good (1 to `MEMORY_REMOVE_EVENTS_MAX` resource ids), answered
 *   `StructuredMemoryRemoveEventsAnswer` (`removeRetractedEvents` in
 *   `server/src/prompt/memory/structured/reconcile.ts`). A retracted event is what keeps the writer from
 *   recording its messages again, so their messages still in the chat read as unrecorded afterwards; the
 *   panel asks first. With `orphans: true`, retracted events still citing any stored message or a greeting
 *   while the chat has one are skipped, checked against the authoritative transcript in the write's step.
 *   The optional flag must be boolean. Unknown and skipped ids count for nothing; even if none are removed,
 *   the request names a revision, so a stale one is refused. A chat this leaves with no live page, event,
 *   thread or fact declines adoptable HypaV3 summaries in the same write, or removal would bring the adoption
 *   choice back and hold recording. 400 for a body of another shape or an event that is not retracted,
 *   404 `chatGone`, 409 `{ error, reason: "fenced" }` while `fenced` holds, and 409 `{ error, revision }`
 *   when `revision` is not the current token. The body is capped at 64 KiB.
 * - `POST /api/memory/structured/:characterId/:chatId/revert` `{ revision, pageId, historyId }`: a person's
 *   undoing of one writer's change of a section (`revertChange`, `structured/pages.ts`), answered
 *   `StructuredMemoryRevertAnswer`, with the events after the change's own that are not retracted. A change
 *   already undone, which is what a repeat finds, answers `reverted: false` and goes through as an empty
 *   change set, so a stale one is still refused. The restored evidence can leave a section with only
 *   retracted events behind it, which flags it (`flagUnsupportedSections`). 400 for a body of another
 *   shape, an entry that is no writer's change of a section, a section the page has no room for, or a
 *   page in the trash, 404 `chatGone` or `recordGone` (an entry the bounded history lost too), 409
 *   `{ error, reason: "fenced" }` while `fenced` holds, 409 `{ error, reason: "superseded" }` when a later
 *   change of the section stands on this one or a compaction's patch left the history, and 409
 *   `{ error, revision }` when `revision` is not the current token. The body is read after authentication
 *   and capped at 64 KiB.
 * - `POST /api/memory/structured/:characterId/:chatId/page-tools` `{ revision, tool }`: one person's tool over a page
 *   as a whole (`StructuredMemoryPageTool`, `applyPageTool` in `server/src/prompt/memory/structured/pages.ts`): to the
 *   trash and back, deleted for good, merged into another page of its type, split into two, renamed, or given a
 *   replacement alias list, or a new page of any type but the scene (a note when `type` is absent) created with one
 *   user-corrected section and user naming preserved through a rebuild; a character's section is one of its fixed
 *   slots. A create has no evidence and a whole-page `create` history entry with no event. The tool is answered
 *   `StructuredMemoryPageToolAnswer` with the page the tab shows next, null after a purge.
 *   A merge moves references in events, threads, and live pages in the same write, which reads the chat's events
 *   and threads; a restored page is flagged against the events as they stand (`flagUnsupportedSections`). A tool that
 *   changes nothing, a trash of a trashed page or a restore of a live one, still names a revision. 400 for a malformed
 *   tool or one the pages refuse (the scene page, a trashed page in a merge, split, rename, or alias edit, two types, a
 *   joined section or a page past its limit, a title or alias another live page of the type goes by). A create also
 *   refuses 400 while `chatAdoptionHold` waits for a choice on HypaV3 summaries, so creating a page cannot silently
 *   clear that choice. This check and the write share the synchronous step after the epoch and fence checks.
 *   404 `chatGone` or `recordGone`, 409 `{ error, reason: "fenced" }` while `fenced` holds, and 409 `{ error, revision }` when
 *   `revision` is not the current token. The body is read after authentication and capped at 64 KiB.
 * - `POST /api/memory/structured/:characterId/:chatId/import` `{ revision, files: { path, text }[] }`: gives a chat the
 *   records of a Markdown package the tab unzipped, answered `StructuredMemoryImportAnswer`. The files are read back by
 *   the package's grammar (`server/src/prompt/memory/structured/importPackage.ts`), each record's shape by
 *   `parseRestoredRecords` in `server/src/prompt/memory/structured/restore.ts`, and what a file gets wrong refuses that
 *   file, or one event of the timeline, and is listed; what stands goes in one write at the client's `revision`. From
 *   parsing through the epoch, fence, and emptiness checks to that write there is no await, so another request cannot
 *   enter between admission and the write. Like a restore it takes only a chat with no row of any kind, trash and runs
 *   included, and not one that waits for a choice on its HypaV3 summaries (`chatAdoptionHold`): those, and files with
 *   no record, answer `imported: false` and write nothing. Add-only import is refused because copies keep ids
 *   (`server/src/prompt/memory/structured/inherit.ts`): accepting a page beside a refused, different event of the same
 *   id would bind them. Importing even one page into a held chat would also clear its adoption hold without a choice.
 *   400 for a body of another shape or a record the store refuses, 404 `chatGone`, 409 `{ error, reason: "fenced" }`
 *   while `fenced` holds, and 409 `{ error, revision }` when `revision` is not the current token. The body is read
 *   after authentication and capped at `restoreBodyBytes`, 413 past it.
 * - `POST /api/memory/structured/:characterId/:chatId/inherit` `{ sourceChatId }`: gives a copied or
 *   branched chat the records of the character's chat it came from, as far as its messages support them
 *   (`structured/inherit.ts`), answered `StructuredMemoryInheritAnswer`. The server builds them from the
 *   source chat, whose runs stay behind, and the tab sends no record. The record write and the copy of
 *   chapters whose events all crossed and are unclaimed in the target commit in one transaction.
 *   A target that already holds a memory record, trash included, answers `inherited: false` and writes nothing.
 *   This target-row check precedes reading the source chat: a repeat answers 200 `inherited: false`
 *   even when the source is gone, while an empty target with a missing source answers 404 `chatGone`.
 *   A source's decline of adoption crosses in the write that takes its records, also with no record to take,
 *   so a copy of a declined chat is not held; a repeat finds it there and writes nothing. `inherited` says
 *   whether any page, event, thread or fact crossed. Even a source with facts alone can answer true.
 *   400 for a `sourceChatId` that is no id or is the chat itself,
 *   404 `chatGone` for either chat, and 409 `{ error, reason: "fenced" }` while `fenced` holds for the new
 *   chat. The source chat is not fenced. The body is read after authentication and capped at 64 KiB.
 * - `POST /api/memory/structured/:characterId/:chatId/restore` `{ pages, events, threads, facts? }` gives an
 *   imported chat the records its file held, answered `StructuredMemoryRestoreAnswer`. It is the one route
 *   beside the import that writes records the tab sent, so it takes only their whole shape
 *   (`structured/restore.ts`) and only a chat with no rows: a chat that holds a row of any kind, trash and
 *   runs included, and a request with no record answer `restored: false` and write nothing. Sources are not
 *   compared with the chat's messages, and a run never gets through. No decline is in a file, and a decline
 *   the chat holds stays. 400 for a body of another shape or a record the store refuses, 404 `chatGone`, and
 *   409 `{ error, reason: "fenced" }` while `fenced` holds. The body is read after authentication and capped
 *   at `restoreBodyBytes`, 413 past it.
 * - `POST /api/memory/structured/:characterId/:chatId/adopt`, with no body: turns the summaries of the
 *   chat's stored `hypaV3Data` into events, with no model call (`structured/adopt.ts`), answered
 *   `StructuredMemoryAdoptAnswer`. The server reads the chat as stored, and the tab sends nothing. It
 *   writes no run and leaves `hypaV3Data` as it is. A chat with a live page, event, thread or fact,
 *   a previous decline or no adoptable summaries answers `adopted: 0` and writes nothing. Runs and
 *   trashed pages alone still allow adoption (`allowsAdoption`). The fence covers a pending run's task.
 *   404 `chatGone`, and 409 `{ error, reason: "fenced" }` while `fenced` holds.
 * - `POST /api/memory/structured/:characterId/:chatId/decline`, with no body: a person's lasting no to
 *   adopting the chat's stored summaries, so the writer starts from the oldest turn, answered
 *   `StructuredMemoryDeclineAnswer`. Only a chat that waits for that choice (`chatAdoptionHold`) writes,
 *   and the write moves the memory revision; any other answers `declined: false` and writes nothing, which
 *   is what a repeat finds. 404 `chatGone`, and 409 `{ error, reason: "fenced" }` while `fenced` holds.
 * - `POST /api/memory/structured/:characterId/:chatId/reset-summaries`, with no body: empties the stored
 *   `hypaV3Data` of an adopted chat, answered `StructuredMemoryResetAnswer`, so a whole read overlays the
 *   projection from then on. It takes a chat that has not declined, holds an event adopted from the
 *   summaries or rebuilt over one, and holds real summaries (`resettable`, which the contents route
 *   answers too); any other answers `reset: false` and writes nothing. A chat write at the chat's stored revision, unlike every
 *   other route here, so the change feed publishes it and other tabs let their held summaries go; the
 *   memory revision stays. 404 `chatGone`, and 409 `{ error, reason: "fenced" }` while `fenced` holds.
 * - `GET /api/memory/structured/:characterId/:chatId/cost?mode=rebuild|fresh|backfill|record&turns=1|2&through=ID`:
 *   what a rebuild, a fresh rebuild, a backfill, or a press of record now through `through` would
 *   cost, reading only, answered `StructuredMemoryCostAnswer`: an estimate, because a route has no job
 *   scope to reach a real tokenizer. A backfill with `omitUserMessages` on also answers `folds`, an
 *   upper bound on uncited user messages it may attach to live events, counted by stored status
 *   without hashing or reconciliation. 400 for another `mode` or `turns` or a `through` that is no id, 404 `chatGone`.
 * - `GET /api/memory/structured/default-prompts`: the writer's default analysis and patch frames as stored
 *   text, with their slots in place and no preset text, and the texts of each call's `format` and `rules`
 *   slots, answered `StructuredMemoryDefaultPromptsAnswer` (`structured/prompts.ts`). It names no chat and
 *   reads no store.
 * - `POST /api/memory/structured/:characterId/:chatId/held` `{ revision, action, id?, useReason? }`:
 *   manages held candidates at the memory revision. Promotion can create a page in the same write.
 *   A section citing a retracted event is flagged `unsupported` before the write.
 * - `POST /api/memory/structured/:characterId/:chatId/clear` `{ revision }`: a start over for a chat that
 *   has no turn left to record, answered `StructuredMemoryClearAnswer`. A fresh rebuild's command refuses
 *   such a chat, because a run needs a window, so its records would outlive every message they came from.
 *   This removes every page, event, thread, fact, trashed page and held candidate in one write and deletes the chapters with
 *   it, calls no model, and keeps the runs, which are the Log. A chat a fresh rebuild would call the model
 *   for (`rebuildCost` in the same synchronous step) is refused 409 `{ error, reason: "changed" }`: its
 *   start over is the command. With stored HypaV3 summaries still adoptable the write also declines them,
 *   or emptying the records would bring the adoption choice back and hold recording. A chat with no
 *   record answers `cleared: false` and writes nothing. 400 for a body of another shape, 404 `chatGone`,
 *   409 `{ error, reason: "fenced" }` while `fenced` holds, and 409 `{ error, revision }` when `revision`
 *   is not the current token.
 * - `POST /api/memory/structured/:characterId/:chatId/rebuild/abandon`, with `{ runId }`: ends the chat's
 *   rebuild with nothing written live, whatever stopped it, a hold and the memory toggle included,
 *   answered `StructuredMemoryAbandonAnswer`: the chat's task is cancelled and the run and what it staged
 *   go, and the memory revision stays. A chat with no run, which is what a repeat finds, answers
 *   `abandoned: false` and cancels nothing. A different run answers 409 `changed` without cancellation. 404 `chatGone`, and 409 `{ error, reason: "fenced" }` while
 *   a job holds the chat (`chatHeld`) or the chat is trashed.
 *
 * All are authenticated, rate-limited, and epoch-checked (412 `EpochMismatch`); 400 for an id that is
 * not a resource id, 503 (`Retry-After`) when the store is closed. Read-route ids and cursors are
 * checked before the epoch. The app makes every answer `no-store` and refuses them during shutdown.
 * The epoch check and the store reads run in one synchronous step, so a round is one snapshot;
 * separate rounds are tied together only by `revision`.
 * An edit's, a revert's, a page tool's, an import's, an inherit's, a restore's, an adoption's, a decline's,
 * a reset's, a chapter removal's, or an abandon's checks and its write share one such step too, after any
 * body is read, so nothing can take the chat between the fence and the write, and no writer of the source
 * chat comes between its reads. The fence covers a rebuild's run too, also while a stopped one waits.
 */
export function registerStructuredMemoryRoutes(
    app: Hono<AppEnv>,
    arg: {
        tokens: TokenCounter;
        store: ResourceStore;
        maintenance: MaintenanceGate;
        kinds: ResourceKindRegistry;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        packageRoundBytes: number;
        /** The cap of a restore's body, which holds at once what rounds read one at a time. */
        restoreBodyBytes: number;
        /**
         * Whether the chat is trashed or held by its task, a job, or its rebuild's run. This refuses an
         * edit, a revert, a page tool, an import, an inherit, a restore, an adoption, a decline, a reset,
         * or a chapter removal.
         */
        fenced: (characterId: string, chatId: string) => boolean;
        /** Whether a job holds the chat, which refuses abandoning its rebuild. */
        chatHeld: (characterId: string, chatId: string) => boolean;
        /** Ends the chat's queued and running task, so nothing writes a run that is going. */
        cancelTask: (characterId: string, chatId: string) => void;
    },
) {
    const {
        store,
        maintenance,
        kinds,
        auth,
        limiter,
        packageRoundBytes,
        restoreBodyBytes,
        fenced,
        chatHeld,
        cancelTask,
    } = arg;
    // A chat's greeting is its effective character's: the card it is pinned to, or its owner's current one.
    const characterKinds: CharacterKinds = {
        characters: kinds.get(RESOURCE_KIND.characters)!,
        versions: kinds.get(RESOURCE_KIND.characterVersions),
    };
    /**
     * A route's failure as its answer. A chat pinned to a character version snapshot that is gone is
     * 409 `{ error: "characterVersionGone", versionId }`, thrown before the route's memory write: a
     * route never treats such a chat as one without a greeting. Everything else is the store's answer.
     */
    const failureResponse = (c: Parameters<typeof storeErrorResponse>[0], error: unknown): Response =>
        error instanceof CharacterVersionGoneError
            ? c.json(characterVersionGoneBody(error.versionId), 409)
            : storeErrorResponse(c, error);
    const limitBody = limitedBody(MAX_EDIT_BODY_BYTES);
    const limitRevisionsBody = limitedBody(MAX_REVISIONS_BODY_BYTES);
    const limitRestoreBody = limitedBody(restoreBodyBytes);
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => {
        const denied = await auth.checkAuth(c);
        if (denied) {
            return denied;
        }
        await next();
    };

    app.get(`${STRUCTURED_MEMORY_PATH}/default-prompts`, limiter, authenticated, (c) => {
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        return compressedJson(c, defaultPrompts() satisfies StructuredMemoryDefaultPromptsAnswer);
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId`, limiter, authenticated, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            if (c.req.query("view") === "export") {
                const summary = store.memory.readFileSummary(characterId, chatId);
                return summary
                    ? c.json(summary satisfies StructuredMemoryFileSummary)
                    : c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            const contents = store.memory.readContents(characterId, chatId);
            if (!contents) {
                return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            const recorded = contents.runs.findLast((run) => isWriterRun(run) && run.result === "recorded");
            const {
                health,
                unsupportedPages,
                overBudgetPages: liveOverBudgetPages,
            } = store.memory.readContentsHealth(characterId, chatId, MEMORY_HEALTH_ROUND_BYTES)!;
            const unsupportedPagesUnavailable =
                contents.pages.reduce((bytes, page) => bytes + page.bytes, 0) > MEMORY_HEALTH_ROUND_BYTES;
            const overBudgetPages =
                health === "unavailable" && !unsupportedPagesUnavailable
                    ? store.memory.readOverBudgetPages(characterId, chatId)
                    : liveOverBudgetPages;
            return compressedJson(c, {
                revision: contents.revision,
                pages: contents.pages.map(withoutBytes),
                trash: contents.trash.map(withoutBytes),
                events: contents.events.map(withoutBytes),
                threads: contents.threads.map(withoutBytes),
                facts: contents.facts.map(withoutBytes),
                runs: contents.runs.map(withoutBytes),
                trashBytes:
                    contents.trash.length === 0 ? 0 : (store.memory.trashStats(characterId, chatId)?.trashBytes ?? 0),
                heldCandidates: contents.heldCandidates ?? [],
                adoption: {
                    adoptable: chatAdoptionHold(store, characterId, chatId, contents),
                    declined: contents.adoptionDeclined === true,
                    resettable: resettable(characterId, chatId, contents),
                },
                rebuild: store.memory.rebuild.status(characterId, chatId),
                recordedLanguage: (recorded && listedRecord(characterId, chatId, "runs", recorded.id).language) ?? null,
                health,
                unsupportedPages:
                    health === "unavailable" && !unsupportedPagesUnavailable
                        ? store.memory.readUnsupportedPages(characterId, chatId)
                        : unsupportedPages,
                ...(unsupportedPagesUnavailable ? { unsupportedPagesUnavailable: true as const } : {}),
                ...(overBudgetPages.length > 0 ? { overBudgetPages } : {}),
                ...(health === "unavailable"
                    ? {}
                    : { pendingPatchStatus: pendingPatchStatus(store, characterId, chatId, contents) }),
                writerBlockingReason:
                    c.req.query("writer") === "omit"
                        ? undefined
                        : writerBlockingReason(store, kinds, characterId, chatId),
            } satisfies StructuredMemoryContentsAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/records/:kind/:id`, limiter, authenticated, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        const kind = c.req.param("kind");
        const id = c.req.param("id");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId) || !isValidResourceId(id)) {
            return c.json({ error: "characterId, chatId, and id must be ids" }, 400);
        }
        if (!isRecordKind(kind)) {
            return c.json({ error: `kind must be one of ${MEMORY_RECORD_KINDS.join(", ")}` }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            const record = store.memory.readRecord(characterId, chatId, kind, id);
            if (!record) {
                const reason = store.chatRevision(characterId, chatId) === null ? "chatGone" : "recordGone";
                return c.json({ error: REFUSAL_TEXT[reason], reason }, 404);
            }
            const budgetMode = c.req.query("sceneBudget");
            // The saved page stays readable even when its token charge cannot be computed.
            const sceneBudget =
                kind === "pages" &&
                "type" in record.data &&
                record.data.type === "scene" &&
                (budgetMode === "1" || budgetMode === "only")
                    ? await savedSceneBudget(
                          store,
                          kinds,
                          arg.tokens,
                          characterId,
                          chatId,
                          record.data,
                          c.req.query("pluginModel"),
                          c.req.raw.signal,
                      ).catch(() => undefined)
                    : undefined;
            if (budgetMode === "only") {
                // The caller holds the record: only its revision and the count travel.
                return c.json({
                    revision: record.revision,
                    sceneBudget: sceneBudget ?? null,
                } satisfies Pick<StructuredMemoryRecordAnswer, "revision"> & {
                    sceneBudget: NonNullable<StructuredMemoryRecordAnswer["sceneBudget"]> | null;
                });
            }
            if (sceneBudget)
                return compressedJson(c, { ...record, sceneBudget } satisfies StructuredMemoryRecordAnswer);
            return compressedJson(c, record satisfies StructuredMemoryRecordAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    /** A record the chat's contents list, read in the same synchronous step as them, so nothing can remove it. */
    const listedRecord = <K extends StructuredMemoryRecordKind>(
        characterId: string,
        chatId: string,
        kind: K,
        id: string,
    ): StructuredMemoryRecordOf[K] => {
        const record = store.memory.readRecord(characterId, chatId, kind, id);
        if (!record) {
            throw new Error(`Memory ${kind} ${JSON.stringify(id)} is listed but has no row`);
        }
        return record.data;
    };

    /**
     * Whether a reset may empty the chat's stored `hypaV3Data`, for the reset route and the contents route
     * alike: the chat has not declined, an event came from adopting it, or from a rebuild over one that did,
     * and it holds real summaries. An event's body is read last, and only for a chat that holds such a value.
     */
    const resettable = (characterId: string, chatId: string, contents: MemoryContents): boolean => {
        if (contents.adoptionDeclined || contents.events.length === 0) {
            return false;
        }
        const data = store.chatMeta(characterId, chatId)?.data.hypaV3Data;
        return (
            hypaV3DataHoldsSummaries(data) &&
            !isSealedHypaV3Data(data) &&
            contents.events.some(({ id }) => memoryEventAdoptedLineage(listedRecord(characterId, chatId, "events", id)))
        );
    };

    /**
     * Answers one round of a budgeted read: the checks every such route shares, then `answer`, in one
     * synchronous step.
     */
    const answerRound = async (c: Context<AppEnv>, answer: (round: RoundRead) => object, { runs = false } = {}) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const cursor = parseCursor(c.req.query("cursor"));
        if (cursor === null) {
            return c.json({ error: "cursor must be a non-negative integer" }, 400);
        }
        const generations = runs ? c.req.queries("logGeneration") : undefined;
        const requestedGeneration = generations && parseCursor(generations.length === 1 ? generations[0] : "");
        if (requestedGeneration === null) {
            return c.json({ error: "logGeneration must be a non-negative safe integer" }, 400);
        }
        const revision = c.req.query("revision");
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            const currentRevision = store.memory.readRevision(characterId, chatId);
            if (currentRevision === null) {
                return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            const logGeneration = runs ? (store.memory.countKind(characterId, chatId, "evictedRuns") ?? 0) : 0;
            if (requestedGeneration !== undefined && requestedGeneration !== logGeneration) {
                return c.json({ error: REFUSAL_TEXT.changed, reason: "changed" }, 409);
            }
            if (revision !== undefined && revision !== currentRevision) {
                return c.json({ error: REFUSAL_TEXT.changed, revision: currentRevision }, 409);
            }
            const read: RoundRead["read"] = (kind, id) => listedRecord(characterId, chatId, kind, id);
            const value = answer({ characterId, chatId, revision: currentRevision, logGeneration, cursor, read });
            return value instanceof Response ? value : compressedJson(c, value);
        } catch (error) {
            return failureResponse(c, error);
        }
    };

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/package`, limiter, authenticated, (c) =>
        answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const contents = store.memory.readKinds(characterId, chatId, ["pages", "events"])!;
            const listed = [
                ...contents.pages.map(({ id, bytes }) => ({ kind: "pages", id, bytes }) as const),
                ...(c.req.query("includeTrash") === "1" ? contents.trash : []).map(
                    ({ id, bytes }) => ({ kind: "pages", id, bytes }) as const,
                ),
                ...contents.events.map(({ id, bytes }) => ({ kind: "events", id, bytes }) as const),
            ];
            const { rows, next } = roundOf(listed, cursor, packageRoundBytes);
            const pages: MemoryPage[] = [];
            const events: MemoryEvent[] = [];
            for (const { kind, id } of rows) {
                if (kind === "pages") {
                    pages.push(read(kind, id));
                } else {
                    events.push(read(kind, id));
                }
            }
            return { revision, pages, events, next } satisfies StructuredMemoryPackageRound;
        }),
    );

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/coverage`, limiter, authenticated, (c) => {
        const options = windowOptions(c);
        if (!options) return c.json({ error: "Invalid direction or limit (1 to 500)" }, 400);
        const eventsOnly = c.req.query("eventsOnly") === "1";
        const runsCursor = c.req.query("runsCursor");
        if (eventsOnly && (!options.direction || runsCursor !== undefined)) {
            return c.json({ error: "eventsOnly requires an event window" }, 400);
        }
        const runPosition = parseCursor(runsCursor);
        if (runPosition === null || (runsCursor !== undefined && !options.direction)) {
            return c.json({ error: "runsCursor requires a window and a non-negative safe integer" }, 400);
        }
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const eventRows = (rows: readonly { id: string; bytes: number }[]) =>
                rows.map(({ id, bytes }) => ({ kind: "events", id, bytes }) as const);
            const runRows = (rows: NonNullable<ReturnType<typeof store.memory.readKinds>>["runs"]) =>
                rows
                    .filter((run) => isWriterRun(run) && run.result !== "recorded")
                    .map(({ id, bytes }) => ({ kind: "runs", id, bytes }) as const);
            let round;
            let runsNext: number | null = null;
            if (options.direction) {
                const events =
                    runsCursor === undefined
                        ? store.memory.readKindPage(characterId, chatId, "events", {
                              cursor,
                              byteBudget: packageRoundBytes,
                              ...options,
                          })!
                        : { rows: [], next: null };
                const runs =
                    !eventsOnly && (cursor === 0 || runsCursor !== undefined)
                        ? runRows(store.memory.readKinds(characterId, chatId, ["runs"])!.runs).slice(runPosition)
                        : [];
                const combined = roundOf([...eventRows(events.rows), ...runs], 0, packageRoundBytes);
                runsNext = combined.next === null ? null : runPosition + combined.next - events.rows.length;
                round = { rows: combined.rows, next: events.next };
            } else {
                const contents = store.memory.readKinds(characterId, chatId, ["events", "runs"])!;
                round = roundOf([...eventRows(contents.events), ...runRows(contents.runs)], cursor, packageRoundBytes);
            }
            const { rows, next } = round;
            const events: StructuredMemoryCoverageEvent[] = [];
            const runs: StructuredMemoryCoverageRun[] = [];
            for (const { kind, id } of rows) {
                if (kind === "events") {
                    const {
                        title,
                        status,
                        staleReason,
                        suppressed,
                        keptState,
                        rerecord,
                        sources,
                        greeting,
                        greetingKept,
                    } = read(kind, id);
                    events.push({
                        id,
                        title,
                        status,
                        staleReason,
                        suppressed,
                        keptState,
                        rerecord,
                        messageIds: sourceIds(sources),
                        sourceIndex: firstSourceIndex(sources, undefined, greeting),
                        sources: storedMemorySources(sources),
                        ...(storedMemoryGreeting(greeting) ? { greeting: storedMemoryGreeting(greeting)! } : {}),
                        ...(storedMemoryGreeting(greetingKept)
                            ? { greetingKept: storedMemoryGreeting(greetingKept)! }
                            : {}),
                    });
                } else {
                    const { result, reason, receipt, window, greeting } = read(kind, id);
                    runs.push({
                        id,
                        result,
                        reason: reason ?? receipt?.reason,
                        messageIds: sourceIds(window),
                        ...(storedMemoryGreeting(greeting) ? { greeting: true as const } : {}),
                    });
                }
            }
            return {
                revision,
                events,
                runs,
                next,
                ...(options.direction ? { runsNext } : {}),
            } satisfies StructuredMemoryCoverageRound;
        });
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/story`, limiter, authenticated, (c) => {
        const ids = requestedIds(c, 200);
        const options = windowOptions(c);
        if (ids === null) return c.json({ error: "ids must contain 1 to 200 event ids" }, 400);
        if (!options) return c.json({ error: "Invalid direction or limit (1 to 500)" }, 400);
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const story = ({
                id,
                summary,
                storyTime,
                participants,
                grade,
            }: MemoryEvent): StructuredMemoryStoryEvent => ({
                id,
                summary,
                storyTime,
                participants,
                ...(grade === undefined ? {} : { grade }),
            });
            const { rows, next } = store.memory.readKindPage(characterId, chatId, "events", {
                cursor,
                byteBudget: packageRoundBytes,
                ids,
                ...options,
            })!;
            return {
                revision,
                events: rows.map(({ id }) => story(read("events", id))),
                next,
            } satisfies StructuredMemoryStoryRound;
        });
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/relationships`, limiter, authenticated, (c) => {
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const listed = store.memory
                .readKinds(characterId, chatId, ["events"])!
                .events.filter(({ status }) => status !== "retracted");
            const pending: PositionRequest[] = [];
            const round = roundOf(listed, cursor, packageRoundBytes);
            const { relationshipShiftsPerEvent, labelChars, factChars } = STRUCTURED_MEMORY_LIMITS;
            const events: StructuredMemoryRelationshipEvent[] = [];
            for (const { id } of round.rows) {
                const event = read("events", id);
                const shifts = (Array.isArray(event.relationshipShifts) ? event.relationshipShifts : [])
                    .filter(isPlainObject)
                    .filter(({ from, to }) => typeof from === "string" && typeof to === "string")
                    .slice(0, relationshipShiftsPerEvent)
                    .map(({ from, to, direction, note }) => ({
                        from,
                        to,
                        direction: findTextWindow(direction, 0, labelChars),
                        note: findTextWindow(note, 0, factChars),
                    }));
                if (shifts.length === 0) continue;
                const hit = {
                    id,
                    title: findTextWindow(event.title),
                    sourceIndex: storedMemoryGreeting(event.greeting) ? -1 : null,
                    storyTime: isPlainObject(event.storyTime)
                        ? findTextWindow(event.storyTime.text, 0, labelChars)
                        : "",
                    grade: Number.isSafeInteger(event.grade) ? event.grade! : null,
                    shifts,
                };
                events.push(hit);
                if (hit.sourceIndex === null) pending.push({ hit, sources: event.sources });
            }
            resolveSourceIndexes(store, characterId, chatId, pending);
            return { revision, events, next: round.next } satisfies StructuredMemoryRelationshipsRound;
        });
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/relationship-standings`, limiter, authenticated, (c) => {
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const contents = store.memory.readKinds(characterId, chatId, ["pages"])!;
            const round = roundOf(
                contents.pages.filter(({ type }) => type === "character"),
                cursor,
                packageRoundBytes,
            );
            const standings: StructuredMemoryRelationshipStanding[] = [];
            // A legacy line can name any live page by alias, and the contents list holds none: the
            // records are read when the round first has such a line, and what a record holds is unchecked.
            let livePages: Pick<MemoryPage, "id" | "title" | "aliases">[] | undefined;
            const aliased = () =>
                (livePages ??= contents.pages.map(({ id, title }) => {
                    const aliases: unknown = read("pages", id).aliases;
                    return {
                        id,
                        title,
                        aliases: Array.isArray(aliases) ? aliases.filter((alias) => typeof alias === "string") : [],
                    };
                }));
            const marks = (
                entry: Pick<MemoryPage["sections"][number], "locked" | "userCorrected" | "disputed" | "unsupported">,
            ) => ({
                ...(entry.locked ? { locked: true as const } : {}),
                ...(entry.userCorrected ? { userCorrected: true as const } : {}),
                ...(entry.disputed ? { disputed: true as const } : {}),
                ...(entry.unsupported ? { unsupported: true as const } : {}),
            });
            for (const { id } of round.rows) {
                const page = read("pages", id);
                if (Array.isArray(page.relationships)) {
                    for (const rel of page.relationships) {
                        if (
                            !isPlainObject(rel) ||
                            rel.suppressed ||
                            typeof rel.id !== "string" ||
                            typeof rel.standing !== "string" ||
                            rel.standing.trim() === ""
                        )
                            continue;
                        const target = parseRelationshipTarget(rel.target);
                        if (!target) continue;
                        standings.push({
                            from: id,
                            id: rel.id,
                            target,
                            standing: findTextWindow(rel.standing, 0, STRUCTURED_MEMORY_LIMITS.sectionBodyChars),
                            updatedAt: rel.updatedAt,
                            ...marks(rel),
                        });
                    }
                } else {
                    const section = (Array.isArray(page.sections) ? page.sections : []).find(
                        (section) =>
                            isPlainObject(section) &&
                            section.heading === "relationships" &&
                            !section.suppressed &&
                            typeof section.body === "string" &&
                            section.body.trim() !== "",
                    );
                    if (!section) continue;
                    parseLegacyRelationshipLines(section.body, aliased(), id).forEach(({ target, standing }, index) => {
                        standings.push({
                            from: id,
                            id: `legacy:${id}:${index}`,
                            target,
                            standing,
                            legacy: true,
                            updatedAt: section.updatedAt,
                            ...marks(section),
                        });
                    });
                }
            }
            return { revision, standings, next: round.next } satisfies StructuredMemoryRelationshipStandingsRound;
        });
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/find`, limiter, authenticated, (c) => {
        const q = c.req.query("q");
        const page = c.req.query("page");
        const recent = page !== undefined && c.req.query("view") === "recent";
        if ((q === undefined) === (page === undefined)) {
            return c.json({ error: "Exactly one of q and page is required" }, 400);
        }
        const trimmed = q?.trim();
        if (trimmed !== undefined && (trimmed.length === 0 || trimmed.length > MEMORY_FIND_QUERY_CHARS)) {
            return c.json({ error: `q must have 1 to ${MEMORY_FIND_QUERY_CHARS} characters` }, 400);
        }
        if (page !== undefined && !isValidResourceId(page)) {
            return c.json({ error: "page must be an id" }, 400);
        }
        const query: { q: string } | { page: string } =
            trimmed !== undefined ? { q: lowerFindText(trimmed).text } : { page: page! };
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const contents = store.memory.readKinds(
                characterId,
                chatId,
                "q" in query ? ["pages", "events", "facts"] : ["events", "threads", "facts"],
            )!;
            const pageTitles = "q" in query ? new Map(contents.pages.map(({ id, title }) => [id, title])) : undefined;
            const listed = [
                ...contents.pages.map(({ id, bytes }) => ({ kind: "pages", id, bytes }) as const),
                ...contents.events
                    .filter(({ status }) => status !== "retracted")
                    .map(({ id, bytes }) => ({ kind: "events", id, bytes }) as const),
                ...contents.threads.map(({ id, bytes }) => ({ kind: "threads", id, bytes }) as const),
                ...contents.facts.map(({ id, bytes }) => ({ kind: "facts", id, bytes }) as const),
            ];
            const pending: PositionRequest[] = [];
            const round = roundOf(listed, cursor, packageRoundBytes);
            let next = round.next;
            const hits: StructuredMemoryFindHit[] = [];
            for (let index = 0; index < round.rows.length; index += 1) {
                const { kind, id } = round.rows[index];
                const record = read(kind, id);
                hits.push(
                    ...(kind === "facts"
                        ? findFactHits(id, record, query)
                        : kind === "threads"
                          ? "page" in query
                              ? findThreadHits(id, record, query.page)
                              : []
                          : kind === "pages" && "q" in query
                            ? findPageHits(id, record, query.q, pageTitles!)
                            : findEventHits(id, record, query, pending)),
                );
                if (hits.length >= MEMORY_FIND_HITS_MAX) {
                    // Each page hit names one record. Keep scanning a single kind while its newest
                    // matches can still displace earlier ones, without using another kind's allowance.
                    if (recent && hits[0].kind === hits.at(-1)!.kind && round.rows[index + 1]?.kind === kind) continue;
                    const following = cursor + index + 1;
                    next = following < listed.length ? following : null;
                    break;
                }
            }
            resolveSourceIndexes(store, characterId, chatId, pending);
            if (recent && hits.length > MEMORY_FIND_HITS_MAX) {
                return { revision, ...recentMemoryPageHits(hits), next } satisfies StructuredMemoryFindRound;
            }
            return { revision, hits, next } satisfies StructuredMemoryFindRound;
        });
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/runs`, limiter, authenticated, (c) => {
        const view = c.req.queries("view");
        if (view && (view.length !== 1 || view[0] !== "summary")) {
            return c.json({ error: "Unknown runs view" }, 400);
        }
        return answerRound(
            c,
            ({ characterId, chatId, revision, logGeneration, cursor, read }) => {
                const { rows, next } = store.memory.readKindPage(characterId, chatId, "runs", {
                    cursor,
                    direction: "desc",
                    byteBudget: packageRoundBytes,
                    rowCap: MEMORY_RUNS_ROUND_ROWS,
                })!;
                const response = {
                    revision,
                    logGeneration,
                    total: store.memory.countKind(characterId, chatId, "runs")!,
                    ...(cursor === 0 ? { summary: store.memory.summarizeRuns(characterId, chatId)! } : {}),
                    next,
                };
                return view
                    ? { ...response, runs: rows.map(({ id }) => summarizeLogRun(read("runs", id))) }
                    : ({
                          ...response,
                          runs: rows.map(({ id }) => logRun(read("runs", id))),
                      } satisfies StructuredMemoryRunsRound);
            },
            { runs: true },
        );
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/runs/:runId`, limiter, authenticated, (c) => {
        const runId = c.req.param("runId");
        if (!isValidResourceId(runId)) return c.json({ error: "runId must be an id" }, 400);
        return answerRound(
            c,
            ({ characterId, chatId, revision, logGeneration }) => {
                const record = store.memory.readRecord(characterId, chatId, "runs", runId);
                if (!record) return c.json({ error: REFUSAL_TEXT.recordGone, reason: "recordGone" }, 404);
                const { patches, patchInput, ...run } = logRun(record.data);
                return { revision, logGeneration, run } satisfies StructuredMemoryRunDetail;
            },
            { runs: true },
        );
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/threads`, limiter, authenticated, (c) => {
        const ids = requestedIds(c, 20);
        if (ids === null) return c.json({ error: "ids must contain 1 to 20 thread ids" }, 400);
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const rebuild = store.memory.rebuild.status(characterId, chatId);
            const { rows, next } = store.memory.readKindPage(characterId, chatId, "threads", {
                cursor,
                direction: "asc",
                byteBudget: packageRoundBytes,
                ids,
            })!;
            return {
                revision,
                threads: rows.map(({ id }) => read("threads", id)),
                next,
                rebuild,
            } satisfies StructuredMemoryThreadsRound;
        });
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/facts`, limiter, authenticated, (c) => {
        const ids = requestedIds(c, 20);
        if (ids === null) return c.json({ error: "ids must contain 1 to 20 fact ids" }, 400);
        return answerRound(c, ({ characterId, chatId, revision, cursor, read }) => {
            const rebuild = store.memory.rebuild.status(characterId, chatId);
            const { rows, next } = store.memory.readKindPage(characterId, chatId, "facts", {
                cursor,
                direction: "asc",
                byteBudget: packageRoundBytes,
                ids,
            })!;
            return {
                revision,
                facts: rows.map(({ id }) => read("facts", id)),
                ...(cursor === 0 && c.req.query("sceneParticipants") === "1"
                    ? { sceneParticipants: store.memory.readSceneParticipants(characterId, chatId) }
                    : {}),
                next,
                rebuild,
            } satisfies StructuredMemoryFactsRound;
        });
    });

    app.post(`${STRUCTURED_MEMORY_PATH}/revisions`, limiter, authenticated, limitRevisionsBody, async (c) => {
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        const refs = parseChatRefs(read.body, MEMORY_REVISION_CHATS_MAX);
        if (!refs) {
            return c.json(
                { error: `chats must be at most ${MEMORY_REVISION_CHATS_MAX} { characterId, chatId } ids` },
                400,
            );
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            return compressedJson(c, {
                revisions: store.memory.readProjectionRevisions(refs),
            } satisfies StructuredMemoryRevisionsAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(`${STRUCTURED_MEMORY_PATH}/health`, limiter, authenticated, limitRevisionsBody, async (c) => {
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        const refs = parseChatRefs(read.body, MEMORY_HEALTH_CHATS_MAX);
        if (!refs) {
            return c.json(
                { error: `chats must be at most ${MEMORY_HEALTH_CHATS_MAX} { characterId, chatId } ids` },
                400,
            );
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            return compressedJson(c, {
                health: store.memory.readHealth(refs, MEMORY_HEALTH_ROUND_BYTES),
            } satisfies StructuredMemoryHealthAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/projection`, limiter, authenticated, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            const projection = store.memory.readProjection(characterId, chatId, packageRoundBytes);
            if (!projection) {
                return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            if (projection === "tooLarge") {
                return c.json({ error: REFUSAL_TEXT.tooLarge, reason: "tooLarge" }, 413);
            }
            return compressedJson(c, {
                revision: projection.revision,
                hypaV3Data: projection.data,
            } satisfies StructuredMemoryProjectionAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/chapters`, limiter, authenticated, (c) => {
        const { characterId, chatId } = c.req.param();
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            const listed = store.memory.chapters.list(characterId, chatId, packageRoundBytes);
            if (listed === null) return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            if (listed === "tooLarge") return c.json({ error: REFUSAL_TEXT.chaptersTooLarge, reason: "tooLarge" }, 413);
            return compressedJson(c, listed satisfies StructuredMemoryChaptersAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/chapters/cost`, limiter, authenticated, (c) => {
        const { characterId, chatId } = c.req.param();
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            const units = chapterUnits(store, { chaId: characterId, chatId });
            if (units === null) return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            return compressedJson(c, { units: units.length } satisfies StructuredMemoryChapterCostAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/chapters/remove`,
        limiter,
        authenticated,
        limitBody,
        async (c) => {
            const { characterId, chatId } = c.req.param();
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) return read.response;
            const ids = isPlainObject(read.body) ? read.body.ids : undefined;
            if (
                !Array.isArray(ids) ||
                ids.length === 0 ||
                ids.length > MAX_CHAPTER_REMOVE_IDS ||
                !ids.every(isValidResourceId)
            ) {
                return c.json({ error: REFUSAL_TEXT.chapterIds }, 400);
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            if (fenced(characterId, chatId)) return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            try {
                maintenance.assertOpen();
                const removed = store.memory.chapters.remove(characterId, chatId, epoch, ids);
                if (removed === null) return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                return compressedJson(c, { removed } satisfies StructuredMemoryChapterRemoveAnswer);
            } catch (error) {
                return failureResponse(c, error);
            }
        },
    );

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/trash/prune`,
        limiter,
        authenticated,
        limitBody,
        async (c) => {
            const { characterId, chatId } = c.req.param();
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) return read.response;
            if (
                !isPlainObject(read.body) ||
                Object.keys(read.body).some((key) => key !== "revision" && key !== "mode" && key !== "maxAgeDays")
            ) {
                return c.json({ error: "The body must contain revision, mode and optional maxAgeDays" }, 400);
            }
            const { revision, mode, maxAgeDays } = read.body;
            if (typeof revision !== "string") return c.json({ error: "revision must be a string" }, 400);
            if (mode !== "all" && mode !== "olderThan") {
                return c.json({ error: 'mode must be "all" or "olderThan"' }, 400);
            }
            let policy: { purgeAll: true } | { maxAgeMs: number };
            if (mode === "all") {
                if (maxAgeDays !== undefined) return c.json({ error: "all mode does not take maxAgeDays" }, 400);
                policy = { purgeAll: true };
            } else {
                if (
                    typeof maxAgeDays !== "number" ||
                    !Number.isInteger(maxAgeDays) ||
                    maxAgeDays < 1 ||
                    maxAgeDays > 3650
                ) {
                    return c.json({ error: "maxAgeDays must be an integer from 1 to 3650" }, 400);
                }
                policy = { maxAgeMs: maxAgeDays * 86_400_000 };
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            if (fenced(characterId, chatId)) return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            try {
                maintenance.assertOpen();
                const result = store.memory.pruneTrash(characterId, chatId, {
                    ...policy,
                    epoch,
                    baseRevision: revision,
                    now: Date.now(),
                });
                if (result === null) return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                return compressedJson(c, result satisfies StructuredMemoryTrashPruneAnswer);
            } catch (error) {
                return failureResponse(c, error);
            }
        },
    );

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/edits`, limiter, authenticated, limitBody, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        if (!isPlainObject(read.body)) {
            return c.json({ error: "The body must be an object" }, 400);
        }
        const { revision } = read.body;
        if (typeof revision !== "string") {
            return c.json({ error: "revision must be a string" }, 400);
        }
        const edit = parseMemoryEdit(read.body.edit);
        // A `threadAdd` names no record of its own, and `parseMemoryEdit` checked the ids in its `who`.
        if (
            !edit ||
            (edit.kind !== "threadAdd" && edit.kind !== "factAdd" && !isValidResourceId(editedRecordId(edit)))
        ) {
            return c.json({ error: "edit is not a valid memory edit" }, 400);
        }
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        const gone = () => {
            const reason = store.chatRevision(characterId, chatId) === null ? "chatGone" : "recordGone";
            return c.json({ error: REFUSAL_TEXT[reason], reason }, 404);
        };
        const options = { epoch, baseRevision: revision };
        try {
            maintenance.assertOpen();
            if (edit.kind === "factAdd" || "factId" in edit) {
                const contents = store.memory.readContents(characterId, chatId);
                if (!contents) return gone();
                const stamp = { now: Date.now(), newId: randomUUID };
                if (edit.kind === "factAdd") {
                    if (chatAdoptionHold(store, characterId, chatId, contents) > 0)
                        return c.json(
                            { error: "Choose whether to adopt the HypaV3 summaries before adding a fact" },
                            400,
                        );
                    const { facts, events } = readFacts(store.memory, { chaId: characterId, chatId }, contents);
                    // A text old events already tell corrects that fact, which no list has shown yet.
                    const told = events.length > 0 && facts.find(({ fact }) => factKey(fact) === factKey(edit.fact));
                    const added = told
                        ? (applyFactEdit(
                              told,
                              { ...edit, kind: "factEdit", factId: told.id },
                              stamp,
                              contents.events,
                              contents.pages,
                          ) ?? told)
                        : addedFact(edit, contents.pages, facts.length, stamp);
                    // Once a fact is stored, old events are no longer read for theirs, so those are stored with it.
                    const changes =
                        events.length > 0
                            ? { events, facts: [...facts.filter((fact) => fact !== told), added] }
                            : { facts: [added] };
                    const written = store.memory.write(characterId, chatId, options, changes);
                    return compressedJson(c, {
                        revision: written,
                        kind: "facts",
                        data: added,
                    } satisfies StructuredMemoryEditAnswer);
                }
                const stored = store.memory.readRecord(characterId, chatId, "facts", edit.factId);
                if (!stored) return gone();
                if (edit.kind === "factDelete") {
                    const written = store.memory.write(characterId, chatId, options, {
                        remove: { facts: [edit.factId] },
                    });
                    return compressedJson(c, {
                        revision: written,
                        kind: "facts",
                        data: null,
                    } satisfies StructuredMemoryEditAnswer);
                }
                const edited = applyFactEdit(stored.data, edit, stamp, contents.events, contents.pages);
                const written = store.memory.write(characterId, chatId, options, edited ? { facts: [edited] } : {});
                return compressedJson(c, {
                    revision: written,
                    kind: "facts",
                    data: edited ?? stored.data,
                } satisfies StructuredMemoryEditAnswer);
            }
            if (edit.kind === "threadAdd") {
                const contents = store.memory.readContents(characterId, chatId);
                if (!contents) {
                    return gone();
                }
                // A first record would settle a pending adoption choice, as a created page would.
                if (chatAdoptionHold(store, characterId, chatId, contents) > 0) {
                    return c.json(
                        { error: "Choose whether to adopt the HypaV3 summaries before adding a thread" },
                        400,
                    );
                }
                const added = addedThread(edit, contents.pages, contents.threads, {
                    now: Date.now(),
                    newId: randomUUID,
                });
                const written = store.memory.write(characterId, chatId, options, { threads: [added] });
                return compressedJson(c, {
                    revision: written,
                    kind: "threads",
                    data: added,
                } satisfies StructuredMemoryEditAnswer);
            }
            if (edit.kind === "thread") {
                const stored = store.memory.readRecord(characterId, chatId, "threads", edit.threadId);
                if (!stored) {
                    return gone();
                }
                const threads =
                    edit.title !== undefined || edit.state !== undefined
                        ? (store.memory.readContents(characterId, chatId, { kinds: ["threads"] })?.threads ?? [])
                        : [];
                const edited = applyThreadEdit(stored.data, edit, threads);
                const written = store.memory.write(characterId, chatId, options, edited ? { threads: [edited] } : {});
                return compressedJson(c, {
                    revision: written,
                    kind: "threads",
                    data: edited ?? stored.data,
                } satisfies StructuredMemoryEditAnswer);
            }
            if (edit.kind === "event") {
                const stored = store.memory.readRecord(characterId, chatId, "events", edit.eventId);
                if (!stored) {
                    return gone();
                }
                let messages: readonly Message[] = [];
                let currentGreeting: MemoryGreetingSource | null = null;
                if (edit.repair !== "retract") {
                    const chat = store.readChatSource(characterId, chatId).data as Chat | null;
                    if (!chat) {
                        return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                    }
                    messages = chat.message;
                    const owner = requireEffectiveCharacter(store, characterKinds, characterId, chat);
                    currentGreeting = writerGreeting(owner, chat)?.source ?? null;
                }
                const edited = applyEventRepair(
                    stored.data,
                    edit,
                    messages,
                    messageSourceHash,
                    currentGreeting !== null,
                    currentGreeting,
                );
                const written = store.memory.write(
                    characterId,
                    chatId,
                    options,
                    edited ? withRetractedEvidence(store, { chaId: characterId, chatId }, { events: [edited] }) : {},
                );
                return compressedJson(c, {
                    revision: written,
                    kind: "events",
                    data: edited ?? stored.data,
                } satisfies StructuredMemoryEditAnswer);
            }
            if (edit.kind === "eventText" || edit.kind === "eventRelease") {
                const stored = store.memory.readRecord(characterId, chatId, "events", edit.eventId);
                if (!stored) {
                    return gone();
                }
                const edited =
                    edit.kind === "eventText" ? applyEventText(stored.data, edit) : applyEventRelease(stored.data);
                const written = store.memory.write(characterId, chatId, options, edited ? { events: [edited] } : {});
                return compressedJson(c, {
                    revision: written,
                    kind: "events",
                    data: edited ?? stored.data,
                } satisfies StructuredMemoryEditAnswer);
            }
            const stored = store.memory.readRecord(characterId, chatId, "pages", edit.pageId);
            if (!stored) {
                return gone();
            }
            if (stored.data.trashedAt !== undefined) {
                return c.json({ error: REFUSAL_TEXT.trashed }, 400);
            }
            const events =
                edit.kind === "sectionKeep" || edit.kind === "relationshipKeep" || edit.kind === "entryKeep"
                    ? store.memory.readKinds(characterId, chatId, ["events"])!.events
                    : [];
            let livePages: Pick<MemoryPage, "id" | "type" | "title" | "aliases">[] = [];
            if (
                edit.kind === "relationshipAdd" ||
                edit.kind === "relationshipEdit" ||
                edit.kind === "entryAdd" ||
                edit.kind === "entryEdit" ||
                (edit.kind === "page" && (edit.placePageId !== undefined || edit.links !== undefined))
            ) {
                const contents = store.memory.readKinds(characterId, chatId, ["pages"])!;
                livePages =
                    edit.kind === "relationshipAdd" &&
                    stored.data.relationships === undefined &&
                    stored.data.sections.some(({ heading }) => heading === "relationships")
                        ? contents.pages.flatMap(
                              ({ id }) => store.memory.readRecord(characterId, chatId, "pages", id)?.data ?? [],
                          )
                        : contents.pages.map(({ id, type, title }) => ({ id, type, title, aliases: [] }));
            }
            const liveThreads =
                (edit.kind === "entryAdd" || edit.kind === "entryEdit") && edit.targetThreadId != null
                    ? store.memory.readKinds(characterId, chatId, ["threads"])!.threads
                    : [];
            const edited = applyPageEdit(
                stored.data,
                edit,
                { now: Date.now(), newId: randomUUID },
                events,
                livePages,
                liveThreads,
            );
            const written = store.memory.write(characterId, chatId, options, edited ? { pages: [edited] } : {});
            return compressedJson(c, {
                revision: written,
                kind: "pages",
                data: edited ?? stored.data,
            } satisfies StructuredMemoryEditAnswer);
        } catch (error) {
            if (error instanceof MemoryEditRefusal) {
                if (error.reason === "changed") {
                    return c.json({ error: error.message, reason: "changed" }, 409);
                }
                if (error.reason === "duplicateThreadTitle") {
                    return c.json({ error: error.message, reason: error.reason }, 400);
                }
                return error.reason === "sectionGone" ? gone() : c.json({ error: error.message }, 400);
            }
            return failureResponse(c, error);
        }
    });

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/events/remove`,
        limiter,
        authenticated,
        limitBody,
        async (c) => {
            const { characterId, chatId } = c.req.param();
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) {
                return read.response;
            }
            const { revision, ids, orphans } = isPlainObject(read.body) ? read.body : {};
            if (typeof revision !== "string") {
                return c.json({ error: "revision must be a string" }, 400);
            }
            if (
                !Array.isArray(ids) ||
                ids.length === 0 ||
                ids.length > MEMORY_REMOVE_EVENTS_MAX ||
                !ids.every(isValidResourceId)
            ) {
                return c.json({ error: REFUSAL_TEXT.eventIds }, 400);
            }
            if (orphans !== undefined && typeof orphans !== "boolean") {
                return c.json({ error: "orphans must be a boolean" }, 400);
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            }
            if (fenced(characterId, chatId)) {
                return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            }
            try {
                maintenance.assertOpen();
                const contents = store.memory.readContents(characterId, chatId);
                let citations: Parameters<typeof removeRetractedEvents>[3];
                if (orphans === true) {
                    const chat = store.readChatSource(characterId, chatId).data as Chat | null;
                    if (!chat) {
                        return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                    }
                    // Whether the chat has a greeting decides which events are orphans.
                    const owner = requireEffectiveCharacter(store, characterKinds, characterId, chat);
                    citations = {
                        messageIds: new Set(
                            chat.message.flatMap(({ chatId }) => (chatId === undefined ? [] : [chatId])),
                        ),
                        greeting: writerGreeting(owner, chat)?.source != null,
                    };
                }
                const removal =
                    contents && removeRetractedEvents(store, { chaId: characterId, chatId }, ids, citations);
                if (!contents || !removal) {
                    return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                }
                const gone = new Set(removal.changes.remove?.events);
                const left = { ...contents, events: contents.events.filter(({ id }) => !gone.has(id)) };
                const held = gone.size > 0 && chatAdoptionHold(store, characterId, chatId, left) > 0;
                return compressedJson(c, {
                    revision: store.memory.write(
                        characterId,
                        chatId,
                        { epoch, baseRevision: revision },
                        { ...removal.changes, ...(held ? { adoptionDeclined: true as const } : {}) },
                    ),
                    removed: removal.removed,
                } satisfies StructuredMemoryRemoveEventsAnswer);
            } catch (error) {
                if (error instanceof MemoryEditRefusal) {
                    return c.json({ error: error.message }, 400);
                }
                return failureResponse(c, error);
            }
        },
    );

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/revert`, limiter, authenticated, limitBody, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        if (!isPlainObject(read.body)) {
            return c.json({ error: "The body must be an object" }, 400);
        }
        const { revision, pageId, historyId } = read.body;
        if (typeof revision !== "string") {
            return c.json({ error: "revision must be a string" }, 400);
        }
        if (!isValidResourceId(pageId) || !isValidResourceId(historyId)) {
            return c.json({ error: "pageId and historyId must be ids" }, 400);
        }
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        const gone = () => {
            const reason = store.chatRevision(characterId, chatId) === null ? "chatGone" : "recordGone";
            return c.json({ error: REFUSAL_TEXT[reason], reason }, 404);
        };
        const options = { epoch, baseRevision: revision };
        try {
            maintenance.assertOpen();
            const contents = store.memory.readContents(characterId, chatId);
            const stored = store.memory.readRecord(characterId, chatId, "pages", pageId);
            if (!contents || !stored) {
                return gone();
            }
            if (stored.data.trashedAt !== undefined) {
                return c.json({ error: REFUSAL_TEXT.trashed }, 400);
            }
            const undone = revertChange(stored.data, historyId, { now: Date.now(), newId: randomUUID });
            if (!undone) {
                return compressedJson(c, {
                    revision: store.memory.write(characterId, chatId, options, {}),
                    data: stored.data,
                    reverted: false,
                    laterEvents: 0,
                } satisfies StructuredMemoryRevertAnswer);
            }
            const [flagged = undone.page] = flagUnsupportedSections([undone.page], contents.events);
            return compressedJson(c, {
                revision: store.memory.write(characterId, chatId, options, { pages: [flagged] }),
                data: flagged,
                reverted: true,
                laterEvents: laterEventCount(contents.events, undone.eventId),
            } satisfies StructuredMemoryRevertAnswer);
        } catch (error) {
            if (error instanceof MemoryRevertRefusal) {
                if (error.reason === "superseded") {
                    return c.json({ error: error.message, reason: "superseded" }, 409);
                }
                return error.reason === "gone" ? gone() : c.json({ error: error.message }, 400);
            }
            return failureResponse(c, error);
        }
    });

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/inherit`, limiter, authenticated, limitBody, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        if (!isPlainObject(read.body)) {
            return c.json({ error: "The body must be an object" }, 400);
        }
        const { sourceChatId } = read.body;
        if (!isValidResourceId(sourceChatId) || sourceChatId === chatId) {
            return c.json({ error: "sourceChatId must be the id of another chat" }, 400);
        }
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        const gone = () => c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
        try {
            maintenance.assertOpen();
            const contents = store.memory.readContents(characterId, chatId);
            if (!contents) {
                return gone();
            }
            const { revision } = contents;
            const nothingToBuild = { revision, inherited: false } satisfies StructuredMemoryInheritAnswer;
            if (holdsRows(contents)) {
                return compressedJson(c, nothingToBuild);
            }
            const source = store.memory.readContents(characterId, sourceChatId);
            if (!source) {
                return gone();
            }
            // Empty unless the source declined: a change set naming nothing writes nothing.
            const declined = source.adoptionDeclined ? { adoptionDeclined: source.adoptionDeclined } : {};
            const options = { epoch, baseRevision: revision };
            if ([source.pages, source.events, source.threads, source.facts].every(({ length }) => length === 0)) {
                return compressedJson(c, {
                    revision: store.memory.write(characterId, chatId, options, declined),
                    inherited: false,
                } satisfies StructuredMemoryInheritAnswer);
            }
            const sourceChat = store.readChatSource(characterId, sourceChatId).data as Chat | null;
            const chat = store.readChatSource(characterId, chatId).data as Chat | null;
            if (!sourceChat || !chat) {
                return gone();
            }
            const changes = inheritedRecords({
                pages: source.pages.map(({ id }) => listedRecord(characterId, sourceChatId, "pages", id)),
                events: source.events.map(({ id }) => listedRecord(characterId, sourceChatId, "events", id)),
                threads: source.threads.map(({ id }) => listedRecord(characterId, sourceChatId, "threads", id)),
                facts: source.facts.map(({ id }) => listedRecord(characterId, sourceChatId, "facts", id)),
                sourceMessages: sourceChat.message,
                messages: chat.message,
                hashOf: messageSourceHash,
            });
            const writtenRevision = store.memory.write(
                characterId,
                chatId,
                { ...options, copyChaptersFromChatId: sourceChatId },
                { ...changes, ...declined },
            );
            return compressedJson(c, {
                revision: writtenRevision,
                inherited: [changes.pages, changes.events, changes.threads, changes.facts].some((list) => list?.length),
            } satisfies StructuredMemoryInheritAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/restore`,
        limiter,
        authenticated,
        limitRestoreBody,
        async (c) => {
            const characterId = c.req.param("characterId");
            const chatId = c.req.param("chatId");
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) {
                return read.response;
            }
            const records = parseRestoredRecords(read.body);
            if (!records) {
                return c.json({ error: "The body must hold whole pages, events, and threads" }, 400);
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            }
            if (fenced(characterId, chatId)) {
                return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            }
            try {
                maintenance.assertOpen();
                const contents = store.memory.readContents(characterId, chatId);
                if (!contents) {
                    return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                }
                const { revision } = contents;
                const { pages, events, threads, facts } = records;
                if (holdsRows(contents) || [pages, events, threads, facts].every(({ length }) => length === 0)) {
                    return compressedJson(c, { revision, restored: false } satisfies StructuredMemoryRestoreAnswer);
                }
                const options = { epoch, baseRevision: revision };
                return compressedJson(c, {
                    revision: store.memory.write(characterId, chatId, options, { pages, events, threads, facts }),
                    restored: true,
                } satisfies StructuredMemoryRestoreAnswer);
            } catch (error) {
                return failureResponse(c, error);
            }
        },
    );

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/page-tools`,
        limiter,
        authenticated,
        limitBody,
        async (c) => {
            const characterId = c.req.param("characterId");
            const chatId = c.req.param("chatId");
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) {
                return read.response;
            }
            if (!isPlainObject(read.body)) {
                return c.json({ error: "The body must be an object" }, 400);
            }
            const { revision } = read.body;
            if (typeof revision !== "string") {
                return c.json({ error: "revision must be a string" }, 400);
            }
            const tool = parseMemoryPageTool(read.body.tool);
            if (!tool || !pageToolIds(tool).every(isValidResourceId)) {
                return c.json({ error: "tool is not a valid page tool" }, 400);
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            }
            if (fenced(characterId, chatId)) {
                return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            }
            const gone = () => {
                const reason = store.chatRevision(characterId, chatId) === null ? "chatGone" : "recordGone";
                return c.json({ error: REFUSAL_TEXT[reason], reason }, 404);
            };
            try {
                maintenance.assertOpen();
                const contents = store.memory.readContents(characterId, chatId);
                if (!contents) {
                    return gone();
                }
                if (tool.kind === "create" && chatAdoptionHold(store, characterId, chatId, contents) > 0) {
                    return c.json(
                        { error: "Choose whether to adopt the HypaV3 summaries before creating a page" },
                        400,
                    );
                }
                const { changes, shown, flag } = applyPageTool(
                    {
                        facts: () => contents.facts.map(({ id }) => listedRecord(characterId, chatId, "facts", id)),
                        page: (id) => store.memory.readRecord(characterId, chatId, "pages", id)?.data,
                        pages: () => contents.pages.map(({ id }) => listedRecord(characterId, chatId, "pages", id)),
                        events: () => contents.events.map(({ id }) => listedRecord(characterId, chatId, "events", id)),
                        threads: () =>
                            contents.threads.map(({ id }) => listedRecord(characterId, chatId, "threads", id)),
                    },
                    tool,
                    { now: Date.now(), newId: randomUUID },
                );
                // A page's standing evidence is checked against the events as they are now.
                const flagged = new Map(
                    flagUnsupportedSections(
                        (changes.pages ?? []).filter(({ id }) => flag.includes(id)),
                        contents.events,
                    ).map((page) => [page.id, page]),
                );
                const pages = changes.pages?.map((page) => flagged.get(page.id) ?? page);
                const written = store.memory.write(
                    characterId,
                    chatId,
                    { epoch, baseRevision: revision },
                    { ...changes, ...(pages ? { pages } : {}) },
                );
                return compressedJson(c, {
                    revision: written,
                    data: shown && (flagged.get(shown.id) ?? shown),
                } satisfies StructuredMemoryPageToolAnswer);
            } catch (error) {
                if (error instanceof MemoryPageToolRefusal) {
                    return error.reason === "gone" ? gone() : c.json({ error: error.message }, 400);
                }
                return failureResponse(c, error);
            }
        },
    );

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/held`, limiter, authenticated, limitBody, async (c) => {
        const { characterId, chatId } = c.req.param();
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const read = await readJsonBody(c);
        if (!read.ok) return read.response;
        const revision = isPlainObject(read.body) ? read.body.revision : undefined;
        if (typeof revision !== "string") {
            return c.json({ error: "revision must be a string" }, 400);
        }
        const action = isPlainObject(read.body) ? parseHeldAction(read.body) : null;
        if (!action) return c.json({ error: "Invalid held candidate action" }, 400);
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        try {
            maintenance.assertOpen();
            const contents = store.memory.readContents(characterId, chatId);
            if (!contents) return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            if (revision !== contents.revision) throw new ResourceConflictError(contents.revision);
            if (chatAdoptionHold(store, characterId, chatId, contents) > 0) {
                return c.json(
                    { error: "Choose whether to adopt the HypaV3 summaries before managing held candidates" },
                    400,
                );
            }
            const current = contents.heldCandidates ?? [];
            let heldCandidates = current;
            let page: MemoryPage | undefined;
            let created: MemoryPage | undefined;
            if (action.action === "clearDismissed") {
                heldCandidates = current.filter(({ dismissed }) => !dismissed);
            } else {
                const entry = current.find(({ id }) => id === action.id);
                if (!entry) return c.json({ error: "Held candidate not found", reason: "recordGone" }, 404);
                if (action.action === "dismiss") {
                    heldCandidates = current.map((item) => (item === entry ? { ...item, dismissed: true } : item));
                } else if (action.action === "restore") {
                    const { dismissed, ...restored } = entry;
                    heldCandidates = current.map((item) => (item === entry ? restored : item));
                } else {
                    heldCandidates = current.filter((item) => item !== entry);
                    if (action.action === "promote") {
                        for (const { id, type } of contents.pages) {
                            if (type !== entry.type) continue;
                            const live = listedRecord(characterId, chatId, "pages", id);
                            if (samePageNames(live, entry)) {
                                page = live;
                                break;
                            }
                        }
                        if (!page) {
                            const eventId = contents.events.find(({ id }) => id === entry.lastEventId)?.id;
                            const body = action.useReason === false ? "" : entry.reason.trim();
                            const promoted = promoteHeldCandidate(entry, body, eventId, {
                                now: Date.now(),
                                newId: randomUUID,
                            });
                            [created = promoted] = flagUnsupportedSections([promoted], contents.events);
                            page = created;
                        }
                    }
                }
            }
            const written = store.memory.write(
                characterId,
                chatId,
                { epoch, baseRevision: revision },
                { heldCandidates, ...(created ? { pages: [created] } : {}) },
            );
            return compressedJson(c, {
                revision: written,
                heldCandidates,
                ...(page ? { page } : {}),
            } satisfies StructuredMemoryHeldAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/import`,
        limiter,
        authenticated,
        limitRestoreBody,
        async (c) => {
            const characterId = c.req.param("characterId");
            const chatId = c.req.param("chatId");
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) {
                return read.response;
            }
            if (!isPlainObject(read.body)) {
                return c.json({ error: "The body must be an object" }, 400);
            }
            const { revision } = read.body;
            if (typeof revision !== "string") {
                return c.json({ error: "revision must be a string" }, 400);
            }
            const files = parseImportFiles(read.body.files);
            if (!files) {
                return c.json({ error: "files must be a list of { path, text }" }, 400);
            }
            const { refusals, ...records } = parseMemoryPackage(files);
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            }
            if (fenced(characterId, chatId)) {
                return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            }
            try {
                maintenance.assertOpen();
                const contents = store.memory.readContents(characterId, chatId);
                if (!contents) {
                    return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                }
                const { pages, events, threads, facts } = records;
                if (
                    holdsRows(contents) ||
                    chatAdoptionHold(store, characterId, chatId, contents) > 0 ||
                    [pages, events, threads, facts].every(({ length }) => length === 0)
                ) {
                    return compressedJson(c, {
                        revision: contents.revision,
                        imported: false,
                        refusals,
                    } satisfies StructuredMemoryImportAnswer);
                }
                return compressedJson(c, {
                    revision: store.memory.write(characterId, chatId, { epoch, baseRevision: revision }, records),
                    imported: {
                        pages: pages.length,
                        events: events.length,
                        threads: threads.length,
                        facts: facts.length,
                    },
                    refusals,
                } satisfies StructuredMemoryImportAnswer);
            } catch (error) {
                return failureResponse(c, error);
            }
        },
    );

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/adopt`, limiter, authenticated, limitBody, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        const gone = () => c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
        try {
            maintenance.assertOpen();
            const contents = store.memory.readContents(characterId, chatId);
            if (!contents) {
                return gone();
            }
            const { revision } = contents;
            const nothingAdopted = { revision, adopted: 0, stale: 0 } satisfies StructuredMemoryAdoptAnswer;
            if (!allowsAdoption(contents)) {
                return compressedJson(c, nothingAdopted);
            }
            const chat = store.readChatSource(characterId, chatId).data as Chat | null;
            if (!chat) {
                return gone();
            }
            const owner = requireEffectiveCharacter(store, characterKinds, characterId, chat);
            const events = adoptedEvents({
                data: chat.hypaV3Data,
                messages: chat.message,
                greeting: writerGreeting(owner, chat)?.source ?? null,
                hashOf: messageSourceHash,
                newId: randomUUID,
            });
            if (events.length === 0) {
                return compressedJson(c, nothingAdopted);
            }
            return compressedJson(c, {
                revision: store.memory.write(characterId, chatId, { epoch, baseRevision: revision }, { events }),
                adopted: events.length,
                stale: events.filter(({ status }) => status === "stale").length,
            } satisfies StructuredMemoryAdoptAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/decline`, limiter, authenticated, limitBody, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        try {
            maintenance.assertOpen();
            const contents = store.memory.readContents(characterId, chatId);
            if (!contents) {
                return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            const { revision } = contents;
            if (chatAdoptionHold(store, characterId, chatId, contents) === 0) {
                return compressedJson(c, { revision, declined: false } satisfies StructuredMemoryDeclineAnswer);
            }
            const options = { epoch, baseRevision: revision };
            return compressedJson(c, {
                revision: store.memory.write(characterId, chatId, options, { adoptionDeclined: true }),
                declined: true,
            } satisfies StructuredMemoryDeclineAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/reset-summaries`,
        limiter,
        authenticated,
        limitBody,
        async (c) => {
            const characterId = c.req.param("characterId");
            const chatId = c.req.param("chatId");
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            }
            if (fenced(characterId, chatId)) {
                return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            }
            try {
                maintenance.assertOpen();
                const contents = store.memory.readContents(characterId, chatId);
                const chatRevision = store.chatRevision(characterId, chatId);
                if (!contents || chatRevision === null) {
                    return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                }
                if (!resettable(characterId, chatId, contents)) {
                    return compressedJson(c, { chatRevision, reset: false } satisfies StructuredMemoryResetAnswer);
                }
                const { chats } = store.applyChanges(
                    {
                        chats: [
                            {
                                characterId,
                                chatId,
                                baseRevision: chatRevision,
                                ops: [{ op: "meta", unset: ["hypaV3Data"] }],
                            },
                        ],
                    },
                    { epoch },
                );
                return compressedJson(c, {
                    chatRevision: chats[0].revision ?? chatRevision,
                    reset: true,
                } satisfies StructuredMemoryResetAnswer);
            } catch (error) {
                return failureResponse(c, error);
            }
        },
    );

    app.get(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/cost`, limiter, authenticated, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const mode = c.req.query("mode");
        const turns = c.req.query("turns");
        const through = c.req.query("through");
        if (!isCostMode(mode) || (turns !== "1" && turns !== "2")) {
            return c.json({ error: `mode must be one of ${COST_MODES.join(", ")} and turns must be 1 or 2` }, 400);
        }
        if (through !== undefined && !isValidResourceId(through)) {
            return c.json({ error: "through must be an id" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        try {
            const cost = await memoryWorkCost(
                store,
                { chaId: characterId, chatId },
                { mode, turns: turns === "1" ? 1 : 2, ...(through !== undefined ? { through } : {}) },
                characterKinds.characters,
                characterKinds.versions,
            );
            if (!cost) {
                return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            return compressedJson(c, cost satisfies StructuredMemoryCostAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(`${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/clear`, limiter, authenticated, limitBody, async (c) => {
        const { characterId, chatId } = c.req.param();
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        const revision = isPlainObject(read.body) ? read.body.revision : undefined;
        if (typeof revision !== "string") {
            return c.json({ error: "revision must be a string" }, 400);
        }
        const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
        if (epoch !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        if (fenced(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
        }
        try {
            maintenance.assertOpen();
            const contents = store.memory.readContents(characterId, chatId);
            const cost =
                contents &&
                rebuildCost(
                    store,
                    { chaId: characterId, chatId },
                    { mode: "fresh", turns: 1 },
                    characterKinds.characters,
                    characterKinds.versions,
                );
            if (!contents || !cost) {
                return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
            }
            if (cost.calls > 0) {
                return c.json(
                    { error: "This chat has turns to record, so starting over records them", reason: "changed" },
                    409,
                );
            }
            const remove = {
                pages: [...contents.pages, ...contents.trash].map(({ id }) => id),
                events: contents.events.map(({ id }) => id),
                threads: contents.threads.map(({ id }) => id),
                facts: contents.facts.map(({ id }) => id),
            };
            const cleared =
                remove.pages.length +
                    remove.events.length +
                    remove.threads.length +
                    remove.facts.length +
                    (contents.heldCandidates?.length ?? 0) >
                0;
            const emptied = { ...contents, pages: [], events: [], threads: [], facts: [] };
            const declines = cleared && chatAdoptionHold(store, characterId, chatId, emptied) > 0;
            return compressedJson(c, {
                revision: store.memory.write(
                    characterId,
                    chatId,
                    { epoch, baseRevision: revision, dropChapters: true, allowSceneRemoval: true },
                    cleared
                        ? { remove, heldCandidates: [], ...(declines ? { adoptionDeclined: true as const } : {}) }
                        : {},
                ),
                cleared,
            } satisfies StructuredMemoryClearAnswer);
        } catch (error) {
            return failureResponse(c, error);
        }
    });

    app.post(
        `${STRUCTURED_MEMORY_PATH}/:characterId/:chatId/rebuild/abandon`,
        limiter,
        authenticated,
        limitBody,
        async (c) => {
            const characterId = c.req.param("characterId");
            const chatId = c.req.param("chatId");
            if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
                return c.json({ error: "characterId and chatId must be ids" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) return read.response;
            const runId = isPlainObject(read.body) ? read.body.runId : undefined;
            if (typeof runId !== "string" || !runId.length) {
                return c.json({ error: "runId must be a nonempty string" }, 400);
            }
            const epoch = c.req.header(RESOURCE_EPOCH_HEADER);
            if (epoch !== store.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
            }
            if (chatHeld(characterId, chatId) || store.chatTrashState(characterId, chatId)?.trashedAt != null) {
                return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);
            }
            try {
                maintenance.assertOpen();
                const contents = store.memory.readContents(characterId, chatId);
                if (!contents) {
                    return c.json({ error: REFUSAL_TEXT.chatGone, reason: "chatGone" }, 404);
                }
                const { revision } = contents;
                const run = store.memory.rebuild.status(characterId, chatId);
                if (!run) {
                    return compressedJson(c, { revision, abandoned: false } satisfies StructuredMemoryAbandonAnswer);
                }
                if (run.runId !== runId) {
                    return c.json({ error: REFUSAL_TEXT.changed, reason: "changed" }, 409);
                }
                cancelTask(characterId, chatId);
                return compressedJson(c, {
                    revision,
                    abandoned: store.memory.rebuild.abandon(characterId, chatId, epoch),
                } satisfies StructuredMemoryAbandonAnswer);
            } catch (error) {
                return failureResponse(c, error);
            }
        },
    );
}
