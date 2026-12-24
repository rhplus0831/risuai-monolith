// What a run leaves behind: a failure as steps a person can follow, with the command that runs it again, and a
// summary of a sweep.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { undecidedTypes } from "./checks.ts";
import { GENERATOR_VERSION } from "./generator.ts";
import { RULES } from "./rules.ts";
import type { CaseResult, Failure } from "./shrink.ts";
import type {
    Action,
    ActionType,
    ClassCounts,
    FailureArtifact,
    LoreSeed,
    PageSeed,
    RecordSeed,
    Sequence,
} from "./types.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
export const SWEEP_FILE = "server/src/tests/promptRunner.dynamicSweep.test.ts";

/** Where artifacts go: by default a directory git ignores, so writing one leaves the test cache valid. */
export const outputDirectory = (env: Record<string, string | undefined>) =>
    path.resolve(REPO_ROOT, env.DYNAMIC_OUT || "node_modules/.cache/dynamic-device");

export const currentCommit = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();

const quoted = (text: string) => `"${text}"`;
const joined = (items: readonly string[]) =>
    items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

function duration(ms: number) {
    const minutes = Math.floor(ms / 60_000);
    const seconds = (ms % 60_000) / 1000;
    return [minutes && `${minutes} min`, seconds && `${seconds} s`].filter(Boolean).join(" ") || "0 s";
}

const PARTS: Record<RecordSeed["part"], string> = {
    currentState: "current state",
    goal: "goal",
    condition: "condition",
    fact: "fact",
    relationship: "relationship",
    identity: "identity",
    note: "text",
};
const recordText = ({ item, part, label, to, text }: RecordSeed) =>
    `${PARTS[part]} ${item}${label ? ` labelled ${quoted(label)}` : ""}${to ? ` with ${to}` : ""}: ${quoted(text)}`;

const loreText = ({ slot, home, activation, injectInto, fleeting, text }: LoreSeed) =>
    `Start: ${home === "module" ? "module lore" : "lorebook"} entry ${slot}, ` +
    `${activation === "always" ? "always active" : `keyword ${quoted(activation.keyword)}`}` +
    `${injectInto ? `, injected into ${injectInto}` : ""}` +
    `${fleeting ? ", with @@activate_only_after 1" : ""}: ${quoted(text)}.`;
const pageText = ({ slot, title, kind, records }: PageSeed) =>
    `Start: ${kind} page ${slot} ${quoted(title)}, always in context, with ${records.map(recordText).join("; ")}.`;

function worldSteps({ world }: Sequence): string[] {
    const { policy } = world;
    const limits = Object.entries(policy).flatMap(([name, value]) =>
        typeof value === "number" ? [`${name} ${value}`] : [],
    );
    return [
        `Start: ${world.format === "claude" ? "Claude" : "OpenAI"} format, automatic cache refresh ` +
            `${world.warming ? "on" : "off"}, assumed cache lifetime ${world.assumedCacheMinutes} min, compaction ` +
            `limits: ${joined(limits) || "none"}, compaction after the cache expires ${policy.onCacheExpiry ? "on" : "off"}` +
            `${world.loreBudget === undefined ? "" : `, lore budget ${world.loreBudget} characters`}` +
            `${world.maxContext === undefined ? "" : `, context size ${world.maxContext} characters`}` +
            `${world.auxiliaryStays ? ", the auxiliary model always on connection A" : ""}.`,
        ...(world.layout === "shipped"
            ? ["Start: the `dynamic` card stands before the last message, where the app's Insert action puts it."]
            : []),
        ...world.lore.map(loreText),
        ...world.pages.map(pageText),
        ...Object.entries(world.vars).map(([name, value]) => `Start: chat variable ${name} is ${quoted(value)}.`),
        ...Object.entries(world.versionB ?? {}).map(
            ([slot, entry]) =>
                `Start: character version B ${entry ? `has ${quoted(entry.text)} as ${slot}` : `lacks ${slot}`}.`,
        ),
    ];
}

const REPLIES = {
    ok: "",
    unpunctuated: " The reply ends without punctuation, so the app continues it.",
    rejected: " The app rejects the first reply and asks again.",
    http500: " The provider answers HTTP 500 once.",
    toolCall: " The model calls a tool first.",
    uncached: " The provider reports no cache use.",
    cacheRead: " The provider reports a cache read and no write.",
    cacheWrite: " The provider reports a cache write and no read.",
} as const;

const WARM_ANSWERS = {
    refused: " The provider answers cache warm requests with HTTP 500.",
    unproductive: " The provider answers cache warm requests without a read from the cache.",
} as const;

