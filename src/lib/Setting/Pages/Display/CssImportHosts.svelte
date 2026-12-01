<script lang="ts">
    import { language } from "src/lang";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { normalizeCssImportHost } from "../../../../../shared/cssImportPolicy.ts";
    import { allowCssImportHost, removeCssImportHost } from "src/ts/parser/cssImportTrust.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";

    let input = $state("");
    let error = $state<"invalid" | "duplicate" | "limit" | null>(null);
    const id = $props.id();

    function add() {
        const host = normalizeCssImportHost(input);
        if (!host) {
            error = "invalid";
            return;
        }
        if (settings.ui.allowedCssImportHosts?.includes(host)) {
            error = "duplicate";
            return;
        }
        if (!allowCssImportHost(host)) {
            error = "limit";
            return;
        }
        input = "";
        error = null;
    }
</script>

<div class="text-textcolor">
    <h3 class="font-semibold">{language.cssImportTrust.title}</h3>
    <p class="mt-1 text-sm text-textcolor2">{language.cssImportTrust.description}</p>
    <p class="mt-1 text-sm text-textcolor2" id={`${id}-warning`}>{language.cssImportTrust.warning}</p>
    <label class="block mt-3 text-sm" for={id}>{language.cssImportTrust.domain}</label>
    <div class="mt-1 flex gap-2">
        <input
            {id}
            class="min-w-0 flex-1 rounded-md border border-darkborderc bg-bgcolor p-2"
            type="text"
            bind:value={input}
            placeholder="fonts.example.com"
            aria-invalid={error !== null}
            aria-describedby={`${id}-warning${error ? ` ${id}-error` : ""}`}
            oninput={() => (error = null)}
            onkeydown={(event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    add();
                }
            }}
        />
        <Button size="sm" onclick={add}>{language.cssImportTrust.add}</Button>
    </div>
    {#if error}<p id={`${id}-error`} role="alert" class="mt-1 text-sm">{language.cssImportTrust[error]}</p>{/if}
    <ul class="mt-3 space-y-2">
        {#each settings.ui.allowedCssImportHosts ?? [] as host (host)}
            <li class="flex items-center gap-2">
                <span class="min-w-0 flex-1 break-all">{host}</span>
                <Button size="sm" styled="outlined" onclick={() => removeCssImportHost(host)}
                    >{language.cssImportTrust.remove}</Button
                >
            </li>
        {/each}
    </ul>
</div>
