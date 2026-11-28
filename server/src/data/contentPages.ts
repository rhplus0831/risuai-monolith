import { createHash } from "node:crypto";

/**
 * Content pages: the one rule by which the checkpoint store (`checkpointStore.ts`) and the chat history
 * store (`chatHistoryStore.ts`) cut a run of rows (a chat's messages, or one memory record kind's rows)
 * into pages addressed by the SHA-256 of their text. A page's text is a JSON array of its rows' texts as
 * the store transforms them (`rowText`), so the two stores cut the same rows at the same places and a
 * chat that only grew shares every page but its last with an earlier copy of it.
 */

/** A page holds at most this many rows. */
export const MAX_PAGE_ROWS = 64;
/** A page ends at the row that brings its counted bytes to this many or more. */
export const MAX_PAGE_BYTES = 1024 * 1024;

/** A page's address: the SHA-256 of its text as UTF-8, in hex. */
export function contentPageHash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Cuts rows, taken one at a time, into content pages, hands each page's text to `putPage` (which stores
 * it and returns its hash), and returns the pages' hashes in order. A page ends after the row whose id's
 * SHA-256 first byte is a multiple of 16, after `MAX_PAGE_ROWS` rows, or after the row that brings the
 * UTF-8 bytes of its row texts (without the array's brackets and commas) to `MAX_PAGE_BYTES`; the cut
 * includes that row. The row texts of the page being cut are all this holds in memory.
 */
export function cutRowPages(
    rows: Iterable<{ id: string; data: string }>,
    rowText: (data: string) => string,
    putPage: (text: string) => string,
): string[] {
    const pages: string[] = [];
    let rowTexts: string[] = [];
    let pageBytes = 0;
    for (const row of rows) {
        const text = rowText(row.data);
        rowTexts.push(text);
        pageBytes += Buffer.byteLength(text, "utf8");
        // Id anchors keep later pages stable when a nearby row changes.
        if (
            createHash("sha256").update(row.id, "utf8").digest()[0] % 16 === 0 ||
            rowTexts.length >= MAX_PAGE_ROWS ||
            pageBytes >= MAX_PAGE_BYTES
        ) {
            pages.push(putPage("[" + rowTexts.join(",") + "]"));
            rowTexts = [];
            pageBytes = 0;
        }
    }
    if (rowTexts.length) {
        pages.push(putPage("[" + rowTexts.join(",") + "]"));
    }
    return pages;
}
