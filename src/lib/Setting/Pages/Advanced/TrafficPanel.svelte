<script lang="ts">
    import { onMount } from "svelte";
    import { language } from "src/lang";
    import { formatBytes } from "src/lib/Others/RequestLogs/requestLogView";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import {
        clearTraffic,
        formatTraffic,
        isTrafficMeterEnabled,
        readTraffic,
        setTrafficMeterEnabled,
        summarizeTraffic,
        TRAFFIC_GROUPS,
        trafficDay,
        trafficKeyParts,
        type TrafficRow,
    } from "src/ts/diagnostics/trafficMeter";
    import { downloadFile } from "src/ts/globalApi.svelte";

    /**
     * Settings → Advanced → Developer & diagnostics: the opt-in traffic meter of
     * `src/ts/diagnostics/trafficMeter.ts` (bytes this browser exchanged with the server, by route, as
     * daily totals in this browser's IndexedDB). The switch applies at once and to later page loads. The
     * rows are read on open, by Refresh, and after each action; the period picks the days added up.
     * Download writes every stored row as CSV, Clear deletes them.
     */

    type Period = "today" | "week" | "all";

    let enabled = $state(isTrafficMeterEnabled());
    /** Undefined until first read; null when the store cannot be read. */
    let rows: TrafficRow[] | null | undefined = $state(undefined);
    let period: Period = $state("today");
    let busy = $state(false);
    let notice: string | null = $state(null);
    /** Raised by each refresh and clear; a read applies its result only while its number is the latest. */
    let readSeq = 0;

    const summary = $derived(
        rows
            ? summarizeTraffic(rows, period === "today" ? trafficDay() : period === "week" ? trafficDay(6) : undefined)
            : null,
    );
    const totalBytes = $derived(summary ? summary.total.down + summary.total.up : 0);

    const groupNames = $derived({
        data: language.trafficGroupData,
        chat: language.trafficGroupChat,
        resources: language.trafficGroupResources,
        other: language.trafficGroupOther,
    });

    function share(bytes: number): number {
        return totalBytes > 0 ? Math.round((bytes / totalBytes) * 100) : 0;
    }

    function rowName(key: string): string {
        const { channel, route, detail } = trafficKeyParts(key);
        const name =
            channel === "feed"
                ? `${language.trafficChannelFeed}: ${route}`
                : channel === "job"
                  ? `${language.trafficChannelJob}: ${route}`
                  : route;
        return detail ? `${name} (${detail})` : name;
    }

    async function refresh() {
        const seq = ++readSeq;
        let next: TrafficRow[] | null;
        try {
            next = await readTraffic();
        } catch {
            next = null;
        }
        if (seq === readSeq) {
            rows = next;
        }
    }

    function toggle(check: boolean) {
        setTrafficMeterEnabled(check);
        enabled = isTrafficMeterEnabled();
        void refresh();
    }

    async function download() {
        if (busy) {
            return;
        }
        busy = true;
        notice = null;
        try {
            const stored = await readTraffic();
            if (stored.length === 0) {
                notice = language.trafficEmpty;
                return;
            }
            const stamp = new Date().toISOString().replace(/[-:.]/g, "");
            await downloadFile(`metatron-traffic-${stamp}.csv`, formatTraffic(stored));
        } catch {
            notice = language.trafficFailed;
        } finally {
            busy = false;
            void refresh();
        }
    }

    async function clear() {
        if (busy) {
            return;
        }
        busy = true;
        notice = null;
        readSeq++;
        try {
            await clearTraffic();
        } catch {
            notice = language.trafficFailed;
        } finally {
            busy = false;
            void refresh();
        }
    }

    onMount(() => {
        void refresh();
    });
</script>

<div class="mt-4 flex flex-col gap-2">
    <span class="text-textcolor">{language.traffic}</span>
    <span class="text-textcolor2 text-xs">{language.trafficDesc}</span>
    <details class="text-xs text-textcolor2">
        <summary class="cursor-pointer select-none hover:text-textcolor">{language.trafficMeasureTitle}</summary>
        <p class="mt-1">{language.trafficMeasureDetails}</p>
    </details>
    <CheckInput check={enabled} onChange={toggle} name={language.trafficEnable} />
    <div class="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onclick={refresh}>{language.trafficRefresh}</Button>
        <Button size="sm" disabled={busy} onclick={download}>{language.trafficDownload}</Button>
        <Button size="sm" disabled={busy} onclick={clear}>{language.trafficClear}</Button>
    </div>
    {#if notice}
        <span class="text-draculared text-sm">{notice}</span>
    {/if}
    {#if rows === null}
        <span class="text-textcolor2 text-xs">{language.trafficUnavailable}</span>
    {:else if summary}
        <SegmentedControl
            bind:value={period}
            size="sm"
            margin={false}
            label={language.trafficPeriod}
            options={[
                { value: "today", label: language.trafficPeriodToday },
                { value: "week", label: language.trafficPeriodWeek },
                { value: "all", label: language.trafficPeriodAll },
            ]}
        />
        {#if summary.rows.length === 0}
            <span class="text-textcolor2 text-xs">{language.trafficEmpty}</span>
        {:else}
            <span class="text-textcolor text-sm" data-traffic-total>
                {language.trafficTotal
                    .replace("{{down}}", formatBytes(summary.total.down))
                    .replace("{{up}}", formatBytes(summary.total.up))}
            </span>
            <div class="flex flex-col gap-1">
                {#each TRAFFIC_GROUPS as group (group)}
                    {@const counts = summary.groups[group]}
                    <div class="flex flex-col gap-0.5" data-traffic-group={group}>
                        <div class="flex justify-between gap-2 text-sm text-textcolor">
                            <span>{groupNames[group]}</span>
                            <span class="text-textcolor2 whitespace-nowrap">
                                ↓ {formatBytes(counts.down)} · ↑ {formatBytes(counts.up)} · {share(
                                    counts.down + counts.up,
                                )}%
                            </span>
                        </div>
                        <div class="h-1.5 rounded-sm bg-darkbg overflow-hidden">
                            <div class="h-full bg-selected" style:width="{share(counts.down + counts.up)}%"></div>
                        </div>
                    </div>
                {/each}
            </div>
            <div class="max-h-96 overflow-auto border border-darkborderc rounded-md p-2">
                <table class="w-full text-xs text-textcolor">
                    <thead>
                        <tr class="text-left text-textcolor2">
                            <th class="font-normal pr-3 py-1">{language.trafficColumnRoute}</th>
                            <th class="font-normal pr-3 py-1">{language.trafficColumnGroup}</th>
                            <th class="font-normal pr-3 py-1 text-right">{language.trafficColumnDown}</th>
                            <th class="font-normal pr-3 py-1 text-right">{language.trafficColumnUp}</th>
                            <th class="font-normal pr-3 py-1 text-right">{language.trafficColumnRequests}</th>
                            <th class="font-normal py-1 text-right">{language.trafficColumnCached}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each summary.rows as row (row.key)}
                            <tr data-traffic-row={row.key}>
                                <td class="pr-3 py-1 break-all">{rowName(row.key)}</td>
                                <td class="pr-3 py-1 whitespace-nowrap">{groupNames[row.group]}</td>
                                <td class="pr-3 py-1 text-right whitespace-nowrap">{formatBytes(row.down)}</td>
                                <td class="pr-3 py-1 text-right whitespace-nowrap">{formatBytes(row.up)}</td>
                                <td class="pr-3 py-1 text-right">{row.requests}</td>
                                <td class="py-1 text-right">{row.cached}</td>
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
        {/if}
    {/if}
</div>
