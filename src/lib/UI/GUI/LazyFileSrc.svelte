<script lang="ts">
    import type { Snippet } from "svelte";
    import { holdFileSrc, recoverDirectAssetElement } from "src/ts/globalApi.svelte";

    /**
     * A stored file's preview, read through `holdFileSrc` (`src/ts/globalApi.svelte.ts`, which owns the object URL)
     * once the wrapper first comes within 200px of the viewport (at once without `IntersectionObserver`). The hold
     * lasts until the path changes or the wrapper unmounts; scrolling away does not release it.
     */

    interface Props {
        /** Held once the wrapper nears the viewport, released when the path changes or it unmounts. */
        path: string;
        /** The preview, given the file's source URL; nothing renders before it loads or when it fails. */
        children: Snippet<[string]>;
        /** The wrapper's class: give it the preview's size, so an unloaded preview takes its place. */
        class?: string;
        /**
         * Ask for the server's thumbnail variant of this width when the page can use direct asset URLs; the
         * original is held otherwise. Leave it unset for audio, video and full-size views.
         */
        thumbnailSize?: 256 | 512;
    }

    const { path, children, class: className = "", thumbnailSize }: Props = $props();

    let anchor: HTMLElement | undefined = $state();
    // The path the wrapper was seen near the viewport with: a row reused for another file (a removal
    // shifts the list) waits to be seen again.
    let seenPath: string | null = $state(null);
    let loaded: { path: string; src: string } | null = $state(null);

    $effect(() => {
        const wanted = path;
        if (!anchor || seenPath === wanted) {
            return;
        }
        if (typeof IntersectionObserver === "undefined") {
            seenPath = wanted;
            return;
        }
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    seenPath = wanted;
                }
            },
            { rootMargin: "200px" },
        );
        observer.observe(anchor);
        return () => observer.disconnect();
    });

    $effect(() => {
        const wanted = path;
        const size = thumbnailSize;
        if (seenPath !== wanted) {
            return;
        }
        let current = true;
        const source = holdFileSrc(wanted, { thumbnailSize: size });
        source.src.then((src) => {
            if (current) {
                loaded = { path: wanted, src };
            }
        });
        return () => {
            current = false;
            source.release();
        };
    });
</script>

<div bind:this={anchor} class={className} onerrorcapture={(event) => void recoverDirectAssetElement(event.target)}>
    {#if loaded && loaded.path === path && loaded.src}
        {@render children(loaded.src)}
    {/if}
</div>
