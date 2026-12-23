// Runs one sequence, and when it fails looks for the shortest one that fails the same way. "The same" is the
// signature: check, rule and request kind. Runs are counted, never timed, so the result does not depend on load.
import { project } from "./generator.ts";
import type {
    Action,
    CheckVerdict,
    Judgement,
    JudgeTrace,
    RequestKind,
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
    /** What the verdict expected. */
    expected?: RegExp;
    /** What else the actions have to hold. `at`: the action of the judged request. */
    when?: (verdict: CheckVerdict, sequence: Sequence, at: number) => boolean;
    /**
     * The defect changes what is stored, so the figures and rebuilds of later requests follow from it: failing cache
     * and token verdicts from its first request on are counted with it.
     */
    lasting?: true;
};

const ROUND_KINDS = ["send", "reroll", "continue", "autoContinue", "retry", "toolFollowUp", "preview"] as const;
const PAST_KINDS = ["ooc", "oocPreview"] as const;
const everyKind = <T>(kinds: readonly RequestKind[], make: (kind: RequestKind) => T) => kinds.map(make);

/** The entries that share the stored id of `slot` through the actions of a sequence, itself left out. */
function sharesId({ world, actions }: Sequence, slot: string): boolean {
    const ids = new Map<string, string>(world.lore.map((entry) => [entry.slot, entry.id]));
    for (const action of actions) {
        if (action.type === "loreTwin" && action.sameId) ids.set(action.slot, ids.get(action.like) ?? "");
        if (action.type === "loreRecreate") ids.set(action.slot, action.id);
    }
    return [...ids].some(([other, id]) => other !== slot && id === ids.get(slot));
}

/** Whether a variable a person set was put back by a second reroll before the action `at`, while nothing set it again. */
function undoneVariable({ actions }: Sequence, at: number, item: string | undefined, { lore }: World): boolean {
    let set: string | undefined;
    let again = false;
    let undone: string | undefined;
    for (const action of actions.slice(0, at + 1)) {
        if (action.type === "setVar") {
            [set, again, undone] = [action.name, false, undefined];
        } else if (action.type === "send") set = undefined;
        else if (set && (action.type === "reroll" || action.type === "continue")) {
            if (again && action.type === "reroll") undone = set;
            again = true;
        }
    }
    if (!undone) return false;
    const text = `{{getvar::${undone}}}`;
    const texts = [
        ...lore.filter(({ slot }) => slot === item).map((entry) => entry.text),
        ...actions.flatMap((action) => (action.type === "loreEdit" && action.slot === item ? [action.text] : [])),
    ];
    return texts.some((one) => one.includes(text));
}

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
    // server/src/prompt/loreDynamicItems.ts, about line 104: the other entry takes over the key of the one that is off.
    ...(["L-12", "L-22"] as const).flatMap((rule) =>
        everyKind([...ROUND_KINDS, ...PAST_KINDS], (kind) => ({
            name: "lore switched off in the chat whose id another entry has",
            signature: { check: "scope", rule, kind } as const,
            item: /^L\d/,
            causes: ["loreOff"],
            when: ({ action }: CheckVerdict, sequence: Sequence) => {
                const cause = sequence.actions[action];
                return cause?.type === "loreOff" && sharesId(sequence, cause.slot);
            },
        })),
    ),
    // The same: where changed text in front makes the new base anyway, the withdrawal is not named.
    ...everyKind(ROUND_KINDS, (kind) => ({
        name: "lore switched off in the chat whose id another entry has",
        signature: { check: "cache", rule: "R-17", kind } as const,
        causes: ["loreOff"],
        expected: /^revoked$/,
        when: ({ action }: CheckVerdict, sequence: Sequence) => {
            const cause = sequence.actions[action];
            return cause?.type === "loreOff" && sharesId(sequence, cause.slot);
        },
    })),
    // server/src/prompt/memory/structured/dynamicItems.ts, about line 997: marked removed, it counts as accounted for.
    ...everyKind([...ROUND_KINDS, ...PAST_KINDS], (kind) => ({
        name: "a memory the writer removed, a person restored and then deleted",
        signature: { check: "scope", rule: "M-09", kind } as const,
        causes: ["recordDelete"],
        when: ({ action, item }: CheckVerdict, { actions }: Sequence) =>
            actions.slice(0, action).some((one) => one.type === "writerDrop" && one.item === item),
    })),
    // The same: with another reason beside it, the new base is made and the withdrawal is not named.
    ...everyKind(ROUND_KINDS, (kind) => ({
        name: "a memory the writer removed, a person restored and then deleted",
        signature: { check: "cache", rule: "R-17", kind } as const,
        causes: ["recordDelete"],
        expected: /^revoked$/,
        when: ({ action }: CheckVerdict, { actions }: Sequence) => {
            const gone = actions[action];
            return actions
                .slice(0, action)
                .some((one) => one.type === "writerDrop" && gone.type === "recordDelete" && one.item === gone.item);
        },
    })),
    // server/src/prompt/runner.ts, about lines 1431-1434: the second reroll takes the person's value for the reply's.
    ...(["scope", "meaning", "cache"] as const).flatMap((check) =>
        (["L-07", "L-25", "L-05", "L-24", "L-08", "L-21", "L-27", "L-06"] as const).flatMap((rule) =>
            everyKind(ROUND_KINDS, (kind) => ({
                name: "a chat variable set back by the second reroll",
                signature: { check, rule, kind } as const,
                lasting: true as const,
                when: ({ item }: CheckVerdict, sequence: Sequence, at: number) =>
                    undoneVariable(sequence, at, item, sequence.world),
            })),
        ),
    ),
    // server/src/prompt/dynamicSection.ts, about line 1022: any commit under another connection drops the schedule.
    ...everyKind(ROUND_KINDS, (kind) => ({
        name: "a compaction scheduled for the cache's end that a send on another connection cancelled",
        signature: { check: "cache", rule: "R-10", kind } as const,
        causes: ["compact"],
        expected: /, after a send on another connection\)$/,
    })),
    // server/src/prompt/dynamicSection.ts, about line 1061: the newest section left is the other connection's.
    ...everyKind(ROUND_KINDS, (kind) => ({
        name: "a compaction panel that shows another connection's section after a send without one",
        signature: { check: "tokens", rule: "R-01", kind } as const,
        expected: /^no held section/,
        when: (_verdict: CheckVerdict, { actions }: Sequence, at: number) =>
            actions.slice(0, at).some(({ type }) => type === "connection"),
    })),
];

