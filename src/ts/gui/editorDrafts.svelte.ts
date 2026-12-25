import { getContext, setContext, onDestroy, untrack } from "svelte";
import { language } from "src/lang";

export type DraftIdentity = { owner: string; lifetime: unknown; field: string };
export type DraftRecord<T> = {
    id: number;
    identity?: DraftIdentity;
    label: string;
    base: T;
    value: T;
    /** The form still holds only what it opened with, although that differs from `base`: nothing was typed yet. */
    untouched?: boolean;
    /** Text of a provider, a plugin or another field that can hold a key: never written to the browser's journal. */
    mayHoldKey?: boolean;
    state: "editing" | "preserved" | "conflicted";
    version: number;
};
export type LeaveChoice = "stay" | "keep" | "discard";
export type DraftInput<T> = Pick<DraftRecord<T>, "identity" | "label" | "base" | "value" | "untouched" | "mayHoldKey">;
export type DraftSubmission<T = unknown> = {
    id: number;
    version: number;
    value: T;
    base: T;
    identity?: DraftIdentity;
};

// Records contain detached data only. Mounted scopes, never the recovery list, own field readers.
export const editorDrafts = $state<{ records: DraftRecord<unknown>[] }>({ records: [] });
// Synchronous readers also run inside teardown, where rune reads can still expose the previous flush.
const retained = new Map<number, DraftRecord<unknown>>();
const records = () => [...retained.values()];
function publish() {
    editorDrafts.records = records().map(draftSnapshot);
}
/** What a person would lose with the page: every changed draft, open or kept (reactive). */
export function unsavedEditorDrafts(): DraftRecord<unknown>[] {
    void editorDrafts.records;
    return records().filter(
        (record) => !(record.untouched && record.state === "editing") && !sameDraft(record.base, record.value),
    );
}
/** A draft as a person can copy it. */
export const draftText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
let nextId = 0;
export const draftScopeContext = Symbol("editorDraftScope");

function enumerableDraftKeys(value: object): PropertyKey[] {
    return Reflect.ownKeys(value).filter((key) => Object.prototype.propertyIsEnumerable.call(value, key));
}

