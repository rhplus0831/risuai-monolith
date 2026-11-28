import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { BUSY_TIMEOUT_MS } from "../resourceStore.ts";

/**
 * Writes a compact copy of the history file `source` to `output`, a path that does not exist yet, with
 * `VACUUM INTO` on a read-only connection of its own, run in the history file worker. The statement reads
 * one snapshot of the file, so a capture the store commits meanwhile on its own connection is wholly in
 * the copy or wholly out of it, and the copy holds only live rows. It keeps the file's `user_version` and
 * auto-vacuum mode; its journal is set to a rollback journal, so it is one self-contained file. Both
 * connections are closed before it answers the copy's size.
 */
export function copyChatHistoryFile(source: string, output: string): { size: number } {
    const live = new DatabaseSync(source, { readOnly: true });
    try {
        live.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
        live.prepare("VACUUM INTO ?").run(output);
    } finally {
        live.close();
    }
    const copy = new DatabaseSync(output);
    try {
        copy.exec("PRAGMA journal_mode = DELETE");
    } finally {
        copy.close();
    }
    return { size: statSync(output).size };
}
