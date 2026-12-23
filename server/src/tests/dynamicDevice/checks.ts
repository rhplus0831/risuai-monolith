// The four checks of the test device, each with a decidable pass or fail on one request, and the counts that show
// whether the model decides anything. A defect is reported by one check, so a shrunk failure keeps one signature:
// - text that may not be sent is the scope check's, even where the section should have been composed anew for it
//   (`revoked`) or reads it as current;
// - an item that is missing altogether is the scope check's, not the meaning check's.

import type { RequestFacts } from "./model.ts";
import {
    extendsSection,
    holdsVersion,
    measureSection,
    type ModelVersion,
    readItems,
    type Registry,
    requestPieces,
} from "./reader.ts";
import type { RuleId } from "./rules.ts";
import type {
    ActionType,
    CheckName,
    CheckVerdict,
    Claim,
    ClassCounts,
    Expectation,
    ItemVersion,
    Judgement,
    RequestRecord,
    RequiredRequest,
    Trace,
} from "./types.ts";

export type Judged = {
    record: RequestRecord;
    expectation: Expectation;
    facts: RequestFacts;
    registry: Registry;
    trace: Trace;
};

type Finding = Partial<Pick<CheckVerdict, "rule" | "item" | "expected" | "observed" | "action">>;

/** One verdict per finding, or one passing verdict. */
function verdicts(check: CheckName, record: RequestRecord, findings: Finding[]): CheckVerdict[] {
    const base = { check, seq: record.seq, kind: record.kind, action: record.action };
    if (findings.length === 0) return [{ ...base, pass: true }];
    return findings.map((finding) => ({ ...base, ...finding, pass: false }));
}

const said = (version: ItemVersion) => `${version.item} v${version.version} (${version.marker})`;
const pointed = (record: RequestRecord, because: number) => (because >= 0 ? because : record.action);

export function checkScope({ record, expectation, registry }: Judged): CheckVerdict[] {
    const found = requestPieces(record);
    const findings: Finding[] = [];
    const holds = (claim: Claim, place?: Claim["place"]) =>
        holdsVersion(found, claim.version as ModelVersion, registry, place);
    const { request } = expectation;
    if (request.verdict === "forbidden") {
        findings.push({
            rule: request.rule,
            action: pointed(record, request.because ?? -1),
            expected: "no such request",
            observed: `a ${record.kind} request at ${record.at}`,
        });
    }
    for (const claim of expectation.mustNot) {
        if (!holds(claim)) continue;
        findings.push({
            rule: claim.rule,
            item: claim.version.item,
            action: pointed(record, claim.because),
            expected: `without ${said(claim.version)}`,
            observed: `${said(claim.version)} is in the request`,
        });
    }
    for (const claim of expectation.must) {
        const about = { rule: claim.rule, item: claim.version.item, action: pointed(record, claim.because) };
        if (!holds(claim, claim.place)) {
            findings.push({
                ...about,
                expected: `${said(claim.version)} in the ${claim.place ?? "request"}`,
                observed: holds(claim) ? "it stands elsewhere" : "it is missing",
            });
        } else if (claim.place === "front" && claim.version.owner === "lore" && holds(claim, "section")) {
            findings.push({
                ...about,
                rule: "L-02",
                expected: `${said(claim.version)} in front alone`,
                observed: "it stands in the section too",
            });
        }
    }
    for (const { text, times, rule } of expectation.requiredText) {
        const count = record.entries.reduce((sum, entry) => sum + entry.text.split(text).length - 1, 0);
        if (count !== times) findings.push({ rule, expected: { text, times }, observed: { times: count } });
    }
    return verdicts("scope", record, findings);
}

export function checkMeaning({ record, expectation, facts, registry }: Judged): CheckVerdict[] {
    const findings: Finding[] = facts.parsed.problems.map((problem) => ({
        expected: "a section in the written format",
        observed: problem,
    }));
    if (record.kind === "warm" || !record.section) return verdicts("meaning", record, findings);
    const found = requestPieces(record);
    const read = readItems(facts.parsed, registry);
    const forbidden = new Set<ItemVersion>(expectation.mustNot.map((claim) => claim.version));
    for (const { item, allow, rule } of expectation.reading) {
        const observed = (read.get(item) ?? []).filter(({ version }) => !forbidden.has(version));
        const about = { rule, item, expected: allow.map((one) => (one === "absent" ? one : said(one))) };
        // A version that has to be read and is nowhere in the request is missing, which the scope check says.
        const sent = allow.some((one) => one === "absent" || holdsVersion(found, one as ModelVersion, registry));
        if (!sent) continue;
        if (observed.length === 0) {
            if (!allow.includes("absent")) findings.push({ ...about, observed: "nothing under any name" });
        } else if (observed.length > 1 || !allow.includes(observed[0].version)) {
            findings.push({ ...about, observed: observed.map((one) => `[${one.name}] ${said(one.version)}`) });
        }
    }
    return verdicts("meaning", record, findings);
}

