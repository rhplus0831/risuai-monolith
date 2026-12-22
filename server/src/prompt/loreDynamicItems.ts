import type { LoreActive, LoreBudget, LoreScanned } from "../../../shared/lore/activation.ts";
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
 * - One item is one lore entry. Its key is the entry's id, so an edited entry, or the chat's override
 *   of it, is the same item with new text, and a patch names it as updated. An entry without an id, or
 *   with one another entry shares, is keyed by its stored fields, and an edit makes it another entry.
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
 *   to activate is no longer examined (`revoked`). That covers replaced and removed versions too.
 *   Placement that no longer applies, by the setting or the template, takes all lore out the same way.
 * - An entry the prompt now sends elsewhere, in the card or at a position, would be sent twice
 *   (`promoted`).
 * - The entries the section keeps while they are off count against the lore budget with the active
 *   ones and with the slots a snapshot card keeps. Past it the section is rebuilt (`budget`).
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
 * A section key for each scanned entry, by index. An entry is keyed by its id while no other scanned
 * entry has that id (a `child` entry carries its linked entry's id and is counted apart). Entries that
 * share an id, such as a character's and a module's, and entries without one take their
 * `loreEntryIdentities` identity: a place among them would pass to the next when one is deleted.
 */
export function loreDynamicKeys(scanned: readonly LoreScanned[]): string[] {
    const identities = loreEntryIdentities(scanned);
    const named = scanned.map((entry) =>
        isNonEmptyString(entry.id) ? JSON.stringify([entry.mode === "child" ? "child" : "id", entry.id]) : null,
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

/** An active entry this send puts in the dynamic section. */
export type LoreDynamicEntry = {
    /** The entry's `loreDynamicKeys` key. */
    key: string;
    /** The entry's `loreEntryRules`. */
    rules: string;
    /** The text assembly rendered for it. */
    text: string;
    /** The entry's `LoreActive.tokens` (the lore budget's unit). */
    tokens: number;
    /** `LoreActive.cacheable`: whether the text may stay while the entry is off. */
    cacheable: boolean;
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
};

/**
 * This send's lore for the section. `placed` are the actives the `lorebook` card would send without
 * placement, `rendered[i]` the prompt entry assembly made of `placed[i]`, and `moved` the ones among
 * `rendered` that placement took out of the card. An active that is not among `placed`, such as one
 * at a position, is sent elsewhere like one the card kept.
 */
export function loreDynamicSelection(arg: {
    /** `loreCachePlacement(...) !== null` for the template in effect. */
    applies: boolean;
    scanned: readonly LoreScanned[];
    actives: readonly Pick<LoreActive, "entry">[];
    placed: readonly Pick<LoreActive, "entry" | "cacheable" | "tokens">[];
    rendered: readonly OpenAIChat[];
    moved: readonly OpenAIChat[];
}): LoreDynamicSelection {
    const keys = loreDynamicKeys(arg.scanned);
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
        entries.push({
            key,
            rules: rules.get(key)!,
            text: chat.content,
            tokens: active.tokens,
            cacheable: active.cacheable,
        });
    });
    const activated = new Set(arg.actives.map((active) => keys[active.entry]));
    const states = new Map<string, LoreDynamicState>();
    for (const key of keys) {
        if (!taken.has(key)) {
            states.set(key, activated.has(key) ? "elsewhere" : "off");
        }
    }
    return { applies: arg.applies, entries, states, rules };
}

/** What a sent version records of its entry (`DynamicItem.sources`): its tokens. */
const sentAs = (entry: Pick<LoreDynamicEntry, "tokens">) => JSON.stringify(["lore", entry.tokens]);

function recordedTokens(item: DynamicItem): number {
    for (const source of item.sources ?? []) {
        try {
            const parsed: unknown = JSON.parse(source);
            if (Array.isArray(parsed) && parsed[0] === "lore") {
                const tokens = Number(parsed[1]);
                return Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
            }
        } catch {
            // Not this module's record.
        }
    }
    return 0;
}

const entryItem = (entry: LoreDynamicEntry): DynamicItem => ({
    key: entry.key,
    label: LORE_LABEL,
    text: entry.text,
    group: loreGroup(entry.cacheable, entry.rules),
    sources: [sentAs(entry)],
});

/**
 * Whether a held item whose entry is off stays: its rules allowed that when it last activated, and
 * they are still the entry's. An entry whose content, mode or always-active switch changed while it
 * is off has rules nothing evaluated yet, and maybe text the section never sent.
 */
function staysWhileOff(item: DynamicItem, selection: Pick<LoreDynamicSelection, "states" | "rules">): boolean {
    const rules = selection.rules.get(item.key);
    return selection.states.get(item.key) === "off" && rules !== undefined && item.group === loreGroup(true, rules);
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
    // A removal patch would leave the text in front of it, and a replaced version is still sent too.
    if (versions.some(({ key }) => stateOf(key) === "gone")) {
        return rebuilt("revoked");
    }
    if (versions.some(({ key }) => stateOf(key) === "elsewhere")) {
        return rebuilt("promoted");
    }

    const latest = latestDynamicItems(committed).filter(isLoreDynamicItem);
    const held = new Set(latest.map((item) => item.key));
    const items: DynamicItem[] = [];
    let retainedTokens = 0;
    for (const item of latest) {
        const now = active.get(item.key);
        if (now) {
            items.push(now);
            continue;
        }
        if (!staysWhileOff(item, selection)) {
            continue;
        }
        const text = arg.retained?.get(item.key) ?? item.text;
        if (text.trim() === "") {
            continue;
        }
        retainedTokens += recordedTokens(item);
        items.push({ ...item, text });
    }
    const cardRetainedTokens = Math.max(0, arg.cardRetainedTokens ?? 0);
    if (arg.budget.used + cardRetainedTokens + retainedTokens > arg.budget.limit) {
        return rebuilt("budget");
    }
    items.push(...fresh.filter((item) => !held.has(item.key)));
    return { items, rebuildItems: fresh };
}
