import type { LoreActivation, LoreActive, LoreBudget, LoreScanned } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    type DynamicEntry,
    type DynamicItem,
    dynamicItemBlock,
    type DynamicNamedItem,
    type DynamicOwnerUpdate,
    type DynamicRenderer,
    type DynamicSection,
    latestDynamicItems,
    sentDynamicItems,
} from "./dynamicSection.ts";
import { loreEntryIdentities } from "./lorePlacement.ts";
import { lineHash } from "./memory/structured/placementState.ts";
import {
    isMemoryDynamicItem,
    MEMORY_ONGOING_GROUP,
    renderMemoryDynamicBase,
} from "./memory/structured/dynamicItems.ts";

/**
 * The lorebook's items in the dynamic section (`dynamicSection.ts`), which Structured Memory's items
 * can share. The entries are the ones lore cache placement sends apart from the `lorebook` card
 * (`splitLore`'s and `composeLoreSnapshot`'s `moved`), so the setting, the split by keyword and the
 * template condition stay as `lorePlacement.ts` decides them. Assembly sends them in the tail's place
 * (`dynamicPlacement.ts`); nothing here changes what activates.
 *
 * - One item is one lore entry. Its key is the entry's id in its list (the character's, the chat's or
 *   the modules'), so an edited entry, or the chat's override of it, is the same item with new text, and
 *   a patch names it as updated. An entry without an id, or with one another entry of its list shares,
 *   is keyed by its stored fields, and an edit makes it another entry.
 * - An entry whose keyword no longer matches is still in the lorebook. The section keeps its item as
 *   sent, its return adds nothing, and the order entries activate in moves nothing. A new entry goes
 *   into the next patch.
 * - An entry whose author's rules speak against keeping it while it is off (`LoreActive.cacheable`
 *   false) is marked removed when it turns off, and named again when it returns. The rules are the
 *   ones of the entry's last activation: a rule that changes under the same text is a change, and an
 *   entry whose content changed while it is off is marked removed until it activates again. A new
 *   order, comment or key changes nothing.
 * - Text that may not be sent any more needs a new base, since a patch cannot take back what the
 *   section already sent: an entry a person deleted, turned off for the chat, or left without a way
 *   to activate is no longer examined (`revoked`). That covers replaced and removed versions too, and
 *   the entries whose text went into a sent version: `@@inject_lore` sources, the ones at a
 *   `{{position::...}}`, and every one `{{lorebook}}` listed. Placement that no longer applies, by the
 *   setting or the template, takes all lore out the same way.
 * - An entry the prompt now sends elsewhere, in the card or at a position, would be sent twice
 *   (`promoted`). This leaves out the entries a macro took text from: one at a position always is.
 * - Every lore version the section would still transmit on this send — kept off entries, superseded
 *   earlier versions, and removed versions still sitting in the base or earlier patches — counts once,
 *   with what it took from a position, against the lore budget with the active entries and with the
 *   slots a snapshot card keeps. Past it the section is rebuilt (`budget`).
 * - A new base takes the entries active on this send alone (`rebuildItems`).
 */

const KEY_PREFIX = "lore:";

/** Whether an item of a section shared with other text is the lorebook's. */
export const isLoreDynamicItem = ({ key }: { key: string }) => key.startsWith(KEY_PREFIX);

/**
 * A lore item's group. The renderer shows every group together, in the section's order. The group
 * holds whether the text may stay while the entry is off, and the entry's rules (`loreEntryRules`), so
 * a rule that changes under the same text is a change of the item, and the latest version's group
 * always says what the entry was when it last activated.
 */
const loreGroup = (stays: boolean, rules: string) => `lore:${stays ? "stays" : "whileActive"}:${rules}`;

/**
 * A hash of the stored fields that decide an entry's text and whether it may stay while it is off:
 * its content, which holds its decorators, its mode and whether it is always active. Its order, comment
 * and keys decide neither, so changing them leaves a kept entry as it is.
 */
