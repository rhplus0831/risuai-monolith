import { parseContextReport, type ContextReport } from "./contextReport.ts";
import type { Chat, Message, MessageCandidate, MessageGenerationInfo, ScriptstateSnapshot } from "./database.ts";
import {
    figuresWithout,
    type GenerationFigures,
    isMessageGenerationCost,
    isMessageTokenUsage,
    sumFigures,
} from "./llm/usage.ts";
import type { DeepReadonly } from "./readonly.ts";
import { isMessageTranslation } from "./translation/messageTranslation.ts";

/** Pure candidate copies, size bounds, optional-field validation, and per-key variable restoration. */
export const MAX_MESSAGE_CANDIDATES = 16;
export const MAX_CANDIDATE_BYTES = 256 * 1024;
export const MAX_SCRIPTSTATE_SNAPSHOT_BYTES = 64 * 1024;
export const MAX_CANDIDATES_BYTES_PER_MESSAGE = 192 * 1024;
export type CandidateNoticeCode = "rerollCandidateDropped" | "rerollCandidateTooLarge" | "scriptstateCheckpointSkipped";

export const candidateBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;
const overCandidateBudget = (candidates: unknown, scriptstateCheckpoint: unknown) =>
    candidateBytes({ candidates, scriptstateCheckpoint }) > MAX_CANDIDATES_BYTES_PER_MESSAGE;

const plain = (value: unknown): value is Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
};
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const optional = (object: Record<string, unknown>, key: string, check: (value: unknown) => boolean) =>
    object[key] === undefined || check(object[key]);
const string = (value: unknown) => typeof value === "string";

export function isScriptstateSnapshot(value: unknown): value is ScriptstateSnapshot {
    return (
        (value === null ||
            (plain(value) &&
                Object.values(value).every(
                    (entry) => typeof entry === "string" || typeof entry === "boolean" || finite(entry),
                ))) &&
        candidateBytes(value) <= MAX_SCRIPTSTATE_SNAPSHOT_BYTES
    );
}

function generationInfo(value: unknown): boolean {
    return (
        plain(value) &&
        ["model", "generationId", "requestId", "stopReason"].every((key) => optional(value, key, string)) &&
        ["inputTokens", "outputTokens", "maxContext"].every((key) => optional(value, key, finite)) &&
        optional(value, "truncated", (flag) => typeof flag === "boolean") &&
        optional(value, "usage", isMessageTokenUsage) &&
        optional(value, "cost", isMessageGenerationCost) &&
        optional(value, "context", (context) => parseContextReport(context) !== null) &&
        optional(
            value,
            "stageTiming",
            (timing) =>
                plain(timing) && ["stage1", "stage2", "stage3", "stage4"].every((key) => optional(timing, key, finite)),
        )
    );
}
function promptInfo(value: unknown): boolean {
    return (
        plain(value) &&
        optional(value, "promptName", string) &&
        optional(
            value,
            "promptToggles",
            (toggles) =>
                Array.isArray(toggles) &&
                toggles.every((toggle) => plain(toggle) && string(toggle.key) && string(toggle.value)),
        ) &&
        optional(
            value,
            "promptText",
            (messages) =>
                Array.isArray(messages) &&
                messages.every(
                    (message) =>
                        plain(message) &&
                        ["system", "user", "assistant", "function"].includes(message.role as string) &&
                        string(message.content),
                ),
        )
    );
}
function candidate(value: unknown): value is MessageCandidate {
    return (
        plain(value) &&
        string(value.id) &&
        (value.id as string).length > 0 &&
        (value.id as string).length <= 32 &&
        string(value.data) &&
        optional(value, "generationInfo", generationInfo) &&
        optional(value, "promptInfo", promptInfo) &&
        optional(value, "translation", isMessageTranslation) &&
        optional(value, "scriptstateAfter", isScriptstateSnapshot)
    );
}

