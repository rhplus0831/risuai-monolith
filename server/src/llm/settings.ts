import { secretValues } from "../../../shared/llmSecrets.ts";
import type { Credential, CredentialType, Database, ModelPreset } from "../../../shared/database.ts";
import { LLMFlags, type LLMModel } from "../../../shared/llm.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { PERSONA_DEFAULTS } from "../../../shared/personas.ts";
import { imageTokenModel } from "../../../shared/prompt/imageTokens.ts";
import type { PromptPresetField } from "../../../shared/presets.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { FORWARDED_MODEL_PRESET_KEYS, forwardPresetRoots, SECTION_FIELDS } from "../../../shared/sections.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import type { readChatBindingState } from "../jobs/chatBinding.ts";
import type { TokenCountScope } from "../prompt/tokens.ts";
import { collectSecrets } from "./redact.ts";

/**
 * Projects captured server records into the legacy-shaped settings read by provider requests and jobs. Prompt and
 * model preset ids and both persona ids must still exist; missing targets throw instead of redirecting to another
 * selection. The selected persona supplies `db.username`, while the effective persona supplies the
 * request's user name. Missing character records contribute null names.
 *
 * Projection creates a fresh root object, forwarding preset/profile fields through shared/sections.ts and joining
 * credential metadata to values in `llmSecrets`. Forwarded model roots are copied; provider/prompt containers and
 * model/profile collections retain their captured references. For history redaction, `loadStoredSecrets` reads current
 * records separately and includes orphaned secret-map entries that request binding does not expose. Job tokenizer
 * scopes derive from the main model; tab scopes enter through server/src/prompt/tokens.ts instead.
 */

type ProvidersField = (typeof SECTION_FIELDS)["providers"][number];
type LlmSecretsField = (typeof SECTION_FIELDS)["llmSecrets"][number];
type RootOf<F> = F extends "NAISettings"
    ? "NAIsettings"
    : F extends "reasonEffort"
      ? "reasoningEffort"
      : F extends "regex"
        ? "presetRegex"
        : F;
type PresetRootField =
    Extract<RootOf<PromptPresetField>, keyof Database> | (typeof FORWARDED_MODEL_PRESET_KEYS)[number];

/**
 * What the server request layer reads of the database: the `providers` and `llmSecrets` sections,
 * the request's prompt and derived model/profile roots, the request persona's name,
 * custom model definitions, and the named credentials. The selected model
 * preset and profile collection are captured with these roots for request-local slot resolution.
 */
export type RequestDb = Pick<
    Database,
    ProvidersField | LlmSecretsField | PresetRootField | "username" | "customModels" | "modelProfiles"
> & {
    /** The selected model preset; profile ids remain tagged until the slot is resolved. */
    modelPreset: ModelPreset;
    /** Server-only named credentials, including their display names for refusal messages. */
    credentials: Record<
        string,
        { name: string; type: CredentialType; key: string; clientEmail?: string; projectId?: string }
    >;
    /**
     * A job's plugin provider models: the descriptors its tab registered when it created
     * the job (`hooks.providers`), by which `pluginmodel:::<name>` resolves. Never stored.
     */
    pluginModels?: LLMModel[];
};

/** Record ids captured for a request, distinguishing the effective/selected personas and selected/replying characters. */
export type RequestScopeIds = {
    /** The prompt preset. */
    presetId: string;
    /** The model preset. */
    modelPresetId: string;
    /** The effective persona (the chat's bound one, else the selected one): `getUserName()`. */
    personaId: string;
    /** The tab's selected persona: the forwarded `db.username`. */
    selectedPersonaId: string;
    /** The tab's selected character (`getCurrentCharacter()`), or none. */
    selectedCharacterId: string | null;
    /** The replying character (`arg.currentChar`), or none. */
    speakerId: string | null;
};

/** Projected request settings plus captured character names and the effective persona's user name. */
export type LoadedRequestDb = {
    db: RequestDb;
    /** The names of the two characters of `RequestScopeIds`, `null` for none. */
    selectedCharacterName: string | null;
    speakerName: string | null;
    /** The effective persona's name. */
    userName: string;
    /** The store's `withdrawals()` when the settings were read: a later one may have taken back what the request holds. */
    withdrawals: number;
    /** The card version the request's chat was pinned to, null for the current card. */
    characterVersionId: string | null;
};