function loreEntryRules(entry: Pick<LoreScanned, "mode" | "alwaysActive" | "content">): string {
    return lineHash(JSON.stringify([entry.mode ?? null, entry.alwaysActive ?? null, entry.content ?? null]));
}

/**
 * What every lore item's name is made from. An entry's comment is its author's note and was never
 * sent to a model, so the names are `Lore`, `Lore (2)`, and so on.
 */
const LORE_LABEL = "Lore";

const BASE_OPEN = "<Active Lorebook Entries>";
const BASE_CLOSE = "</Active Lorebook Entries>";

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * A section key for each scanned entry, by index. An entry is keyed by its list and its id, since a copy
 * imported into the chat or a module has the original's id: known by the id alone, it would pass for an
 * edit of an original that was turned off, whose text would stay. A `child` entry carries its linked
 * entry's id and is counted apart. Entries that share an id in one list, and entries without one, take
 * their `loreEntryIdentities` identity: a place among them would pass to the next when one is deleted.
 */
export function loreDynamicKeys(scanned: readonly Omit<LoreScanned, "text">[]): string[] {
    const identities = loreEntryIdentities(scanned);
    const named = scanned.map(({ id, mode, list }) =>
        isNonEmptyString(id) ? JSON.stringify([mode === "child" ? "child" : "id", list, id]) : null,
    );
    const sharing = new Map<string, number>();
    for (const name of named) {
        if (name !== null) {
            sharing.set(name, (sharing.get(name) ?? 0) + 1);
        }
    }
    return named.map((name, index) =>
        name !== null && sharing.get(name) === 1
            ? KEY_PREFIX + name
            : KEY_PREFIX + JSON.stringify(["fields", identities[index]]),
    );
}

/** One `@@inject_lore` source recorded with a sent dynamic lore item version. */
export type LoreDynamicInjection = {
    /** The injector entry's `loreDynamicKeys` key. */
    key: string;
    operation: "append" | "prepend" | "replace";
    param: string;
};

/** What macros put into an entry's text from other entries when assembly rendered it. */
export type LoreDynamicTaken = {
    /** The actives whose text stands for a `{{position::...}}`, one for each place it stands in. */
    placed: readonly Pick<LoreActive, "entry" | "tokens" | "injected">[];
    /** Whether the text read `{{lorebook}}`, which lists the entries nothing activates too. */
    lorebook: boolean;
};

/** An active entry this send puts in the dynamic section. */
export type LoreDynamicEntry = {
    /** The entry's `loreDynamicKeys` key. */
    key: string;
    /** The entry's effective rules hash (including any `@@inject_lore` sources). */
    rules: string;
    /** The text assembly rendered for it. */
    text: string;
    /** The entry's `LoreActive.tokens` plus any applied `@@inject_lore` sources' tokens (the lore budget's unit). */
    tokens: number;
    /** `LoreActive.cacheable` (and every applied `@@inject_lore` source's): whether the text may stay while off. */
    cacheable: boolean;
    /** `@@inject_lore` sources that modified this active entry, in the order they ran. */
    injections?: readonly LoreDynamicInjection[];
    /** The names of the entries a macro took text from (`takenNames`). */
    taken?: readonly string[];
    /** The tokens of the text a `{{position::...}}` put in, which `tokens` leaves out. */
    takenTokens?: number;
};

/**
 * Where a scanned entry that is no item on this send stands: `off` when nothing activated it, and
 * `elsewhere` when the prompt sends it outside the section.
 */
export type LoreDynamicState = "off" | "elsewhere";