/** Checks only candidate fields, leaving unrelated legacy fields alone. A refusal callback makes writes strict. */
export function normalizeCandidateFields<T extends object>(input: T, refuse?: (field: string) => never): T {
    let result = input as T & Record<string, unknown>;
    const drop = (key: string) => {
        if (refuse) {
            // The aggregate limit is tighter. The per-entry limit only matters for which
            // error to report when a strict write also has another invalid field.
            if (
                key !== "candidates" &&
                Array.isArray(result.candidates) &&
                result.candidates.some((entry) => candidateBytes(entry) > MAX_CANDIDATE_BYTES)
            )
                refuse("candidates");
            refuse(key);
        }
        if (result === input) result = { ...input } as T & Record<string, unknown>;
        delete result[key];
    };
    if (Object.hasOwn(result, "candidates")) {
        const values = result.candidates;
        if (
            !Array.isArray(values) ||
            values.length < 2 ||
            values.length > MAX_MESSAGE_CANDIDATES ||
            !Array.from(values).every(candidate) ||
            new Set(values.map((entry) => entry.id)).size !== values.length
        )
            drop("candidates");
    }
    if (
        Object.hasOwn(result, "selected") &&
        (!Array.isArray(result.candidates) ||
            !Number.isInteger(result.selected) ||
            (result.selected as number) < 0 ||
            (result.selected as number) >= result.candidates.length)
    )
        drop("selected");
    if (
        Object.hasOwn(result, "candidatesRevision") &&
        (!Number.isSafeInteger(result.candidatesRevision) || (result.candidatesRevision as number) < 0)
    )
        drop("candidatesRevision");
    if (Object.hasOwn(result, "scriptstateCheckpoint")) {
        const value = result.scriptstateCheckpoint;
        if (!plain(value) || !isScriptstateSnapshot(value.before) || !optional(value, "after", isScriptstateSnapshot))
            drop("scriptstateCheckpoint");
    }
    if (
        (result.candidates !== undefined || result.scriptstateCheckpoint !== undefined) &&
        overCandidateBudget(result.candidates, result.scriptstateCheckpoint)
    ) {
        drop("candidates");
        if (Object.hasOwn(result, "selected")) drop("selected");
    }
    return result;
}

function compactCandidateContext(raw: unknown): ContextReport | undefined {
    const parsed = parseContextReport(raw);
    if (!parsed) return undefined;
    if (parsed.memory?.placement === undefined && parsed.lore.cache === undefined) return undefined;
    const { trim: _trim, memory, lore, ...rest } = parsed;
    let compactMemory = memory;
    if (memory) {
        const {
            items: _items,
            excluded: _excluded,
            excludedTotal: _excludedTotal,
            quietThreads: _quietThreads,
            quietTotal: _quietTotal,
            lanes: _lanes,
            stages: _stages,
            ...memoryRest
        } = memory;
        compactMemory = memoryRest;
    }
    const { rejected: _rejected, ...compactLore } = lore;
    return structuredClone({
        ...rest,
        ...(compactMemory ? { memory: compactMemory } : {}),
        lore: compactLore,
    });
}

/** The selected reply's bounded metadata copy; the caller supplies a new id or the slot's existing id. */
export function candidateOf(message: Message, id: string): MessageCandidate {
    const result: MessageCandidate = { id, data: message.data };
    if (message.generationInfo) {
        const { context, ...info } = message.generationInfo;
        const compactContext = compactCandidateContext(context);
        result.generationInfo = {
            ...structuredClone(info),
            ...(compactContext ? { context: compactContext } : {}),
        };
    }
    if (message.promptInfo) {
        const { promptText: _prompt, ...info } = message.promptInfo;
        result.promptInfo = structuredClone(info);
    }
    if (message.translation) result.translation = structuredClone(message.translation);
    if (message.scriptstateCheckpoint?.after !== undefined)
        result.scriptstateAfter = structuredClone(message.scriptstateCheckpoint.after);
    return result;
}

/** The metadata of one reply or version that tells what was paid for it. */
export type PaidInfo = Pick<MessageGenerationInfo, "model" | "requestId" | "usage" | "cost">;

/**
 * All that was paid for a message, each request once: the reply it shows, its other versions and what was discarded for
 * it. The chosen version's own slot can be older than the reply, so it is skipped.
 */
export function messageFigures(message: DeepReadonly<Message>): PaidInfo[] {
    const { generationInfo, candidates = [], selected = 0, discarded } = message;
    const others = candidates.filter((_version, index) => index !== selected).map((version) => version.generationInfo);
    return [generationInfo, ...others, discarded && sumFigures([discarded])].filter((info) => !!info);
}

/** Adds the figures of what a message no longer holds to its own `discarded`. */
export function addDiscarded(message: Message, parts: readonly (GenerationFigures | undefined)[]): void {
    const discarded = sumFigures([message.discarded, ...parts]);
    if (discarded.usage || discarded.cost) message.discarded = discarded;
}

/**
 * The replies that come back when a reroll is undone or redone. The first of them takes over what the leaving ones had
 * cost and had taken over themselves, without the figures of the returning ones, which would count twice.
 */
export function withDiscardedOf(leaving: DeepReadonly<Message[]>, arriving: DeepReadonly<Message[]>): Message[] {
    const own = (messages: DeepReadonly<Message[]>) =>
        messages.map(({ discarded: _discarded, ...message }) => message as Message);
    const replies = own(arriving);
    const taken = sumFigures(leaving.map((message) => message.discarded));
    const heir = replies.find((message) => message.role === "char" && !message.isComment);
    if (heir) {
        const left = own(leaving).flatMap(messageFigures);
        const had = arriving.map((message) => message.discarded);
        const rest = figuresWithout(taken, sumFigures(replies.flatMap(messageFigures)));
        // No reply took over from ones that were deleted by hand or left an empty turn, so these bring back everything
        // they had. Replies without figures of their own show that only in what they had taken over themselves.
        const takenOver = rest && figuresWithout(sumFigures([...left, rest]), sumFigures(had));
        addDiscarded(heir, [...left, ...(takenOver ? [rest] : [taken, ...had])]);
    }
    return replies;
}

