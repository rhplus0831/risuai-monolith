<script lang="ts">
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
    import { ParseMarkdown } from "src/ts/parser/parser.svelte";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { holdsClosedMedia } from "src/ts/parser/remoteMedia";
    import { loadsUnasked, mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";
    import { parseMultilangString, toLangName } from "src/ts/util";

    interface Props {
        value: string;
        markdown?: boolean;
        /** The character whose notes these are: their files load as its chats' files do, after the person's answer. */
        chaId?: string;
    }

    let { value, markdown = false, chaId }: Props = $props();
    let valueObject: { [code: string]: string } = $derived(parseMultilangString(value));

    let userLang = $derived(settings.ui.language);

    const languages = $derived(Object.keys(valueObject).filter((lang) => valueObject[lang].trim()));
    // A tab click overrides this choice only until the notes or UI language change.
    let selectedLang = $derived.by(() => {
        if (languages.includes(userLang)) return userLang;
        if (languages.includes("en")) return "en";
        if (languages.includes("xx")) return "xx";
        return languages[0] ?? "xx";
    });

    let sortedLangs = $derived.by(() => {
        const prioritized = languages.find((k) => k === userLang);
        if (!prioritized) return { priority: null, rest: languages };
        return {
            priority: prioritized,
            rest: languages.filter((k) => k !== prioritized),
        };
    });

    function renderMarkdownNotes(text: string) {
        // Subscribe before the parser awaits so the selected notes update with the import policy.
        void cssImportTrust.cssImportPolicyVersion;
        // Realm listings and creator notes come from strangers: a macro filled in there could carry the user's
        // persona or chat to the author's server in an image URL.
        // A plugin can write a character's notes and put what it has read into an address, so theirs are closed.
        const mayLoad = chaId === undefined ? null : loadsUnasked;
        return ParseMarkdown(text, null, "normal", -1, {}, undefined, undefined, { literalStyles: true, mayLoad });
    }
    const gate = $derived(chaId === undefined ? undefined : mediaGate(chaId));
</script>

<div class="flex flex-col">
    <div class="flex flex-wrap max-w-fit p-1 gap-2 items-center">
        {#if sortedLangs.priority}
            {#if sortedLangs.priority !== "xx" || languages.length === 1}
                <button
                    class="bg-bgcolor py-2 rounded-lg px-4"
                    class:ring-1={selectedLang === sortedLangs.priority}
                    onclick={(e) => {
                        e.stopPropagation();
                        selectedLang = sortedLangs.priority;
                    }}>{toLangName(sortedLangs.priority)}</button
                >
            {/if}
            {#if sortedLangs.rest.length > 0}
                <div class="border-l border-l-selected h-6"></div>
            {/if}
        {/if}
        {#each sortedLangs.rest as lang}
            {#if lang !== "xx" || languages.length === 1}
                <button
                    class="bg-bgcolor py-2 rounded-lg px-4"
                    class:ring-1={selectedLang === lang}
                    onclick={(e) => {
                        e.stopPropagation();
                        selectedLang = lang;
                    }}>{toLangName(lang)}</button
                >
            {/if}
        {/each}
    </div>
    {#if markdown}
        <div
            class="ml-2 max-w-full wrap-break-word text chat chattext prose"
            class:prose-invert={$ColorSchemeTypeStore !== "light"}
        >
            {#await renderMarkdownNotes(valueObject[selectedLang]) then md}
                {#if holdsClosedMedia(md) && gate}
                    <!-- With another answer the media go in closed again. `prose` drops the outer margins of its own
                         children only. -->
                    {#key `${gate.key} ${md}`}
                        <div
                            class="[&>:first-child]:mt-0 [&>:last-child]:mb-0"
                            {@attach (root) => openMedia(root, gate)}
                        >
                            {@html md}
                        </div>
                    {/key}
                {:else}
                    {@html md}
                {/if}
            {/await}
        </div>
    {:else}
        <div
            class="ml-2 max-w-full wrap-break-word text chat chattext prose"
            class:prose-invert={$ColorSchemeTypeStore !== "light"}
        >
            {valueObject[selectedLang]}
        </div>
    {/if}
</div>
