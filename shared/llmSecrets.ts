// Write-only settings kinds: credential paths, route families, and masked client projections.
// Both runtimes compile this file; keep it free of DOM types and runes.

/** The flat string credentials of the record (`SECTION_FIELDS.llmSecrets`). */
export const FLAT_SECRET_FIELDS = [
    "openAIKey",
    "claudeAPIKey",
    "openrouterKey",
    "nanogptKey",
    "mistralKey",
    "cohereAPIKey",
    "ollamaApiKey",
    "novellistAPI",
    "mancerHeader",
    "supaMemoryKey",
    "vertexPrivateKey",
    "vertexAccessToken",
] as const;

/** The credential leaf of each container field; its other fields are readable siblings. */
export const NESTED_SECRET_FIELDS = {
    google: "accessToken",
    hordeConfig: "apiKey",
    novelai: "token",
} as const;

/** The maps whose every entry is a credential: `OaiCompAPIKeys.<id>` is the value itself. */
export const SECRET_MAP_FIELDS = ["OaiCompAPIKeys"] as const;

/**
 * Named credential values, owned by the `credentials` collection. Profiles and definitions have no
 * secret of their own.
 */
export const SECRET_ENTRY_MAPS = { credentials: "key" } as const;

/** Auxiliary credentials remain in their existing stored section. */
export const AUX_FLAT_SECRET_FIELDS = [
    "NAIApiKey",
    "elevenLabKey",
    "voyageApiKey",
    "huggingfaceKey",
    "fishSpeechKey",
    "stabilityKey",
    "falToken",
] as const;
export const AUX_NESTED_SECRET_FIELDS = {
    deeplOptions: "key",
    deeplXOptions: "token",
    hypaCustomSettings: "key",
    openaiCompatImage: "key",
    wavespeedImage: "key",
    googleSearchCredentials: "apiKey",
} as const;

const RETIRED_SECRET_CONTAINERS = ["modelPresets", "customModels"] as const;

export const WRITE_ONLY_KINDS = {
    llmSecrets: {
        route: "/api/llm-secrets",
        flat: FLAT_SECRET_FIELDS,
        nested: NESTED_SECRET_FIELDS,
        maps: SECRET_MAP_FIELDS,
        entries: SECRET_ENTRY_MAPS,
        retired: [...RETIRED_SECRET_CONTAINERS, "proxyKey"],
        refusedContainers: RETIRED_SECRET_CONTAINERS,
        maskMissingNested: false,
        trim: false,
        merge: "whole",
        discard: "path",
    },
    secrets: {
        route: "/api/secrets",
        flat: AUX_FLAT_SECRET_FIELDS,
        nested: AUX_NESTED_SECRET_FIELDS,
        maps: [],
        entries: {},
        retired: [],
        refusedContainers: [],
        maskMissingNested: true,
        trim: true,
        merge: "fields",
        discard: "record",
    },
} as const;
export type WriteOnlyKind = keyof typeof WRITE_ONLY_KINDS;
export function isWriteOnlyKind(kind: string): kind is WriteOnlyKind {
    return Object.hasOwn(WRITE_ONLY_KINDS, kind);
}
export function secretSpec(kind: WriteOnlyKind): {
    route: string;
    flat: readonly string[];
    nested: Readonly<Record<string, string>>;
    maps: readonly string[];
    entries: Readonly<Record<string, string>>;
    retired: readonly string[];
    refusedContainers: readonly string[];
    maskMissingNested: boolean;
    trim: boolean;
    merge: "whole" | "fields";
    discard: "path" | "record";
} {
    return WRITE_ONLY_KINDS[kind];
}

export type FlatSecretField = (typeof FLAT_SECRET_FIELDS)[number] | (typeof AUX_FLAT_SECRET_FIELDS)[number];
export type NestedSecretField = keyof typeof NESTED_SECRET_FIELDS | keyof typeof AUX_NESTED_SECRET_FIELDS;
export type SecretEntryMap = keyof typeof SECRET_ENTRY_MAPS;

/** One credential's place in the record. */
export type SecretPath =
    | { kind: "flat"; field: FlatSecretField }
    | { kind: "nested"; field: NestedSecretField }
    | { kind: "map"; field: "OaiCompAPIKeys"; id: string }
    | { kind: "entry"; field: SecretEntryMap; id: string };

/** What a client reads in place of a credential. */
export type MaskedLeaf = { set: boolean; hint: string };

const HINT_MIN_LENGTH = 16;
const HINT_LENGTH = 4;

