import {
    chatHypaV3Preset,
    chatMemoryAlgorithm,
    chatMemoryEnabled,
    chatMemoryProfileId,
} from "../../../shared/chatMemory.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
    Chat,
    Database,
    Message,
    ModelPreset,
    ModelProfile,
    RisuPersona,
    botPreset,
    character,
    groupChat,
} from "../../../shared/database.ts";
import { selectedHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { GenerationContext, MemoryTokenPolicy } from "../../../shared/jobs.ts";
import type { ChatGroupResult, ChatOp, ChatRecord } from "../../../shared/chats.ts";
import { LLMFormat, type LLMModel } from "../../../shared/llm.ts";
import type { HypaV3Preset } from "../../../shared/memory.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { COLLECTION_KIND, type CollectionKind, SECTION_KIND, forwardPresetRoots } from "../../../shared/sections.ts";
import {
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_ALGORITHM,
    structuredMemoryInstructionsOverride,
    structuredMemoryLanguageOverride,
    type StructuredMemoryStage,
} from "../../../shared/structuredMemory.ts";
import { type ChatWriteChange, messageOrderAfterChange } from "../data/chatStore.ts";
import {
    characterShell,
    forwardPersonaRoots,
    forwardSelectedPreset,
    projectCollections,
    projectSections,
} from "../data/databaseProjection.ts";
import type { ResourceKind, ResourceKindRegistry } from "../data/kinds.ts";
import { isValidResourceId, type ResourceStore, type StoredResource } from "../data/resourceStore.ts";
import { resolveJobRequestModel, resolveServerFallbackProfileId } from "../llm/request.ts";
import {
    buildRequestDb,
    type LoadedRequestDb,
    mainModelOf,
    mainModelTakesImages,
    tokenScopeFor,
} from "../llm/settings.ts";
import {
    bindingLookup,
    checkChatBinding,
    chatBindingRefusalMessage,
    type ChatBindingMode,
    type ChatBindingRefusal,
} from "./chatBinding.ts";
import {
    type CharacterKinds,
    characterVersionsKind,
    overlayPinnedVersion,
    pinnedVersionId,
    readEffectiveCharacter,
} from "./effectiveCharacter.ts";
import { GenerationRunnerError, type RunningJob } from "./generationJobs.ts";

/**
 * What a job reads, loaded at the job's start and kept apart in two parts:
 *
 * - frozen identity and configuration: `db` (the database projection the CBS evaluator and lore
 *   activation read, assembled for the chat's memory preset and the job's prompt and model presets
 *   and personas, with every credential field `""` as in the client's mirror), the two presets,
 *   the profiles and personas, `memoryProfileId` (the chat's memory connection), and `request` (the request layer's
 *   own settings, credentials included).
 *   Settings changed while the job runs do not reach it;
 * - the live overlay: the job's chat and the characters, which `refreshChat` and `refreshCharacter`
 *   read again after the job's own writes and after a callback that may have written. After the
 *   job's own write of its chat, `refreshChatAfterWrite` lays the write's stored change onto the chat
 *   instead, and reads the chat whole only when that change cannot be adopted. A detached scope
 *   keeps its own chat copy throughout the job; chat edits stay local and character/persona setters refuse.
 *
 * The chat's owner in `db.characters` is its effective character (`effectiveCharacter.ts`): for a chat
 * pinned to a character version snapshot, the stored record under that snapshot's card. Every reader
 * of the projection (prompt assembly, scripts, the CBS host, memory) therefore reads the pinned card.
 * Every other character of the projection is its stored record.
 *
 * Prompt readers can derive a history view without a reroll's carrier; write readers always keep it.
 * Both stay on the main thread: neither the projection nor `request` is ever sent to Lua or a tab.
 */
export type JobScope = {
    /** The job owns its chat copy: refreshes leave it alone and chat/character edits never persist. */
    detached?: boolean;
    /** While assembling an in-place reroll, prompt readers omit this stored carrier. */
    rerollHistoryMessageId?: string;

    db: Database;
    characterId: string;
    chatId: string;
    /** The revision of the projection's chat: as last read, or as the adopted own change left it. */
    chatRevision: string;
    /**
     * The chat's source generation (`ResourceStore.readChatSource`), read in the same synchronous
     * call as the chat snapshot the projection holds: a whole-chat `replace` or a delete since then
     * shows as another value. A by-id write (`meta`, a message op) keeps it, so an adopted own
     * change keeps the value read with the snapshot it was laid onto.
     */
    chatSourceGeneration?: number;
    /** The job's prompt preset (`context.presetId`). */
    promptPreset: botPreset;
    /** The job's model preset (`context.modelPresetId`). */
    modelPreset: ModelPreset;
    /** Captured model profiles, shared by the job's main and auxiliary requests. */
    modelProfiles: ModelProfile[];
    /** The chat's named memory connection, captured at load and unchanged by live chat refreshes. */
    readonly memoryProfileId?: string;
    /**
     * The job's persona (`context.personaId`): the chat's bound persona (a transform's is its display
     * persona), also the forwarded `db.username` and `db.personaPrompt`. A chat job has no separate
     * selected persona: `context.selectedPersonaId` is not read.
     */
    effectivePersona: RisuPersona;
    request: LoadedRequestDb;
    /**
     * The character version snapshot whose card the owner in `db.characters` carries (`current`), with
     * the revision of the snapshot record read; null while the owner is the stored record alone. One
     * holder object per load: the scopes derived from it (`scopeWithPreset`) share the projection's
     * characters, so they share what a refresh through any of them recorded here.
     */
    characterVersion?: { current: { id: string; revision: string } | null };
    /** Live character revisions for refreshes. A null revision means the character is gone. */
    characterRevisions?: Map<string, string | null>;
    /**
     * The characters kind, set by the load: the projection holds only the chat's characters, so a
     * chat read again (`refreshChat`) reads the speakers it gained.
     */
    charactersKind?: ResourceKind;
};

function kindOf(kinds: ResourceKindRegistry, name: string): ResourceKind {
    const kind = kinds.get(name);
    if (!kind) {
        throw new Error(`Unknown resource kind ${name}`);
    }
    return kind;
}

/** The job's ids are not its chat's binding: 409, with the refusal. */
export class ChatBindingError extends GenerationRunnerError {
    readonly refusal: ChatBindingRefusal;
    constructor(refusal: ChatBindingRefusal) {
        super(409, chatBindingRefusalMessage(refusal));
        this.name = "ChatBindingError";
        this.refusal = refusal;
    }
}

/**
 * The job's chat names a character version snapshot that is gone (unlisted by the owner, without a
 * record, or another character's): 409 with the code `characterVersionGone`. The job does not fall
 * back to the owner's current card.
 */
export class CharacterVersionGoneError extends GenerationRunnerError {
    readonly versionId: string;
    constructor(versionId: string) {
        super(409, "The chat's character version no longer exists", { code: "characterVersionGone" });
        this.name = "CharacterVersionGoneError";
        this.versionId = versionId;
    }
}

/**
 * The effective character of `chat` as stored now, for a reader that holds no job scope (a route, a
 * cost preview): `readEffectiveCharacter`, with a pin whose snapshot is gone thrown as
 * `CharacterVersionGoneError` so the reader cannot go on as if the chat had no card. Undefined when
 * the owner has no record.
 */
export function requireEffectiveCharacter(
    store: Pick<ResourceStore, "get">,
    kinds: CharacterKinds,
    characterId: string,
    chat: Pick<Chat, "characterVersionId"> | null | undefined,
): character | groupChat | undefined {
    const effective = readEffectiveCharacter(store, kinds, characterId, chat);
    if (effective?.missingVersionId !== undefined) {
        throw new CharacterVersionGoneError(effective.missingVersionId);
    }
    return effective?.character;
}

/**
 * The resource kinds for a scope. Jobs use all collections and display supplies its own subset.
 * `characterVersions` is separate because a load reads only the snapshot its chat names.
 */
export function jobScopeKinds(
    kinds: ResourceKindRegistry,
    collections: readonly CollectionKind[] = Object.values(COLLECTION_KIND),
): ResourceKind[] {
    const kind = (name: string) => kindOf(kinds, name);
    return [
        ...Object.values(SECTION_KIND).map(kind),
        ...collections.map(kind),
        kind(RESOURCE_KIND.presets),
        kind(RESOURCE_KIND.modules),
        kind(RESOURCE_KIND.characters),
    ];
}

/**
 * The characters a job reads besides its chat's owner: the speaker the job names (`speakerChaId`)
 * and the stored message speakers (`saying`). Display also loads the requested target sources.
 */
function chatCharacters(chat: Chat, context: GenerationContext): string[] {
    const ids: string[] = [];
    if (context.speakerChaId) {
        ids.push(context.speakerChaId);
    }
    for (const message of chat.message ?? []) {
        if (message.saying) {
            ids.push(message.saying);
        }
    }
    return ids;
}

/** Admission's detached rows, all tagged with their source revisions and epoch. */
export type AdmissionSnapshot = {
    epoch: string;
    chat: ReturnType<ResourceStore["readChatSource"]>;
    records: CharacterRead[];
    pinnedVersion?: StoredResource<unknown>;
};

/** A character read as stored, including a missing one with a null revision. */
export type CharacterRead = ReturnType<ResourceStore["readRefs"]>["items"][number];

/**
 * The chat's owner, then the characters of `chatCharacters` and of `extra`, read by id (a missing
 * one left out of the records but passed to `remember`); none when the chat or its owner is gone
 * (the load then fails on the owner). `remember` sees every read as stored, before any projection.
 */
export function readCharacters(
    read: (ids: string[]) => CharacterRead[],
    context: GenerationContext,
    chat: unknown,
    extra: ((chat: Chat, owner: character | groupChat) => Iterable<string>) | undefined,
    remember: (record: CharacterRead) => void,
    cachedOwner?: CharacterRead,
): StoredResource<unknown>[] {
    const ownerRead = cachedOwner ?? read([context.characterId])[0];
    remember(ownerRead);
    if (!chat || ownerRead.data === null || ownerRead.revision === null) {
        return [];
    }
    const records: StoredResource<unknown>[] = [
        { id: context.characterId, revision: ownerRead.revision, data: ownerRead.data },
    ];
    const owner = ownerRead.data as character | groupChat;
    // An id no record can have (a stray `saying`, say) is one no read finds.
    const ids = new Set<string>();
    for (const id of [...chatCharacters(chat as Chat, context), ...(extra?.(chat as Chat, owner) ?? [])]) {
        if (id !== context.characterId && isValidResourceId(id)) {
            ids.add(id);
        }
    }
    for (const item of read([...ids])) {
        remember(item);
        if (item.data !== null && item.revision !== null) {
            records.push({ id: item.id, revision: item.revision, data: item.data });
        }
    }
    return records;
}

/** Collections used by the memory panel's model resolution, tokenizer, preset selection and request triggers. */
const MEMORY_PANEL_COLLECTIONS = [
    COLLECTION_KIND.personas,
    COLLECTION_KIND.modelPresets,
    COLLECTION_KIND.modelProfiles,
    COLLECTION_KIND.hypaV3Presets,
    COLLECTION_KIND.customModels,
    COLLECTION_KIND.credentials,
    COLLECTION_KIND.enabledModules,
];

/**
 * Reads the job's scope in consecutive synchronous store reads (no await between them, so one
 * committed state). The ids are the ones the client sent: they are checked against the chat's
 * binding first (`binding`, default `send`; `ChatBindingError` 409), then a missing character,
 * chat, prompt or model preset, or persona fails the job (`GenerationRunnerError` 404), never a
 * redirect to another record.
 *
 * Only the chat's owner and the speakers named by `chatCharacters` are read. A character read
 * later (`refreshCharacter`) joins the projection then. The owner is projected as the
 * chat's effective character; a chat pinned to a snapshot that is gone fails the load
 * (`CharacterVersionGoneError` 409) after the checks above.
 * `memoryPanel` uses the caller's metadata and only the collections required for read-only checks
 * of the bound writer and tokenizer. It keeps the chat's module selections and persona intact.
 */
export function loadJobScope(
    store: ResourceStore,
    kinds: ResourceKindRegistry,
    context: GenerationContext,
    options: {
        binding?: ChatBindingMode;
        /** A `chatMeta` read in this synchronous operation, with an empty message list. */
        memoryPanel?: ChatRecord;
        /** Detached lists from a binding lookup in the same operation, consumed once like admission. */
        bindingRecords?: readonly CharacterRead[];
        admission?: AdmissionSnapshot;
    } = {},
): JobScope {
    const charactersKind = kindOf(kinds, RESOURCE_KIND.characters);
    const admission = options.admission?.epoch === store.epoch() ? options.admission : undefined;
    const cached = new Map(
        (admission?.records ?? options.bindingRecords)
            ?.filter((record) => store.revisionOf(kindOf(kinds, record.kind), record.id) === record.revision)
            .map((record) => [record.kind, record]),
    );
    const collections = options.memoryPanel ? MEMORY_PANEL_COLLECTIONS : undefined;
    const read = store.readKinds(
        jobScopeKinds(kinds, collections).filter((kind) => kind !== charactersKind && !cached.has(kind.name)),
    );
    for (const [kind, record] of cached) {
        if (kind !== RESOURCE_KIND.characters)
            read.kinds[kind] =
                record.revision === null ? [] : [{ id: record.id, revision: record.revision, data: record.data }];
    }
    const chatRecord = options.memoryPanel
        ? {
              ...options.memoryPanel,
              sourceGeneration: store.chatSourceGeneration(context.characterId, context.chatId),
          }
        : admission?.chat.characterId === context.characterId &&
            admission.chat.id === context.chatId &&
            admission.chat.revision === store.chatRevision(context.characterId, context.chatId) &&
            admission.chat.sourceGeneration === store.chatSourceGeneration(context.characterId, context.chatId)
          ? admission.chat
          : store.readChatSource(context.characterId, context.chatId);
    const characterRevisions = new Map<string, string | null>();
    read.kinds[RESOURCE_KIND.characters] = readCharacters(
        (ids) => store.readRefs(ids.map((id) => ({ kind: charactersKind, id }))).items,
        context,
        chatRecord.data,
        undefined,
        (record) => characterRevisions.set(record.id, record.revision),
        cached.get(RESOURCE_KIND.characters),
    );
    const single = (name: string): any => read.kinds[name]?.find((record) => record.id === SINGLETON_RESOURCE_ID)?.data;

    const db: Record<string, unknown> = {};
    projectSections(db, single);
    projectCollections(db, single, collections);
    const presets = (single(RESOURCE_KIND.presets) ?? []) as botPreset[];
    db.botPresets = presets;
    db.modules = single(RESOURCE_KIND.modules) ?? [];

    // The chat and its binding before the records the ids name, so a bound record deleted since the
    // job was created reports the binding problem rather than a missing record.
    if (!chatRecord.data || chatRecord.revision === null) {
        throw new GenerationRunnerError(404, "The job's chat no longer exists");
    }
    const storedOwner = read.kinds[RESOURCE_KIND.characters]?.find((record) => record.id === context.characterId)
        ?.data as Readonly<{ supaMemory?: unknown }> | undefined;
    const refusal = checkChatBinding(
        chatRecord.data as Chat,
        bindingLookup(presets, db.modelPresets, db.personas),
        context,
        options.binding ?? "send",
        {
            memoryEnabled: chatMemoryEnabled(chatRecord.data as Chat, storedOwner, {
                hypaV3Presets: db.hypaV3Presets as HypaV3Preset[] | undefined,
                hypaV3PresetId: db.hypaV3PresetId as string | undefined,
            }),
        },
    );
    if (refusal) {
        throw new ChatBindingError(refusal);
    }

    const preset = presets.find((record) => record?.id === context.presetId);
    if (!preset) {
        throw new GenerationRunnerError(404, "The job's preset no longer exists");
    }
    const modelPreset = ((db.modelPresets ?? []) as ModelPreset[]).find(
        (record) => record?.id === context.modelPresetId,
    );
    if (!modelPreset) {
        throw new GenerationRunnerError(404, "The job's model preset no longer exists");
    }
    const personas = (db.personas ?? []) as RisuPersona[];
    const personaById = (id: string | null | undefined) => {
        const found = personas.find((record) => record?.id === id);
        if (!found) {
            throw new GenerationRunnerError(404, "The job's persona no longer exists");
        }
        return found;
    };
    const effectivePersona = personaById(context.personaId);

    const modelProfiles = db.modelProfiles as ModelProfile[];
    // The forwarding layer's view for this job: the prompt and derived model/profile roots, the
    // job persona's fields, and the selection indexes.
    forwardSelectedPreset(db, presets, preset, modelPreset, modelProfiles);
    forwardPersonaRoots(db, effectivePersona, personas);
    // Only this scope's projection changes; the stored default selection stays untouched.
    const memoryPreset = chatHypaV3Preset(
        db.hypaV3Presets as HypaV3Preset[],
        db.hypaV3PresetId as string | undefined,
        chatRecord.data as Chat,
    );
    if (memoryPreset && memoryPreset.id === (chatRecord.data as Chat).memoryPresetId) {
        db.hypaV3PresetId = memoryPreset.id;
    }

    const memoryProfileId = chatMemoryProfileId(chatRecord.data as Chat);

    const characters = (read.kinds[RESOURCE_KIND.characters] ?? []).map((record) => characterShell(record.data));
    db.characters = characters;
    const ownerIndex = characters.findIndex((entry) => entry.chaId === context.characterId);
    if (ownerIndex < 0) {
        throw new GenerationRunnerError(404, "The job's chat no longer exists");
    }
    // Before the request settings below, which take the owner's name.
    const versions = characterVersionsKind(kinds);
    const pinned = admission?.pinnedVersion;
    const effective = overlayPinnedVersion(
        store,
        versions,
        characters[ownerIndex],
        chatRecord.data as Chat,
        pinned && versions && store.revisionOf(versions, pinned.id) === pinned.revision ? pinned : undefined,
    );
    if (effective.missingVersionId !== undefined) {
        throw new CharacterVersionGoneError(effective.missingVersionId);
    }
    const owner = effective.character;
    characters[ownerIndex] = owner;
    const characterVersion = {
        current:
            effective.versionId === undefined ? null : { id: effective.versionId, revision: effective.versionRevision },
    };
    setChats(owner, [chatRecord.data as Chat]);

    const speaker = characters.find((entry) => entry.chaId === context.speakerChaId);
    const request = buildRequestDb(
        single,
        {
            presetId: preset.id,
            modelPresetId: modelPreset.id,
            personaId: effectivePersona.id,
            selectedPersonaId: effectivePersona.id,
            selectedCharacterId: context.characterId,
            speakerId: context.speakerChaId ?? null,
        },
        {
            selectedCharacterName: `${owner.name}`,
            speakerName: speaker ? `${speaker.name}` : null,
            withdrawals: store.withdrawals(),
            characterVersionId: characterVersion.current?.id ?? null,
        },
    );

    return {
        db: db as unknown as Database,
        characterId: context.characterId,
        chatId: context.chatId,
        chatRevision: chatRecord.revision,
        chatSourceGeneration: chatRecord.sourceGeneration,
        characterVersion,
        characterRevisions,
        charactersKind,
        promptPreset: preset,
        modelPreset,
        modelProfiles,
        memoryProfileId,
        effectivePersona,
        request,
    };
}

/** Apply a chain's captured preset without another transcript or resource read. */
export function scopeWithPreset(scope: JobScope, preset: botPreset): JobScope {
    const db = { ...scope.db };
    forwardSelectedPreset(
        db as unknown as Record<string, unknown>,
        db.botPresets,
        preset,
        scope.modelPreset,
        scope.modelProfiles,
    );
    const requestDb = { ...scope.request.db };
    forwardPresetRoots(
        requestDb as unknown as Record<string, unknown>,
        preset as unknown as Record<string, unknown>,
        scope.modelPreset,
        scope.modelProfiles,
    );
    return { ...scope, db, promptPreset: preset, request: { ...scope.request, db: requestDb } };
}

/**
 * Admits the job's plugin provider models: the descriptors the tab registered when it
 * created the job, each under its own id `pluginmodel:::<name>` and as a plugin model whatever
 * format it claims. Model resolution of the job's requests, counts, and assembly reads them from the
 * request projection.
 */

export function admitProviderModels(scope: JobScope, providers: readonly { name: string; model: LLMModel }[]): void {
    const pluginModels = providers
        .filter((entry) => entry.model.id === `pluginmodel:::${entry.name}`)
        .map((entry) => ({ ...structuredClone(entry.model), format: LLMFormat.Plugin }));
    scope.request = { ...scope.request, db: { ...scope.request.db, pluginModels } };
}

/**
 * How the job's prompt counts tokens (the runner's `ChatTokenCounter` for a speaker of `scope`), as a
 * credential-free `MemoryTokenPolicy`: an explicit projection of the request settings' main model,
 * request model, image rule, and tokenizer fields, never the token scope itself (it carries the
 * Google token).
 */
export function memoryTokenPolicy(scope: JobScope, chatAdditionalTokens: number): MemoryTokenPolicy {
    const requestDb = scope.request.db;
    const tokenScope = tokenScopeFor(requestDb);
    const requestModel =
        requestDb.aiModel === "openrouter"
            ? requestDb.openrouterRequestModel
            : requestDb.aiModel === "nanogpt"
              ? requestDb.nanogptRequestModel
              : undefined;
    return {
        chatAdditionalTokens,
        useName: scope.db.aiModel.startsWith("gpt") ? "noName" : "name",
        mainModel: structuredClone(mainModelOf(requestDb)),
        ...(requestModel !== undefined ? { requestModel } : {}),
        supportsInlayImage: mainModelTakesImages(requestDb),
        ...(scope.db.gptVisionQuality !== undefined ? { gptVisionQuality: scope.db.gptVisionQuality } : {}),
        tokenizer: {
            aiModel: tokenScope.aiModel,
            currentPluginProvider: tokenScope.currentPluginProvider,
            model: { ...tokenScope.model },
            pluginTokenizer: tokenScope.pluginTokenizer,
            customTokenizer: tokenScope.customTokenizer,
            googleClaudeTokenizing: tokenScope.googleClaudeTokenizing,
            useTokenizerCaching: tokenScope.useTokenizerCaching,
        },
    };
}

/**
 * The scope's chat memory preset as `memorySettingsFingerprint` hashes it: without `settings.structured`,
 * which only the Structured Memory part of the digest reads, so a change to it leaves another
 * algorithm's tasks current. The remaining keys keep their order.
 */
function fingerprintedHypaV3Preset(preset: HypaV3Preset | undefined): unknown {
    if (!preset?.settings) {
        return preset ?? null;
    }
    const { structured: _structured, ...settings } = preset.settings;
    return { ...preset, settings };
}

/** Resolve a named stage connection, or the chat's captured connection or memory slot when no id is set. */
export function resolveScopeMemoryModel(scope: JobScope, profileId?: string) {
    const id = profileId || scope.memoryProfileId;
    return resolveJobRequestModel(scope.request.db, "memory", id ? { profileId: id } : {});
}

/**
 * The server-capable fallback profile and resolved model for a memory stage in `scope`, or `null`
 * when no eligible fallback applies (none configured, same as primary, deleted, or Plugin/WebLLM).
 */
export function resolveScopeMemoryFallbackModel(scope: JobScope | undefined, profileId?: string) {
    if (!scope?.request?.db) return null;
    const primaryId = profileId || scope.memoryProfileId;
    const fallbackId = resolveServerFallbackProfileId(
        scope.request.db,
        "memory",
        primaryId ? { profileId: primaryId } : {},
    );
    if (!fallbackId) return null;
    const model = resolveJobRequestModel(scope.request.db, "memory", { profileId: fallbackId });
    return model.kind === "resolved" ? { profileId: fallbackId, model } : null;
}

/** Whether any requested stage needs a tab, using the scope's captured memory preset. */
export function structuredMemoryStagesUsePlugin(
    scope: JobScope,
    stages: readonly StructuredMemoryStage[] = ["patch", "compact"],
): boolean {
    const { stageProfiles } = normalizeStructuredMemorySettings(selectedHypaV3Preset(scope.db)?.settings?.structured);
    return stages.some((stage) => {
        const model = resolveScopeMemoryModel(scope, stageProfiles[stage]);
        return model.kind === "resolved" && model.modelInfo.format === LLMFormat.Plugin;
    });
}

function memoryModelProjection(scope: JobScope, profileId?: string) {
    const memory = resolveScopeMemoryModel(scope, profileId);
    if (memory.kind === "refused") {
        return { refused: memory.result };
    }
    // A connection's compaction settings count for the main slot's sends alone.
    const { dynamicCompaction: _dynamicCompaction, ...profile } = memory.profile ?? {};
    return {
        aiModel: memory.aiModel,
        profile: memory.profile ? profile : null,
        format: memory.modelInfo.format,
        internalID: memory.modelInfo.internalID ?? null,
        // A custom model's definition (its endpoint) lives outside the profile.
        customModel: memory.db.customModels?.find((model) => model.id === memory.aiModel) ?? null,
        temperature: memory.db.temperature ?? null,
        maxResponse: memory.db.maxResponse ?? null,
    };
}

/**
 * A digest of the memory-relevant settings of `scope` (`MemoryTaskInput.settingsFingerprint`): the
 * chat's HypaV3 preset, its memory connection as a job's request resolves it (the model, its profile,
 * which names a credential but holds none, the descriptor's format and wire id, a custom model's
 * definition, and the request's temperature and response size, or the refusal), and the embedding
 * model with its custom endpoint and model (never its key). When this chat selects Structured Memory
 * alone it also covers the writer: the preset's recording settings and named patch and compaction
 * models through the same projection, the owner's and the chat's language overrides, `db.language`,
 * which an empty language follows, and the owner's writer-instruction
 * override, present only while set so an owner without one keeps its digest. The key is absent otherwise,
 * so no other algorithm's digest depends on them. The analysis digest for a failed writer run
 * excludes the HypaV3-only preset fields and the later stages' connections.
 */
export function memorySettingsFingerprint(scope: JobScope, purpose: "task" | "analysis" = "task"): string {
    const db = scope.db;
    const preset = selectedHypaV3Preset(db);
    const projection = {
        hypaV3Preset: purpose === "task" ? fingerprintedHypaV3Preset(preset) : undefined,
        memoryModel: memoryModelProjection(scope),
        hypaModel: db.hypaModel ?? null,
        hypaCustom: { url: db.hypaCustomSettings?.url ?? "", model: db.hypaCustomSettings?.model ?? "" },
        ...(purpose === "analysis" || chatMemoryAlgorithm(scopeChat(scope)) === STRUCTURED_MEMORY_ALGORITHM
            ? { structuredMemory: structuredMemoryFingerprint(scope, preset, purpose) }
            : {}),
    };
    return createHash("sha256").update(JSON.stringify(projection)).digest("base64url");
}

/**
 * What Structured Memory's writer adds to `memorySettingsFingerprint`. Highlights mark commit history,
 * `eventsPerGroup` sizes Timeline groups and chapters, `threadReminderTurns` is a display setting,
 * and `chapterAuto` and the chapter and review connections apply after recording.
 * `patchBatchEvents` and `patchFlushImportant` control when page updates run, without changing analysis input.
 * Older-turn rebuild grouping settings affect only new plans, so they also stay outside the digest.
 * `dynamicCompaction` shapes what a send transmits, never what the writer records.
 * Edits to these settings keep queued runs current; leaving them unset preserves the digest too.
 * Stage profile ids stay out of settings; only named patch and compaction models add projections,
 * preserving unset digests.
 */
function structuredMemoryFingerprint(
    scope: JobScope,
    preset: HypaV3Preset | undefined,
    purpose: "task" | "analysis",
): unknown {
    const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
    const chat = scopeChat(scope);
    const {
        highlightMode: _mode,
        highlightKinds: _kinds,
        highlightChangeGrade: _grade,
        eventsPerGroup: _eventsPerGroup,
        threadReminderTurns: _threadReminderTurns,
        chapterAuto: _chapterAuto,
        patchBatchEvents: _patchBatchEvents,
        patchFlushImportant: _patchFlushImportant,
        rebuildCompactOlder: _rebuildCompactOlder,
        rebuildRecentTurns: _rebuildRecentTurns,
        rebuildOlderMaxTurns: _rebuildOlderMaxTurns,
        rebuildOlderMaxTokens: _rebuildOlderMaxTokens,
        dynamicCompaction: _dynamicCompaction,
        stageProfiles,
        ...settings
    } = normalizeStructuredMemorySettings(preset?.settings?.structured);
    const ownerInstructions = structuredMemoryInstructionsOverride(owner);
    return {
        settings,
        ownerLanguage: structuredMemoryLanguageOverride(owner) ?? null,
        chatLanguage: structuredMemoryLanguageOverride(chat) ?? null,
        uiLanguage: scope.db.language ?? null,
        // Present only while set, so an owner without instructions keeps the digest its queued tasks hold.
        ...(ownerInstructions === undefined ? {} : { ownerInstructions }),
        ...(purpose === "task" && (stageProfiles.patch || stageProfiles.compact)
            ? {
                  stageModels: {
                      ...(stageProfiles.patch ? { patch: memoryModelProjection(scope, stageProfiles.patch) } : {}),
                      ...(stageProfiles.compact
                          ? { compact: memoryModelProjection(scope, stageProfiles.compact) }
                          : {}),
                  },
              }
            : {}),
    };
}

/** A projection character's chats (a group's are typed read-only; the projection is the job's own copy). */
function setChats(owner: character | groupChat, chats: Chat[]): void {
    (owner as unknown as { chats: Chat[] }).chats = chats;
}

/** The job's chat in the projection (the one chat its owner carries). */
export function scopeChat(scope: JobScope): Chat | undefined {
    const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
    return owner?.chats.find((chat) => chat.id === scope.chatId) as Chat | undefined;
}

/** Clone all evaluation data; resource-kind implementations carry functions and are immutable services. */
export function cloneDetachedScope(scope: JobScope): JobScope {
    const { charactersKind, ...data } = scope;
    return { ...structuredClone(data), charactersKind, detached: true };
}

/** Replace both view-cache identities without changing the stored revision; message edits need a new list too. */
export function replaceScopeChat(scope: JobScope, chat: Chat): void {
    const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
    if (owner) {
        setChats(owner, [{ ...chat }]);
    }
}

const historyMessages = new WeakMap<JobScope, { source: Message[]; hidden: string; filtered: Message[] }>();

/** Read-only history list, cached until the stored list or hidden carrier changes. */
export function scopeHistoryMessages(scope: JobScope, chat: Chat): Message[] {
    const hidden = scope.rerollHistoryMessageId;
    if (!hidden) {
        return chat.message;
    }
    let cached = historyMessages.get(scope);
    if (!cached || cached.source !== chat.message || cached.hidden !== hidden) {
        cached = {
            source: chat.message,
            hidden,
            filtered: chat.message.filter((message) => message.chatId !== hidden),
        };
        historyMessages.set(scope, cached);
    }
    return cached.filtered;
}

/** Fresh metadata around the cached history list; stored chat stays intact for writes and adoption. */
export function scopeHistoryChat(scope: JobScope): Chat | undefined {
    const chat = scopeChat(scope);
    return chat && scope.rerollHistoryMessageId ? { ...chat, message: scopeHistoryMessages(scope, chat) } : chat;
}

type PendingChatMeta = { scriptstate?: Record<string, string>; note?: string };
const pendingMeta = new WeakMap<JobScope, PendingChatMeta>();
const jobMetadata = new WeakMap<RunningJob, ReturnType<typeof createChatMetadata>>();
const detachedMetadata = new WeakMap<JobScope, ReturnType<typeof detachedChatMetadataFor>>();
type ChatMetadataListener = {
    queued(patch: PendingChatMeta): void;
    flushed(before: Chat, revision: string, nextRevision: string | null): void;
};
const metadataListeners = new WeakMap<JobScope, Set<ChatMetadataListener>>();

/** Observe own queued metadata and its committed revision, never an external scope refresh. */
export function observeChatMetadata(scope: JobScope, listener: ChatMetadataListener): () => void {
    let listeners = metadataListeners.get(scope);
    if (!listeners) {
        listeners = new Set();
        metadataListeners.set(scope, listeners);
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (!listeners.size) metadataListeners.delete(scope);
    };
}

function chatMetadataOp(patch: PendingChatMeta): ChatOp & { op: "meta" } {
    const op: ChatOp & { op: "meta" } = { op: "meta" };
    if (patch.note !== undefined) op.set = { note: patch.note };
    if (patch.scriptstate) op.merge = { scriptstate: patch.scriptstate };
    return op;
}

/**
 * The scope already holds the queued values. Skip parsing the full metadata only when the
 * stored field delta confirms that exact overlay. A normalized value or a new variable map
 * still needs the stored copy, as does a nonprimitive Lua value that could retain an alias.
 * refreshChatAfterWrite checks the base and committed revisions before adopting this change.
 */
function remainingChatChange(change: ChatWriteChange | undefined, op: ChatOp & { op: "meta" }) {
    if (!change?.metaFields) return change;
    if (op.merge && Object.values(op.merge.scriptstate).some((value) => typeof value === "object")) return change;
    const queued = { set: op.set ?? {}, remove: [], ...(op.merge && { merge: op.merge }) };
    if (!isDeepStrictEqual(JSON.parse(change.metaFields), queued)) return change;
    const { meta: _meta, metaFields: _fields, ...remaining } = change;
    return remaining;
}

function applyQueuedChatMetadata(scope: JobScope, chat: Chat, patch: PendingChatMeta): void {
    if (patch.scriptstate) chat.scriptstate = { ...chat.scriptstate, ...patch.scriptstate };
    if (patch.note !== undefined) chat.note = patch.note;
    for (const listener of metadataListeners.get(scope) ?? []) listener.queued(patch);
}

/** Private setters for a detached evaluation: no live job binding, pending flush, or store writes. */
export function detachedChatMetadataFor(
    scope: JobScope,
): Pick<ReturnType<typeof createChatMetadata>, "check" | "flush" | "queue"> {
    if (!scope.detached) throw new Error("Detached metadata requires a detached scope");
    const previous = detachedMetadata.get(scope);
    if (previous) return previous;
    const metadata = {
        check() {},
        flush() {},
        queue(patch: PendingChatMeta) {
            const chat = scopeChat(scope);
            if (!chat) return;
            applyQueuedChatMetadata(scope, chat, patch);
        },
    };
    detachedMetadata.set(scope, metadata);
    return metadata;
}

/** A refreshed stored snapshot keeps the job's synchronous setters visible until their flush. */
function overlayChatMeta(scope: JobScope, chat: Chat): void {
    const pending = pendingMeta.get(scope);
    if (!pending) {
        return;
    }
    if (pending.scriptstate) {
        chat.scriptstate = { ...chat.scriptstate, ...pending.scriptstate };
    }
    if (pending.note !== undefined) {
        chat.note = pending.note;
    }
}

/**
 * One metadata batch per job, bound only to its live chat scope. Setters replace the variable map:
 * display copies may share the old map. The microtask runs before another request or abort timer;
 * job output and writes flush synchronously through the registered hook.
 * Detached scopes apply setters only to their copy, register no flush, and discard any pending flush.
 */
function createChatMetadata(job: RunningJob, store: ResourceStore, initialScope: JobScope) {
    let scope = initialScope;
    let scheduled = false;
    let failure: unknown;
    let failed = false;
    let latch: (error: unknown) => unknown = (error) => error;
    const clear = () => {
        pendingMeta.delete(scope);
        job.setPendingFlush?.(null);
    };
    const check = () => {
        if (failed) {
            throw failure;
        }
    };
    const flush = () => {
        if (scope.detached) {
            clear();
            return;
        }
        check();
        const pending = pendingMeta.get(scope);
        if (!pending) {
            return;
        }
        try {
            // The chat must still exist; the variables need no fresh copy (a `merge` of the keys
            // onto the stored map keeps another writer's variables).
            const exists = refreshChat(store, scope);
            const current = scopeChat(scope);
            // This is its own write, never part of a caller's group or recursively flushed.
            clear();
            if (!exists || !current) {
                return;
            }
            const before = { ...current };
            const revision = scope.chatRevision;
            const op = chatMetadataOp(pending);
            const applied = job.write(() => ({
                chats: [{ characterId: scope.characterId, chatId: scope.chatId, baseRevision: revision, ops: [op] }],
            }));
            refreshChatAfterWrite(store, scope, applied.chats[0], remainingChatChange(applied.written?.chats[0], op));
            // Queueing already applied the fields to each read view. Advance only to this write's
            // revision: a stale merge or a publication listener's later edit is not our baseline.
            const result = applied.chats[0];
            for (const listener of metadataListeners.get(scope) ?? []) {
                listener.flushed(before, revision, result?.stale ? null : (result?.revision ?? null));
            }
            job.emitRecords({ chats: [{ characterId: scope.characterId, id: scope.chatId }] });
        } catch (error) {
            clear();
            failed = true;
            failure = error;
            failure = latch(error);
            throw failure;
        }
    };
    return {
        check,
        flush,
        bind(next: JobScope) {
            if (scope !== next) {
                flush();
                scope = next;
            }
        },
        queue(patch: PendingChatMeta, onFailure: (error: unknown) => unknown) {
            check();
            const chat = scopeChat(scope);
            if (!chat) {
                return;
            }
            latch = onFailure;
            const pending = pendingMeta.get(scope) ?? {};
            if (patch.scriptstate) {
                pending.scriptstate = { ...pending.scriptstate, ...patch.scriptstate };
            }
            if (patch.note !== undefined) {
                pending.note = patch.note;
            }
            applyQueuedChatMetadata(scope, chat, patch);
            if (scope.detached) {
                return;
            }
            pendingMeta.set(scope, pending);
            job.setPendingFlush?.(flush);
            if (!scheduled) {
                scheduled = true;
                queueMicrotask(() => {
                    scheduled = false;
                    try {
                        flush();
                    } catch (error) {
                        // Never throw out of a microtask: the latched failure ends the job at its
                        // next fence/explicit flush, including jobs without a registry hook.
                        try {
                            console.error("[Job] Chat metadata flush failed", error);
                        } catch {
                            // A broken logger must not escape the microtask either.
                        }
                    }
                });
            }
        },
    };
}

/** Shared by every live binding of a job; frozen/display bindings must not call this. */
export function chatMetadataFor(job: RunningJob, store: ResourceStore, scope: JobScope) {
    let metadata = jobMetadata.get(job);
    if (!metadata) {
        metadata = createChatMetadata(job, store, scope);
        jobMetadata.set(job, metadata);
    }
    metadata.bind(scope);
    return metadata;
}

/** Flush separately before another own-chat write, snapshot, or terminal revision is built. */
export function flushChatMetadata(job: RunningJob): void {
    jobMetadata.get(job)?.flush();
}

/** A preset-chain pick becomes the job's live scope after the old scope's writes land. */
export function bindChatMetadata(job: RunningJob, scope: JobScope): void {
    jobMetadata.get(job)?.bind(scope);
}

/**
 * Reads the job's chat again with its revision (before a write of the job, after a callback that
 * may have written, and after an own write whose change `refreshChatAfterWrite` cannot adopt):
 * stored data and revision come together, with the pending metadata laid over that snapshot.
 * Pending values carry no stored revision until their own flush commits.
 * A detached scope never reads the store or replaces its copy. Returns false when the chat is gone.
 */
export function refreshChat(store: ResourceStore, scope: JobScope): boolean {
    if (scope.detached) {
        return !!scopeChat(scope);
    }
    if (store.chatRevision(scope.characterId, scope.chatId) === scope.chatRevision && scopeChat(scope)) {
        return true;
    }
    const record = store.readChatSource(scope.characterId, scope.chatId);
    const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId);
    if (!owner) {
        return false;
    }
    if (!record.data || record.revision === null) {
        setChats(owner, []);
        return false;
    }
    setChats(owner, [record.data as Chat]);
    scope.chatRevision = record.revision;
    scope.chatSourceGeneration = record.sourceGeneration;
    overlayChatMeta(scope, record.data as Chat);
    if (scope.charactersKind) {
        addSpeakers(store, scope.charactersKind, scope, (record.data as Chat).message ?? []);
    }
    return true;
}