export function checkTokens({ record, expectation, facts, registry, trace }: Judged): CheckVerdict[] {
    const findings: Finding[] = [];
    const compare = (field: string, rule: RuleId, reported: number | undefined, ...counted: number[]) => {
        if (reported === undefined || counted.includes(reported)) return;
        findings.push({ rule, expected: { [field]: counted[0] }, observed: { [field]: reported } });
    };
    const { report } = record;
    if (report && record.section) {
        const own = measureSection(facts.parsed);
        compare("patches", "R-12", report.patches, own.patches);
        compare("itemChanges", "R-13", report.itemChanges, own.itemChanges);
        compare("baseTokens", "T-07", report.baseTokens, own.baseTokens);
        compare("patchTokens", "T-07", report.patchTokens, own.patchTokens);
        compare("staleTokens", "T-06", report.staleTokens, own.staleTokens, own.staleDistinctTokens);
        compare("loreTokens", "T-10", report.loreTokens, own.loreTokens);
        // What the section still reads as current for lore that is off now, without names.
        let off = 0;
        for (const [item, readings] of readItems(facts.parsed, registry)) {
            if (readings[0].version.owner !== "lore" || facts.active.has(item)) continue;
            for (const { body } of readings) off += body.length;
        }
        const undecided = expectation.noRule.some(
            ({ version, gap }) => version.owner === "lore" && /^G(5|18)$/.test(gap),
        );
        if (!undecided) compare("offLoreTokens", "T-06", report.offLoreTokens, off);
    }
    if (report?.before && facts.previousParsed) {
        const before = measureSection(facts.previousParsed);
        compare("before.patches", "R-12", report.before.patches, before.patches);
        compare("before.baseTokens", "T-07", report.before.baseTokens, before.baseTokens);
        compare("before.patchTokens", "T-07", report.before.patchTokens, before.patchTokens);
        compare(
            "before.staleTokens",
            "T-06",
            report.before.staleTokens,
            before.staleTokens,
            before.staleDistinctTokens,
        );
    }
    // The compaction preview describes the section the next send would continue; a compaction already made between
    // sends has figures of its own.
    const preview = record.preview;
    const committed = report && record.section ? facts.parsed : facts.previousParsed;
    const compacted = trace.sequence.actions.some(
        (action, index) => action.type === "compact" && index <= record.action,
    );
    if (preview?.held && preview.estimate && !preview.manual && !compacted && committed) {
        const own = measureSection(committed);
        const { sent } = preview.estimate;
        compare("preview.patches", "R-12", sent.patches, own.patches);
        compare("preview.baseTokens", "T-07", sent.baseTokens, own.baseTokens);
        compare("preview.patchTokens", "T-07", sent.patchTokens, own.patchTokens);
        compare("preview.staleTokens", "T-06", sent.staleTokens, own.staleTokens, own.staleDistinctTokens);
    }
    return verdicts("tokens", record, findings);
}

const REASON_RULES: Record<string, RuleId> = {
    initial: "R-01",
    unreproducible: "R-03",
    unnamed: "R-04",
    revoked: "R-05",
    promoted: "R-06",
    budget: "R-07",
    context: "R-08",
    prefixChanged: "R-09",
    compact: "R-10",
    expired: "R-15",
    patchCount: "R-12",
    itemChanges: "R-13",
    stalePercent: "R-14",
    patchTokens: "R-14",
};
/** The order a report names required rebuilds in (R-17). */
const REQUIRED_ORDER = ["revoked", "promoted", "budget", "context", "prefixChanged"];

