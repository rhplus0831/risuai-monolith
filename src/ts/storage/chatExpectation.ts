import { type ChatOp, heldHash } from "../../../shared/chats.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { JournalBefore } from "./draftJournal";

/** The chat fields whose text a person writes: a change of one replaces only the value it started from. */
const GUARDED_FIELDS = ["note", "name"];

/**
 * What the server must still hold for an op to apply, from the value the op replaced here (`before`). An op
 * without one stays unconditional. Every key comes back, also unused, since an unsent op can be folded with
 * a later one and asked again.
 */
export function expectationOf(op: ChatOp, before: JournalBefore | undefined): Partial<ChatOp> {
    if (op.op !== "meta") return {};
    const value = before && "value" in before ? before.value : undefined;
    const held = isPlainObject(value) ? value : undefined;
    const fields = held ? [...Object.keys(op.set ?? {}), ...(op.unset ?? [])] : [];
    const guarded = fields.filter((field) => GUARDED_FIELDS.includes(field));
    return {
        expect: guarded.length
            ? Object.fromEntries(guarded.map((field) => [field, heldHash(held![field])]))
            : undefined,
    };
}