/**
 * After the job's own write of its chat: lays the change that write stored (`change`, the write's
 * `written` entry of the group whose result is `result`) onto the scope's copy instead of reading
 * the chat again. Only while the copy is exactly the change's base and nothing wrote the chat
 * since: the group applied on the current revision (not `stale`), the scope held the change's base
 * revision, and the stored revision is still the change's (a feed listener runs inside the
 * publishing write and may write the chat again before the write returns). The copy then equals a
 * fresh read at that revision (`adoptChange`), with the pending metadata laid over it and the
 * speakers of the changed rows read; `chatSourceGeneration` stays (a by-id change never moves it).
 * Anything else (no change: a whole-chat write, a remove and reappend of one id, a group that
 * applied nothing; a stale group; a copy the change does not fit) reads the chat whole
 * (`refreshChat`). A detached scope keeps its copy without reading or adopting stored data.
 * Returns false when the chat is gone.
 */
export function refreshChatAfterWrite(
    store: ResourceStore,
    scope: JobScope,
    result: ChatGroupResult | undefined,
    change: ChatWriteChange | undefined,
): boolean {
    if (scope.detached) {
        return !!scopeChat(scope);
    }
    const current = scopeChat(scope);
    if (
        current &&
        change &&
        result?.revision &&
        !result.stale &&
        scope.chatRevision === change.baseRevision &&
        result.revision === change.revision &&
        store.chatRevision(scope.characterId, scope.chatId) === change.revision
    ) {
        const adopted = adoptChange(current, change);
        if (adopted) {
            const owner = scope.db.characters.find((entry) => entry?.chaId === scope.characterId)!;
            setChats(owner, [adopted.chat]);
            scope.chatRevision = change.revision;
            overlayChatMeta(scope, adopted.chat);
            if (scope.charactersKind) {
                addSpeakers(store, scope.charactersKind, scope, adopted.rows);
            }
            return true;
        }
    }
    return refreshChat(store, scope);
}

