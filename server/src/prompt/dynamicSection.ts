import {
    type DynamicCompactionPolicy,
    type DynamicCompactionReason,
    type DynamicRebuildReason,
    type DynamicSectionUsage,
    dynamicUsageTokens,
    reachedDynamicLimits,
} from "../../../shared/dynamicCompaction.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";

/**
 * The text a template's `dynamic` card sends, kept as a ledger: a base composed from the items in
 * effect at the time, then one patch per request that changed an item, in the order the patches were
 * added. Structured Memory and the lorebook can share one section, each item named by a key unique
 * within it (`mergeDynamicUpdates`). `dynamicPlacement.ts` plans it for a send, assembly places it, and the
 * runner commits it once the reply succeeded.
 *
 * A send transmits the base and every earlier patch exactly as before (the same entries, roles,
 * headings, ordinals, whitespace and separators) and adds at most one patch after them. A provider's
 * cached prefix therefore reaches the end of the previous send's dynamic text even when the `dynamic`
 * card sits in front of the history, which changes on every turn. No value that changes from send to
 * send, such as a count or a remaining time, goes into the base or a patch; a caller that shows one
 * puts it after the section's entries.
 *
 * Each item carries a name unique within the section: its label, or `Gate (2)` for a second item
 * labeled Gate. A key keeps its name until a rebuild, even when its label changes or it is removed and
 * comes back; a rebuild names the items from their current labels. The renderer shows every base item as `dynamicItemBlock` renders it, `[name]` over the
 * text, and a patch names its items the same way, so each change points at one item. A base that
 * does not show its items so is never patched: a send that changes it composes a new base.
 *
 * A patch names each changed item with its new text, or marks it removed. The first patch after a
 * base opens with `DYNAMIC_UPDATE_GUIDANCE`: an item's latest explicit change replaces its earlier
 * versions. A change is compared with the item's latest value, not with the base, so a value that
 * comes back (A, then B, then A) is sent again, and a request that changes nothing adds no patch.
 *
 * Compaction composes a new base and drops the patches. It calls no model and leaves memory and lore
 * records alone. The base takes the latest items (`rebuildDynamicSection`), or the ones the caller names
 * (`rebuildItems`) when the section also holds items it only kept so far, such as a memory a later
 * search passed over. `planDynamicSection` compacts when the section with this send's patch reaches a limit
 * of the `DynamicCompactionPolicy` or, where the policy says so, when the assumed cache lifetime has passed.
 * Whatever the policy says, it does when the caller asks and when the committed section may not stand
 * (`DynamicRequiredRebuild`), such as when text already sent may not be sent again: a removal patch
 * would still leave that text in front of it. A stored section the current renderer cannot reproduce
 * exactly is never patched; the send composes a new one. However many causes come together, one send
 * composes one base.
 *
 * The functions never change a section they are given and read nothing but their arguments; the token
 * counter a caller passes is the only thing they wait for. The one piece of state is the
 * store (`createDynamicSectionStore`), which changes only when a send commits. Unlike the lore
 * snapshot and Structured Memory placement stores, it keeps rendered text: once an item changed, its
 * earlier value can no longer be rendered from the records, yet the base must still send it.
 */

/** The stored shape and patch rendering this module writes. A section of another version is composed anew. */
export const DYNAMIC_SECTION_VERSION = 1;

/** Opens the first patch after a base, so the model knows how later versions of an item relate. */
export const DYNAMIC_UPDATE_GUIDANCE =
    "Updates to the entries above follow, oldest first, each naming an entry by its [name]. When an entry is named more than once, its latest explicit update replaces every earlier version, and an entry marked removed no longer applies.";

export type DynamicRole = Exclude<OpenAIChat["role"], "function">;

/** One prompt entry the section transmits, trimmed as assembly sends it. */
export type DynamicEntry = { role: DynamicRole; content: string };

/** An item the section carries, such as a Structured Memory line or an active lore entry. */
export type DynamicItem = {
    /** Unique within the section and stable across sends. */
    key: string;
    /** What the item's name is made from. Need not be unique, and is not compared. */
    label: string;
    /**
     * The item's rendered text. Outer whitespace is not part of it, and blank text counts as no item,
     * so an empty entry is never sent.
     */
    text: string;
    /**
     * Opaque to the ledger: where the renderer puts the item in the base. A different group is a
     * change, like different text.
     */
    group?: string;
    /**
     * Opaque to the ledger, and not compared: references to what this version of the text came from. The
     * section keeps them with every version it sends, so a caller can tell when one may not be sent again.
     */
    sources?: readonly string[];
};

/** An item as the section holds it, with the name the base and the patches show for it. */
export type DynamicNamedItem = DynamicItem & {
    /** Unique within the section; the key keeps it from its first appearance until a rebuild. */
    name: string;
};

/** A change as a request reports it: the item's new value, or the removal of the item under `key`. */
export type DynamicChangeInput = DynamicItem | { key: string; removed: true };

/** A removal as a patch records it, under the item's name. */
export type DynamicRemoval = { key: string; name: string; removed: true };

export type DynamicChange = DynamicNamedItem | DynamicRemoval;

export type DynamicPatch = {
    /** 1 for the first patch after the base. It never changes, so earlier patches are never renumbered. */
    ordinal: number;
    /** The request that made the patch. Until a commit seals the patch, that request's later changes join it. */
    requestId?: string;
    /** At most one change per key, none equal to the item's value before the patch. */
    changes: readonly DynamicChange[];
    entry: DynamicEntry;
};

