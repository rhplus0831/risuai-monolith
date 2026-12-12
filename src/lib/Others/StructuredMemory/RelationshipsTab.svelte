<script lang="ts">
    import { untrack } from "svelte";
    import { language } from "src/lang";
    import {
        readStructuredMemoryContents,
        readStructuredMemoryRelationships,
        readStructuredMemoryRelationshipStandings,
        type MemoryPanelTabProps,
    } from "src/ts/process/structuredMemory.svelte";
    import type {
        StructuredMemoryContentsAnswer,
        StructuredMemoryRelationshipEvent,
        StructuredMemoryRelationshipStanding,
    } from "../../../../shared/structuredMemory.ts";
    import { memoryReadFailureText } from "./memoryText";
    import MemoryRelationshipGraph from "./MemoryRelationshipGraph.svelte";

    let {
        chatRef,
        refresh,
        focus,
        open,
        onContents,
        beginContentsRead,
    }: MemoryPanelTabProps & {
        beginContentsRead?: (ref: MemoryPanelTabProps["chatRef"]) => (value: StructuredMemoryContentsAnswer) => void;
    } = $props();
    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let events = $state.raw<StructuredMemoryRelationshipEvent[] | null>(null);
    let standings = $state.raw<StructuredMemoryRelationshipStanding[] | null>(null);
    let loading = $state(true);
    let failure = $state<string | null>(null);
    let retry = $state(0);
    const pageMeta = $derived(new Map(contents?.pages.map(({ id, title, type }) => [id, { title, type }])));
    const focusId = $derived(focus?.tab === "relationships" ? focus.id : undefined);

    $effect(() => {
        const ref = { chaId: chatRef.chaId, chatId: chatRef.chatId };
        refresh;
        retry;
        const controller = new AbortController();
        untrack(() => {
            const publish = beginContentsRead?.(ref);
            // The panel keys this tab by chat identity. Keep its graph mounted during a reread.
            loading = true;
            failure = null;
            void Promise.all([
                readStructuredMemoryContents(ref, controller.signal),
                readStructuredMemoryRelationships(ref, controller.signal),
                readStructuredMemoryRelationshipStandings(ref, controller.signal),
            ]).then(([metadata, relationships, currentStandings]) => {
                if (controller.signal.aborted || ref.chaId !== chatRef.chaId || ref.chatId !== chatRef.chatId) return;
                loading = false;
                if (metadata.outcome === "ok") {
                    contents = metadata.value;
                    if (publish) publish(metadata.value);
                    else onContents?.(metadata.value, ref);
                } else {
                    contents = null;
                    failure = memoryReadFailureText(metadata);
                }
                if (currentStandings.outcome === "ok") standings = currentStandings.value.standings;
                else {
                    standings = [];
                    failure = memoryReadFailureText(currentStandings);
                }
                if (relationships.outcome === "ok") events = relationships.value.events;
                else {
                    events = [];
                    failure = memoryReadFailureText(relationships);
                }
            });
        });
        return () => controller.abort();
    });
</script>

<div class="flex min-w-0 flex-col gap-3" data-memory-relationships aria-busy={loading}>
    {#if failure}
        <div class="flex flex-wrap items-center gap-2 text-sm">
            <p role="alert" class="text-textcolor2">{failure}</p>
            <button type="button" class="rounded-md border border-darkborderc px-2 py-1" onclick={() => (retry += 1)}
                >{language.structuredMemory.relationships.retry}</button
            >
        </div>
    {/if}
    {#if events === null || standings === null}<p class="text-sm text-textcolor2" role="status">
            {language.structuredMemory.panel.loading}
        </p>
    {:else}<MemoryRelationshipGraph {events} {standings} resolveMeta={(id) => pageMeta.get(id)} {focusId} {open} />{/if}
</div>
