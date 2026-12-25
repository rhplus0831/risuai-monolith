import type { customscript, loreBook, triggerscript } from "../../database.ts";
import { pickHashRand } from "../../hashRand.ts";
import type { DeepReadonly } from "../../readonly.ts";
import type { RPCToolCallContent } from "./host.ts";

// Lists and writes must agree on the names of entries without a label.
export const lorebookName = (entry: Pick<loreBook, "comment" | "content">) =>
    entry.comment || "Unnamed " + pickHashRand(5515, entry.content);
export const scriptName = (script: customscript) =>
    script.comment || "Unnamed " + pickHashRand(5515, script.in + script.out);
export const assetDisplayName = (asset: readonly string[]) =>
    asset[0] || "Unnamed " + pickHashRand(5515, asset[1] + asset[2]);

/** A lore entry as the tools show it, by their names for its fields. */
export const lorebookRow = (entry: Pick<loreBook, "alwaysActive" | "comment" | "content" | "key">) => ({
    alwaysActive: entry.alwaysActive,
    content: entry.content,
    keys: entry.key,
    name: lorebookName(entry),
});
/** The script types a tool call may set: the ones the script editor offers. */
export const SCRIPT_TYPES = ["editdisplay", "editinput", "editoutput", "editprocess", "edittrans", "disabled"];

/** A regex script as the tools show it. */
export const scriptRow = (script: customscript) => ({
    comment: scriptName(script),
    in: script.in,
    out: script.out,
    type: script.type,
    flag: script.flag,
    ableFlag: script.ableFlag,
});

/** The effect whose code the Lua tools read and write, while the first trigger runs Lua. */
export function luaEffect(triggers: DeepReadonly<triggerscript[]> | undefined) {
    const effect = triggers?.[0]?.effect?.[0];
    return effect?.type === "triggerlua" ? effect : undefined;
}

/** The fields a set call gives an entry: every argument but the two that address it. */
export const givenFields = ({ id: _id, name: _name, ...fields }: Record<string, unknown>) =>
    Object.keys(fields).filter((field) => fields[field] !== undefined);

/** The fields a write sets, as the question to the user names them. */
export const fieldList = (fields: readonly string[]) => (fields.length > 0 ? `: ${fields.join(", ")}` : "");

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

/**
 * A missing name (-1) permits creation. A repeated name cannot identify a write target, and `refuse` can turn the
 * write of the entry it found down, `missing` the creation of one.
 */
export function namedEntryIndex<T>(
    name: string,
    entries: readonly T[] | undefined,
    displayName: (entry: NoInfer<T>) => string,
    refuse?: (entry: NoInfer<T>) => RPCToolCallContent[] | null,
    missing?: () => RPCToolCallContent[] | null,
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
    if (index === -1) return missing?.() ?? index;
    return refuse?.(entries![index]) ?? index;
}
