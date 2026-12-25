import { alertError, alertNormal, alertStore, alertWait, alertMd, alertConfirm } from "../alert";
import { buildBackupInventory, type BackupInventory } from "../storage/snapshots.svelte";
import { language } from "src/lang";
import { type BackupArchiveManifest, RESOURCE_KIND } from "../../../shared/resources.ts";
import { backupImageReferences, selectPartialBackupAssets } from "../../../shared/backups.ts";
import {
    exportBackup,
    importBackup,
    isGatewayFailureStatus,
    ResourceEpochMismatchError,
    ResourceRequestError,
} from "../storage/resourceClient";
import { waitForResourceFlush } from "../storage/resourceFlushWait";
import { reloadKeepingTexts } from "../storage/editorDraftGuard.svelte";
import { flushResources, refusedItems } from "../storage/resourceSync.svelte";
import { findCharacter } from "../storage/characterStore.svelte";
import { chatEntry } from "../storage/chatStore.svelte";
import type { UpstreamExportCounts, UpstreamExportReport } from "../../../shared/upstreamExportReport.ts";
import { streamToFile } from "./streamToFile";

/**
 * Local backup archives, built and restored by the server (`/api/backups/export` and `/import`):
 * a `manifest.json` record, the resource database snapshot (`resources.sqlite`), and the assets under
 * their logical keys. Any other archive (an upstream RisuAI backup holding `database.risudat`, or one
 * of this app's from before this format) is restored through the upstream import
 * (`upstreamBackupClient.ts`). `SaveUpstreamLocalBackup` saves the other way: a `.bin` upstream RisuAI
 * restores.
 */

type AssetInfo = { charName: string; assetName: string };

/**
 * Full-backup missing warnings cover this tab's character/group images and emotions, character
 * additional/VITS/card assets, selected user icon, background, and image generation references. Other resource references are
 * outside this inventory; the server's full export includes every asset that resolves to a regular
 * file within the archive's size limit and lists the rest as missing.
 */
function referencedAssets(db: BackupInventory): Map<string, AssetInfo> {
    const assetMap = new Map<string, AssetInfo>();
    for (const char of db.characters ?? []) {
        if (!char) continue;
        const charName = char.name ?? "Unknown Character";

        if (char.image) assetMap.set(char.image, { charName: charName, assetName: "Main Image" });

        if (char.emotionImages) {
            for (const em of char.emotionImages) {
                if (em && em[1]) assetMap.set(em[1], { charName: charName, assetName: em[0] });
            }
        }
        if (char.type !== "group") {
            if (char.additionalAssets) {
                for (const em of char.additionalAssets) {
                    if (em && em[1]) assetMap.set(em[1], { charName: charName, assetName: em[0] });
                }
            }
            if (char.vits) {
                const keys = Object.keys(char.vits.files);
                for (const key of keys) {
                    const vit = char.vits.files[key];
                    if (vit) assetMap.set(vit, { charName: charName, assetName: key });
                }
            }
            if (char.ccAssets) {
                for (const asset of char.ccAssets) {
                    if (asset && asset.uri) assetMap.set(asset.uri, { charName: charName, assetName: asset.name });
                }
            }
        }
    }
    if (db.userIcon) {
        assetMap.set(db.userIcon, { charName: "User Settings", assetName: "User Icon" });
    }
    if (db.customBackground) {
        assetMap.set(db.customBackground, { charName: "User Settings", assetName: "Custom Background" });
    }
    for (const { key } of backupImageReferences(db)) {
        assetMap.set(key, {
            charName: language.imageGeneration,
            assetName: language.upstreamImport.roles.imageReference,
        });
    }
    return assetMap;
}

/**
 * Labels only: `shared/backups.ts` owns the categories and `server/src/routes/backups.ts` selects
 * from the archived snapshot. A manifest key absent from this tab's inventory remains "Unknown Asset".
 */