function stepOf(action: Action, number: (index: number) => string): string {
    switch (action.type) {
        case "send": {
            const { keywords } = action;
            const holds = keywords.length
                ? `containing the keyword${keywords.length > 1 ? "s" : ""} of ${joined(keywords)}`
                : "without any keyword";
            const slow = action.takesMs ? ` The reply takes ${duration(action.takesMs)}.` : "";
            return `Send a message ${holds}.${REPLIES[action.reply]}${slow}`;
        }
        case "reroll":
            return "Reroll the last reply.";
        case "continue":
            return "Continue the last reply.";
        case "preview":
            return "Open the prompt preview.";
        case "ooc":
            return `${action.via === "answer" ? "Ask" : "Preview"} an OOC question about the chat up to the reply of ${number(action.anchor)}.`;
        case "advance":
            return `Wait ${duration(action.ms)}.${action.warm ? WARM_ANSWERS[action.warm] : ""}`;
        case "messageEdit":
            return `Edit the ${action.part === "reply" ? "reply" : "message (keep its keywords)"} of ${number(action.send)}.`;
        case "messageDelete":
            return `Delete the message of ${number(action.send)} and its reply.`;
        case "loreEdit":
            return `Lorebook: change the text of ${action.slot} to ${quoted(action.text)}${action.at ? " with @@depth 0" : ""}.`;
        case "loreRename":
            return `Lorebook: rename ${action.slot} to ${quoted(action.comment)}.`;
        case "loreDelete":
            return `Lorebook: delete ${action.slot}.`;
        case "loreRecreate":
            return `Lorebook: create ${action.slot} with the name and keyword of the deleted ${action.like}: ${quoted(action.text)}.`;
        case "loreTwin":
            return `Lorebook: create ${action.slot} with the name and keyword${action.sameId ? " and the id" : ""} of ${action.like}: ${quoted(action.text)}.`;
        case "loreOff":
            return `Chat lorebook: switch ${action.slot} off for this chat.`;
        case "loreOn":
            return `Chat lorebook: switch ${action.slot} back on for this chat.`;
        case "loreActivation":
            return action.to === "always"
                ? `Lorebook: make ${action.slot} always active.`
                : `Lorebook: give ${action.slot} its keyword back.`;
        case "moduleOff":
            return "Modules: disable the module.";
        case "moduleOn":
            return "Modules: enable the module again.";
        case "moduleRemove":
            return "Modules: delete the module.";
        case "versionSwitch":
            return `Character: switch to version ${action.to}.`;
        case "recordAdd":
            return `Memory: add to page ${action.page} the ${recordText(action.record)}.`;
        case "recordEdit":
            return `Memory: change the text of ${action.item} to ${quoted(action.text)}.`;
        case "recordDelete":
            return `Memory: delete ${action.item}.`;
        case "factHide":
            return `Memory: hide the fact ${action.item}.`;
        case "factShow":
            return `Memory: show the fact ${action.item} again.`;
        case "pageMode":
            return `Memory: set page ${action.page} to ${quoted(action.mode)}.`;
        case "pageRename":
            return `Memory: rename page ${action.page} to ${quoted(action.title)}.`;
        case "pageTrash":
            return `Memory: move page ${action.page} to the trash.`;
        case "pageRestore":
            return `Memory: restore page ${action.page} from the trash.`;
        case "memorySwitch":
            return `Chat: switch its memory ${action.on ? "on" : "off"}.`;
        case "chatTrash":
            return "Move the chat to the trash.";
        case "chatRestore":
            return "Restore the chat from the trash.";
        case "characterTrash":
            return "Move the character to the trash.";
        case "characterRestore":
            return "Restore the character from the trash.";
        case "setVar":
            return `Set the chat variable ${action.name} to ${quoted(action.value)}.`;
        case "connection":
            return `Switch the main model to connection ${action.to}.`;
        case "warming":
            return `Settings: switch automatic cache refresh ${action.on ? "on" : "off"}.`;
        case "credential":
            return action.op === "delete"
                ? "Delete the connection's credential."
                : `Replace the connection's credential with ${quoted(action.value)}.`;
        case "compact":
            return `Dynamic section: compact ${action.when === "now" ? "now" : "after the cache expires"}.`;
        case "restart":
            return "Restart the server.";
        case "writerDrop":
            return `Seeded state, not a user action: the memory writer removes ${action.item} from its page.`;
        case "dropUndo":
            return `Memory: undo the writer's removal of ${action.item} in the page's history.`;
        case "seedEvent":
            return `Seeded state, not a user action: event ${action.item} recorded from the reply of ${number(action.sourceAction)}: ${quoted(action.text)}.`;
    }
}

/** The start state, then one numbered sentence for each action. */
export function stepsOf(sequence: Sequence): string[] {
    const number = (index: number) => `step ${index + 1}`;
    return [
        ...worldSteps(sequence),
        ...sequence.actions.map((action, index) => `${index + 1}. ${stepOf(action, number)}`),
    ];
}