/**
 * `chat` (the scope's copy at `change.baseRevision`) with `change` laid onto it, as a fresh read at
 * `change.revision` has it, and the rows it parsed; null when the change does not fit the copy
 * (`messageOrderAfterChange`: unique message ids holding every removed id, placeable rows, and
 * `change.count` messages after it).
 *
 * The rows the group left alone keep their order and their objects (a by-id group never moves
 * one); the changed and new rows are parsed from their stored `data` and placed after their
 * anchors, in the change's order (final position order). The metadata is the stored `meta` when
 * the group changed it, else the copy's. Nothing of `chat` is changed: the chat object is new and
 * so is its message list (scripts may hold the previous ones), except that a change without rows or
 * removals (metadata only, or a `begin`) keeps the list, since nothing in it changed.
 */
function adoptChange(chat: Chat, change: ChatWriteChange): { chat: Chat; rows: Message[] } | null {
    const before = chat.message;
    if (!Array.isArray(before)) {
        return null;
    }
    let rows: Message[] = [];
    let message = before;
    if (change.rows.length > 0 || change.removed.length > 0) {
        const ids = before.map((entry) => entry?.chatId);
        const order = messageOrderAfterChange(ids, change);
        if (!order) {
            return null;
        }
        rows = change.rows.map((row) => JSON.parse(row.data) as Message);
        // The kept messages come in their order in `before` (their ids are its unique ids).
        let next = 0;
        message = order.map((entry) => {
            if (typeof entry === "number") {
                return rows[entry];
            }
            while (ids[next] !== entry) {
                next += 1;
            }
            return before[next++];
        });
    }
    if (message.length !== change.count) {
        return null;
    }
    const data: Chat =
        change.meta !== undefined ? { ...(JSON.parse(change.meta) as Chat), message } : { ...chat, message };
    return { chat: data, rows };
}