/**
 * Thrown by `loadRequestDb` when the request's preset, model preset, or persona (selected or effective) is gone, or
 * when its chat is pinned to a character version snapshot that is gone: a request never falls back to
 * another selection or to another card.
 */
export class RequestTargetGoneError extends Error {
    constructor(what: string) {
        super(`The request's ${what} no longer exists`);
        this.name = "RequestTargetGoneError";
    }
}

/**
 * Builds the request's `RequestDb` from one synchronous read of the store. The ids are the ones the
 * client resolved (its selection fallback included), so a missing preset, model preset, or persona is an error,
 * never a redirect to another record. A missing character reads as no name.
 *
 * Reuse binding records and the summary only from the same synchronous admission. When the selected
 * character owns the chat, use the pinned card's name if present. A pin whose snapshot is gone
 * throws `RequestTargetGoneError`. Other characters keep their stored names.
 */
export function loadRequestDb(
    store: ResourceStore,
    kinds: ResourceKindRegistry,
    ids: RequestScopeIds,
    {
        names,
        chat,
        binding,
    }: {
        names?: Pick<LoadedRequestDb, "selectedCharacterName" | "speakerName">;
        chat?: { chaId: string; chatId: string } | null;
        binding?: ReturnType<typeof readChatBindingState> | null;
    } = {},
): LoadedRequestDb {
    const records = new Map(binding?.records.map(({ kind, data }) => [kind, data]));
    const required = [
        RESOURCE_KIND.providers,
        RESOURCE_KIND.llmSecrets,
        RESOURCE_KIND.customModels,
        RESOURCE_KIND.credentials,
        RESOURCE_KIND.presets,
        RESOURCE_KIND.modelPresets,
        RESOURCE_KIND.modelProfiles,
        RESOURCE_KIND.personas,
    ];
    const missing = required
        .filter((name) => !records.has(name))
        .map((name) => {
            const kind = kinds.get(name);
            if (!kind) throw new Error(`Unknown resource kind ${name}`);
            return { kind, id: SINGLETON_RESOURCE_ID };
        });
    for (const item of store.readRefs(missing).items) records.set(item.kind, item.data);

    const summary =
        chat && chat.chaId === ids.selectedCharacterId
            ? (binding?.chat ?? store.chatSummary(chat.chaId, chat.chatId))
            : null;
    if (!names) {
        const selected = ids.selectedCharacterId
            ? store.readCharacterName(ids.selectedCharacterId, summary?.characterVersionId)
            : null;
        if (selected?.missingVersionId !== undefined) throw new RequestTargetGoneError("character version");
        const selectedCharacterName = selected?.name ?? null;
        names = {
            selectedCharacterName,
            speakerName:
                ids.speakerId === ids.selectedCharacterId
                    ? selectedCharacterName
                    : ids.speakerId
                      ? store.readCharacterName(ids.speakerId).name
                      : null,
        };
    }
    return buildRequestDb((name) => records.get(name), ids, {
        ...names,
        withdrawals: store.withdrawals(),
        characterVersionId: (summary ?? binding?.chat)?.characterVersionId ?? null,
    });
}

