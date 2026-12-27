<script lang="ts">
    import { onMount } from "svelte";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import {
        browserLogCount,
        clearBrowserLog,
        formatBrowserLog,
        isBrowserLogEnabled,
        readBrowserLog,
        setBrowserLogEnabled,
    } from "src/ts/diagnostics/browserLog";
    import { isDebugLogEnabled, setDebugLogEnabled } from "src/ts/diagnostics/debugLog";
    import { downloadFile } from "src/ts/globalApi.svelte";

    /**
     * Settings → Advanced → Developer & diagnostics: the opt-in browser log of
     * `src/ts/diagnostics/browserLog.ts` (console output, toasts, and error dialogs, with their text, in
     * this browser's IndexedDB). The switch applies at once and to later page loads. The count is read on
     * open and after each action; Download writes the stored entries as text, Clear deletes them.
     * The debug output switch (`src/ts/diagnostics/debugLog.ts`) sits here too: it decides whether
     * developer traces print to the console at all, which the browser log then records when it is on.
     */

    let enabled = $state(isBrowserLogEnabled());
    let debugEnabled = $state(isDebugLogEnabled());
    let count: number | null | undefined = $state(undefined);
    let busy = $state(false);
    let notice: string | null = $state(null);

    async function refreshCount() {
        count = await browserLogCount();
    }

    function toggle(check: boolean) {
        setBrowserLogEnabled(check);
        enabled = isBrowserLogEnabled();
        void refreshCount();
    }

    function toggleDebug(check: boolean) {
        setDebugLogEnabled(check);
        debugEnabled = isDebugLogEnabled();
    }

    async function download() {
        if (busy) {
            return;
        }
        busy = true;
        notice = null;
        try {
            const entries = await readBrowserLog();
            if (entries.length === 0) {
                notice = language.browserLogEmpty;
                return;
            }
            const stamp = new Date().toISOString().replace(/[-:.]/g, "");
            await downloadFile(`monolith-browser-log-${stamp}.txt`, formatBrowserLog(entries));
        } catch {
            notice = language.browserLogFailed;
        } finally {
            busy = false;
            void refreshCount();
        }
    }

    async function clear() {
        if (busy) {
            return;
        }
        busy = true;
        notice = null;
        try {
            await clearBrowserLog();
        } catch {
            notice = language.browserLogFailed;
        } finally {
            busy = false;
            void refreshCount();
        }
    }

    onMount(() => {
        void refreshCount();
    });
</script>

<div class="mt-4 flex flex-col gap-2">
    <span class="text-textcolor">{language.browserLog}</span>
    <span class="text-textcolor2 text-xs">{language.browserLogDesc}</span>
    <CheckInput check={enabled} onChange={toggle} name={language.browserLogEnable} />
    <div class="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onclick={download}>{language.browserLogDownload}</Button>
        <Button size="sm" disabled={busy} onclick={clear}>{language.browserLogClear}</Button>
    </div>
    {#if count === null}
        <span class="text-textcolor2 text-xs">{language.browserLogCountUnavailable}</span>
    {:else if count !== undefined}
        <span class="text-textcolor2 text-xs">{language.browserLogCount.replace("{{count}}", String(count))}</span>
    {/if}
    {#if notice}
        <span class="text-draculared text-sm">{notice}</span>
    {/if}
    <CheckInput check={debugEnabled} onChange={toggleDebug} name={language.debugLogEnable} />
    <span class="text-textcolor2 text-xs">{language.debugLogDesc}</span>
</div>
