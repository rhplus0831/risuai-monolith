// The four checks of the test device, each with a decidable pass or fail on one request, and the counts that show
// whether the model decides anything. A defect is reported by one check, so a shrunk failure keeps one signature:
// - text that may not be sent is the scope check's, even where the section should have been composed anew for it
//   (`revoked`) or reads it as current;
// - an item that is missing altogether is the scope check's, not the meaning check's.

import type { Refusal, RequestFacts } from "./model.ts";
import {
    CURRENT_POINT,
    extendsSection,
    holdsVersion,
    isMarked,
    markedEntries,
    marksToolResult,
    measureSection,
    type ModelVersion,
    readItems,
    type Registry,
    requestPieces,
    versionOf,
    warmedEntries,
} from "./reader.ts";
import type { RuleId } from "./rules.ts";
import type {
    ActionType,
    CheckName,
    CheckVerdict,
    Claim,
    ClassCounts,
    Entry,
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

/** What the Claude format puts before a chat that begins with a reply. A preview shows the prompt without it. */
const OPENING = "Start";
/** The chat's messages before the section, as one text. */
const chatInFront = ({ entries, section }: RequestRecord) =>
    entries
        .slice(0, section?.from)
        .filter(({ role, text }) => role !== "system" && text !== OPENING)
        .map(({ role, text }) => `${role}: ${text}`)
        .join("\n");

const PLACES = ["front", "section", "chat"] as const;

export function checkScope({ record, expectation, facts, registry }: Judged): CheckVerdict[] {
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
        } else if (record.section && claim.place && PLACES.some((one) => one !== claim.place && holds(claim, one))) {
            // The format sheet gives every item one place.
            const other = claim.place !== "section" ? "in the section" : "outside it";
            findings.push({
                ...about,
                expected: `${said(claim.version)} in the ${claim.place} alone`,
                observed: `it stands ${other} too`,
            });
        }
    }
    // What may stay stays where it was sent: in the section, not in a card that is written anew for each request.
    for (const claim of expectation.may) {
        if (claim.place !== "section" || !record.section || !holds(claim, "front")) continue;
        findings.push({
            rule: claim.rule,
            item: claim.version.item,
            action: pointed(record, claim.because),
            expected: `${said(claim.version)} in the section or nowhere`,
            observed: "it stands in front",
        });
    }
    for (const { text, times, rule, place } of expectation.requiredText) {
        const { from, to } = record.section ?? { from: record.entries.length, to: record.entries.length };
        const count = (entries: Entry[]) => entries.reduce((sum, entry) => sum + entry.text.split(text).length - 1, 0);
        const all = count(record.entries);
        const parts = {
            front: record.entries.slice(0, from),
            section: record.entries.slice(from, to),
            behind: record.entries.slice(to),
            end: record.entries.slice(-1),
        };
        const there = place ? count(parts[place]) : all;
        if (all !== times || there !== times) {
            findings.push({
                rule,
                expected: { text, times, ...(place && { place }) },
                observed: { times: all, there },
            });
        }
    }
    if (expectation.currentPoint) findings.push(...checkCurrentPoint(record, expectation.currentPoint));
    if (facts.chatStays !== null && facts.previous && record.section) {
        // The messages themselves, replies included: what decides R-09 is compared with what was sent.
        const [before, now] = [facts.previous, record].map(chatInFront);
        if ((before === now) !== facts.chatStays) {
            const expected = `${facts.chatStays ? "the same" : "other"} messages in front of the card`;
            findings.push({ rule: "R-08", expected, observed: { before, now } });
        }
    }
    return verdicts("scope", record, findings);
}

