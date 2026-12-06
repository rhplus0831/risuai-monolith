<script lang="ts">
    import { language } from "src/lang";
    import type { MemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
    import { relationshipMeta, type RelationshipShift, type ResolveRelationshipMeta } from "./relationshipGraph";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";

    let {
        history,
        resolveMeta,
        open,
        disabled = false,
    }: {
        history: readonly RelationshipShift[];
        resolveMeta: ResolveRelationshipMeta;
        open: (target: MemoryPanelTarget) => void;
        disabled?: boolean;
    } = $props();
    const text = language.structuredMemory.relationships;
</script>

<div class="min-w-0 space-y-2" data-memory-relationship-history>
    <h4 class="text-xs font-semibold text-textcolor2">{text.history}</h4>
    <ol class="divide-y divide-darkborderc border-l border-darkborderc pl-3">
        {#each history.toReversed() as shift}
            <li class="min-w-0 space-y-1 py-2 text-sm">
                <p class="break-words text-textcolor2">
                    {relationshipMeta(shift.from, resolveMeta).title} → {relationshipMeta(shift.to, resolveMeta).title}
                    <span class="text-textcolor"> · {shift.direction || text.noDirection}</span>
                </p>
                {#if shift.note}<p class="whitespace-pre-wrap break-words">{shift.note}</p>{/if}
                <div class="flex min-w-0 flex-wrap items-center gap-2 text-xs text-textcolor2">
                    {#if shift.storyTime}<span>{shift.storyTime}</span>{/if}
                    <MemoryLinkButton
                        quiet
                        label={shift.eventTitle || shift.eventId}
                        {disabled}
                        onclick={() => open({ tab: "timeline", id: shift.eventId })}
                        data-memory-relationship-event={shift.eventId}
                    />
                </div>
            </li>
        {/each}
    </ol>
</div>
