<script lang="ts">
    import { getAbortSignal } from "svelte";
    import { alertError } from "src/ts/alert";
    import { pluginHooks } from "src/ts/plugins/pluginHooks";
    import { getModules } from "src/ts/process/modules";
    import { activePreset } from "src/ts/storage/settingsViews.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { chatCoordinates, currentChatRef } from "src/ts/storage/chatStore.svelte";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { ParseMarkdown, risuChatParserForDisplay } from "src/ts/parser/parser.svelte";
    import { holdsClosedMedia } from "src/ts/parser/remoteMedia";
    import { mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";
    import { moduleBackgroundEmbedding, ReloadGUIPointer } from "src/ts/stores.svelte";
    import { isCbsPlainText } from "../../../shared/cbs/evaluator.ts";
    import type { customscript } from "../../../shared/database.ts";

    const isDisplayRule = (script: customscript) => script?.type === "editdisplay";

    // The open chat's card: a chat pinned to a character version shows its snapshot's background.
    const currentCharacter = $derived(effectiveCharacter());
    const chatId = $derived(currentChatRef()?.chatId);
    const background = $derived.by(() => {
        const card = currentCharacter?.backgroundHTML;
        return card || $moduleBackgroundEmbedding ? (card || "") + "\n" + $moduleBackgroundEmbedding : "";
    });
    let html = $state("");
    let root = $state<HTMLElement | null>(null);
    const gate = $derived(holdsClosedMedia(html) ? mediaGate(currentChatRef()?.chaId) : undefined);
    $effect(() => {
        if (root && html && gate) return openMedia(root, gate);
    });

    $effect.pre(() => {
        // Clear the last render before a change of chat, card, template or CSS permissions can paint.
        html = "";
        const chara = currentCharacter;
        const source = background;
        if (!chara || !source) return;
        void chatId;
        void $ReloadGUIPointer;
        void cssImportTrust.cssImportPolicyVersion;

        const text = $derived(risuChatParserForDisplay(source, { chara }));
        // Display scripts and a second CBS pass can read history even when the tab's expansion
        // stays the same. Keep that dependency for CBS backgrounds with either kind of work.
        const hasCbs = !isCbsPlainText(source);
        const dynamicDisplay = $derived(
            !isCbsPlainText(text) ||
                activePreset.regex?.some(isDisplayRule) ||
                chara.customscript?.some(isDisplayRule) ||
                (chara.type === "character" && chara.triggerscript?.length) ||
                getModules().some((module) => module?.trigger?.length || module?.regex?.some(isDisplayRule)),
        );
        const displayHistory = $derived.by(() => {
            if (!hasCbs) return;
            // The plugin registry is a plain Set. Check it again on each transcript change.
            const coordinates = chatCoordinates(currentChatRef());
            return pluginHooks.editdisplay.size || dynamicDisplay ? coordinates : undefined;
        });
        // Keep media mounted until the sanitized output changes.
        $effect(() => {
            void displayHistory;
            const signal = getAbortSignal();
            void ParseMarkdown(text, chara, "back", -1, {}, undefined, signal).then(
                (rendered) => {
                    if (!signal.aborted) html = rendered;
                },
                (error) => {
                    if (signal.aborted) return;
                    html = "";
                    alertError(error);
                },
            );
        });
    });
</script>

{#if currentCharacter && background}
    <!-- With another answer the media go in closed again. -->
    {#key `${$ReloadGUIPointer} ${gate?.key}`}
        <div class="absolute top-0 left-0 w-full h-full" bind:this={root}>
            {@html html}
        </div>
    {/key}
{/if}
