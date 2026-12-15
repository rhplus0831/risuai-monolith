import type { LoreActive } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { loreCacheApplies, type PromptItem } from "../../../shared/prompt.ts";

/**
 * Where the lorebook entries of a `lorebook` card go when `PromptSettings.loreCacheMode` is in effect.
 * A keyword that turns an entry on or off changes the card, and with it everything a provider cached
 * after the card. Entries that can come and go are therefore sent in one entry right before the latest
 * user turn (the tail), where a change costs only their own tokens. Pure: nothing here reads or writes
 * state, and no entry is rendered here, since CBS can have side effects and assembly rendered each once.
 */

/** The fixed pair of lines around the tail's texts, which labels them for the model after the history. */
const TAIL_OPEN = "<Active Lorebook Entries>";
const TAIL_CLOSE = "</Active Lorebook Entries>";

/**
 * The placement in effect for a send: `"split"` when the preset asks for it and its `template` allows
 * it (`loreCacheApplies`). The caller asks only while that template is the one assembly uses.
 * `"snapshot"` is not implemented and acts as off, like a missing or unknown value.
 */
export function loreCachePlacement(
    setting: unknown,
    template: readonly PromptItem[] | null | undefined,
): "split" | null {
    return setting === "split" && loreCacheApplies(template) ? "split" : null;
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
    /** The entry to send right before the latest user turn; null when no moved entry has text. */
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
