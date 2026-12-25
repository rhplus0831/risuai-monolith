import { v4 } from "uuid";
import { heldMessageById, chatReadRevision, onChatRemoved, type ChatRef } from "../storage/chatStore.svelte";
import type { ComposerDraft } from "./composerDrafts.svelte";
import type { ReverseDraft } from "./inputTranslation.svelte";
import { getResourceEpoch, readRefs } from "../storage/resourceClient";
import { holdInlayClaims, releaseInlayClaims, inlayClaimIds, setInlayClaimSource } from "./files/inlays";

/**
 * Serializes the sent box and ordered attachments, and retains send identities per chat. Draft sends
 * retain the whole raw composer for recovery; ordinary sends retain their serialized input. Both keep
 * the translation pair.
 * `createSendDrafts` keeps message ids for unchanged retries and request ids only while admission
 * remains uncertain. A landed or successful send drops its draft; other ends restore it only into
 * the selected empty composer, otherwise retaining it for later. Browser journaling is handled
 * by `src/ts/process/composerDrafts.svelte.ts`, not by this in-memory registry.
 * Module-level send owners survive screen destruction and cover the entire lore-stop repeat. A
 * placed draft hands ownership to its composer; an unplaced draft keeps it. Dropping retry text
 * starts a detached, epoch-fenced server row read, never a mirror hydration. Only that proof ends
 * the send claim; a missing row after a mirror-only landing gets one provisional lease instead.
 * Failed confirmations keep their owner and retry with the inlay renewal sources.
 */

/**
 * A send's input and ids; `requestUncertain`: the request id is reused from an attempt that may have
 * reached the server.
 */
export type SendDraft = {
    input: string;
    /** The original for a translated send, read anew at each press and never retained for retry. */
    inputOriginal?: string;
    userMessageId: string;
    requestId?: string;
    requestUncertain?: boolean;
    /** The main box and the translation box, often with the typed text, as a pair; they go back as one. */
    translation?: ReverseDraft;
    composer?: ComposerDraft;
};
export type ComposerRetry = Pick<SendDraft, "userMessageId" | "requestId"> & { sent?: "draft" };
/** How a send ended, for `settle`: `selected` and `composerEmpty` decide whether its text goes back at once. */
export type SendDraftOutcome = {
    landed: boolean;
    ok: boolean;
    selected: boolean;
    composerEmpty: boolean;
    requestUncertain?: boolean;
};

const keyOf = (ref: ChatRef) => `${ref.chaId}\u0000${ref.chatId}`;

type SendClaim = {
    owner: string;
    ref: ChatRef;
    userMessageId: string;
    epoch: string;
    active: boolean;
    placed?: boolean;
    disposition?: "drop" | "restore" | "keep";
    ok?: boolean;
    confirming?: Promise<void>;
};
const sendClaims = new Map<string, SendClaim>();
const attemptClaims = new WeakMap<SendDraft, SendClaim>();
const claimKey = (ref: ChatRef, id: string) => `send:${keyOf(ref)}\u0000${id}`;
let watchingClaims = false;

function endClaim(claim: SendClaim, options: { provisional?: boolean; afterSources?: boolean } = {}) {
    if (sendClaims.get(claim.owner) !== claim) return;
    sendClaims.delete(claim.owner);
    releaseInlayClaims(claim.owner, options);
}

/** A bounded detached read proves only this captured chat/message, without changing the held chat. */
async function confirmClaim(claim: SendClaim): Promise<void> {
    if (claim.active || claim.disposition !== "drop" || sendClaims.get(claim.owner) !== claim) return;
    if (claim.confirming) return claim.confirming;
    const run = async () => {
        const current = () => sendClaims.get(claim.owner) === claim && claim.epoch === getResourceEpoch();
        let revision = chatReadRevision(claim.ref);
        if (!current()) return;
        const abort = new AbortController();
        const timeout = setTimeout(() => abort.abort(), 15_000);
        (timeout as { unref?: () => void }).unref?.();
        try {
            if (!revision) {
                const read = await readRefs([], {
                    chatSummaries: [{ characterId: claim.ref.chaId, id: claim.ref.chatId }],
                    signal: abort.signal,
                });
                if (!current() || abort.signal.aborted || read.epoch !== claim.epoch) return;
                const summary = read.chatSummaries?.find(
                    (row) => row.characterId === claim.ref.chaId && row.id === claim.ref.chatId,
                );
                if (!summary) return;
                if (summary.revision === null) {
                    endClaim(claim);
                    return;
                }
                revision = summary.revision;
            }
            for (let attempt = 0; attempt < 2; attempt++) {
                const read = await readRefs([], {
                    chatRows: [
                        {
                            characterId: claim.ref.chaId,
                            id: claim.ref.chatId,
                            revision,
                            messageIds: [claim.userMessageId],
                            meta: [],
                        },
                    ],
                    signal: abort.signal,
                });
                if (!current() || abort.signal.aborted || read.epoch !== claim.epoch) return;
                const answer = read.chatRows?.find(
                    (row) => row.characterId === claim.ref.chaId && row.id === claim.ref.chatId,
                );
                if (!answer) return;
                if ("moved" in answer) {
                    if (answer.revision === null) {
                        endClaim(claim);
                        return;
                    }
                    revision = answer.revision;
                    continue;
                }
                if (answer.revision !== revision) return;
                const exists = answer.rows.some((row) => row.id === claim.userMessageId);
                endClaim(claim, { provisional: !exists && !claim.ok });
                return;
            }
        } catch {
            // Unavailability, aborts and epoch mismatches leave ownership for the next renewal tick.
        } finally {
            clearTimeout(timeout);
        }
    };
    claim.confirming = run();
    try {
        await claim.confirming;
    } finally {
        claim.confirming = undefined;
    }
}