/** The line with the current turn: once, right behind the section, and none left from an earlier turn (M-28). */
function checkCurrentPoint(
    { entries, section }: RequestRecord,
    { times, turn, rule }: NonNullable<Expectation["currentPoint"]>,
): Finding[] {
    const lines = entries.flatMap(({ text }, index) => (text.startsWith(CURRENT_POINT) ? [{ index, text }] : []));
    const right =
        lines.length === times &&
        lines.every(
            ({ index, text }) =>
                (!section || index === section.to) &&
                (turn === undefined || new RegExp(`\\bTurn ${turn}\\b`).test(text)),
        );
    if (right) return [];
    const expected =
        times === 0 ? "no line with the current turn" : `turn ${turn ?? "of the chat"} once, behind the section`;
    return [{ rule, expected, observed: lines.map(({ index, text }) => `entry ${index}: ${text}`) }];
}

/**
 * Whose text stands under which `[name]`: every text is an item's, under a name the format sheet gives that item. A
 * name belongs to one item, and an item keeps its name, until a new base (L-17).
 */
function checkNames({ expectation, facts, registry }: Judged): Finding[] {
    const findings: Finding[] = [];
    const forbidden = new Set<ItemVersion>(expectation.mustNot.map((claim) => claim.version));
    const owners = new Map<string, string>();
    const names = new Map<string, string>();
    for (const { name, body } of [...facts.parsed.base, ...facts.parsed.updates.flatMap(({ blocks }) => blocks)]) {
        if (body === null) continue;
        const version = versionOf(body, registry);
        if (!version) {
            findings.push({ expected: "the text of an item of this chat", observed: `[${name}] ${body}` });
            continue;
        }
        const { item } = version;
        // Text that may not be sent is the scope check's, under whatever name.
        if (forbidden.has(version)) continue;
        const form = facts.names.get(item);
        if (form && !form.test(name)) {
            const rule = version.owner === "lore" ? "L-10" : "M-15";
            findings.push({ rule, item, expected: `a name like ${form.source}`, observed: `[${name}]` });
        }
        const owner = owners.get(name) ?? item;
        const known = names.get(item) ?? name;
        if (owner !== item) {
            findings.push({ rule: "L-17", item, expected: `[${name}] for ${owner} alone`, observed: said(version) });
        } else if (known !== name) {
            findings.push({ rule: "L-17", item, expected: `[${known}], as before`, observed: `[${name}]` });
        }
        owners.set(name, owner);
        names.set(item, known);
    }
    return findings;
}