function partialAssets(db: BackupInventory): Map<string, AssetInfo> {
    const assetMap = new Map<string, AssetInfo>();
    const entries = selectPartialBackupAssets([
        ...(db.characters ?? []).map((data) => ({ kind: RESOURCE_KIND.characters, data })),
        { kind: RESOURCE_KIND.personas, data: db.personas },
        { kind: RESOURCE_KIND.ui, data: { customBackground: db.customBackground } },
        { kind: RESOURCE_KIND.characterOrder, data: db.characterOrder },
        { kind: RESOURCE_KIND.presets, data: db.botPresets },
        { kind: RESOURCE_KIND.memoryTranslateMedia, data: { NAIImgConfig: db.NAIImgConfig } },
        { kind: RESOURCE_KIND.secrets, data: { wavespeedImage: db.wavespeedImage } },
    ]);
    for (const { key, owner, role } of entries) {
        const labels: Record<typeof role, AssetInfo> = {
            profile: { charName: owner || "Unknown Character", assetName: "Profile Image" },
            persona: { charName: "Persona", assetName: `${owner} Icon` },
            background: { charName: "User Settings", assetName: "Custom Background" },
            imageReference: {
                charName: language.imageGeneration,
                assetName: language.upstreamImport.roles.imageReference,
            },
            folder: { charName: "Folder", assetName: `${owner} Folder Image` },
            folderFile: { charName: "Folder", assetName: `${owner} Folder Image File` },
            preset: { charName: "Preset", assetName: `${owner} Preset Image` },
        };
        assetMap.set(key, labels[role]);
    }
    return assetMap;
}

/** The chunks received so far, and how many bytes must arrive before reading them gets any further. */
type ArchiveHead = { chunks: Uint8Array[]; bytes: number; needed: number };

/** The first `length` bytes of `chunks`, which hold at least that many. */
function joinHead(chunks: Uint8Array[], length: number): Uint8Array<ArrayBuffer> {
    const joined = new Uint8Array(length);
    let filled = 0;
    for (const chunk of chunks) {
        if (filled === length) break;
        const part = chunk.subarray(0, length - filled);
        joined.set(part, filled);
        filled += part.length;
    }
    return joined;
}

/**
 * Reads the manifest (the first record: name length, name, data length, data) from the head of the
 * archive stream; undefined until all of it has arrived. Each length read raises `needed`, and the
 * chunks are joined only once that many bytes are there: at most three times in all (the shortest
 * record, then through the data length, then the whole record), however the stream is split.
 */
function tryReadManifest(head: ArchiveHead): BackupArchiveManifest | undefined {
    while (head.bytes >= head.needed) {
        const record = joinHead(head.chunks, head.needed);
        const view = new DataView(record.buffer);
        const dataStart = 8 + view.getUint32(0, true);
        if (record.length < dataStart) {
            head.needed = dataStart;
            continue;
        }
        const dataEnd = dataStart + view.getUint32(dataStart - 4, true);
        if (record.length < dataEnd) {
            head.needed = dataEnd;
            continue;
        }
        return JSON.parse(new TextDecoder().decode(record.subarray(dataStart, dataEnd))) as BackupArchiveManifest;
    }
    return undefined;
}

/**
 * Flushes changes, asks the server for an archive, and streams it to a file. Returns the manifest
 * with the flush's discarded and refused keys: the archive holds the server's copy of those,
 * so the success report says which local changes it lacks.
 */
async function downloadArchive(
    label: string,
    partial?: boolean,
): Promise<{ manifest: BackupArchiveManifest; discarded: string[]; refused: string[] } | null> {
    alertWait(`${label}...`);
    let discarded: string[];
    let refused: string[];
    try {
        ({ discarded, refused } = await waitForResourceFlush(flushResources()));
    } catch (error) {
        alertError(`Could not save your latest changes before the backup: ${error}`);
        return null;
    }
    const response = await exportBackup(partial);
    // Read from the stream head (written by the chunk callback), which is dropped once the manifest is read.
    const read: { head: ArchiveHead | null; manifest?: BackupArchiveManifest } = {
        head: { chunks: [], bytes: 0, needed: 8 },
    };
    const name = backupFileName(partial ? "metatron-partial-backup" : "metatron-backup");
    const saved = await streamToFile(response, label, name, (value) => {
        if (!read.head) return;
        read.head.chunks.push(value);
        read.head.bytes += value.length;
        read.manifest = tryReadManifest(read.head);
        if (read.manifest !== undefined) read.head = null;
    });
    return saved && read.manifest ? { manifest: read.manifest, discarded, refused } : null;
}

/**
 * Uses the refusal banner's chat/order labels (`src/ts/storage/resourceSync.svelte.ts` `refusedItems`),
 * falling back to ids or unmatched report keys. Refused keys returned by a successful flush do not
 * stop the backup; the warning says it holds the server's copy without those local changes.
 * A snapshot supplies its own introduction because it is not an archive file.
 */
