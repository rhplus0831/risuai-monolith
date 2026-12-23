import type { ContextDynamicOwner, ContextDynamicSection } from "../../../shared/contextReport.ts";
import type { DynamicCompactionPolicy, DynamicSectionUsage } from "../../../shared/dynamicCompaction.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    dynamicChangeBlock,
    type DynamicEntry,
    dynamicKeyOrder,
    dynamicItemBlock,
    type DynamicOwnerUpdate,
    type DynamicRequiredRebuild,
    type DynamicSection,
    type DynamicSectionPlan,
    type DynamicTokenCounter,
    latestDynamicItems,
    measureDynamicSection,
    mergeDynamicUpdates,
    mostChangedDynamicKeys,
    planDynamicSection,
    sentDynamicItems,
} from "./dynamicSection.ts";
import {
    isLoreDynamicItem,
    planLoreDynamicUpdate,
    renderLoreDynamicBase,
    sharedDynamicRenderer,
} from "./loreDynamicItems.ts";
import type { MemoryTokenizer } from "./memory/host.ts";
import { itemTag, lineHash } from "./memory/structured/card.ts";
import {
    isMemoryDynamicItem,
    MEMORY_ONGOING_GROUP,
    memoryDynamicPatchLead,
    type MemoryDynamicSelection,
    planMemoryDynamicUpdate,
    shownMemoryTags,
} from "./memory/structured/dynamicItems.ts";
import type { MemorySelected } from "./memory/structured/step.ts";

/**
 * What a send puts at its template's first `dynamic` card: the section (`dynamicSection.ts`) planned from
 * the last successful send's, then Structured Memory's current point, which changes on every turn and so
 * stands after everything a provider could reuse.
 *
 * Assembly plans again whenever something the section depends on settles (the memory selection, the
 * lorebook card, the prompt in front of the card, what hooks and the final token check made of it), always
 * from the same committed section, so a send makes at most one patch or one new base however often it
 * plans. Nothing here writes a state: the runner commits the plan of the final prompt once the reply
 * succeeded.
 *
 * When the required memory records do not fit the memory maximum under their names, there is no
 * section (`null`), and assembly sends the memory card's own text and the lore tail as they are. It does
 * the same when the prompt fits its context only without the names.
 */

/** What a send takes for the section. Without it the `dynamic` card sends the memory card's text and the lore tail. */
export type DynamicSectionOptions = {
    /** The section the chat's last successful send transmitted. */
    committed?: DynamicSection;
    /** A person asked for a compaction. */
    compact?: boolean;
    /**
     * `committed` is a base a person's compaction composed between sends, which no send transmitted; `before` is
     * the section the last send transmitted.
     */
    manual?: { before: DynamicSectionUsage };
    /** A person asked to compact at the first send after the assumed cache lifetime. */
    compactOnExpiry?: boolean;
    /** The send's time (ms), compared with `committed.committedAt`. */
    now: number;
    /** How long the provider is assumed to keep its cache (ms); 0: time never counts. */
    ttlMs: number;
    /** The compaction policy in effect, given whether this send runs memory. */
    policy(memoryEnabled: boolean): DynamicCompactionPolicy;
};

/** Structured Memory's side of a send that runs it. */
export type DynamicPlacementMemory = {
    selection: MemoryDynamicSelection;
    /** The memory budget the selection was made under. */
    maximum: number;
    /** Whether the card has any item, since a card without one says no current point. */
    hasCard: boolean;
};

export type DynamicPlacementLore = Omit<Parameters<typeof planLoreDynamicUpdate>[0], "committed">;

/** One of the section's entries as assembly places it. */
export type PlacedDynamicEntry = {
    chat: OpenAIChat;
    /** The entry as one message. */
    tokens: number;
    /** The lorebook's part of `tokens`; the rest is Structured Memory's. */
    loreTokens: number;
    /** Whether it holds Structured Memory text. */
    memory: boolean;
    /** Whether it shows an ongoing detail as it stands now. */
    ongoing: boolean;
};