export function checkCache({ record, expectation, facts, trace }: Judged): CheckVerdict[] {
    if (record.kind === "warm") return checkWarmBody(record, trace);
    // A question about a past span commits nothing and no rule says what it has to share with the chat.
    if (!["send", "reroll", "continue", "autoContinue", "toolFollowUp", "retry", "preview"].includes(record.kind)) {
        return verdicts("cache", record, []);
    }
    const findings: Finding[] = [];
    const { causes } = expectation;
    const { report } = record;
    const reason = report?.reason;
    const offered = causes.map((cause) => `${cause.reason} (${cause.force}, action ${cause.because})`);
    const composed = report?.action === "compose" || report?.action === "rebuild";
    if (facts.newBase && record.section) {
        if (causes.length === 0 && !facts.emptied) {
            findings.push({
                rule: reason && REASON_RULES[reason],
                expected: "the previous section, byte for byte, with at most one more update",
                observed: `a new base${reason ? ` (${reason})` : ""}`,
            });
        } else if (report && !composed) {
            findings.push({ expected: "compose or rebuild", observed: report.action });
        }
    }
    if (reason && causes.length > 0 && !facts.emptied) {
        const required = causes.filter((cause) => cause.force === "mandatory" && REQUIRED_ORDER.includes(cause.reason));
        const first = REQUIRED_ORDER.find((name) => required.some((cause) => cause.reason === name));
        const late =
            first !== undefined &&
            (REQUIRED_ORDER.indexOf(reason) > REQUIRED_ORDER.indexOf(first) ||
                (reason === "compact" && first !== "prefixChanged"));
        if (!causes.some((cause) => cause.reason === reason)) {
            findings.push({ rule: REASON_RULES[reason], expected: offered, observed: reason });
        } else if (late) findings.push({ rule: "R-17", expected: first, observed: reason });
    } else if (reason && !facts.newBase && causes.length === 0) {
        findings.push({ rule: REASON_RULES[reason], expected: "no rebuild", observed: reason });
    }
    if (!facts.newBase && record.section) {
        const due = causes.find((cause) => cause.force === "mandatory" && cause.reason !== "revoked");
        if (due) {
            findings.push({
                rule: due.rule,
                action: pointed(record, due.because),
                expected: `a new base (${due.reason})`,
                observed: "the previous section continued",
            });
        }
        const more = facts.parsed.updates.length - facts.previousParsed!.updates.length;
        const expected = more > 0 ? "append" : "reuse";
        if (more > 1) findings.push({ expected: "at most one more update", observed: `${more} more` });
        else if (report && report.action !== expected && !(more === 0 && composed && causes.length > 0)) {
            findings.push({ expected, observed: report.action });
        }
    }
    return verdicts("cache", record, findings);
}

/** What a warm request may end with in place of the messages it cut away. It carries no item. */
const WARM_CLOSING = "Continue.";

/** A warm body is a request sent before, cut after its last cache marker (Q-17). */
function checkWarmBody(record: RequestRecord, trace: Trace): CheckVerdict[] {
    const last = record.entries.at(-1);
    const closed = last?.role === "user" && last.text === WARM_CLOSING;
    const kept = closed ? record.entries.slice(0, -1) : record.entries;
    const known = trace.requests.some(
        (other) =>
            other.seq < record.seq &&
            other.sent &&
            other.kind !== "warm" &&
            extendsSection(kept, other.entries),
    );
    return verdicts(
        "cache",
        record,
        known ? [] : [{ rule: "Q-17", expected: "the start of a request sent before", observed: "another prompt" }],
    );
}

/** A request that has to exist: one of the kind, inside the time, after the last sent request of the action. */
export function checkRequired(required: RequiredRequest, trace: Trace): CheckVerdict {
    const from = trace.requests
        .filter((record) => record.action === required.afterAction && record.sent && record.kind !== required.kind)
        .at(-1);
    const came =
        from &&
        trace.requests.find(
            (record) =>
                record.kind === required.kind && record.seq > from.seq && record.at <= from.at + required.withinMs,
        );
    return {
        check: "scope",
        pass: Boolean(came),
        seq: came?.seq ?? null,
        kind: required.kind,
        action: required.afterAction,
        rule: required.rule,
        expected: `a ${required.kind} request within ${required.withinMs} ms`,
        observed: came ? `at ${came.at - from!.at} ms` : "none",
    };
}

