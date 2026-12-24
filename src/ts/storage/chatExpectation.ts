import {
    type ChatOp,
    type HeldExpectation,
    heldField,
    heldHash,
    loreEntryNames,
    type TextEditExpectation,
} from "../../../shared/chats.ts";
import type { Message } from "../../../shared/database.ts";
import { textHash } from "../../../shared/textHash.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { JournalBefore } from "./draftJournal";

/** The chat fields whose text a person writes: a change of one replaces only the value it started from. */
const GUARDED_FIELDS = ["note", "name", "localLore", "loreOverrides", "hypaV3Data"];

type Expectation = TextEditExpectation & Pick<Extract<ChatOp, { op: "meta" }>, "expect" | "expectMemos">;

const hashesOf = (names: readonly string[], held: Record<string, unknown>): HeldExpectation | undefined =>
    names.length > 0
        ? Object.fromEntries(names.map((name) => [name, heldHash(Object.hasOwn(held, name) ? held[name] : undefined)]))
        : undefined;

const textExpectation = (text: unknown): TextEditExpectation => ({
    expectBaseLength: typeof text === "string" ? text.length : undefined,
    expectBaseHash: typeof text === "string" ? textHash(text) : undefined,
});

/**
 * What the server must still hold for an op to apply, from the value the op replaced here (`before`). An op
 * without one stays unconditional. Unused keys come back undefined, since an unsent op can be folded with a later
 * one and asked again.
 */
export function expectationOf(op: ChatOp, before: JournalBefore | undefined): Expectation {
    const held = before && "value" in before && isPlainObject(before.value) ? before.value : undefined;
    // A patch can change the rerolls along with the text, so it names the text alone.
    if (op.op === "patchMessage") return textExpectation(op.set?.data === undefined ? undefined : held?.data);
    if (op.op === "remove") {
        const row: Partial<Message> | undefined = op.ids.length === 1 ? held : undefined;
        if (typeof row?.data !== "string") return {};
        // Not `candidatesRevision`: the server also raises that for this tab's own writes (the next message drops
        // the rerolls' snapshots), which the row held here may not show yet.
        return { ...textExpectation(row.data), expectCandidateId: row.candidates?.[row.selected ?? 0]?.id ?? null };
    }
    if (op.op === "patchLore") {
        const list = held && (held[op.field] ?? []);
        if (!Array.isArray(list)) return { expect: undefined };
        const names = loreEntryNames(op.field, list);
        // An entry the list lacks is new: the server may not hold one of its name.
        return {
            expect: hashesOf(
                [...Object.keys(op.set ?? {}), ...(op.remove ?? [])],
                Object.fromEntries(names.map((name, index) => [name, list[index]])),
            ),
        };
    }
    if (op.op !== "meta") return {};
    if (!held) return { expect: undefined, expectMemos: undefined };
    const fields = [...Object.keys(op.set ?? {}), ...(op.unset ?? [])].filter(
        // Without a summary list this names none: a projection of Structured Memory is left out of `before`.
        (field) => GUARDED_FIELDS.includes(field) && (field !== "hypaV3Data" || Object.hasOwn(held, field)),
    );
    const values = Object.fromEntries(fields.map((field) => [field, heldField(field, held[field])]));
    // One toggle merged into a chat without OOC toggles of its own would switch them on again, without the others.
    if (op.merge?.oocToggles && isPlainObject(held.oocToggles)) values.oocToggles = {};
    // A memo is saved whole, so another device's text, sources and pin are all in its hash.
    const memos = [...Object.keys(op.merge?.memos ?? {}), ...(op.mergeUnset?.memos ?? [])];
    return {
        expect: hashesOf(Object.keys(values), values),
        expectMemos: hashesOf(memos, isPlainObject(held.memos) ? held.memos : {}),
    };
}
