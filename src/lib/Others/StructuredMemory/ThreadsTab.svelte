<script module lang="ts">
    import type { MemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";

    // A panel target can outlive this chat's mounted tab.
    const reviewedTargets = new WeakSet<MemoryPanelTarget>();
</script>

<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "@lucide/svelte";
    import { onDestroy, untrack } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import { useEditorDraft } from "src/ts/gui/editorDrafts.svelte";
    import { chatOwnerToken } from "src/ts/storage/chatStore.svelte";
    import { language } from "src/lang";
    import { alertError, alertToast } from "src/ts/alert";
    import { memoryQuietThreads, noteMemoryThreadEdit } from "src/ts/process/chatStatus.svelte";
    import {
        editStructuredMemory,
        memoryItemsUsed,
        memoryThreadGroup,
        readStructuredMemoryContents,
        readStructuredMemoryRecord,
        type MemoryPanelTabProps,
    } from "src/ts/process/structuredMemory.svelte";
    import { findCharacter } from "src/ts/storage/characterStore.svelte";
    import { findChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { isValidResourceId } from "../../../../shared/resources.ts";
    import {
        MEMORY_THREAD_STATES,
        STRUCTURED_MEMORY_LIMITS,
        type MemoryThread,
        type MemoryThreadState,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryEdit,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { pressMemoryThreadReview } from "./memoryRecordPress";
    import { codeText, memoryReadFailureText } from "./memoryText";

    /**
     * Threads open on Unresolved. The state filters and title search list newest first within each
     * group. Quiet marks follow the standing list, and used badges follow the last send. Opening a
     * row reads its reminder and links to related pages and events.
     *
     * Review sends the filtered unresolved threads, longest quiet first. A review target sends
     * only the standing quiet threads, once per target. Proposals belong to this mounted chat
     * and accepting one goes through the ordinary state edit.
     *
     * Thread edits use the contents revision and update the local copy first. One edit runs at a time.
     * A refusal restores the copy and rereads. An accepted edit shares the updated contents with the panel
     * while this tab is mounted. State and reminder edits also acknowledge the reminder. A read that finds
     * another title for the thread being renamed closes the form and keeps the typed title as a draft.
     *
     * Adding a thread names the contents revision too. It anchors the reminder at the last eligible
     * message, since a thread a person adds has no opening event to count quiet turns from. The new
     * thread opens under Unresolved once a contents reread lists it, and edits wait for that reread.
     */

    let {
        chatRef,
        transcriptComplete,
        readOnly,
        refresh,
        focus,
        open,
        onContents,
        beginContentsRead,
    }: MemoryPanelTabProps & {
        beginContentsRead?: (ref: MemoryPanelTabProps["chatRef"]) => (value: StructuredMemoryContentsAnswer) => void;
    } = $props();

    /** The rows a list renders at once; a long chat stays cheap behind "show more". */
    const ROWS_AT_ONCE = 200;

    const text = language.structuredMemory.threads;
    const panelText = language.structuredMemory.panel;
    const pagesText = language.structuredMemory.pages;
    type Filter = keyof typeof text.filters;
    type ThreadEdit = Pick<Extract<StructuredMemoryEdit, { kind: "thread" }>, "title" | "state" | "reminder">;
    let mounted = true;
    onDestroy(() => {
        mounted = false;
        contentsController?.abort();
        recordController?.abort();
    });

    /** The tab's copy of the contents, whose `revision` the next edit names. */
    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let failure = $state<string | null>(null);
    let contentsController: AbortController | undefined;
    let sending = $state(false);
    let reviewing = $state(false);
    let noSuggestions = $state(false);
    const proposals = new SvelteMap<string, { verdict: "done" | "cancelled"; reason: string }>();
    const controlsOff = $derived(readOnly || sending || reviewing);

    const { threadTitleChars, pageRefsPerItem } = STRUCTURED_MEMORY_LIMITS;
    let addOpen = $state(false);
    let addTitle = $state("");
    let addWho = $state<string[]>([]);
    const draftLifetime = untrack(() => ({ ...chatRef, owner: chatOwnerToken(chatRef.chaId) }));
    const threadDraft = useEditorDraft(() =>
        addOpen
            ? {
                  identity: { owner: "memory-threads", lifetime: draftLifetime, field: "new" },
                  label: panelText.threads,
                  base: { title: "", who: [] as string[] },
                  value: { title: addTitle, who: addWho },
              }
            : null,
    );
    const canAdd = $derived(contents !== null && contents.adoption.adoptable === 0);
    const addFits = $derived(addTitle.trim() !== "" && addTitle.trim().length <= threadTitleChars);
    const cast = $derived((contents?.pages ?? []).filter(({ type }) => type === "character"));

    let filter = $state<Filter>("unresolved");
    let query = $state("");
    let shown = $state(ROWS_AT_ONCE);
    /** The expanded thread, one at a time, and its record once read. */
    let openId = $state<string | null>(null);
    let openThread = $state.raw<MemoryThread | null>(null);
    let openFailure = $state<string | null>(null);
    let recordController: AbortController | undefined;
    let renaming = $state.raw<Pick<MemoryThread, "id" | "title"> | null>(null);
    let renameTitle = $state("");
    const trimmedRenameTitle = $derived(renameTitle.trim());
    const renameFits = $derived(trimmedRenameTitle !== "" && trimmedRenameTitle.length <= threadTitleChars);
    const renameDraft = useEditorDraft(() =>
        renaming
            ? {
                  identity: { owner: "memory-threads", lifetime: draftLifetime, field: `rename:${renaming.id}` },
                  label: text.rename,
                  base: renaming.title,
                  value: renameTitle,
              }
            : null,
    );

    const messages = $derived(transcriptComplete ? (findChat(chatRef)?.message ?? []) : []);
    const from = $derived.by(() => {
        // The last message `eligibleHistory` keeps, found from the end without copying a long history.
        const last = messages.findLast(({ disabled }) => disabled !== true);
        const id = last?.disabled === "allBefore" ? undefined : last?.chatId;
        return isValidResourceId(id) ? id : undefined;
    });
    const used = $derived(memoryItemsUsed(messages, "thread"));
    const quiet = $derived(
        new Map((transcriptComplete ? memoryQuietThreads(chatRef) : []).map(({ id, turns }) => [id, turns])),
    );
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
        // A rename may change a matching title before the server answers. Keep its form in view.
        return search
            ? rows.filter(
                  ({ id, title }) =>
                      title.toLowerCase().includes(search) ||
                      (id === renaming?.id && renaming.title.toLowerCase().includes(search)),
              )
            : rows;
    });
    const unresolved = $derived(new Set(groups.unresolved.map(({ id }) => id)));
    function reviewIds(ids: Iterable<string>) {
        return [...ids]
            .filter((id) => unresolved.has(id))
            .sort((a, b) => (quiet.get(b) ?? -1) - (quiet.get(a) ?? -1))
            .slice(0, STRUCTURED_MEMORY_LIMITS.promptThreads);
    }
    const filteredReviewIds = $derived(reviewIds(filtered.map(({ id }) => id)));

    let appliedFocus: MemoryPanelTabProps["focus"] = null;
    $effect(() => {
        if (!transcriptComplete) return;
        const target = focus;
        if (contents && target !== appliedFocus) {
            appliedFocus = target;
            if (target?.tab === "threads") {
                const thread = contents.threads.find(({ id }) => id === target.id);
                if (thread) {
                    untrack(() => {
                        const group = memoryThreadGroup(thread.state);
                        setFilter(group);
                        setQuery("");
                        shown = Math.max(shown, groups[group].findIndex(({ id }) => id === thread.id) + 1);
                        if (openId !== thread.id) toggle(thread.id);
                    });
                } else if (target.view === "quiet" && quiet.size) {
                    untrack(() => setFilter("quiet"));
                }
                if (target.review && !reviewedTargets.has(target)) {
                    reviewedTargets.add(target);
                    untrack(() => void review(reviewIds(quiet.keys())));
                }
            }
        }
        if (filter === "quiet" && !quiet.size) setFilter("unresolved");
    });

    function setFilter(value: Filter) {
        if (filter !== value) shown = ROWS_AT_ONCE;
        filter = value;
    }

    function setQuery(value: string) {
        if (query !== value) shown = ROWS_AT_ONCE;
        query = value;
    }

    const titles = (rows: readonly { id: string; title: string }[] = []) =>
        new Map<string, string>(rows.map(({ id, title }) => [id, title]));
    const pageTitles = $derived(titles(contents?.pages));
    const eventTitles = $derived(titles(contents?.events));

    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    async function review(threadIds: string[]) {
        if (!transcriptComplete || !threadIds.length) return;
        if (controlsOff) {
            alertToast(text.reviewBusy);
            return;
        }
        const ref = chatRef;
        if (!findCharacter(ref.chaId)) return;
        reviewing = true;
        noSuggestions = false;
        try {
            const reviews = await pressMemoryThreadReview(ref, threadIds);
            if (!mounted || !sameChat(ref) || reviews === null) return;
            const sent = new Set(threadIds);
            for (const id of sent) proposals.delete(id);
            noSuggestions = true;
            for (const { threadId, verdict, reason } of reviews) {
                if (verdict === "keep" || !sent.has(threadId) || !unresolved.has(threadId)) continue;
                proposals.set(threadId, { verdict, reason });
                noSuggestions = false;
            }
        } finally {
            reviewing = false;
        }
    }

    /** Closes a rename whose thread no longer has the title it opened on: Save would replace the newer one. */
    function closeOverrunRename() {
        const opened = renaming;
        if (!opened || contents?.threads.find(({ id }) => id === opened.id)?.title === opened.title) return;
        renameDraft.preserve(true);
        renaming = null;
    }

    /** Reads the contents. An answer for another chat, or one a newer read replaced, changes nothing. */
    async function readContents() {
        const ref = chatRef;
        if (!mounted) return;
        contentsController?.abort();
        const controller = new AbortController();
        contentsController = controller;
        const publish = beginContentsRead?.(ref);
        const result = await readStructuredMemoryContents(ref, controller.signal);
        if (!mounted || controller.signal.aborted || !sameChat(ref)) {
            return;
        }
        if (result.outcome === "ok") {
            contents = result.value;
            closeOverrunRename();
            for (const id of proposals.keys()) {
                if (!unresolved.has(id)) proposals.delete(id);
            }
            if (publish) publish(result.value);
            else onContents?.(result.value, ref);
            failure = null;
        } else {
            failure = memoryReadFailureText(result);
        }
    }

    async function readOpen(id: string) {
        const ref = chatRef;
        if (!mounted) return;
        recordController?.abort();
        const controller = new AbortController();
        recordController = controller;
        const result = await readStructuredMemoryRecord(ref, "threads", id, { signal: controller.signal });
        if (!mounted || controller.signal.aborted || !sameChat(ref)) {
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
        chatRef.chaId;
        chatRef.chatId;
        untrack(read);
    });

    function toggle(id: string) {
        leaveRename();
        recordController?.abort();
        openThread = null;
        openFailure = null;
        openId = openId === id ? null : id;
        if (openId !== null) {
            void readOpen(openId);
        }
    }

    function startRename({ id, title }: Pick<MemoryThread, "id" | "title">) {
        if (controlsOff) return;
        renaming = { id, title };
        renameTitle = renameDraft.restore() ?? title;
    }

    function leaveRename() {
        if (!renaming) return;
        renameDraft.preserve();
        renaming = null;
    }

    function startAdd() {
        threadDraft.preserve();
        addTitle = "";
        addWho = [];
        addOpen = true;
        const restored = threadDraft.restore();
        if (restored) {
            addTitle = restored.title;
            addWho = restored.who;
        }
    }

    function toggleWho(id: string) {
        addWho = addWho.includes(id)
            ? addWho.filter((entry) => entry !== id)
            : addWho.length < pageRefsPerItem
              ? [...addWho, id]
              : addWho;
    }

    async function addThread() {
        if (!transcriptComplete || controlsOff || !canAdd || !contents || !addFits) {
            return;
        }
        const ref = chatRef;
        const before = contents;
        const submitted = threadDraft.submit();
        sending = true;
        // A read on its way may have been answered from before this edit.
        contentsController?.abort();
        const result = await editStructuredMemory(ref, before.revision, {
            kind: "threadAdd",
            title: addTitle,
            // A page trashed or merged away since the form opened is no longer one to name.
            who: addWho.filter((id) => before.pages.some((page) => page.id === id)),
            ...(from ? { reminder: { from } } : {}),
        });
        if (result.outcome !== "ok" || result.value.kind !== "threads") {
            sending = false;
            if (result.outcome === "failed" || (result.outcome === "refused" && result.reason !== "epoch")) {
                alertError(memoryReadFailureText(result));
            }
            if (mounted && sameChat(ref)) {
                read();
            }
            return;
        }
        const cleared = threadDraft.saved(submitted);
        if (!mounted || !sameChat(ref)) {
            sending = false;
            return;
        }
        const { revision, data } = result.value;
        contents = { ...before, revision };
        if (cleared) addOpen = false;
        setFilter("unresolved");
        setQuery("");
        leaveRename();
        recordController?.abort();
        openId = data.id;
        openThread = data;
        openFailure = null;
        // The listing row carries what only the server knows, so the list takes the new thread from a read.
        // Edits stay off until it answers: an edit would publish its copy of the list from before the add.
        await readContents();
        sending = false;
    }

    function setState(id: string, state: MemoryThreadState) {
        if (!transcriptComplete) return;
        return edit(id, from ? { state, reminder: { from } } : { state });
    }

    async function edit(id: string, change: ThreadEdit) {
        if (controlsOff || !contents) {
            return;
        }
        const ref = chatRef;
        const before = contents;
        const beforeThread = openId === id ? openThread : null;
        const { title, state, reminder } = change;
        const renameSubmission = title === undefined ? undefined : renameDraft.submit();
        const answersReminder = state !== undefined || reminder !== undefined;
        sending = true;
        if (answersReminder) proposals.delete(id);
        // A read on its way may have been answered from before this edit.
        contentsController?.abort();
        if (title !== undefined || state !== undefined) {
            contents = {
                ...before,
                threads: before.threads.map((row) =>
                    row.id === id ? { ...row, title: title ?? row.title, state: state ?? row.state } : row,
                ),
            };
        }
        if (beforeThread && (title !== undefined || reminder !== undefined)) {
            recordController?.abort();
            openThread = {
                ...beforeThread,
                title: title ?? beforeThread.title,
                ...(reminder === undefined
                    ? {}
                    : {
                          reminder:
                              reminder === "on" ? undefined : beforeThread.reminder === "never" ? "never" : reminder,
                      }),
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
                if (
                    result.outcome === "refused" &&
                    result.reason === "duplicateThreadTitle" &&
                    renaming?.id === id &&
                    renameSubmission?.value === renameTitle
                ) {
                    renameTitle = renaming.title;
                    renameDraft.sync();
                }
                read();
            }
            return;
        }
        const { revision, data } = result.value;
        if (answersReminder) noteMemoryThreadEdit(ref, data);
        if (title !== undefined && renameDraft.saved(renameSubmission)) renaming = null;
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
            recordController?.abort();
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
    <Button size="sm" styled="outlined" disabled={controlsOff || !transcriptComplete} onclick={press}>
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
            <SegmentedControl
                bind:value={() => filter, (value) => setFilter(value as Filter)}
                options={filters}
                size="sm"
                margin={false}
                label={text.filterGroup}
            />
        </div>
        <label data-memory-thread-title-filter>
            <span class="sr-only">{text.filterTitle}</span>
            <TextInput
                id="memory-thread-title-filter"
                bind:value={() => query, setQuery}
                placeholder={text.filterTitle}
                size="sm"
                fullwidth
            />
        </label>
        <div class="flex flex-wrap gap-2">
            <Button
                size="sm"
                styled="outlined"
                disabled={controlsOff || !transcriptComplete || !filteredReviewIds.length}
                onclick={() => review(filteredReviewIds)}
            >
                <span data-memory-thread-review>{reviewing ? text.reviewing : text.review}</span>
            </Button>
            {#if canAdd && !addOpen}
                <Button size="sm" styled="outlined" disabled={controlsOff} onclick={startAdd}>
                    <span class="flex items-center gap-1" data-memory-thread-add>
                        <PlusIcon size={16} aria-hidden="true" />
                        {text.add}
                    </span>
                </Button>
            {/if}
        </div>
        {#if canAdd && addOpen}
            <fieldset
                class="flex flex-col min-w-0 gap-2 p-2 border rounded-md border-darkborderc"
                disabled={controlsOff}
                data-memory-thread-add-form
            >
                <legend>{text.add}</legend>
                <label class="flex flex-col min-w-0 gap-1" data-memory-thread-add-title>
                    <span class="text-textcolor2">{text.title}</span>
                    <TextInput size="sm" bind:value={addTitle} disabled={controlsOff} fullwidth />
                </label>
                {#if addTitle.trim().length > threadTitleChars}
                    <span class="text-draculared" data-memory-thread-add-count>
                        {pagesText.characters(addTitle.trim().length, threadTitleChars)}
                    </span>
                {/if}
                {#if cast.length > 0}
                    <div class="flex flex-col min-w-0 gap-1" role="group" aria-label={text.addWho}>
                        <span class="text-textcolor2">{text.addWho}</span>
                        <div class="flex flex-wrap gap-1 overflow-y-auto max-h-32">
                            {#each cast as page (page.id)}
                                {@const chosen = addWho.includes(page.id)}
                                <button
                                    type="button"
                                    class={"px-2 py-0.5 text-xs border rounded-full transition-colors break-words disabled:opacity-50 disabled:cursor-not-allowed " +
                                        (chosen
                                            ? "border-borderc bg-selected text-textcolor"
                                            : "border-darkborderc text-textcolor2 enabled:hover:text-textcolor")}
                                    aria-pressed={chosen}
                                    disabled={controlsOff || (!chosen && addWho.length >= pageRefsPerItem)}
                                    onclick={() => toggleWho(page.id)}
                                    data-memory-thread-add-who={page.id}
                                >
                                    {page.title}
                                </button>
                            {/each}
                        </div>
                    </div>
                {/if}
                <div class="flex flex-wrap justify-end gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={controlsOff}
                        onclick={() => {
                            threadDraft.discard();
                            addOpen = false;
                        }}
                    >
                        <span data-memory-thread-add-close>{text.addClose}</span>
                    </Button>
                    <Button size="sm" disabled={controlsOff || !transcriptComplete || !addFits} onclick={addThread}>
                        <span data-memory-thread-add-save>{text.addSave}</span>
                    </Button>
                </div>
            </fieldset>
        {/if}
        {#if noSuggestions}
            <p class="text-textcolor2" role="status">{text.noSuggestions}</p>
        {/if}
        {#if filter === "quiet" && !transcriptComplete}
            <p class="text-textcolor2" role="status">{language.serverJob.chatLoading}</p>
        {:else if !filtered.length}
            <p class="text-textcolor2">{contents.threads.length ? text.emptyFilter : text.empty}</p>
            {#if !contents.threads.length}
                <p class="text-textcolor2" data-memory-thread-add-hint>
                    {contents.adoption.adoptable > 0 ? text.addHeld : text.addHint}
                </p>
            {/if}
        {/if}
        <ul class="flex flex-col min-w-0 gap-2">
            {#each filtered.slice(0, shown) as thread (thread.id)}
                {@const expanded = openId === thread.id}
                {@const group = memoryThreadGroup(thread.state)}
                {@const turns = quiet.get(thread.id)}
                {@const proposal = proposals.get(thread.id)}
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
                    {#if proposal}
                        <div
                            class="flex flex-col items-start gap-1 p-2 border-t border-darkborderc"
                            data-memory-thread-proposal
                        >
                            <span>{text.proposal(text.states[proposal.verdict])}</span>
                            <p>{proposal.reason}</p>
                            <div class="flex gap-2">
                                <Button
                                    size="sm"
                                    styled="outlined"
                                    disabled={controlsOff || !transcriptComplete}
                                    onclick={() => setState(thread.id, proposal.verdict)}
                                >
                                    <span data-memory-thread-proposal-action="accept">{text.accept}</span>
                                </Button>
                                <Button
                                    size="sm"
                                    styled="outlined"
                                    disabled={controlsOff}
                                    onclick={() => proposals.delete(thread.id)}
                                >
                                    <span data-memory-thread-proposal-action="dismiss">{text.dismiss}</span>
                                </Button>
                            </div>
                        </div>
                    {/if}
                    {#if expanded}
                        <div class="flex flex-col items-start gap-2 p-2 border-t border-darkborderc">
                            {#if renaming?.id === thread.id}
                                <div class="flex flex-col self-stretch min-w-0 gap-2" data-memory-thread-rename-form>
                                    <label class="flex flex-col min-w-0 gap-1" data-memory-thread-rename-title>
                                        <span class="text-textcolor2">{text.title}</span>
                                        <TextInput
                                            size="sm"
                                            bind:value={renameTitle}
                                            disabled={controlsOff}
                                            fullwidth
                                        />
                                    </label>
                                    {#if trimmedRenameTitle.length > threadTitleChars}
                                        <span class="text-draculared" data-memory-thread-rename-count>
                                            {pagesText.characters(trimmedRenameTitle.length, threadTitleChars)}
                                        </span>
                                    {/if}
                                    <div class="flex flex-wrap justify-end gap-2">
                                        <Button
                                            size="sm"
                                            styled="outlined"
                                            disabled={controlsOff}
                                            onclick={() => {
                                                renameDraft.discard();
                                                renaming = null;
                                            }}
                                        >
                                            <span data-memory-thread-rename-cancel>{pagesText.cancel}</span>
                                        </Button>
                                        <Button
                                            size="sm"
                                            disabled={controlsOff || !renameFits || trimmedRenameTitle === thread.title}
                                            onclick={() => edit(thread.id, { title: trimmedRenameTitle })}
                                        >
                                            <span data-memory-thread-rename-save>{pagesText.save}</span>
                                        </Button>
                                    </div>
                                </div>
                            {:else}
                                <Button
                                    size="sm"
                                    styled="outlined"
                                    disabled={controlsOff}
                                    onclick={() => startRename(thread)}
                                >
                                    <span data-memory-thread-rename>{text.rename}</span>
                                </Button>
                            {/if}
                            <SelectInput
                                size="sm"
                                value={thread.state}
                                disabled={controlsOff || !transcriptComplete}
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
                                {@render links(
                                    text.who,
                                    Array.isArray(openThread.who) ? openThread.who.filter(isValidResourceId) : [],
                                    pageTitles,
                                    "pages",
                                )}
                                {@render links(
                                    text.openedBy,
                                    isValidResourceId(openThread.openedBy) ? [openThread.openedBy] : [],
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
