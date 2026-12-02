<script lang="ts">
    import { language } from "src/lang";
    import type {
        RequestHistoryJob,
        RequestHistoryJobMeterValue,
        RequestHistoryJobSpan,
    } from "../../../../shared/requestHistory.ts";
    import { formatDuration } from "./requestLogView";

    /**
     * Where one job's time went (`RequestHistoryJob.timing`): a bar of its spans in order, each as
     * wide as its share of the job, and a row per span with its start, its length, and the time the
     * job waited on script workers, token counting, and embeddings inside it. The stage colors are those
     * of the reply information's Timing line (`AlertComp.svelte`).
     */
    let { job }: { job: RequestHistoryJob } = $props();

    const COLORS: Record<string, string> = {
        preparing: "#60a5fa",
        memory: "#db2777",
        generating: "#34d399",
        finishing: "#8b5cf6",
    };
    const BEFORE_STAGE = "#6b7280";

    const spans = $derived(job.timing?.spans ?? []);
    /** The job's length: its end when it has one, else the end of its last span. */
    const total = $derived(
        Math.max(
            job.endedAt !== null ? job.endedAt - job.startedAt : 0,
            spans.reduce((end, span) => Math.max(end, span.at + span.ms), 0),
        ),
    );

    const color = (span: RequestHistoryJobSpan) => (span.stage === null ? BEFORE_STAGE : COLORS[span.stage]);

    function label(span: RequestHistoryJobSpan): string {
        if (span.stage === null) {
            // A kind that reports no stage is this one span.
            return spans.length === 1 ? language.requestHistoryJobs.wholeJob : language.requestHistoryJobs.beforeStage;
        }
        return language.requestHistoryJobs.stages[span.stage];
    }

    function meter(value: RequestHistoryJobMeterValue | undefined): string {
        return value ? `${formatDuration(value.ms)} · ${language.requestHistoryJobs.calls(value.calls)}` : "-";
    }
</script>

{#if job.timing === null}
    <div class="text-textcolor2 text-sm">{language.requestHistoryJobs.noTiming}</div>
{:else}
    <div class="flex flex-col gap-3">
        {#if total > 0}
            <div class="flex h-3 w-full rounded overflow-hidden bg-darkbutton" data-testid="job-timeline-bar">
                {#each spans as span, index (index)}
                    {#if span.ms > 0}
                        <div
                            style="width: {(span.ms / total) * 100}%; background-color: {color(span)};"
                            title="{label(span)}: {formatDuration(span.ms)}"
                        ></div>
                    {/if}
                {/each}
            </div>
        {/if}
        <div class="overflow-x-auto">
            <table class="w-full text-xs text-textcolor">
                <thead>
                    <tr class="text-textcolor2 text-left">
                        <th class="font-normal pr-3 py-1">{language.requestHistoryJobs.stage}</th>
                        <th class="font-normal pr-3 py-1 text-right">{language.requestHistoryJobs.start}</th>
                        <th class="font-normal pr-3 py-1 text-right">{language.requestHistoryJobs.duration}</th>
                        <th class="font-normal pr-3 py-1 text-right">{language.requestHistoryJobs.scripts}</th>
                        <th class="font-normal pr-3 py-1 text-right">{language.requestHistoryJobs.tokens}</th>
                        <th class="font-normal py-1 text-right">{language.requestHistoryJobs.embeddings}</th>
                    </tr>
                </thead>
                <tbody class="font-mono">
                    {#each spans as span, index (index)}
                        <tr class="border-t border-darkborderc">
                            <td class="pr-3 py-1 font-sans whitespace-nowrap">
                                <span
                                    class="inline-block w-2 h-2 rounded-full mr-1.5"
                                    style="background-color: {color(span)};"
                                ></span>{label(span)}
                            </td>
                            <td class="pr-3 py-1 text-right whitespace-nowrap">+{formatDuration(span.at)}</td>
                            <td class="pr-3 py-1 text-right whitespace-nowrap">{formatDuration(span.ms)}</td>
                            <td class="pr-3 py-1 text-right whitespace-nowrap">{meter(span.meters?.scripts)}</td>
                            <td class="pr-3 py-1 text-right whitespace-nowrap">{meter(span.meters?.tokens)}</td>
                            <td class="py-1 text-right whitespace-nowrap">{meter(span.meters?.embeddings)}</td>
                        </tr>
                    {/each}
                    <tr class="border-t border-darkborderc font-bold">
                        <td class="pr-3 py-1 font-sans">{language.requestHistoryJobs.total}</td>
                        <td class="pr-3 py-1"></td>
                        <td class="pr-3 py-1 text-right whitespace-nowrap">{formatDuration(total)}</td>
                        <td class="pr-3 py-1"></td>
                        <td class="pr-3 py-1"></td>
                        <td class="py-1"></td>
                    </tr>
                </tbody>
            </table>
        </div>
        {#if job.timing.dropped > 0}
            <span class="text-textcolor2 text-xs">
                {language.requestHistoryJobs.dropped.replace("{{count}}", String(job.timing.dropped))}
            </span>
        {/if}
        <span class="text-textcolor2 text-xs">{language.requestHistoryJobs.help}</span>
    </div>
{/if}
