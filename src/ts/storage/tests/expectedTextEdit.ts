import { textHash } from "../../../../shared/textHash.ts";

/** What an operation names of an observed message with no reroll candidates. */
const observed = (text: string) => ({
    expectBaseHash: textHash(text),
    expectBaseLength: text.length,
    expectCandidateId: null,
});

/** Expected wire operation for editing an observed message with no reroll candidates. */
export function expectedTextEdit(id: string, before: string, text: string) {
    return { op: "setText" as const, id, text, ...observed(before), expectCandidatesRevision: 0 };
}

/** Expected wire operation for deleting an observed message with no reroll candidates. */
export function expectedRemoval(id: string, text: string) {
    return { op: "remove" as const, ids: [id], ...observed(text) };
}
