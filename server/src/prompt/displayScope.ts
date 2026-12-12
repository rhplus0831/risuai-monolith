import { createHash } from "node:crypto";
import { readChatBindingIds } from "../../../shared/chatBinding.ts";
import type {
    Chat,
    Database,
    ModelPreset,
    ModelProfile,
    RisuPersona,
    botPreset,
    character,
    groupChat,
} from "../../../shared/database.ts";
import type { GenerationContext } from "../../../shared/jobs.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import {
    characterShell,
    forwardPersonaRoots,
    forwardSelectedPreset,
    projectCollections,
    projectSections,
} from "../data/databaseProjection.ts";
import type { ResourceKind, ResourceKindRegistry } from "../data/kinds.ts";
import { isValidResourceId, type ResourceStore } from "../data/resourceStore.ts";
import { bindingLookup, checkChatBinding, type SentBindingIds } from "../jobs/chatBinding.ts";
import { jobModules } from "../jobs/cbsHost.ts";
import {
    characterVersionsKind,
    overlayPinnedVersion,
    pinnedOwnerIdentity,
    pinnedVersionId,
} from "../jobs/effectiveCharacter.ts";
import { GenerationRunnerError } from "../jobs/generationJobs.ts";
import {
    CharacterVersionGoneError,
    ChatBindingError,
    jobScopeKinds,
    readCharacters,
    type CharacterRead,
    type JobScope,
} from "../jobs/jobScope.ts";
import { buildRequestDb } from "../llm/settings.ts";
import { DISPLAY_COLLECTIONS, DISPLAY_SCOPED_KINDS } from "./displayKinds.ts";
import type { DisplayReadInputs } from "./transformCache.ts";

/** Shared entries and request-owned data pinned by pending renders, including running continuations. */
export const MAX_RETAINED_BYTES = 64 * 1024 * 1024;
const MAX_CONFIGURATION_ENTRIES = 2;
const MAX_CONFIGURATION_BYTES = 32 * 1024 * 1024;
const MAX_TRANSCRIPT_ENTRIES = 8;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MAX_CARD_ENTRIES = 128;
const MAX_CARD_BYTES = 8 * 1024 * 1024;
/** Digests of stored characters, by id and revision, shared by loads and result-cache probes. */
const MAX_CHARACTER_IDENTITIES = 1_024;
const MAX_SCOPED_KEY_INPUTS = 256;
const MAX_MEMBER_DIGESTS = 4_096;
/** Object headers and storage slots include slack for V8's record and collection storage. */
const SNAPSHOT_OBJECT_BYTES = 64;
const SNAPSHOT_SLOT_BYTES = 32;
const SNAPSHOT_SCALAR_BYTES = 16;

/** An immutable raw entry's charge and the objects already covered by it. Pins outlive cache eviction. */
export type DisplayScopeEntry = {
    readonly bytes: number;
    readonly objects: WeakSet<object>;
};
type Entry<T> = DisplayScopeEntry & { readonly value: T };
type CacheBounds = { maxEntries: number; maxBytes: number };

/** Fixed-size content identities and admission bits, shared by loaded and zero-load cache probes. */
export type DisplayScopedKeyInputs = {
    ui: string;
    dynamicAssetsEditDisplay: boolean;
    modules: string;
    preset: string;
    modelPreset: string;
    modelProfiles: readonly string[];
    persona: string;
    admission: readonly boolean[];
};
type ScopedContext = SentBindingIds & { characterId: string; chatId: string };
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Bounded LRU for fixed-size digests, never retaining the records that produced them. */
function createDigestMemo<T>(maxEntries: number) {
    const entries = new Map<string, T>();
    return {
        get(key: string): T | undefined {
            const value = entries.get(key);
            if (value !== undefined) {
                entries.delete(key);
                entries.set(key, value);
            }
            return value;
        },
        set(key: string, value: T) {
            entries.delete(key);
            entries.set(key, value);
            if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
        },
        clear: () => entries.clear(),
    };
}

