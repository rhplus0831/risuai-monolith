import type { Credential } from "../../../../shared/database.ts";
import { normalizeOpenAITTSBaseURL } from "../../../../shared/auxTargets.ts";
import { CHARACTER_TTS_CREDENTIAL_TYPES } from "../../../../shared/llm/credentialSlots.ts";
import { isPlainObject } from "../../../../shared/valueKinds.ts";

/**
 * Moves legacy character speech keys into named credentials without mutating its inputs.
 * Startup and snapshot staging call this before character normalization drops legacy keys.
 * Occupied ids are reused only for compatible metadata and an absent or identical key.
 */
export function migrateCharacterTtsCredentials(
    characters: readonly { id: string; data: unknown }[],
    credentials: unknown,
    llmSecrets: unknown,
): { characters: Map<string, unknown>; credentials?: unknown; llmSecrets?: unknown } {
    const changed = new Map<string, unknown>();
    const byId = new Map<string, Credential>();
    let entries: Credential[] | undefined;
    let secrets: Record<string, unknown> | undefined;
    let keys: Record<string, unknown> | undefined;
    let entriesChanged = false;
    let secretsChanged = false;
    for (const { id, data } of characters) {
        if (!isPlainObject(data) || !isPlainObject(data.oaiTTSConfig) || !Object.hasOwn(data.oaiTTSConfig, "apiKey")) {
            continue;
        }
        // Staging runs before row uniqueness validation. Each base may search its suffixes only once.
        if (changed.has(id)) throw new Error("duplicate kind and id");
        const config = { ...data.oaiTTSConfig };
        const key = config.apiKey;
        delete config.apiKey;
        if (typeof key === "string" && key.trim() !== "") {
            if (!entries) {
                if (credentials !== undefined && !Array.isArray(credentials))
                    throw new Error("Invalid credentials record");
                if (llmSecrets !== undefined && !isPlainObject(llmSecrets))
                    throw new Error("Invalid llmSecrets record");
                entries = [...((credentials ?? []) as Credential[])];
                // Keep the array intact for validation and preserve the first match for each id.
                for (const entry of entries) {
                    const id = entry.id;
                    if (!byId.has(id)) byId.set(id, entry);
                }
                secrets = { ...(llmSecrets as Record<string, unknown> | undefined) };
                if (secrets.credentials !== undefined && !isPlainObject(secrets.credentials))
                    throw new Error("Invalid named credential keys");
                keys = { ...(secrets.credentials as Record<string, unknown> | undefined) };
            }
            const base = `character-tts-${id}`;
            let credentialId = base;
            for (let suffix = 2; ; suffix++) {
                const entry = byId.get(credentialId);
                const stored = keys![credentialId];
                const storedKey = isPlainObject(stored) ? stored.key : undefined;
                const absent =
                    storedKey === undefined ||
                    storedKey === null ||
                    (typeof storedKey === "string" && storedKey.trim() === "");
                if ((!entry || CHARACTER_TTS_CREDENTIAL_TYPES.includes(entry.type)) && (absent || storedKey === key)) {
                    if (!entry) {
                        const created: Credential = {
                            id: credentialId,
                            name: `${typeof data.name === "string" && data.name.trim() ? data.name : id} TTS key`,
                            type:
                                normalizeOpenAITTSBaseURL(
                                    typeof config.baseURL === "string" ? config.baseURL : undefined,
                                ) === "https://api.openai.com/v1"
                                    ? "openai"
                                    : "custom",
                        };
                        entries.push(created);
                        byId.set(credentialId, created);
                        entriesChanged = true;
                    }
                    if (storedKey !== key) {
                        keys![credentialId] = { ...(isPlainObject(stored) ? stored : {}), key };
                        secretsChanged = true;
                    }
                    break;
                }
                credentialId = `${base}-${suffix}`;
            }
            config.credentialId = credentialId;
        }
        changed.set(id, { ...data, oaiTTSConfig: config });
    }
    return {
        characters: changed,
        ...(entriesChanged ? { credentials: entries } : {}),
        ...(secretsChanged ? { llmSecrets: { ...secrets, credentials: keys } } : {}),
    };
}
