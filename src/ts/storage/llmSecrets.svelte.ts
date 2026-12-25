import { SECTION_FIELDS } from "../../../shared/sections.ts";
import {
    secretSpec,
    secretPaths,
    maskedLeaf,
    type WriteOnlyKind,
    llmSecretSiblings,
    type SecretEntryMap,
    maskedSecret,
    secretPathKey,
    type MaskedLeaf,
    type MaskedSecrets,
    type SecretPath,
} from "../../../shared/llmSecrets.ts";

/**
 * Reactive masked credential status and an ordered queue of secret operations, using paths from
 * `shared/llmSecrets.ts`. `src/ts/storage/resourceSync.svelte.ts` sends the queue separately from
 * normal record writes and removes acknowledged or dropped operations. Pending writes overlay
 * the mask for status reads; acknowledged changes and explicit invalidation advance per-path
 * versions after the first mask is installed. `src/ts/storage/records.svelte.ts` holds only the
 * readable siblings and blank credential fields produced by `mirrorFields`.
 */

/** Credential writes share a queue; each operation names its owning settings kind. */
export type SecretRequest =
    | { kind: "put"; path: SecretPath; value: string }
    /**
     * Removes the entry of a deleted named credential: sent only once the owner's deletion
     * is saved, and dropped if the owner is back (a conflict discarded the deletion).
     */
    | { kind: "cleanup"; path: Extract<SecretPath, { kind: "entry" }> };

/** A queued credential request and its unique local id, used to remove the operation after saving or dropping it. */
export type QueuedSecretOp = {
    id: number;
    resourceKind: WriteOnlyKind;
    request: SecretRequest;
    /** What the server showed for the path when the request was queued; unknown before the first mask. */
    shown?: MaskedLeaf;
};

/** A credential's masked status with queued writes applied; `pending` marks an unacknowledged write. */
export type SecretStatus = MaskedLeaf & {
    /** A queued write of this path has not been acknowledged yet. */
    pending: boolean;
};

/**
 * The original kind's status and the shared queue (the exported name is kept for its callers).
 * Queued puts retain plaintext only until removed by `resourceSync.svelte.ts`.
 */
export const llmSecretState: {
    masked: MaskedSecrets | null;
    versions: Record<string, number>;
    queue: QueuedSecretOp[];
} = $state({ masked: null, versions: {}, queue: [] });

/** Kind-specific masks share one ordered queue and globally unique operation ids. */
const auxiliarySecretState = $state<{ masked: MaskedSecrets | null; versions: Record<string, number> }>({
    masked: null,
    versions: {},
});
const secretStates = { llmSecrets: llmSecretState, secrets: auxiliarySecretState };

let nextOpId = 1;
let scheduler: () => void = () => {};

/** The save adapter's hook: called whenever a write is queued. */
export function setSecretScheduler(schedule: () => void) {
    scheduler = schedule;
}

function enqueue(request: SecretRequest, resourceKind: WriteOnlyKind = "llmSecrets"): number {
    const id = nextOpId++;
    const { masked } = secretStates[resourceKind];
    const shown = masked ? { ...maskedSecret(masked, request.path, resourceKind) } : undefined;
    llmSecretState.queue.push({ id, resourceKind, request, shown });
    scheduler();
    return id;
}

/** Sets a credential (an empty value clears it). The plaintext lives only in the queue until it is sent. */
export function setSecret(path: SecretPath, value: string, kind: WriteOnlyKind = "llmSecrets"): number {
    return enqueue({ kind: "put", path, value }, kind);
}

/** Queues an empty-value write to clear a credential and returns the operation's local id. */
export function clearSecret(path: SecretPath, kind: WriteOnlyKind = "llmSecrets"): number {
    return setSecret(path, "", kind);
}

/** The entry of a named credential the tab just deleted (not a clear of a live one). */
export function deleteEntrySecret(field: SecretEntryMap, id: string): number {
    return enqueue({ kind: "cleanup", path: { kind: "entry", field, id } });
}

const sameLeaf = (a: MaskedLeaf, b: MaskedLeaf) => a.set === b.set && a.hint === b.hint;

/**
 * A queued set against what the server shows for its path now. `open`: the same as when the set was queued.
 * `saved`: the queued key itself, because the answer was lost or the same key was entered elsewhere. Else
 * `replaced`: another tab or device changed the key since. Two keys without a hint look the same, so such a key
 * never counts as saved: it is `alike`. A cleanup is always open: nobody owns its key any more.
 */
