import { CONTEXT_LORE_CACHE_REASONS, type ContextLoreCacheReason } from "../../../shared/contextReport.ts";
import type { LoreActive, LoreBudget, LoreScanned } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { loreCacheApplies, type PromptItem } from "../../../shared/prompt.ts";
import { DEFAULT_PLACEMENT_POLICY, lineHash } from "./memory/structured/placementState.ts";

/**
 * Where the lorebook entries of a `lorebook` card go when `PromptSettings.loreCacheMode` is in effect.
 * A keyword that turns an entry on or off changes the card, and with it everything a provider cached
 * after the card. Entries that can come and go are therefore sent in one entry (the tail) at the
 * template's `dynamic` card, where a change costs only their own tokens. `"snapshot"` also keeps the
 * card as the last send built it, entries that turned off included, until the cache is lost anyway.
 *
 * The placement functions are pure: none reads or writes state, and no entry is rendered here, since
 * rendering spends the job's CBS allowance and assembly rendered each once. The one piece of state is
 * the snapshot store (`createLoreSnapshotStore`), which is process-local and holds hashes, token
 * counts and times, never prompt text.
 */

/** The fixed pair of lines around the tail's texts, which labels them for the model after the history. */
const TAIL_OPEN = "<Active Lorebook Entries>";
const TAIL_CLOSE = "</Active Lorebook Entries>";

/**
 * The placement in effect for a send: the preset's `"split"` or `"snapshot"` when its `template`
 * allows it (`loreCacheApplies`), else null, like a missing or unknown value. The caller asks only
 * while that template is the one assembly uses.
 */
export function loreCachePlacement(
    setting: unknown,
    template: readonly PromptItem[] | null | undefined,
): "split" | "snapshot" | null {
    return (setting === "split" || setting === "snapshot") && loreCacheApplies(template) ? setting : null;
}

/** What `splitLore` reads of an active entry. */
type PlacedActive = Pick<LoreActive, "role" | "constant" | "cacheable">;

/**
 * Whether the entry stays in the card. An always-active entry does, as long as nothing about it says
 * it can turn off (`cacheable`). So does an entry with a user or assistant role: the tail is one system
 * entry and cannot carry another role.
 */
function staysInCard(active: PlacedActive): boolean {
    return active.role !== "system" || (active.constant && active.cacheable);
}

export type LoreSplit = {
    /** The entries the `lorebook` card sends, in their original order. */
    card: OpenAIChat[];
    /** The entries taken out of the card, in their original order. `tail` carries their text. */
    moved: OpenAIChat[];
    /** The entry to send apart from the card; null when no moved entry has text. */
    tail: OpenAIChat | null;
};

/**
 * Splits the entries a `lorebook` card would send between the card and the tail. `rendered[i]` is the
 * prompt entry assembly made of `actives[i]`; the card keeps those same objects.
 */
export function splitLore(actives: readonly PlacedActive[], rendered: readonly OpenAIChat[]): LoreSplit {
    const card: OpenAIChat[] = [];
    const moved: OpenAIChat[] = [];
    for (let i = 0; i < rendered.length; i++) {
        (staysInCard(actives[i]) ? card : moved).push(rendered[i]);
    }
    return { card, moved, tail: loreTailEntry(moved.map((chat) => chat.content)) };
}

/**
 * The tail entry over `texts`, in their order: one system entry with each text trimmed, blank ones
 * left out, inside the fixed tag pair. Null when no text is left, so an empty wrapper is never sent.
 */
export function loreTailEntry(texts: readonly string[]): OpenAIChat | null {
    const kept = texts.map((text) => text.trim()).filter((text) => text !== "");
    if (kept.length === 0) {
        return null;
    }
    return { role: "system", content: TAIL_OPEN + "\n" + kept.join("\n\n") + "\n" + TAIL_CLOSE };
}

/** One entry of a snapshot's card. */
export type LoreSlot = {
    /** The entry's identity (`loreEntryIdentities`). */
    entry: string;
    /** `loreTextHash` of the text the card sent for it. */
    text: string;
    /** The entry's `LoreActive.tokens` when the slot was taken (the lore budget's unit). */
    tokens: number;
};

/** The card and the tail of the last successful send of one scope. It holds no prompt text. */
export type LoreSnapshot = {
    /** The card's system entries, in the order the card sends them. */
    slots: LoreSlot[];
    /** `loreTextHash` of each entry that send put in the tail. */
    tail: string[];
    /** `lorePrefixHash` of the prompt entries that send had before the card. */
    prefix: string;
    /** `loreCardHash` of the card entries that send actually transmitted, including non-system roles. */
    cardHash?: string;
    /** When that send's reply request started (ms): a provider counts its cache's lifetime from there. */
    committedAt: number;
};

