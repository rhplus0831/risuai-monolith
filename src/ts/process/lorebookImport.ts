import { v4 } from "uuid";
import type { loreBook } from "../../../shared/database.ts";
import { ModuleShapeError, upgradeLorebook } from "../../../shared/modules.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";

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

/**
 * `rows` as they can be appended to `list`: a folder key or an id that `list` already has is renewed, with
 * the members and links in `rows` that name it. Deleting a folder removes every row that names its key,
 * so a second copy of a folder must not share the key of the first.
 */
export function renewClashingLoreKeys(list: DeepReadonly<loreBook[]>, rows: readonly loreBook[]): loreBook[] {
    const listKeys = new Set(list.flatMap((row) => (row.mode === "folder" ? [row.key, row.folder] : [row.folder])));
    const listIds = new Set(list.map((row) => row.id));
    const keys = new Map<string, string>();
    const ids = new Map<string, string>();
    for (const { mode, key } of rows) {
        if (mode === "folder" && key && listKeys.has(key)) keys.set(key, "\uf000folder:" + v4());
    }
    return rows.map((row) => {
        const { mode, key, folder, id } = row;
        // A link names an entry before it, so one that stands before the copy keeps naming the original.
        if (mode !== "child" && id && listIds.has(id) && !ids.has(id)) ids.set(id, v4());
        const next = { ...row };
        if (mode === "folder") next.key = keys.get(key) ?? key;
        if (folder) next.folder = keys.get(folder) ?? folder;
        if (id) next.id = ids.get(id) ?? id;
        return next;
    });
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
