import { createHash } from "node:crypto";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import type { ResourceStore } from "../data/resourceStore.ts";

/**
 * The versions of what a chat's dynamic section is made from outside the chat row, for a person's compaction
 * (`server/src/routes/dynamicSection.ts`): a compaction candidate built before one of them changed, or a preview
 * read before, must not be confirmed.
 *
 * `loreSourcesFingerprint` covers the records lore activation reads beside the chat: the character's own record
 * (`globalLore`, `loreSettings`), every module, the enabled module list, the personas (a persona's module) and
 * the lorebook settings. A send takes it when it starts, so its candidate states which lore it was built from;
 * the reply and the memory writer that follow the send touch none of these. Only revisions are read, never data.
 */

/** The collection and record kinds whose any change can change which lore entries are active. */
const LORE_SOURCE_KINDS: ReadonlySet<string> = new Set([
    RESOURCE_KIND.modules,
    RESOURCE_KIND.enabledModules,
    RESOURCE_KIND.personas,
    RESOURCE_KIND.loreBook,
]);

const digest = (parts: readonly string[]) => createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");

export function loreSourcesFingerprint(store: Pick<ResourceStore, "listRevisions">, characterId: string): string {
    const parts = store
        .listRevisions()
        .resources.filter(
            ({ kind, id }) => LORE_SOURCE_KINDS.has(kind) || (kind === RESOURCE_KIND.characters && id === characterId),
        )
        .map(({ kind, id, revision }) => JSON.stringify([kind, id, revision]))
        .sort();
    return digest(parts);
}

/**
 * Everything a confirmation compares with its preview besides the section store: the chat row (ignoring
 * display-only memory receipt patches), the chat's prompt-relevant Structured Memory records (pages
 * including trash, events, threads, facts — never run logs), and the lore sources. Any write to one of
 * them between the two refuses it.
 */
export function chatSourcesFingerprint(
    store: Pick<ResourceStore, "listRevisions" | "chatRevision" | "memory">,
    characterId: string,
    chatId: string,
): string {
    return digest([
        store.chatRevision(characterId, chatId, { ignoreMemoryReceipts: true }) ?? "",
        store.memory.readRecordRevision(characterId, chatId) ?? "",
        loreSourcesFingerprint(store, characterId),
    ]);
}
