import { textHash } from "../../../../shared/textHash.ts";

const observedText = (text: string) => ({ expectBaseHash: textHash(text), expectBaseLength: text.length });

/** What an operation names of an observed message with no reroll candidates. */
const observed = (text: string) => ({ ...observedText(text), expectCandidateId: null });

/** Expected wire operation for editing an observed message with no reroll candidates. */
export function expectedTextEdit(id: string, before: string, text: string) {
    return { op: "setText" as const, id, text, ...observed(before), expectCandidatesRevision: 0 };
}

/** Expected wire operation for deleting an observed message with no reroll candidates. */
export function expectedRemoval(id: string, text: string) {
    return { op: "remove" as const, ids: [id], ...observed(text) };
}

/** Expected wire operation for a plugin's change of message fields that include the text. */
export function expectedTextPatch(id: string, before: string, set: { data: string } & Record<string, unknown>) {
    return { op: "patchMessage" as const, id, set, ...observedText(before) };
}