export function backupRefusedNote(refused: string[], intro = language.backupRefusedChanges): string {
    if (refused.length === 0) return "";
    const labels = new Map<string, string>();
    for (const item of refusedItems()) {
        if (item.kind === "chat" || item.kind === "order") {
            const characterName = findCharacter(item.chaId)?.name || item.chaId;
            if (item.kind === "order") {
                labels.set(`chats/${item.chaId}`, language.refusedData.orderLabel(characterName));
            } else {
                const entry = chatEntry(item);
                labels.set(
                    `chats/${item.chaId}/${item.chatId}`,
                    entry
                        ? language.refusedData.chatLabel(entry.name || item.chatId, characterName)
                        : language.refusedData.deletedChat(characterName, item.chatId),
                );
            }
        }
    }
    return [intro, ...refused.map((key) => `- ${labels.get(key) ?? key}`)].join("\n");
}

/**
 * Discarded/refused flush warnings and the note that the file has no API keys precede missing assets, or
 * accompany success when none are missing.
 * A discarded edit was replaced by another writer's server copy; a key absent from the inventory is
 * "Unknown Asset". `src/ts/alert.ts` keeps reload notices in a separate store.
 */
function reportMissing(
    missing: string[],
    assetMap: Map<string, AssetInfo>,
    intro: string,
    discarded: string[],
    refused: string[],
) {
    const saveNote = [
        discarded.length > 0 ? language.backupDiscardedChanges : "",
        backupRefusedNote(refused),
        language.backupNoKeys,
    ]
        .filter(Boolean)
        .join("\n\n");
    if (missing.length === 0) {
        alertNormal(`Success\n\n${saveNote}`);
        return;
    }
    let message = `${saveNote}\n\n${intro}`;
    for (const key of missing) {
        const assetInfo = assetMap.get(key);
        if (assetInfo) {
            message += `* **${assetInfo.assetName}** (from *${assetInfo.charName}*)  \n  *File: ${key}*\n`;
        } else {
            message += `* **Unknown Asset**  \n  *File: ${key}*\n`;
        }
    }
    alertMd(message);
}

/** The longest record name an archive holds (`server/src/data/archive.ts`). */
const MAX_RECORD_NAME_BYTES = 4096;

/**
 * The name of an archive's first record, or null when the file does not start with a readable record
 * header (or cannot be read): `manifest.json` for this app's version-2 archives.
 */
export async function readFirstRecordName(file: Blob): Promise<string | null> {
    let head: Uint8Array;
    try {
        head = new Uint8Array(await file.slice(0, 4 + MAX_RECORD_NAME_BYTES).arrayBuffer());
    } catch {
        return null;
    }
    if (head.length < 4) {
        return null;
    }
    const length = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0, true);
    if (length === 0 || 4 + length > head.length) {
        return null;
    }
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(4, 4 + length));
    } catch {
        return null;
    }
}

/**
 * A full archive of the server's resource snapshot and every server asset that is a regular file
 * within the size limit (the rest are listed as missing), inlays included
 * (`server/src/routes/backups.ts`). The tab's missing-asset inventory is captured before the flush
 * in `downloadArchive` and compared with the returned manifest, rather than rebuilt from the archived
 * resource snapshot. The report includes the manifest's missing keys and inventoried references
 * absent from its assets, along with discarded/refused keys returned by the successful flush.
 */
export async function SaveLocalBackup() {
    try {
        const assetMap = referencedAssets(buildBackupInventory());
        const result = await downloadArchive("Saving local Backup");
        if (!result) {
            return;
        }
        const stored = new Set(result.manifest.assets);
        const missing = new Set(result.manifest.missing);
        for (const key of assetMap.keys()) {
            if (key.startsWith("assets/") && !stored.has(key)) missing.add(key);
        }
        reportMissing(
            [...missing],
            assetMap,
            "Backup Successful, but the following assets were missing and skipped:\n\n",
            result.discarded,
            result.refused,
        );
    } catch (error) {
        console.error(error);
        alertError(`Backup failed: ${error}`);
    }
}

