<script lang="ts">
    import { language } from "src/lang";
    import {
        MEMORY_INPUT_BREAKDOWN_BUCKETS,
        type MemoryInputBreakdownBucket,
        type MemoryRunUsage,
    } from "../../../../shared/structuredMemory.ts";
    import { memoryModelLabel, memoryTokenCountsText, memoryTokenRatio } from "./memoryText";

    interface Props {
        input?: number;
        output?: number;
        showStages?: boolean;
        usage?: MemoryRunUsage;
    }

    let { input = 0, output = 0, showStages = false, usage }: Props = $props();

    const text = language.structuredMemory.log;
    const { tokens } = language.structuredMemory.receipt;
    const total = $derived(input + output);
    const ratio = $derived(memoryTokenRatio(input, output));

    const slotColors: Record<MemoryInputBreakdownBucket, string> = {
        system: "bg-neutral-400",
        cast: "bg-meter-character",
        scene: "bg-meter-memory",
        threads: "bg-meter-lore",
        previous: "bg-warning-500",
        messages: "bg-primary-500",
        sections: "bg-secondary-500",
        events: "bg-meter-memory",
        facts: "bg-warning-500",
    };
</script>

<span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
    <span class="font-semibold">{text.totalTokens(total)}</span>
    {#if ratio}
        <span
            class="flex h-1.5 w-20 max-w-full overflow-hidden rounded-full"
            aria-hidden="true"
            data-memory-token-ratio
        >
            <span class="bg-primary-500" style:width={`${(input / total) * 100}%`}></span>
            <span class="bg-secondary-500" style:width={`${(output / total) * 100}%`}></span>
        </span>
    {/if}
    <span>{memoryTokenCountsText(input, output)}</span>
</span>

{#if showStages}
    {#if usage?.stages.length}
        <ul class="flex min-w-0 flex-col gap-2">
            {#each usage.stages as stage}
                {@const stageTotal = stage.inputTokens + stage.outputTokens}
                {@const share = stageTotal > 0 && total > 0 ? (stageTotal / total) * 100 : null}
                {@const model = memoryModelLabel(stage.model, stage.modelName)}
                {@const breakdown = stage.inputBreakdown}
                {@const buckets = MEMORY_INPUT_BREAKDOWN_BUCKETS.flatMap((key) => {
                    const count = breakdown?.[key] ?? 0;
                    return count > 0 ? [{ key, count }] : [];
                })}
                {@const bucketTotal = buckets.reduce((sum, bucket) => sum + bucket.count, 0)}
                <li
                    class="flex min-w-0 flex-col gap-1.5 rounded-md border border-darkborderc p-2"
                    data-memory-token-stage={stage.stage}
                >
                    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span class="font-medium">{text.stageModels[stage.stage]}</span>
                        {#if stage.status}
                            <span
                                class="rounded-sm bg-darkbutton px-1.5 text-xs"
                                class:text-draculared={stage.status === "failed"}
                                data-memory-stage-status={stage.status}>{text.stageStatuses[stage.status]}</span
                            >
                        {/if}
                    </div>
                    <div class="flex flex-wrap gap-x-2 gap-y-1 text-xs text-textcolor2 tabular-nums">
                        <span>{text.calls(stage.calls)}</span>
                        {#if model}
                            <span title={stage.model}>{model}</span>
                        {/if}
                        <span>{text.seconds(stage.durationMs)}</span>
                        <span>{tokens(stage.inputTokens, stage.outputTokens)}</span>
                        {#if share !== null}
                            <span>{text.stageShare(Math.round(share))}</span>
                        {/if}
                    </div>
                    {#if share !== null}
                        <div
                            class="h-1 overflow-hidden rounded-full bg-darkbutton"
                            aria-hidden="true"
                            data-memory-stage-share
                        >
                            <div class="h-full bg-primary-500" style:width={`${Math.min(share, 100)}%`}></div>
                        </div>
                    {/if}
                    {#if stageTotal > 0 && bucketTotal > 0}
                        <div class="flex flex-wrap gap-x-2 text-xs">
                            <span>{text.promptSlots}</span>
                            {#if breakdown?.estimated === true}
                                <span class="text-textcolor2">{text.estimated}</span>
                            {/if}
                        </div>
                        <div class="flex h-1.5 overflow-hidden rounded-full" aria-hidden="true" data-memory-slot-bar>
                            {#each buckets as { key, count } (key)}
                                <span class={slotColors[key]} style:width={`${(count / bucketTotal) * 100}%`}></span>
                            {/each}
                        </div>
                        <ul class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-textcolor2">
                            {#each buckets as { key, count } (key)}
                                {@const label =
                                    stage.stage === "patch" && key === "cast"
                                        ? text.slots.targetPages
                                        : stage.stage === "patch" && key === "previous"
                                          ? text.slots.eventData
                                          : text.slots[key]}
                                <li class="inline-flex items-center gap-1" data-memory-slot={key}>
                                    <span class="size-2 shrink-0 rounded-sm {slotColors[key]}" aria-hidden="true"
                                    ></span>
                                    {label} · {text.slotTokens(count)}
                                </li>
                            {/each}
                        </ul>
                    {/if}
                </li>
            {/each}
        </ul>
    {:else if !usage}
        <p class="text-xs text-textcolor2">{text.legacyBreakdown}</p>
    {/if}
{/if}
