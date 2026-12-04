<script lang="ts">
    // Defer the asset facade until a load error needs its services.
    async function recover(event: Event) {
        const element = event.target;
        if (!(element instanceof Element)) return;
        const failedSrc = element.getAttribute("src");
        const { recoverDirectAssetElement } = await import("src/ts/globalApi.svelte");
        if (element.getAttribute("src") === failedSrc) await recoverDirectAssetElement(element);
    }

    /**
     * Cross-fades between portraits. An older source that resolves after a newer one is dropped.
     */
    let currentSrc = $state("");
    let oldSrc = $state("");

    interface Props {
        src?: string | Promise<string>;
        classType: "waifu" | "risu";
    }

    let { src = "", classType }: Props = $props();

    let sourceRun = 0;
    async function processSrc(src: string | Promise<string>) {
        const run = ++sourceRun;
        const resolved = await src;
        if (run !== sourceRun || resolved === currentSrc) return;
        oldSrc = resolved ? currentSrc : "";
        currentSrc = resolved;
    }

    $effect.pre(() => {
        void processSrc(src);
        return () => {
            sourceRun += 1;
        };
    });
</script>

{#if currentSrc}
    <div
        class="image-container"
        class:img-waifu={classType === "waifu"}
        class:img-risu={classType === "risu"}
        onerrorcapture={recover}
    >
        {#if oldSrc}
            <img src={oldSrc} alt="img" class="old-image" onanimationend={() => (oldSrc = "")} />
        {/if}
        <img src={currentSrc} alt="img" class:new-image={!!oldSrc} />
    </div>
{/if}

<style>
    .image-container {
        position: relative;
        overflow: hidden;
    }

    .image-container img {
        position: absolute;
        bottom: 0;
        left: 0;
        width: 100%;
        height: 100%;
        object-fit: scale-down;
        object-position: 50% 100%;
    }

    .old-image {
        animation: fadeOutFromNone 0.5s ease-out;
    }

    .new-image {
        animation: fadeInFromNone 0.5s ease-out;
    }
    .img-waifu {
        width: 100%;
        height: 90vh;
        margin-top: 10vh;
    }

    .img-risu {
        width: 100%;
        position: absolute;
        bottom: 0;
        left: 0;
        height: 100%;
    }

    @keyframes fadeInFromNone {
        0% {
            opacity: 0;
        }

        100% {
            opacity: 1;
        }
    }
    @keyframes fadeOutFromNone {
        0% {
            opacity: 1;
        }
        100% {
            opacity: 0;
        }
    }
</style>
