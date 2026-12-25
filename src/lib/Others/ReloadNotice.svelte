<script lang="ts">
    import { language } from "src/lang";
    import { dismissReloadNotice, refusedDrafts, reloadNotice } from "../../ts/alert";
    import { dismissServerUpdateNotice, serverUpdateNotice } from "../../ts/network/serverUpdateNotice";
    import { refusedNotice } from "../../ts/storage/chatStore.svelte";
    import { reloadKeepingTexts } from "../../ts/storage/editorDraftGuard.svelte";
    import { recoveryDrafts } from "../../ts/storage/recoveryDrafts.svelte";
    import RecoveryDrafts from "./RecoveryDrafts.svelte";
    import Button from "../UI/GUI/Button.svelte";

    /**
     * Shows the save-conflict notice opened by src/ts/storage/resourceSync.svelte.ts through
     * src/ts/alert.ts, plus a recovery-draft reminder from src/ts/storage/recoveryDrafts.svelte.ts.
     * Dismiss shows the next queued conflict reason, and clears the conflict store when none is queued.
     * Refused changes that wait as drafts (`refusedDrafts`) share one notice, which ends with their drafts;
     * the reminder speaks for the other drafts. Dismissing either lasts for this component lifetime, leaves
     * drafts intact and covers those it spoke for, so one filed later brings it back.
     * Review opens RecoveryDrafts and hides both while open. While recovery still owes rows an
     * answer (`recoveryDrafts.waiting`), a separate reminder says so until they settle or it is dismissed.
     * The server update notice offers a reload and dismisses by server build; util/headlessHost.mjs
     * reads data-server-update-notice and clicks [data-server-update-reload] button when idle.
     * The status panel sits above the alert layer and therefore above a plugin's full-screen container
     * without making the page inert or trapping focus. Its controls stop keydown, keyup and keypress
     * propagation so they cannot answer an underlying alert through src/ts/hotkey.ts; earlier capture
     * listeners still see those keys.
     */

    let dismissedDrafts: ReadonlySet<string> = $state.raw(new Set());
    const undismissed = (ids: Iterable<string>) =>
        recoveryDrafts.isOpen ? [] : [...ids].filter((id) => !dismissedDrafts.has(id));
    const refused = $derived(undismissed(refusedDrafts.keys()));
    const others = $derived(
        undismissed(recoveryDrafts.entries.map(({ id }) => id)).filter((id) => !refusedDrafts.has(id)),
    );
    let waitingDismissed = $state(false);
    const showWaiting = $derived(!waitingDismissed && recoveryDrafts.waiting > 0);
</script>

{#snippet drafts(text: string, ids: string[])}
    <div class="flex flex-col not-first:mt-4">
        <span class="text-textcolor whitespace-pre-wrap">{text}</span>
        <Button className="mt-4" onclick={() => recoveryDrafts.open()}>{language.recoveryDrafts.review}</Button>
        <Button className="mt-4" onclick={() => (dismissedDrafts = new Set([...dismissedDrafts, ...ids]))}
            >{language.resourceNoticeDismiss}</Button
        >
    </div>
{/snippet}

<!-- Conflict and draft notices stay above the alert layer and therefore above a plugin's full-screen container.
     They dismiss independently without becoming modal. -->
{#if $reloadNotice !== null || refused.length || others.length || showWaiting || $serverUpdateNotice !== null}
    <div
        class="fixed top-2 left-1/2 -translate-x-1/2 z-1110 w-max max-w-[calc(100%-1rem)] max-h-[calc(100dvh-1rem)] overflow-y-auto bg-darkbg border border-darkborderc p-4 break-any rounded-md flex flex-col shadow-lg"
        data-reload-notice={$reloadNotice !== null || refused.length ? "" : undefined}
        role="status"
        aria-live="polite"
    >
        <!-- A key on these buttons stays here: Enter would otherwise reach `hotkey.ts`, which answers the
             alert underneath (an `alertConfirm` would resolve as yes). -->
        <div
            class="flex flex-col"
            role="presentation"
            onkeydown={(event) => event.stopPropagation()}
            onkeyup={(event) => event.stopPropagation()}
            onkeypress={(event) => event.stopPropagation()}
        >
            {#if $reloadNotice !== null}
                <span class="text-textcolor whitespace-pre-wrap">{$reloadNotice}</span>
                <Button className="mt-4" onclick={dismissReloadNotice}>{language.resourceNoticeDismiss}</Button>
            {/if}
            {#if refused.length}
                {@render drafts(refusedNotice(refused.map((id) => refusedDrafts.get(id) ?? null)), refused)}
            {/if}
            {#if others.length}
                {@render drafts(language.resourceRecoveryDrafts, others)}
            {/if}
            {#if showWaiting}
                <div class="flex flex-col not-first:mt-4">
                    <span class="text-textcolor whitespace-pre-wrap">{language.recoveryDrafts.waiting}</span>
                    <Button className="mt-4" onclick={() => (waitingDismissed = true)}
                        >{language.resourceNoticeDismiss}</Button
                    >
                </div>
            {/if}
            {#if $serverUpdateNotice !== null}
                <div class="flex flex-col not-first:mt-4" data-server-update-notice={$serverUpdateNotice.serverBuild}>
                    <span class="text-textcolor whitespace-pre-wrap">
                        {language.serverUpdateNotice.replace("{build}", $serverUpdateNotice.serverBuild)}
                    </span>
                    <div class="contents" data-server-update-reload="">
                        <Button className="mt-4" onclick={reloadKeepingTexts}>{language.serverUpdateReload}</Button>
                    </div>
                    <Button className="mt-4" onclick={dismissServerUpdateNotice}
                        >{language.resourceNoticeDismiss}</Button
                    >
                </div>
            {/if}
        </div>
    </div>
{/if}

{#if recoveryDrafts.isOpen}
    <RecoveryDrafts />
{/if}