/** Builds fresh request settings from a lookup over captured records. */
export function buildRequestDb(
    single: (name: string) => unknown,
    ids: RequestScopeIds,
    read: Omit<LoadedRequestDb, "db" | "userName">,
): LoadedRequestDb {
    const providers = single(RESOURCE_KIND.providers) as Record<string, unknown>;
    const llmSecrets = single(RESOURCE_KIND.llmSecrets) as Record<string, unknown>;
    const customModels = single(RESOURCE_KIND.customModels);
    const credentials = single(RESOURCE_KIND.credentials) as Credential[] | null;
    const presets = single(RESOURCE_KIND.presets);
    const modelPresets = single(RESOURCE_KIND.modelPresets);
    const modelProfiles = single(RESOURCE_KIND.modelProfiles) as Database["modelProfiles"];
    const personas = single(RESOURCE_KIND.personas);
    if (!providers || !llmSecrets || !customModels || !presets || !modelPresets || !modelProfiles || !personas) {
        throw new Error("The server has no settings records yet");
    }
    const preset = (presets as Record<string, unknown>[]).find((record) => record?.id === ids.presetId);
    if (!preset) {
        throw new RequestTargetGoneError("preset");
    }
    const modelPreset = (modelPresets as ModelPreset[]).find((record) => record?.id === ids.modelPresetId);
    if (!modelPreset) {
        throw new RequestTargetGoneError("model preset");
    }
    const personaById = (id: string) => {
        const found = (personas as Record<string, unknown>[]).find((record) => record?.id === id);
        if (!found) {
            throw new RequestTargetGoneError("persona");
        }
        return found;
    };
    const persona = personaById(ids.selectedPersonaId);
    const effective = personaById(ids.personaId);

    const db: Record<string, unknown> = {};
    for (const field of SECTION_FIELDS.providers) {
        if (Object.hasOwn(providers, field)) {
            db[field] = providers[field];
        }
    }
    for (const field of SECTION_FIELDS.llmSecrets) {
        if (Object.hasOwn(llmSecrets, field)) {
            db[field] = llmSecrets[field];
        }
    }
    db.modelPreset = modelPreset;
    db.modelProfiles = modelProfiles;
    forwardPresetRoots(db, preset, modelPreset, modelProfiles);
    db.username = typeof persona.name === "string" ? persona.name : PERSONA_DEFAULTS.name;
    db.customModels = customModels;
    db.credentials = mergeCredentials(credentials ?? [], llmSecrets);

    return {
        ...read,
        db: db as unknown as RequestDb,
        userName: typeof effective.name === "string" ? effective.name : PERSONA_DEFAULTS.name,
    };
}

/** The same metadata/value merge for generation and profile-scoped auxiliary calls. */
export function mergeCredentials(
    credentials: Credential[],
    llmSecrets: Record<string, unknown>,
): RequestDb["credentials"] {
    const credentialKeys = (llmSecrets.credentials ?? {}) as Record<string, { key?: unknown }>;
    return Object.fromEntries(
        credentials.map((credential) => {
            const entry = Object.hasOwn(credentialKeys, credential.id) ? credentialKeys[credential.id] : undefined;
            return [
                credential.id,
                {
                    name: credential.name,
                    type: credential.type,
                    key: typeof entry?.key === "string" ? entry.key : "",
                    ...(credential.clientEmail !== undefined ? { clientEmail: credential.clientEmail } : {}),
                    ...(credential.projectId !== undefined ? { projectId: credential.projectId } : {}),
                },
            ];
        }),
    );
}

/** Auxiliary values for initial capture redaction, kept out of the provider's RequestDb. */
export function loadAuxiliarySecrets(store: ResourceStore, kinds: ResourceKindRegistry): string[] {
    const kind = kinds.get(RESOURCE_KIND.secrets);
    if (!kind) throw new Error(`Unknown resource kind ${RESOURCE_KIND.secrets}`);
    const { items } = store.readRefs([{ kind, id: SINGLETON_RESOURCE_ID }]);
    // A missing row holds no credentials. A store read/parse failure still propagates.
    return secretValues((items[0]?.data ?? {}) as Record<string, unknown>, "secrets");
}

/**
 * Every managed credential the store holds now, for a second pass over captured content (the request
 * history's shared copies). Auxiliary keys stay in this server-only redaction input and never enter
 * the provider request projection. Unlike `loadRequestDb`, a named key is taken from `llmSecrets.credentials`
 * map itself, whether or not the `credentials` collection still names it; the collection adds the
 * client emails. Missing auxiliary rows hold no keys; required provider/LLM metadata must exist,
 * and unreadable records throw so a caller never redacts with an empty set by mistake.
 */
