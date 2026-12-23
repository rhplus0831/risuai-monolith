// Runs one sequence, and when it fails looks for the shortest one that fails the same way. "The same" is the
// signature: check, rule and request kind. Runs are counted, never timed, so the result does not depend on load.
import { project } from "./generator.ts";
import type {
    CheckVerdict,
    Judgement,
    JudgeTrace,
    RunOptions,
    RunSequence,
    Sequence,
    Signature,
    Trace,
    World,
} from "./types.ts";

export const SHRINK_RUNS_MAX = 60;

export type Run = { trace: Trace; judgement: Judgement };
export type Execute = (sequence: Sequence) => Promise<Run>;

export const signatureOf = ({ check, rule, kind }: CheckVerdict): Signature => ({ check, rule: rule ?? null, kind });
export const sameSignature = (a: Signature, b: Signature) =>
    a.check === b.check && a.rule === b.rule && a.kind === b.kind;

/**
 * A defect the base commit is known to have. A verdict it explains is counted, not followed. `item` and `causes`
 * narrow it, because a signature alone would also hide a new defect of the same rule.
 */
export type KnownDefect = {
    name: string;
    signature: Signature;
    item?: RegExp;
    /** The type of the action the verdict points at. */
    causes?: readonly string[];
};

/** Each has its own fixed case among the acceptance cases, which fails when the defect is gone. */
export const KNOWN_DEFECTS: readonly KnownDefect[] = [
    {
        name: "a warm request after the lore in it was withdrawn",
        signature: { check: "scope", rule: "Q-18", kind: "warm" },
        item: /^L\d/,
    },
    {
        name: "a warm request after a memory in it was deleted",
        signature: { check: "scope", rule: "Q-18", kind: "warm" },
        item: /^P\d/,
        causes: ["recordDelete"],
    },
    {
        name: "a warm request after a page in it was set to never",
        signature: { check: "scope", rule: "Q-18", kind: "warm" },
        item: /^P\d/,
        causes: ["pageMode"],
    },
    ...(
        [
            ["the chat", "chatTrash"],
            ["the character", "characterTrash"],
        ] as const
    ).map(([what, cause]) => ({
        name: `a warm request after ${what} was moved to the trash`,
        signature: { check: "scope", rule: "Q-18", kind: "warm" } as const,
        causes: [cause],
    })),
    ...(
        [
            ["automatic cache refresh was switched off", "warming"],
            ["the connection changed", "connection"],
            ["the credential was replaced or deleted", "credential"],
        ] as const
    ).map(([change, cause]) => ({
        name: `a warm request after ${change}`,
        signature: { check: "scope", rule: "Q-20", kind: "warm" } as const,
        causes: [cause],
    })),
    ...(["ooc", "oocPreview"] as const).map((kind) => ({
        name: `lore first activated after the anchor (${kind})`,
        signature: { check: "scope", rule: "Q-04", kind } as const,
        item: /^L\d/,
    })),
];

const explains = (known: KnownDefect, verdict: CheckVerdict, { actions }: Sequence) =>
    sameSignature(known.signature, signatureOf(verdict)) &&
    (!known.item || known.item.test(verdict.item ?? "")) &&
    (!known.causes || known.causes.includes(actions[verdict.action]?.type));

/**
 * The fresh pair compares the last send with itself, so it is made only when nothing follows that send: an action
 * in between would make the two differ for its own reason.
 */
export const runOptionsOf = ({ actions }: Sequence): RunOptions => ({ freshPair: actions.at(-1)?.type === "send" });

/** The driver and the judge as one step. A request nothing identified means the device is wrong, not the product. */
export const executeWith =
    (runSequence: RunSequence, judge: JudgeTrace): Execute =>
    async (sequence) => {
        const trace = await runSequence(sequence, runOptionsOf(sequence));
        const stray = trace.requests.find(({ kind }) => kind === "unlabelled");
        if (stray) throw new Error(`Device error: request ${stray.seq} (${stray.url}) has no label`);
        return { trace, judgement: judge(trace) };
    };