/** Refreshes a selected slot without changing its stable id. */
export function withCandidate(message: Message): Message {
    if (!message.candidates) return message;
    const selected = message.selected ?? 0;
    const candidates = [...message.candidates];
    candidates[selected] = candidateOf(message, candidates[selected].id);
    return { ...message, candidates };
}

/**
 * Switches by stable id and restores only variables still owned by the leaving reply. An edit,
 * translation or different checkpoint can require evicting older alternatives. The pair must
 * fit with either checkpoint active, otherwise the reply and its variables stay untouched.
 */
export function selectCandidateChange(
    message: Message,
    candidateId: string,
    scriptstate: Chat["scriptstate"],
): { message: Message; merge: Record<string, string | number | boolean>; mergeUnset: string[] } | null {
    try {
        const selected = message.selected ?? 0;
        if (!Array.isArray(message.candidates)) return null;
        const index = message.candidates.findIndex((candidate) => candidate.id === candidateId);
        if (index < 0 || !message.candidates[selected]) return null;
        const leavingAfter = message.scriptstateCheckpoint?.after;
        const target = message.candidates[index];
        let copy = withCandidate(structuredClone(message));
        const leaving = copy.candidates![selected];
        copy.data = target.data;
        for (const field of ["generationInfo", "promptInfo", "translation"] as const) delete copy[field];
        if (target.generationInfo !== undefined) copy.generationInfo = structuredClone(target.generationInfo);
        if (target.promptInfo !== undefined) copy.promptInfo = structuredClone(target.promptInfo);
        // Keep the original hash so the display can distinguish a stale translation from a fresh one.
        if (isMessageTranslation(target.translation)) copy.translation = structuredClone(target.translation);
        copy.selected = index;
        if (copy.scriptstateCheckpoint) {
            delete copy.scriptstateCheckpoint.after;
            if (target.scriptstateAfter !== undefined)
                copy.scriptstateCheckpoint.after = structuredClone(target.scriptstateAfter);
        }
        const refuse = (field: string): never => {
            throw new Error(`Invalid candidate field: ${field}`);
        };
        if (selected !== index && overCandidateBudget(copy.candidates, copy.scriptstateCheckpoint)) {
            // Only a valid stored list may shrink. Never hide a malformed field by evicting it.
            normalizeCandidateFields(message, refuse);
            copy = trimCandidates(copy, () => {}, leaving.id);
            if (!copy.candidates?.some((entry) => entry.id === leaving.id)) return null;
        }
        normalizeCandidateFields(copy, refuse);
        // Even a no-op checks the refreshed row's bounds, but never rewrites the selected reply.
        if (selected === index) return { message: structuredClone(message), merge: {}, mergeUnset: [] };
        // Switching back refreshes the target and stores the leaving snapshot again in the active
        // checkpoint. Even after all other alternatives are gone, that pair must still fit.
        if (
            leavingAfter !== undefined &&
            overCandidateBudget([leaving, candidateOf(copy, target.id)], message.scriptstateCheckpoint)
        )
            return null;
        const patch =
            leavingAfter !== undefined && target.scriptstateAfter !== undefined
                ? scriptstateRestorePatch(target.scriptstateAfter, leavingAfter, scriptstate)
                : { merge: {}, mergeUnset: [] };
        return { message: copy, ...patch };
    } catch {
        return null;
    }
}

/** Removes variable copies while retaining candidate texts and metadata. */
export function withoutCandidateCheckpoints(message: Message): Message {
    const { scriptstateCheckpoint: _checkpoint, ...copy } = message;
    if (copy.candidates) copy.candidates = copy.candidates.map(({ scriptstateAfter: _after, ...entry }) => entry);
    return copy;
}

/**
 * Drops the oldest unselected slots first. A switch also protects the departing reply under the byte limit. The figures
 * of a dropped slot stay with the message.
 */