function isPlainDraftObject(value: object): boolean {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Detach mutable data while retaining opaque primitive identities, including row symbols. */
export function draftSnapshot<T>(value: T): T {
    const copies = new WeakMap<object, object>();
    function clone(input: unknown): unknown {
        if (typeof input === "function") throw new TypeError("Editor drafts must contain data only");
        if (input === null || typeof input !== "object") return input;
        const existing = copies.get(input);
        if (existing) return existing;

        let copy: object;
        if (input instanceof Date) copy = new Date(input.getTime());
        else if (Array.isArray(input)) copy = new Array(input.length);
        else if (input instanceof Set) copy = new Set<unknown>();
        else if (input instanceof Map) copy = new Map<unknown, unknown>();
        else if (isPlainDraftObject(input)) copy = Object.create(Object.getPrototypeOf(input));
        else throw new TypeError("Unsupported editor draft data");
        copies.set(input, copy);

        if (input instanceof Set && copy instanceof Set) {
            for (const entry of input) copy.add(clone(entry));
        } else if (input instanceof Map && copy instanceof Map) {
            for (const [key, entry] of input) copy.set(clone(key), clone(entry));
        }
        for (const key of enumerableDraftKeys(input)) {
            Object.defineProperty(copy, key, {
                value: clone(Reflect.get(input, key)),
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return copy;
    }
    return clone(value) as T;
}

export function sameDraft(a: unknown, b: unknown): boolean {
    const leftAncestors = new WeakMap<object, object>();
    const rightAncestors = new WeakMap<object, object>();
    function equal(left: unknown, right: unknown): boolean {
        if (Object.is(left, right)) return true;
        if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
        if (leftAncestors.has(left) || rightAncestors.has(right)) {
            return leftAncestors.get(left) === right && rightAncestors.get(right) === left;
        }
        leftAncestors.set(left, right);
        rightAncestors.set(right, left);
        try {
            if (left instanceof Date || right instanceof Date) {
                if (!(left instanceof Date && right instanceof Date) || !Object.is(left.getTime(), right.getTime()))
                    return false;
            } else if (Array.isArray(left) || Array.isArray(right)) {
                if (!(Array.isArray(left) && Array.isArray(right)) || left.length !== right.length) return false;
            } else if (left instanceof Set || right instanceof Set) {
                if (!(left instanceof Set && right instanceof Set) || left.size !== right.size) return false;
                const remaining = [...right];
                for (const entry of left) {
                    const index = remaining.findIndex((candidate) => equal(entry, candidate));
                    if (index === -1) return false;
                    remaining.splice(index, 1);
                }
            } else if (left instanceof Map || right instanceof Map) {
                if (!(left instanceof Map && right instanceof Map) || left.size !== right.size) return false;
                const remaining = [...right];
                for (const [key, entry] of left) {
                    const index = remaining.findIndex(
                        ([candidateKey, candidate]) => equal(key, candidateKey) && equal(entry, candidate),
                    );
                    if (index === -1) return false;
                    remaining.splice(index, 1);
                }
            } else if (!isPlainDraftObject(left) || !isPlainDraftObject(right)) {
                return false;
            }
            const keys = enumerableDraftKeys(left);
            return (
                keys.length === enumerableDraftKeys(right).length &&
                keys.every(
                    (key) =>
                        Object.prototype.propertyIsEnumerable.call(right, key) &&
                        equal(Reflect.get(left, key), Reflect.get(right, key)),
                )
            );
        } finally {
            // Failed unordered collection matches must not affect the next candidate.
            leftAncestors.delete(left);
            rightAncestors.delete(right);
        }
    }
    return equal(a, b);
}
export function createEditorDraft<T>(input: DraftInput<T>): number {
    const existing =
        input.identity &&
        records().find(
            (record) =>
                record.state !== "conflicted" &&
                sameDraft(record.identity, input.identity) &&
                sameDraft(record.base, input.base) &&
                sameDraft(record.value, input.value),
        );
    if (existing) {
        existing.state = "editing";
        existing.version += 1;
        publish();
        return existing.id;
    }
    const id = ++nextId;
    retained.set(id, { ...draftSnapshot(input), id, version: 0, state: "editing" });
    publish();
    return id;
}
export function updateEditorDraft<T>(id: number, value: T, untouched = false): void {
    const record = records().find((record) => record.id === id);
    if (!record || sameDraft(record.value, value)) return;
    record.value = draftSnapshot(value);
    record.untouched = untouched;
    record.version += 1;
    publish();
}
export function preserveEditorDraft(id: number, conflict = false): void {
    const record = records().find((record) => record.id === id);
    if (!record) return;
    const conflicted = conflict || record.state === "conflicted";
    // A form that was only opened holds nothing that a person wrote, unless its Save was refused.
    if ((record.untouched && !conflicted) || sameDraft(record.base, record.value)) {
        discardEditorDraft(id);
    } else {
        record.state = conflicted ? "conflicted" : "preserved";
        publish();
    }
}
export function discardEditorDraft(id: number): void {
    retained.delete(id);
    publish();
}
export function submitEditorDraft<T>(id: number): DraftSubmission<T> | undefined {
    const record = records().find((record) => record.id === id);
    return record
        ? {
              id,
              version: record.version,
              value: draftSnapshot(record.value) as T,
              base: draftSnapshot(record.base) as T,
              identity: draftSnapshot(record.identity),
          }
        : undefined;
}
/** A late save may acknowledge its submitted version, never text typed while it was pending. */
export function savedEditorDraft(submitted: DraftSubmission | undefined): boolean {
    if (!submitted) return true;
    const record = records().find((record) => record.id === submitted.id);
    if (!record) return true;
    if (record.version !== submitted.version || !sameDraft(record.value, submitted.value)) return false;
    discardEditorDraft(record.id);
    return true;
}
/** Restoration requires both the address/lifetime and the saved base; conflicts remain copyable. */
export function restoreEditorDraft<T>(identity: DraftIdentity | undefined, base: T): T | undefined {
    if (!identity) return undefined;
    const matches = records().filter((record) => sameDraft(record.identity, identity));
    for (const record of matches.toReversed()) {
        if (!sameDraft(record.base, base)) {
            record.state = "conflicted";
            publish();
        } else if (record.state !== "conflicted") {
            return draftSnapshot(record.value) as T;
        }
    }
    return undefined;
}

export async function chooseDraftLeave(): Promise<LeaveChoice> {
    // Retaining data alone must not initialize the application UI and its module effects.
    const { alertSelect } = await import("src/ts/alert");
    const text = language.unsavedEditorDrafts;
    const answer = await alertSelect([text.stay, text.keepAndLeave, text.discard], text.leaveQuestion);
    return answer === "1" ? "keep" : answer === "2" ? "discard" : "stay";
}

export function createEditorDraftScope() {
    const slots = new Set<ReturnType<typeof createSlot>>();
    let leaving = false;
    function createSlot<T>(read: () => DraftInput<T> | null) {
        let id: number | undefined;
        let previous: DraftInput<T> | null = null;
        let ignored: DraftInput<T> | null = null;
        // No editor shows the text (`show`).
        let hidden = false;
        function sync() {
            const input = read();
            if (input && ignored && sameDraft(input, ignored)) return;
            // Explicit recovery-list discard stays discarded until this mounted field changes again.
            if (input && id !== undefined && !retained.has(id) && previous && sameDraft(input, previous)) {
                id = undefined;
                ignored = draftSnapshot(input);
                return;
            }
            if (!input) {
                if (id !== undefined) preserveEditorDraft(id);
                id = undefined;
                previous = null;
                ignored = null;
                return;
            }
            if (previous && (!sameDraft(previous.identity, input.identity) || !sameDraft(previous.base, input.base))) {
                if (id !== undefined) preserveEditorDraft(id, sameDraft(previous.identity, input.identity));
                id = undefined;
            }
            previous = draftSnapshot(input);
            ignored = null;
            if (sameDraft(input.base, input.value)) {
                if (id !== undefined) discardEditorDraft(id);
                id = undefined;
                return;
            }
            if (id === undefined || !records().some((record) => record.id === id)) {
                // A restored record keeps its identity and version instead of duplicating its snapshot.
                const restored =
                    input.identity &&
                    records().find(
                        (record) =>
                            record.state !== "conflicted" &&
                            sameDraft(record.identity, input.identity) &&
                            sameDraft(record.base, input.base) &&
                            sameDraft(record.value, input.value),
                    );
                id = restored ? restored.id : createEditorDraft(input);
            }
            updateEditorDraft(id, input.value, input.untouched);
        }
        const slot = {
            sync,
            preserve(conflict = false) {
                sync();
                if (id !== undefined) preserveEditorDraft(id, conflict);
            },
            discard() {
                sync();
                if (id !== undefined) discardEditorDraft(id);
                id = undefined;
                ignored = draftSnapshot(read());
            },
            restore(): T | undefined {
                const input = read();
                return input ? restoreEditorDraft(input.identity, input.base) : undefined;
            },
            /** Takes the place of the record `other` when both hold the same text, so that it is listed once. */
            adopt(other: number) {
                sync();
                const own = id === undefined ? undefined : retained.get(id);
                const kept = retained.get(other);
                if (!own || !kept || own === kept || !sameDraft(own.value, kept.value)) return;
                own.state = kept.state;
                discardEditorDraft(other);
            },
            /** A text that no editor shows is listed until one shows it again. */
            show(visible: boolean) {
                sync();
                const record = id === undefined ? undefined : retained.get(id);
                // One that an editor shows can be listed all the same: the popup editor kept it (`adopt`).
                if (!record || (visible && !hidden)) return;
                hidden = !visible;
                if (record.state !== (visible ? "preserved" : "editing")) return;
                record.state = visible ? "editing" : "preserved";
                publish();
            },
            /** Such a text was discarded in the list (reactive). */
            discarded() {
                void editorDrafts.records;
                return hidden && id !== undefined && !retained.has(id);
            },
            submit(): DraftSubmission<T> | undefined {
                sync();
                return id === undefined ? undefined : submitEditorDraft<T>(id);
            },
            saved(submitted: DraftSubmission | undefined) {
                const current = read();
                const stillSubmitted =
                    !current ||
                    (submitted === undefined && sameDraft(current.value, current.base)) ||
                    (submitted !== undefined &&
                        sameDraft(current.identity, submitted.identity) &&
                        sameDraft(current.base, submitted.base) &&
                        sameDraft(current.value, submitted.value));
                sync();
                const cleared = submitted ? savedEditorDraft(submitted) : id === undefined;
                if (stillSubmitted && cleared && (submitted === undefined || id === submitted.id)) {
                    id = undefined;
                    ignored = draftSnapshot(read());
                }
                return stillSubmitted && cleared;
            },
            dirty() {
                sync();
                return id !== undefined;
            },
            dispose() {
                slot.preserve();
                slots.delete(slot);
            },
        };
        slots.add(slot);
        return slot;
    }
    return {
        register: createSlot,
        dirty() {
            return [...slots].some((slot) => slot.dirty());
        },
        preserve() {
            for (const slot of slots) slot.preserve();
        },
        async leave(): Promise<boolean> {
            if (leaving) return false;
            if (![...slots].some((slot) => slot.dirty())) return true;
            leaving = true;
            try {
                const choice = await chooseDraftLeave();
                if (choice === "stay") return false;
                for (const slot of slots) {
                    if (choice === "keep") slot.preserve();
                    else slot.discard();
                }
                return true;
            } finally {
                leaving = false;
            }
        },
        dispose() {
            for (const slot of [...slots]) slot.dispose();
        },
    };
}
export type EditorDraftScope = ReturnType<typeof createEditorDraftScope>;

export function useEditorDraftScope(): EditorDraftScope {
    const inherited = getContext<EditorDraftScope | undefined>(draftScopeContext);
    if (inherited) return inherited;
    const scope = createEditorDraftScope();
    setContext(draftScopeContext, scope);
    onDestroy(() => scope.dispose());
    return scope;
}

/** Child forms share their panel's leave decision; standalone mounts still retain their drafts. */
export function useEditorDraft<T>(read: () => DraftInput<T> | null) {
    const scope = useEditorDraftScope();
    const slot = scope.register(read);
    $effect.pre(() => {
        // Track the field values, but never the recovery list written by sync.
        read();
        untrack(() => slot.sync());
    });
    onDestroy(() => slot.dispose());
    return slot;
}
