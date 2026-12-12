<script lang="ts">
    import { untrack } from "svelte";
    import { assetPreviewKind, characterAssetNames, matchingAssetIndices } from "src/ts/assetList";
    import type { AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { effectiveCharacterState } from "src/ts/storage/characterVersions.svelte";
    import { FileIcon, FileMusicIcon, PlusIcon } from "@lucide/svelte";
    import { alertError } from "src/ts/alert";
    import { savePickedFiles } from "src/ts/storage/assetQueue";
    import { ASSET_LIST_PAGE, selectMultipleFileHandles } from "src/ts/util";
    import Button from "../UI/GUI/Button.svelte";
    import LazyFileSrc from "../UI/GUI/LazyFileSrc.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import { language } from "../../lang";

    /**
     * A character's additional assets as a picker (`onSelect` gets the picked row), with search and paging reset per
     * character. Only a chat following the head can add stickers. After saving all files, append every row
     * to the same head in one write. A failed save alerts and adds none.
     */

    interface Props {
        currentCharacter: AnyClientCharacter;
        onSelect: (additionalAsset: readonly [string, string, string]) => void;
    }

    const { currentCharacter, onSelect }: Props = $props();

    // A pinned chat can display the head while its snapshot loads or is unavailable.
    function uploadTarget() {
        const state = effectiveCharacterState();
        if (state.state === "head" && state.character === currentCharacter && state.character.type === "character") {
            return state.character;
        }
    }

    async function addAssets() {
        const head = uploadTarget();
        if (!head) return;
        const files = await selectMultipleFileHandles(["png", "webp", "mp4", "mp3", "gif"]);
        if (!files.length || uploadTarget() !== head) return;
        const extension = (file: File) => file.name.split(".").pop().toLowerCase();
        let keys: string[];
        try {
            keys = await savePickedFiles(files, extension);
        } catch (error) {
            alertError(error);
            return;
        }
        if (uploadTarget() !== head) return;
        head.additionalAssets = [
            ...(head.additionalAssets ?? []),
            ...files.map((file, i): [string, string, string] => [file.name, keys[i], extension(file)]),
        ];
    }

    // Search and paging reset per character; each query starts at the first page of matches.
    const ownerId = $derived(currentCharacter.chaId);
    let assetQuery = $derived.by(() => {
        ownerId;
        return "";
    });
    let shown = $derived.by(() => {
        ownerId;
        assetQuery;
        return ASSET_LIST_PAGE;
    });
    const matchedAssets = $derived.by(() => {
        const chaId = ownerId;
        const query = assetQuery.trim().toLowerCase();
        const list = currentCharacter.type === "character" ? currentCharacter.additionalAssets : undefined;
        const length = list?.length ?? 0;
        if (!query) return null;
        return length ? untrack(() => matchingAssetIndices(characterAssetNames(chaId, list), query)) : [];
    });
    const assetCount = $derived(
        matchedAssets?.length ??
            (currentCharacter.type === "character" ? (currentCharacter.additionalAssets?.length ?? 0) : 0),
    );
    const assetIndices = $derived(
        matchedAssets?.slice(0, shown) ?? Array.from({ length: Math.min(shown, assetCount) }, (_, index) => index),
    );
</script>

{#if currentCharacter.type === "character"}
    <div class="flex items-center w-full">
        {#if uploadTarget()}
            <button
                class="hover:text-green-500 bg-textcolor2 flex justify-center items-center w-16 h-16 m-1 rounded-md"
                onclick={addAssets}
            >
                <PlusIcon />
            </button>
        {/if}
        <TextInput className="m-1 min-w-0 flex-1" placeholder={language.search} bind:value={assetQuery} />
    </div>
    {#if matchedAssets?.length === 0}
        <div class="m-1 text-textcolor2">{language.noMatchingAssets}</div>
    {/if}
    {#if currentCharacter.additionalAssets}
        {#each assetIndices as index}
            {@const additionalAsset = currentCharacter.additionalAssets[index]}
            {@const preview = assetPreviewKind(additionalAsset)}
            <button
                onclick={() => {
                    onSelect(additionalAsset);
                }}
            >
                {#if !preview || preview === "audio"}
                    <div class="w-16 h-16 m-1 rounded-md bg-slate-500 flex flex-col justify-center items-center">
                        {#if preview === "audio"}
                            <FileMusicIcon />
                        {:else}
                            <FileIcon />
                        {/if}
                        <div class="w-16 px-1 text-ellipsis whitespace-nowrap overflow-hidden">
                            {additionalAsset[0]}
                        </div>
                    </div>
                {:else}
                    <LazyFileSrc
                        path={additionalAsset[1]}
                        class="w-16 h-16 m-1"
                        thumbnailSize={preview === "image" ? 256 : undefined}
                    >
                        {#snippet children(src)}
                            {#if preview === "video"}
                                <!-- svelte-ignore a11y_media_has_caption -->
                                <video class="w-16 h-16 rounded-md"><source {src} type="video/mp4" /></video>
                            {:else}
                                <img {src} class="w-16 h-16 rounded-md" alt={additionalAsset[0]} />
                            {/if}
                        {/snippet}
                    </LazyFileSrc>
                {/if}
            </button>
        {/each}
        {#if assetCount > shown}
            <Button className="m-1" onclick={() => (shown += ASSET_LIST_PAGE)}>{language.loadMore}</Button>
        {/if}
    {/if}
{/if}
