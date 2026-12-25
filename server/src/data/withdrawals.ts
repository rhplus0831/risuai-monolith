// What a write takes back from the requests built before it. The server sends one Claude request again on its own
// (`server/src/llm/claudeObserver.ts`), with its key and every text in front of its last cache marker, until a person
// changes one of its sources.
//
// The store asks here about each write (`onWithdrawn`, `withdrawals`). A write counts whenever it may take something
// back: a request ended too early costs one cache miss, one kept too long sends and pays for what a person removed.
// What an exchange or the scheduled sweep of unused pictures writes by itself never counts (`automatic` of
// `applyChanges`, `delete` and `memory.write`), or no request would outlive its own reply. Not decided, and so left
// out: an edited or deleted message without its memory, a module taken off a chat or off the list, another card version
// for a chat, and a loaded checkpoint.
import type { ChatMeta } from "../../../shared/chats.ts";
import { type CheckedRecordWritePatch, diffItems } from "../../../shared/recordPatch.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { PreparedChatGroup } from "./chatStore.ts";

/** What a request stands on besides the settings. `versionId`: the card version its chat is pinned to, or null. */
export type RequestBasis = { characterId: string; chatId: string; versionId: string | null };

/** Whose requests a write concerns: those that stand on each id named here, so every request when none is. */
export type Withdrawal = Partial<RequestBasis>;

/** Whether `withdrawal` concerns a request on `basis`. What a request of no chat holds is unknown, so all do. */
export function concerns(withdrawal: Withdrawal, basis: RequestBasis | null): boolean {
    return (
        basis === null ||
        (Object.keys(withdrawal) as (keyof RequestBasis)[]).every((field) => withdrawal[field] === basis[field])
    );
}

/** How a stored record is updated: by a patch, or as a whole, whose values are read only when they decide. */
export type RecordChange = CheckedRecordWritePatch | { type: "whole"; before: () => unknown; after: () => unknown };

/** The settings a request is made of: its connection, its key, and the texts of the presets and the persona. */
const REQUEST_SETTINGS: ReadonlySet<string> = new Set([
    RESOURCE_KIND.providers,
    RESOURCE_KIND.llmSecrets,
    RESOURCE_KIND.credentials,
    RESOURCE_KIND.modelProfiles,
    RESOURCE_KIND.modelPresets,
    RESOURCE_KIND.customModels,
    RESOURCE_KIND.presets,
    RESOURCE_KIND.personas,
    RESOURCE_KIND.hypaV3Presets,
    RESOURCE_KIND.globalChatVariables,
    // A request made of these is sent again too when an additional parameter sets Claude's request-wide cache marker.
    RESOURCE_KIND.translatorPresets,
    RESOURCE_KIND.inputHooks,
    RESOURCE_KIND.memoryTranslateMedia,
]);

/** What the update of a stored record (`change` null: its deletion) takes back, or null. */
export function withdrawalOfRecord(kind: string, id: string, change: RecordChange | null): Withdrawal | null {
    switch (kind) {
        case RESOURCE_KIND.characters:
            // A chat on a saved version keeps its card through an edit, but not through the character's deletion.
            return change ? { characterId: id, versionId: null } : { characterId: id };
        case RESOURCE_KIND.characterVersions:
            return { versionId: id };
        case RESOURCE_KIND.modules:
            return change && !changesModule(change) ? null : {};
        case RESOURCE_KIND.ui:
            return change && !switchesJailbreak(change) ? null : {};
        case RESOURCE_KIND.inlays:
            // A request holds the picture itself, and which chats show it is not known here.
            return change ? null : {};
        default:
            return REQUEST_SETTINGS.has(kind) ? {} : null;
    }
}

/** Whether an update of the module list writes into a module, not only takes one off the list or sorts it. */
function changesModule(change: RecordChange): boolean {
    const written = change.type === "whole" ? diffItems(change.before(), change.after()) : change;
    return !written || !("items" in written) || written.items.length > 0 || written.changes.length > 0;
}

/** The one display setting that puts a text into a prompt or leaves it out: the preset's jailbreak text. */
const JAILBREAK_SWITCH = "jailbreakToggle";
function switchesJailbreak(change: RecordChange): boolean {
    if (change.type === "whole") {
        const [before, after] = [change.before(), change.after()];
        return !isPlainObject(before) || !isPlainObject(after) || before[JAILBREAK_SWITCH] !== after[JAILBREAK_SWITCH];
    }
    return (
        change.type === "fields" &&
        (change.set.some(([field]) => field === JAILBREAK_SWITCH) || change.remove.includes(JAILBREAK_SWITCH))
    );
}

/** The chat's fields that hold a text of its requests, switch one on or off, or choose what a request is made with. */
const CHAT_SOURCES: ReadonlySet<string> = new Set<keyof ChatMeta>([
    "note",
    "localLore",
    "loreOverrides",
    "GLGlobalVariables",
    "oocToggles",
    "fmIndex",
    "firstMessageDisabled",
    "hypaV3Data",
    "hypaV2Data",
    "supaMemoryData",
    "lastMemory",
    "memoryEnabled",
    "memoryMode",
    "memoryPresetId",
    "memoryProfileId",
    "bindedPersona",
    "promptPresetId",
    "modelPresetId",
]);

/** Whether a group of chat operations may take something back from the requests of a chat that exists. */
export function withdrawsFromChat({ baseRevision, ops }: Pick<PreparedChatGroup, "baseRevision" | "ops">): boolean {
    return (
        baseRevision !== null &&
        ops.some(
            (op) =>
                op.op === "replace" ||
                op.op === "patchLore" ||
                (op.op === "meta" &&
                    ([op.set, op.merge, op.mergeUnset]
                        .flatMap((fields) => Object.keys(fields))
                        .concat(op.unset)
                        .some((field) => CHAT_SOURCES.has(field)) ||
                        // Every question and answer adds to this log, and an answer drops the oldest of a full one.
                        op.unset.includes("oocLog") ||
                        (op.ifOocUnanswered === undefined && !!op.mergeUnset.oocLog?.length))),
        )
    );
}