export function secretOpState({
    resourceKind,
    request,
    shown,
}: QueuedSecretOp): "open" | "saved" | "alike" | "replaced" {
    const now = maskedSecret(secretStates[resourceKind].masked, request.path, resourceKind);
    if (request.kind !== "put" || !shown || sameLeaf(now, shown)) return "open";
    const queued = maskedLeaf(request.value, resourceKind);
    if (!sameLeaf(now, queued)) return "replaced";
    return queued.hint !== "" || !queued.set ? "saved" : "alike";
}

/** `op` is saved, as `masked` shows: the sets of its path queued after it change that key, not the one before it. */
export function rebaseSecretOps(op: QueuedSecretOp, masked = secretStates[op.resourceKind].masked) {
    const { resourceKind, request } = op;
    const target = secretPathKey(request.path, resourceKind);
    for (const later of llmSecretState.queue) {
        if (later.resourceKind === resourceKind && secretPathKey(later.request.path, resourceKind) === target)
            later.shown = { ...maskedSecret(masked, request.path, resourceKind) };
    }
}

/** The paths a queued write changes. */
export function secretOpTarget(request: SecretRequest): SecretPath {
    return request.path;
}

/**
 * The status of `path`: the acknowledged masked leaf with the queued writes applied over it in
 * queue order, as the server applies them.
 */
export function secretStatus(path: SecretPath, kind: WriteOnlyKind = "llmSecrets"): SecretStatus {
    const wanted = secretPathKey(path, kind);
    let status: SecretStatus = { ...maskedSecret(secretStates[kind].masked, path, kind), pending: false };
    for (const op of llmSecretState.queue) {
        if (op.resourceKind !== kind || secretPathKey(op.request.path, kind) !== wanted) continue;
        status = { ...maskedLeaf(op.request.kind === "put" ? op.request.value : "", kind), hint: "", pending: true };
    }
    return status;
}

/** Whether the credential is set after queued writes. Auxiliary keys use the nonblank predicate. */
export function isSecretSet(path: SecretPath, kind: WriteOnlyKind = "llmSecrets"): boolean {
    return secretStatus(path, kind).set;
}

export function secretVersion(path: SecretPath, kind: WriteOnlyKind = "llmSecrets"): number {
    return secretStates[kind].versions[secretPathKey(path, kind)] ?? 0;
}

/** Installs the authoritative mask; replacement invalidates even keys sharing the same hint. */
export function setMaskedSecrets(
    masked: MaskedSecrets,
    invalidate: SecretPath[] | "all" = [],
    kind: WriteOnlyKind = "llmSecrets",
) {
    const state = secretStates[kind];
    const before = state.masked;
    const forced = new Set(invalidate === "all" ? [] : invalidate.map((path) => secretPathKey(path, kind)));
    const seen = new Set<string>();
    for (const path of [
        ...secretPaths(before, kind),
        ...secretPaths(masked, kind),
        ...(invalidate === "all" ? [] : invalidate),
    ]) {
        const key = secretPathKey(path, kind);
        if (seen.has(key)) continue;
        seen.add(key);
        const a = maskedSecret(before, path, kind);
        const b = maskedSecret(masked, path, kind);
        if (before !== null && (invalidate === "all" || forced.has(key) || a.set !== b.set || a.hint !== b.hint)) {
            state.versions[key] = (state.versions[key] ?? 0) + 1;
        }
    }
    state.masked = masked;
}

/** Removes an acknowledged or dropped write from the queue. */
export function removeSecretOp(id: number) {
    const index = llmSecretState.queue.findIndex((op) => op.id === id);
    if (index !== -1) {
        llmSecretState.queue.splice(index, 1);
    }
}

/**
 * The fields a tab's write-only record holds for a masked record: the readable siblings as they
 * are, every flat credential `""`, each container's credential leaf `""`, `OaiCompAPIKeys` empty.
 */
export function mirrorFields(masked: Record<string, any>, kind: WriteOnlyKind = "llmSecrets"): Record<string, unknown> {
    const spec = secretSpec(kind);
    const fields = SECTION_FIELDS[kind];
    const out: Record<string, unknown> = llmSecretSiblings(masked, fields, kind);
    for (const field of spec.flat) {
        if ((fields as readonly string[]).includes(field)) {
            out[field] = "";
        }
    }
    for (const [field, leaf] of Object.entries(spec.nested)) {
        out[field] = { ...((out[field] as object) ?? {}), [leaf]: "" };
    }
    for (const field of spec.maps) out[field] = {};
    return out;
}

/** The text the save adapter writes and compares for the record: its readable siblings only. */
export function llmSecretsText(record: Record<string, any>, kind: WriteOnlyKind = "llmSecrets"): string {
    return JSON.stringify(llmSecretSiblings(record, SECTION_FIELDS[kind], kind));
}
