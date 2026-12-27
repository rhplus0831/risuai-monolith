import type { loreBook } from "../storage/database.svelte";

/**
 * The key a folder's entries name in `folder`, or null when `book` is not a folder or has no key
 * (imports and old data): such a folder owns no entries, and its empty key never means the root.
 */
export function folderKey(book: loreBook): string | null {
    return book.mode === "folder" && typeof book.key === "string" && book.key !== "" ? book.key : null;
}

/**
 * Folder keys still reachable from the root of `list` without `book`. A duplicated lorebook can
 * hold the same folder key on another live root or branch.
 */
export function shownFolderKeysWithout(list: readonly loreBook[], book: loreBook): Set<string> {
    const others = list.filter((other) => other !== book && folderKey(other) !== null);
    const shown = new Set<string>();
    for (let size = -1; size < shown.size;) {
        size = shown.size;
        for (const other of others) {
            if (!other.folder || shown.has(other.folder)) shown.add(other.key);
        }
    }
    return shown;
}

/**
 * Returns `book` and all descendant folders/entries reachable through non-empty folder keys,
 * guarding against cyclic folder references. Any descendant folder key listed in `keptKeys`
 * is not expanded, keeping entries still shown by another live folder intact.
 */
export function getLoreBookSubtree(
    lore: readonly loreBook[],
    book: loreBook,
    keptKeys?: ReadonlySet<string>,
): Set<loreBook> {
    const removed = new Set<loreBook>([book]);
    const rootKey = folderKey(book);
    const folders = rootKey !== null && !keptKeys?.has(rootKey) ? [rootKey] : [];
    const visited = new Set<string>();

    while (folders.length > 0) {
        const key = folders.pop()!;
        if (visited.has(key)) continue;
        visited.add(key);

        for (const item of lore) {
            if (item.folder !== key) continue;
            removed.add(item);
            const childKey = folderKey(item);
            if (childKey !== null && !keptKeys?.has(childKey)) folders.push(childKey);
        }
    }

    return removed;
}