const explains = (known: KnownDefect, verdict: CheckVerdict, sequence: Sequence, { requests }: Trace) =>
    sameSignature(known.signature, signatureOf(verdict)) &&
    (!known.item || known.item.test(verdict.item ?? "")) &&
    (!known.causes || known.causes.includes(sequence.actions[verdict.action]?.type)) &&
    (!known.expected || known.expected.test(String(verdict.expected))) &&
    (!known.when ||
        known.when(verdict, sequence, requests.find(({ seq }) => seq === verdict.seq)?.action ?? verdict.action));

/** The known defects behind a run's failing verdicts, one for each verdict it explains. */
function explained(known: readonly KnownDefect[], run: Run, sequence: Sequence): Map<CheckVerdict, KnownDefect> {
    const all = failing(run);
    const out = new Map<CheckVerdict, KnownDefect>();
    for (const verdict of all) {
        const defect = known.find((one) => explains(one, verdict, sequence, run.trace));
        if (defect) out.set(verdict, defect);
    }
    const lasting = [...out].filter(([{ seq }, defect]) => defect.lasting && seq !== null);
    const [from, defect] = lasting.sort(([a], [b]) => a.seq! - b.seq!)[0] ?? [];
    for (const verdict of defect ? all : []) {
        const follows =
            verdict.seq !== null && verdict.seq >= from!.seq! && ["cache", "tokens"].includes(verdict.check);
        if (follows && !out.has(verdict)) out.set(verdict, defect!);
    }
    return out;
}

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
    const explanations = explained(known, run, sequence);
    for (const failed of failing(run)) {
        const defect = explanations.get(failed);
        if (defect) hits.push(defect.name);
        else if (!verdict || rank(failed) < rank(verdict)) verdict = failed;
    }
    if (!verdict) return { run, known: hits, failure: null };

    const signature = signatureOf(verdict);
    // `known` may cover part of this signature: only a verdict it does not explain counts as the failure.
    const matches = (result: Run, candidate: Sequence) => {
        const explanations = explained(known, result, candidate);
        return failing(result).find((one) => sameSignature(signatureOf(one), signature) && !explanations.has(one));
    };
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
            // The test ran out of time and another sequence runs now: going on would end that one in turn.
            if ((error as Error).name === "SupersededError") throw error;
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
    for (const field of ["auxiliaryStays", "loreBudget"] as const) {
        if (world[field] !== undefined) yield over({ ...world, [field]: undefined });
    }
    for (const [at, action] of actions.entries()) {
        const { warm, at: place, ...plain } = action as Action & { warm?: unknown; at?: unknown };
        if (warm || place) yield project({ world, actions: actions.with(at, plain as Action) }, () => true);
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