function holdSendClaims(ref: ChatRef, draft: SendDraft, snapshot?: ComposerDraft): void {
    const owner = claimKey(ref, draft.userMessageId);
    const ids = inlayClaimIds(snapshot ?? draft.composer ?? {});
    for (const id of inlayClaimIds({ input: draft.input })) ids.add(id);
    if (!ids.size) {
        const previous = sendClaims.get(owner);
        if (previous) endClaim(previous);
        return;
    }
    const claim: SendClaim = {
        owner,
        ref: { ...ref },
        userMessageId: draft.userMessageId,
        epoch: getResourceEpoch(),
        active: true,
    };
    sendClaims.set(owner, claim);
    attemptClaims.set(draft, claim);
    holdInlayClaims(owner, ids);
    if (!watchingClaims) {
        watchingClaims = true;
        setInlayClaimSource("send-confirmations", async () => {
            await Promise.all([...sendClaims.values()].map(confirmClaim));
            return [];
        });
    }
}
function finishSendClaims(draft: SendDraft, handOff: boolean): void {
    const claim = attemptClaims.get(draft);
    if (!claim || sendClaims.get(claim.owner) !== claim) return;
    claim.active = false;
    if (claim.disposition === "drop") void confirmClaim(claim);
    else if (handOff) endClaim(claim, { afterSources: true });
    else if (claim.placed) endClaim(claim);
}
/** Called only after the destination composer acquired the restored references. */
function placedSendClaims(ref: ChatRef, draft: SendDraft): void {
    const claim = sendClaims.get(claimKey(ref, draft.userMessageId));
    if (claim?.active) claim.placed = true;
    else if (claim) endClaim(claim);
}
function discardRetainedClaim(ref: ChatRef, draft?: SendDraft) {
    if (!draft) return;
    const claim = sendClaims.get(claimKey(ref, draft.userMessageId));
    if (claim && !claim.active && claim.disposition !== "drop") endClaim(claim, { afterSources: true });
}
onChatRemoved((removal) => {
    for (const claim of sendClaims.values()) {
        if (claim.ref.chaId === removal.chaId && (removal.chatId === null || claim.ref.chatId === removal.chatId))
            endClaim(claim);
    }
});

export function sameComposerSnapshot(
    a: Omit<ComposerDraft, "draft"> & { draft?: string },
    b: Omit<ComposerDraft, "draft"> & { draft?: string },
): boolean {
    return (
        a.input === b.input &&
        (a.draft ?? "") === (b.draft ?? "") &&
        a.translate === b.translate &&
        a.files.length === b.files.length &&
        a.files.every((file, index) => file === b.files[index])
    );
}

/**
 * The text submitted by the composer, including its queued attachments in order (`{{inlayed::id}}`).
 * The one serialization of a composer into send text: the screen's send, the journal's retry lookup,
 * and a restored draft's text all use it, so the same composer always maps to the same send.
 */
export function composerSendText(
    composer: { input: string; draft?: string; files: readonly string[] },
    sent?: "draft",
): string {
    return (
        (sent === "draft" ? (composer.draft ?? "") : composer.input) +
        composer.files.map((file) => `{{inlayed::${file}}}`).join("")
    );
}

/**
 * Retains failed sends' text and ids, including when an absent message may just be waiting for hydration.
 * `idsFor` captures a send's ids before its dispatch: the same text keeps its `userMessageId`, and an
 * ordinary Send (`reuseRequest`) also reuses a retained request id, marked `requestUncertain`; else a
 * fresh one. `settle` keeps the request id only after an uncertain end, and keeps the text and message
 * id for any end that neither landed nor succeeded.
 */