export function isMaskedLeaf(value: unknown): value is MaskedLeaf {
    return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === 2 &&
        typeof (value as MaskedLeaf).set === "boolean" &&
        typeof (value as MaskedLeaf).hint === "string"
    );
}

/** A stored value's status: auxiliary keys must be nonblank; hints require a long string. */
export function maskedLeaf(value: unknown, kind: WriteOnlyKind = "llmSecrets"): MaskedLeaf {
    if (typeof value !== "string" || (secretSpec(kind).trim ? value.trim() : value) === "") {
        return { set: false, hint: "" };
    }
    return { set: true, hint: value.length >= HINT_MIN_LENGTH ? value.slice(-HINT_LENGTH) : "" };
}

const hasOwn = (value: unknown, key: string) =>
    !!value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, key);

/** An own-property map (an id such as `__proto__` stays an ordinary key). */
function ownEntries(value: unknown): [string, unknown][] {
    return value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
}

function defineOwn(target: Record<string, unknown>, key: string, value: unknown) {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

// ---------------------------------------------------------------------------------------------
// The path codec. A path is one to three segments joined by `/`; each segment is
// `encodeURIComponent`ed with `.` escaped too, and decoded once from the raw pathname. An id
// segment (a map or entry id, which any string can be) carries a `~` prefix, so even the ids `.`
// and `..` never form a dot segment a URL parser would resolve away.

function encodeSegment(segment: string): string {
    return encodeURIComponent(segment).replace(/\./g, "%2E");
}

const ID_PREFIX = "~";

function encodeId(id: string): string {
    return ID_PREFIX + encodeSegment(id);
}

export function encodeSecretPath(path: SecretPath, kind: WriteOnlyKind = "llmSecrets"): string {
    const spec = secretSpec(kind);
    switch (path.kind) {
        case "flat":
            return encodeSegment(path.field);
        case "nested":
            return `${encodeSegment(path.field)}/${encodeSegment(spec.nested[path.field])}`;
        case "map":
            return `${encodeSegment(path.field)}/${encodeId(path.id)}`;
        case "entry":
            return `${encodeSegment(path.field)}/${encodeId(path.id)}/${encodeSegment(spec.entries[path.field])}`;
    }
}

/** A path from its raw (still encoded) form, or `null` for anything outside the grammar. */
export function parseSecretPath(raw: string, kind: WriteOnlyKind = "llmSecrets"): SecretPath | null {
    const spec = secretSpec(kind);
    const rawSegments = raw.split("/");
    let segments: string[];
    try {
        segments = rawSegments.map((segment) => decodeURIComponent(segment));
    } catch {
        return null;
    }
    if (segments.some((segment) => segment === "")) {
        return null;
    }
    const [field, second, third] = segments;
    // The id of a map or entry path: its prefixed segment, decoded once.
    const id = (): string | null => {
        const segment = rawSegments[1];
        if (!segment.startsWith(ID_PREFIX) || segment.length === ID_PREFIX.length) {
            return null;
        }
        try {
            return decodeURIComponent(segment.slice(ID_PREFIX.length));
        } catch {
            return null;
        }
    };
    if (segments.length === 1 && (spec.flat as readonly string[]).includes(field)) {
        return { kind: "flat", field: field as FlatSecretField };
    }
    if (segments.length === 2 && hasOwn(spec.nested, field) && spec.nested[field as NestedSecretField] === second) {
        return { kind: "nested", field: field as NestedSecretField };
    }
    if (segments.length === 2 && spec.maps.includes(field)) {
        const mapId = id();
        return mapId === null ? null : { kind: "map", field: field as "OaiCompAPIKeys", id: mapId };
    }
    if (segments.length === 3 && hasOwn(spec.entries, field) && spec.entries[field as SecretEntryMap] === third) {
        const entryId = id();
        return entryId === null ? null : { kind: "entry", field: field as SecretEntryMap, id: entryId };
    }
    return null;
}

/** A stable key for a path (status lookup, discards): the encoded path. */
export const secretPathKey = encodeSecretPath;

// ---------------------------------------------------------------------------------------------
// Reading and writing a plaintext record (the server's).

/**
 * Returns a copy of `record` with `path` set to `value`; an empty value clears a leaf and removes a
 * map entry. The containers are copied, never mutated.
 */
export function writeSecret(
    record: Record<string, any>,
    path: SecretPath,
    value: string,
    kind: WriteOnlyKind = "llmSecrets",
): Record<string, any> {
    const spec = secretSpec(kind);
    const next: Record<string, any> = { ...record };
    switch (path.kind) {
        case "flat":
            next[path.field] = value;
            break;
        case "nested": {
            const container = {
                ...(record[path.field] && typeof record[path.field] === "object" ? record[path.field] : {}),
            };
            container[spec.nested[path.field]] = value;
            next[path.field] = container;
            break;
        }
        case "map":
        case "entry": {
            const map: Record<string, unknown> = {};
            for (const [id, entry] of ownEntries(record[path.field])) {
                if (id !== path.id) {
                    defineOwn(map, id, entry);
                }
            }
            if (value !== "") {
                defineOwn(map, path.id, path.kind === "map" ? value : { [spec.entries[path.field]]: value });
            }
            next[path.field] = map;
            break;
        }
    }
    return next;
}

/** Whether a plain write's data carries any credential path (in any shape: a string, a masked leaf). */
export function carriesSecretPath(data: Record<string, unknown>, kind: WriteOnlyKind = "llmSecrets"): boolean {
    const spec = secretSpec(kind);
    for (const field of spec.flat) {
        if (hasOwn(data, field)) {
            return true;
        }
    }
    for (const [field, leaf] of Object.entries(spec.nested)) {
        if (hasOwn(data[field], leaf)) {
            return true;
        }
    }
    return (
        spec.maps.some((field) => hasOwn(data, field)) || Object.keys(spec.entries).some((field) => hasOwn(data, field))
    );
}

/** `data` with every credential of `stored` copied in (the readable siblings are `data`'s). */
export function withStoredSecrets(
    data: Record<string, unknown>,
    stored: Record<string, any>,
    kind: WriteOnlyKind = "llmSecrets",
): Record<string, unknown> {
    const spec = secretSpec(kind);
    const next: Record<string, unknown> = { ...data };
    for (const field of spec.flat) {
        if (hasOwn(stored, field)) {
            next[field] = stored[field];
        }
    }
    for (const [field, leaf] of Object.entries(spec.nested)) {
        const container = { ...(data[field] && typeof data[field] === "object" ? (data[field] as object) : {}) };
        if (hasOwn(stored[field], leaf)) {
            (container as Record<string, unknown>)[leaf] = stored[field][leaf];
        }
        next[field] = container;
    }
    for (const field of [...spec.maps, ...Object.keys(spec.entries)]) {
        if (hasOwn(stored, field)) {
            next[field] = stored[field];
        }
    }
    return next;
}

// ---------------------------------------------------------------------------------------------
// The masked projection.

export type MaskedLlmSecrets = Record<string, unknown> & {
    OaiCompAPIKeys: Record<string, MaskedLeaf>;
    credentials: Record<string, { key: MaskedLeaf }>;
};

export type MaskedSecrets = Record<string, any>;

/** What a client reads: credentials masked, with readable siblings kept. */

export function maskSecrets(record: Record<string, any>, kind: WriteOnlyKind): MaskedSecrets {
    const spec = secretSpec(kind);
    const mask = (value: unknown) => maskedLeaf(value, kind);
    const masked: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(record)) {
        // An old stored record must not expose retired keys through the readable-sibling branch.
        if (spec.retired.includes(field)) {
            continue;
        }
        if ((spec.flat as readonly string[]).includes(field)) {
            masked[field] = mask(value);
        } else if (hasOwn(spec.nested, field)) {
            const leaf = spec.nested[field as NestedSecretField];
            const container: Record<string, unknown> = {};
            for (const [key, entry] of ownEntries(value)) {
                container[key] = key === leaf ? mask(entry) : entry;
            }
            if (!hasOwn(container, leaf)) {
                container[leaf] = mask(undefined);
            }
            masked[field] = container;
        } else if (spec.maps.includes(field)) {
            const map: Record<string, unknown> = {};
            for (const [id, entry] of ownEntries(value)) {
                defineOwn(map, id, mask(entry));
            }
            masked[field] = map;
        } else if (hasOwn(spec.entries, field)) {
            const leaf = spec.entries[field as SecretEntryMap];
            const map: Record<string, unknown> = {};
            for (const [id, entry] of ownEntries(value)) {
                defineOwn(map, id, {
                    [leaf]: mask(hasOwn(entry, leaf) ? (entry as Record<string, unknown>)[leaf] : undefined),
                });
            }
            masked[field] = map;
        } else {
            masked[field] = value;
        }
    }
    for (const field of spec.flat) {
        if (!hasOwn(masked, field)) {
            masked[field] = mask(undefined);
        }
    }
    for (const field of [...spec.maps, ...Object.keys(spec.entries)]) {
        if (!hasOwn(masked, field)) {
            masked[field] = {};
        }
    }
    if (spec.maskMissingNested) {
        for (const [field, leaf] of Object.entries(spec.nested)) {
            if (!hasOwn(masked, field)) masked[field] = { [leaf]: mask(undefined) };
        }
    }
    return masked;
}

