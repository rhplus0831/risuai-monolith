import type { TextEditExpectation } from "../../../shared/chats.ts";
import { untrack } from "svelte";
import { language } from "src/lang";
import { textHash } from "../../../shared/textHash.ts";
import { createEditorDraftScope } from "../gui/editorDrafts.svelte";
import {
    chatCoordinates,
    chatEntry,
    chatOwnerToken,
    heldMessageById,
    lockingGeneration,
    onChatRemoved,
    onMessagesRemoved,
    type ChatRef,
} from "./chatStore.svelte";
import type { StoredTranslationEdit } from "../translator/storedTranslation.svelte";

type EditorKind = "message" | `message:${string}` | "translation" | `cache:${string}` | `partial:${number}`;
interface PartialSelection {
    target: string | null;
    text: string;
    unique: boolean;
    before: string;
    after: string;
}
export interface MessageEditorDraft {
    open: boolean;
    text: string;
    base: string;
    translation?: StoredTranslationEdit;
    textExpectation?: TextEditExpectation;
    saving?: boolean;
}

interface DraftEntry {
    ref: ChatRef;
    messageId: string | undefined;
    kind: EditorKind;
    owner: string;
    draft: MessageEditorDraft;
    /** The reply the text belongs to, and what that reply said before a generation wrote into it. */
    reply: string | null;
    source: string;
    /** The last generation seen to lock this reply. */
    generated?: string;
    /** That generation is a reroll, as far as this tab has seen: the text stays with the reply it replaces. */
    rerolling?: boolean;
    selection?: PartialSelection;
    retention?: { holders: number; lastWrite: number };
    /** The text as the page's unsaved editor drafts hold it. */
    unsaved: ReturnType<typeof unsavedDrafts.register>;
    dispose: () => void;
}
const drafts = new Map<string, DraftEntry>();
const unsavedDrafts = createEditorDraftScope();
const keyOf = (ref: ChatRef, messageId: string | undefined, kind: EditorKind) =>
    JSON.stringify([ref.chaId, ref.chatId, messageId, kind]);
const replyKey = (candidate: string | undefined, generation: string | undefined) =>
    candidate || generation ? JSON.stringify([candidate, generation]) : null;
const messageKind = (reply: string | null): EditorKind => (reply === null ? "message" : `message:${reply}`);

/** Candidate switches and in-place generations can replace the reply while preserving its message id. */
export function messageEditorReplyKey(ref: ChatRef | null, messageId: string | undefined) {
    const message = ref && messageId ? heldMessageById(ref, messageId) : undefined;
    const candidate = message?.candidates?.[message.selected ?? 0]?.id;
    const generation = message?.generationInfo?.generationId;
    return replyKey(candidate, generation);
}

/** The save names the reroll that this reply is now: a reply without any becomes the first one of them. */
function assignReply(entry: DraftEntry, reply: string | null) {
    entry.reply = reply;
    const [candidate]: [string | null] = JSON.parse(reply ?? "[null]");
    if (entry.draft.textExpectation) entry.draft.textExpectation.expectCandidateId = candidate;
}

function resolveEditorKind(ref: ChatRef, messageId: string | undefined, kind: EditorKind): EditorKind {
    if (kind !== "message" || !messageId) return kind;
    const message = heldMessageById(ref, messageId);
    if (message?.role !== "char") return kind;
    const first = message.candidates?.[0];
    if (first) {
        // When a standalone reply gains slots, the job stores that original as the first slot.
        const generation = first.generationInfo?.generationId;
        const oldKey = keyOf(ref, messageId, messageKind(replyKey(undefined, generation)));
        const firstKind = messageKind(replyKey(first.id, generation));
        const firstKey = keyOf(ref, messageId, firstKind);
        const original = drafts.get(oldKey);
        if (original && original.owner === chatOwnerToken(ref.chaId) && !drafts.has(firstKey)) {
            drafts.delete(oldKey);
            original.kind = firstKind;
            assignReply(original, replyKey(first.id, generation));
            drafts.set(firstKey, original);
        }
    }
    // A row looks for its draft before the draft's own effect has seen the change.
    for (const entry of [...drafts.values()]) {
        if (entry.messageId === messageId && entry.ref.chaId === ref.chaId && entry.ref.chatId === ref.chatId)
            followContinue(entry);
    }
    return messageKind(messageEditorReplyKey(ref, messageId));
}

/**
 * A finished continue extends the reply in its slot and writes its own generation id onto it. The text of an open
 * editor goes along, and the editor then says that the message changed. A replaced reply keeps its text apart: a
 * finished reroll has a slot of its own, and a running one holds the lock.
 */
