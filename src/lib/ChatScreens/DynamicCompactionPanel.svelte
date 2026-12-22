<script lang="ts">
    import { untrack } from "svelte";
    import { language } from "src/lang";
    import { alertError } from "src/ts/alert";
    import {
        cancelDynamicCompactionSchedule,
        confirmDynamicCompaction,
        noteDynamicCompaction,
        readDynamicCompaction,
        type DynamicCompactionRefusalReason,
        type DynamicCompactionResult,
    } from "src/ts/process/dynamicCompaction";
    import type { ChatRef } from "src/ts/storage/chatStore.svelte";
    import {
        dynamicUsageTokens,
        type DynamicCompactionPreview,
        type DynamicCompactionWhen,
    } from "../../../shared/dynamicCompaction.ts";

    /**
     * The context meter's “Compact Dynamic Content”: the chat's section as the server holds it between sends, a
     * preview of what a fresh snapshot of the latest valid entries would free, and the choice to compact now or at
     * the cache's assumed end. Reading the preview and closing it change nothing; only a confirmation or a schedule's
     * cancellation does, and each confirmation carries the preview's stamp, so a section, schedule or chat that
     * changed meanwhile is refused instead of overwritten (`server/src/routes/dynamicSection.ts`).
     *
     * The meter keys it by the newest report, so a new reply reads the state again. The figures are the server's,
     * measured by the send that committed the section; a past request's own report is never rewritten. Each state it
     * reads is noted for that report (`noteDynamicCompaction`), so the meter shows the space a waiting compaction
     * frees beside the measured figures.
     */
    interface Props {
        chatRef: ChatRef;
        /** The newest report's message, which the state read here follows. */
        reportId?: string;
        /** A send or job runs in the chat, as the screen knows it. */
        generating?: boolean;
    }

    const { chatRef, reportId, generating = false }: Props = $props();

    let preview = $state<DynamicCompactionPreview | null>(null);
    /** Takes a state the server answered, and tells the meter what it frees. */
    function take(next: DynamicCompactionPreview) {
        preview = next;
        noteDynamicCompaction(chatRef, reportId, next);
    }
    let expanded = $state(false);
    /** A confirmation or cancellation is in flight; every button waits for it. */
    let acting = $state(false);
    let refusal = $state<DynamicCompactionRefusalReason | null>(null);
    let container = $state<HTMLDivElement>();
    /** Which read is current, so a late answer never replaces a newer one. */
    let readSeq = 0;

    const s = $derived(language.dynamicSectionCompaction);
    const fmt = (value: number) => value.toLocaleString();
    const tokens = (value: number) => language.contextUsage.tokens(fmt(value));
    const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

    const held = $derived(preview?.held ? preview : null);
    const busy = $derived(generating || preview?.busy === true);
    const estimate = $derived(held?.estimate);
    const freed = $derived(estimate ? dynamicUsageTokens(estimate.sent) - dynamicUsageTokens(estimate.compacted) : 0);
    const expiresAt = $derived(
        held && estimate && estimate.cacheTtlMs > 0 ? held.committedAt + estimate.cacheTtlMs : null,
    );
    const canCompact = $derived(
        !!held && !!estimate && !held.manual && !estimate.sourcesChanged && freed > 0 && !busy && !acting,
    );
    const canSchedule = $derived(
        !!held && !!estimate && !held.manual && !held.scheduled && expiresAt !== null && !busy && !acting,
    );

    async function read() {
        const seq = ++readSeq;
        const result = await readDynamicCompaction(chatRef);
        if (seq !== readSeq) return;
        if (result.outcome === "ok") {
            take(result.value);
        } else if (result.outcome === "refused") {
            refusal = result.reason;
        } else {
            alertError(s.failed(result.error));
        }
    }

    // Once per mount: the meter mounts the panel again for each report and each opening of the popover.
    $effect(() => {
        untrack(() => void read());
        return () => {
            readSeq++;
        };
    });

    /** Keeps the popover open: a disabled or removed focused button would drop focus out of it. */
    function holdFocus() {
        if (container?.contains(document.activeElement)) container.focus();
    }

    function toggle() {
        holdFocus();
        refusal = null;
        expanded = !expanded;
        if (expanded) void read();
    }

    async function settle(result: DynamicCompactionResult<{ preview: DynamicCompactionPreview }>) {
        acting = false;
        if (result.outcome === "ok") {
            readSeq++;
            take(result.value.preview);
            expanded = false;
            refusal = null;
            return;
        }
        if (result.outcome === "refused") {
            refusal = result.reason;
            if (result.reason !== "epoch" && result.reason !== "chatGone") await read();
            return;
        }
        alertError(s.failed(result.error));
        await read();
    }

    async function confirm(when: DynamicCompactionWhen) {
        if (!held || acting) return;
        holdFocus();
        acting = true;
        refusal = null;
        await settle(await confirmDynamicCompaction(chatRef, held.stamp, when));
    }

    async function unschedule() {
        if (acting || busy) return;
        holdFocus();
        acting = true;
        refusal = null;
        await settle(await cancelDynamicCompactionSchedule(chatRef));
    }