export function loadStoredSecrets(store: ResourceStore, kinds: ResourceKindRegistry): string[] {
    const kind = (name: string) => {
        const found = kinds.get(name);
        if (!found) {
            throw new Error(`Unknown resource kind ${name}`);
        }
        return found;
    };
    const read = store.readRefs([
        { kind: kind(RESOURCE_KIND.providers), id: SINGLETON_RESOURCE_ID },
        { kind: kind(RESOURCE_KIND.llmSecrets), id: SINGLETON_RESOURCE_ID },
        { kind: kind(RESOURCE_KIND.secrets), id: SINGLETON_RESOURCE_ID },
        { kind: kind(RESOURCE_KIND.credentials), id: SINGLETON_RESOURCE_ID },
    ]);
    const [providers, llmSecrets, secrets, credentials] = read.items.map((item) => item.data as any);
    if (
        !providers ||
        typeof providers !== "object" ||
        !llmSecrets ||
        typeof llmSecrets !== "object" ||
        (secrets != null && (typeof secrets !== "object" || Array.isArray(secrets))) ||
        !Array.isArray(credentials)
    ) {
        throw new Error("The server has no settings records yet");
    }
    const db: Record<string, unknown> = { ...secrets };
    for (const field of SECTION_FIELDS.providers) {
        if (Object.hasOwn(providers, field)) {
            db[field] = providers[field];
        }
    }
    for (const field of SECTION_FIELDS.llmSecrets) {
        if (Object.hasOwn(llmSecrets, field)) {
            db[field] = llmSecrets[field];
        }
    }
    const emails = new Map<string, unknown>(
        (credentials as Credential[]).map((credential) => [credential?.id, credential?.clientEmail]),
    );
    const entries =
        llmSecrets.credentials && typeof llmSecrets.credentials === "object"
            ? (llmSecrets.credentials as Record<string, { key?: unknown }>)
            : {};
    const named: Record<string, { key?: string; clientEmail?: string }> = Object.create(null);
    for (const [id, entry] of Object.entries(entries)) {
        named[id] = {
            ...(typeof entry?.key === "string" ? { key: entry.key } : {}),
            ...(typeof emails.get(id) === "string" ? { clientEmail: emails.get(id) as string } : {}),
        };
    }
    for (const [id, email] of emails) {
        if (typeof id === "string" && typeof email === "string" && !Object.hasOwn(named, id)) {
            named[id] = { clientEmail: email };
        }
    }
    db.credentials = named;
    return collectSecrets(db as Partial<RequestDb>);
}

/** The main model for token counting, with the profile's format and image capabilities. */
export function mainModelOf(db: RequestDb): LLMModel {
    const model = resolveModelInfo(db.aiModel ?? "", {
        enableCustomFlags: db.enableCustomFlags,
        customFlags: db.customFlags,
        customModels: db.customModels,
        pluginModels: db.pluginModels,
    });
    return imageTokenModel(model, db);
}

/**
 * The job's tokenizer scope, derived from its main model and tokenizer settings with the stored
 * Google key. Tab requests instead capture `tabTokenScope` in `src/ts/tokenizer.ts` and send it
 * through `src/ts/process/request/transport.ts` to `/api/llm/request`. A plugin provider's
 * tokenizer is not used (`"none"`: plugin tokenizers do not count on the server, Safety Contract).
 */
export function tokenScopeFor(db: RequestDb): TokenCountScope {
    const mainModel = mainModelOf(db);
    return {
        aiModel: db.aiModel ?? "",
        currentPluginProvider: db.currentPluginProvider ?? "",
        model: {
            tokenizer: mainModel.tokenizer,
            ...(mainModel.internalID !== undefined ? { internalID: mainModel.internalID } : {}),
        },
        pluginTokenizer: "none",
        customTokenizer: db.customTokenizer ?? "",
        googleClaudeTokenizing: !!db.googleClaudeTokenizing,
        useTokenizerCaching: !!db.useTokenizerCaching,
        googleAccessToken: db.google?.accessToken,
    };
}

/** `supportsInlayImage()`: whether the main model takes image input. */
export function mainModelTakesImages(db: RequestDb): boolean {
    return mainModelOf(db).flags.includes(LLMFlags.hasImageInput);
}
