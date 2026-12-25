import { downloadFile } from "../globalApi.svelte";
import { language } from "src/lang";
import { alertConfirm, alertError, refusedDrafts } from "../alert";
import { chatReadRevision, heldMessageById } from "./chatStore.svelte";
import { JOURNAL_ENTRY_TTL_MS, pageDraftJournal, type ComposerRecovery, type DraftEntry } from "./draftJournal";
import { isJournalEligible } from "./journalEligibility";
import type { RecoveryApplyAttempt } from "./journalRecovery";
import { getResourceEpoch, readRefs } from "./resourceClient";

/**
 * Reactive view of src/ts/storage/draftJournal.ts listDrafts; the journal remains durable authority.
 * Record drafts are filtered through src/ts/storage/journalEligibility.ts, and entries omit expired
 * rows and tag other epochs. While drafts remain, a 60 s timer removes expired rows from the view,
 * notice and Settings without reloading. A displaced send seen in the loaded target chat is retired
 * only after a server row read confirms its user message, keeping its inlay claims until then.
 */

let drafts = $state.raw<DraftEntry[]>([]);
let epoch = $state("");
let now = $state(Date.now());
let isOpen = $state(false);
let refreshing = $state(false);
/** Journal rows recovery could not settle yet; they are neither installed nor listed as drafts. */
let waiting = $state(0);
/**
 * Drafts applied and saved whose source stays, because its delete or the filing of its skipped items
 * failed, with that reason. Apply stays off for them while the page lives.
 */
let applied = $state.raw(new Map<string, string>());
/** Save receipts belong to this page; export always reads the original journal entry. */
export const recoveryApplyAttempts = new Map<string, RecoveryApplyAttempt>();
export function forgetRecoveryAttempt(id: string) {
    recoveryApplyAttempts.get(id)?.content?.release();
    recoveryApplyAttempts.delete(id);
}
let timer: ReturnType<typeof setInterval> | undefined;
let refreshVersion = 0;
let activeRefreshes = 0;

export function composerDraftLanded(entry: ComposerRecovery): boolean {
    const [chaId, chatId] = entry.chatKey.split("\u0000");
    return heldMessageById({ chaId, chatId }, entry.value.userMessageId)?.role === "user";
}

const entries = $derived(
    drafts.map((entry) => ({ ...entry, otherEpoch: entry.scope !== "composer" && entry.epoch !== epoch })),
);

/**
 * Oldest change first, so that applying from top to bottom repeats the changes in their order. Of the same moment, what
 * the others need comes first: a character, its chats and, of a chat's row filed in two parts, the part already sent.
 */
function inOrder(a: DraftEntry, b: DraftEntry): number {
    const place = ({ scope, layers }: DraftEntry) =>
        scope === "record" ? 0 : scope === "order" ? 3 : scope === "chat" && (layers.resend || layers.refused) ? 1 : 2;
    return (a.changedAt ?? a.createdAt) - (b.changedAt ?? b.createdAt) || place(a) - place(b);
}

/** Mirror evidence starts a detached read; it cannot retire durable intent or its attachment claims. */
async function retireConfirmedComposerDraft(entry: ComposerRecovery, signal: AbortSignal): Promise<void> {
    const [chaId, chatId] = entry.chatKey.split("\u0000");
    const expectedEpoch = getResourceEpoch();
    let revision = chatReadRevision({ chaId, chatId });
    if (!revision) return;
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const read = await readRefs([], {
                chatRows: [
                    { characterId: chaId, id: chatId, revision, messageIds: [entry.value.userMessageId], meta: [] },
                ],
                signal,
            });
            if (
                signal.aborted ||
                read.epoch !== expectedEpoch ||
                getResourceEpoch() !== expectedEpoch ||
                !drafts.includes(entry)
            )
                return;
            const answer = read.chatRows?.find((row) => row.characterId === chaId && row.id === chatId);
            if (!answer) return;
            if ("moved" in answer) {
                if (answer.revision === null) return;
                revision = answer.revision;
                continue;
            }
            if (
                answer.revision === revision &&
                answer.rows.some((row) => row.id === entry.value.userMessageId && row.message.role === "user")
            )
                await recoveryDrafts.remove(entry.id);
            return;
        }
    } catch {
        // Offline, aborted and failed reads/deletes keep the draft and its claim for a later tick.
    }
}

$effect.root(() => {
    $effect(() => {
        const candidates = drafts.filter(
            (entry): entry is ComposerRecovery =>
                entry.scope === "composer" &&
                entry.createdAt + JOURNAL_ENTRY_TTL_MS > now &&
                composerDraftLanded(entry),
        );
        if (!candidates.length) return;
        const abort = new AbortController();
        const timeout = setTimeout(() => abort.abort(), 15_000);
        for (const entry of candidates) void retireConfirmedComposerDraft(entry, abort.signal);
        return () => {
            abort.abort();
            clearTimeout(timeout);
        };
    });
});