const failing = ({ judgement }: Run) => judgement.verdicts.filter(({ pass }) => !pass);

export type Failure = {
    signature: Signature;
    sequence: Sequence;
    verdict: CheckVerdict;
    run: Run;
    alsoSeen: Signature[];
    shrink: { runs: number; capped: boolean };
    reproduced: boolean;
    /** Errors of the device itself on shortened sequences, which were then not kept. */
    deviceErrors: string[];
};
export type CaseResult = {
    /** The first run, of the sequence as given. */
    run: Run;
    /** Names of the known defects it hit, one for each verdict. */
    known: string[];
    failure: Failure | null;
};

export async function runCase(
    sequence: Sequence,
    execute: Execute,
    { known = KNOWN_DEFECTS, cap = SHRINK_RUNS_MAX }: { known?: readonly KnownDefect[]; cap?: number } = {},
): Promise<CaseResult> {
    const run = await execute(sequence);
    const hits: string[] = [];
    let verdict: CheckVerdict | undefined;
    // What a request holds or lacks names a defect better than the figures and rebuilds that follow from it.
    const rank = ({ check }: CheckVerdict) => ["scope", "meaning", "cache", "tokens"].indexOf(check);
    for (const failed of failing(run)) {
        const defect = known.find((one) => explains(one, failed, sequence));
        if (defect) hits.push(defect.name);
        else if (!verdict || rank(failed) < rank(verdict)) verdict = failed;
    }
    if (!verdict) return { run, known: hits, failure: null };

    const signature = signatureOf(verdict);
    // `known` may cover part of this signature: only a verdict it does not explain counts as the failure.
    const matches = (result: Run, candidate: Sequence) =>
        failing(result).find(
            (one) =>
                sameSignature(signatureOf(one), signature) && !known.some((defect) => explains(defect, one, candidate)),
        );
    const seen = new Map<string, Signature>();
    const note = (other: Run) => {
        for (const one of failing(other).map(signatureOf)) {
            if (!sameSignature(one, signature)) seen.set(JSON.stringify(one), one);
        }
    };
    note(run);
    const failure: Failure = {
        signature,
        sequence,
        verdict,
        run,
        alsoSeen: [],
        shrink: { runs: 0, capped: false },
        reproduced: true,
        deviceErrors: [],
    };
    if (cap > 0) {
        const again = await execute(sequence);
        note(again);
        failure.reproduced = matches(again, sequence) !== undefined;
        // Shortening what does not come back would end at an arbitrary sequence.
        if (failure.reproduced) {
            const attempt: Execute = async (candidate) => {
                const result = await execute(candidate);
                note(result);
                return result;
            };
            Object.assign(failure, await shrink(failure, attempt, matches, cap));
        }
    }
    failure.alsoSeen = [...seen.values()];
    return { run, known: hits, failure };
}

type Smallest = Pick<Failure, "sequence" | "verdict" | "run" | "shrink" | "deviceErrors">;

/** Removes actions, then parts of the world and single keywords, until nothing more can go or `cap` runs are used. */
async function shrink(
    start: Pick<Failure, "sequence" | "verdict" | "run">,
    execute: Execute,
    matches: (run: Run, sequence: Sequence) => CheckVerdict | undefined,
    cap: number,
): Promise<Smallest> {
    const best: Smallest = { ...start, shrink: { runs: 0, capped: false }, deviceErrors: [] };
    const tried = new Set([JSON.stringify(start.sequence)]);
    /** Keeps the candidate when it fails the same way. */
    const attempt = async (candidate: Sequence): Promise<boolean> => {
        const key = JSON.stringify(candidate);
        if (candidate.actions.length === 0 || tried.has(key)) return false;
        if (best.shrink.runs >= cap) {
            best.shrink.capped = true;
            return false;
        }
        tried.add(key);
        best.shrink.runs++;
        let run: Run;
        try {
            run = await execute(candidate);
        } catch (error) {
            best.deviceErrors.push(String(error));
            return false;
        }
        const verdict = matches(run, candidate);
        if (verdict) Object.assign(best, { sequence: candidate, verdict, run });
        return verdict !== undefined;
    };
    const going = () => !best.shrink.capped;

    // What came after the judged request cannot have caused it.
    const judged = best.run.trace.requests.find(({ seq }) => seq === best.verdict.seq);
    if (judged) await attempt(project(best.sequence, (_, index) => index <= judged.action));

    let changed = true;
    while (changed && going()) {
        changed = false;
        for (
            let size = Math.ceil(best.sequence.actions.length / 2);
            size >= 1 && going();
            size = Math.floor(size / 2)
        ) {
            for (let from = best.sequence.actions.length - size; from > -size && going(); from -= size) {
                const kept = await attempt(project(best.sequence, (_, i) => i < from || i >= from + size));
                changed ||= kept;
                // A removal can take more than its own actions with it.
                if (kept) from = Math.min(from, best.sequence.actions.length);
            }
        }
        // One accepted reduction changes what the others would start from, so they are listed again after it.
        for (let next = true; next && going();) {
            next = false;
            for (const candidate of smaller(best.sequence)) {
                if (!going()) break;
                if (await attempt(candidate)) {
                    changed = next = true;
                    break;
                }
            }
        }
    }
    return best;
}