/**
 * Both `partialBackupFirstConfirm` and `partialBackupSecondConfirm` must be accepted before flushing
 * and requesting `{ partial: true }`. The resource snapshot is retained; only assets are restricted,
 * by `shared/backups.ts` `selectPartialBackupAssets` on the server's archived copy
 * (`server/src/routes/backups.ts`). The tab's `partialAssets` labels the manifest's missing entries.
 */
export async function SavePartialLocalBackup() {
    // First confirmation: Explain the difference from regular backup
    const firstConfirm = await alertConfirm(language.partialBackupFirstConfirm);

    if (!firstConfirm) {
        return;
    }

    // Second confirmation: Final warning about not saving assets
    const secondConfirm = await alertConfirm(language.partialBackupSecondConfirm);

    if (!secondConfirm) {
        return;
    }

    try {
        const assetMap = partialAssets(buildBackupInventory());
        const result = await downloadArchive("Saving partial local backup", true);
        if (!result) {
            return;
        }
        reportMissing(
            result.manifest.missing,
            assetMap,
            language.partialBackupImagesMissing + "\n\n",
            result.discarded,
            result.refused,
        );
    } catch (error) {
        console.error(error);
        alertError(`Backup failed: ${error}`);
    }
}

/** How many missing assets the RisuAI-compatible backup's report lists by name. */
const UPSTREAM_EXPORT_MISSING_SHOWN = 20;

/**
 * The confirmation for `shared/upstreamExportReport.ts`: counts, localized codes with counts/name
 * examples, the first 20 missing assets by owner/role, and discarded/refused flush warnings that the
 * archive holds the server's copy. Ends with "Download it now?"; only yes starts the download.
 */
function upstreamExportReportText(report: UpstreamExportReport, discarded: string[], refused: string[]): string {
    const text = language.upstreamExport;
    const lines: string[] = [text.intro, ""];
    for (const key of Object.keys(text.counts) as (keyof UpstreamExportCounts)[]) {
        lines.push(`${text.counts[key]}: ${report.counts[key]}`);
    }
    const entries = (
        title: string,
        list: UpstreamExportReport["converted"] | UpstreamExportReport["excluded"],
        labels: Record<string, string>,
    ) => {
        if (list.length === 0) {
            return;
        }
        lines.push("", title);
        for (const entry of list) {
            const examples =
                entry.examples.length > 0 ? ` (${language.upstreamImport.examples} ${entry.examples.join(", ")})` : "";
            lines.push(`- ${labels[entry.code] ?? entry.code}: ${entry.count}${examples}`);
        }
    };
    entries(text.convertedTitle, report.converted, text.converted);
    entries(text.excludedTitle, report.excluded, text.excluded);
    const pages = report.excluded.find((entry) => entry.code === "memory-pages")?.count ?? 0;
    const threads = report.excluded.find((entry) => entry.code === "memory-threads")?.count ?? 0;
    if (pages > 0 || threads > 0) {
        lines.push("", text.memoryOmitted(pages, threads));
    }
    if (report.pluginDataKept) {
        lines.push("", text.pluginDataKept);
    }
    if (report.missing.length > 0) {
        lines.push("", text.missingTitle);
        for (const asset of report.missing.slice(0, UPSTREAM_EXPORT_MISSING_SHOWN)) {
            const owner = asset.owner || language.upstreamImport.settingOwner;
            lines.push(`- ${owner}: ${language.upstreamImport.roles[asset.role] ?? asset.role} (${asset.key})`);
        }
        if (report.missing.length > UPSTREAM_EXPORT_MISSING_SHOWN) {
            lines.push(language.upstreamImport.missingMore(report.missing.length - UPSTREAM_EXPORT_MISSING_SHOWN));
        }
    }
    if (discarded.length > 0) {
        lines.push("", language.backupDiscardedChanges);
    }
    if (refused.length > 0) {
        lines.push("", backupRefusedNote(refused));
    }
    lines.push("", text.downloadQuestion);
    return lines.join("\n");
}