/** Outside the section, the request composed anew is the accumulated one (contract, decision 6). */
export function checkFreshPair(trace: Trace): CheckVerdict[] {
    const pair = trace.freshPair;
    if (!pair) return [];
    const [a, f] = [pair.accumulated, pair.fresh].map((seq) => trace.requests.find((record) => record.seq === seq));
    if (!a || !f) throw new Error(`the fresh pair names requests the trace does not hold: ${JSON.stringify(pair)}`);
    const outside = (record: RequestRecord) =>
        record.entries.filter(
            (_entry, index) => !record.section || index < record.section.from || index >= record.section.to,
        );
    const [left, right] = [outside(a), outside(f)];
    const at = Array.from({ length: Math.max(left.length, right.length) }, (_, index) => index).find(
        (index) => left[index]?.text !== right[index]?.text || left[index]?.role !== right[index]?.role,
    );
    return verdicts(
        "meaning",
        f,
        at === undefined ? [] : [{ expected: left[at] ?? null, observed: right[at] ?? null }],
    );
}

// ---------------------------------------------------------------------------------------------------------------
// Counts

/**
 * How many claims of each class each kind of action produced. A mandatory cause and a required request count as a
 * MUST and a forbidden request as a MUST NOT: that is all an action such as `warming` can decide.
 */
export function countClaims(trace: Trace, expectations: Expectation[], required: RequiredRequest[]): ClassCounts {
    const counts = new Map<ActionType | "world", ClassCounts[number]>();
    const add = (because: number, field: "must" | "may" | "mustNot" | "noRule") => {
        const type = trace.sequence.actions[because]?.type ?? "world";
        const row = counts.get(type) ?? { type, must: 0, may: 0, mustNot: 0, noRule: 0 };
        row[field] += 1;
        counts.set(type, row);
    };
    for (const expectation of expectations) {
        for (const claim of expectation.must) add(claim.because, "must");
        for (const claim of expectation.may) add(claim.because, "may");
        for (const claim of expectation.mustNot) add(claim.because, "mustNot");
        for (const cell of expectation.noRule) add(cell.because, "noRule");
        for (const cause of expectation.causes) add(cause.because, cause.force === "mandatory" ? "must" : "may");
        if (expectation.request.verdict === "forbidden") add(expectation.request.because ?? -1, "mustNot");
    }
    for (const one of required) add(one.afterAction, "must");
    return [...counts.values()];
}

/**
 * For each action type, a rule that decides something once the action was applied and a request followed; null where
 * the sheet has none, so the type may stay undecided.
 */
export const DECIDING_RULES: Record<ActionType, RuleId | null> = {
    send: "L-24",
    reroll: "L-24",
    continue: null,
    preview: null,
    ooc: "Q-04",
    advance: "R-15",
    loreEdit: "L-07",
    loreRename: "L-10",
    loreDelete: "L-11",
    loreRecreate: "L-24",
    loreTwin: "L-17",
    loreOff: "L-12",
    loreOn: "L-24",
    moduleOff: "L-14",
    moduleOn: "L-24",
    moduleRemove: "L-14",
    versionSwitch: "L-15",
    recordAdd: "M-04",
    recordEdit: "M-03",
    recordDelete: "M-09",
    factHide: "M-06",
    factShow: "M-07",
    pageMode: "M-13",
    pageRename: "M-15",
    pageTrash: "M-14",
    pageRestore: "M-07",
    chatTrash: "Q-18",
    chatRestore: null,
    characterTrash: "Q-18",
    characterRestore: null,
    setVar: "L-07",
    connection: "R-01",
    warming: "Q-20",
    credential: "Q-20",
    compact: "R-10",
    restart: "R-01",
    seedEvent: "Q-05",
};

/** The counts rule of R2, over one or many judged traces: action types a rule decides that never got a verdict. */
export function undecidedTypes(counts: ClassCounts, exercised: Iterable<ActionType>): ActionType[] {
    return [...new Set(exercised)].filter((type) => {
        const rows = counts.filter((row) => row.type === type);
        return DECIDING_RULES[type] !== null && rows.every((row) => row.must + row.mustNot === 0);
    });
}

export function countCauses(trace: Trace, expectations: Expectation[]): Judgement["causeUse"] {
    const use = new Map<string, Judgement["causeUse"][number]>();
    const row = (reason: Judgement["causeUse"][number]["reason"]) => {
        const known = use.get(reason) ?? { reason, offered: 0, used: 0 };
        use.set(reason, known);
        return known;
    };
    for (const expectation of expectations) for (const cause of expectation.causes) row(cause.reason).offered += 1;
    for (const record of trace.requests) if (record.report?.reason) row(record.report.reason).used += 1;
    return [...use.values()];
}
