import type { DatabaseSync } from "node:sqlite";
import { types } from "node:util";
export { isValidResourceId } from "../../../shared/resources.ts";

/**
 * Shared leaf primitives for the SQLite resource store and its sibling store modules: errors,
 * revision and JSON-depth validation, snapshot table/row walkers, and shared chat SQL constants.
 * Must stay free of runtime imports from store or snapshot implementations.
 */

/** The refusal of a file that is not a resource database, or not the staged file that was reported. */
export const NOT_A_RESOURCE_DATABASE = "Not a resource database";

/** Deepest array/object nesting a stored value may have. */
export const MAX_JSON_DEPTH = 256;

/**
 * A message's role as `messages_role` indexes it. A query reaches that index only through this exact
 * expression, so every statement that counts by role builds on this text.
 */
export const MESSAGE_ROLE_SQL = "json_extract(data, '$.role')";

/** A chat's user messages, answered from `messages_role` alone: no message row is read. */
export const COUNT_USER_TURNS_SQL = `SELECT COUNT(*) AS count FROM messages WHERE chatSeq = ? AND ${MESSAGE_ROLE_SQL} = 'user'`;

/** A staged chat's live seq while an install runs: from `copyStagedChats` until the install drops it. */
export const STAGED_CHAT_SEQS = "temp.stagedChatSeqs";

/**
 * A write named a revision that is not the current one, or the record it addressed is gone. With
 * `reason: "generating"`: a character delete refused because a generation job owns one of its
 * messages.
 */
export class ResourceConflictError extends Error {
    /** The current revision token, or null when the record does not exist. */
    readonly current: string | null;
    readonly reason: "generating" | "useCharacterTrash" | undefined;
    constructor(current: string | null, reason?: "generating" | "useCharacterTrash") {
        super("Revision conflict");
        this.name = "ResourceConflictError";
        this.current = current;
        this.reason = reason;
    }
}

/**
 * A write the store refuses: an invalid id, a normalizer rejection, or normalized data `serialize`
 * refuses (a non-finite number, a value `JSON.stringify` cannot serialize, or nesting deeper than
 * `MAX_JSON_DEPTH`).
 */
export class ResourceValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ResourceValidationError";
    }
}

/**
 * Guards resource, chat and chat-order revision increments. SQLite can store a counter past
 * `Number.MAX_SAFE_INTEGER` that `node:sqlite` cannot read back. A `ResourceValidationError` rolls
 * the write back if the next value is unsafe. Reroll recovery in `openChatSchema` increments the
 * chat revision directly in SQL without this check.
 */
export function nextRevision(current: number, increment: number): number {
    const next = current + increment;
    if (!Number.isSafeInteger(next)) {
        throw new ResourceValidationError("Revision counter exhausted");
    }
    return next;
}

/**
 * The rows of `sql` over a snapshot file, one at a time with its number from 1, so no table is held in
 * memory. SQLite failing to prepare the statement or to read a row (a damaged page, an integer past the
 * safe range) is the refusal `unreadable`; a failure in the caller's loop body stays what it is. A
 * `signal` that aborts stops the walk at the next row with its reason.
 */
export function* snapshotRows(
    source: DatabaseSync,
    sql: string,
    unreadable: string,
    signal?: AbortSignal,
): Generator<[row: Record<string, unknown>, number: number], void, undefined> {
    let rows: Iterator<Record<string, unknown>>;
    try {
        rows = source.prepare(sql).iterate() as Iterator<Record<string, unknown>>;
    } catch {
        throw new ResourceValidationError(unreadable);
    }
    try {
        for (let number = 1; ; number += 1) {
            signal?.throwIfAborted();
            let next: IteratorResult<Record<string, unknown>>;
            try {
                next = rows.next();
            } catch {
                throw new ResourceValidationError(unreadable);
            }
            if (next.done) {
                return;
            }
            yield [next.value, number];
        }
    } finally {
        rows.return?.();
    }
}

/**
 * Checks an optional snapshot table group in `layouts` order, returning each table's matched column
 * list, or null when none exists. Every name must be an ordinary table with one of its exact layouts
 * and no hidden columns. A partial group, an invalid table, or an unreadable layout throws
 * `ResourceValidationError`; `group` names the group in each refusal.
 */