/** Compatibility entry point for the original kind. */
export function maskLlmSecrets(record: Record<string, any>): MaskedLlmSecrets {
    return maskSecrets(record, "llmSecrets") as MaskedLlmSecrets;
}

/** The masked leaf of `path` in a masked record (unset when absent). */
export function maskedSecret(
    masked: Record<string, any> | null | undefined,
    path: SecretPath,
    kind: WriteOnlyKind = "llmSecrets",
): MaskedLeaf {
    const spec = secretSpec(kind);
    if (!masked) {
        return { set: false, hint: "" };
    }
    let value: unknown;
    switch (path.kind) {
        case "flat":
            value = masked[path.field];
            break;
        case "nested":
            value = hasOwn(masked[path.field], spec.nested[path.field])
                ? masked[path.field][spec.nested[path.field]]
                : undefined;
            break;
        case "map":
            value = hasOwn(masked[path.field], path.id) ? masked[path.field][path.id] : undefined;
            break;
        case "entry": {
            const entry = hasOwn(masked[path.field], path.id) ? masked[path.field][path.id] : undefined;
            value = hasOwn(entry, spec.entries[path.field]) ? entry[spec.entries[path.field]] : undefined;
            break;
        }
    }
    return isMaskedLeaf(value) ? value : { set: false, hint: "" };
}