function followContinue(entry: DraftEntry) {
    const { ref, messageId, kind, draft, source } = entry;
    const partial = kind.startsWith("partial");
    const message = messageId ? heldMessageById(ref, messageId) : undefined;
    if (!message || !draft.open || !(partial || kind.startsWith("message"))) return;
    const reply = messageEditorReplyKey(ref, messageId);
    const locked = lockingGeneration(ref, messageId!);
    if (entry.reply === reply) {
        if (locked) {
            entry.generated = locked;
            // A reroll empties the reply before it writes, a continue leaves the text there.
            if (!message.data) entry.rerolling = true;
        } else if (!entry.rerolling || message.data === source) {
            // A failed reroll puts the old text back. Its own stream can leave the new one here until the next read.
            entry.source = message.data;
            entry.rerolling = false;
        }
        return;
    }
    // A reply without slots becomes the first one when the message gains them.
    const [ownSlot, generation]: (string | null)[] = JSON.parse(entry.reply ?? "[null]");
    const slots = message.candidates ?? [];
    const own = slots.findIndex(({ id, generationInfo }) =>
        ownSlot ? id === ownSlot : generationInfo?.generationId === generation,
    );
    if ((ownSlot ?? slots[0]?.id) !== slots[message.selected ?? 0]?.id) {
        if (own >= 0) entry.rerolling = false;
        // Also when it is not the first: without slots the reroll could look like a continue, and the text followed it.
        if (own >= 0 && !ownSlot && partial)
            assignReply(entry, replyKey(slots[0].id, slots[0].generationInfo?.generationId));
        return;
    }
    // A reroll has no slot when both replies are too large to keep.
    if (entry.rerolling) return;
    const start = source.trim();
    const extended = start !== "" && message.data !== source && message.data.startsWith(start);
    // A continue has its own id under the lock only with the old text in front.
    if (!extended && locked) entry.rerolling = true;
    // An output script can rewrite the earlier text too. A generation that ran unseen can have been a reroll.
    const seen = entry.generated !== undefined && entry.generated === message.generationInfo?.generationId;
    if (!extended && (locked || !(own >= 0 || seen))) return;
    const next = partial || message.role !== "char" ? kind : messageKind(reply);
    if (next !== kind && drafts.has(keyOf(ref, messageId, next))) return;
    drafts.delete(keyOf(ref, messageId, kind));
    drafts.set(keyOf(ref, messageId, next), Object.assign(entry, { kind: next, source: message.data }));
    assignReply(entry, reply);
}

/** Whether an editor shows the text or opens with it by itself; undefined when that cannot be told. */
function isShown({ ref, messageId, kind, draft, retention }: DraftEntry) {
    if (retention) return retention.holders > 0;
    if (!messageId || !kind.startsWith("message") || !heldMessageById(ref, messageId)) return undefined;
    return drafts.get(keyOf(ref, messageId, resolveEditorKind(ref, messageId, "message")))?.draft === draft;
}

/** With `keep`, nobody saved or cancelled the text: what was typed goes to the list of unsaved drafts. */
function dropDraft(entry: DraftEntry, keep = false) {
    if (!keep) entry.unsaved.discard();
    entry.unsaved.dispose();
    entry.draft.open = false;
    entry.dispose();
    drafts.delete(keyOf(entry.ref, entry.messageId, entry.kind));
}

function findDraftEntry(ref: ChatRef, messageId: string | undefined, kind: EditorKind) {
    const entry = drafts.get(keyOf(ref, messageId, kind));
    if (entry && entry.owner !== chatOwnerToken(ref.chaId)) {
        dropDraft(entry, true);
        return undefined;
    }
    return entry;
}

/** Row drafts and their open state live for this tab, including while Settings has destroyed the chat screen. */
export function findMessageEditorDraft(ref: ChatRef, messageId: string | undefined, kind: EditorKind) {
    return findDraftEntry(ref, messageId, resolveEditorKind(ref, messageId, kind))?.draft;
}