/** Conservative retained data estimate, stopping above `cap`; shared objects are skipped by identity. */
export function retainedBytes(
    value: unknown,
    cap: number,
    options: { objects?: WeakSet<object>; exclude?: readonly DisplayScopeEntry[] } = {},
): number {
    let bytes = 0;
    const seen = options.objects ?? new WeakSet<object>();
    const stack: unknown[] = [value];
    // UTF-16 length is a lower bound on UTF-8 bytes: reject huge strings without scanning them.
    const stringBytes = (text: string) => (text.length > cap - bytes ? cap + 1 : Buffer.byteLength(text));
    while (stack.length > 0 && bytes <= cap) {
        const value = stack.pop();
        if (typeof value === "string") {
            bytes += stringBytes(value);
        } else if (typeof value !== "object" || value === null) {
            if (typeof value === "number" || typeof value === "boolean") {
                bytes += SNAPSHOT_SCALAR_BYTES;
            }
        } else if (!seen.has(value) && !options.exclude?.some((entry) => entry.objects.has(value))) {
            seen.add(value);
            bytes += SNAPSHOT_OBJECT_BYTES;
            if (bytes > cap) {
                break;
            }
            if (value instanceof Map) {
                for (const [key, entry] of value) {
                    bytes += SNAPSHOT_SLOT_BYTES;
                    if (bytes > cap) {
                        return bytes;
                    }
                    stack.push(key, entry);
                }
            } else if (value instanceof Set) {
                for (const entry of value) {
                    bytes += SNAPSHOT_SLOT_BYTES;
                    if (bytes > cap) {
                        return bytes;
                    }
                    stack.push(entry);
                }
            } else {
                const record = value as Record<string, unknown>;
                for (const key in record) {
                    if (Object.hasOwn(record, key)) {
                        bytes += SNAPSHOT_SLOT_BYTES;
                        bytes += stringBytes(key);
                        if (bytes > cap) {
                            return bytes;
                        }
                        stack.push(record[key]);
                    }
                }
            }
        }
    }
    return bytes;
}

/** An LRU of raw reads; an oversized value still gets a handle but is never cached. */
function createEntryCache<T>(bounds: CacheBounds) {
    const entries = new Map<string, Entry<T>>();
    let bytes = 0;
    return {
        get(key: string): Entry<T> | undefined {
            const entry = entries.get(key);
            if (entry) {
                entries.delete(key);
                entries.set(key, entry);
            }
            return entry;
        },
        insert(key: string, value: T): Entry<T> {
            const objects = new WeakSet<object>();
            const entry = {
                value,
                objects,
                bytes: retainedBytes(value, Math.max(MAX_RETAINED_BYTES, bounds.maxBytes), { objects }),
            };
            if (bounds.maxEntries > 0 && entry.bytes <= bounds.maxBytes) {
                while (entries.size >= bounds.maxEntries || bytes + entry.bytes > bounds.maxBytes) {
                    const oldest = entries.keys().next().value!;
                    bytes -= entries.get(oldest)!.bytes;
                    entries.delete(oldest);
                }
                entries.set(key, entry);
                bytes += entry.bytes;
            }
            return entry;
        },
        clear() {
            entries.clear();
            bytes = 0;
        },
        stats: () => ({ entries: entries.size, bytes }),
    };
}

/**
 * Captures a display projection in synchronous reads. Raw settings, transcripts and cards are
 * reused by epoch and revision. Character shells and every context-dependent wrapper belong to
 * this request. Display callers must only mutate their target overlays, never the raw entries.
 * Completed scoped key inputs are memoized by all selection dependencies. Unrelated collection
 * edits require a load but can retain the result key; unchanged state keeps the zero-load path.
 *
 * The chat's owner is projected as the chat's effective character (`effectiveCharacter.ts`): a chat
 * pinned to a character version snapshot renders with that snapshot's card, read by id (the
 * `characterVersions` kind is never read whole and has no entry in the scope's `revisions`). The
 * owner's identity then covers the snapshot too (`ownerIdentity`), so the memos and result keys of
 * a pinned render never answer another snapshot's render or the head's.
 */
