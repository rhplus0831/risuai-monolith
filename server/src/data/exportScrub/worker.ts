/** Rewrites the credential-free export and selects partial assets in a worker so SQLite and parsing cannot block requests. */
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { selectPartialBackupAssets } from "../../../../shared/backups.ts";
import { secretPaths, writeSecret } from "../../../../shared/llmSecrets.ts";
import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import { isAssetStorageKey } from "../storageKey.ts";
import { collectAssetReferences, decodeNestedAssetJson } from "../upstream/assetReferences.ts";
import type { ExportScrubInput, ExportScrubResult } from "./runner.ts";

export type ExportScrubWorkerMessage = { type: "done"; result: ExportScrubResult } | { type: "error"; message: string };

const { source, output, partial } = workerData as ExportScrubInput;
const post = (message: ExportScrubWorkerMessage) => parentPort!.postMessage(message);

try {
    const staged = new DatabaseSync(source);
    try {
        staged.prepare("DELETE FROM resources WHERE kind = ?").run(RESOURCE_KIND.llmSecrets);
        for (const row of staged.prepare("SELECT id, data FROM resources WHERE kind = ?").all(RESOURCE_KIND.secrets)) {
            let data = JSON.parse(row.data as string);
            for (const path of secretPaths(data, "secrets")) data = writeSecret(data, path, "", "secrets");
            staged
                .prepare("UPDATE resources SET data = ? WHERE kind = ? AND id = ?")
                .run(JSON.stringify(data), RESOURCE_KIND.secrets, row.id);
        }
        staged.prepare("VACUUM INTO ?").run(output);
    } finally {
        staged.close();
    }
    const archived = new DatabaseSync(output);
    let selectedKeys: string[] = [];
    const referenced = new Set<string>();
    try {
        // Like backupTo's copy, the archive is one self-contained rollback-journal database.
        archived.exec("PRAGMA journal_mode = DELETE");
        if (partial) {
            // Select from the exact copy being archived, without reading or normalizing chats.
            const rows = archived
                .prepare("SELECT kind, id, data FROM resources WHERE kind IN (?, ?, ?, ?, ?, ?, ?, ?)")
                .all(
                    RESOURCE_KIND.characters,
                    RESOURCE_KIND.characterVersions,
                    RESOURCE_KIND.personas,
                    RESOURCE_KIND.ui,
                    RESOURCE_KIND.characterOrder,
                    RESOURCE_KIND.presets,
                    RESOURCE_KIND.memoryTranslateMedia,
                    RESOURCE_KIND.secrets,
                );
            selectedKeys = selectPartialBackupAssets(
                rows.map((row) => ({ kind: row.kind as string, data: JSON.parse(row.data as string) })),
            ).map((asset) => asset.key);
        } else {
            // Strings holding JSON objects or arrays are decoded at most twice along a value's path.
            const walk = (input: unknown, mappedKeys: ReadonlySet<string> = new Set()) => {
                const pending: { value: unknown; jsonDepth: number }[] = [{ value: input, jsonDepth: 0 }];
                while (pending.length) {
                    const { value, jsonDepth } = pending.pop()!;
                    if (typeof value === "string") {
                        // Storage permits spaces and punctuation in file names. Only mapped asset
                        // fields establish that a whole string containing prose delimiters is a key.
                        if (isAssetStorageKey(value) && (mappedKeys.has(value) || !/[\s"'<>`{}\[\](),;]/.test(value))) {
                            referenced.add(value);
                        } else {
                            for (const match of value.matchAll(/assets\/[^\s"'<>`{}\[\](),;]+/g)) {
                                const trimmed = match[0].replace(/\.+$/, "");
                                const key = isAssetStorageKey(match[0]) ? match[0] : trimmed;
                                if (isAssetStorageKey(key)) referenced.add(key);
                            }
                        }
                        for (const match of value.matchAll(/\/(?:api\/asset|sw\/img)\/([0-9a-f]+)/gi)) {
                            const key = Buffer.from(match[1], "hex").toString("utf8");
                            if (isAssetStorageKey(key)) referenced.add(key);
                        }
                        const decoded = decodeNestedAssetJson(value, jsonDepth);
                        if (decoded !== undefined) pending.push({ value: decoded, jsonDepth: jsonDepth + 1 });
                    } else if (value && typeof value === "object") {
                        for (const [key, child] of Object.entries(value)) {
                            pending.push({ value: key, jsonDepth });
                            if ((key === "asset" || key === "uri") && isAssetStorageKey(child)) referenced.add(child);
                            else pending.push({ value: child, jsonDepth });
                        }
                    }
                }
            };
            for (const row of archived.prepare("SELECT kind, data FROM resources").iterate()) {
                const data: unknown = JSON.parse(row.data as string);
                const mappedKeys = new Set(
                    collectAssetReferences([{ kind: row.kind as string, data }])
                        // Plugin values are arbitrary text, so the generic walk tokenizes them.
                        .filter((ref) => ref.role !== "plugin" && isAssetStorageKey(ref.key))
                        .map((ref) => ref.key),
                );
                for (const key of mappedKeys) referenced.add(key);
                walk(data, mappedKeys);
            }
            const needles = ["assets/", "/api/asset/", "/sw/img/", "\\u", "\\/"];
            const scanTables: [string, string][] = [
                ["chatMetadata", "meta"],
                ["messages", "data"],
            ];
            if (
                archived
                    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chatRerollAttempts'")
                    .get()
            ) {
                scanTables.push(["chatRerollAttempts", "payload"]);
            }
            for (const [table, column] of scanTables) {
                const filter = needles.map(() => `instr(${column}, ?) > 0`).join(" OR ");
                for (const row of archived
                    .prepare(`SELECT ${column} AS data FROM ${table} WHERE ${filter}`)
                    .iterate(...needles))
                    walk(JSON.parse(row.data as string));
            }
        }
    } finally {
        archived.close();
    }
    post({ type: "done", result: { selectedKeys, referencedKeys: [...referenced].sort() } });
} catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
}
