import { textHash } from "../../../../shared/textHash.ts";

/** Expected wire operation for editing an observed message with no reroll candidates. */
export function expectedTextEdit(id: string, before: string, text: string) {
    return {
        op: "setText" as const,
        id,
        text,
        expectBaseHash: textHash(before),
        expectBaseLength: before.length,
        expectCandidateId: null,
        expectCandidatesRevision: 0,
    };
}