export function createDisplayScopeLoader(
    store: ResourceStore,
    kinds: ResourceKindRegistry,
    options: {
        configuration?: Partial<CacheBounds>;
        transcripts?: Partial<CacheBounds>;
        cards?: Partial<CacheBounds>;
    } = {},
) {
    const configurationKinds = () =>
        jobScopeKinds(kinds, DISPLAY_COLLECTIONS).filter((kind) => kind.name !== RESOURCE_KIND.characters);
    const configurationRevisions = () => store.readKindRevisions(configurationKinds());
    const configurationCache = createEntryCache<ReturnType<ResourceStore["readKinds"]>["kinds"]>({
        maxEntries: MAX_CONFIGURATION_ENTRIES,
        maxBytes: MAX_CONFIGURATION_BYTES,
        ...options.configuration,
    });
    const transcriptCache = createEntryCache<ReturnType<ResourceStore["readChatSource"]>>({
        maxEntries: MAX_TRANSCRIPT_ENTRIES,
        maxBytes: MAX_TRANSCRIPT_BYTES,
        ...options.transcripts,
    });
    const transcriptKey = (epoch: string, characterId: string, chatId: string, revision: string | null) =>
        JSON.stringify([epoch, characterId, chatId, revision, store.chatSourceGeneration(characterId, chatId)]);
    const cachedChat = (epoch: string, characterId: string, chatId: string, revision: string) =>
        transcriptCache.get(transcriptKey(epoch, characterId, chatId, revision))?.value.data as Chat | null | undefined;

    // The current global record owns one environment per retained chat. Replacing it drops
    // earlier inputs and their digest memos, except those pinned by running targets.
    let globalVariableMemo:
        | {
              key: string;
              value: Database["globalChatVariables"];
              inputs: WeakMap<Chat, DisplayReadInputs>;
          }
        | undefined;
    const readInputs = (
        epoch: string,
        revisions: ReadonlyMap<string, string>,
        chat: Chat,
        chatRevision: string,
        client: GenerationContext["client"],
    ): DisplayReadInputs => {
        const kind = kinds.get(RESOURCE_KIND.globalChatVariables)!;
        const revision = revisions.get(`${RESOURCE_KIND.globalChatVariables}/${SINGLETON_RESOURCE_ID}`);
        const key = JSON.stringify([epoch, revision]);
        if (globalVariableMemo?.key !== key) {
            const value = (
                revision === undefined ? undefined : store.get(kind, SINGLETON_RESOURCE_ID)?.data
            ) as Database["globalChatVariables"];
            globalVariableMemo = { key, value, inputs: new WeakMap() };
        }
        const previous = globalVariableMemo.inputs.get(chat);
        if (
            previous &&
            previous.chatRevision === chatRevision &&
            previous.viewport?.width === client?.viewport.width &&
            previous.viewport?.height === client?.viewport.height &&
            previous.browserLanguage === client?.browserLanguage
        ) {
            return previous;
        }
        const inputs = {
            chatRevision,
            scriptstate: chat.scriptstate,
            chatGlobals: chat.GLGlobalVariables,
            globals: globalVariableMemo.value,
            viewport: client ? { ...client.viewport } : undefined,
            browserLanguage: client?.browserLanguage,
        };
        globalVariableMemo.inputs.set(chat, inputs);
        return inputs;
    };
    // Unlike configuration and transcripts, cards still count in full toward each snapshot's
    // projection budget. Eviction never changes the lifetime or charge of a running render.
    const cards = createEntryCache<CharacterRead>({
        maxEntries: MAX_CARD_ENTRIES,
        maxBytes: MAX_CARD_BYTES,
        ...options.cards,
    });
    const characterIdentities = createDigestMemo<string>(MAX_CHARACTER_IDENTITIES);
    const scopedKeyInputs = createDigestMemo<DisplayScopedKeyInputs>(MAX_SCOPED_KEY_INPUTS);
    const memberDigests = createDigestMemo<string>(MAX_MEMBER_DIGESTS);
    const scopedMemoKey = (
        context: ScopedContext,
        epoch: string,
        revisions: ReadonlyMap<string, string>,
        chat: Chat,
        ownerIdentity: string,
    ): string =>
        digest([
            epoch,
            DISPLAY_SCOPED_KINDS.map((kind) => [kind, revisions.get(`${kind}/${SINGLETON_RESOURCE_ID}`) ?? null]),
            context.characterId,
            context.chatId,
            context.presetId,
            context.modelPresetId,
            context.personaId,
            ownerIdentity,
            chat.modules ?? [],
            // Keep raw ids too: module resolution reads bindedPersona directly, admission normalizes it.
            chat.bindedPersona ?? null,
            chat.promptPresetId ?? null,
            chat.modelPresetId ?? null,
        ]);

    /** A miss requires admission and selection to run again; no partial inputs can answer a probe. */
    const cachedKeyInputs = (
        context: ScopedContext,
        epoch: string,
        revisions: ReadonlyMap<string, string>,
        chat: Chat,
        ownerIdentity: string,
    ): DisplayScopedKeyInputs | undefined =>
        scopedKeyInputs.get(scopedMemoKey(context, epoch, revisions, chat, ownerIdentity));

    /** Hash stored members in property order. Occurrence, not id, distinguishes duplicate modules. */
    const keyInputsOf = (
        scope: JobScope,
        context: ScopedContext,
        epoch: string,
        chat: Chat,
    ): DisplayScopedKeyInputs => {
        const { db, revisions, modelPreset } = scope;
        const member = (kind: string, records: readonly unknown[], record: unknown): string => {
            if (record === undefined) return "missing";
            const index = records.indexOf(record);
            // Persona-embedded modules are not members of the stored module catalog.
            if (index === -1) return digest(record);
            const key = JSON.stringify([epoch, kind, revisions!.get(`${kind}/${SINGLETON_RESOURCE_ID}`), index]);
            const previous = memberDigests.get(key);
            if (previous !== undefined) return previous;
            const value = digest(record);
            memberDigests.set(key, value);
            return value;
        };
        const lookup = bindingLookup(db.botPresets, db.modelPresets, db.personas);
        const bound = readChatBindingIds(chat);
        const exists = (id: string | null | undefined, has: (id: string) => boolean) =>
            id !== null && id !== undefined && has(id);
        return {
            ui: digest({
                language: db.language,
                jailbreakToggle: db.jailbreakToggle,
                dynamicAssetsEditDisplay: db.dynamicAssetsEditDisplay,
            }),
            dynamicAssetsEditDisplay: !!db.dynamicAssetsEditDisplay,
            // Hash the resolved sequence before baseKey sorts other kinds; catalog indexes never escape.
            modules: digest(jobModules(scope).map((module) => member(RESOURCE_KIND.modules, db.modules, module))),
            preset: member(RESOURCE_KIND.presets, db.botPresets, scope.promptPreset),
            modelPreset: member(RESOURCE_KIND.modelPresets, db.modelPresets, modelPreset),
            modelProfiles: [modelPreset.mainSlot, modelPreset.subSlot].map((slot) =>
                member(
                    RESOURCE_KIND.modelProfiles,
                    scope.modelProfiles,
                    slot && !("modelId" in slot)
                        ? scope.modelProfiles.find((profile) => profile.id === slot.profileId)
                        : undefined,
                ),
            ),
            persona: member(RESOURCE_KIND.personas, db.personas, scope.effectivePersona),
            admission: [
                exists(bound.promptPresetId, lookup.promptPreset),
                exists(bound.modelPresetId, lookup.modelPreset),
                exists(bound.personaId, lookup.persona),
                exists(context.presetId, lookup.promptPreset),
                exists(context.modelPresetId, lookup.modelPreset),
                exists(context.personaId, lookup.persona),
            ],
        };
    };
    const cardKey = (epoch: string, kind: string, id: string, revision: string) =>
        JSON.stringify([epoch, kind, id, revision]);
    const readCard = (
        epoch: string,
        kind: ResourceKind,
        id: string,
        revision = store.revisionOf(kind, id),
    ): CharacterRead => {
        if (revision === null) return { kind: kind.name, id, revision, data: null };
        const hit = cards.get(cardKey(epoch, kind.name, id, revision));
        if (hit) return hit.value;
        const record = store.readRefs([{ kind, id }]).items[0];
        // Cache under the revision that came with the data, never a token looked up before the read.
        if (record.revision !== null) cards.insert(cardKey(epoch, kind.name, id, record.revision), record);
        return record;
    };

    /** Preserve stored property order for CBS lorebook and exclude the frozen legacy lastInteraction. */
    const identityOf = (epoch: string, record: CharacterRead): string => {
        if (record.data === null || record.revision === null) return "missing";
        const key = cardKey(epoch, record.kind, record.id, record.revision);
        const memo = characterIdentities.get(key);
        if (memo !== undefined) return memo;
        const { lastInteraction, ...rest } = record.data as Record<string, unknown>;
        const identity = digest(rest);
        characterIdentities.set(key, identity);
        return identity;
    };

    /**
     * The display identity of a chat's owner: the stored record's identity (`head`) for a chat that
     * follows its owner's card, and for a pinned chat a digest of that identity, the snapshot's id,
     * and the snapshot record's current revision, read without its data. A load and a result-cache
     * probe both call this, so they agree on the identity of one stored state.
     */
    const ownerIdentity = (
        head: string,
        chat: Pick<Chat, "characterVersionId"> | null | undefined,
        loadedRevision?: string,
    ): string => {
        const versionId = pinnedVersionId(chat);
        if (versionId === undefined) {
            return head;
        }
        const versionsKind = characterVersionsKind(kinds);
        return pinnedOwnerIdentity(
            head,
            versionId,
            loadedRevision ?? (versionsKind ? store.revisionOf(versionsKind, versionId) : null),
        );
    };

    /** A probe needs only the revisions of the owner, speakers and requested sources. */
    const resolveIdentity = (epoch: string, id: string): string => {
        if (!isValidResourceId(id)) return "missing";
        const charactersKind = kinds.get(RESOURCE_KIND.characters)!;
        const revision = store.revisionOf(charactersKind, id);
        if (revision === null) return "missing";
        return (
            characterIdentities.get(cardKey(epoch, charactersKind.name, id, revision)) ??
            identityOf(epoch, readCard(epoch, charactersKind, id, revision))
        );
    };

    const load = (
        context: GenerationContext,
        options: { characters?: (chat: Chat, owner: character | groupChat) => Iterable<string> } = {},
    ): {
        scope: JobScope;
        entries: readonly DisplayScopeEntry[];
        identities: ReadonlyMap<string, string>;
        keyInputs: DisplayScopedKeyInputs;
    } => {
        const charactersKind = kinds.get(RESOURCE_KIND.characters);
        if (!charactersKind) throw new Error(`Unknown resource kind ${RESOURCE_KIND.characters}`);
        const config = configurationKinds();
        const read = store.readKindRevisions(config);
        // Every id and revision, in creation order: additions and deletions change the key too.
        const configurationKey = JSON.stringify([read.epoch, read.kinds]);
        const configuration =
            configurationCache.get(configurationKey) ??
            configurationCache.insert(configurationKey, store.readKinds(config).kinds);
        const key = transcriptKey(
            read.epoch,
            context.characterId,
            context.chatId,
            store.chatRevision(context.characterId, context.chatId),
        );
        const transcript =
            transcriptCache.get(key) ??
            transcriptCache.insert(key, store.readChatSource(context.characterId, context.chatId));
        const chatRecord = transcript.value;
        const characterRevisions = new Map<string, string | null>();
        const identities = new Map<string, string>();
        const characterRecords = readCharacters(
            (ids) => ids.map((id) => readCard(read.epoch, charactersKind, id)),
            context,
            chatRecord.data,
            options.characters,
            (record) => {
                characterRevisions.set(record.id, record.revision);
                identities.set(record.id, identityOf(read.epoch, record));
            },
        );
        const single = (name: string): any =>
            configuration.value[name]?.find((record) => record.id === SINGLETON_RESOURCE_ID)?.data;

        const db: Record<string, unknown> = {};
        projectSections(db, single);
        projectCollections(db, single, DISPLAY_COLLECTIONS);
        const presets = (single(RESOURCE_KIND.presets) ?? []) as botPreset[];
        db.botPresets = presets;
        db.modules = single(RESOURCE_KIND.modules) ?? [];

        // Check the chat's display binding before looking up the requested records: a binding
        // mismatch takes precedence over a missing preset or persona.
        if (!chatRecord.data || chatRecord.revision === null) {
            throw new GenerationRunnerError(404, "The job's chat no longer exists");
        }
        const refusal = checkChatBinding(
            chatRecord.data as Chat,
            bindingLookup(presets, db.modelPresets, db.personas),
            context,
            "display",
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
        // Forward this request's prompt, model/profile and persona roots, plus selection indexes.
        forwardSelectedPreset(db, presets, preset, modelPreset, modelProfiles);
        forwardPersonaRoots(db, effectivePersona, personas);

        const characters = characterRecords.map((record) => characterShell(record.data));
        db.characters = characters;
        const ownerIndex = characters.findIndex((entry) => entry.chaId === context.characterId);
        if (ownerIndex < 0) {
            throw new GenerationRunnerError(404, "The job's chat no longer exists");
        }
        // The snapshot's record alone, by id, in the same synchronous step as the reads above.
        const effective = overlayPinnedVersion(
            {
                get<T>(kind: ResourceKind<T>, id: string) {
                    const record = readCard(read.epoch, kind, id);
                    return record.revision === null ? null : { revision: record.revision, data: record.data as T };
                },
            },
            characterVersionsKind(kinds),
            characters[ownerIndex],
            chatRecord.data as Chat,
        );
        if (effective.missingVersionId !== undefined) {
            throw new CharacterVersionGoneError(effective.missingVersionId);
        }
        const owner = effective.character;
        characters[ownerIndex] = owner;
        // A group owner takes no snapshot, so its identity follows the chat's pin as a probe computes it.
        identities.set(
            context.characterId,
            ownerIdentity(identities.get(context.characterId)!, chatRecord.data as Chat, effective.versionRevision),
        );
        (owner as unknown as { chats: Chat[] }).chats = [chatRecord.data as Chat];

        const speaker = characters.find((entry) => entry.chaId === context.speakerChaId);
        const request = buildRequestDb(
            [
                single(RESOURCE_KIND.providers),
                single(RESOURCE_KIND.llmSecrets),
                single(RESOURCE_KIND.ui),
                single(RESOURCE_KIND.customModels),
                single(RESOURCE_KIND.credentials),
                single(RESOURCE_KIND.presets),
                single(RESOURCE_KIND.modelPresets),
                single(RESOURCE_KIND.modelProfiles),
                single(RESOURCE_KIND.personas),
            ],
            {
                presetId: preset.id,
                modelPresetId: modelPreset.id,
                personaId: effectivePersona.id,
                selectedPersonaId: effectivePersona.id,
                selectedCharacterId: context.characterId,
                speakerId: context.speakerChaId ?? null,
            },
            { selectedCharacterName: `${owner.name}`, speakerName: speaker ? `${speaker.name}` : null },
        );

        const revisions = new Map<string, string>();
        for (const [kindName, records] of Object.entries({
            ...configuration.value,
            [RESOURCE_KIND.characters]: characterRecords,
        })) {
            for (const record of records) {
                revisions.set(`${kindName}/${record.id}`, record.revision);
            }
        }

        const globalKey = JSON.stringify([
            read.epoch,
            revisions.get(`${RESOURCE_KIND.globalChatVariables}/${SINGLETON_RESOURCE_ID}`),
        ]);
        const globals = db.globalChatVariables as Database["globalChatVariables"];
        if (globalVariableMemo?.key !== globalKey || globalVariableMemo.value !== globals) {
            globalVariableMemo = { key: globalKey, value: globals, inputs: new WeakMap() };
        }

        const scope: JobScope = {
            db: db as unknown as Database,
            characterId: context.characterId,
            chatId: context.chatId,
            chatRevision: chatRecord.revision,
            chatSourceGeneration: chatRecord.sourceGeneration,
            revisions,
            characterVersion: {
                current:
                    effective.versionId === undefined
                        ? null
                        : { id: effective.versionId, revision: effective.versionRevision },
            },
            characterRevisions,
            charactersKind,
            promptPreset: preset,
            modelPreset,
            modelProfiles,
            effectivePersona,
            request,
        };
        const memoKey = scopedMemoKey(
            context,
            read.epoch,
            revisions,
            chatRecord.data as Chat,
            identities.get(context.characterId)!,
        );
        const keyInputs =
            scopedKeyInputs.get(memoKey) ?? keyInputsOf(scope, context, read.epoch, chatRecord.data as Chat);
        scopedKeyInputs.set(memoKey, keyInputs);
        return { scope, entries: [configuration, transcript], identities, keyInputs };
    };

    return {
        load,
        configurationRevisions,
        resolveIdentity,
        ownerIdentity,
        cachedKeyInputs,
        cachedChat,
        readInputs,
        clear() {
            configurationCache.clear();
            transcriptCache.clear();
            cards.clear();
            characterIdentities.clear();
            scopedKeyInputs.clear();
            memberDigests.clear();
            globalVariableMemo = undefined;
        },
        stats: () => ({
            configuration: configurationCache.stats(),
            transcripts: transcriptCache.stats(),
            cards: cards.stats(),
        }),
    };
}