export type DynamicPlacement = {
    plan: DynamicSectionPlan;
    /** The compaction policy `plan` was judged by. */
    policy: DynamicCompactionPolicy;
    /** The latest text of each lore item the section keeps while its entry is off on this send. */
    offLoreTexts: string[];
    /** `plan.entries` in order. */
    entries: PlacedDynamicEntry[];
    /** The entry after the section, with its tokens. */
    currentPoint?: { chat: OpenAIChat; tokens: number };
    /** The tokens of `entries` and `currentPoint`. */
    tokens: number;
    /** The lorebook's part of `tokens`. */
    loreTokens: number;
    /** The manifest tags the section shows, each with the indexes of the entries its records stand in. */
    tags: ReadonlyMap<string, readonly number[]>;
    /** The tags of the selection the section does not show: their records gave way to the memory maximum. */
    unshownTags: ReadonlySet<string>;
};

/** Without Structured Memory the section may hold none of its records, whatever it held. */
function withoutMemory(committed: DynamicSection | undefined): DynamicOwnerUpdate {
    const held = committed !== undefined && sentDynamicItems(committed).some(isMemoryDynamicItem);
    return { items: [], rebuildItems: [], ...(held ? { rebuild: "revoked" } : {}) };
}

/** The index in the section's entries of each key's last version, or of its removal. */
function lastEntries({ base, patches }: DynamicSection): Map<string, number> {
    const at = new Map<string, number>();
    for (const item of base.items) {
        const block = dynamicItemBlock(item);
        at.set(
            item.key,
            base.entries.findIndex(({ content }) => content.includes(block)),
        );
    }
    patches.forEach(({ changes }, index) => {
        for (const { key } of changes) at.set(key, base.entries.length + index);
    });
    return at;
}

/** Whose text each of the section's entries holds, with the lorebook's texts where an entry has both. */
function entryOwners({ base, patches }: DynamicSection): { memory: boolean; lore: boolean; loreTexts: string[] }[] {
    const [loreBase] = renderLoreDynamicBase(base.items);
    return [
        ...base.entries.map(({ content }) => {
            const lore = loreBase !== undefined && content === loreBase.content.trim();
            return { memory: !lore, lore, loreTexts: [] };
        }),
        ...patches.map(({ changes }) => {
            const loreTexts = changes.filter(isLoreDynamicItem).map(dynamicChangeBlock);
            return { memory: changes.some(isMemoryDynamicItem), lore: loreTexts.length > 0, loreTexts };
        }),
    ];
}

const memoryEntry = (content: string): OpenAIChat => ({ role: "system", memo: "supaMemory", content });

/**
 * Plans the section of one send. `rebuild` is what the whole prompt asks of it: `prefixChanged` when what
 * stands in front of the card is not what the committing send had there, `context` when the prompt did
 * not fit with the section as it was. Null when no section can hold the required memory records.
 */