export function openMessageEditorDraft(
    ref: ChatRef,
    messageId: string | undefined,
    kind: EditorKind,
    initial: Omit<MessageEditorDraft, "open">,
): MessageEditorDraft {
    kind = resolveEditorKind(ref, messageId, kind);
    const key = keyOf(ref, messageId, kind);
    const existing = findDraftEntry(ref, messageId, kind)?.draft;
    if (existing) {
        existing.open = true;
        return existing;
    }
    const owner = chatOwnerToken(ref.chaId);
    const message = messageId ? heldMessageById(ref, messageId) : undefined;
    const draft = $state({
        ...initial,
        open: true,
        ...((kind === "message" || kind.startsWith("message:")) && message
            ? {
                  textExpectation: {
                      expectBaseLength: initial.base.length,
                      expectBaseHash: textHash(initial.base),
                      expectCandidateId: message.candidates?.[message.selected ?? 0]?.id ?? null,
                  },
              }
            : {}),
    });
    const { message: messageLabel, messagePart, translation } = language.unsavedEditorDrafts;
    const label = kind.startsWith("message") ? messageLabel : kind.startsWith("partial") ? messagePart : translation;
    const unsaved = unsavedDrafts.register(() => ({
        label: `${label} · ${chatEntry(ref)?.name || ref.chatId}`,
        base: initial.text,
        // Cancel keeps the text here for the next Edit; until then it does not count as unsaved.
        value: draft.open ? draft.text : initial.text,
    }));
    const dispose = $effect.root(() => {
        $effect(() => {
            void [draft.open, draft.text];
            const shown = isShown(entry);
            untrack(() => (shown === undefined ? unsaved.sync() : unsaved.show(shown)));
        });
        $effect(() => followContinue(entry));
        $effect(() => {
            if (unsaved.discarded()) untrack(() => dropDraft(entry));
        });
        $effect(() => {
            // Eviction and partial window shifts are not deletions: keep drafts until a full read or removal drops them.
            const coordinates = chatCoordinates(ref);
            if (
                !chatEntry(ref) ||
                (messageId && coordinates && !coordinates.partial && !heldMessageById(ref, messageId)) ||
                owner !== chatOwnerToken(ref.chaId)
            ) {
                untrack(() => dropDraft(entry, true));
            }
        });
    });
    const reply = messageEditorReplyKey(ref, messageId);
    const source = message?.data ?? "";
    const entry: DraftEntry = { ref: { ...ref }, messageId, kind, owner, draft, reply, source, unsaved, dispose };
    drafts.set(key, entry);
    return draft;
}

/** The popup editor kept its text as the draft `kept` and handed it to `draft`: from here on they are one. */
export function adoptPopupDraft(draft: MessageEditorDraft | undefined, kept: number) {
    for (const entry of drafts.values()) if (entry.draft === draft) entry.unsaved.adopt(kept);
}

export function closeMessageEditorDraft(
    ref: ChatRef,
    messageId: string | undefined,
    kind: EditorKind,
    expected?: MessageEditorDraft,
) {
    const key = keyOf(ref, messageId, resolveEditorKind(ref, messageId, kind));
    const entry = drafts.get(key);
    if (!entry || (expected && entry.draft !== expected)) return;
    dropDraft(entry);
}

let partialSequence = 0;
let writeSequence = 0;
const MAX_INACTIVE_DRAFTS = 8;

function retainedDrafts(ref: ChatRef, messageId: string | undefined) {
    const owner = chatOwnerToken(ref.chaId);
    const entries: DraftEntry[] = [];
    for (const entry of drafts.values()) {
        if (
            entry.retention &&
            entry.owner === owner &&
            entry.messageId === messageId &&
            entry.ref.chaId === ref.chaId &&
            entry.ref.chatId === ref.chatId
        )
            entries.push(entry);
    }
    return entries;
}

/** A slot can appear or disappear for a generation. Distinct explicit slots make that move ambiguous. */
function alternateReplyKey(entries: DraftEntry[], reply: string | null): string | undefined {
    if (!reply) return;
    const [candidate, generation]: [string | null, string | null] = JSON.parse(reply);
    if (!generation) return;
    let explicitReply = candidate === null ? undefined : reply;
    for (const entry of entries) {
        if (!entry.reply || entry.reply === explicitReply) continue;
        const [otherCandidate, otherGeneration]: [string | null, string | null] = JSON.parse(entry.reply);
        if (otherCandidate === null || otherGeneration !== generation) continue;
        if (explicitReply !== undefined) return;
        explicitReply = entry.reply;
    }
    return candidate === null ? explicitReply : JSON.stringify([null, generation]);
}

function trimInactiveDrafts(ref: ChatRef, messageId: string | undefined) {
    const inactive = retainedDrafts(ref, messageId).filter((entry) => entry.retention!.holders === 0);
    if (inactive.length <= MAX_INACTIVE_DRAFTS) return;
    inactive.sort((a, b) => a.retention!.lastWrite - b.retention!.lastWrite);
    for (const entry of inactive.slice(0, inactive.length - MAX_INACTIVE_DRAFTS)) {
        dropDraft(entry, true);
    }
}