/** A send's snapshot as assembly hands it over; whoever commits it sets the time. */
export type LoreSnapshotNext = Omit<LoreSnapshot, "committedAt">;

/** What a send's assembly takes for `"snapshot"`. Without it there is no previous snapshot. */
export type LoreSnapshotOptions = {
    previous?: LoreSnapshot;
    /** How long the provider is assumed to keep its cache (ms); 0: time never counts as expiry. */
    ttlMs?: number;
    /** The send's time (ms), compared with `previous.committedAt`. */
    now?: number;
};

/** The lifetime assumed when a caller names none. */
export const DEFAULT_LORE_CACHE_TTL_MS = DEFAULT_PLACEMENT_POLICY.estimatedCacheTtlMs;

/** The hash a slot and the tail keep of an entry's rendered text. */
export function loreTextHash(text: string): string {
    return lineHash(text);
}

/** The hash of the prompt entries in front of the card: each one's role and text, in order. */
export function lorePrefixHash(entries: readonly Pick<OpenAIChat, "role" | "content">[]): string {
    return lineHash(JSON.stringify(entries.map(({ role, content }) => [role, content])));
}

/**
 * The hash of the lorebook card entries actually transmitted to the model, in order. Matches
 * `pushPrompts`: blank entries without media are skipped and remaining text is trimmed.
 */
export function loreCardHash(entries: readonly Pick<OpenAIChat, "role" | "content" | "multimodals">[]): string {
    const sent = entries
        .map((entry) => ({
            role: entry.role,
            content: entry.content.trim(),
            hasMedia: Boolean(entry.multimodals?.length),
        }))
        .filter((entry) => entry.content !== "" || entry.hasMedia);
    return lineHash(JSON.stringify(sent.map(({ role, content }) => [role, content])));
}

/** The stored fields that decide when and where an entry activates, in the order they are hashed. */
const IDENTITY_FIELDS = [
    "id",
    "mode",
    "key",
    "secondkey",
    "selective",
    "useRegex",
    "alwaysActive",
    "comment",
    "content",
    "insertorder",
] as const satisfies readonly (keyof LoreScanned)[];

/**
 * An identity for each scanned entry, by index: a hash of its stored activation fields, numbered so
 * that the n-th of several identical entries keeps its own. A list position would not do, since a
 * script that writes chat lore can reorder it. An edited entry is a new entry.
 */
export function loreEntryIdentities(scanned: readonly Omit<LoreScanned, "text">[]): string[] {
    const seen = new Map<string, number>();
    return scanned.map((entry) => {
        const hash = lineHash(JSON.stringify(IDENTITY_FIELDS.map((field) => entry[field] ?? null)));
        const ordinal = seen.get(hash) ?? 0;
        seen.set(hash, ordinal + 1);
        return `${hash}:${ordinal}`;
    });
}

/** An active entry the `lorebook` card would send, as the snapshot functions read it. */
export type LoreCardEntry = {
    /** The entry's identity; empty when activation named no scanned entry for it. */
    entry: string;
    role: LoreActive["role"];
    /** Whether the entry may take a slot. Its identity covers everything this depends on. */
    cacheable: boolean;
    /** The prompt entry assembly rendered for it. The card sends this object, the tail its text. */
    chat: OpenAIChat;
    /** `loreTextHash` of `chat.content`. */
    text: string;
    /** The entry's `LoreActive.tokens`. */
    tokens: number;
};

/**
 * The card-bound active entries for the snapshot functions. `rendered[i]` is the prompt entry assembly
 * made of `actives[i]`, and `identities` comes from `loreEntryIdentities` over the same activation.
 */
export function loreCardEntries(
    actives: readonly Pick<LoreActive, "entry" | "role" | "cacheable" | "tokens">[],
    rendered: readonly OpenAIChat[],
    identities: readonly string[],
): LoreCardEntry[] {
    return rendered.map((chat, i) => {
        const active = actives[i];
        const entry = identities[active.entry] ?? "";
        return {
            entry,
            role: active.role,
            cacheable: active.cacheable && entry !== "",
            chat,
            text: loreTextHash(chat.content),
            tokens: active.tokens,
        };
    });
}

/** Only a system entry that may stay while it is off takes a slot. The others' places never change. */
function takesSlot(entry: LoreCardEntry): boolean {
    return entry.role === "system" && entry.cacheable;
}

