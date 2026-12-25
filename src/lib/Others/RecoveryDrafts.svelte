<script lang="ts">
    import { XIcon } from "@lucide/svelte";
    import { onMount } from "svelte";
    import { get } from "svelte/store";
    import { language } from "src/lang";
    import { alertConfirm, alertError, alertNormal, terminalNotice } from "src/ts/alert";
    import { alertStore } from "src/ts/stores.svelte";
    import { fileTagsOf, JOURNAL_ENTRY_TTL_MS, type ComposerValue, type DraftEntry } from "src/ts/storage/draftJournal";
    import {
        applyRecoveryDraft,
        recoveryDraftDetails,
        recoveryDraftReplacements,
    } from "src/ts/storage/journalRecovery";
    import { exportDrafts, recoveryApplyAttempts, recoveryDrafts } from "src/ts/storage/recoveryDrafts.svelte";
    import { copyText } from "./RequestLogs/requestLogView";

    /**
     * The recovery drafts modal over `recoveryDrafts` (`src/ts/storage/recoveryDrafts.svelte.ts`). It sits below
     * alerts so its confirmations stay visible. While it is open no key reaches the
     * app's shortcuts, even with focus moved outside it, except while an alert or the terminal notice is up. The
     * question before Apply names what the draft replaces although it changed since. Apply
     * reports the operations `applyRecoveryDraft` (`src/ts/storage/journalRecovery.ts`) skipped,
     * whether skipped content or refused memory was kept as a recovery draft, and the entries it left
     * in place because the draft does not tell whether they were deleted.
     */

    /** The names a dialog lists before it only counts the rest. */
    const MAX_NAMED = 10;
    const shortened = (names: string[]) =>
        names.length > MAX_NAMED
            ? [...names.slice(0, MAX_NAMED), language.recoveryDrafts.replacedMore(names.length - MAX_NAMED)]
            : names;

    let busy = $state(false);
    let copied = $state<string>();
    const disabled = $derived(busy || recoveryDrafts.refreshing);
    let panel: HTMLDivElement;
    let closeButton: HTMLButtonElement;

    onMount(() => {
        const previous = document.activeElement;
        if (disabled) panel.focus();
        else closeButton.focus();
        // Also contain keys if focus was moved outside this modal, leaving alerts above it alone.
        const outsideKey = (event: KeyboardEvent) => {
            if (alertStore.hasDialogs() || get(terminalNotice) !== null || panel.contains(event.target as Node)) return;
            if (event.type === "keydown") keydown(event);
            event.stopPropagation();
        };
        document.addEventListener("keydown", outsideKey, true);
        document.addEventListener("keyup", outsideKey, true);
        document.addEventListener("keypress", outsideKey, true);
        return () => {
            document.removeEventListener("keydown", outsideKey, true);
            document.removeEventListener("keyup", outsideKey, true);
            document.removeEventListener("keypress", outsideKey, true);
            if (previous instanceof HTMLElement && previous.isConnected && !alertStore.hasDialogs()) previous.focus();
        };
    });

    function keydown(event: KeyboardEvent) {
        event.stopPropagation();
        if (event.key === "Escape") {
            event.preventDefault();
            if (!disabled && !event.isComposing) recoveryDrafts.close();
        } else if (event.key === "Tab") {
            const buttons = [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            const first = buttons[0];
            const last = buttons.at(-1);
            if (!first) {
                event.preventDefault();
                panel.focus();
            } else if (
                !panel.contains(document.activeElement) ||
                (event.shiftKey && document.activeElement === first)
            ) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    }

    async function act(action: () => Promise<unknown>) {
        if (disabled) return;
        busy = true;
        try {
            await action();
        } catch (error) {
            alertError(`${language.recoveryDrafts.failed}\n${String(error)}`);
        } finally {
            busy = false;
        }
    }

    function apply(entry: DraftEntry, { name, deletion }: ReturnType<typeof recoveryDraftDetails>) {
        void act(async () => {
            if (entry.scope === "composer") {
                await applyRecoveryDraft(entry);
                recoveryDrafts.close();
                return;
            }
            let replaced: string[] = [];
            // Checking the earlier save cannot replay its writes. Only fresh writes need confirmation.
            if (!recoveryApplyAttempts.get(entry.id)?.confirm) {
                const { units, names } = await recoveryDraftReplacements(entry);
                replaced = units;
                const question = deletion
                    ? language.recoveryDrafts.applyDeletionConfirm(name)
                    : names.length > 0
                      ? language.recoveryDrafts.applyReplaceConfirm(name, shortened(names))
                      : language.recoveryDrafts.applyConfirm(name);
                if (!(await alertConfirm(question))) return;
            }
            const { skipped, memoryKept, kept, otherReroll, maybeDeleted, superseded, applied } =
                await applyRecoveryDraft(entry, replaced);
            if (superseded) {
                alertError(language.recoveryDrafts.superseded);
                return;
            }
            let notice =
                skipped.length > 0
                    ? `${applied === false ? "" : `${language.recoveryDrafts.applied}\n\n`}${language.recoveryDrafts.skipped}\n${skipped.join("\n")}`
                    : language.recoveryDrafts.applied;
            if (memoryKept) {
                notice += `\n\n${memoryKept === "filed" ? language.recoveryDrafts.memoryFiled : language.recoveryDrafts.memoryKept}`;
            }
            if (kept) notice += `\n\n${language.recoveryDrafts.skippedKept}`;
            if (otherReroll) notice += `\n\n${language.recoveryDrafts.skippedReroll}`;
            if (maybeDeleted) notice += `\n\n${language.recoveryDrafts.maybeDeleted(shortened(maybeDeleted))}`;
            alertNormal(notice);
        });
    }

    async function copy(id: string, text: string) {
        if (!(await copyText(text))) throw new Error(language.requestLogCopyFailed);
        copied = id;
    }

    /** What a kept message says: the Draft it was sent from, an untranslated original, or the first box with text. */
    function messageText(value: ComposerValue) {
        const { sent, input, draft, translate, pair } = value;
        const text = pair && pair.language === undefined ? translate + fileTagsOf(value) : input;
        return (sent ? draft : text) || draft || translate;
    }

    function expiry(entry: DraftEntry) {
        const minutes = Math.floor((entry.createdAt + JOURNAL_ENTRY_TTL_MS - recoveryDrafts.now) / 60_000);
        return minutes < 1
            ? language.recoveryDrafts.underMinute
            : language.recoveryDrafts.expiresIn(Math.floor(minutes / 60), minutes % 60);
    }
</script>

<!-- The modal stays below alertConfirm and contains keys before app shortcuts can see them. -->
<div class="fixed inset-0 z-[45] bg-bgcolor/70 flex justify-center items-center p-3">
    <div
        bind:this={panel}
        class="bg-darkbg text-textcolor p-4 rounded-md flex flex-col gap-3 max-w-3xl w-full max-h-full overflow-y-auto break-words"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recovery-drafts-title"
        aria-busy={disabled}
        tabindex="-1"
        onkeydown={keydown}
        onkeyup={(event) => event.stopPropagation()}
        onkeypress={(event) => event.stopPropagation()}
    >
        <div class="flex items-start gap-3">
            <h2 id="recovery-drafts-title" class="font-bold text-lg grow">{language.recoveredChanges}</h2>
            <button
                bind:this={closeButton}
                class="text-textcolor2 hover:text-textcolor disabled:opacity-50"
                aria-label={language.recoveryDrafts.close}
                {disabled}
                onclick={() => recoveryDrafts.close()}><XIcon size={24} /></button
            >
        </div>
        {#if recoveryDrafts.entries.length > 0}
            <p class="text-xs text-textcolor2">{language.resourceRecoveryDrafts}</p>
        {/if}
        <button
            class="bg-darkbutton hover:bg-selected rounded px-3 py-2 self-start disabled:opacity-50"
            disabled={disabled || recoveryDrafts.entries.length === 0}
            onclick={() => act(exportDrafts)}>{language.recoveryDrafts.exportAll}</button
        >
        {#if disabled}<p role="status" class="text-xs text-textcolor2">{language.recoveryDrafts.working}</p>{/if}
        {#if recoveryDrafts.entries.length === 0 && !disabled}
            <p class="text-xs text-textcolor2">{language.recoveryDrafts.empty}</p>
        {/if}
        <ul class="flex flex-col gap-3">
            {#each recoveryDrafts.entries as entry (entry.id)}
                {@const details = recoveryDraftDetails(entry)}
                {@const changed = new Date(entry.changedAt ?? entry.createdAt)}
                <li class="border border-borderc rounded p-3 flex flex-col gap-2">
                    <h3 class="font-semibold">{details.name}</h3>
                    {#if details.deletion}
                        <p class="text-xs text-draculared">{language.recoveryDrafts.deletion}</p>
                    {/if}
                    {#if entry.scope === "composer"}
                        <p class="line-clamp-3 whitespace-pre-wrap">
                            {messageText(entry.value) || entry.value.files.join(", ")}
                        </p>
                    {/if}
                    <time class="text-xs text-textcolor2" datetime={changed.toISOString()}
                        >{changed.toLocaleString()}</time
                    >
                    <p class="text-xs text-textcolor2">{expiry(entry)}</p>
                    {#if details.reason}<p class="text-xs text-textcolor2 whitespace-pre-line">{details.reason}</p>{/if}
                    <div class="flex flex-wrap gap-2">
                        {#if !entry.otherEpoch && (details.canApply || details.blocked)}
                            <button
                                class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                                disabled={disabled || details.blocked}
                                onclick={() => apply(entry, details)}>{language.apply}</button
                            >
                        {/if}
                        {#if entry.scope === "composer" && messageText(entry.value)}
                            <button
                                class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                                {disabled}
                                onclick={() => act(() => copy(entry.id, messageText(entry.value)))}
                                >{copied === entry.id ? language.copied : language.copy}</button
                            >
                        {/if}
                        <button
                            class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                            {disabled}
                            onclick={() => act(() => recoveryDrafts.export(entry))}>{language.export}</button
                        >
                        <button
                            class="bg-darkbutton hover:bg-selected text-draculared rounded px-3 py-2 disabled:opacity-50"
                            {disabled}
                            onclick={() => act(() => recoveryDrafts.discard(entry, details.name))}
                            >{language.recoveryDrafts.discard}</button
                        >
                    </div>
                </li>
            {/each}
        </ul>
    </div>
</div>