export function createSendDrafts() {
    const drafts = new Map<string, SendDraft & { placement: "sending" | "placed" | "unplaced" | "restoredSharedId" }>();
    let destroyed = false;

    /** A dead screen's retained copies hand off to the journal; active/confirming sends stay module-owned. */
    function destroy() {
        destroyed = true;
        for (const [key, draft] of drafts) {
            const [chaId, chatId] = key.split("\u0000");
            discardRetainedClaim({ chaId, chatId }, draft);
        }
    }

    function matches(ref: ChatRef, text: string, composer?: ComposerDraft) {
        const pending = drafts.get(keyOf(ref));
        if (!pending || pending.input !== text) return;
        // Until a draft has been offered back, equal outgoing text can belong to two different originals.
        const original = pending.composer;
        if (original && pending.placement !== "placed" && (!composer || !sameComposerSnapshot(original, composer)))
            return;
        return pending;
    }

    function retryIdFor(ref: ChatRef, composer: ComposerDraft): ComposerRetry | undefined {
        const sent = drafts.get(keyOf(ref))?.composer ? "draft" : undefined;
        const draft = matches(ref, composerSendText(composer, sent), composer);
        return draft
            ? {
                  userMessageId: draft.userMessageId,
                  ...(draft.requestId === undefined ? {} : { requestId: draft.requestId }),
                  ...(sent ? { sent } : {}),
              }
            : undefined;
    }

    function adopt(ref: ChatRef, draft: SendDraft, sharedId = false): void {
        discardRetainedClaim(ref, drafts.get(keyOf(ref)));
        placedSendClaims(ref, draft);
        const { inputOriginal, ...retained } = draft;
        drafts.set(keyOf(ref), { ...retained, placement: sharedId ? "restoredSharedId" : "placed" });
    }

    function clearRetry(ref: ChatRef): void {
        discardRetainedClaim(ref, drafts.get(keyOf(ref)));
        drafts.delete(keyOf(ref));
    }

    function idFor(ref: ChatRef, text: string, composer?: ComposerDraft): string {
        const key = keyOf(ref);
        let retry = matches(ref, text, composer);
        // Keep a legacy shared id on the editable row, but send under it only to deduplicate a confirmed message.
        if (retry?.placement === "restoredSharedId" && heldMessageById(ref, retry.userMessageId)?.role !== "user")
            retry = undefined;
        const userMessageId = retry?.userMessageId ?? v4();
        if (drafts.get(key)?.userMessageId !== userMessageId) discardRetainedClaim(ref, drafts.get(key));
        // The active send owns the text until it settles; switching chats must not restore it early.
        drafts.set(key, { input: text, userMessageId, ...(composer ? { composer } : {}), placement: "sending" });
        return userMessageId;
    }

    function idsFor(
        ref: ChatRef,
        text: string,
        reuseRequest = true,
        composer?: ComposerDraft,
    ): Pick<SendDraft, "userMessageId" | "requestId" | "requestUncertain"> {
        const previous = drafts.get(keyOf(ref));
        const userMessageId = idFor(ref, text, composer);
        const requestId = reuseRequest && previous?.userMessageId === userMessageId ? previous.requestId : undefined;
        return { userMessageId, requestId: requestId ?? v4(), requestUncertain: requestId !== undefined };
    }

    function settle(ref: ChatRef, draft: SendDraft, outcome: SendDraftOutcome): "drop" | "restore" | "keep" {
        const key = keyOf(ref);
        const claim = sendClaims.get(claimKey(ref, draft.userMessageId));
        if (claim) {
            claim.disposition =
                outcome.landed || outcome.ok ? "drop" : outcome.selected && outcome.composerEmpty ? "restore" : "keep";
            claim.ok = outcome.ok;
            if (claim.disposition === "drop") void confirmClaim(claim);
        }
        if (outcome.landed || outcome.ok) {
            drafts.delete(key);
            return "drop";
        }
        // Refusals and accepted jobs that fail recover alike. Keep the id even if the mirror is behind.
        const placed = outcome.selected && outcome.composerEmpty;
        const { requestId, requestUncertain, inputOriginal, ...message } = draft;
        drafts.set(key, {
            ...message,
            ...(outcome.requestUncertain && requestId ? { requestId } : {}),
            placement: placed ? "placed" : "unplaced",
        });
        return placed ? "restore" : "keep";
    }

    function takeUnplaced(ref: ChatRef, canPlace?: (send: SendDraft) => boolean): SendDraft | undefined {
        const draft = drafts.get(keyOf(ref));
        if (draft?.placement !== "unplaced" || !(canPlace ? canPlace(draft) : !draft.composer)) {
            return undefined;
        }
        draft.placement = "placed";
        const { placement, ...send } = draft;
        return send;
    }

    return {
        idFor,
        idsFor,
        settle,
        takeUnplaced,
        retryIdFor,
        adopt,
        clearRetry,
        destroy,
        hold: holdSendClaims,
        finish(_ref: ChatRef, draft: SendDraft) {
            finishSendClaims(draft, destroyed);
        },
        placed: placedSendClaims,
    };
}