/**
 * Reads into the projection the message speakers (`saying`) it lacks: a message written since the
 * load (by the job, a script, or another tab) may name a character the load did not read.
 * `messages` are the ones to look through: a whole read's list, or the rows an adopted change
 * parsed (the copy's other messages were looked through when they were read).
 */
function addSpeakers(
    store: ResourceStore,
    charactersKind: ResourceKind,
    scope: JobScope,
    messages: readonly Message[],
): void {
    const revisions = (scope.characterRevisions ??= new Map());
    const known = new Set(scope.db.characters.map((entry) => entry?.chaId));
    const missing = new Set<string>();
    for (const message of messages) {
        if (
            message.saying &&
            !known.has(message.saying) &&
            !revisions.has(message.saying) &&
            isValidResourceId(message.saying)
        ) {
            missing.add(message.saying);
        }
    }
    if (missing.size === 0) {
        return;
    }
    for (const item of store.readRefs([...missing].map((id) => ({ kind: charactersKind, id }))).items) {
        revisions.set(item.id, item.revision);
        if (item.data !== null) {
            scope.db.characters.push(characterShell(item.data));
        }
    }
}

/**
 * Reads one character record again into the projection (its chats kept); false when it is gone.
 *
 * The chat's owner is projected as the effective character of the scope's current chat copy, so it is
 * read again when its stored revision, the chat's pin, or the pinned snapshot's revision differs from
 * what the projection holds; a pin change therefore reaches a job here, as an edit of the owner does.
 * When the chat's pin names a snapshot that is gone, the projection is left as it was: the job ends
 * on the card it had, and the next admission refuses. An unchanged character costs revision lookups
 * only, no record read. Any other character is its stored record.
 */
