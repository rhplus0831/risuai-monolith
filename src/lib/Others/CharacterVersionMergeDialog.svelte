<script lang="ts">
    import { XIcon } from "@lucide/svelte";
    import { onMount } from "svelte";
    import { get } from "svelte/store";
    import { language } from "src/lang";
    import { doingAlert, terminalNotice } from "src/ts/alert";
    import { removeChar } from "src/ts/characters";
    import { backdropDismiss } from "src/ts/gui/backdropDismiss";
    import { characterList, findCharacter, type ClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { mergeCharacterVersions } from "src/ts/storage/characterVersions.svelte";
    import { characterCardVersion } from "../../../shared/characters.ts";
    import type {
        CharacterVersionMergeRequest,
        CharacterVersionOrphanedOverrides,
    } from "../../../shared/characterVersions.ts";
    import Button from "../UI/GUI/Button.svelte";
    import Portal from "../UI/GUI/Portal.svelte";

    interface Props {
        sourceChaId: string;
        close: () => void;
    }

    /*
     * Merges the card of character `sourceChaId` into another character as that character's new head
     * version (`mergeCharacterVersions`): the target's current card is kept as a snapshot under the
     * label typed here, and the target's existing chats are pinned to that snapshot or moved to the
     * new card. A move that would orphan chats' lore overrides comes back as a refusal listing them;
     * the dialog then offers pinning instead or pruning those overrides. The merge copies no chat and
     * changes nothing of the source; after it, the dialog offers the catalog's Character Trash action
     * for the source, which the user may decline. Backdrop and Escape close it, except while a
     * request runs; Escape yields to an alert or the terminal notice above it.
     */
    let { sourceChaId, close }: Props = $props();
    const strings = language.characterVersions;

    type ExistingChatsMode = CharacterVersionMergeRequest["existingChatsMode"];
    type View =
        | { kind: "form" }
        | { kind: "orphans"; preview: CharacterVersionOrphanedOverrides }
        | { kind: "done"; targetName: string; sourceName: string; label: string };

    let search = $state("");
    let targetId = $state<string | null>(null);
    let label = $state("");
    let existingChatsMode = $state<ExistingChatsMode>("pinPrevious");
    let busy = $state(false);
    let errorText = $state("");
    let view = $state<View>({ kind: "form" });
    let searchInput: HTMLInputElement | undefined = $state();

    const sourceName = $derived(findCharacter(sourceChaId)?.name ?? "");
    const targets = $derived.by(() => {
        const query = search.trim().toLowerCase();
        return characterList().filter(
            (entry): entry is ClientCharacter =>
                entry?.type === "character" &&
                entry.chaId !== sourceChaId &&
                !entry.trashTime &&
                (query === "" || (entry.name ?? "").toLowerCase().includes(query)),
        );
    });
    const target = $derived.by(() => {
        const entry = targetId === null ? undefined : findCharacter(targetId);
        return entry?.type === "character" && !entry.trashTime ? entry : undefined;
    });
    const canMerge = $derived(target !== undefined && label.trim() !== "" && !busy);

    /** The label a target's current card is kept under unless the user types another. */
    function defaultLabel(chaId: string): string {
        const entry = findCharacter(chaId);
        if (entry?.type !== "character") {
            return "v1";
        }
        const own = characterCardVersion(entry).trim();
        return own || `v${(entry.versions?.length ?? 0) + 1}`;
    }

    function chooseTarget(chaId: string) {
        if (busy || targetId === chaId) {
            return;
        }
        targetId = chaId;
        label = defaultLabel(chaId);
        errorText = "";
    }

    function refusalText(error: "groupArchived" | "stale" | "generating"): string {
        return error === "stale"
            ? strings.mergeStale
            : error === "generating"
              ? strings.mergeGenerating
              : strings.groupArchived;
    }

    async function merge(mode: ExistingChatsMode) {
        const targetChaId = targetId;
        const snapshotLabel = label.trim();
        if (busy || targetChaId === null || snapshotLabel === "") {
            return;
        }
        busy = true;
        errorText = "";
        const pruneToken = mode === "followLatest" && view.kind === "orphans" ? view.preview.pruneToken : undefined;
        try {
            const answer = await mergeCharacterVersions({
                targetChaId,
                sourceChaId,
                snapshotLabel,
                existingChatsMode: mode,
                ...(pruneToken ? { pruneToken } : {}),
            });
            if (!("error" in answer)) {
                view = {
                    kind: "done",
                    targetName: findCharacter(targetChaId)?.name ?? "",
                    sourceName: findCharacter(sourceChaId)?.name ?? sourceName,
                    label: answer.version.label,
                };
            } else if (answer.error === "chatLoreOverrideOrphaned") {
                view = { kind: "orphans", preview: answer };
                if (pruneToken) errorText = strings.pruneChanged;
            } else {
                errorText = refusalText(answer.error);
                view = { kind: "form" };
            }
        } catch (error) {
            console.error("[CharacterVersions]", error);
            errorText = strings.requestFailed;
            view = { kind: "form" };
        } finally {
            busy = false;
        }
    }

    async function trashSource() {
        if (busy || view.kind !== "done") {
            return;
        }
        busy = true;
        try {
            // The catalog's action: its two confirmations, then the trash route. Declining keeps this state.
            await removeChar(sourceChaId, view.sourceName);
        } catch (error) {
            console.error("[CharacterVersions]", error);
        } finally {
            busy = false;
        }
        const now = findCharacter(sourceChaId);
        if (!now || now.trashTime) {
            close();
        }
    }

    function requestClose() {
        if (!busy) {
            close();
        }
    }

    /** Escape closes this dialog before the global hotkey sees it; an alert or the terminal notice above closes first. */
    function closeOnEscape(event: KeyboardEvent) {
        // An Escape during IME composition only ends the composition.
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && !doingAlert() && get(terminalNotice) === null) {
            event.stopPropagation();
            event.preventDefault();
            requestClose();
        }
    }

    onMount(() => {
        searchInput?.focus();
    });