export type DynamicSection = {
    version: number;
    base: { items: readonly DynamicNamedItem[]; entries: readonly DynamicEntry[] };
    patches: readonly DynamicPatch[];
    /** How many leading patches a commit sealed. No request's changes join a sealed patch. */
    sealed: number;
    /** When the committing send's reply request started (ms); 0 before any commit. */
    committedAt: number;
    /**
     * Hashes of the prompt the committing send had in front of the section, when its caller took them. `sent`
     * is of what that send transmitted there, and alone says whether a provider could have kept the section.
     * `assembled` is of what stood there before the hooks and the final token check could change it: a send
     * compares its own with it to guess, while it still fits its history, which way `sent` will turn out.
     */
    front?: { assembled: string; sent: string };
};

/**
 * Renders a base from items, in their order, each shown as `dynamicItemBlock(item)` within whatever
 * the renderer wraps around it. It must be pure: the same items always give the same entries. A
 * stored base is checked against it before reuse. A base that leaves a block out can be sent, but a
 * patch could not point at the item, so `planDynamicSection` composes a new base for a change instead.
 */
export type DynamicRenderer = (items: readonly DynamicNamedItem[]) => readonly DynamicEntry[];

/**
 * Optional guidance placed at the start of a patch (before `<Update N>`, after `DYNAMIC_UPDATE_GUIDANCE`
 * on the first patch) given the base, the earlier patches, and this patch's changes. Must be pure, like
 * `DynamicRenderer`: `verifyDynamicSection` checks stored patches against it.
 */
export type DynamicPatchLead = (arg: {
    base: DynamicSection["base"];
    previous: readonly DynamicPatch[];
    changes: readonly DynamicChange[];
}) => string | undefined;

/** Counts a plain text's tokens, without what a message around it costs. */
export type DynamicTokenCounter = (text: string) => number | Promise<number>;

/**
 * Why a caller cannot let the committed section stand, changed or not: it sends text that may not be
 * sent any more (`revoked`), it repeats records that moved in front of the section (`promoted`), it
 * would outgrow its caller's token budget (`budget`), or the whole prompt does not fit with it (`context`).
 * With `prefixChanged` the section may stand, yet the prompt in front of it changed, so a provider
 * reads it anew anyway and a new base costs nothing more. No compaction policy turns these off.
 * `DYNAMIC_REBUILD_REASONS` lists every reason a send reports.
 */
export type DynamicRequiredRebuild = Extract<
    DynamicRebuildReason,
    "revoked" | "promoted" | "budget" | "context" | "prefixChanged"
>;

/** How a person asked for a compaction: at once between sends, or at the first send after the cache's assumed end. */
export type DynamicCompactionRequest = "now" | "expiry";

export type DynamicSectionPlan = {
    /**
     * `compose`: a new base, with no usable committed section; `reuse`: the committed section as it is;
     * `append`: the committed section and one more patch; `rebuild`: compaction to a new base.
     */
    action: "compose" | "reuse" | "append" | "rebuild";
    reason?: DynamicRebuildReason;
    /** When the policy compacted the section, everything in it that was reached; `reason` is the first. */
    reached?: readonly DynamicCompactionReason[];
    /** With `reason: "compact"`, the person's compaction this send carried out, when it was one of the store's. */
    requested?: DynamicCompactionRequest;
    /** The assumed cache lifetime had passed since the committed section's send. */
    expired: boolean;
    /** The candidate to commit once the send's reply succeeded. */
    section: DynamicSection;
    /**
     * What a compaction at this send would compose: the base of `rebuildItems`, the latest valid items. It is
     * `section` itself when the plan composed a base, so a person's compaction later frees nothing.
     */
    compacted: DynamicSection;
    /** The entries to transmit, as new objects the caller may change. */
    entries: DynamicEntry[];
};

const PATCH_ROLE: DynamicRole = "system";

function isRemoval(change: DynamicChangeInput | DynamicChange): change is { key: string; removed: true } {
    return "removed" in change && change.removed === true;
}

const isBlank = (text: string) => text.trim() === "";

/** A trimmed copy with only the item's own fields, so a section never holds or freezes a caller's object. */
function copyItem(item: DynamicItem): DynamicItem {
    return {
        key: item.key,
        label: item.label,
        text: item.text.trim(),
        ...(item.group === undefined ? {} : { group: item.group }),
        ...(item.sources === undefined ? {} : { sources: [...item.sources] }),
    };
}

const sameValue = (a: DynamicItem, b: DynamicItem) => a.text === b.text && a.group === b.group;