export function snapshotTableGroup(
    source: DatabaseSync,
    group: string,
    layouts: Readonly<Record<string, readonly (readonly string[])[]>>,
): Map<string, readonly string[]> | null {
    const tables = Object.entries(layouts);
    const matched = new Map<string, readonly string[]>();
    for (const [table, columns] of tables) {
        try {
            const objects = source
                .prepare("SELECT name, type, sql FROM sqlite_schema WHERE name = ? COLLATE NOCASE")
                .all(table) as { name: string; type: string; sql: string | null }[];
            if (objects.length === 0) {
                continue;
            }
            if (
                objects.length !== 1 ||
                objects[0].name !== table ||
                objects[0].type !== "table" ||
                !/^CREATE TABLE\b/i.test(objects[0].sql ?? "")
            ) {
                throw new ResourceValidationError(`${table}: not an ordinary ${group} table`);
            }
            const info = source.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string; hidden: number }[];
            const layout = columns.find(
                (expected) =>
                    info.length === expected.length &&
                    info.every((column, index) => column.name === expected[index] && column.hidden === 0),
            );
            if (!layout) {
                throw new ResourceValidationError(`${table}: invalid ${group} table columns`);
            }
            matched.set(table, layout);
        } catch (error) {
            if (error instanceof ResourceValidationError) {
                throw error;
            }
            throw new ResourceValidationError(`${table}: cannot read ${group} table layout`);
        }
    }
    if (matched.size !== 0 && matched.size !== tables.length) {
        throw new ResourceValidationError(`Incomplete ${group} tables in resource database`);
    }
    return matched.size === 0 ? null : matched;
}

/**
 * Serializes normalized data the way it is stored: as `JSON.stringify` produces it, so `toJSON`
 * applies, `undefined` fields drop, and Dates become strings. Refuses data whose JSON form would turn
 * a non-finite number into `null`, that `JSON.stringify` cannot serialize (a bigint, a cycle, a
 * throwing getter, runaway nesting), or whose JSON form nests deeper than `MAX_JSON_DEPTH`. Returns
 * the text and the value parsed back from it, which is what a read returns. `arrayElementDepth`
 * measures a root array's elements separately, for a whole chat's independently stored messages;
 * serialization still uses the whole array's toJSON and element keys.
 */
export function serialize(
    value: unknown,
    options: { arrayElementDepth?: boolean } = {},
): { text: string; stored: unknown } {
    const text = stringifyStored(value);
    return { text, stored: readStored(text, options.arrayElementDepth) };
}

/** `serialize`'s first half: the text, or the refusal of a value `JSON.stringify` cannot store. */
export function stringifyStored(value: unknown): string {
    let text: string | undefined;
    try {
        text = JSON.stringify(value, rejectNonFiniteNumber);
    } catch (error) {
        if (error instanceof ResourceValidationError) {
            throw error;
        }
        throw new ResourceValidationError("Resource data is not serializable as JSON");
    }
    if (typeof text !== "string") {
        throw new ResourceValidationError("Resource data is not JSON");
    }
    return text;
}

/** `serialize`'s second half: the value read back from the text, checked (`assertStoredJson`). */
export function readStored(text: string, arrayElementDepth = false, depth = 0): unknown {
    const stored: unknown = JSON.parse(text);
    assertStoredJson(stored, arrayElementDepth && Array.isArray(stored) ? -1 : depth);
    return stored;
}

/**
 * `JSON.stringify` replacer; it sees each value after `toJSON`. A `Number` object is converted once,
 * as `JSON.stringify` would, and its primitive is checked and serialized. Unary plus is that
 * conversion (`ToNumber`): a conversion hook returning a bigint throws, where `Number()` would round.
 */
function rejectNonFiniteNumber(_key: string, value: unknown): unknown {
    const primitive = types.isNumberObject(value) ? +(value as number) : value;
    if (typeof primitive === "number" && !Number.isFinite(primitive)) {
        throw new ResourceValidationError("Resource data contains a non-finite number");
    }
    return primitive;
}

/**
 * Walks the parsed JSON form, which has no hooks or cycles, for its depth and for a non-finite number
 * the replacer could not see (`JSON.rawJSON("1e400")` parses to `Infinity`).
 */
function assertStoredJson(value: unknown, depth: number) {
    if (typeof value === "number" && !Number.isFinite(value)) {
        throw new ResourceValidationError("Resource data contains a non-finite number");
    }
    if (typeof value !== "object" || value === null) {
        return;
    }
    if (depth >= MAX_JSON_DEPTH) {
        throw new ResourceValidationError(`Resource data is nested deeper than ${MAX_JSON_DEPTH} levels`);
    }
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
        assertStoredJson(child, depth + 1);
    }
}
