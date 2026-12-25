<script lang="ts">
    import { onDestroy } from "svelte";
    import { language } from "src/lang";
    import { MAX_ALLOWED_CSS_IMPORT_HOSTS } from "../../../shared/cssImportPolicy.ts";
    import { askAboutServers, closeServerDialog } from "src/ts/gui/serverDialog";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        cssImportTrust,
        allowCssImportHost,
        dismissPendingCssImportHost,
    } from "src/ts/parser/cssImportTrust.svelte";
    import Button from "../UI/GUI/Button.svelte";

    const full = $derived((settings.ui.allowedCssImportHosts?.length ?? 0) >= MAX_ALLOWED_CSS_IMPORT_HOSTS);

    onDestroy(closeServerDialog);

    /** The content that wants the domain can cover this bar or change its words, so a dialog asks once more. */
    async function allow(server: string, href: string) {
        const { ask: title, warning, everyChat, allow: agree } = language.cssImportTrust;
        const servers = [{ server, href }];
        if (await askAboutServers({ title, warning: `${warning} ${everyChat}`, servers, agree }))
            allowCssImportHost(server);
    }
</script>

{#if cssImportTrust.pendingCssImportHosts.length > 0}
    <div
        role="region"
        aria-label={language.cssImportTrust.blockedTitle}
        class="m-2 rounded-md border border-darkborderc bg-darkbg p-3 text-sm text-textcolor"
    >
        <p class="font-semibold">{language.cssImportTrust.blockedTitle}</p>
        <p class="mt-1 text-textcolor2">{language.cssImportTrust.warning}</p>
        {#if full}<p role="status">{language.cssImportTrust.limit}</p>{/if}
        <ul class="mt-2 max-h-40 overflow-y-auto space-y-2">
            {#each cssImportTrust.pendingCssImportHosts as item (item.host)}
                <li class="flex flex-wrap items-center gap-2">
                    <span class="min-w-0 flex-1 break-all" title={item.sampleUrl}>{item.host}</span>
                    <Button size="sm" disabled={full} onclick={() => allow(item.host, item.sampleUrl)}
                        >{language.cssImportTrust.allow}</Button
                    >
                    <Button size="sm" styled="outlined" onclick={() => dismissPendingCssImportHost(item.host)}
                        >{language.cssImportTrust.ignore}</Button
                    >
                </li>
            {/each}
        </ul>
    </div>
{/if}
