<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { characterList } from "src/ts/storage/characterStore.svelte";
    import {
        chatVersionPin,
        effectiveCharacterState,
        loadCharacterVersion,
        resolveEffectiveCharacter,
    } from "src/ts/storage/characterVersions.svelte";
    import {
        chatEntry,
        findChat,
        isChatGenerating,
        loadChat,
        pinChat,
        setChatMeta,
        type ChatRef,
    } from "src/ts/storage/chatStore.svelte";
    import {
        transitionGreetingIndex,
        type CharacterCardSnapshot,
        type CharacterVersionMeta,
    } from "../../../shared/characterVersions.ts";
    import { findOrphanedOverrides, orphanedOverrideEntries } from "../../../shared/lore/overrides.ts";
    import { chatBindingIds, chatBindingPatch, chatBindingTargetExists } from "src/ts/storage/chatBinding.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { openModelPresetList, openPersonaList, openPresetList } from "src/ts/stores.svelte";
    import type { ChatBindingField } from "../../../shared/chatBinding.ts";
    import Button from "../UI/GUI/Button.svelte";

    interface Props {
        chatRef: ChatRef;
    }

    /*
     * A chat's binding: the model preset, prompt preset, and persona it is sent with, each by name or
     * as not set or deleted, and the confirmation an imported chat waits for. A row opens its picker
     * for this chat. The bound persona's note (never sent) shows under the rows. It reads the chat's
     * list entry only, so it works for a chat that is not loaded; a chat that is not a member shows
     * nothing.
     *
     * When the chat's owner is a character with stored version snapshots (`versions`), a "Character
     * version" row shows which card the chat uses: the latest (the head), a snapshot by label, or
     * deleted when its pin names a snapshot that is gone. The row opens an inline picker; switching
     * holds the chat's pin throughout and loads the chat only when the tab does not hold it, keeps
     * the greeting the chat showed by its text
     * (`transitionGreetingIndex`; a gone snapshot's card is unknown, so the stored index stays), and
     * removes lore overrides the target card has no entry for only after a confirmation. It writes the
     * pin, the greeting index, and the pruned overrides in one `setChatMeta`, and writes nothing when
     * the chat's pin changed, the chat went to the trash, or the overrides changed meanwhile.
     */
    let { chatRef }: Props = $props();
    const ids = $derived(chatBindingIds(chatRef));
    const note = $derived(personaNote(ids?.personaId ?? null));

    const fields: ChatBindingField[] = ["modelPresetId", "promptPresetId", "personaId"];

    /** The bound record's name (tracked: a rename or a deletion shows at once). */
    function recordName(field: ChatBindingField, id: string): string | undefined {
        const list: readonly { id?: string; name?: string }[] | undefined =
            field === "modelPresetId"
                ? settings.modelPresets
                : field === "promptPresetId"
                  ? settings.presets
                  : settings.personas;
        return list?.find((record) => record.id === id)?.name;
    }

    /** The bound persona's note, multi-line as written; `""` when unset, deleted, or blank. */
    function personaNote(id: string | null): string {
        if (id === null) {
            return "";
        }
        const note = settings.personas?.find((record) => record.id === id)?.note;
        return typeof note === "string" && note.trim() !== "" ? note : "";
    }

    function openPicker(field: ChatBindingField) {
        const store =
            field === "modelPresetId"
                ? openModelPresetList
                : field === "promptPresetId"
                  ? openPresetList
                  : openPersonaList;
        store.set({ chatRef });
    }

    const versionStrings = language.characterVersions;
    /** The chat's owner when it is a character (not a group); tracked. */
    const owner = $derived.by(() => {
        const entry = characterList().find((record) => record?.chaId === chatRef.chaId);
        return entry?.type === "character" ? entry : undefined;
    });
    const versions = $derived<readonly CharacterVersionMeta[]>(owner?.versions ?? []);
    const pin = $derived(chatVersionPin(chatRef));
    const pinnedMeta = $derived(pin === undefined ? undefined : versions.find((version) => version.id === pin));
    const pinGone = $derived(
        pin !== undefined && (pinnedMeta === undefined || effectiveCharacterState(chatRef).state === "missing"),
    );
    /** Newest first, as the version history lists them. */
    const versionChoices = $derived([...versions].reverse());
    let pickerOpen = $state(false);
    let switching = $state(false);
    const versionDisabled = $derived(switching || isChatGenerating(chatRef));

    $effect(() => {
        // Another chat's panel starts with the picker closed.
        void chatRef.chaId;
        void chatRef.chatId;
        pickerOpen = false;
    });

    function ownerOf(chaId: string) {
        const entry = characterList().find((record) => record?.chaId === chaId);
        return entry?.type === "character" ? entry : undefined;
    }

    function overrideKey(override: unknown): string {
        return JSON.stringify(override);
    }

    type GreetingLoreCard = Pick<CharacterCardSnapshot, "firstMessage" | "alternateGreetings" | "globalLore">;

    /**
     * Switches the chat to snapshot `targetId`, or to the latest card for null. Runs once at a time
     * per panel and not while the chat is generating.
     */
    async function switchVersion(targetId: string | null) {
        const ref = { chaId: chatRef.chaId, chatId: chatRef.chatId };
        const previous = chatVersionPin(ref);
        if ((targetId ?? undefined) === previous) {
            pickerOpen = false;
            return;
        }
        if (switching || isChatGenerating(ref)) {
            return;
        }
        switching = true;
        const release = pinChat(ref);
        try {
            // A held chat already has what the switch reads; only a chat that is not loaded is read.
            if (!findChat(ref)) {
                await loadChat(ref);
            }
            // The card the chat shows now; null when its snapshot is gone (the greeting index then stays).
            let source: GreetingLoreCard | null = null;
            if (previous !== undefined) {
                let resolved: Awaited<ReturnType<typeof resolveEffectiveCharacter>>;
                try {
                    resolved = await resolveEffectiveCharacter(ref);
                } catch (error) {
                    console.error("[CharacterVersions]", error);
                    alertError(versionStrings.loadFailed);
                    return;
                }
                if (resolved.character) {
                    if (resolved.versionId !== previous || resolved.character.type !== "character") return;
                    source = resolved.character;
                } else if (resolved.missingVersionId !== previous) {
                    return;
                }
            }
            let snapshotCard: GreetingLoreCard | null = null;
            if (targetId !== null) {
                let record: Awaited<ReturnType<typeof loadCharacterVersion>>;
                try {
                    record = await loadCharacterVersion(targetId);
                } catch (error) {
                    console.error("[CharacterVersions]", error);
                    alertError(versionStrings.loadFailed);
                    return;
                }
                const head = ownerOf(ref.chaId);
                if (
                    !record ||
                    record.characterId !== ref.chaId ||
                    !head?.versions?.some((version) => version.id === targetId)
                ) {
                    alertError(versionStrings.versionDeleted);
                    return;
                }
                snapshotCard = record.card;
            }

            /** The write as the chat and its owner are now; null when the switch must stop. */
            const plan = () => {
                const chat = findChat(ref);
                const entry = chatEntry(ref);
                const head = ownerOf(ref.chaId);
                if (!chat || !entry || entry.trashedAt !== undefined || !head || chatVersionPin(ref) !== previous) {
                    return null;
                }
                const from = previous === undefined ? head : source;
                const to = snapshotCard ?? head;
                const fmIndex = from ? transitionGreetingIndex(from, to, chat.fmIndex) : chat.fmIndex;
                const overrides = chat.loreOverrides ?? [];
                const orphans = findOrphanedOverrides(to.globalLore ?? [], overrides);
                return { chat, to, fmIndex, overrides, orphans };
            };

            let next = plan();
            if (!next) return;
            if (next.orphans.length > 0) {
                const named = orphanedOverrideEntries(next.to.globalLore ?? [], next.overrides);
                const confirmed = new Set(next.orphans.map(overrideKey));
                const asked = [
                    versionStrings.switchOrphaned,
                    ...named.map((entry) => entry.name),
                    "",
                    versionStrings.switchQuestion,
                ].join("\n");
                if (!(await alertConfirm(asked))) return;
                next = plan();
                if (!next) return;
                if (next.orphans.some((override) => !confirmed.has(overrideKey(override)))) {
                    alertError(versionStrings.switchChanged);
                    return;
                }
            }

            const set: Record<string, unknown> = {};
            const unset: string[] = [];
            if (targetId === null) {
                unset.push("characterVersionId");
            } else {
                set.characterVersionId = targetId;
            }
            if (typeof next.fmIndex === "number" && next.fmIndex !== next.chat.fmIndex) {
                set.fmIndex = next.fmIndex;
            }
            if (next.orphans.length > 0) {
                const orphans = new Set<unknown>(next.orphans);
                set.loreOverrides = next.overrides.filter((override) => !orphans.has(override));
            }
            setChatMeta(ref, set, unset);
            pickerOpen = false;
        } catch (error) {
            console.error("[CharacterVersions]", error);
            alertError(versionStrings.requestFailed);
        } finally {
            release();
            switching = false;
        }
    }

    function versionDetail(version: CharacterVersionMeta): string {
        const date = new Date(version.createdAt).toLocaleString();
        return version.characterVersion ? `${version.characterVersion} · ${date}` : date;
    }

    function confirmReview() {
        // The chat can be gone by the click (the panel waits on the next render).
        if (chatEntry(chatRef)) {
            chatBindingPatch(chatRef, { review: false });
        }
    }