</script>

<div class="flex flex-col gap-1 text-xs outline-none" tabindex="-1" bind:this={container} data-dynamic-compaction>
    {#if held?.manual}
        <span class="text-secondary-500" data-dynamic-compaction-done
            >{s.compacted(
                fmt(dynamicUsageTokens(held.manual.before)),
                fmt(dynamicUsageTokens(held.manual.after)),
                held.manual.before.patches,
            )}</span
        >
    {/if}
    {#if held?.scheduled}
        <div class="flex flex-wrap items-baseline justify-between gap-2" data-dynamic-compaction-scheduled>
            <span class="text-textcolor"
                >{expiresAt !== null && expiresAt > Date.now() ? s.scheduled(timeOf(expiresAt)) : s.scheduledDue}</span
            >
            <button
                type="button"
                class="text-textcolor underline hover:text-primary-500 disabled:cursor-not-allowed disabled:opacity-50"
                title={busy ? s.busy : undefined}
                data-dynamic-compaction-unschedule
                disabled={acting || busy}
                onclick={unschedule}>{s.unschedule}</button
            >
        </div>
    {/if}
    <button
        type="button"
        class="self-start text-textcolor underline hover:text-primary-500"
        title={s.openHelp}
        aria-expanded={expanded}
        data-dynamic-compaction-open
        onclick={toggle}>{s.open}</button
    >
    {#if refusal}
        <span class="text-danger-500" role="status" data-dynamic-compaction-refusal={refusal}>{s.refused[refusal]}</span
        >
    {/if}
    {#if expanded}
        <div
            class="flex flex-col gap-1 rounded-md border border-darkborderc/60 bg-darkbutton/40 p-2"
            data-dynamic-compaction-preview
        >
            {#if !preview}
                <span class="text-textcolor2">{s.loading}</span>
            {:else if !held}
                <span class="text-textcolor2" data-dynamic-compaction-empty>{s.noSection}</span>
            {:else if !estimate}
                <span class="text-textcolor2" data-dynamic-compaction-no-estimate>{s.noEstimate}</span>
            {:else}
                <dl class="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-textcolor2">
                    <dt>{s.current}</dt>
                    <dd class="text-right tabular-nums" data-dynamic-compaction-row="current">
                        {tokens(dynamicUsageTokens(estimate.sent))}
                    </dd>
                    <dt>{s.patches}</dt>
                    <dd class="text-right tabular-nums" data-dynamic-compaction-row="patches">
                        {fmt(estimate.sent.patches)}
                    </dd>
                    <dt>{s.stale}</dt>
                    <dd class="text-right tabular-nums" data-dynamic-compaction-row="stale">
                        {tokens(estimate.sent.staleTokens)}
                    </dd>
                    <dt>{s.offLore}</dt>
                    <dd class="text-right tabular-nums" data-dynamic-compaction-row="offLore">
                        {tokens(estimate.offLoreTokens)}
                    </dd>
                    <dt>{s.after}</dt>
                    <dd class="text-right tabular-nums" data-dynamic-compaction-row="after">
                        {s.estimate(tokens(dynamicUsageTokens(estimate.compacted)))}
                    </dd>
                    <dt>{s.freed}</dt>
                    <dd
                        class="text-right tabular-nums {freed > 0 ? 'font-semibold text-textcolor' : ''}"
                        data-dynamic-compaction-row="freed"
                    >
                        {freed > 0 ? s.estimate(tokens(freed)) : s.nothingFreed}
                    </dd>
                </dl>
                <span class="text-textcolor2">{s.cacheNote}</span>
                {#if estimate.sourcesChanged && !held.manual}
                    <span class="text-textcolor2" data-dynamic-compaction-sources-changed>{s.sourcesChanged}</span>
                {/if}
                {#if busy}
                    <span class="text-textcolor2" data-dynamic-compaction-busy>{s.busy}</span>
                {/if}
                {#if expiresAt === null && !held.manual}
                    <span class="text-textcolor2" data-dynamic-compaction-no-expiry>{s.noExpiry}</span>
                {/if}
            {/if}
            <div class="flex flex-wrap gap-x-3 gap-y-1 pt-1">
                {#if held && estimate}
                    <button
                        type="button"
                        class="text-textcolor underline hover:text-primary-500 disabled:cursor-not-allowed disabled:opacity-50"
                        title={s.nowHelp}
                        data-dynamic-compaction-now
                        disabled={!canCompact}
                        onclick={() => confirm("now")}>{s.now}</button
                    >
                    <button
                        type="button"
                        class="text-textcolor underline hover:text-primary-500 disabled:cursor-not-allowed disabled:opacity-50"
                        title={s.scheduleHelp}
                        data-dynamic-compaction-schedule
                        disabled={!canSchedule}
                        onclick={() => confirm("expiry")}>{s.schedule}</button
                    >
                {/if}
                <button
                    type="button"
                    class="text-textcolor2 underline hover:text-primary-500"
                    data-dynamic-compaction-close
                    onclick={toggle}>{s.close}</button
                >
            </div>
        </div>
    {/if}
</div>