/** Lists `rows`. The notice of a refused change ends with its draft. */
function list(rows: DraftEntry[]) {
    for (const { id } of drafts) if (!rows.some((row) => row.id === id)) refusedDrafts.delete(id);
    drafts = rows;
}

function expire() {
    now = Date.now();
    for (const [id, attempt] of recoveryApplyAttempts) {
        if (attempt.expiresAt <= now) forgetRecoveryAttempt(id);
    }
    // Keep the dialog's rows stable when only the remaining time changed.
    const live = drafts.filter((entry) => entry.createdAt + JOURNAL_ENTRY_TTL_MS > now);
    if (live.length !== drafts.length) list(live);
    const needsExpiry = drafts.length > 0 || recoveryApplyAttempts.size > 0;
    if (needsExpiry && timer === undefined) timer = setInterval(expire, 60_000);
    if (!needsExpiry && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
    }
}

/**
 * A reactive view of durable drafts; exporting and dismissing the notice never remove them.
 * Discard requires confirmation before removing durable intent.
 */
export const recoveryDrafts = {
    get entries() {
        return entries;
    },
    get now() {
        return now;
    },
    get isOpen() {
        return isOpen;
    },
    get refreshing() {
        return refreshing;
    },
    /** How many unsaved edits still wait to be recovered (reactive). */
    get waiting() {
        return waiting;
    },
    noteWaiting(journal = pageDraftJournal()) {
        waiting = journal.enabled ? journal.reserved.size : 0;
    },
    replace(rows: DraftEntry[], currentEpoch: string) {
        refreshVersion += 1;
        epoch = currentEpoch;
        const eligible = rows.filter(
            (entry) =>
                entry.scope !== "record" ||
                Object.values(entry.layers).every((layer) =>
                    isJournalEligible({
                        scope: "record",
                        kind: entry.target.split("\u0000")[0],
                        text: layer.value.text,
                    }),
                ),
        );
        list(eligible.sort(inOrder));
        expire();
    },
    async refresh() {
        const journal = pageDraftJournal();
        const version = ++refreshVersion;
        activeRefreshes += 1;
        refreshing = true;
        try {
            const rows = await journal.listDrafts();
            // Keep this page's non-composer entries if the journal is unavailable.
            // listDrafts already includes in-memory composer drafts.
            if (!journal.enabled) rows.push(...drafts.filter((entry) => entry.scope !== "composer"));
            if (version === refreshVersion) recoveryDrafts.replace(rows, getResourceEpoch());
            recoveryDrafts.noteWaiting(journal);
        } finally {
            activeRefreshes -= 1;
            refreshing = activeRefreshes > 0;
        }
    },
    async open() {
        isOpen = true;
        expire();
        try {
            await recoveryDrafts.refresh();
        } catch (error) {
            alertError(`${language.recoveryDrafts.refreshFailed}\n${String(error)}`);
        }
    },
    close() {
        isOpen = false;
    },
    appliedReason(id: string) {
        return applied.get(id);
    },
    markApplied(id: string, reason: string) {
        applied = new Map(applied).set(id, reason);
    },
    /**
     * Called after confirmation for Discard, or after Apply has saved successfully. A failed delete keeps
     * the row, which would otherwise come back at the next boot, and throws.
     */
    async remove(id: string) {
        if (!(await pageDraftJournal().removeDraft(id))) throw new Error(language.recoveryDrafts.removeFailed);
        forgetRecoveryAttempt(id);
        const removed = drafts.find((entry) => entry.id === id);
        refreshVersion += 1;
        list(drafts.filter((entry) => entry.id !== id));
        expire();
        if (removed?.scope === "composer")
            (await import("../process/composerDrafts.svelte")).releaseRecoveredSend(removed);
    },
    async discard(entry: DraftEntry, name: string) {
        if (await alertConfirm(language.recoveryDrafts.discardConfirm(name))) await recoveryDrafts.remove(entry.id);
    },
    async export(entry: DraftEntry) {
        const date = new Date(entry.changedAt ?? entry.createdAt).toISOString().replaceAll(":", "-");
        await downloadFile(`recovered-change-${date}.json`, JSON.stringify({ drafts: [entry] }, null, 2));
    },
};

export async function exportDrafts() {
    await downloadFile("recovered-changes.json", JSON.stringify({ drafts: recoveryDrafts.entries }, null, 2));
}