/**
 * The readable siblings of a record (masked, plaintext, or the client mirror's fields), as the text
 * a client writes and compares: the section field order, a credential leaf and the
 * credential maps left out, an `undefined` field left out (as JSON does).
 */
export function llmSecretSiblings(
    record: Record<string, any>,
    fields: readonly string[],
    kind: WriteOnlyKind = "llmSecrets",
): Record<string, unknown> {
    const spec = secretSpec(kind);
    const siblings: Record<string, unknown> = {};
    for (const field of fields) {
        if (
            (spec.flat as readonly string[]).includes(field) ||
            spec.maps.includes(field) ||
            hasOwn(spec.entries, field)
        ) {
            continue;
        }
        if (hasOwn(spec.nested, field)) {
            const leaf = spec.nested[field as NestedSecretField];
            const container: Record<string, unknown> = {};
            for (const [key, entry] of ownEntries(record[field])) {
                if (key !== leaf) {
                    container[key] = entry;
                }
            }
            siblings[field] = container;
            continue;
        }
        siblings[field] = record[field];
    }
    return siblings;
}

/** Enumerates credential paths without traversing readable siblings. */
export function secretPaths(record: Record<string, any> | null, kind: WriteOnlyKind): SecretPath[] {
    const spec = secretSpec(kind);
    const paths: SecretPath[] = [
        ...spec.flat.map((field): SecretPath => ({ kind: "flat", field: field as FlatSecretField })),
        ...Object.keys(spec.nested).map((field): SecretPath => ({ kind: "nested", field: field as NestedSecretField })),
    ];
    for (const field of spec.maps) {
        for (const id of Object.keys(record?.[field] ?? {}))
            paths.push({ kind: "map", field: field as "OaiCompAPIKeys", id });
    }
    for (const field of Object.keys(spec.entries)) {
        for (const id of Object.keys(record?.[field] ?? {}))
            paths.push({ kind: "entry", field: field as SecretEntryMap, id });
    }
    return paths;
}

/** Stored values for server-only value redaction; never a client projection. */
export function secretValues(record: Record<string, any>, kind: WriteOnlyKind): string[] {
    const spec = secretSpec(kind);
    return secretPaths(record, kind).flatMap((path) => {
        const value =
            path.kind === "flat"
                ? record[path.field]
                : path.kind === "nested"
                  ? record[path.field]?.[spec.nested[path.field]]
                  : path.kind === "map"
                    ? record[path.field]?.[path.id]
                    : record[path.field]?.[path.id]?.[spec.entries[path.field]];
        return typeof value === "string" ? [value] : [];
    });
}
