<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon } from "@lucide/svelte";
    import { onDestroy, untrack } from "svelte";
    import { language } from "src/lang";
    import { alertError } from "src/ts/alert";
    import { memoryQuietThreads, noteMemoryThreadEdit } from "src/ts/process/chatStatus.svelte";
    import {
        editStructuredMemory,
        memoryItemsUsed,
        memoryThreadGroup,
        readStructuredMemoryContents,
        readStructuredMemoryRecord,
        type MemoryPanelTabProps,
    } from "src/ts/process/structuredMemory.svelte";
    import { findChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { eligibleHistory } from "../../../../shared/eligibleHistory.ts";
    import { isValidResourceId } from "../../../../shared/resources.ts";
    import {
        MEMORY_THREAD_STATES,
        type MemoryThread,
        type MemoryThreadState,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryEdit,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { codeText, memoryReadFailureText } from "./memoryText";

    /**
     * Threads open on Unresolved. The state filters and title search list newest first within each
     * group. Quiet marks follow the standing list, and used badges follow the last send. Opening a
     * row reads its reminder and links to related pages and events.
     *
     * State and reminder edits use the contents revision and update the local copy first. One edit
     * runs at a time. A refusal restores the copy and rereads. An accepted edit acknowledges the
     * reminder and shares the updated contents with the panel while this tab is mounted.
     */

    let { chatRef, readOnly, refresh, focus, open, onContents }: MemoryPanelTabProps = $props();

    /** The rows a list renders at once; a long chat stays cheap behind "show more". */
    const ROWS_AT_ONCE = 200;

    const text = language.structuredMemory.threads;
    const panelText = language.structuredMemory.panel;
    type Filter = keyof typeof text.filters;
    type ThreadEdit = Pick<Extract<StructuredMemoryEdit, { kind: "thread" }>, "state" | "reminder">;
    let mounted = true;
    onDestroy(() => {
        mounted = false;
    });

    /** The tab's copy of the contents, whose `revision` the next edit names. */
    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let failure = $state<string | null>(null);
    let readNumber = 0;
    let sending = $state(false);
    const controlsOff = $derived(readOnly || sending);

    let filter = $state<Filter>("unresolved");
    let query = $state("");
    let shown = $state(ROWS_AT_ONCE);
    /** The expanded thread, one at a time, and its record once read. */
    let openId = $state<string | null>(null);
    let openThread = $state.raw<MemoryThread | null>(null);
    let openFailure = $state<string | null>(null);
    let openNumber = 0;

    const messages = $derived(findChat(chatRef)?.message ?? []);
    const from = $derived.by(() => {
        const id = eligibleHistory(messages).messages.at(-1)?.chatId;
        return isValidResourceId(id) ? id : undefined;
    });
    const used = $derived(memoryItemsUsed(messages, "thread"));
    const quiet = $derived(new Map(memoryQuietThreads(chatRef).map(({ id, turns }) => [id, turns])));
    const newest = $derived([...(contents?.threads ?? [])].reverse());
    const groups = $derived.by(() => {
        const rows: Record<ReturnType<typeof memoryThreadGroup>, StructuredMemoryContentsAnswer["threads"]> = {
            unresolved: [],
            onHold: [],
            ended: [],
        };
        for (const row of newest) rows[memoryThreadGroup(row.state)].push(row);
        return rows;
    });
    const filters = $derived.by(() => {
        const option = (value: Filter, count: number) => ({ value, label: `${text.filters[value]} (${count})` });
        return [
            option("unresolved", groups.unresolved.length),
            option("onHold", groups.onHold.length),
            option("ended", groups.ended.length),
            option("all", newest.length),
            ...(quiet.size ? [option("quiet", quiet.size)] : []),
        ];
    });
    const filtered = $derived.by(() => {
        const rows =
            filter === "all"
                ? [...groups.unresolved, ...groups.onHold, ...groups.ended]
                : filter === "quiet"
                  ? newest.filter(({ id }) => quiet.has(id))
                  : groups[filter];
        const search = query.trim().toLowerCase();
        return search ? rows.filter(({ title }) => title.toLowerCase().includes(search)) : rows;
    });
    let appliedFocus: MemoryPanelTabProps["focus"] = null;
    $effect(() => {
        if (contents && focus !== appliedFocus) {
            appliedFocus = focus;
            if (focus?.tab === "threads" && focus.view === "quiet" && quiet.size) filter = "quiet";
        }
        if (filter === "quiet" && !quiet.size) filter = "unresolved";
    });
    $effect(() => {
        filter;
        query;
        shown = ROWS_AT_ONCE;
    });

    const titles = (rows: readonly { id: string; title: string }[] = []) =>
        new Map<string, string>(rows.map(({ id, title }) => [id, title]));
    const pageTitles = $derived(titles(contents?.pages));
    const eventTitles = $derived(titles(contents?.events));

    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    /** Reads the contents. An answer for another chat, or one a newer read replaced, changes nothing. */
    async function readContents() {
        const ref = chatRef;
        const number = ++readNumber;
        const result = await readStructuredMemoryContents(ref);
        if (!mounted || number !== readNumber || !sameChat(ref)) {
            return;
        }
        if (result.outcome === "ok") {
            contents = result.value;
            onContents?.(result.value, ref);
            failure = null;
        } else {
            failure = memoryReadFailureText(result);
        }
    }

    async function readOpen(id: string) {
        const ref = chatRef;
        const number = ++openNumber;
        const result = await readStructuredMemoryRecord(ref, "threads", id);
        if (!mounted || number !== openNumber || !sameChat(ref)) {
            return;
        }
        if (result.outcome === "ok") {
            openThread = result.value.data;
            openFailure = null;
        } else {
            openThread = null;
            openFailure = memoryReadFailureText(result);
        }
    }

    /** Reads what the tab shows, unless an edit is out: its answer is newer than any read. */
    function read() {
        if (sending) {
            return;
        }
        void readContents();
        if (openId !== null) {
            void readOpen(openId);
        }
    }

    $effect(() => {
        refresh;
        untrack(read);
    });

    function toggle(id: string) {
        openNumber += 1;
        openThread = null;
        openFailure = null;
        openId = openId === id ? null : id;
        if (openId !== null) {
            void readOpen(openId);
        }
    }

    function setState(id: string, state: MemoryThreadState) {
        return edit(id, from ? { state, reminder: { from } } : { state });
    }

    async function edit(id: string, change: ThreadEdit) {
        if (controlsOff || !contents) {
            return;
        }
        const ref = chatRef;
        const before = contents;
        const beforeThread = openId === id ? openThread : null;
        sending = true;
        // A read on its way may have been answered from before this edit.
        readNumber += 1;
        const { state, reminder } = change;
        if (state) {
            contents = { ...before, threads: before.threads.map((row) => (row.id === id ? { ...row, state } : row)) };
        }
        if (beforeThread && reminder !== undefined) {
            openNumber += 1;
            openThread = {
                ...beforeThread,
                reminder: reminder === "on" ? undefined : beforeThread.reminder === "never" ? "never" : reminder,
            };
        }
        const result = await editStructuredMemory(ref, before.revision, { kind: "thread", threadId: id, ...change });
        sending = false;
        if (result.outcome !== "ok" || result.value.kind !== "threads") {
            if (result.outcome === "failed" || (result.outcome === "refused" && result.reason !== "epoch")) {
                alertError(memoryReadFailureText(result));
            }
            if (mounted && sameChat(ref)) {
                contents = before;
                if (openId === id) openThread = beforeThread;
                read();
            }
            return;
        }
        const { revision, data } = result.value;
        noteMemoryThreadEdit(ref, data);
        if (!mounted || !sameChat(ref)) return;
        contents = {
            ...before,
            revision,
            threads: before.threads.map((row) =>
                row.id === id ? { ...row, state: data.state, title: data.title } : row,
            ),
        };
        onContents?.(contents, ref);
        if (openId === id) {
            openNumber += 1;
            openThread = data;
            openFailure = null;
        }
    }
</script>

{#snippet links(label: string, ids: readonly string[], known: ReadonlyMap<string, string>, tab: "pages" | "timeline")}
    {#if ids.length > 0}
        <div class="flex flex-wrap items-center gap-1">
            <span class="text-textcolor2">{label}</span>
            {#each ids as id}
                <MemoryLinkButton
                    label={known.get(id) ?? id}
                    disabled={!known.has(id)}
                    onclick={() => open({ tab, id })}
                    data-memory-link={id}
                />
            {/each}
        </div>
    {/if}
{/snippet}

{#snippet action(name: "done" | "cancelled" | "still" | "never" | "on", label: string, press: () => void)}
    <Button size="sm" styled="outlined" disabled={controlsOff} onclick={press}>
        <span data-memory-thread-action={name}>{label}</span>
    </Button>
{/snippet}

<div class="flex flex-col min-w-0 gap-2 text-sm" data-memory-threads data-read-only={readOnly}>
    {#if failure !== null}
        <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
    {:else if !contents}
        <p class="text-textcolor2">{panelText.loading}</p>
    {:else}
        <div class="max-w-full overflow-x-auto shrink-0" data-memory-thread-filter={filter}>
            <SegmentedControl bind:value={filter} options={filters} size="sm" margin={false} label={text.filterGroup} />
        </div>
        <label data-memory-thread-title-filter>
            <span class="sr-only">{text.filterTitle}</span>
            <TextInput
                id="memory-thread-title-filter"
                bind:value={query}
                placeholder={text.filterTitle}
                size="sm"
                fullwidth
            />
        </label>
        {#if !filtered.length}
            <p class="text-textcolor2">{contents.threads.length ? text.emptyFilter : text.empty}</p>
        {/if}
        <ul class="flex flex-col min-w-0 gap-2">
            {#each filtered.slice(0, shown) as thread (thread.id)}
                {@const expanded = openId === thread.id}
                {@const group = memoryThreadGroup(thread.state)}
                {@const turns = quiet.get(thread.id)}
                <li
                    class={"flex flex-col min-w-0 border rounded-md border-darkborderc break-words" +
                        (group === "ended" ? " text-textcolor2 opacity-70" : "")}
                    data-memory-thread={thread.state}
                >
                    <div class="flex flex-wrap items-center min-w-0 gap-2 p-2">
                        <button
                            type="button"
                            class="flex items-center flex-wrap flex-1 min-w-0 gap-2 text-left transition-colors hover:text-textcolor"
                            aria-expanded={expanded}
                            onclick={() => toggle(thread.id)}
                        >
                            {#if expanded}
                                <ChevronDownIcon size={16} class="shrink-0" />
                            {:else}
                                <ChevronRightIcon size={16} class="shrink-0" />
                            {/if}
                            <span class="px-1.5 py-0.5 text-xs border rounded border-darkborderc text-textcolor2"
                                >{codeText(text.states, thread.state)}</span
                            >
                            <span class="min-w-0">{thread.title}</span>
                            {#if used.has(thread.id)}
                                <span
                                    class="rounded-full size-1.5 shrink-0 bg-secondary-500"
                                    role="img"
                                    aria-label={panelText.usedInLastSend}
                                    title={panelText.usedInLastSend}
                                    data-memory-thread-used
                                ></span>
                            {/if}
                            {#if turns !== undefined}
                                <span class="text-xs text-textcolor2" data-memory-thread-quiet
                                    >{text.quietFor(turns)}</span
                                >
                            {/if}
                        </button>
                        {#if group === "unresolved"}
                            {@render action("done", text.done, () => setState(thread.id, "done"))}
                            {@render action("cancelled", text.cancel, () => setState(thread.id, "cancelled"))}
                        {/if}
                    </div>
                    {#if expanded}
                        <div class="flex flex-col items-start gap-2 p-2 border-t border-darkborderc">
                            <SelectInput
                                size="sm"
                                value={thread.state}
                                disabled={controlsOff}
                                aria-label={text.state}
                                onchange={(event) =>
                                    setState(thread.id, event.currentTarget.value as MemoryThreadState)}
                                data-memory-thread-state={thread.id}
                            >
                                {#each MEMORY_THREAD_STATES as state (state)}
                                    <OptionInput value={state}>{codeText(text.states, state)}</OptionInput>
                                {/each}
                            </SelectInput>
                            {#if openFailure !== null}
                                <p role="alert" class="text-draculared">{openFailure}</p>
                            {:else if !openThread}
                                <p class="text-textcolor2">{panelText.loading}</p>
                            {:else}
                                {@render links(text.who, openThread.who, pageTitles, "pages")}
                                {@render links(
                                    text.openedBy,
                                    openThread.openedBy ? [openThread.openedBy] : [],
                                    eventTitles,
                                    "timeline",
                                )}
                                {@render links(
                                    text.closedBy,
                                    openThread.closedBy ? [openThread.closedBy] : [],
                                    eventTitles,
                                    "timeline",
                                )}
                                <div class="flex flex-wrap gap-2">
                                    {#if openThread.reminder === "never"}
                                        {@render action("on", text.on, () => edit(thread.id, { reminder: "on" }))}
                                    {:else if group === "unresolved"}
                                        {#if from}
                                            {@render action(
                                                "still",
                                                text.still,
                                                () => from && edit(thread.id, { reminder: { from } }),
                                            )}
                                        {/if}
                                        {@render action("never", text.never, () =>
                                            edit(thread.id, { reminder: "never" }),
                                        )}
                                    {/if}
                                </div>
                            {/if}
                        </div>
                    {/if}
                </li>
            {/each}
        </ul>
        {#if filtered.length > shown}
            <Button size="sm" styled="outlined" className="self-start" onclick={() => (shown += ROWS_AT_ONCE)}>
                <span data-memory-thread-show-more>{panelText.showMore(filtered.length - shown)}</span>
            </Button>
        {/if}
    {/if}
</div>