/** One send's lore for the section, before the section's own state is considered. */
export type LoreDynamicSelection = {
    /**
     * Whether lore cache placement is in effect (`loreCachePlacement`). Without it the card sends every
     * entry and the section may hold no lore, whatever it held.
     */
    applies: boolean;
    /** In activation order. */
    entries: LoreDynamicEntry[];
    /** Every other scanned entry, by key. A key with neither an entry nor a state is not in the lorebook. */
    states: Map<string, LoreDynamicState>;
    /** Every scanned entry's `loreEntryRules`, by key. */
    rules: Map<string, string>;
    /** Every scanned entry's key, by index. */
    keys: readonly string[];
    /**
     * A name for each entry of the lorebook, scanned or skipped. Apart from the keys, since a skipped
     * entry can share the id a scanned one is keyed by.
     */
    listed: readonly string[];
};

/** How a version names the entries its macros took text from: by key for a position, by `listed` for `{{lorebook}}`. */
function takenNames(taken: LoreDynamicTaken, { keys, listed }: Pick<LoreDynamicSelection, "keys" | "listed">) {
    const placed = taken.placed.flatMap(({ entry, injected = [] }) => [entry, ...injected.map((inj) => inj.entry)]);
    return [...new Set(placed.map((index) => keys[index])), ...(taken.lorebook ? listed : [])];
}

/**
 * This send's lore for the section. `placed` are the actives the `lorebook` card would send without
 * placement, `rendered[i]` the prompt entry assembly made of `placed[i]`, and `moved` the ones among
 * `rendered` that placement took out of the card. An active that is not among `placed`, such as one
 * at a position, is sent elsewhere like one the card kept.
 */
function loreVersionRules(
    key: string,
    injections: readonly LoreDynamicInjection[],
    rules: ReadonlyMap<string, string>,
): string | undefined {
    const own = rules.get(key);
    if (own === undefined) return undefined;
    if (injections.length === 0) return own;
    const parts: string[] = [own];
    for (const inj of injections) {
        const injRules = rules.get(inj.key);
        if (injRules === undefined) return undefined;
        parts.push(inj.key, inj.operation, inj.param, injRules);
    }
    return lineHash(JSON.stringify(parts));
}

export function loreDynamicSelection(arg: {
    /** `loreCachePlacement(...) !== null` for the template in effect. */
    applies: boolean;
    scanned: readonly LoreScanned[];
    actives: readonly Pick<LoreActive, "entry">[];
    placed: readonly Pick<LoreActive, "entry" | "cacheable" | "tokens" | "injected">[];
    rendered: readonly OpenAIChat[];
    moved: readonly OpenAIChat[];
    /** `LoreActivation.skipped`. */
    skipped?: LoreActivation["skipped"];
    /** What macros took for `rendered[i]`; absent when none took any. */
    taken?: readonly LoreDynamicTaken[];
}): LoreDynamicSelection {
    const keys = loreDynamicKeys(arg.scanned);
    const listed = arg.applies
        ? loreDynamicKeys([...arg.scanned, ...(arg.skipped ?? [])]).map((key) => `listed ${key}`)
        : [];
    const rules = new Map(keys.map((key, index) => [key, loreEntryRules(arg.scanned[index])]));
    const moved = new Set(arg.applies ? arg.moved : []);
    const entries: LoreDynamicEntry[] = [];
    const taken = new Set<string>();
    arg.rendered.forEach((chat, index) => {
        const active = arg.placed[index];
        const key = keys[active.entry];
        if (key === undefined || taken.has(key) || !moved.has(chat) || chat.content.trim() === "") {
            return;
        }
        taken.add(key);
        const injections: LoreDynamicInjection[] = [];
        let cacheable = active.cacheable;
        let tokens = active.tokens;
        for (const inj of active.injected ?? []) {
            const injKey = keys[inj.entry];
            if (injKey !== undefined) {
                injections.push({ key: injKey, operation: inj.operation, param: inj.param });
            }
            cacheable &&= inj.cacheable;
            tokens += inj.tokens;
        }
        const byMacros = arg.taken?.[index];
        entries.push({
            key,
            rules: loreVersionRules(key, injections, rules)!,
            text: chat.content,
            tokens,
            cacheable,
            ...(injections.length > 0 ? { injections } : {}),
            ...(byMacros
                ? {
                      taken: takenNames(byMacros, { keys, listed }),
                      takenTokens: byMacros.placed
                          .flatMap((source) => [source, ...(source.injected ?? [])])
                          .reduce((sum, source) => sum + source.tokens, 0),
                  }
                : {}),
        });
    });
    const activated = new Set(arg.actives.map((active) => keys[active.entry]));
    const states = new Map<string, LoreDynamicState>();
    for (const key of keys) {
        if (!taken.has(key)) {
            states.set(key, activated.has(key) ? "elsewhere" : "off");
        }
    }
    return { applies: arg.applies, entries, states, rules, keys, listed };
}