/** The file name (without `.bin`) of a backup made at `date`: `<kind>-YYYY-MM-DD`, local time. */
export function backupFileName(kind: string, date: Date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${kind}-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * A RisuAI-compatible backup: a `.bin` upstream RisuAI's "Load Backup" restores. Asks whether to
 * include the API keys (every key, the auxiliary services', the characters' TTS keys, and the MCP
 * OAuth secrets included; No is recommended). A failed flush stops preparation; discarded/refused
 * edits appear as warnings. The server prepares one copy of the store with this tab's selection
 * and open chat (`src/ts/drive/upstreamBackupClient.ts`). A yes to the report streams the download
 * to `RisuAI-backup-<date>.bin`; a declined report cancels the prepared export. The file carries no
 * manifest; nothing is read from the stream.
 */
export async function SaveUpstreamLocalBackup() {
    const includeSecrets = await alertConfirm(language.upstreamExport.includeKeys);
    alertWait(language.upstreamExport.preparing);
    let discarded: string[];
    let refused: string[];
    try {
        ({ discarded, refused } = await waitForResourceFlush(flushResources()));
    } catch (error) {
        alertError(`Could not save your latest changes before the backup: ${error}`);
        return;
    }
    // Loaded only for this path, as the upstream import is.
    const client = await import("./upstreamBackupClient");
    /** The alert text for a refusal (the server's reason) or another failure. */
    const failureText = (error: unknown) =>
        error instanceof client.UpstreamExportRequestError
            ? (error.serverError ?? language.upstreamExport.requestFailed(error.status))
            : `Backup failed: ${error instanceof Error ? error.message : String(error)}`;
    let prepared: Awaited<ReturnType<typeof client.prepareUpstreamExport>>;
    try {
        prepared = await client.prepareUpstreamExport(client.tabExportRequest(includeSecrets));
    } catch (error) {
        console.error(error);
        alertError(failureText(error));
        return;
    }
    if (!(await alertConfirm(upstreamExportReportText(prepared.report, discarded, refused)))) {
        void client.cancelUpstreamExport(prepared.token);
        return;
    }
    try {
        alertWait(`${language.upstreamExport.downloading}...`);
        const response = await client.downloadUpstreamExport(prepared.token);
        if (!(await streamToFile(response, language.upstreamExport.downloading, backupFileName("RisuAI-backup")))) {
            return;
        }
    } catch (error) {
        console.error(error);
        alertError(failureText(error));
        return;
    }
    alertNormal(language.upstreamExport.success);
}

/**
 * The alert for a failed restore upload. A 413 without the server's JSON text came from a proxy or
 * tunnel in front of the server. A lost answer (a dispatched request without an answer, or a
 * gateway status without the server's text, such as a proxy's timeout) is not a failure: the server
 * validates the whole archive before it answers and may finish the restore after the tab stopped
 * waiting, so the tab says to reload and check. The server's own answers, a plain-text 500 included,
 * and a request that failed before it was sent show as they are.
 */
function restoreErrorText(error: unknown): string {
    if (error instanceof ResourceRequestError && error.serverError === null) {
        if (error.status === 413) {
            return language.uploadRefusedByProxy;
        }
        if ((error.status === 0 && !error.notSent) || isGatewayFailureStatus(error.status)) {
            return language.backupRestoreUnconfirmed;
        }
    }
    return error instanceof Error ? error.message : String(error);
}

/**
 * Restores a local backup archive through the server: it replaces every resource, adds the archive's
 * assets that are missing (existing files are kept, except that a damaged content-named file is
 * repaired when the archive's copy has its expected bytes), then the app reloads. An archive whose first
 * record is not `manifest.json` goes to the upstream RisuAI import, which shows its report first.
 */
export function LoadLocalBackup() {
    try {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".bin";
        input.onchange = async () => {
            if (!input.files || input.files.length === 0) {
                input.remove();
                return;
            }
            const file = input.files[0];
            input.remove();

            if ((await readFirstRecordName(file)) !== "manifest.json") {
                // Loaded only for this path (it brings the selection and report modules).
                const { restoreUpstreamBackup } = await import("./upstreamBackupClient");
                await restoreUpstreamBackup(file);
                return;
            }
            alertWait("Restoring local Backup...");
            try {
                await importBackup(file);
            } catch (error) {
                if (error instanceof ResourceEpochMismatchError) {
                    // The server data changed since this tab loaded it; reload and try again.
                    await reloadKeepingTexts();
                    return;
                }
                console.error(error);
                alertError(restoreErrorText(error));
                return;
            }
            alertStore.set({
                type: "wait",
                msg: `Success, Refreshing your app.\n\n${language.backupKeysCleared}`,
            });
            await reloadKeepingTexts();
        };

        input.click();
    } catch (error) {
        console.error(error);
        alertError("Failed, Is file corrupted?");
    }
}