/**
 * Why the card cannot be sent as the previous send built it, as far as that shows without rendering
 * an entry that is off: no snapshot (`initial`), the assumed cache lifetime passed (`expired`), a slot
 * whose entry is neither active in the card nor merely off, or whose active entry renders other text
 * (`entryChanged`), and the active entries together with the slots that are off exceeding the lore
 * budget (`overBudget`).
 *
 * `retained` lists the slots whose entry is off, in card order. The caller renders each and adds
 * `entryChanged` when one's text differs from its slot's. `inactive` holds the identities of the
 * scanned entries with no active on this send.
 */
export function loreSnapshotReasons(arg: {
    previous: LoreSnapshot | undefined;
    now: number;
    ttlMs: number;
    entries: readonly LoreCardEntry[];
    inactive: Pick<ReadonlySet<string>, "has">;
    budget: Pick<LoreBudget, "used" | "limit">;
}): { reasons: Set<ContextLoreCacheReason>; retained: LoreSlot[] } {
    const reasons = new Set<ContextLoreCacheReason>();
    const { previous } = arg;
    if (!previous) {
        reasons.add("initial");
        return { reasons, retained: [] };
    }
    // As Structured Memory estimates it: elapsed time never runs backward, and a lifetime of 0 never ends.
    if (arg.ttlMs > 0 && Math.max(0, arg.now - previous.committedAt) >= arg.ttlMs) {
        reasons.add("expired");
    }
    const active = new Map<string, LoreCardEntry>();
    for (const entry of arg.entries) {
        if (takesSlot(entry)) {
            active.set(entry.entry, entry);
        }
    }
    const retained: LoreSlot[] = [];
    let retainedTokens = 0;
    for (const slot of previous.slots) {
        const entry = active.get(slot.entry);
        if (entry) {
            if (entry.text !== slot.text) {
                reasons.add("entryChanged");
            }
        } else if (arg.inactive.has(slot.entry)) {
            retained.push(slot);
            retainedTokens += slot.tokens;
        } else {
            // Edited, deleted or turned off for the chat, so its old text must leave.
            reasons.add("entryChanged");
        }
    }
    if (arg.budget.used + retainedTokens > arg.budget.limit) {
        reasons.add("overBudget");
    }
    return { reasons, retained };
}

/** The reason a report names when several apply: the first in `CONTEXT_LORE_CACHE_REASONS`. */
export function loreCacheReason(
    reasons: Pick<ReadonlySet<ContextLoreCacheReason>, "has">,
): ContextLoreCacheReason | undefined {
    return CONTEXT_LORE_CACHE_REASONS.find((reason) => reasons.has(reason));
}

export type LoreSnapshotPlacement = {
    /** The entries the `lorebook` card sends: the slots, then the user and assistant entries. */
    card: OpenAIChat[];
    /** The slots' entries in `card` that are not active on this send. */
    retained: OpenAIChat[];
    /** The active system entries taken out of the card, in activation order. `tail` carries their text. */
    moved: OpenAIChat[];
    /** The entry to send apart from the card; null when nothing in the tail has text. */
    tail: OpenAIChat | null;
    /** This send's slots and tail, to commit once its reply succeeded. */
    next: Pick<LoreSnapshot, "slots" | "tail">;
};

/**
 * Places the card-bound entries of a send from the previous snapshot and the reasons against reusing
 * it. Entries with a user or assistant role always follow the slots in the card, in activation order,
 * so a rebuild that changes nothing sends the same card as a reuse.
 *
 * No reason (a reuse): the card sends every slot in its order. A slot whose entry is off sends the
 * rendering the caller passes in `retained`, by identity. Active system entries without a slot go to
 * the tail.
 *
 * Any reason (a rebuild): slots whose entry is off are dropped, and the card takes system entries
 * that may hold a slot, in activation order:
 * - without a previous snapshot, all of them;
 * - for `entryChanged` alone, the active slots that still render their recorded text. Nothing joins
 *   from the tail, so an entry whose text keeps changing breaks the card once and then stays there;
 * - otherwise, those whose text the previous send carried, in the card or in the tail. The cache
 *   after the card does not survive such a send, so entries that settled in the tail can join.
 * The other system entries go to the tail.
 */