export function refreshCharacter(
    store: ResourceStore,
    kinds: ResourceKindRegistry,
    scope: JobScope,
    characterId: string,
): boolean {
    const kind = kindOf(kinds, RESOURCE_KIND.characters);
    const revisions = (scope.characterRevisions ??= new Map());
    const index = scope.db.characters.findIndex((entry) => entry?.chaId === characterId);
    const revision = store.revisionOf(kind, characterId);
    const chat = characterId === scope.characterId ? scopeChat(scope) : undefined;
    const pin = pinnedVersionId(chat);
    const versionsKind = pin === undefined ? undefined : characterVersionsKind(kinds);
    const version = characterId === scope.characterId ? (scope.characterVersion ??= { current: null }) : undefined;
    const held = version?.current;
    const pinCurrent =
        pin === held?.id &&
        (pin === undefined || (versionsKind ? store.revisionOf(versionsKind, pin) : null) === held?.revision);
    if (
        revisions.has(characterId) &&
        revisions.get(characterId) === revision &&
        (revision === null ? index < 0 : index >= 0) &&
        pinCurrent
    ) {
        return revision !== null;
    }
    const row = store.get(kind, characterId);
    if (!row) {
        revisions.set(characterId, null);
        if (index >= 0) {
            scope.db.characters.splice(index, 1);
        }
        if (version) {
            version.current = null;
        }
        return false;
    }
    const chats = index >= 0 ? scope.db.characters[index].chats : [];
    const effective = overlayPinnedVersion(store, versionsKind, characterShell(row.data, chats), chat);
    if (effective.missingVersionId !== undefined) {
        // The stored revision is not recorded, so a later refresh looks again.
        return index >= 0;
    }
    revisions.set(characterId, row.revision);
    if (version) {
        version.current =
            effective.versionId === undefined ? null : { id: effective.versionId, revision: effective.versionRevision };
    }
    if (index >= 0) {
        scope.db.characters[index] = effective.character;
    } else {
        scope.db.characters.push(effective.character);
    }
    return true;
}