/** The items in their order, one per key: a later duplicate replaces the value in place, a blank one removes it. */
function distinctItems(items: readonly DynamicItem[]): DynamicItem[] {
    const byKey = new Map<string, DynamicItem>();
    for (const item of items) {
        if (isBlank(item.text)) {
            byKey.delete(item.key);
        } else {
            byKey.set(item.key, copyItem(item));
        }
    }
    return [...byKey.values()];
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** On one line, with brackets turned to parentheses so a name cannot end its `[name]` early. */
const bracketFree = (text: string) => oneLine(text).replace(/\[/g, "(").replace(/\]/g, ")");

const isValidName = (name: string) => name !== "" && bracketFree(name) === name;

/** The name an item asks for: its label, else its key. */
function wantedName(item: DynamicItem): string {
    return bracketFree(item.label) || bracketFree(item.key) || "item";
}

/**
 * Names items for a section whose keys so far had `names`: a key there keeps its name, and a new
 * key takes its wanted name, or the first of `wanted (2)`, `wanted (3)`, ... no key has. `names`
 * gains each new key.
 */
function itemNamer(names: Map<string, string>): (item: DynamicItem) => DynamicNamedItem {
    const used = new Set(names.values());
    return (item) => {
        let name = names.get(item.key);
        if (name === undefined) {
            const wanted = wantedName(item);
            name = wanted;
            for (let n = 2; used.has(name); n += 1) {
                name = `${wanted} (${n})`;
            }
            names.set(item.key, name);
            used.add(name);
        }
        return { ...copyItem(item), name };
    };
}

/** Every key the base and `patches` named, with its name. */
function sectionNames(base: readonly DynamicNamedItem[], patches: readonly DynamicPatch[]): Map<string, string> {
    const names = new Map(base.map((item) => [item.key, item.name]));
    for (const patch of patches) {
        for (const change of patch.changes) {
            names.set(change.key, change.name);
        }
    }
    return names;
}

/** The entries as assembly transmits them: each trimmed, blank ones left out. */
function sentEntries(entries: readonly DynamicEntry[]): DynamicEntry[] {
    return entries
        .map((entry) => ({ role: entry.role, content: entry.content.trim() }))
        .filter((entry) => entry.content !== "");
}

function sameEntries(a: readonly DynamicEntry[], b: readonly DynamicEntry[]): boolean {
    return a.length === b.length && a.every((entry, i) => entry.role === b[i].role && entry.content === b[i].content);
}

/**
 * The value of each item after the base and `patches`, by key. A changed item keeps its place, a new
 * one goes last, and a removed one leaves; one that comes back after a removal goes last.
 */
function foldItems(base: readonly DynamicNamedItem[], patches: readonly DynamicPatch[]): Map<string, DynamicNamedItem> {
    const byKey = new Map<string, DynamicNamedItem>(base.map((item) => [item.key, item]));
    for (const patch of patches) {
        for (const change of patch.changes) {
            if (isRemoval(change)) {
                byKey.delete(change.key);
            } else {
                byKey.set(change.key, change);
            }
        }
    }
    return byKey;
}

/**
 * How the base shows an item and a patch quotes its new value: the item's `[name]`, then its text on
 * the next line.
 */
export function dynamicItemBlock(item: Pick<DynamicNamedItem, "name" | "text">): string {
    return `[${item.name}]\n${item.text}`;
}

/** How a patch says one change: the item's new block, or its name marked removed. */
export function dynamicChangeBlock(change: DynamicChange): string {
    return isRemoval(change) ? `Removed: [${change.name}]` : `Updated: ${dynamicItemBlock(change)}`;
}

/**
 * The entry of the patch numbered `ordinal`. Only the first patch after a base carries the update
 * guidance; an optional `lead` (such as a precedence rule for the first memory entry) stands right
 * before `<Update N>`.
 */
export function renderDynamicPatch(ordinal: number, changes: readonly DynamicChange[], lead?: string): DynamicEntry {
    const blocks = changes.map(dynamicChangeBlock);
    const body = [`<Update ${ordinal}>`, blocks.join("\n\n"), `</Update ${ordinal}>`].join("\n");
    const extra = lead?.trim();
    const parts = [...(ordinal === 1 ? [DYNAMIC_UPDATE_GUIDANCE] : []), ...(extra ? [extra] : []), body];
    return { role: PATCH_ROLE, content: parts.join("\n\n") };
}

/** A section with `items` as its base, named afresh, and no patch: the initial composition. */
export function composeDynamicSection(items: readonly DynamicItem[], render: DynamicRenderer): DynamicSection {
    const baseItems = distinctItems(items).map(itemNamer(new Map()));
    return {
        version: DYNAMIC_SECTION_VERSION,
        base: { items: baseItems, entries: sentEntries(render(baseItems)) },
        patches: [],
        sealed: 0,
        committedAt: 0,
    };
}

/** The section's latest items, with their names: the base with every patch applied, in `foldItems` order. */
export function latestDynamicItems(section: DynamicSection): DynamicNamedItem[] {
    return [...foldItems(section.base.items, section.patches).values()].map((item) => ({
        ...copyItem(item),
        name: item.name,
    }));
}

/** Every version of every item the section sends, oldest first: the base's, then each patch's, replaced ones included. */
export function sentDynamicItems(section: DynamicSection): DynamicNamedItem[] {
    return [
        ...section.base.items,
        ...section.patches.flatMap((patch) =>
            patch.changes.filter((change): change is DynamicNamedItem => !isRemoval(change)),
        ),
    ].map((item) => ({ ...copyItem(item), name: item.name }));
}

/**
 * Whether the base shows each of its items as `dynamicItemBlock` renders it, so the names in a patch
 * point at base text. A section whose base does not is rebuilt rather than patched.
 */
export function dynamicBaseShowsNames(section: DynamicSection): boolean {
    return section.base.items.every((item) => {
        const block = dynamicItemBlock(item);
        return section.base.entries.some((entry) => entry.content.includes(block));
    });
}

/**
 * The changes that turn `latest` into `next`: the items of `next` that are new or differ, in
 * `next`'s order, then a removal for each item of `latest` that `next` lacks.
 */
export function diffDynamicItems(latest: readonly DynamicItem[], next: readonly DynamicItem[]): DynamicChangeInput[] {
    const before = new Map(latest.map((item) => [item.key, item]));
    const after = distinctItems(next);
    const kept = new Set(after.map((item) => item.key));
    const changes: DynamicChangeInput[] = after.filter((item) => {
        const previous = before.get(item.key);
        return !previous || !sameValue(previous, item);
    });
    for (const key of before.keys()) {
        if (!kept.has(key)) {
            changes.push({ key, removed: true });
        }
    }
    return changes;
}

/**
 * The section with `changes` added as one patch. Within the patch the last change to a key wins, and
 * a change equal to the item's value before the patch is dropped. With nothing left the section comes
 * back unchanged (the same object), so no empty patch is ever made.
 *
 * When the last patch is not sealed and came from the same `requestId`, the changes join it instead,
 * still compared with the values before it: one request makes one patch, and a change it takes back
 * leaves no trace. Without a `requestId` every call adds its own patch.
 *
 * A key the section named before keeps its name; a new key is named after every earlier one. Patch a
 * section only while `dynamicBaseShowsNames` holds; `planDynamicSection` rebuilds it otherwise.
 */
export function appendDynamicPatch(
    section: DynamicSection,
    changes: readonly DynamicChangeInput[],
    options: { requestId?: string; patchLead?: DynamicPatchLead } = {},
): DynamicSection {
    const { requestId, patchLead } = options;
    const last = section.patches.at(-1);
    const joining =
        last !== undefined &&
        requestId !== undefined &&
        last.requestId === requestId &&
        section.patches.length > section.sealed;
    const kept = joining ? section.patches.slice(0, -1) : section.patches;
    const current = foldItems(section.base.items, kept);
    const named = itemNamer(sectionNames(section.base.items, kept));
    const byKey = new Map<string, DynamicChangeInput>();
    for (const change of [...(joining ? last.changes : []), ...changes]) {
        byKey.set(change.key, isRemoval(change) ? { key: change.key, removed: true } : copyItem(change));
    }
    const resolved: DynamicChange[] = [];
    for (const change of byKey.values()) {
        const value = current.get(change.key);
        if (isRemoval(change) || isBlank(change.text)) {
            if (value) {
                resolved.push({ key: change.key, name: value.name, removed: true });
            }
        } else if (!value || !sameValue(value, change)) {
            resolved.push(named(change));
        }
    }
    if (resolved.length === 0) {
        return joining ? { ...section, patches: kept } : section;
    }
    const ordinal = kept.length + 1;
    const lead = patchLead?.({ base: section.base, previous: kept, changes: resolved });
    const patch: DynamicPatch = {
        ordinal,
        ...(requestId !== undefined ? { requestId } : {}),
        changes: resolved,
        entry: renderDynamicPatch(ordinal, resolved, lead),
    };
    return { ...section, patches: [...kept, patch] };
}

/**
 * Compaction: a new base from the section's latest items, in their order, named afresh, with no
 * patch. Automatic and requested compaction both run this when the caller names no `rebuildItems`.
 *
 * `current`, the items a composition would take now, gives each latest item the label of the item
 * with its key; only the labels are taken from it. A label that changed while the text stayed is in
 * no patch, yet the new names must come from it, as a new composition's would.
 */
export function rebuildDynamicSection(
    section: DynamicSection,
    render: DynamicRenderer,
    current?: readonly DynamicItem[],
): DynamicSection {
    const labels = new Map(distinctItems(current ?? []).map((item) => [item.key, item.label]));
    const latest = latestDynamicItems(section).map((item) => ({ ...item, label: labels.get(item.key) ?? item.label }));
    return composeDynamicSection(latest, render);
}

/**
 * Whether the section can be sent again exactly as it was: this version, one base item per key, one
 * name per key and one key per name, a base `render` reproduces entry for entry, and patches numbered
 * from 1 whose entries render again.
 */
export function verifyDynamicSection(
    section: DynamicSection,
    render: DynamicRenderer,
    options: { patchLead?: DynamicPatchLead } = {},
): boolean {
    if (section.version !== DYNAMIC_SECTION_VERSION) {
        return false;
    }
    if (!Number.isInteger(section.sealed) || section.sealed < 0 || section.sealed > section.patches.length) {
        return false;
    }
    const names = new Map<string, string>();
    const used = new Set<string>();
    const claims = (key: string, name: string) => {
        const known = names.get(key);
        if (known !== undefined) {
            return known === name;
        }
        if (!isValidName(name) || used.has(name)) {
            return false;
        }
        names.set(key, name);
        used.add(name);
        return true;
    };
    for (const item of section.base.items) {
        if (names.has(item.key) || isBlank(item.text) || !claims(item.key, item.name)) {
            return false;
        }
    }
    if (!sameEntries(section.base.entries, sentEntries(render(section.base.items)))) {
        return false;
    }
    return section.patches.every((patch, i) => {
        const lead = options.patchLead?.({
            base: section.base,
            previous: section.patches.slice(0, i),
            changes: patch.changes,
        });
        return (
            patch.ordinal === i + 1 &&
            patch.changes.length > 0 &&
            patch.changes.every((change) => claims(change.key, change.name)) &&
            sameEntries([patch.entry], [renderDynamicPatch(patch.ordinal, patch.changes, lead)])
        );
    });
}

/** The entries the section transmits: the base, then each patch, as new objects. */
export function dynamicSectionEntries(section: DynamicSection): DynamicEntry[] {
    return [...section.base.entries, ...section.patches.map((patch) => patch.entry)].map((entry) => ({
        role: entry.role,
        content: entry.content,
    }));
}

/**
 * How often each item changed after the version that first sent it, by key, and the text of every
 * version a later patch replaced or removed, oldest first.
 */
function itemChanges(section: DynamicSection): { changes: Map<string, number>; stale: string[] } {
    /** Each item's text as last sent, `undefined` once it was removed. */
    const current = new Map<string, string | undefined>(section.base.items.map((item) => [item.key, item.text]));
    const changes = new Map<string, number>();
    const stale: string[] = [];
    for (const patch of section.patches) {
        for (const change of patch.changes) {
            if (current.has(change.key)) {
                changes.set(change.key, (changes.get(change.key) ?? 0) + 1);
                const replaced = current.get(change.key);
                if (replaced !== undefined) stale.push(replaced);
            }
            current.set(change.key, isRemoval(change) ? undefined : change.text);
        }
    }
    return { changes, stale };
}

/** Every key the section holds or held, in the order it first appeared: the base's, then each patch's new ones. */
export function dynamicKeyOrder(section: DynamicSection): string[] {
    const keys = new Set(section.base.items.map(({ key }) => key));
    for (const patch of section.patches) {
        for (const { key } of patch.changes) keys.add(key);
    }
    return [...keys];
}

/**
 * The keys of the items that changed most (`DynamicSectionUsage.itemChanges` times), in the order they
 * first changed; none when no item changed.
 */
export function mostChangedDynamicKeys(section: DynamicSection): string[] {
    const { changes } = itemChanges(section);
    const most = Math.max(0, ...changes.values());
    return most === 0 ? [] : [...changes].filter(([, count]) => count === most).map(([key]) => key);
}

/**
 * What a compaction policy compares: the section's patches, the most changes one item had, and its
 * tokens. An item's changes are the patches that name it after the version that first sent it, so a new
 * item has none and a removal or a return is one.
 *
 * `staleTokens` counts the text of every version a later patch replaced or removed. A version is
 * counted once, however often its item changes afterwards, and only its text is: the names, headings and
 * tags around it count toward the section alone, as a new item does.
 */
export async function measureDynamicSection(
    section: DynamicSection,
    countTokens: DynamicTokenCounter,
): Promise<DynamicSectionUsage> {
    const counts = new Map<string, Promise<number>>();
    const tokensOf = async (texts: readonly string[]) => {
        const each = texts.map((text) => {
            const count = counts.get(text) ?? Promise.resolve(countTokens(text));
            counts.set(text, count);
            return count;
        });
        return (await Promise.all(each)).reduce((sum, tokens) => sum + tokens, 0);
    };
    const { changes, stale } = itemChanges(section);
    const [baseTokens, patchTokens, staleTokens] = await Promise.all([
        tokensOf(section.base.entries.map((entry) => entry.content)),
        tokensOf(section.patches.map((patch) => patch.entry.content)),
        tokensOf(stale),
    ]);
    return {
        patches: section.patches.length,
        itemChanges: Math.max(0, ...changes.values()),
        baseTokens,
        patchTokens,
        staleTokens,
    };
}

/** What one owner of a shared section, such as Structured Memory or the lorebook, asks of it on one send. */
export type DynamicOwnerUpdate = {
    /** The owner's items the section should hold after the send. */
    items: readonly DynamicItem[];
    /** The owner's items a new base takes. */
    rebuildItems: readonly DynamicItem[];
    /** Why the committed section may not stand. */
    rebuild?: DynamicRequiredRebuild;
};

/** The order a report names required rebuilds in when several owners ask for one. */
const REQUIRED_REBUILDS: readonly DynamicRequiredRebuild[] = [
    "revoked",
    "promoted",
    "budget",
    "context",
    "prefixChanged",
];

/**
 * The owners' updates as one, for `planDynamicSection`: their items in the owners' order, so the
 * changes of one send make one patch. One owner's required rebuild rebuilds the whole section, from
 * every owner's `rebuildItems`.
 */
export function mergeDynamicUpdates(updates: readonly DynamicOwnerUpdate[]): {
    items: DynamicItem[];
    rebuildItems: DynamicItem[];
    rebuild?: DynamicRequiredRebuild;
} {
    const rebuild = REQUIRED_REBUILDS.find((reason) => updates.some((update) => update.rebuild === reason));
    return {
        items: updates.flatMap((update) => update.items),
        rebuildItems: updates.flatMap((update) => update.rebuildItems),
        ...(rebuild ? { rebuild } : {}),
    };
}

/**
 * What a send transmits for the section, given the committed section and the items it should hold now.
 * A section is never changed here; the caller commits `section` once the reply succeeded, and a send
 * that fails commits nothing, so planning again starts from the same state.
 *
 * Without a reproducible committed section a new base is composed. Otherwise the items' difference
 * from the latest items becomes at most one patch, and a send that changes nothing reuses the
 * committed section. Compaction follows when the caller requires or asks for it (`rebuild`, `compact`),
 * and, with patches to send, when the base does not show the names they use, or when `policy` says so:
 * the assumed cache lifetime passed (`ttlMs` 0: never), or the section with this send's patch reaches a limit.
 * A send without a change is judged too, since a stricter policy may have come with another connection.
 *
 * `rebuildItems` are the items any new base takes. Without them a composition takes `items` and a
 * compaction the latest items. A base alone can still hold items it only keeps, so once no cache holds it
 * (`expired`, `prefixChanged`) it is rebuilt too, unless a new base would say exactly what it says.
 */
export async function planDynamicSection(arg: {
    committed: DynamicSection | undefined;
    items: readonly DynamicItem[];
    rebuildItems?: readonly DynamicItem[];
    render: DynamicRenderer;
    patchLead?: DynamicPatchLead;
    requestId?: string;
    /** The send's time (ms), compared with `committed.committedAt`. */
    now: number;
    /** How long the provider is assumed to keep its cache (ms); 0: time never counts. */
    ttlMs: number;
    policy: DynamicCompactionPolicy;
    /** The main model's count, asked only when there are patches to judge and a limit on tokens is set. */
    countTokens: DynamicTokenCounter;
    compact?: boolean;
    /**
     * `committed` is a base a person's compaction composed between sends (`DynamicSectionStore.compactNow`),
     * which no send transmitted, so no cache holds it: the send carries it out with the latest items.
     */
    manualBase?: boolean;
    /** A person asked to compact at the first send after the assumed cache lifetime passed. */
    compactOnExpiry?: boolean;
    /** The committed section may not stand, whether or not the items changed. */
    rebuild?: DynamicRequiredRebuild;
}): Promise<DynamicSectionPlan> {
    const { committed, render, rebuildItems } = arg;
    const planned = (
        action: DynamicSectionPlan["action"],
        section: DynamicSection,
        compacted: DynamicSection,
        expired: boolean,
        reason?: DynamicRebuildReason,
    ): DynamicSectionPlan => ({
        action,
        ...(reason ? { reason } : {}),
        expired,
        section,
        compacted,
        entries: dynamicSectionEntries(section),
    });
    const composed = (reason: DynamicRebuildReason) => {
        const section = composeDynamicSection(rebuildItems ?? arg.items, render);
        return planned("compose", section, section, false, reason);
    };
    if (!committed) {
        return composed("initial");
    }
    if (!verifyDynamicSection(committed, render, { patchLead: arg.patchLead })) {
        return composed("unreproducible");
    }
    const candidate = appendDynamicPatch(committed, diffDynamicItems(latestDynamicItems(committed), arg.items), {
        requestId: arg.requestId,
        patchLead: arg.patchLead,
    });
    const { policy } = arg;
    const rebuilt = rebuildItems
        ? composeDynamicSection(rebuildItems, render)
        : rebuildDynamicSection(candidate, render, arg.items);
    const patched = candidate.patches.length > 0;
    /** Whether a new base would leave something out, so that a section no cache holds is worth rebuilding. */
    const compactable =
        patched || (rebuildItems !== undefined && !sameEntries(candidate.base.entries, rebuilt.base.entries));
    const lifetimePassed = arg.ttlMs > 0 && Math.max(0, arg.now - committed.committedAt) >= arg.ttlMs;
    const expired = compactable && policy.onCacheExpiry && lifetimePassed;
    let reason: DynamicRebuildReason | undefined;
    let reached: DynamicCompactionReason[] = [];
    let requested: DynamicCompactionRequest | undefined;
    // Text that may not be sent, or would outgrow a budget, names its own reason even over a person's compaction.
    const mandatory = arg.rebuild === "revoked" || arg.rebuild === "promoted" || arg.rebuild === "budget";
    if (arg.manualBase && !mandatory) {
        // No send transmitted the person's base, so the latest items cost nothing more than it does.
        [reason, requested] = ["compact", "now"];
    } else if (arg.rebuild && (arg.rebuild !== "prefixChanged" || compactable)) {
        reason = arg.rebuild;
    } else if (arg.compact) {
        reason = "compact";
    } else if (patched && !dynamicBaseShowsNames(candidate)) {
        reason = "unnamed";
    } else if (arg.compactOnExpiry && compactable && lifetimePassed) {
        [reason, requested] = ["compact", "expiry"];
    } else {
        reached = expired ? ["expired"] : [];
        if (patched) {
            const limitsTokens = policy.stalePercent !== null || policy.patchTokens !== null;
            const usage = await measureDynamicSection(candidate, limitsTokens ? arg.countTokens : () => 0);
            reached.push(...reachedDynamicLimits(usage, policy));
        }
        reason = reached[0];
    }
    if (reason) {
        return {
            ...planned("rebuild", rebuilt, rebuilt, lifetimePassed, reason),
            ...(reached.length > 0 ? { reached } : {}),
            ...(requested ? { requested } : {}),
        };
    }
    return planned(candidate === committed ? "reuse" : "append", candidate, rebuilt, lifetimePassed);
}

function freezeItem(item: DynamicChange): void {
    if (!isRemoval(item) && item.sources) Object.freeze(item.sources);
    Object.freeze(item);
}

function freezeSection(section: DynamicSection): DynamicSection {
    for (const item of section.base.items) freezeItem(item);
    for (const entry of section.base.entries) Object.freeze(entry);
    Object.freeze(section.base.items);
    Object.freeze(section.base.entries);
    Object.freeze(section.base);
    for (const patch of section.patches) {
        for (const change of patch.changes) freezeItem(change);
        Object.freeze(patch.changes);
        Object.freeze(patch.entry);
        Object.freeze(patch);
    }
    Object.freeze(section.patches);
    return Object.freeze(section);
}

/**
 * The section as a commit records it: every patch sealed, `committedAt` set, and the whole value
 * frozen, so nothing planned from it can change it.
 */
export function commitDynamicSection(section: DynamicSection, committedAt: number): DynamicSection {
    return freezeSection({ ...section, sealed: section.patches.length, committedAt });
}

/**
 * What a committed section belongs to. Entries with `@@is_greeting` depend on the chat's greeting
 * (`fmIndex`), and what the memory lanes admit on the memory settings, so a change of either starts anew.
 */
export type DynamicSectionScope = {
    chaId: string;
    chatId: string;
    epoch: string;
    modelKey: string;
    fmIndex: number;
    settingsFingerprint: string;
};

/**
 * What a person's compaction of a committed section would compose, as the committing send left it: the base of
 * that send's latest valid items (`DynamicSectionPlan.compacted`) and the figures a preview shows, in the main
 * model's text tokens. A send's records can change after it; the next send checks them against whatever it is
 * given, as it does for any committed section.
 */
export type DynamicCompactionCandidate = {
    section: DynamicSection;
    /** The committed section's figures. */
    sent: DynamicSectionUsage;
    /** The candidate's, which has no patch. */
    compacted: DynamicSectionUsage;
    /** The latest text of the lore entries the committed section keeps while they are off. */
    offLoreTokens: number;
    /** The main connection's assumed cache lifetime on the committing send (ms); 0: it never counts. */
    cacheTtlMs: number;
    /**
     * The versions of the lore sources the committing send started from (`loreSourcesFingerprint`), so a
     * candidate built before they changed is not put in place. Absent when the caller took none.
     */
    sources?: string;
};

/** What a send's commit records besides its section. */
export type DynamicCommitExtras = {
    compaction?: DynamicCompactionCandidate;
    /** The assumed cache lifetime had passed since the section before it was sent (`DynamicSectionPlan.expired`). */
    expired?: boolean;
};

/**
 * One send's hold on its scope. `commit` and `discard` do nothing once the chat was invalidated or the
 * store cleared after the send took it: a reply that ends after its chat was replaced or a backup restored
 * would otherwise bring back what the chat held before.
 */
export type DynamicSectionLease = {
    /**
     * The section the last successful send of the scope transmitted, or the base a person's compaction put in
     * its place since (`manual`).
     */
    committed: DynamicSection | undefined;
    /** A person asked for a compaction (`requestCompaction`) that no send has carried out. */
    compact: boolean;
    /** `committed` is a person's compaction no send transmitted yet; `before` is the section the last send did. */
    manual?: { before: DynamicSectionUsage };
    /** A person scheduled a compaction of `committed` for the first send after the assumed cache lifetime. */
    onExpiry: boolean;
    /** Records the section the send transmitted, at its reply request's start, and settles that request. */
    commit(section: DynamicSection, committedAt?: number, extras?: DynamicCommitExtras): void;
    /** The send succeeded without a section it could commit, so the next one composes a new base. */
    discard(): void;
};

/**
 * A chat's section as a person's compaction sees it between sends: the scope its last commit, or compaction, was
 * of. `stamp` changes with every commit, compaction, schedule and cancellation of the chat, so a confirmation
 * can tell the preview it follows is still current.
 */
export type DynamicSectionStatus = {
    stamp: number;
    /** When the reply request of the section's send started (ms). */
    committedAt: number;
    /** Absent when the section was committed without one, so nothing can be estimated. */
    candidate?: Omit<DynamicCompactionCandidate, "section">;
    /** A person's compaction no send transmitted yet, with its figures before and after. */
    manual?: { before: DynamicSectionUsage; after: DynamicSectionUsage; at: number };
    /** A compaction is scheduled for the first send after the assumed cache lifetime. */
    scheduled: boolean;
};

/** What a person's compaction answers. */
export type DynamicCompactionOutcome =
    | { outcome: "compacted" | "scheduled" | "unscheduled"; status: DynamicSectionStatus }
    /**
     * `none`: no section is held for the chat; `stale`: the section changed since the stamp was read;
     * `nothingToFree`: the candidate is no smaller, or a person's compaction is already waiting; `noEstimate`: the
     * section was committed without a candidate; `noExpiry`: its send assumed no cache lifetime.
     */
    | { outcome: "none" | "stale" | "nothingToFree" | "noEstimate" | "noExpiry" };

export interface DynamicSectionStore {
    get(scope: DynamicSectionScope): DynamicSection | undefined;
    /** Records `section` through `commitDynamicSection`, at `committedAt` or the store's clock, and returns it. */
    commit(
        scope: DynamicSectionScope,
        section: DynamicSection,
        committedAt?: number,
        extras?: DynamicCommitExtras,
    ): DynamicSection;
    /** What a send takes before it plans, and settles once its reply succeeded. A preview takes one and settles nothing. */
    lease(scope: DynamicSectionScope): DynamicSectionLease;
    /** Has the chat's next successful send compact its section, whatever its model. It calls no model itself. */
    requestCompaction(chaId: string, chatId: string): void;
    /** The chat's latest section as a person's compaction sees it; it changes nothing. */
    inspect(chaId: string, chatId: string): DynamicSectionStatus | undefined;
    /**
     * Puts the candidate of the chat's latest section in its place now, for the next send to transmit, while
     * `stamp` is still the chat's. It calls no model and touches no record, and drops a schedule.
     */
    compactNow(chaId: string, chatId: string, stamp: number): DynamicCompactionOutcome;
    /** Schedules a compaction of the chat's latest section for the first send after its assumed cache lifetime. */
    scheduleCompaction(chaId: string, chatId: string, stamp: number): DynamicCompactionOutcome;
    /** Drops the chat's schedule; `unscheduled` also when there was none. */
    cancelSchedule(chaId: string, chatId: string): DynamicCompactionOutcome;
    invalidateChat(chaId: string, chatId: string): void;
    clear(): void;
    size(): number;
}

const DEFAULT_MAX_SECTIONS = 256;

function scopeStorageKey(scope: DynamicSectionScope): string {
    return JSON.stringify([
        scope.chaId,
        scope.chatId,
        scope.epoch,
        scope.modelKey,
        scope.fmIndex,
        scope.settingsFingerprint,
    ]);
}

/**
 * A bounded in-memory store of committed sections, least recently used first out. A restart empties
 * it, which costs one composition per chat.
 */
export function createDynamicSectionStore(
    options: { maxEntries?: number; now?: () => number } = {},
): DynamicSectionStore {
    const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? DEFAULT_MAX_SECTIONS));
    const now = options.now ?? Date.now;
    type Held = {
        chaId: string;
        chatId: string;
        section: DynamicSection;
        candidate?: DynamicCompactionCandidate;
        manual?: { before: DynamicSectionUsage; at: number };
    };
    const entries = new Map<string, Held>();
    /**
     * Each chat's current life: a lease belongs to the one it was taken in, and an invalidation ends it. `latest`
     * is the scope of its last commit or compaction, and `schedule` the base a scheduled compaction is of.
     */
    type Life = {
        compaction?: symbol;
        latest?: string;
        schedule?: { key: string; base: DynamicSection["base"] };
        stamp: number;
    };
    const lives = new Map<string, Life>();
    let stamps = 0;

    const chatKey = (chaId: string, chatId: string) => JSON.stringify([chaId, chatId]);
    /** Puts `value` last and drops the least recently used over the bound. */
    const touch = <T>(map: Map<string, T>, key: string, value: T, bound: number) => {
        map.delete(key);
        map.set(key, value);
        while (map.size > bound) {
            const oldest = map.keys().next().value;
            if (oldest === undefined) break;
            map.delete(oldest);
        }
    };
    const lifeOf = (chaId: string, chatId: string) => {
        const key = chatKey(chaId, chatId);
        const life = lives.get(key) ?? { stamp: ++stamps };
        // A send in flight needs its chat's life even where nothing is stored.
        touch(lives, key, life, Math.max(maxEntries, DEFAULT_MAX_SECTIONS));
        return life;
    };
    /** The chat's latest held section, with its life; the life alone when nothing is held. */
    const latestOf = (chaId: string, chatId: string) => {
        const life = lives.get(chatKey(chaId, chatId));
        const held = life?.latest === undefined ? undefined : entries.get(life.latest);
        return { life, held };
    };
    const statusOf = (life: Life, held: Held): DynamicSectionStatus => {
        const { candidate, manual } = held;
        return {
            stamp: life.stamp,
            committedAt: held.section.committedAt,
            ...(candidate
                ? {
                      candidate: {
                          sent: { ...candidate.sent },
                          compacted: { ...candidate.compacted },
                          offLoreTokens: candidate.offLoreTokens,
                          cacheTtlMs: candidate.cacheTtlMs,
                          ...(candidate.sources !== undefined ? { sources: candidate.sources } : {}),
                      },
                  }
                : {}),
            ...(manual && candidate
                ? { manual: { before: { ...manual.before }, after: { ...candidate.compacted }, at: manual.at } }
                : {}),
            scheduled: life.schedule !== undefined && life.schedule.key === life.latest,
        };
    };
    /** The held section `stamp` was read from, or why there is none to act on. */
    const current = (
        chaId: string,
        chatId: string,
        stamp: number,
    ): { life: Life; held: Held; key: string } | { outcome: "none" | "stale" } => {
        const { life, held } = latestOf(chaId, chatId);
        if (!life || !held) return { outcome: "none" };
        if (life.stamp !== stamp) return { outcome: "stale" };
        return { life, held, key: life.latest! };
    };

    const store: DynamicSectionStore = {
        get(scope) {
            const key = scopeStorageKey(scope);
            const found = entries.get(key);
            if (!found) return undefined;
            touch(entries, key, found, maxEntries);
            return found.section;
        },
        commit(scope, section, committedAt, extras = {}) {
            const committed = commitDynamicSection(
                section,
                committedAt !== undefined && committedAt > 0 ? committedAt : now(),
            );
            const key = scopeStorageKey(scope);
            const life = lifeOf(scope.chaId, scope.chatId);
            // A new base, of this scope or another one, or a send after the cache's assumed end, carried out
            // whatever was scheduled, so it never runs twice.
            const { schedule } = life;
            if (schedule && (schedule.key !== key || schedule.base !== committed.base || extras.expired)) {
                delete life.schedule;
            }
            const candidate = extras.compaction && {
                ...extras.compaction,
                section: commitDynamicSection(extras.compaction.section, committed.committedAt),
            };
            const held: Held = {
                chaId: scope.chaId,
                chatId: scope.chatId,
                section: committed,
                ...(candidate ? { candidate } : {}),
            };
            touch(entries, key, held, maxEntries);
            life.latest = key;
            life.stamp = ++stamps;
            return committed;
        },
        lease(scope) {
            const life = lifeOf(scope.chaId, scope.chatId);
            const { compaction } = life;
            const key = scopeStorageKey(scope);
            /** Whether the lease still counts. A request made after it was taken stays for the next send. */
            const settles = () => {
                if (lives.get(chatKey(scope.chaId, scope.chatId)) !== life) return false;
                if (life.compaction === compaction) delete life.compaction;
                return true;
            };
            const committed = store.get(scope);
            const manual = committed && entries.get(key)?.manual;
            return {
                committed,
                compact: compaction !== undefined,
                ...(manual ? { manual: { before: { ...manual.before } } } : {}),
                onExpiry:
                    committed !== undefined && life.schedule?.key === key && life.schedule.base === committed.base,
                commit(section, committedAt, extras) {
                    if (settles()) store.commit(scope, section, committedAt, extras);
                },
                discard() {
                    if (!settles()) return;
                    entries.delete(key);
                    if (life.schedule?.key === key) delete life.schedule;
                    life.stamp = ++stamps;
                },
            };
        },
        requestCompaction(chaId, chatId) {
            lifeOf(chaId, chatId).compaction = Symbol("compaction");
        },
        inspect(chaId, chatId) {
            const { life, held } = latestOf(chaId, chatId);
            return life && held ? statusOf(life, held) : undefined;
        },
        compactNow(chaId, chatId, stamp) {
            const found = current(chaId, chatId, stamp);
            if (!("held" in found)) return found;
            const { life, held, key } = found;
            const { candidate } = held;
            if (!candidate) return { outcome: "noEstimate" };
            if (held.manual || dynamicUsageTokens(candidate.compacted) >= dynamicUsageTokens(candidate.sent)) {
                return { outcome: "nothingToFree" };
            }
            // The base keeps the time and front of the section it replaces: what a send compares them with did not change.
            const section = commitDynamicSection(
                { ...candidate.section, ...(held.section.front ? { front: held.section.front } : {}) },
                held.section.committedAt,
            );
            const next: Held = {
                chaId,
                chatId,
                section,
                candidate: { ...candidate, section, sent: candidate.compacted, offLoreTokens: 0 },
                manual: { before: candidate.sent, at: now() },
            };
            touch(entries, key, next, maxEntries);
            delete life.schedule;
            life.stamp = ++stamps;
            return { outcome: "compacted", status: statusOf(life, next) };
        },
        scheduleCompaction(chaId, chatId, stamp) {
            const found = current(chaId, chatId, stamp);
            if (!("held" in found)) return found;
            const { life, held, key } = found;
            if (!held.candidate) return { outcome: "noEstimate" };
            if (held.manual) return { outcome: "nothingToFree" };
            if (held.candidate.cacheTtlMs <= 0) return { outcome: "noExpiry" };
            life.schedule = { key, base: held.section.base };
            life.stamp = ++stamps;
            return { outcome: "scheduled", status: statusOf(life, held) };
        },
        cancelSchedule(chaId, chatId) {
            const { life, held } = latestOf(chaId, chatId);
            if (!life || !held) return { outcome: "none" };
            if (life.schedule) {
                delete life.schedule;
                life.stamp = ++stamps;
            }
            return { outcome: "unscheduled", status: statusOf(life, held) };
        },
        invalidateChat(chaId, chatId) {
            lives.delete(chatKey(chaId, chatId));
            for (const [key, entry] of entries) {
                if (entry.chaId === chaId && entry.chatId === chatId) {
                    entries.delete(key);
                }
            }
        },
        clear() {
            lives.clear();
            entries.clear();
        },
        size() {
            return entries.size;
        },
    };
    return store;
}