</script>

{#if ids}
    <div class="flex flex-col rounded-md border border-darkborderc mb-3" data-chat-binding-panel>
        {#each fields as field, i (field)}
            {@const id = ids[field]}
            {@const exists = id !== null && chatBindingTargetExists(field, id)}
            <button
                class="flex items-center gap-2 p-2 text-left hover:bg-selected cursor-pointer"
                class:border-t={i !== 0}
                class:border-darkborderc={i !== 0}
                data-chat-binding-field={field}
                onclick={() => openPicker(field)}
            >
                <span class="text-textcolor2 text-sm shrink-0">{language.chatBinding.fields[field]}</span>
                {#if id === null}
                    <span class="grow truncate text-right text-draculared">{language.chatBinding.unset}</span>
                {:else if !exists}
                    <span class="grow truncate text-right text-draculared">{language.chatBinding.gone}</span>
                {:else}
                    <span class="grow truncate text-right text-textcolor">{recordName(field, id) ?? ""}</span>
                {/if}
                <ChevronRightIcon size={16} class="shrink-0 text-textcolor2" />
            </button>
        {/each}
        {#if versions.length > 0}
            <button
                class="flex items-center gap-2 p-2 text-left border-t border-darkborderc hover:bg-selected cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                data-chat-binding-version
                aria-expanded={pickerOpen}
                disabled={versionDisabled}
                onclick={() => {
                    pickerOpen = !pickerOpen;
                }}
            >
                <span class="text-textcolor2 text-sm shrink-0">{versionStrings.field}</span>
                {#if pin === undefined}
                    <span class="grow truncate text-right text-textcolor">{versionStrings.latest}</span>
                {:else if pinGone}
                    <span class="grow truncate text-right text-draculared">{versionStrings.deleted}</span>
                {:else}
                    <span class="grow truncate text-right text-textcolor">{pinnedMeta?.label ?? ""}</span>
                {/if}
                {#if pickerOpen}
                    <ChevronDownIcon size={16} class="shrink-0 text-textcolor2" />
                {:else}
                    <ChevronRightIcon size={16} class="shrink-0 text-textcolor2" />
                {/if}
            </button>
            {#if pickerOpen}
                <div class="flex flex-col border-t border-darkborderc" data-chat-binding-version-picker>
                    <button
                        class="flex items-center gap-2 py-2 pl-4 pr-2 text-left hover:bg-selected cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                        class:bg-selected={pin === undefined}
                        aria-pressed={pin === undefined}
                        disabled={versionDisabled}
                        data-chat-binding-version-choice=""
                        onclick={() => switchVersion(null)}
                    >
                        <span class="grow truncate text-textcolor">{versionStrings.latest}</span>
                    </button>
                    {#each versionChoices as version (version.id)}
                        <button
                            class="flex flex-col py-2 pl-4 pr-2 text-left hover:bg-selected cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                            class:bg-selected={pin === version.id}
                            aria-pressed={pin === version.id}
                            disabled={versionDisabled}
                            data-chat-binding-version-choice={version.id}
                            onclick={() => switchVersion(version.id)}
                        >
                            <span class="truncate text-textcolor">{version.label}</span>
                            <span class="truncate text-xs text-textcolor2">{versionDetail(version)}</span>
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}
        {#if note}
            <div
                class="p-2 border-t border-darkborderc text-sm text-textcolor2 whitespace-pre-wrap break-words max-h-40 overflow-y-auto"
                aria-label={language.personaNote}
                data-chat-binding-persona-note
            >
                {note}
            </div>
        {/if}
        {#if ids.review}
            <div class="flex flex-col gap-2 p-2 border-t border-darkborderc">
                <span class="text-sm text-textcolor2">{language.chatBinding.review}</span>
                <Button size="sm" onclick={confirmReview}>{language.chatBinding.confirmReview}</Button>
            </div>
        {/if}
    </div>
{/if}