</script>

<svelte:document onkeydowncapture={closeOnEscape} />

<Portal>
    <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 text-textcolor"
        role="presentation"
        data-character-version-merge-dialog
        {@attach backdropDismiss(requestClose)}
    >
        <div
            class="flex max-h-full w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-md border border-darkborderc bg-darkbg p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="character-version-merge-title"
        >
            <div class="flex items-center gap-2">
                <h2 id="character-version-merge-title" class="mt-0 mb-0 grow text-lg font-semibold">
                    {strings.mergeTitle}
                </h2>
                <button
                    class="text-textcolor2 hover:text-textcolor disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={strings.close}
                    disabled={busy}
                    onclick={requestClose}
                >
                    <XIcon size={20} />
                </button>
            </div>

            {#if view.kind === "form"}
                <div class="flex flex-col gap-1">
                    <span class="text-sm text-textcolor2">{strings.mergeSource}</span>
                    <span class="truncate" data-merge-source-name>{sourceName}</span>
                </div>

                <div class="flex flex-col gap-1">
                    <label class="text-sm text-textcolor2" for="character-version-merge-search">
                        {strings.mergeTarget}
                    </label>
                    <input
                        bind:this={searchInput}
                        id="character-version-merge-search"
                        type="search"
                        autocomplete="off"
                        class="rounded-md border border-darkborderc bg-transparent p-2 text-textcolor focus:border-borderc focus:outline-hidden"
                        placeholder={strings.mergeSearch}
                        disabled={busy}
                        bind:value={search}
                    />
                    <div
                        class="flex max-h-48 flex-col overflow-y-auto rounded-md border border-darkborderc"
                        data-merge-targets
                    >
                        {#each targets as entry (entry.chaId)}
                            {@const chosen = entry.chaId === targetId}
                            {@const version = characterCardVersion(entry).trim()}
                            <button
                                class="flex items-center gap-2 p-2 text-left hover:bg-selected disabled:cursor-not-allowed"
                                class:bg-selected={chosen}
                                aria-pressed={chosen}
                                disabled={busy}
                                data-merge-target={entry.chaId}
                                onclick={() => chooseTarget(entry.chaId)}
                            >
                                <span class="grow truncate">{entry.name}</span>
                                {#if version}
                                    <span class="shrink-0 text-sm text-textcolor2">{version}</span>
                                {/if}
                            </button>
                        {:else}
                            <span class="p-2 text-sm text-textcolor2">{strings.mergeNoTargets}</span>
                        {/each}
                    </div>
                </div>

                <div class="flex flex-col gap-1">
                    <label class="text-sm text-textcolor2" for="character-version-merge-label">
                        {strings.mergeLabel}
                    </label>
                    <input
                        id="character-version-merge-label"
                        type="text"
                        autocomplete="off"
                        class="rounded-md border border-darkborderc bg-transparent p-2 text-textcolor focus:border-borderc focus:outline-hidden disabled:opacity-50"
                        disabled={busy || target === undefined}
                        bind:value={label}
                        data-merge-label
                    />
                    <span class="text-xs text-textcolor2">{strings.mergeLabelHelp}</span>
                </div>

                <fieldset class="flex flex-col gap-1" disabled={busy}>
                    <legend class="mb-1 text-sm text-textcolor2">{strings.mergeExistingChats}</legend>
                    <label class="flex items-start gap-2">
                        <input
                            type="radio"
                            name="character-version-merge-mode"
                            value="pinPrevious"
                            bind:group={existingChatsMode}
                        />
                        <span>{strings.mergePinPrevious}</span>
                    </label>
                    <label class="flex items-start gap-2">
                        <input
                            type="radio"
                            name="character-version-merge-mode"
                            value="followLatest"
                            bind:group={existingChatsMode}
                        />
                        <span>{strings.mergeFollowLatest}</span>
                    </label>
                </fieldset>

                {#if errorText}
                    <p class="mt-0 mb-0 text-sm text-draculared" role="alert" data-merge-error>{errorText}</p>
                {/if}

                <div class="flex justify-end gap-2">
                    <Button size="sm" styled="outlined" disabled={busy} onclick={requestClose}>{strings.close}</Button>
                    <Button size="sm" disabled={!canMerge} onclick={() => merge(existingChatsMode)}>
                        {strings.mergeSubmit}
                    </Button>
                </div>
            {:else if view.kind === "orphans"}
                <p class="mt-0 mb-0 text-sm">{strings.mergeOrphaned}</p>
                <ul class="mt-0 mb-0 flex flex-col gap-2 pl-0" data-merge-orphans>
                    {#each view.preview.chats as chat (chat.chatId)}
                        <li class="list-none rounded-md border border-darkborderc p-2">
                            <div class="truncate font-semibold">{chat.name}</div>
                            <div class="text-sm text-textcolor2 break-words">
                                {chat.entries.map((entry) => entry.name).join(", ")}
                            </div>
                        </li>
                    {/each}
                </ul>
                {#if errorText}
                    <p class="mt-0 mb-0 text-sm text-draculared" role="alert" data-merge-error>{errorText}</p>
                {/if}
                <div class="flex flex-wrap justify-end gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={busy}
                        onclick={() => {
                            view = { kind: "form" };
                        }}>{strings.back}</Button
                    >
                    <Button size="sm" styled="danger" disabled={busy} onclick={() => merge("followLatest")}
                        >{strings.mergeOrphanedPrune}</Button
                    >
                    <Button
                        size="sm"
                        disabled={busy}
                        onclick={() => {
                            existingChatsMode = "pinPrevious";
                            void merge("pinPrevious");
                        }}>{strings.mergeOrphanedPin}</Button
                    >
                </div>
            {:else}
                <p class="mt-0 mb-0" role="status" data-merge-done>
                    {strings.mergeDone(view.targetName, view.sourceName, view.label)}
                </p>
                <p class="mt-0 mb-0 text-sm text-textcolor2">{strings.mergeSourceKept(view.sourceName)}</p>
                <div class="flex flex-wrap justify-end gap-2">
                    <Button size="sm" styled="danger" disabled={busy} onclick={trashSource}>
                        {strings.trashSource}
                    </Button>
                    <Button size="sm" disabled={busy} onclick={requestClose}>{strings.keepSource}</Button>
                </div>
            {/if}
        </div>
    </div>
</Portal>