function holdEditorDraft(
    ref: ChatRef,
    messageId: string | undefined,
    kind: EditorKind,
    initial: Pick<MessageEditorDraft, "base" | "text">,
    reply: string | null,
    selection?: PartialSelection,
) {
    const draft = openMessageEditorDraft(ref, messageId, kind, initial);
    const entry = drafts.get(keyOf(ref, messageId, kind))!;
    const retention = (entry.retention ??= { holders: 0, lastWrite: ++writeSequence });
    retention.holders++;
    entry.unsaved.show(true);
    assignReply(entry, reply);
    // An untouched reopen keeps matching against the source where the user last typed.
    if (entry.selection) draft.base = entry.selection.text;
    entry.selection ??= selection;
    let held = true;
    return {
        draft,
        setText(value: string) {
            if (draft.text === value) return;
            draft.text = value;
            retention.lastWrite = ++writeSequence;
            entry.selection = selection;
        },
        release() {
            if (!held) return;
            held = false;
            if (--retention.holders > 0 || !draft.open) return;
            entry.unsaved.show(false);
            trimInactiveDrafts(ref, messageId);
        },
        close: () => closeMessageEditorDraft(ref, messageId, entry.kind, draft),
    };
}

const cacheKind = (key: string, reply: string | null): EditorKind =>
    `cache:${reply === null ? key : JSON.stringify([key, reply])}`;

export function openCachedTranslationDraft(
    ref: ChatRef,
    messageId: string | undefined,
    key: string,
    reply: string | null,
    cached: string | null,
) {
    const kind = cacheKind(key, reply);
    if (reply && !findMessageEditorDraft(ref, messageId, kind)) {
        const entries = retainedDrafts(ref, messageId);
        const alternate = alternateReplyKey(entries, reply);
        if (alternate !== undefined) {
            const oldKind = cacheKind(key, alternate);
            const entry = entries.find((entry) => entry.kind === oldKind);
            if (entry) {
                drafts.delete(keyOf(ref, messageId, oldKind));
                entry.kind = kind;
                drafts.set(keyOf(ref, messageId, kind), entry);
            }
        }
    }
    return holdEditorDraft(ref, messageId, kind, { text: cached ?? "", base: JSON.stringify(cached) }, reply);
}

function partialDraftKind(entries: DraftEntry[], reply: string | null, selection: PartialSelection) {
    let match: EditorKind | null | undefined;
    for (const entry of entries) {
        const old = entry.selection;
        if (!old || entry.reply !== reply || old.target !== selection.target) continue;
        // Both sides identify the same range even if another writer replaced the paragraph itself.
        if (old.before === selection.before && old.after === selection.after) {
            match = entry.kind;
            break;
        }
        if (old.text === selection.text && old.unique && selection.unique) {
            // The range moved. If several drafts fit the new location, keep them until one can be identified.
            match = match === undefined ? entry.kind : null;
        }
    }
    return match;
}

export function openPartialEditorDraft(
    ref: ChatRef,
    messageId: string,
    target: string | null,
    source: string,
    range: { start: number; end: number },
) {
    const text = source.slice(range.start, range.end);
    const selection = {
        target,
        text,
        unique: source.indexOf(text) === source.lastIndexOf(text),
        before: textHash(source.slice(0, range.start)),
        after: textHash(source.slice(range.end)),
    };
    const reply = messageEditorReplyKey(ref, messageId);
    const entries = retainedDrafts(ref, messageId);
    let match = partialDraftKind(entries, reply, selection);
    if (match === undefined) {
        const alternate = alternateReplyKey(entries, reply);
        if (alternate !== undefined) match = partialDraftKind(entries, alternate, selection);
    }
    const kind = match ?? (`partial:${++partialSequence}` as const);
    return holdEditorDraft(ref, messageId, kind, { base: text, text }, reply, selection);
}

onChatRemoved((removal) => {
    for (const entry of drafts.values()) {
        if (entry.ref.chaId === removal.chaId && (removal.chatId === null || entry.ref.chatId === removal.chatId)) {
            dropDraft(entry, true);
        }
    }
});

onMessagesRemoved((removal) => {
    const removed = "ids" in removal ? new Set(removal.ids) : null;
    const surviving = "survivingIds" in removal ? removal.survivingIds : null;
    for (const entry of drafts.values()) {
        if (entry.ref.chaId !== removal.chaId || entry.ref.chatId !== removal.chatId || !entry.messageId) continue;
        if (removed ? removed.has(entry.messageId) : !surviving!.has(entry.messageId)) {
            dropDraft(entry, true);
        }
    }
});