export function trimCandidates(
    message: Message,
    notice: (code: CandidateNoticeCode) => void,
    previousId?: string,
): Message {
    let copy = { ...message };
    if (
        copy.scriptstateCheckpoint &&
        (!isScriptstateSnapshot(copy.scriptstateCheckpoint.before) ||
            (copy.scriptstateCheckpoint.after !== undefined &&
                !isScriptstateSnapshot(copy.scriptstateCheckpoint.after)))
    ) {
        copy = withoutCandidateCheckpoints(copy);
        notice("scriptstateCheckpointSkipped");
    }
    if (!copy.candidates) return copy;
    let selected = copy.selected ?? 0;
    let candidates = [...copy.candidates];
    const others = candidates.filter((_entry, index) => index !== selected);
    const trimmed = () => {
        const kept = new Set(copy.candidates?.map(({ id }) => id));
        const dropped = others.filter(({ id }) => !kept.has(id)).map((entry) => entry.generationInfo);
        addDiscarded(copy, dropped);
        return copy;
    };
    for (let index = candidates.length - 1; index >= 0; index--) {
        if (
            candidateBytes(candidates[index]) > MAX_CANDIDATE_BYTES ||
            overCandidateBudget([candidates[index]], copy.scriptstateCheckpoint)
        ) {
            notice("rerollCandidateTooLarge");
            if (index === selected) {
                delete copy.candidates;
                delete copy.selected;
                return trimmed();
            }
            candidates.splice(index, 1);
            if (index < selected) selected--;
        }
    }
    // Only imports and generation can exceed the count. Switches validate the stored list before trimming.
    let excess = candidates.length - MAX_MESSAGE_CANDIDATES;
    if (excess > 0) {
        const originalSelected = selected;
        candidates = candidates.filter((_entry, index) => {
            if (index === originalSelected || excess === 0) return true;
            excess--;
            if (index < originalSelected) selected--;
            notice("rerollCandidateDropped");
            return false;
        });
    }
    while (overCandidateBudget(candidates, copy.scriptstateCheckpoint)) {
        let index = candidates.findIndex((entry, index) => index !== selected && entry.id !== previousId);
        if (index < 0) index = candidates.findIndex((_entry, index) => index !== selected);
        if (index < 0) break;
        candidates.splice(index, 1);
        if (index < selected) selected--;
        notice("rerollCandidateDropped");
    }
    if (candidates.length < 2) {
        delete copy.candidates;
        delete copy.selected;
    } else {
        copy.candidates = candidates;
        copy.selected = selected;
    }
    return trimmed();
}

/** Restore only keys whose stored value still matches the selected reply's after state. */
export function scriptstateRestorePatch(
    before: ScriptstateSnapshot,
    after: ScriptstateSnapshot,
    current: Chat["scriptstate"],
): { merge: Record<string, string | number | boolean>; mergeUnset: string[] } {
    const merge: Record<string, string | number | boolean> = Object.create(null);
    const mergeUnset: string[] = [];
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
        if (
            (current && Object.hasOwn(current, key) ? current[key] : undefined) !==
            (after && Object.hasOwn(after, key) ? after[key] : undefined)
        )
            continue;
        if (before && Object.hasOwn(before, key)) merge[key] = before[key];
        else mergeUnset.push(key);
    }
    return { merge, mergeUnset };
}

/** Applies the per-key restore to a detached variable map, preserving later independent edits. */
export function restoredScriptstate(
    before: ScriptstateSnapshot,
    after: ScriptstateSnapshot,
    current: Chat["scriptstate"],
): Chat["scriptstate"] {
    const { merge, mergeUnset } = scriptstateRestorePatch(before, after, current);
    if (Object.keys(merge).length === 0 && mergeUnset.length === 0) return current;
    const restored = { ...current, ...merge };
    for (const key of mergeUnset) delete restored[key];
    return restored;
}

/** Comments travel with the replies they follow, but never supply a speaker or a turn boundary. */
export function rerollTurnStart(messages: readonly Pick<Message, "role" | "saying" | "isComment">[]): number {
    const last = messages.findLastIndex((message) => !message.isComment);
    if (last < 0 || messages[last].role === "user") return messages.length;
    const speaker = messages[last].saying;
    let start = last;
    for (let index = last - 1; index >= 0; index--) {
        const message = messages[index];
        if (message.isComment) continue;
        if (message.role === "user" || message.saying === speaker) break;
        start = index;
    }
    return start;
}

/** The last non-comment message must be the only reply since the last user message. */
export function isRerollCarrier(
    chat: { readonly message: readonly Pick<Message, "chatId" | "role" | "isComment">[] },
    id: string,
): boolean {
    let foundReply = false;
    for (let index = chat.message.length - 1; index >= 0; index--) {
        const message = chat.message[index];
        if (message.isComment) continue;
        if (foundReply) return message.role === "user";
        if (message.chatId !== id || message.role !== "char") return false;
        foundReply = true;
    }
    return foundReply;
}

/** Whether `id` names the last non-comment message in the chat. */
export function isLatestReply(chat: Chat, id: string): boolean {
    for (let index = chat.message.length - 1; index >= 0; index--) {
        const message = chat.message[index];
        if (!message.isComment) return message.chatId === id;
    }
    return false;
}