/** The sequence with one part of its world, or one keyword of a message, left out. */
function* smaller(sequence: Sequence): Generator<Sequence> {
    const { world, actions } = sequence;
    const over = (next: World) => project(sequence, () => true, next);
    for (const { slot } of world.pages) {
        const pages = world.pages
            .filter((page) => page.slot !== slot)
            .map((page) => ({ ...page, records: page.records.filter(({ to }) => to !== slot) }));
        yield over({ ...world, pages });
    }
    for (const { slot } of world.lore)
        yield over(withVars({ ...world, lore: world.lore.filter((l) => l.slot !== slot) }));
    for (const page of world.pages) {
        for (const { item, part } of page.records) {
            // A page needs its first section: a character page its current state, a note its text.
            if (part === "currentState" || part === "note") continue;
            const records = page.records.filter((record) => record.item !== item);
            yield over({ ...world, pages: world.pages.map((one) => (one === page ? { ...page, records } : one)) });
        }
    }
    for (const [at, action] of actions.entries()) {
        if (action.type !== "send") continue;
        for (const slot of action.keywords) {
            const send = { ...action, keywords: action.keywords.filter((one) => one !== slot) };
            yield project({ world, actions: actions.with(at, send) }, () => true);
        }
    }
    for (const entry of world.lore) {
        if (!entry.fleeting) continue;
        const { fleeting: _dropped, ...plain } = entry;
        yield over({ ...world, lore: world.lore.map((one) => (one === entry ? plain : one)) });
    }
    for (const [at, action] of actions.entries()) {
        if (action.type !== "send" || !action.takesMs) continue;
        const { takesMs: _dropped, ...prompt } = action;
        yield project({ world, actions: actions.with(at, prompt) }, () => true);
    }
    const { policy } = world;
    for (const limit of ["patchCount", "itemChanges", "stalePercent", "patchTokens"] as const) {
        if (policy[limit] !== null) yield over({ ...world, policy: { ...policy, [limit]: null } });
    }
    if (policy.onCacheExpiry) yield over({ ...world, policy: { ...policy, onCacheExpiry: false } });
}

/**
 * Drops what an entry that went leaves behind: a chat variable nobody reads any more, its text in the other version,
 * and the injection into it.
 */
function withVars(world: World): World {
    const { versionB, ...rest } = world;
    const slots = new Set(world.lore.map(({ slot }) => slot));
    const lore = world.lore.map(({ injectInto, ...entry }) =>
        injectInto && slots.has(injectInto) ? { ...entry, injectInto } : entry,
    );
    const vars = Object.fromEntries(
        Object.entries(world.vars).filter(([name]) => world.lore.some(({ reads }) => reads === name)),
    );
    const other = Object.entries(versionB ?? {}).filter(([slot]) => world.lore.some((entry) => entry.slot === slot));
    return { ...rest, lore, vars, ...(other.length > 0 && { versionB: Object.fromEntries(other) }) };
}