export async function planDynamicPlacement(arg: {
    options: DynamicSectionOptions;
    requestId: string;
    /** Absent when the send runs no Structured Memory. */
    memory?: DynamicPlacementMemory;
    lore: DynamicPlacementLore;
    rebuild?: Extract<DynamicRequiredRebuild, "context" | "prefixChanged">;
    tokenizer: MemoryTokenizer;
    countTokens: DynamicTokenCounter;
}): Promise<DynamicPlacement | null> {
    const { options, memory, lore, rebuild, tokenizer, countTokens } = arg;
    const { committed } = options;
    const memoryUpdate = memory
        ? await planMemoryDynamicUpdate({
              committed,
              selection: memory.selection,
              tokenizer,
              maximum: memory.maximum,
          })
        : withoutMemory(committed);
    if ("type" in memoryUpdate && memoryUpdate.type === "requiredOverLimit") {
        return null;
    }
    const merged = mergeDynamicUpdates([
        memoryUpdate as DynamicOwnerUpdate,
        planLoreDynamicUpdate({ ...lore, committed }),
        ...(rebuild ? [{ items: [], rebuildItems: [], rebuild }] : []),
    ]);
    const policy = options.policy(memory !== undefined);
    const rule = !memory || memory.selection.stable === "";
    const plan = await planDynamicSection({
        ...merged,
        committed,
        render: sharedDynamicRenderer({ rule }),
        patchLead: memoryDynamicPatchLead({ rule }),
        requestId: arg.requestId,
        now: options.now,
        ttlMs: options.ttlMs,
        policy,
        countTokens,
        compact: options.compact,
        manualBase: options.manual !== undefined,
        compactOnExpiry: options.compactOnExpiry,
    });

    const { section } = plan;
    const latest = latestDynamicItems(section);
    const activeLore = new Set(lore.selection.applies ? lore.selection.entries.map(({ key }) => key) : []);
    const offLoreTexts = latest
        .filter((item) => isLoreDynamicItem(item) && !activeLore.has(item.key))
        .map(({ text }) => text);
    const at = lastEntries(section);
    const ongoing = new Set(latest.filter(({ group }) => group === MEMORY_ONGOING_GROUP).map(({ key }) => at.get(key)));
    const entries = await Promise.all(
        entryOwners(section).map(async (owner, index): Promise<PlacedDynamicEntry> => {
            const { role, content } = plan.entries[index];
            const chat: OpenAIChat = { ...(owner.memory ? memoryEntry(content) : { content }), role };
            const tokens = await tokenizer.tokenizeChat(chat);
            const loreTokens = !owner.lore
                ? 0
                : !owner.memory
                  ? tokens
                  : Math.min(tokens, await countTokens(owner.loreTexts.join("\n\n")));
            return { chat, tokens, loreTokens, memory: owner.memory, ongoing: ongoing.has(index) };
        }),
    );

    const point = memory?.selection.currentPoint;
    let currentPoint: DynamicPlacement["currentPoint"];
    if (point !== undefined && (memory!.hasCard || latest.some(isMemoryDynamicItem))) {
        const chat = memoryEntry(point);
        currentPoint = { chat, tokens: await tokenizer.tokenizeChat(chat) };
    }

    const tags = new Map<string, number[]>();
    const unshownTags = new Set<string>();
    if (memory) {
        const shown = shownMemoryTags(section, memory.selection);
        for (const { tag, item } of memory.selection.pieces) {
            if (!shown.has(tag)) {
                unshownTags.add(tag);
                continue;
            }
            const held = tags.get(tag) ?? [];
            const index = at.get(item.key)!;
            if (!held.includes(index)) held.push(index);
            tags.set(tag, held);
        }
    }
    return {
        plan,
        policy,
        offLoreTexts,
        entries,
        ...(currentPoint ? { currentPoint } : {}),
        tokens: entries.reduce((sum, { tokens }) => sum + tokens, currentPoint?.tokens ?? 0),
        loreTokens: entries.reduce((sum, { loreTokens }) => sum + loreTokens, 0),
        tags,
        unshownTags,
    };
}

/** Whether a compaction could still make the plan's section smaller: it continues the last send's. */
export const continuesSection = ({ plan }: DynamicPlacement) => plan.action === "append" || plan.action === "reuse";

/**
 * The hash of the entries in front of the section: each one's role, name and text, and the kind and size of
 * its media, whose payloads are never hashed.
 */
export function dynamicFrontHash(entries: readonly OpenAIChat[]): string {
    return lineHash(
        JSON.stringify(
            entries.map(({ role, name, content, multimodals }) => [
                role,
                name ?? null,
                content,
                // An `editRequest` hook can return media without its payload.
                multimodals?.map(({ type, base64, width, height }) => [type, base64?.length, width, height]) ?? [],
            ]),
        ),
    );
}

/**
 * The lorebook's part of the section's text tokens, by `entryOwners`: a lore entry of the base whole, a patch
 * only of lore whole, and a patch shared with memory as far as its lore blocks go.
 */
async function loreTextTokens(section: DynamicSection, countTokens: DynamicTokenCounter): Promise<number> {
    const entries = [...section.base.entries, ...section.patches.map(({ entry }) => entry)];
    const parts = await Promise.all(
        entryOwners(section).map(async (owner, index) => {
            if (!owner.lore) return 0;
            const tokens = await countTokens(entries[index].content);
            return owner.memory ? Math.min(tokens, await countTokens(owner.loreTexts.join("\n\n"))) : tokens;
        }),
    );
    return parts.reduce((sum, tokens) => sum + tokens, 0);
}

/**
 * What the context report says of the section; undefined when the send transmits none. It keeps the policy
 * and the assumed cache lifetime the send was judged by (`options`), and of the items only whose they are.
 */
