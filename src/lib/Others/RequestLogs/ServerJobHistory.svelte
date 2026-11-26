<script lang="ts">
    import { ChevronDownIcon, ChevronUpIcon } from "@lucide/svelte";
    import { untrack } from "svelte";
    import { language } from "src/lang";
    import { listRequestHistoryJobs } from "src/ts/network/requestHistory";
    import { currentChatRef } from "src/ts/storage/chatStore.svelte";
    import type { RequestHistoryJob, RequestHistoryJobStatus } from "../../../../shared/requestHistory.ts";
    import Button from "../../UI/GUI/Button.svelte";
    import CheckInput from "../../UI/GUI/CheckInput.svelte";
    import { historyChatLabel } from "./chatLabel";
    import JobTimeline from "./JobTimeline.svelte";
    import { formatDuration } from "./requestLogView";

    /**
     * The generation jobs the server timed, newest first, a page at a time: sends, continues,
     * rerolls, previews and commands, also those that made no request or stored no reply. A row
     * shows the job's outcome and length; expanded, where its time went (`JobTimeline`) and, for a
     * failure, its stage and reason. "This chat only" filters by the chat open when the viewer
     * opened. `onShowRequests` opens the server history filtered to a job.
     */
    let { onShowRequests = () => {} }: { onShowRequests?: (jobId: string) => void } = $props();

    const openChat = untrack(() => currentChatRef());

    let items: RequestHistoryJob[] = $state([]);
    let next: string | null = $state(null);
    let loading = $state(false);
    let loadError: string | null = $state(null);
    let thisChat = $state(false);
    let expanded: Set<string> = $state(new Set());
    /** Drops the answer of a load a newer one replaced. */
    let loadToken = 0;

    async function load(reset: boolean) {
        const token = ++loadToken;
        loading = true;
        loadError = null;
        if (reset) {
            items = [];
            next = null;
            expanded = new Set();
        }
        try {
            const page = await listRequestHistoryJobs({
                cursor: reset ? null : next,
                chaId: thisChat ? openChat?.chaId : null,
                chatId: thisChat ? openChat?.chatId : null,
            });
            if (token !== loadToken) {
                return;
            }
            items = [...items, ...page.items];
            next = page.next;
        } catch (error) {
            if (token === loadToken) {
                loadError = error instanceof Error ? error.message : String(error);
            }
        } finally {
            if (token === loadToken) {
                loading = false;
            }
        }
    }

    // The first page, and again whenever the filter changes.
    $effect(() => {
        void thisChat;
        untrack(() => void load(true));
    });

    function toggle(id: string) {
        const nextSet = new Set(expanded);
        if (!nextSet.delete(id)) {
            nextSet.add(id);
        }
        expanded = nextSet;
    }

    const STATUS_CLASS: Record<RequestHistoryJobStatus, string> = {
        running: "bg-primary-600",
        done: "bg-success-600",
        error: "bg-danger-600",
        aborted: "bg-secondary-600",
        interrupted: "bg-neutral-600",
    };

    function kindLabel(kind: string): string {
        return (language.requestHistoryJobs.kinds as Record<string, string>)[kind] ?? kind;
    }

    function duration(job: RequestHistoryJob): string {
        if (job.endedAt === null) {
            return job.status === "running" ? "…" : "-";
        }
        return formatDuration(job.endedAt - job.startedAt);
    }
</script>

{#if openChat}
    <div class="flex flex-wrap items-center gap-3 mb-3">
        <CheckInput bind:check={thisChat} name={language.requestHistoryThisChat} />
    </div>
{/if}

{#if loadError}
    <div class="text-draculared text-sm flex items-center gap-3 mb-3">
        <span class="break-all">{language.requestHistoryJobs.loadFailed.replace("{{error}}", loadError)}</span>
        <Button size="sm" onclick={() => load(items.length === 0)}>{language.requestHistoryRetry}</Button>
    </div>
{/if}

{#if items.length === 0 && !loading && !loadError}
    <div class="text-textcolor2 text-center py-8">{language.requestHistoryJobs.empty}</div>
{:else}
    <div class="flex flex-col gap-2">
        {#each items as job (job.id)}
            {@const isExpanded = expanded.has(job.id)}
            {@const chat = historyChatLabel(job.chaId, job.chatId)}
            <div class="border border-darkborderc rounded-lg overflow-hidden">
                <button
                    class="w-full flex items-center justify-between p-3 hover:bg-bgcolor/50 transition-colors text-left"
                    onclick={() => toggle(job.id)}
                >
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 flex-1">
                        <span class="px-2 py-1 rounded text-xs font-bold text-neutral-50 {STATUS_CLASS[job.status]}">
                            {language.requestHistoryJobs.status[job.status] ?? job.status}
                        </span>
                        <span class="text-textcolor text-xs whitespace-nowrap opacity-70">
                            {new Date(job.startedAt).toLocaleString()}
                        </span>
                        <span class="text-textcolor text-xs">{kindLabel(job.kind)}</span>
                        <span class="text-textcolor text-xs whitespace-nowrap opacity-70">{duration(job)}</span>
                        {#if chat}
                            <span class="text-textcolor2 text-xs truncate">{chat}</span>
                        {/if}
                    </div>
                    <div class="ml-2 text-textcolor">
                        {#if isExpanded}
                            <ChevronUpIcon size={20} />
                        {:else}
                            <ChevronDownIcon size={20} />
                        {/if}
                    </div>
                </button>
                {#if isExpanded}
                    <div class="border-t border-darkborderc p-4 bg-bgcolor/30 flex flex-col gap-3">
                        <div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                            <span class="text-textcolor2">{language.requestHistoryLabels.job}</span>
                            <span class="text-textcolor font-mono break-all">{job.id}</span>
                            {#if job.errorStage}
                                <span class="text-textcolor2">{language.requestHistoryJobs.failedAt}</span>
                                <span class="text-textcolor font-mono break-all">{job.errorStage}</span>
                            {/if}
                            {#if job.reason}
                                <span class="text-textcolor2">{language.requestHistoryJobs.reason}</span>
                                <span class="text-textcolor font-mono break-all">{job.reason}</span>
                            {/if}
                        </div>
                        <JobTimeline {job} />
                        {#if job.requests > 0}
                            <div>
                                <Button size="sm" onclick={() => onShowRequests(job.id)}>
                                    {language.requestHistoryJobs.showRequests(job.requests)}
                                </Button>
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>
        {/each}
    </div>
    {#if next !== null}
        <div class="flex justify-center mt-3">
            <Button size="sm" disabled={loading} onclick={() => load(false)}>
                {language.requestHistoryLoadMore}
            </Button>
        </div>
    {/if}
{/if}
