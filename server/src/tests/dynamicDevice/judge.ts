// Judges a recorded trace: what the reference model expects of every request, the verdicts of the four checks, and
// how much of it was decided at all.

import {
    checkCache,
    checkFreshPair,
    checkMeaning,
    checkRefusals,
    checkRequired,
    checkScope,
    checkTokens,
    countCauses,
    countClaims,
} from "./checks.ts";
import { expectTrace, FIXED_WORLD_LIMITS, type Limits } from "./model.ts";
import type { JudgeTrace, Judgement, Trace } from "./types.ts";

/** `judge` for a world whose budgets are not the fixed ones: the budget cases with totals counted by hand. */
export function judgeWith(trace: Trace, limits: Limits): Judgement {
    const unknown = trace.requests.find((record) => record.kind === "unlabelled");
    if (unknown) throw new Error(`device error: request ${unknown.seq} (${unknown.url}) has no known origin`);
    const { expectations, facts, required, registry, silences, refusals } = expectTrace(trace, limits);
    const records = [...trace.requests].sort((a, b) => a.seq - b.seq);
    return {
        expectations,
        required,
        verdicts: [
            ...records.flatMap((record, index) => {
                const judged = { record, expectation: expectations[index], facts: facts[index], registry, trace };
                return [checkScope, checkMeaning, checkTokens, checkCache].flatMap((check) => check(judged));
            }),
            ...required.map((one) => checkRequired(one, trace)),
            ...checkRefusals(refusals),
            ...checkFreshPair(trace),
        ],
        counts: countClaims(trace, expectations, required, silences),
        causeUse: countCauses(trace, expectations),
    };
}

export const judge: JudgeTrace = (trace) =>
    judgeWith(trace, { loreBudget: trace.sequence.world.loreBudget ?? FIXED_WORLD_LIMITS.loreBudget });