const shellQuoted = (text: string) => (/^[\w./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);
export const rerunCommand = (casePath: string) =>
    `DYNAMIC_CASE=${shellQuoted(casePath)} pnpm --silent test:agent --force --no-rerun ${SWEEP_FILE}`;

export function buildArtifact(
    failure: Failure,
    { seed, commit, file }: { seed: number; commit: string; file: string },
): FailureArtifact {
    const { signature, sequence, verdict, run, alsoSeen, shrink, reproduced } = failure;
    const { requests } = run.trace;
    const request = requests.find(({ seq }) => seq === verdict.seq) ?? null;
    const previous = request
        ? requests.findLast((one) => one.sent && one.seq < request.seq && one.connection === request.connection)
        : requests.findLast((one) => one.sent && one.action <= verdict.action);
    return {
        generatorVersion: GENERATOR_VERSION,
        commit,
        seed,
        signature,
        sequence,
        steps: stepsOf(sequence),
        verdict,
        request,
        previous: previous ?? null,
        alsoSeen,
        shrink,
        reproduced,
        rerun: rerunCommand(file),
    };
}

export function writeJson(file: string, value: unknown) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** A stored case: an artifact, or a bare sequence written by hand (seed -1). */
export function readCase(file: string): { seed: number; sequence: Sequence } {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    const sequence: Sequence = stored.sequence ?? stored;
    if (!Array.isArray(sequence.actions) || !sequence.world) throw new Error(`${file} holds no sequence`);
    return { seed: stored.seed ?? -1, sequence };
}

const shown = (value: unknown) => (typeof value === "string" ? value : (JSON.stringify(value) ?? "nothing"));

/** The failure as a test's error message. */
export function describeFailure({ signature, steps, verdict, reproduced, shrink, alsoSeen, rerun }: FailureArtifact) {
    const { check, rule, kind } = signature;
    return [
        `The ${check} check fails on a ${kind} request${verdict.item ? ` for ${verdict.item}` : ""}` +
            ` (step ${verdict.action + 1}).`,
        rule ? `Rule ${rule}: ${RULES[rule].rule}` : "No rule named.",
        `Expected: ${shown(verdict.expected)}`,
        `Observed: ${shown(verdict.observed)}`,
        ...steps,
        ...(reproduced ? [] : ["It did not fail again on a second run, so it was not shortened."]),
        `Shortened in ${shrink.runs} runs${shrink.capped ? ", stopped at the cap" : ""}.`,
        ...(alsoSeen.length
            ? [`Also seen: ${alsoSeen.map((one) => `${one.check}/${one.rule}/${one.kind}`).join(", ")}`]
            : []),
        `Again: ${rerun}`,
    ].join("\n");
}

/** The summary's file name says what ran, so no run writes over another kind's. */
export function summaryName(env: Record<string, string | undefined>): string {
    const { DYNAMIC_CASE, DYNAMIC_SEED, DYNAMIC_SEEDS, DYNAMIC_TIER } = env;
    const world = `${env.DYNAMIC_LAYOUT === "shipped" ? "-shipped" : ""}${env.DYNAMIC_MESSAGES === "1" ? "-messages" : ""}`;
    if (DYNAMIC_CASE) return `summary-case-${path.basename(DYNAMIC_CASE, ".json")}.json`;
    const seeds = DYNAMIC_SEED || DYNAMIC_SEEDS;
    return `summary-tier${DYNAMIC_TIER === "2" ? 2 : 1}${world}-${seeds ? `seeds-${seeds}` : "pinned"}.json`;
}

type Tally = Record<string, Record<string, number>>;

/** Totals over a sweep: how often each action applied, what the judge classed, which causes were used. */
export function createSummary() {
    const outcomes: Tally = {};
    const counts: Tally = {};
    const causeUse: Tally = {};
    const known: Record<string, number> = {};
    const failures: string[] = [];
    const open: Record<string, number> = {};
    const classed: ClassCounts = [];
    const applied = new Set<ActionType>();
    let sequences = 0;
    const add = (tally: Tally, row: string, column: string, by = 1) => {
        tally[row] ??= {};
        tally[row][column] = (tally[row][column] ?? 0) + by;
    };
    return {
        add({ run: { trace, judgement }, known: hits }: CaseResult) {
            sequences++;
            for (const { index, result } of trace.outcomes) {
                const { type } = trace.sequence.actions[index];
                add(outcomes, type, result);
                if (result === "applied") applied.add(type);
            }
            classed.push(...judgement.counts);
            for (const { type, ...classes } of judgement.counts) {
                for (const [name, by] of Object.entries(classes)) add(counts, type, name, by);
            }
            for (const { reason, offered, used } of judgement.causeUse) {
                add(causeUse, reason, "offered", offered);
                add(causeUse, reason, "used", used);
            }
            for (const { gap } of judgement.expectations.flatMap((one) => [...one.noRule, ...(one.notJudged ?? [])])) {
                open[gap] = (open[gap] ?? 0) + 1;
            }
            for (const name of hits) known[name] = (known[name] ?? 0) + 1;
        },
        fail(file: string) {
            failures.push(file);
        },
        result: () => ({
            generatorVersion: GENERATOR_VERSION,
            sequences,
            outcomes,
            counts,
            // Applied action types a rule decides that produced no MUST and no MUST NOT: none in a wide sweep.
            undecided: undecidedTypes(classed, applied),
            causeUse,
            // Cells no rule decides, by open question (`GAPS` in rules.ts).
            open,
            known,
            failures,
        }),
    };
}
