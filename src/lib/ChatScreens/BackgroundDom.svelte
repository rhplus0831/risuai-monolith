<script lang="ts">
    import { type AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { ParseMarkdown, risuChatParserForDisplay } from "src/ts/parser/parser.svelte";
    import { moduleBackgroundEmbedding, ReloadGUIPointer } from "src/ts/stores.svelte";

    // The open chat's card: a chat pinned to a character version shows its snapshot's background.
    const currentCharacter = $derived(effectiveCharacter());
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
