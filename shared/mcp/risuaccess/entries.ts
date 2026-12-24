import type { customscript, loreBook } from "../../database.ts";
import { pickHashRand } from "../../hashRand.ts";
import type { RPCToolCallContent } from "./host.ts";

// Lists and writes must agree on the names of entries without a label.
export const lorebookName = (entry: Pick<loreBook, "comment" | "content">) =>
    entry.comment || "Unnamed " + pickHashRand(5515, entry.content);
export const scriptName = (script: customscript) =>
    script.comment || "Unnamed " + pickHashRand(5515, script.in + script.out);
export const assetDisplayName = (asset: readonly string[]) =>
    asset[0] || "Unnamed " + pickHashRand(5515, asset[1] + asset[2]);

/**
 * The character a name stands for among the active ones that have it (`named`). Several cannot identify one, so the
 * lookup throws, and the tool answers that. An archived group counts only when no character has the name.
 */
export function onlyCharacterNamed<T extends { type?: unknown }>(name: string, named: readonly T[]): T | undefined {
    const characters = named.filter((char) => char.type !== "group");
    if (characters.length > 1) {
        throw new Error(
            `The name "${name}" is ambiguous. Use the character's ID from risu-list-characters, or an empty ID for the current character.`,
        );
    }
    return characters[0] ?? named[0];
}

/** A missing name (-1) permits creation. A repeated name cannot identify a write target. */
export function namedEntryIndex<T>(
    name: string,
    entries: readonly T[] | undefined,
    displayName: (entry: T) => string,
): number | RPCToolCallContent[] {
    let index = -1;
    for (const [i, entry] of (entries ?? []).entries()) {
        if (displayName(entry) !== name) continue;
        if (index !== -1) {
            return [
                {
                    type: "text",
                    text: `Error: The name "${name}" is ambiguous. Give the entries unique names in the editor first.`,
                },
            ];
        }
        index = i;
    }
    return index;
}
