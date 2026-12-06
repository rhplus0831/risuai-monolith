<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon, DownloadIcon } from "@lucide/svelte";
    import { onDestroy, untrack } from "svelte";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { alertError } from "src/ts/alert";
    import { downloadFile } from "src/ts/globalApi.svelte";
    import {
        buildStructuredMemoryLog,
        memoryItemsUsed,
        memoryRunSummaryView,
        memoryRunView,
        readStructuredMemoryContents,
        readStructuredMemoryRuns,
        readStructuredMemoryRunDetail,
        type MemoryPanelTabProps,
        type MemoryRunView,
    } from "src/ts/process/structuredMemory.svelte";
    import { findChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import {
        MEMORY_RUN_KINDS,
        MEMORY_USAGE_STAGES,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryLogRun,
        type StructuredMemoryRunsSummary,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryEventFacts from "./MemoryEventFacts.svelte";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import RunTokenBreakdown from "./RunTokenBreakdown.svelte";
    import {
        codeText,
        memoryEntityResolver,
        memoryModelLabel,
        memoryReadFailureText,
        memoryReasonText,
        memoryTimestampText,
        storyTimeText,
        type MemoryEntityLabel,
        type MemoryEntityResolver,
    } from "./memoryText";

    let { chatRef, readOnly, refresh, open }: MemoryPanelTabProps = $props();

    const text = language.structuredMemory.log;
    const {
        receipt: receiptText,
        warningKinds,
        refusalKinds,
        unverifiedReasons,
        panel: panelText,
        pages,
    } = language.structuredMemory;
    const legacyStages = ["analysis", "patch", "compact"] as const;
    const stageColors = {
        analysis: "bg-primary-500",
        patch: "bg-secondary-500",
        compact: "bg-neutral-400",
        chapter: "bg-meter-memory",
        threadReview: "bg-meter-character",
    };
    const kindColors = {
        compact: "bg-neutral-400",
        record: "bg-primary-500",
        flush: "bg-secondary-500",
        chapter: "bg-meter-memory",
        threadReview: "bg-meter-character",
    };
    const filters = ["all", "record", "flush", "review", "issues"] as const;
    let filter = $state<(typeof filters)[number]>("all");

    const ROWS_PER_WINDOW = 100;
    let rowOffset = $state(0);
    let runs = $state.raw<StructuredMemoryLogRun[]>([]);
    type Detail = StructuredMemoryLogRun | { error: string } | "loading";
    let details = $state.raw(new Map<string, Detail>());
    let detailController = new AbortController();
    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let summary = $state.raw<StructuredMemoryRunsSummary | "unavailable" | undefined>(undefined);
    let total = $state(0);
    let next = $state<number | null>(null);
    /** Pagination and detail reads name the revision and Log generation of the first round. */
    type LogRevision = { revision: string; logGeneration?: number };
    let logRevision: LogRevision | undefined;
    let loaded = $state(false);
    let reading = $state(false);
    let failure = $state<string | null>(null);
    let exporting = $state(false);
    let exportController: AbortController | undefined;
    let expanded = $state.raw(new Set<string>());
    let runsController: AbortController | undefined;
    let contentsController: AbortController | undefined;
    let mounted = true;
    onDestroy(() => {
        mounted = false;
        detailController.abort();
        contentsController?.abort();
        runsController?.abort();
        exportController?.abort();
    });

    const views = $derived(runs.map((run) => memoryRunView(run)));
    const wholeChat = $derived(summary !== undefined && summary !== "unavailable" ? summary : null);
    const totals = $derived(wholeChat ?? memoryRunSummaryView(views));
    const kindShares = $derived(
        MEMORY_RUN_KINDS.map((kind) => ({
            label: text.kinds[kind],
            color: kindColors[kind],
            tokens: (totals.byKind[kind]?.inputTokens ?? 0) + (totals.byKind[kind]?.outputTokens ?? 0),
        })).filter(({ tokens }) => tokens > 0),
    );
    const stageShares = $derived(
        MEMORY_USAGE_STAGES.map((stage) => ({
            label: text.stageModels[stage],
            color: stageColors[stage],
            tokens: (totals.byStage[stage]?.inputTokens ?? 0) + (totals.byStage[stage]?.outputTokens ?? 0),
        })).filter(({ tokens }) => tokens > 0),
    );
    const usedEvents = $derived(memoryItemsUsed(findChat(chatRef)?.message ?? [], "event"));
    const pendingEvents = $derived(
        new Set(
            (contents?.events ?? []).flatMap((event) =>
                event?.status === "active" && event.pendingPatch === true ? [event.id] : [],
            ),
        ),
    );
    const visible = $derived(
        views.filter((view) => {
            switch (filter) {
                case "all":
                    return true;
                case "review":
                    return view.kind === "chapter" || view.kind === "threadReview" || view.kind === "compact";
                case "issues":
                    return (
                        view.result === "failed" ||
                        view.warnings.length > 0 ||
                        view.usage?.stages.some(({ status }) => status === "failed")
                    );
                default:
                    return view.kind === filter;
            }
        }),
    );

    const windowRows = $derived(visible.slice(rowOffset, rowOffset + ROWS_PER_WINDOW));

    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    async function readContents(ref: ChatRef) {
        if (!mounted) return;
        contentsController?.abort();
        const controller = new AbortController();
        contentsController = controller;
        contents = null;
        const result = await readStructuredMemoryContents(ref, controller.signal);
        if (mounted && !controller.signal.aborted && sameChat(ref) && result.outcome === "ok") {
            contents = result.value;
        }
    }

    /** A changed revision or eviction restarts pagination from the newest run. */
    async function readRound(cursor: number, held: readonly StructuredMemoryLogRun[], tiedTo?: LogRevision) {
        const ref = chatRef;
        if (!mounted) return;
        runsController?.abort();
        const controller = new AbortController();
        runsController = controller;
        reading = true;
        if (cursor === 0) {
            moveWindow(0);
            void readContents(ref);
        }
        const result = await readStructuredMemoryRuns(ref, cursor, tiedTo?.revision, {
            summary: true,
            logGeneration: tiedTo?.logGeneration,
            signal: controller.signal,
        });
        if (!mounted || controller.signal.aborted || !sameChat(ref)) return;
        if (result.outcome === "refused" && result.reason === "changed" && tiedTo !== undefined) {
            void readRound(0, []);
            return;
        }
        reading = false;
        loaded = true;
        if (result.outcome === "ok") {
            const previousCount = visible.length;
            runs = [...held, ...result.value.runs];
            if (cursor !== 0 && previousCount >= rowOffset + ROWS_PER_WINDOW && visible.length > previousCount) {
                moveWindow(rowOffset + ROWS_PER_WINDOW);
            }
            total = result.value.total;
            next = result.value.next;
            if (cursor === 0) {
                const { revision, logGeneration } = result.value;
                logRevision = { revision, logGeneration };
                summary = result.value.summary;
            }
            failure = null;
        } else {
            failure = memoryReadFailureText(result);
        }
    }

    $effect(() => {
        refresh;
        chatRef.chaId;
        chatRef.chatId;
        untrack(() => void readRound(0, []));
    });

    function moveWindow(offset: number) {
        rowOffset = offset;
        // Keep detailed bodies only for the current window; collapsed cards can reuse them here.
        detailController.abort();
        detailController = new AbortController();
        details = new Map();
        expanded = new Set();
    }

    function setDetail(id: string, detail: Detail) {
        details = new Map(details).set(id, detail);
    }

    async function loadDetail(id: string) {
        const ref = chatRef;
        const signal = detailController.signal;
        setDetail(id, "loading");
        const result = await readStructuredMemoryRunDetail(ref, id, { ...logRevision, signal });
        if (signal.aborted || !sameChat(ref)) return;
        if (result.outcome === "refused" && result.reason === "changed") {
            void readRound(0, []);
            return;
        }
        setDetail(id, result.outcome === "ok" ? result.value.run : { error: memoryReadFailureText(result) });
    }

    function toggle(id: string) {
        const nextExpanded = new Set(expanded);
        if (!nextExpanded.delete(id)) {
            nextExpanded.add(id);
            const row = runs.find((run) => run.id === id);
            const detail = details.get(id);
            if (row && "detailOmitted" in row && (!detail || (detail !== "loading" && !("id" in detail)))) {
                void loadDetail(id);
            }
        }
        expanded = nextExpanded;
    }

    async function exportLog() {
        exporting = true;
        const ref = chatRef;
        const controller = new AbortController();
        exportController = controller;
        try {
            const result = await buildStructuredMemoryLog(ref, controller.signal);
            if (controller.signal.aborted || !sameChat(ref)) return;
            if (result.outcome === "ok") {
                await downloadFile(result.value.name, result.value.bytes);
            } else if (result.outcome === "failed" || result.reason !== "epoch") {
                alertError(memoryReadFailureText(result));
            }
        } catch (error) {
            alertError(panelText.readFailed(error instanceof Error ? error.message : String(error)));
        } finally {
            exporting = false;
        }
    }

    function subjectText({ subject, range, kind }: MemoryRunView): string {
        switch (subject?.kind) {
            case "flush":
                return text.flushSubject(subject.events);
            case "chapter":
                return subject.title || text.chapterSubject(subject.events);
            case "compact":
                return text.compactSubject(subject.title, codeText(pages.headings, subject.heading));
            case "threadReview":
                return text.threadReviewSubject(subject.threads);
            default:
                return range
                    ? text.range(range.first, range.last, range.count)
                    : kind === "record"
                      ? text.noMessages
                      : "";
        }
    }

    function resultText(view: MemoryRunView): string {
        if (view.kind === "compact" && view.result === "recorded") return text.results.done;
        return codeText(text.results, view.result);
    }

    function openPage(id: string, historyId?: string) {
        open({ tab: "pages", id, ...(historyId === undefined ? {} : { historyId }) });
    }

    function openThread(id: string) {
        open({ tab: "threads", id });
    }

    function hasDetails(view: MemoryRunView): boolean {
        const { subject, event, answer, candidates, refused, unverified, warnings } = view;
        return (
            view.kind === "record" ||
            event !== null ||
            answer !== undefined ||
            candidates.length + refused.length + unverified.length + warnings.length > 0 ||
            subject?.kind === "flush" ||
            subject?.kind === "compact" ||
            (subject?.kind === "chapter" && Boolean(subject.title || subject.remake)) ||
            (subject?.kind === "threadReview" && subject.verdicts !== undefined)
        );
    }

    function stageChip(stage: NonNullable<MemoryRunView["usage"]>["stages"][number]): string {
        const label = text.stageModels[stage.stage];
        if (stage.status && stage.status !== "ok") return `${label} · ${text.stageStatuses[stage.status]}`;
        if (stage.calls > 1) return `${label} ×${stage.calls}`;
        return `${label} ${stage.inputTokens.toLocaleString()}→${stage.outputTokens.toLocaleString()}`;
    }
</script>

{#snippet summaryBreakdown(label: string, segments: { label: string; color: string; tokens: number }[])}
    {@const sum = segments.reduce((total, segment) => total + segment.tokens, 0)}
    {#if sum > 0}
        <div class="min-w-0 space-y-1 text-xs">
            <div class="font-medium">{label}</div>
            <div class="flex h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                {#each segments as segment}
                    <span class={segment.color} style:width={`${(segment.tokens / sum) * 100}%`}></span>
                {/each}
            </div>
            <ul class="flex flex-wrap gap-x-3 gap-y-1 text-textcolor2">
                {#each segments as segment}
                    <li class="flex items-center gap-1">
                        <span class="size-2 shrink-0 rounded-sm {segment.color}" aria-hidden="true"></span>
                        {segment.label} · {segment.tokens.toLocaleString()}
                    </li>
                {/each}
            </ul>
        </div>
    {/if}
{/snippet}

{#snippet entity({ label, id, linkable, title }: MemoryEntityLabel, navigate: (id: string) => void)}
    {#if linkable && id !== undefined}
        <MemoryLinkButton {label} quiet onclick={() => navigate(id)} />
    {:else}
        <span {title}>{label}</span>
    {/if}
{/snippet}

{#snippet appliedChanges(view: MemoryRunView, resolvePage: MemoryEntityResolver)}
    {#if view.changes.length}
        <section class="space-y-2">
            <h3 class="font-semibold">{text.appliedChanges}</h3>
            <ul class="grid gap-2">
                {#each view.changes as change}
                    {@const page = resolvePage(change.pageId)}
                    <li class="min-w-0 rounded-md border border-darkborderc p-2">
                        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                            {#if page.linkable || page.trashed}
                                <MemoryLinkButton
                                    label={page.label}
                                    title={page.title}
                                    onclick={() => openPage(change.pageId, change.historyId)}
                                />
                            {:else}
                                <span title={page.title}>{page.label}</span>
                            {/if}
                            <span class="text-xs text-textcolor2"
                                >{change.created ? text.newPage : text.updatedPage}</span
                            >
                        </div>
                        {#if change.sections.length}
                            <ul class="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-textcolor2">
                                {#each change.sections as section}
                                    {@const baseHeading = codeText(pages.headings, section.heading)}
                                    {@const heading =
                                        section.entryLabel ||
                                        (section.heading === "relationships" && section.relationshipTarget)
                                            ? `${baseHeading} (${section.entryLabel ?? section.relationshipTarget})`
                                            : baseHeading}
                                    <li class="min-w-0">
                                        {#if page.linkable || page.trashed}
                                            <MemoryLinkButton
                                                label={heading}
                                                quiet
                                                onclick={() => openPage(change.pageId, section.historyId)}
                                            />
                                        {:else}
                                            <span title={page.title}>{heading}</span>
                                        {/if}
                                    </li>
                                {/each}
                            </ul>
                        {/if}
                    </li>
                {/each}
            </ul>
        </section>
    {/if}
{/snippet}

{#snippet quote(quoted: string, unverified: boolean)}
    {#if quoted !== ""}
        <blockquote
            class="border-l-2 border-darkborderc pl-2 whitespace-pre-wrap text-textcolor2"
            data-memory-quote={unverified ? "unverified" : undefined}
        >
            {quoted}
            {#if unverified}
                <span class="text-draculared">({receiptText.unverified})</span>
            {/if}
        </blockquote>
    {/if}
{/snippet}

{#snippet extraction(view: MemoryRunView, resolvePage: MemoryEntityResolver, resolveThread: MemoryEntityResolver)}
    {#if view.event}
        {@const event = view.event}
        {@const storyTime = storyTimeText(event.storyTime)}
        <p class="font-semibold">{event.title}</p>
        <p class="whitespace-pre-wrap">{event.summary}</p>
        {#if storyTime}
            <p>{text.storyTime}: {storyTime}</p>
        {/if}
        {#if event.participants.length}
            <p>
                {text.participants}:
                {#each event.participants as id, index}
                    {index > 0 ? ", " : ""}{@render entity(resolvePage(id), openPage)}
                {/each}
            </p>
        {/if}
        {#if event.keyLines.length}
            <h4 class="font-semibold">{text.keyLines}</h4>
            {#each event.keyLines as line}
                {#if line.speaker}
                    <p>{@render entity(resolvePage(line.speaker), openPage)}</p>
                {/if}
                {@render quote(line.text, line.unverified)}
            {/each}
        {/if}
        <MemoryEventFacts {event} {resolvePage} {resolveThread} onOpenPage={openPage} onOpenThread={openThread} />
    {:else if view.kind === "record" && view.answer === undefined}
        <p class="text-textcolor2">{text.noExtraction}</p>
    {/if}

    {#if view.subject?.kind === "flush"}
        <p>{text.flushPages(view.subject.pages)}</p>
        {#if view.subject.eventTitles?.length}
            <ul class="list-inside list-disc">
                {#each view.subject.eventTitles as title}<li>{title}</li>{/each}
            </ul>
        {/if}
    {:else if view.subject?.kind === "compact"}
        {@const subject = view.subject}
        <MemoryLinkButton
            label={text.compactSubject(subject.title, codeText(pages.headings, subject.heading))}
            onclick={() => openPage(subject.pageId)}
        />
        <p>{text.compactChars(subject.fromChars, subject.bodyChars)}</p>
    {:else if view.subject?.kind === "chapter"}
        {#if view.subject.title}
            <p>{text.chapterSubject(view.subject.events)}</p>
        {/if}
        {#if view.subject.remake}
            <p>{text.chapterRemade}</p>
        {/if}
    {:else if view.subject?.kind === "threadReview" && view.subject.verdicts}
        {@const { done, cancelled, keep } = view.subject.verdicts}
        <p>{text.reviewVerdicts(done, cancelled, keep)}</p>
    {/if}

    {#if view.candidates.length}
        <h4 class="font-semibold">{text.candidates}</h4>
        {#each view.candidates as candidate}
            <p>
                <span class="rounded-sm bg-darkbutton px-1.5 text-xs">
                    {candidate.created ? text.newPage : text.updateCandidate}
                </span>
                {@render entity(resolvePage(candidate.targetId ?? candidate.title), openPage)}
                {candidate.pageType ? ` (${codeText(pages.types, candidate.pageType)})` : ""}
                {candidate.confidence === undefined ? "" : ` · ${text.confidence} ${candidate.confidence}`}
            </p>
            {#if candidate.reason}
                <p class="text-textcolor2">{candidate.reason}</p>
            {/if}
        {/each}
    {/if}
    {#if view.refused.length}
        <h4 class="font-semibold">{receiptText.refused}</h4>
        {#each view.refused as item}
            <p>
                {@render entity(resolvePage(item.targetId ?? item.candidate), openPage)}
                {item.refusal ? ` · ${codeText(refusalKinds, item.refusal)}` : ""}
            </p>
        {/each}
    {/if}
    {#if view.unverified.length}
        <h4 class="font-semibold">{receiptText.unverified}</h4>
        {#each view.unverified as item}
            <p>{item.text}{item.reason ? ` (${codeText(unverifiedReasons, item.reason)})` : ""}</p>
        {/each}
    {/if}
    {#if view.warnings.length}
        <h4 class="font-semibold">{receiptText.warnings}</h4>
        {#each view.warnings as warning}
            <p>
                {codeText(warningKinds, warning.kind)}
                {#if warning.pageId}
                    {" · "}{@render entity(resolvePage(warning.pageId), openPage)}
                {/if}
                {#if warning.heading}
                    {" · "}{codeText(pages.headings, warning.heading)}
                {/if}
                {#if warning.detail}
                    {" · "}
                    {#if warning.kind === "unknownThread" || warning.kind === "endedThread"}
                        {@render entity(resolveThread(warning.detail), openThread)}
                    {:else}
                        {warning.detail}
                    {/if}
                {/if}
            </p>
        {/each}
    {/if}
    {#if view.answer !== undefined}
        <h4 class="font-semibold">{text.answer}</h4>
        <pre
            class="max-h-80 min-w-0 overflow-y-auto rounded-md bg-darkbg p-2 font-mono text-xs whitespace-pre-wrap"
            data-memory-run-answer>{view.answer}</pre>
    {/if}
{/snippet}

<div class="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere" data-memory-log data-read-only={readOnly}>
    {#if failure !== null}
        <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
    {:else if !loaded}
        <p class="text-textcolor2">{panelText.loading}</p>
    {:else if views.length === 0 && next === null}
        <p class="text-textcolor2">{text.empty}</p>
    {:else}
        <section
            class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc bg-darkbg p-3"
            data-memory-log-summary
        >
            <div class="flex flex-wrap items-center justify-between gap-2">
                <h2 class="flex flex-wrap items-center gap-x-2 font-semibold">
                    {text.summary}
                    <span class="rounded-sm bg-darkbutton px-1.5 text-xs font-normal text-textcolor2">
                        {wholeChat ? text.wholeChat : text.loadedRuns}
                    </span>
                </h2>
                <Button size="sm" styled="outlined" disabled={exporting} onclick={exportLog}>
                    <span class="flex items-center gap-1"><DownloadIcon size={16} />{text.export}</span>
                </Button>
            </div>
            <RunTokenBreakdown input={totals.inputTokens} output={totals.outputTokens} />
            <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-textcolor2">
                <span
                    >{text.averageTokens(
                        totals.totalRuns
                            ? Math.round((totals.inputTokens + totals.outputTokens) / totals.totalRuns)
                            : 0,
                    )}</span
                >
                <span>{text.failedRuns(totals.failedRuns)}</span>
                <span>{text.deferredRuns(totals.deferredRuns)}</span>
            </div>
            {#if totals.detailedRuns > 0}
                {@render summaryBreakdown(text.byKind, kindShares)}
                {@render summaryBreakdown(text.byStage, stageShares)}
                {#if stageShares.length && totals.detailedRuns < totals.totalRuns}
                    <p class="text-xs text-textcolor2">{text.detailedRuns(totals.detailedRuns, totals.totalRuns)}</p>
                {/if}
            {/if}
        </section>

        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label={text.filter}>
            {#each filters as value (value)}
                <button
                    type="button"
                    class={[
                        "rounded-md border px-2 py-1 text-xs hover:bg-selected",
                        filter === value
                            ? "border-primary-500 bg-primary-500/15"
                            : "border-darkborderc text-textcolor2",
                    ]}
                    aria-pressed={filter === value}
                    onclick={() => {
                        filter = value;
                        moveWindow(0);
                    }}>{text.filters[value]}</button
                >
            {/each}
        </div>
        <p class="text-xs text-textcolor2">{text.total(views.length, total)}</p>

        {#if visible.length === 0}
            <p class="text-textcolor2">{text.noMatches}</p>
        {/if}
        <ul class="flex min-w-0 flex-col gap-2">
            {#each windowRows as view (view.id)}
                {@const isExpanded = expanded.has(view.id)}
                {@const timestamp = memoryTimestampText(view.startedAt)}
                {@const model = memoryModelLabel(view.model, view.modelName)}
                {@const subject = subjectText(view)}
                <li
                    class="min-w-0 rounded-md border border-darkborderc"
                    data-memory-run={view.result}
                    data-memory-run-kind={view.kind}
                >
                    <button
                        type="button"
                        class="flex w-full min-w-0 items-start gap-2 p-2 text-left transition-colors hover:bg-selected"
                        aria-expanded={isExpanded}
                        onclick={() => toggle(view.id)}
                    >
                        {#if isExpanded}
                            <ChevronDownIcon size={16} class="mt-0.5 shrink-0" />
                        {:else}
                            <ChevronRightIcon size={16} class="mt-0.5 shrink-0" />
                        {/if}
                        <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                            <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                <span
                                    class="rounded-sm bg-darkbutton px-1.5 text-xs"
                                    class:text-draculared={view.result === "failed"}
                                >
                                    {text.kinds[view.kind]} · {resultText(view)}
                                </span>
                                {#if view.trigger}
                                    <span class="text-xs text-textcolor2">{text.triggers[view.trigger]}</span>
                                {/if}
                                {#if subject}
                                    <span class="min-w-0 font-medium">{subject}</span>
                                {/if}
                                {#if timestamp && view.startedAt !== undefined}
                                    <time
                                        class="text-xs text-textcolor2"
                                        datetime={new Date(view.startedAt).toISOString()}>{timestamp}</time
                                    >
                                {/if}
                                {#if view.eventId !== undefined && usedEvents.has(view.eventId)}
                                    <span
                                        class="rounded-sm bg-darkbutton px-1.5 text-xs text-secondary-500"
                                        data-memory-used>{panelText.usedInLastSend}</span
                                    >
                                {/if}
                                {#if view.eventId !== undefined && pendingEvents.has(view.eventId)}
                                    <span class="rounded-sm bg-warning-500/15 px-1.5 text-xs">{text.pendingPatch}</span>
                                {:else if view.patchDeferred}
                                    <span class="rounded-sm bg-darkbutton px-1.5 text-xs text-textcolor2"
                                        >{text.deferredPatch}</span
                                    >
                                {/if}
                            </span>
                            <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-textcolor2">
                                <span class="min-w-0" title={view.model}>{model || text.noModel}</span>
                                {#if view.durationMs !== undefined}
                                    <span>{text.seconds(view.durationMs)}</span>
                                {/if}
                                <RunTokenBreakdown input={view.inputTokens} output={view.outputTokens} />
                                {#if view.customPrompt}
                                    <span data-memory-run-custom-prompt>{receiptText.customPrompt}</span>
                                {/if}
                            </span>
                            {#if view.usage?.stages.length || view.stageModels}
                                <span class="flex flex-wrap gap-1 text-xs text-textcolor2">
                                    {#if view.usage?.stages.length}
                                        {#each view.usage.stages as stage}
                                            <span class="rounded-sm bg-darkbutton px-1.5">{stageChip(stage)}</span>
                                        {/each}
                                    {:else}
                                        {#each legacyStages as stage (stage)}
                                            {@const id = view.stageModels?.[stage]}
                                            {#if id}
                                                <span
                                                    class="rounded-sm bg-darkbutton px-1.5"
                                                    title={id}
                                                    data-memory-run-stage-model={stage}
                                                >
                                                    {text.stageModels[stage]} · {memoryModelLabel(id)}
                                                </span>
                                            {/if}
                                        {/each}
                                    {/if}
                                </span>
                            {/if}
                            {#if view.reason !== undefined}
                                <span class="text-textcolor2">{memoryReasonText(view.reason)}</span>
                            {/if}
                            {#if view.error !== undefined}
                                <span class="text-draculared">{view.error}</span>
                            {/if}
                        </span>
                    </button>
                    {#if isExpanded}
                        {@const detail = details.get(view.id)}
                        {#if detail === "loading"}
                            <p class="p-2 text-textcolor2" role="status">{panelText.loading}</p>
                        {:else if detail && !("id" in detail)}
                            <p class="p-2 text-draculared" role="alert">{detail.error}</p>
                        {:else}
                            {@const fullView = detail ? memoryRunView(detail) : view}
                            {@const sources = { contents, receipt: { pages: fullView.changes }, run: fullView }}
                            {@const resolvePage = memoryEntityResolver("page", sources)}
                            {@const resolveThread = memoryEntityResolver("thread", sources)}
                            <div class="flex min-w-0 flex-col gap-3 border-t border-darkborderc p-2">
                                <section class="space-y-2">
                                    <h3 class="font-semibold">{text.tokenBreakdown}</h3>
                                    <RunTokenBreakdown
                                        input={fullView.inputTokens}
                                        output={fullView.outputTokens}
                                        usage={fullView.usage}
                                        showStages
                                    />
                                </section>
                                {@render appliedChanges(fullView, resolvePage)}
                                {#if hasDetails(fullView)}
                                    <section class="flex min-w-0 flex-col gap-1 border-t border-darkborderc pt-2">
                                        <h3 class="font-semibold">{text.details}</h3>
                                        {@render extraction(fullView, resolvePage, resolveThread)}
                                    </section>
                                {/if}
                            </div>
                        {/if}
                    {/if}
                </li>
            {/each}
        </ul>
        <div class="flex flex-wrap gap-2 self-start">
            {#if rowOffset > 0}
                <Button size="sm" styled="outlined" onclick={() => moveWindow(rowOffset - ROWS_PER_WINDOW)}>
                    {language.listWindow.previous}
                </Button>
            {/if}
            {#if rowOffset + ROWS_PER_WINDOW < visible.length}
                <Button size="sm" styled="outlined" onclick={() => moveWindow(rowOffset + ROWS_PER_WINDOW)}>
                    {language.listWindow.next}
                </Button>
            {:else if next !== null}
                {@const cursor = next}
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={reading}
                    onclick={() => readRound(cursor, runs, logRevision)}
                >
                    {text.loadMore}
                </Button>
            {/if}
        </div>
    {/if}
</div>
