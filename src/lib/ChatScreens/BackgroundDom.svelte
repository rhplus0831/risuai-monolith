<script lang="ts">
    import { selectedCharacter, type AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { ParseMarkdown, risuChatParserForDisplay } from "src/ts/parser/parser.svelte";
    import { moduleBackgroundEmbedding, ReloadGUIPointer } from "src/ts/stores.svelte";

    const currentCharacter = $derived(selectedCharacter());
    let backgroundHTML = $derived(currentCharacter?.backgroundHTML);
    let currentChar: AnyClientCharacter = $derived(currentCharacter);

    function renderBackground(background: string, chara: AnyClientCharacter) {
        // Track policy changes before the parser awaits, so the mounted background renders again.
        void cssImportTrust.cssImportPolicyVersion;
        return ParseMarkdown(risuChatParserForDisplay(background, { chara }), chara, "back");
    }
</script>

{#if backgroundHTML || $moduleBackgroundEmbedding}
    {#if currentCharacter !== undefined}
        {#key $ReloadGUIPointer}
            <div class="absolute top-0 left-0 w-full h-full">
                {#await renderBackground((backgroundHTML || "") + "\n" + ($moduleBackgroundEmbedding || ""), currentChar) then md}
                    {@html md}
                {/await}
            </div>
        {/key}
    {/if}
{/if}