/**
 * What a sent version records of its entry (`DynamicItem.sources`): its tokens, any `@@inject_lore`
 * sources, and the names of the entries its macros took text from.
 */
const versionSources = ({
    tokens,
    takenTokens = 0,
    injections = [],
    taken = [],
}: Pick<LoreDynamicEntry, "tokens" | "takenTokens" | "injections" | "taken">) => [
    JSON.stringify(["lore", tokens, takenTokens]),
    ...injections.map((inj) => JSON.stringify(["loreInject", inj.key, inj.operation, inj.param])),
    ...(taken.length > 0 ? [JSON.stringify(["loreTaken", ...taken])] : []),
];

/** A version's tokens, without what it took from a position unless `taken`. */
function recordedTokens(item: DynamicItem, taken: boolean): number {
    for (const source of item.sources ?? []) {
        try {
            const parsed: unknown = JSON.parse(source);
            if (Array.isArray(parsed) && parsed[0] === "lore") {
                const tokens = Number(parsed[1]) + (taken ? Number(parsed[2]) : 0);
                return Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
            }
        } catch {
            // Not this module's record.
        }
    }
    return 0;
}

function recordedTaken(item: Pick<DynamicItem, "sources">): string[] {
    for (const source of item.sources ?? []) {
        try {
            const parsed: unknown = JSON.parse(source);
            if (Array.isArray(parsed) && parsed[0] === "loreTaken") {
                return parsed.slice(1);
            }
        } catch {
            // Not this module's record.
        }
    }
    return [];
}

function recordedInjections(item: Pick<DynamicItem, "sources">): LoreDynamicInjection[] {
    const injections: LoreDynamicInjection[] = [];
    for (const source of item.sources ?? []) {
        try {
            const parsed: unknown = JSON.parse(source);
            if (
                Array.isArray(parsed) &&
                parsed[0] === "loreInject" &&
                typeof parsed[1] === "string" &&
                (parsed[2] === "append" || parsed[2] === "prepend" || parsed[2] === "replace") &&
                typeof parsed[3] === "string"
            ) {
                injections.push({ key: parsed[1], operation: parsed[2], param: parsed[3] });
            }
        } catch {
            // Not this module's record.
        }
    }
    return injections;
}

const entryItem = (entry: LoreDynamicEntry): DynamicItem => ({
    key: entry.key,
    label: LORE_LABEL,
    text: entry.text,
    group: loreGroup(entry.cacheable, entry.rules),
    sources: versionSources(entry),
});

/**
 * Whether a held item whose entry is off stays: its rules (and those of any `@@inject_lore` sources
 * baked into it) allowed that when it last activated, and they are still the entries'. An entry whose
 * content, mode or always-active switch changed while it is off has rules nothing evaluated yet, and
 * maybe text the section never sent.
 */
function staysWhileOff(item: DynamicItem, selection: Pick<LoreDynamicSelection, "states" | "rules">): boolean {
    if (selection.states.get(item.key) !== "off") {
        return false;
    }
    const injections = recordedInjections(item);
    if (injections.some((inj) => selection.states.get(inj.key) !== "off")) {
        return false;
    }
    const rules = loreVersionRules(item.key, injections, selection.rules);
    return rules !== undefined && item.group === loreGroup(true, rules);
}

