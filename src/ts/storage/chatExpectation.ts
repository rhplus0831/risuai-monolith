import { type ChatOp, type HeldExpectation, heldHash } from "../../../shared/chats.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { JournalBefore } from "./draftJournal";

/** The chat fields whose text a person writes: a change of one replaces only the value it started from. */
const GUARDED_FIELDS = ["note", "name"];

const hashesOf = (names: readonly string[], held: Record<string, unknown>): HeldExpectation | undefined =>
    names.length > 0
        ? Object.fromEntries(names.map((name) => [name, heldHash(Object.hasOwn(held, name) ? held[name] : undefined)]))
        : undefined;

/**
 * What the server must still hold for an op to apply, from the value the op replaced here (`before`). An op
 * without one stays unconditional. Every key comes back, also unused, since an unsent op can be folded with
 * a later one and asked again.
 */
export function expectationOf(op: ChatOp, before: JournalBefore | undefined): Partial<ChatOp> {
    if (op.op !== "meta") return {};
    if (!before || !("value" in before) || !isPlainObject(before.value))
        return { expect: undefined, expectMemos: undefined };
    const held = before.value;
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
