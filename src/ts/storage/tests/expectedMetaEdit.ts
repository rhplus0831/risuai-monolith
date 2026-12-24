import { heldHash } from "../../../../shared/chats.ts";

/** Expected wire operation for writing chat fields, of which the ones in `held` name the value they replace. */
export function expectedMetaEdit(set: Record<string, unknown>, held: Record<string, unknown>, unset: string[] = []) {
    return { op: "meta" as const, set, unset, expect: expectedHeld(held) };
}

/** The expectation of a change that replaces the values in `held`. */
export const expectedHeld = (held: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(held).map(([name, value]) => [name, heldHash(value)]));
