import { v4 } from "uuid";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import type { loreBook } from "./database.svelte";
import { setChatMeta } from "./chatStore.svelte";
import { createChatFieldDraft } from "./chatFieldDraft.svelte";

/**
 * Gives each entry of `list` that is new or differs from `stored` an id of its own, so that later changes can name
 * it. An untouched entry stays as stored, and a link keeps its id, which names the character's entry.
 */
export function giveLoreIds(stored: DeepReadonly<loreBook[]>, list: loreBook[]) {
    const untouched = new Map<string, number>();
    for (const entry of stored) {
        const text = JSON.stringify(entry);
        untouched.set(text, (untouched.get(text) ?? 0) + 1);
    }
    const taken = new Set<string | undefined>();
    const edited: loreBook[] = [];
    for (const entry of list) {
        if (entry.mode === "child") continue;
        const text = JSON.stringify(entry);
        const left = untouched.get(text) ?? 0;
        if (left === 0) {
            edited.push(entry);
        } else {
            untouched.set(text, left - 1);
            taken.add(entry.id);
        }
    }
    for (const entry of edited) {
        if (!entry.id || taken.has(entry.id)) entry.id = v4();
        taken.add(entry.id);
    }
}

const field = createChatFieldDraft<loreBook>(
    (chat) => chat.localLore,
    (ref, localLore) => setChatMeta(ref, { localLore }),
    giveLoreIds,
);
/** The selected chat's editable local lorebook; see createChatFieldDraft for synchronization and send fencing. */
export const localLoreDraft = field.draft;
export const useLocalLoreDraft = field.useDraft;