export async function reportDynamicSection(
    { plan, policy, offLoreTexts }: DynamicPlacement,
    options: Pick<DynamicSectionOptions, "committed" | "manual" | "now" | "ttlMs">,
    countTokens: DynamicTokenCounter,
): Promise<ContextDynamicSection | undefined> {
    if (plan.entries.length === 0 && plan.action !== "rebuild") {
        return undefined;
    }
    const { committed } = options;
    const ownerOf = (key: string): ContextDynamicOwner => (isLoreDynamicItem({ key }) ? "lore" : "memory");
    // Each item's place among its owner's, so the report tells items apart without their names or keys.
    const places = new Map<string, number>();
    const counts = new Map<ContextDynamicOwner, number>();
    for (const key of dynamicKeyOrder(plan.section)) {
        const owner = ownerOf(key);
        counts.set(owner, (counts.get(owner) ?? 0) + 1);
        places.set(key, counts.get(owner)!);
    }
    const most = new Set(mostChangedDynamicKeys(plan.section));
    const changedMost = [...places]
        .filter(([key]) => most.has(key))
        .map(([key, item]) => ({ owner: ownerOf(key), item }));
    const offLore = await Promise.all(offLoreTexts.map((text) => countTokens(text)));
    return {
        action: plan.action,
        ...(plan.reason ? { reason: plan.reason } : {}),
        ...(plan.reached ? { reached: plan.reached } : {}),
        ...(plan.requested ? { requested: plan.requested } : {}),
        ...(await measureDynamicSection(plan.section, countTokens)),
        // A person's base no send transmitted replaced the section the last send did, which a rebuild compares with.
        ...(plan.action === "rebuild" && committed
            ? {
                  before: options.manual
                      ? { ...options.manual.before }
                      : await measureDynamicSection(committed, countTokens),
              }
            : {}),
        loreTokens: await loreTextTokens(plan.section, countTokens),
        offLoreTokens: offLore.reduce((sum, tokens) => sum + tokens, 0),
        changedMost,
        policy: { ...policy },
        cacheTtlMs: Math.max(0, options.ttlMs),
        sentAt: Math.max(0, options.now),
    };
}

/**
 * The prompt entries that still carry the section's `entries` word for word, by entry, whatever hooks did
 * to the list since assembly placed them, and where the whole section stands: the index of its first
 * entry when every one follows the other as planned, else -1. Only a section that stands whole was sent,
 * so only then may the send commit it.
 */
export function findDynamicEntries(
    entries: readonly DynamicEntry[],
    prompt: readonly OpenAIChat[],
): { held: (OpenAIChat | undefined)[]; at: number } {
    const carries = (chat: OpenAIChat | undefined, entry: DynamicEntry) =>
        chat !== undefined &&
        chat.role === entry.role &&
        chat.content === entry.content &&
        chat.name == null &&
        !chat.multimodals?.length;
    const at =
        entries.length === 0
            ? -1
            : prompt.findIndex((_, start) => entries.every((entry, index) => carries(prompt[start + index], entry)));
    if (at !== -1) {
        return { held: entries.map((_, index) => prompt[at + index]), at };
    }
    const claimed = new Set<number>();
    const held = entries.map((entry) => {
        const index = prompt.findIndex((chat, place) => !claimed.has(place) && carries(chat, entry));
        if (index === -1) return undefined;
        claimed.add(index);
        return prompt[index];
    });
    return { held, at };
}

/**
 * The selection without the records under `tags` (`DynamicPlacement.unshownTags`), which the report then
 * lists as left out. A split page whose other fragments stayed keeps those alone.
 */
export function selectionWithoutTags(selected: MemorySelected, tags: DynamicPlacement["unshownTags"]): MemorySelected {
    if (tags.size === 0) return selected;
    const items: MemorySelected["items"] = [];
    const itemFragments: NonNullable<MemorySelected["itemFragments"]>[number][] = [];
    const excluded = selected.excluded.slice();
    const freed = new Map<string, number>();
    selected.items.forEach((item, index) => {
        const fragments = selected.itemFragments?.[index];
        const kept = fragments?.filter(({ tag }) => !tags.has(tag));
        if (kept ? kept.length === 0 : tags.has(itemTag(item))) {
            const { id, kind, lane, tokens } = item;
            excluded.push({ id, kind, lane, reason: "budget" });
            freed.set(lane, (freed.get(lane) ?? 0) + tokens);
            return;
        }
        itemFragments.push(kept);
        if (!kept || kept.length === fragments!.length || !item.slots) {
            items.push(item);
            return;
        }
        const slots = new Set(kept.flatMap((fragment) => fragment.slots));
        items.push({
            ...item,
            slots: { ...item.slots, included: item.slots.included.filter((slot) => slots.has(slot)) },
        });
    });
    return {
        ...selected,
        items,
        ...(selected.itemFragments ? { itemFragments } : {}),
        excluded,
        lanes: selected.lanes.map((lane) =>
            freed.has(lane.lane) ? { ...lane, spent: Math.max(0, lane.spent - freed.get(lane.lane)!) } : lane,
        ),
    };
}