export function checkMeaning(judged: Judged): CheckVerdict[] {
    const { record, expectation, facts, registry } = judged;
    const findings: Finding[] = facts.parsed.problems.map((problem) => ({
        expected: "a section in the written format",
        observed: problem,
    }));
    if (record.kind === "warm" || !record.section) return verdicts("meaning", record, findings);
    findings.push(...checkNames(judged));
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

/** A message may cost a little more than its text (T-09); no text of the device is this short. */
const PER_MESSAGE = 8;

/**
 * What the context meter shows for the section: lore's own blocks to the lorebook, everything else of it and the
 * current point to memory (T-08, T-10).
 */
function checkMeter({ meter, entries, section }: RequestRecord, own: { loreTokens: number }): Finding[] {
    if (!meter || !section) return [];
    const slack = PER_MESSAGE * (section.to - section.from + 1);
    const sum = (list: Entry[]) => list.reduce((total, { text }) => total + text.length, 0);
    const point = entries.slice(section.to, section.to + 1).filter(({ text }) => text.startsWith(CURRENT_POINT));
    const counted = {
        lore: own.loreTokens,
        memory: sum(entries.slice(section.from, section.to)) - own.loreTokens + sum(point),
    };
    const near = (value: number, text: number) => value >= text && value <= text + (text > 0 ? slack : 0);
    if (near(meter.lore, counted.lore) && (meter.memory === null || near(meter.memory, counted.memory))) return [];
    return [{ rule: near(meter.lore, counted.lore) ? "T-08" : "T-10", expected: counted, observed: meter }];
}

export function checkTokens({ record, expectation, facts, registry, trace }: Judged): CheckVerdict[] {
    const findings: Finding[] = [];
    const compare = (field: string, rule: RuleId, reported: number | undefined, ...counted: number[]) => {
        if (reported === undefined || counted.includes(reported)) return;
        findings.push({ rule, expected: { [field]: counted[0] }, observed: { [field]: reported } });
    };
    const { report } = record;
    // The format sheet lets a report be absent only where there is no section. Without this the other figures would
    // go unread, so it is a verdict about the product: the driver reads the reply by the id the job gave it.
    if (facts.reported && record.section && !report) {
        findings.push({ expected: "a context report with the stored reply", observed: "a section and no report" });
    }
    if (record.laterReport && JSON.stringify(record.laterReport) !== JSON.stringify(report)) {
        findings.push({ rule: "T-11", expected: report, observed: record.laterReport });
    }
    if (report && record.section) {
        const own = measureSection(facts.parsed);
        compare("patches", "R-12", report.patches, own.patches);
        compare("itemChanges", "R-13", report.itemChanges, own.itemChanges);
        compare("baseTokens", "T-07", report.baseTokens, own.baseTokens);
        compare("patchTokens", "T-07", report.patchTokens, own.patchTokens);
        compare("staleTokens", "T-06", report.staleTokens, own.staleTokens, own.staleDistinctTokens);
        compare("loreTokens", "T-10", report.loreTokens, own.loreTokens);
        findings.push(...checkMeter(record, own));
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
    if (report) findings.push(...checkPolicy(record, expectation, facts, trace));
    // The compaction preview describes the section the next send would continue; a compaction already made between
    // sends has figures of its own. A send that left no section stored none (R-01), so there is nothing to describe.
    const preview = facts.reported ? record.preview : undefined;
    const committed = record.section ? facts.parsed : null;
    if (preview?.held && !committed) {
        findings.push({
            rule: "R-01",
            expected: "no held section after a send without one",
            observed: preview.estimate,
        });
    }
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

/**
 * The rest of the report, field by field as `shared/contextReport.ts` describes it (the format sheet refers to it):
 * the policy and the lifetime the send went by, when its request started, which limits it reached, which of a
 * person's compactions it carried out, and whose items changed most.
 */
function checkPolicy(record: RequestRecord, expectation: Expectation, facts: RequestFacts, trace: Trace): Finding[] {
    const findings: Finding[] = [];
    const report = record.report!;
    const { world } = trace.sequence;
    const compare = (field: string, rule: RuleId, observed: unknown, expected: unknown) => {
        if (JSON.stringify(observed) === JSON.stringify(expected)) return;
        findings.push({ rule, expected: { [field]: expected }, observed: { [field]: observed ?? null } });
    };
    if (report.policy) {
        const { patchCount, itemChanges, stalePercent, patchTokens, onCacheExpiry } = report.policy;
        const observed = { patchCount, itemChanges, stalePercent, patchTokens, onCacheExpiry };
        const { policy } = world;
        compare("policy", "R-16", observed, {
            patchCount: policy.patchCount,
            itemChanges: policy.itemChanges,
            stalePercent: policy.stalePercent,
            patchTokens: policy.patchTokens,
            onCacheExpiry: policy.onCacheExpiry,
        });
    }
    if (report.cacheTtlMs !== undefined) {
        compare("cacheTtlMs", "R-15", report.cacheTtlMs, world.assumedCacheMinutes * 60_000);
    }
    // After a retry or a tool call the sheet does not say which request of the send counts (R-15).
    if (record.sent && report.sentAt !== undefined && report.sentAt !== facts.repeats?.at) {
        compare("sentAt", "R-15", report.sentAt, record.at);
    }
    const { reason, reached = [] } = report;
    for (const one of reached) {
        // The reason itself is the cache check's.
        if (one === reason || expectation.causes.some((cause) => cause.reason === one)) continue;
        findings.push({ rule: REASON_RULES[one], expected: `${one} not reached`, observed: { reached } });
    }
    if (reason && LIMIT_REASONS.has(reason) && !(reached as readonly string[]).includes(reason)) {
        findings.push({ rule: REASON_RULES[reason], expected: { reached: [reason] }, observed: { reached } });
    }
    if (reason === "compact" && facts.asked) compare("requested", "R-10", report.requested, facts.asked);
    if (record.section && report.changedMost) {
        const { itemChanges, changedMost, broughtBy } = measureSection(facts.parsed);
        // Items of one block appear at once, and their order within it is not stated: only the block is compared.
        const placed = (items: readonly { owner: "lore" | "memory"; item: number }[]) =>
            items.map(({ owner, item }) => `${owner} of block ${broughtBy[owner][item - 1]}`).sort();
        if (report.itemChanges === itemChanges) {
            compare("changedMost", "R-13", placed(report.changedMost), placed(changedMost));
        }
    }
    return findings;
}

const LIMIT_REASONS = new Set(["expired", "patchCount", "itemChanges", "stalePercent", "patchTokens"]);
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

/** Marks a schedule that a send on another connection came between: the known defect is told apart by it. */
export const ACROSS = ", after a send on another connection";

/**
 * A new base that says what the section already said is the same bytes. For changed text in front and for the
 * cache's end the sheet has it skipped then (R-09, R-15), and a limit is reached only by a section with updates
 * (R-12 to R-14), whose new base differs. For a first base, one that could not be rendered and a compaction a person
 * asked for it says nothing of the kind.
 */
const sameBase = ({ parsed }: RequestFacts, reason: string | undefined) =>
    parsed.updates.length === 0 && reason !== undefined && ["initial", "unreproducible", "compact"].includes(reason);

/** Causes whose missing rebuild leaves text where it may not stand, which the scope check says. */
const OF_SCOPE = new Set(["revoked", "promoted"]);

export function checkCache({ record, expectation, facts, registry, trace }: Judged): CheckVerdict[] {
    if (record.kind === "warm") return checkWarmBody(record, facts.registered);
    // A question about a past span commits nothing and no rule says what it has to share with the chat.
    if (!["send", "reroll", "continue", "autoContinue", "toolFollowUp", "retry", "preview"].includes(record.kind)) {
        return verdicts("cache", record, []);
    }
    const findings: Finding[] = [];
    const { causes } = expectation;
    const { report } = record;
    const reason = report?.reason;
    const offered = causes.map((cause) => `${cause.reason} (${cause.force}, action ${cause.because})`);
    const cause = causes.find(({ force }) => force === "mandatory") ?? causes[0];
    const composed = report?.action === "compose" || report?.action === "rebuild";
    if (facts.newBase && record.section) {
        if (causes.length === 0) {
            findings.push({
                rule: reason && REASON_RULES[reason],
                expected: "the previous section, byte for byte, with at most one more update",
                observed: `a new base${reason ? ` (${reason})` : ""}`,
            });
        } else if (report && !composed) {
            findings.push({
                rule: cause.rule,
                expected: `compose or rebuild (${cause.reason})`,
                observed: report.action,
            });
        } else if (report && !reason) {
            findings.push({ rule: cause.rule, expected: offered, observed: `${report.action} without a reason` });
        }
        // A new base is what is active alone. Only one composed when a person asked can have got an update since.
        const { updates } = facts.parsed;
        if (causes.length > 0 && updates.length > 0 && !causes.some(({ reason: one }) => one === "compact")) {
            findings.push({
                rule: updates[0].blocks[0]?.owner === "memory" ? "M-01" : "L-24",
                expected: "a new base without updates",
                observed: `${updates.length} updates`,
            });
        }
    }
    // Nothing is left of a section only when something took it away: a keyword that stopped matching does not.
    if (facts.previous && !record.section && causes.length === 0) {
        findings.push({ rule: "L-05", expected: "the previous section", observed: "no section" });
    }
    if (reason && causes.length > 0) {
        const required = causes.filter((cause) => cause.force === "mandatory" && REQUIRED_ORDER.includes(cause.reason));
        const first = REQUIRED_ORDER.find((name) => required.some((cause) => cause.reason === name));
        const late =
            first !== undefined &&
            (REQUIRED_ORDER.indexOf(reason) > REQUIRED_ORDER.indexOf(first) ||
                (reason === "compact" &&
                    required.some(({ reason: one, nameOpen }) => one !== "prefixChanged" && !nameOpen)));
        // The sheet names three reasons that take the name over a person's compaction (R-10); a section that is lost
        // or cannot be rendered comes before all of them. For one put off until the cache's end it does not say
        // whether changed text in front takes the name too, so only a compaction asked for now is judged.
        const asked = causes.some(({ reason: one, force, because }) => {
            const action = trace.sequence.actions[because];
            return one === "compact" && force === "mandatory" && action?.type === "compact" && action.when === "now";
        });
        const over = ["initial", "unreproducible", "compact", "revoked", "promoted", "budget"].includes(reason);
        if (!causes.some((cause) => cause.reason === reason)) {
            findings.push({ rule: REASON_RULES[reason], expected: offered, observed: reason });
        } else if (late) {
            const { because } = required.find((cause) => cause.reason === first)!;
            findings.push({ rule: "R-17", action: pointed(record, because), expected: first, observed: reason });
        } else if (asked && !over) findings.push({ rule: "R-10", expected: "compact", observed: reason });
    } else if (reason && !facts.newBase && causes.length === 0) {
        findings.push({ rule: REASON_RULES[reason], expected: "no rebuild", observed: reason });
    }
    if (!facts.newBase && record.section) {
        const due = causes.find((cause) => cause.force === "mandatory" && !OF_SCOPE.has(cause.reason));
        if (due) {
            findings.push({
                rule: due.rule,
                action: pointed(record, due.because),
                expected: `a new base (${due.reason}${due.across ? ACROSS : ""})`,
                observed: "the previous section continued",
            });
        }
        const more = facts.parsed.updates.length - facts.previousParsed!.updates.length;
        if (more === 1) findings.push(...checkUpdate(expectation, facts, registry));
        const expected = more > 0 ? "append" : "reuse";
        if (more > 1) findings.push({ expected: "at most one more update", observed: `${more} more` });
        else if (report && report.action !== expected && !(more === 0 && composed && sameBase(facts, reason))) {
            findings.push({
                rule: reason && REASON_RULES[reason],
                expected,
                observed: `${report.action}${reason ? ` (${reason})` : ""}`,
            });
        }
    }
    if (facts.repeats) {
        // A retry starts from the same prompt (Q-11), a tool follow-up adds to it (Q-09).
        const first = facts.repeats.entries;
        const same = extendsSection(first, record.entries);
        const added = record.entries.length - first.length;
        if (!same || (record.kind === "retry" && added > 0)) {
            findings.push({
                rule: record.kind === "retry" ? "Q-11" : "Q-09",
                expected: `the prompt of request ${facts.repeats.seq}${record.kind === "retry" ? "" : " with more after it"}`,
                observed: same ? `${added} more entries` : "another prompt",
            });
        }
        // "Only the cache marker moves": a request that had one carries it on the newest tool result (Q-09).
        if (record.kind === "toolFollowUp" && isMarked(facts.repeats) && marksToolResult(record) === false) {
            findings.push({
                rule: "Q-09",
                expected: "the cache marker on the newest tool result",
                observed: "no marker there",
            });
        }
    }
    return verdicts("cache", record, findings);
}

/**
 * The newest update names only what changed. An entry whose keyword stopped keeps its item as sent (L-05), and so
 * does an unchanged memory (M-02): sending either again costs tokens and says nothing. A needless `Removed:` changes
 * what is read, which the meaning check says.
 */
function checkUpdate(expectation: Expectation, facts: RequestFacts, registry: Registry): Finding[] {
    const { blocks, number } = facts.parsed.updates.at(-1)!;
    if (blocks.length === 0)
        return [{ rule: "L-05", expected: "an update that names an item", observed: "an empty one" }];
    const forbidden = new Set<ItemVersion>(expectation.mustNot.map((claim) => claim.version));
    return blocks.flatMap(({ name, body }): Finding[] => {
        const version = body === null ? undefined : versionOf(body, registry);
        if (!version || forbidden.has(version) || facts.due.has(version.item) || facts.open.has(version.item))
            return [];
        return [
            {
                rule: version.owner === "lore" ? "L-05" : "M-02",
                item: version.item,
                expected: `nothing about ${version.item}`,
                observed: `[${name}] in update ${number}`,
            },
        ];
    });
}

/** A warm body is the registered request, cut after its last cache marker, and asks for ten tokens (Q-17). */
function checkWarmBody(record: RequestRecord, registered: RequestRecord | null): CheckVerdict[] {
    // Without a registration no warm request may be there at all, which the scope check says.
    if (!registered) return verdicts("cache", record, []);
    const kept = warmedEntries(record);
    const findings: Finding[] = [];
    const wrong = (expected: string, observed: unknown) => findings.push({ rule: "Q-17", expected, observed });
    const marked = markedEntries(registered);
    if (record.url !== registered.url || !extendsSection(kept, registered.entries)) {
        wrong(`the start of the registered request ${registered.seq}`, "another prompt");
    } else if (marked !== null && kept.length !== marked) {
        wrong(`${marked} entries, up to the last cache marker`, `${kept.length} entries`);
    }
    const [asked, now] = [registered, record].map(({ body }) => (body as { max_tokens?: unknown }).max_tokens);
    if ((asked ?? now) !== undefined && now !== 10) wrong("max_tokens 10", now);
    return verdicts("cache", record, findings);
}

/** A request that has to exist: so many of the kind, inside the time, after the last sent request of the action. */
export function checkRequired(required: RequiredRequest, trace: Trace): CheckVerdict {
    const from = trace.requests
        .filter((record) => record.action === required.afterAction && record.sent && record.kind !== required.kind)
        .at(-1);
    const count = required.count ?? 1;
    const came =
        from &&
        trace.requests.filter(
            (record) =>
                record.kind === required.kind && record.seq > from.seq && record.at <= from.at + required.withinMs,
        )[count - 1];
    return {
        check: "scope",
        pass: Boolean(came),
        seq: came?.seq ?? null,
        kind: required.kind,
        action: required.afterAction,
        rule: required.rule,
        expected: `${count === 1 ? "a" : `${count}`} ${required.kind} request${count === 1 ? "" : "s"} within ${required.withinMs} ms`,
        observed: came ? `at ${came.at - from!.at} ms` : count === 1 ? "none" : "fewer",
    };
}

/** Actions the app refused although no rule lets it. */
export const checkRefusals = (refusals: Refusal[]): CheckVerdict[] =>
    refusals.map((refusal) => ({ check: "cache", pass: false, seq: null, kind: "action", ...refusal }));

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
export function countClaims(
    trace: Trace,
    expectations: Expectation[],
    required: RequiredRequest[],
    silences: number[] = [],
): ClassCounts {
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
    // A request that rightly did not come after a wait: the action that forbids it decided that.
    for (const because of silences) add(because, "mustNot");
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
    messageEdit: "R-09",
    messageDelete: "R-09",
    loreEdit: "L-07",
    loreRename: "L-10",
    loreDelete: "L-11",
    loreRecreate: "L-24",
    loreTwin: "L-17",
    loreOff: "L-12",
    loreOn: "L-24",
    loreActivation: "L-20",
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
    memorySwitch: "M-29",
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
    writerDrop: "M-10",
    dropUndo: "M-04",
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
