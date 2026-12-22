import { language } from "src/lang";
import type {
    ContextDynamicItemRef,
    ContextDynamicSection,
    DynamicSlotFigures,
} from "../../../shared/contextReport.ts";
import {
    DYNAMIC_COMPACTION_LIMITS,
    type DynamicCompactionLimit,
    type DynamicCompactionPolicy,
} from "../../../shared/dynamicCompaction.ts";

/**
 * The rows `DynamicSectionDetails.svelte` shows for one send's `dynamic` card, in the context meter and in the
 * prompt inspector alike, from `dynamicSlotFigures` of that send's own report. Nothing here reads a current
 * setting: a stored report shows the policy, lifetime and time its send had.
 *
 * Three things are kept apart: a limit that was off (`noLimit`), a figure the report does not hold because it
 * is older than that figure (`notRecorded`), and one it holds as unknown (`unknown`). None of them shows as 0.
 * The estimated cache expiry is labelled an estimate, since no provider reports it.
 */

export type DynamicSectionRowKey =
    "total" | "owners" | "action" | "compaction" | "base" | "split" | DynamicCompactionLimit | "offLore" | "expiry";

export type DynamicSectionRow = {
    key: DynamicSectionRowKey;
    label: string;
    value: string;
    /** What the row means, for its tooltip. */
    help?: string;
    /** A limit the send reached, or a compaction. */
    reached?: boolean;
};

const fmt = (n: number) => n.toLocaleString();

/** The items, each by its owner and place, since a report keeps no item's name. */
function itemNames(items: readonly ContextDynamicItemRef[]): string {
    const s = language.dynamicSectionReport;
    return items.map(({ owner, item }) => s.itemRef(s.owners[owner], item)).join(", ");
}

/** What the send did with the section, with the reason a new snapshot was made. */
function actionText(section: ContextDynamicSection): string {
    const s = language.dynamicSectionReport;
    switch (section.action) {
        case "compose":
            return s.composed(s.reasons[section.reason ?? "initial"]);
        case "reuse":
            return s.reused;
        case "append":
            return s.appended(section.patches);
        case "rebuild": {
            const reasons = section.reached?.length ? section.reached : [section.reason ?? "compact"];
            if (section.reason === "compact") {
                return section.requested === "expiry" ? s.compactedAtExpiry : s.compactedManual;
            }
            return s.compactedAutomatic(reasons.map((reason) => s.reasons[reason]).join(", "));
        }
    }
}

/** `value` against the policy's `limit`: the limit, off, or not recorded in an older report. */
function againstLimit(value: string, policy: DynamicCompactionPolicy | undefined, limit: DynamicCompactionLimit) {
    const s = language.dynamicSectionReport;
    if (!policy) return s.limitNotRecorded(value);
    const set = policy[limit];
    return set === null ? s.noLimit(value) : s.ofLimit(value, limit === "stalePercent" ? `${set}%` : fmt(set));
}

/** The section's outdated text as a whole percent of its tokens, rounded down so it reaches a limit only when the policy did. */
export function stalePercentOf(section: Pick<ContextDynamicSection, "baseTokens" | "patchTokens" | "staleTokens">) {
    const total = section.baseTokens + section.patchTokens;
    return total > 0 ? Math.floor((section.staleTokens * 100) / total) : 0;
}

function limitRows(section: ContextDynamicSection): DynamicSectionRow[] {
    const s = language.dynamicSectionReport;
    const limits = language.dynamicCompaction.limits;
    const reached = new Set<string>(section.action === "rebuild" ? (section.reached ?? [section.reason ?? ""]) : []);
    const values: Record<DynamicCompactionLimit, string> = {
        patchCount: fmt(section.patches),
        itemChanges:
            section.itemChanges === 0
                ? "0"
                : section.changedMost === undefined
                  ? s.changesUnknownOwner(fmt(section.itemChanges))
                  : s.changesOf(fmt(section.itemChanges), itemNames(section.changedMost)),
        stalePercent: s.stale(fmt(section.staleTokens), stalePercentOf(section)),
        patchTokens: language.contextUsage.tokens(fmt(section.patchTokens)),
    };
    return DYNAMIC_COMPACTION_LIMITS.map((limit) => ({
        key: limit,
        label: limits[limit],
        value: againstLimit(values[limit], section.policy, limit),
        help: language.dynamicCompaction.limitHelp[limit],
        ...(reached.has(limit) ? { reached: true } : {}),
    }));
}

function expiryValue(section: ContextDynamicSection): string {
    const s = language.dynamicSectionReport;
    if (section.cacheTtlMs === undefined || section.sentAt === undefined || !section.policy) {
        return s.notRecorded;
    }
    if (section.cacheTtlMs === 0) return s.expiryNever;
    const at = new Date(section.sentAt + section.cacheTtlMs).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
    });
    return section.policy.onCacheExpiry ? s.expiryCompacts(at) : s.expiryKept(at);
}

/** The rows of the section's own accounting. */
function sectionRows(section: ContextDynamicSection): DynamicSectionRow[] {
    const s = language.dynamicSectionReport;
    const tokens = language.contextUsage.tokens;
    const total = section.baseTokens + section.patchTokens;
    const rows: DynamicSectionRow[] = [
        {
            key: "action",
            label: s.action,
            value: actionText(section),
            help: s.actionHelp,
            ...(section.action === "rebuild" ? { reached: true } : {}),
        },
    ];
    if (section.before) {
        const before = section.before.baseTokens + section.before.patchTokens;
        const change = total - before;
        rows.push({
            key: "compaction",
            label: s.compaction,
            value: s.compactionValue(
                fmt(before),
                fmt(total),
                `${change > 0 ? "+" : change < 0 ? "−" : "±"}${fmt(Math.abs(change))}`,
                section.before.patches,
            ),
            help: s.compactionHelp,
        });
    }
    rows.push({
        key: "base",
        label: s.base,
        value: s.baseValue(fmt(section.baseTokens), fmt(total)),
        help: s.baseHelp,
    });
    rows.push({
        key: "split",
        label: s.split,
        value:
            section.loreTokens === undefined
                ? s.notRecorded
                : s.splitValue(fmt(total - section.loreTokens), fmt(section.loreTokens)),
        help: s.splitHelp,
    });
    rows.push(...limitRows(section));
    rows.push({
        key: "offLore",
        label: s.offLore,
        value: section.offLoreTokens === undefined ? s.notRecorded : tokens(fmt(section.offLoreTokens)),
        help: s.offLoreHelp,
    });
    rows.push({ key: "expiry", label: s.expiry, value: expiryValue(section), help: s.expiryHelp });
    return rows;
}

/**
 * The rows for `figures`. `totals` adds what the card sent in message tokens, which the context meter shows in
 * its own heading; the prompt inspector asks for it.
 */
export function dynamicSectionRows(figures: DynamicSlotFigures, options: { totals?: boolean } = {}) {
    const s = language.dynamicSectionReport;
    const tokens = language.contextUsage.tokens;
    const rows: DynamicSectionRow[] = [];
    if (options.totals) {
        rows.push({
            key: "total",
            label: s.total,
            value: figures.total === null ? s.unknown : tokens(fmt(figures.total)),
            help: s.totalHelp,
        });
        rows.push({
            key: "owners",
            label: s.split,
            value: s.splitValue(figures.memory === null ? s.unknown : fmt(figures.memory), fmt(figures.lore)),
            help: s.ownersHelp,
        });
    }
    // Without a section the card sent the memory card's text and the lore tail as they are, or the report
    // predates the section; neither has more to show.
    if (figures.section) rows.push(...sectionRows(figures.section));
    return rows;
}
