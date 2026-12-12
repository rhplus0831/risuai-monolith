<script lang="ts">
    import { defaultCBSRegisterArg, registerCBS } from "src/ts/cbs";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import { parseMarkdownSafe } from "src/ts/parser/parser.svelte";

    /**
     * Live CBS reference collected from `src/ts/cbs.ts` `registerCBS`. Search matches names or aliases.
     * Mounted by `src/lib/Playground/PlaygroundMenu.svelte` for `PlaygroundStore` id 13.
     */

    const doc: {
        name: string;
        html: string;
        alias: string[];
    }[] = [];
    let searchTerm = $state("");

    registerCBS({
        ...defaultCBSRegisterArg,
        registerFunction: ({ name, description, alias }) => {
            // Keep each sanitized description across filters while tracking Markdown settings.
            const html = $derived(parseMarkdownSafe(description, { forbidTags: ["mark"] }));
            doc.push({
                name,
                alias,
                get html() {
                    return html;
                },
            });
        },
    });

    const search = $derived(searchTerm.toLowerCase());
    const searchedDoc = $derived(
        doc.filter((item) => {
            return (
                item.name.toLowerCase().includes(search) ||
                item.alias.some((alias) => alias.toLowerCase().includes(search))
            );
        }),
    );
</script>

<h2 class="text-4xl text-textcolor my-6 font-black relative">CBS Docs Beta</h2>
<div class="max-w-4xl w-full p-6">
    <div class="mb-8 w-full">
        <TextInput placeholder="Search documentation..." className="w-full" fullwidth bind:value={searchTerm} />
    </div>

    <div class="grid gap-6">
        {#each searchedDoc as item (item)}
            <div class="rounded-lg border border-darkborderc p-6">
                <div class="flex items-start justify-between mb-4">
                    <h3 class="text-xl font-semibold text-textcolor">{item.name}</h3>
                </div>

                <div class="text-textcolor2 mb-4 leading-relaxed">
                    {@html item.html}
                </div>

                {#if item.alias.length > 0}
                    <div class="flex flex-wrap gap-2">
                        <span class="text-sm text-textcolor2 mr-2">Aliases:</span>
                        {#each item.alias as alias}
                            <span class="bg-darkbg text-textcolor2 text-xs px-2 py-1 rounded-full">{alias}</span>
                        {/each}
                    </div>
                {/if}
            </div>
        {/each}
    </div>

    {#if doc.length === 0}
        <div class="text-center py-12">
            <div class="text-gray-400 text-6xl mb-4">📚</div>
            <h3 class="text-xl text-gray-600 mb-2">No documentation found</h3>
            <p class="text-gray-500">Documentation will appear here when available.</p>
        </div>
    {/if}
</div>
