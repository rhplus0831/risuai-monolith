<script lang="ts">
    import { getAbortSignal } from "svelte";
    import { alertError } from "src/ts/alert";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { currentChatRef } from "src/ts/storage/chatStore.svelte";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { ParseMarkdown, risuChatParserForDisplay } from "src/ts/parser/parser.svelte";
    import { moduleBackgroundEmbedding, ReloadGUIPointer } from "src/ts/stores.svelte";

    // The open chat's card: a chat pinned to a character version shows its snapshot's background.
    const currentCharacter = $derived(effectiveCharacter());
    const chatId = $derived(currentChatRef()?.chatId);
    const background = $derived.by(() => {
        const card = currentCharacter?.backgroundHTML;
        return card || $moduleBackgroundEmbedding ? (card || "") + "\n" + $moduleBackgroundEmbedding : "";
    });
    let html = $state("");

    $effect.pre(() => {
        // Clear the last render before a change of chat, card, template or CSS permissions can paint.
        html = "";
        const chara = currentCharacter;
        const source = background;
        if (!chara || !source) return;
        void chatId;
        void $ReloadGUIPointer;
        void cssImportTrust.cssImportPolicyVersion;

        // Transcript changes re-evaluate CBS and display scripts. Keep media mounted until the
        // sanitized output actually changes, even while the latest transform is still running.
        $effect(() => {
            const signal = getAbortSignal();
            const text = risuChatParserForDisplay(source, { chara });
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
    {#key $ReloadGUIPointer}
        <div class="absolute top-0 left-0 w-full h-full">
            {@html html}
        </div>
    {/key}
{/if}
