import { type ChatOp, type HeldExpectation, heldHash, type TextEditExpectation } from "../../../shared/chats.ts";
import type { Message } from "../../../shared/database.ts";
import { textHash } from "../../../shared/textHash.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { JournalBefore } from "./draftJournal";

/** The chat fields whose text a person writes: a change of one replaces only the value it started from. */
const GUARDED_FIELDS = ["note", "name"];

type Expectation = TextEditExpectation & Pick<Extract<ChatOp, { op: "meta" }>, "expect" | "expectMemos">;

const hashesOf = (names: readonly string[], held: Record<string, unknown>): HeldExpectation | undefined =>
    names.length > 0
        ? Object.fromEntries(names.map((name) => [name, heldHash(Object.hasOwn(held, name) ? held[name] : undefined)]))
        : undefined;

/**
 * The text and the reroll of a message. Not its `candidatesRevision`: the server also raises that for this tab's
 * own writes (the next message drops the rerolls' snapshots), which the row held here may not show yet.
 */
function messageExpectation(row: Partial<Message>): TextEditExpectation {
    if (typeof row.data !== "string") return {};
    return {
        expectBaseLength: row.data.length,
        expectBaseHash: textHash(row.data),
        expectCandidateId: row.candidates?.[row.selected ?? 0]?.id ?? null,
    };
}

/**
 * What the server must still hold for an op to apply, from the value the op replaced here (`before`). An op
 * without one stays unconditional. The keys of a `meta` come back also when unused, since an unsent one can be
 * folded with a later one and asked again.
 */
export function expectationOf(op: ChatOp, before: JournalBefore | undefined): Expectation {
    const held = before && "value" in before && isPlainObject(before.value) ? before.value : undefined;
    if (op.op === "remove") return held && op.ids.length === 1 ? messageExpectation(held) : {};
    if (op.op !== "meta") return {};
    if (!held) return { expect: undefined, expectMemos: undefined };
    const fields = [...Object.keys(op.set ?? {}), ...(op.unset ?? [])];
    // A memo is saved whole, so another device's text, sources and pin are all in its hash.
    const memos = [...Object.keys(op.merge?.memos ?? {}), ...(op.mergeUnset?.memos ?? [])];
    return {
        expect: hashesOf(
            fields.filter((field) => GUARDED_FIELDS.includes(field)),
            held,
        ),
        expectMemos: hashesOf(memos, isPlainObject(held.memos) ? held.memos : {}),
    };
}
