import type { loreBook } from "../../../shared/database.ts";
import { ModuleShapeError, upgradeLorebook } from "../../../shared/modules.ts";

/**
 * Prepare incoming file entries only. Activation splits the keys and trims content, and the
 * editor reads the name's length. Older exports can omit a name or keys. Refuse an unreadable
 * entry before appending any rows.
 */
export function prepareLorebookImport(entries: readonly unknown[]): loreBook[] {
    return upgradeLorebook(entries).map((entry, index) => {
        const { key = "", secondkey = "", comment = "" } = entry;
        if ([entry.content, key, secondkey, comment].some((value) => typeof value !== "string")) {
            throw new ModuleShapeError(`lorebook[${index}] must have string content, keys and comment`);
        }
        return { ...entry, key, secondkey, comment };
    });
}

/** Reads a Risu export or external lorebook for any editor. A malformed file returns null. */
export function readLorebookFile(data: Uint8Array): loreBook[] | null {
    try {
        const file = JSON.parse(Buffer.from(data).toString("utf-8"));
        if (file.type === "risu") {
            return Array.isArray(file.data) ? prepareLorebookImport(file.data) : null;
        }
        if (!file.entries || typeof file.entries !== "object") return null;
        return prepareLorebookImport(convertExternalLorebook(file.entries));
    } catch {
        return null;
    }
}

/** Accepted external lore entry fields and alternate names used during conversion. */
interface CCLorebook {
    key: string[];
    comment: string;
    content: string;
    order: number;
    constant: boolean;
    name: string;
    keywords: string[];
    priority: number;
    entry: string;
    secondary_keys: string[];
    selective: boolean;
    forceActivation: boolean;
    keys: string[];
    displayName: string;
    text: string;
    contextConfig?: {
        budgetPriority: number;
        prefix: string;
        suffix: string;
    };
}

/** Converts external entry aliases to normal lore entries; absent fields use empty strings, zero, or false. */
export function convertExternalLorebook(entries: { [key: string]: CCLorebook }) {
    const lore: loreBook[] = [];
    for (const currentLore of Object.values(entries)) {
        if (!currentLore || typeof currentLore !== "object" || Array.isArray(currentLore)) {
            throw new ModuleShapeError("A lorebook entry must be an object");
        }
        lore.push({
            key: currentLore.key
                ? currentLore.key.join(", ")
                : currentLore.keys
                  ? currentLore.keys.join(", ")
                  : currentLore.keywords
                    ? currentLore.keywords.join(", ")
                    : "",
            insertorder: currentLore.order ?? currentLore.priority ?? currentLore?.contextConfig?.budgetPriority ?? 0,
            comment: currentLore.comment || currentLore.name || currentLore.displayName || "",
            content: currentLore.content || currentLore.entry || currentLore.text || "",
            mode: "normal",
            alwaysActive: currentLore.constant ?? currentLore.forceActivation ?? false,
            secondkey: currentLore.secondary_keys ? currentLore.secondary_keys.join(", ") : "",
            selective: currentLore.selective ?? false,
        });
    }
    return lore;
}