/**
 * Reconstructs the pre-CBS text of a retained off lore item from `scanned`, replaying any
 * `@@inject_lore` edits that produced the kept version. Returns undefined if any source entry is gone.
 */
export function retainedLoreSourceText(
    item: Pick<DynamicItem, "key" | "sources">,
    scanned: readonly LoreScanned[],
    keys: readonly string[],
): string | undefined {
    const baseIndex = keys.indexOf(item.key);
    if (baseIndex === -1) return undefined;
    let text = scanned[baseIndex].text;
    for (const inj of recordedInjections(item)) {
        const injIndex = keys.indexOf(inj.key);
        if (injIndex === -1) return undefined;
        const part = scanned[injIndex].text;
        switch (inj.operation) {
            case "append":
                text += " " + part;
                break;
            case "prepend":
                text = part + " " + text;
                break;
            case "replace":
                text = text.replace(inj.param, () => part);
                break;
        }
    }
    return text;
}

/**
 * The lorebook's part of a section's base: one system entry with each item's block inside the tail's
 * tag pair, in the items' order. Items of other owners are left out.
 */
export function renderLoreDynamicBase(items: readonly DynamicNamedItem[]): DynamicEntry[] {
    const shown = items.filter(isLoreDynamicItem);
    if (shown.length === 0) {
        return [];
    }
    return [{ role: "system", content: [BASE_OPEN, shown.map(dynamicItemBlock).join("\n\n"), BASE_CLOSE].join("\n") }];
}

/**
 * The base of a section Structured Memory and the lorebook share, in the order the `dynamic` card
 * sends them: memory's ongoing details, the lore, then memory's other lanes. `rule` is
 * `renderMemoryDynamicBase`'s.
 */
export function sharedDynamicRenderer({ rule }: { rule: boolean }): DynamicRenderer {
    return (items) => {
        const memoryItems = items.filter(isMemoryDynamicItem);
        const memory = renderMemoryDynamicBase(memoryItems, { rule });
        const ongoing = memoryItems.some((item) => item.group === MEMORY_ONGOING_GROUP) ? 1 : 0;
        return [...memory.slice(0, ongoing), ...renderLoreDynamicBase(items), ...memory.slice(ongoing)];
    };
}

/**
 * The items of `committed` whose entry is off and may stay: the ones `planLoreDynamicUpdate` keeps. A
 * caller that renders each from the entry's content passes the texts as `retained`, so a kept item
 * never carries an old persona name, toggle or variable.
 */
export function retainedLoreDynamicItems(
    committed: DynamicSection | undefined,
    selection: Pick<LoreDynamicSelection, "applies" | "states" | "rules">,
): DynamicNamedItem[] {
    if (!committed || !selection.applies) {
        return [];
    }
    return latestDynamicItems(committed).filter((item) => isLoreDynamicItem(item) && staysWhileOff(item, selection));
}

/**
 * This send's change to `committed`, a section the lorebook may share, for `planDynamicSection`
 * (through `mergeDynamicUpdates` when Structured Memory shares it). `budget` is the activation's.
 * `cardRetainedTokens` are the tokens of the snapshot card's slots whose entry is off and which this
 * send still transmits (`LoreSlot.tokens`): the card and the section keep entries against one budget.
 * `retained` gives the current rendering of kept entries that are off, by key; one without a
 * rendering stays as sent, and one that renders blank is marked removed.
 */
