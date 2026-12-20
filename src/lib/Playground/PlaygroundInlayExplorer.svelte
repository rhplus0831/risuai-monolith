<script lang="ts">
    import { onDestroy } from "svelte";
    import { SvelteSet } from "svelte/reactivity";

    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { getInlayAssetBlob, getInlayMedia, listInlayAssets, removeInlayAsset } from "src/ts/process/files/inlays";
    import type { InlayResource } from "../../../shared/resources.ts";
    import Button from "../UI/GUI/Button.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import LazyFileSrc from "../UI/GUI/LazyFileSrc.svelte";

    /**
     * Browses and deletes inlays through `src/ts/process/files/inlays.ts`.
     * `listInlayAssets` reads server metadata without media bytes. Image cards use
     * the current asset key from `getInlayMedia` and hold a lazy thumbnail near the viewport.
     * Audio and video load only on Preview. A successful deletion and destruction revoke
     * their object URLs and keep pending loads from creating a new one.
     * Batch deletion takes the ids selected when the confirmation opens, and selection
     * controls are disabled while it runs. A failed deletion shows an error and leaves
     * its inlay listed, selected and previewable.
     * Sizes use metadata `size`, falling back to text length and then zero.
     * Mounted by `src/lib/Playground/PlaygroundMenu.svelte` for `PlaygroundStore` id 14.
     */

    const PAGE_SIZE = 36;

    let allAssets = $state<[string, InlayResource][]>([]);
    let displayCount = $state(PAGE_SIZE);
    let loading = $state(true);
    let loadMoreSentinel: HTMLDivElement | null = $state(null);
    // For revoking
    let previewURLs = $state<Map<string, string>>(new Map());
    let destroyed = false;
    // Ids whose deletion succeeded.
    const removedIds = new Set<string>();
    let selection = $state<Set<string>>(new SvelteSet());
    // Audio and video cards whose Preview was clicked; their blobs are read only then.
    const loadedMediaIds = new SvelteSet<string>();
    // A confirmed batch deletion is running.
    let deleting = $state(false);

    const displayedAssets = $derived(allAssets.slice(0, displayCount));
    const hasMore = $derived(displayCount < allAssets.length);
    const hasSelection = $derived(selection.size > 0);

    const getPreviewURL = async (id: string) => {
        if (previewURLs.has(id)) return previewURLs.get(id)!;
        const result = await getInlayAssetBlob(id);
        if (destroyed || removedIds.has(id)) return null;
        if (previewURLs.has(id)) return previewURLs.get(id)!;
        if (result) {
            const url = URL.createObjectURL(result.data);
            previewURLs.set(id, url);
            return url;
        }
        return null;
    };

    const toggleSelect = (id: string) => {
        if (selection.has(id)) {
            selection.delete(id);
        } else {
            selection.add(id);
        }
    };

    const selectAll = () => {
        displayedAssets.forEach(([id]) => selection.add(id));
    };

    const deselectAll = () => {
        selection.clear();
    };

    /** Deletes one inlay and drops its card; a failure shows an error and changes nothing else. */
    const removeAsset = async (id: string) => {
        try {
            await removeInlayAsset(id);
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
            return;
        }
        removedIds.add(id);
        if (previewURLs.has(id)) {
            URL.revokeObjectURL(previewURLs.get(id)!);
            previewURLs.delete(id);
        }
        loadedMediaIds.delete(id);
        selection.delete(id);
        allAssets = allAssets.filter(([assetId]) => assetId !== id);
    };

    const deleteAsset = async (id: string, name: string) => {
        if (!(await alertConfirm(language.playground.inlayDeleteConfirm.replace("{name}", name)))) {
            return;
        }
        await removeAsset(id);
    };

    const deleteSelected = async () => {
        if (deleting || selection.size === 0) return;
        const targets = [...selection];
        if (
            !(await alertConfirm(
                language.playground.inlayDeleteMultipleConfirm.replace("{count}", targets.length.toString()),
            ))
        ) {
            return;
        }
        deleting = true;
        try {
            for (const id of targets) {
                await removeAsset(id);
            }
        } finally {
            deleting = false;
        }
    };

    const formatSize = (bytes: number) => {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    const getAssetSize = (asset: InlayResource) => {
        return formatSize(asset.size ?? asset.text?.length ?? 0);
    };

    let observer: IntersectionObserver | null = null;
    $effect(() => {
        if (!loadMoreSentinel || !hasMore) {
            observer?.disconnect();
            return;
        }

        const loadMore = () => {
            if (!hasMore || loading) {
                return;
            }

            loading = true;
            displayCount += PAGE_SIZE;
            queueMicrotask(() => {
                loading = false;
            });
        };

        observer?.disconnect();
        observer = new IntersectionObserver(
            (entries) => {
                if (entries[0]?.isIntersecting) {
                    loadMore();
                }
            },
            {
                root: null,
                rootMargin: "200px 0px",
                threshold: 0,
            },
        );
        observer.observe(loadMoreSentinel);

        return () => {
            observer?.disconnect();
            observer = null;
        };
    });

    onDestroy(() => {
        destroyed = true;
        previewURLs.forEach((url) => URL.revokeObjectURL(url));
        observer?.disconnect();
    });

    const loadAssets = async () => {
        loading = true;
        allAssets = await listInlayAssets();
        loading = false;
    };
    loadAssets();
</script>

<h2 class="text-4xl text-textcolor mt-6 font-black relative">{language.playground.inlayExplorer}</h2>

<header class="flex flex-wrap gap-4 py-6 items-center sticky top-0 bg-bgcolor">
    <span class="text-textcolor2"
        >{language.playground.inlayTotalAssets.replace("{count}", allAssets.length.toString())}</span
    >
    {#if allAssets.length > 0}
        <div class="flex gap-2 ml-auto">
            {#if hasSelection}
                <Button onclick={deleteSelected} disabled={deleting} styled="danger" size="sm"
                    >{language.playground.inlayDeleteSelected}</Button
                >
                <Button onclick={deselectAll} disabled={deleting} styled="primary" size="sm"
                    >{language.playground.inlayDeselectAll} ({selection.size})</Button
                >
            {:else}
                <Button onclick={selectAll} disabled={deleting} styled="primary" size="sm"
                    >{language.playground.inlaySelectAll}</Button
                >
            {/if}
        </div>
    {/if}
</header>

{#if allAssets.length === 0 && !loading}
    <div class="text-center py-12 text-textcolor2">
        <p class="text-lg">{language.playground.inlayEmpty}</p>
        <p class="text-sm mt-2">{language.playground.inlayEmptyDesc}</p>
    </div>
{:else}
    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {#each displayedAssets as [id, asset] (id)}
            <div class="border border-darkborderc rounded-lg p-4 bg-darkbg">
                <div class="flex items-center gap-2 mb-3">
                    <CheckInput
                        check={selection.has(id)}
                        disabled={deleting}
                        hiddenName
                        margin={false}
                        onChange={() => toggleSelect(id)}
                    />
                    <span class="px-2 py-1 text-xs rounded bg-darkbutton text-textcolor2">
                        {asset.type}
                    </span>
                </div>
                <div class="mb-3">
                    {#if asset.type === "image"}
                        {#await getInlayMedia(id) then media}
                            {#if media?.type === "image"}
                                <LazyFileSrc path={media.asset} class="w-full h-40" thumbnailSize={256}>
                                    {#snippet children(src)}
                                        <img
                                            alt={asset.name}
                                            class="w-full h-full object-contain rounded bg-black/20"
                                            {src}
                                        />
                                    {/snippet}
                                </LazyFileSrc>
                            {/if}
                        {/await}
                    {:else if asset.type === "video" || asset.type === "audio"}
                        {#if !loadedMediaIds.has(id)}
                            <Button onclick={() => loadedMediaIds.add(id)} size="sm">{language.preview}</Button>
                        {:else if asset.type === "video"}
                            {#await getPreviewURL(id) then url}
                                {#if url}
                                    <video class="w-full h-40 object-contain rounded bg-black/20" controls src={url}>
                                        <track kind="captions" />
                                    </video>
                                {/if}
                            {/await}
                        {:else}
                            {#await getPreviewURL(id) then url}
                                {#if url}
                                    <audio class="w-full" controls src={url}>
                                        <track kind="captions" />
                                    </audio>
                                {/if}
                            {/await}
                        {/if}
                    {/if}
                </div>

                <div class="flex justify-between items-start mb-2">
                    <div class="flex-1 min-w-0">
                        <p class="text-textcolor font-medium truncate" title={asset.name}>{asset.name}</p>
                        {#if asset.name !== id}
                            <p class="text-textcolor2 text-xs truncate" title={id}>{id}</p>
                        {/if}
                    </div>
                </div>

                <div class="text-textcolor2 text-sm mb-3">
                    {#if asset.width && asset.height}
                        <span>{asset.width}x{asset.height} • </span>
                    {/if}
                    <span>{getAssetSize(asset)}</span>
                    <div>
                        {typeof asset.created === "number" && Number.isFinite(asset.created)
                            ? new Date(asset.created).toLocaleString()
                            : language.playground.inlayUnknownDate}
                    </div>
                </div>

                <Button onclick={() => deleteAsset(id, asset.name)} styled="danger" size="sm"
                    >{language.playground.inlayDelete}</Button
                >
            </div>
        {/each}
    </div>

    {#if hasMore}
        <div bind:this={loadMoreSentinel} class="h-12 flex items-center justify-center text-textcolor2 text-sm">
            {language.playground.inlayLoading}
        </div>
    {/if}
{/if}