export function composeLoreSnapshot(arg: {
    previous: Pick<LoreSnapshot, "slots" | "tail"> | undefined;
    reasons: Pick<ReadonlySet<ContextLoreCacheReason>, "has" | "size">;
    entries: readonly LoreCardEntry[];
    retained?: ReadonlyMap<string, OpenAIChat>;
}): LoreSnapshotPlacement {
    const { previous, reasons, entries } = arg;
    const system = entries.filter((entry) => entry.role === "system");
    const others = entries.filter((entry) => entry.role !== "system").map((entry) => entry.chat);
    const inCard = new Set<LoreCardEntry>();
    const card: OpenAIChat[] = [];
    const retained: OpenAIChat[] = [];
    let slots: LoreSlot[];

    if (previous && reasons.size === 0) {
        const active = new Map<string, LoreCardEntry>();
        for (const entry of system) {
            if (takesSlot(entry)) {
                active.set(entry.entry, entry);
            }
        }
        for (const slot of previous.slots) {
            const entry = active.get(slot.entry);
            if (entry) {
                inCard.add(entry);
                card.push(entry.chat);
                continue;
            }
            const chat = arg.retained?.get(slot.entry);
            if (chat) {
                retained.push(chat);
                card.push(chat);
            }
        }
        slots = previous.slots.map((slot) => ({ ...slot }));
    } else {
        let takes: (entry: LoreCardEntry) => boolean;
        if (!previous || reasons.has("initial")) {
            takes = () => true;
        } else if (reasons.size === 1 && reasons.has("entryChanged")) {
            const recorded = new Map<string, string>(previous.slots.map((slot) => [slot.entry, slot.text]));
            takes = (entry) => recorded.get(entry.entry) === entry.text;
        } else {
            const carried = new Set([...previous.slots.map((slot) => slot.text), ...previous.tail]);
            takes = (entry) => carried.has(entry.text);
        }
        slots = [];
        for (const entry of system) {
            if (takesSlot(entry) && takes(entry)) {
                inCard.add(entry);
                card.push(entry.chat);
                slots.push({ entry: entry.entry, text: entry.text, tokens: entry.tokens });
            }
        }
    }

    const moved = system.filter((entry) => !inCard.has(entry));
    card.push(...others);
    return {
        card,
        retained,
        moved: moved.map((entry) => entry.chat),
        tail: loreTailEntry(moved.map((entry) => entry.chat.content)),
        next: { slots, tail: moved.map((entry) => entry.text) },
    };
}

/** What a snapshot belongs to. Entries with `@@is_greeting` depend on the chat's greeting (`fmIndex`). */
export type LoreSnapshotScope = {
    chaId: string;
    chatId: string;
    epoch: string;
    modelKey: string;
    fmIndex: number;
};

export interface LoreSnapshotStore {
    get(scope: LoreSnapshotScope): LoreSnapshot | undefined;
    commit(scope: LoreSnapshotScope, snapshot: LoreSnapshot): void;
    invalidateChat(chaId: string, chatId: string): void;
    clear(): void;
    size(): number;
}

const DEFAULT_MAX_SNAPSHOTS = 256;

function scopeStorageKey(scope: LoreSnapshotScope): string {
    return JSON.stringify([scope.chaId, scope.chatId, scope.epoch, scope.modelKey, scope.fmIndex]);
}

/**
 * A bounded in-memory store of committed lore snapshots, least recently used first out. A restart
 * empties it, which costs one rebuild per chat.
 */
export function createLoreSnapshotStore(options: { maxEntries?: number; now?: () => number } = {}): LoreSnapshotStore {
    const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? DEFAULT_MAX_SNAPSHOTS));
    const now = options.now ?? Date.now;
    const entries = new Map<string, { chaId: string; chatId: string; snapshot: LoreSnapshot }>();

    return {
        get(scope) {
            const key = scopeStorageKey(scope);
            const found = entries.get(key);
            if (!found) return undefined;
            entries.delete(key);
            entries.set(key, found);
            return found.snapshot;
        },
        commit(scope, snapshot) {
            if (maxEntries === 0) return;
            const key = scopeStorageKey(scope);
            entries.delete(key);
            entries.set(key, {
                chaId: scope.chaId,
                chatId: scope.chatId,
                snapshot: { ...snapshot, committedAt: snapshot.committedAt > 0 ? snapshot.committedAt : now() },
            });
            while (entries.size > maxEntries) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined) break;
                entries.delete(oldest);
            }
        },
        invalidateChat(chaId, chatId) {
            for (const [key, entry] of entries) {
                if (entry.chaId === chaId && entry.chatId === chatId) {
                    entries.delete(key);
                }
            }
        },
        clear() {
            entries.clear();
        },
        size() {
            return entries.size;
        },
    };
}