export function planLoreDynamicUpdate(arg: {
    committed: DynamicSection | undefined;
    selection: LoreDynamicSelection;
    budget: Pick<LoreBudget, "used" | "limit">;
    cardRetainedTokens?: number;
    retained?: ReadonlyMap<string, string>;
    /** Token counts for retained off entries whose current rendering differs from the committed text. */
    retainedTokens?: ReadonlyMap<string, number>;
    /** What macros took for the current rendering of a kept entry, by key. */
    retainedTaken?: ReadonlyMap<string, LoreDynamicTaken>;
}): DynamicOwnerUpdate {
    const { committed, selection } = arg;
    const fresh = selection.applies ? selection.entries.map(entryItem) : [];
    const rebuilt = (rebuild?: DynamicOwnerUpdate["rebuild"]): DynamicOwnerUpdate => ({
        items: fresh,
        rebuildItems: fresh,
        ...(rebuild ? { rebuild } : {}),
    });
    if (!committed) {
        return rebuilt();
    }
    const versions = sentDynamicItems(committed).filter(isLoreDynamicItem);
    if (!selection.applies) {
        // The card sends the lorebook again, so nothing the section sent of it may be sent beside it.
        return rebuilt(versions.length > 0 ? "revoked" : undefined);
    }
    const active = new Map(fresh.map((item) => [item.key, item]));
    const stateOf = (key: string) => (active.has(key) ? "active" : (selection.states.get(key) ?? "gone"));
    const versionKeys = (item: DynamicItem) => [item.key, ...recordedInjections(item).map((inj) => inj.key)];
    const present = new Set([...selection.keys, ...selection.listed]);
    const withdrawn = (item: DynamicItem) =>
        versionKeys(item).some((key) => stateOf(key) === "gone") ||
        recordedTaken(item).some((name) => !present.has(name));
    // A removal or replacement patch would leave withdrawn text in front of it, including text injected into it
    // or taken by its macros.
    if (versions.some(withdrawn)) {
        return rebuilt("revoked");
    }
    if (versions.some((item) => versionKeys(item).some((key) => stateOf(key) === "elsewhere"))) {
        return rebuilt("promoted");
    }

    const latest = latestDynamicItems(committed).filter(isLoreDynamicItem);
    const latestByKey = new Map(latest.map((item) => [item.key, item]));
    const keptInPlace = new Set<string>();
    const offInPlace = new Set<string>();
    const items: DynamicItem[] = [];
    let patchedRetainedTokens = 0;
    for (const item of latest) {
        const now = active.get(item.key);
        if (now) {
            if (item.text === now.text.trim() && item.group === now.group) {
                keptInPlace.add(item.key);
            }
            items.push(now);
            continue;
        }
        if (!staysWhileOff(item, selection)) {
            continue;
        }
        const text = arg.retained?.get(item.key) ?? item.text;
        const trimmed = text.trim();
        if (trimmed === "") {
            continue;
        }
        if (trimmed !== item.text) {
            const tokens = Math.max(0, arg.retainedTokens?.get(item.key) ?? recordedTokens(item, true));
            const taken = arg.retainedTaken?.get(item.key);
            patchedRetainedTokens += tokens;
            const sources = versionSources({
                tokens,
                injections: recordedInjections(item),
                taken: taken && takenNames(taken, selection),
            });
            items.push({ ...item, text: trimmed, sources });
        } else {
            offInPlace.add(item.key);
            items.push(item);
        }
    }

    // Count every lore version that remains in `committed` (superseded, removed, or off) once,
    // skipping only the latest version of an active item whose text and group are unchanged (already
    // counted in `arg.budget.used`).
    const lastVersionIndex = new Map<string, number>();
    versions.forEach((version, index) => {
        if (latestByKey.has(version.key)) {
            lastVersionIndex.set(version.key, index);
        }
    });
    let carriedTokens = patchedRetainedTokens;
    versions.forEach((version, index) => {
        const last = lastVersionIndex.get(version.key) === index;
        if (last && keptInPlace.has(version.key)) {
            return;
        }
        // A kept entry's macros just took the same text again, from actives the budget has counted.
        carriedTokens += recordedTokens(version, !(last && offInPlace.has(version.key)));
    });
    const cardRetainedTokens = Math.max(0, arg.cardRetainedTokens ?? 0);
    if (arg.budget.used + cardRetainedTokens + carriedTokens > arg.budget.limit) {
        return rebuilt("budget");
    }
    items.push(...fresh.filter((item) => !latestByKey.has(item.key)));
    return { items, rebuildItems: fresh };
}
