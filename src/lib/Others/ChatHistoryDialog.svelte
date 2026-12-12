<script lang="ts">
    import { PinIcon, XIcon } from "@lucide/svelte";
    import { onMount } from "svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError, alertNormal } from "src/ts/alert";
    import { isArchivedGroup } from "src/ts/storage/archivedGroup";
    import { findCharacter } from "src/ts/storage/characterStore.svelte";
    import {
        chatHistoryBusy,
        chatHistoryFailureText,
        deleteChatHistory,
        listChatHistoryCaptures,
        newChatFromCapture,
        pinChatHistoryCapture,
        runChatHistoryAction,
        saveCaptureFile,
        type ChatHistoryDialogTarget,
        type ChatHistoryFailure,
    } from "src/ts/checkpoints/chatHistory.svelte";
    import { CHAT_HISTORY_LIST_LIMIT, type ChatHistoryCaptureSummary } from "../../../shared/chatHistory.ts";

    /**
     * The capture dialog of one lineage (`chatHistoryDialog`, `src/ts/checkpoints/chatHistory.svelte.ts`): its
     * captures newest first, grouped by local day, one page at a time with "Load more" following the page's
     * `next`. Actions run one at a time. A saved file, a cancelled delete, and a pin or delete the server
     * accepted read no list: the returned capture replaces its row and a deleted row is removed in place.
     * "New chat", an answer that is not `ok`, and a thrown error refresh the list, bounded to the initial two
     * pages; longer lists keep their current window. "New chat" requires an existing, non-archived
     * character, and the client checks again after its read. Preview, "Save as file", pin and delete are
     * available even for archived groups or deleted characters. A capture whose read answers `corrupt`
     * stays listed, marked damaged.
     */

    interface Props {
        target: ChatHistoryDialogTarget;
        close: () => void;
    }

    let { target, close }: Props = $props();
    const strings = language.storagePage.chatHistory.dialog;
    const RELOAD_PAGES = 2;
    const ROWS_PER_WINDOW = CHAT_HISTORY_LIST_LIMIT * RELOAD_PAGES;
    let rowOffset = $state(0);
    let pagesLoaded = 0;
    let captures: ChatHistoryCaptureSummary[] = $state([]);
    let next: number | null = $state(null);
    let selectedId: string | null = $state(null);
    const selected = $derived(captures.find((row) => row.id === selectedId));
    let damaged: string[] = $state([]);
    let pending = $state(true);
    const disabled = $derived(pending || $chatHistoryBusy);
    const owner = $derived(findCharacter(target.characterId));
    const ownerArchived = $derived(isArchivedGroup(owner));
    const characterThere = $derived(owner !== undefined && !ownerArchived);
    const days = $derived(groupByDay(captures.slice(rowOffset, rowOffset + ROWS_PER_WINDOW)));
    let closeButton: HTMLButtonElement | undefined = $state();
    let active = true;

    onMount(() => {
        closeButton?.focus();
        void reload().finally(() => (pending = false));
        return () => {
            active = false;
        };
    });

    /** The rows by local day, in list order; a day the clock returned to joins its first group. */
    function groupByDay(rows: ChatHistoryCaptureSummary[]) {
        const groups = new Map<string, ChatHistoryCaptureSummary[]>();
        for (const row of rows) {
            const day = new Date(row.createdAt).toLocaleDateString();
            const group = groups.get(day);
            if (group) {
                group.push(row);
            } else {
                groups.set(day, [row]);
            }
        }
        return [...groups].map(([day, rows]) => ({ day, rows }));
    }

    function report(failure: ChatHistoryFailure) {
        alertError(chatHistoryFailureText(failure));
    }

    /**
     * Refreshes at most two pages from the newest capture. A missing lineage clears the list;
     * other failures keep the rows already shown.
     */
    async function reload() {
        const shown = Math.min(captures.length, ROWS_PER_WINDOW);
        let pages = 0;
        const rows: ChatHistoryCaptureSummary[] = [];
        let cursor: number | undefined;
        let following: number | null = null;
        do {
            const page = await listChatHistoryCaptures(target, cursor);
            pages++;
            if (!active) return;
            if (page.outcome !== "ok") {
                if (page.outcome === "refused" && page.reason === "missing") {
                    rowOffset = 0;
                    pagesLoaded = 0;
                    captures = [];
                    next = null;
                    selectedId = null;
                } else {
                    report(page);
                }
                return;
            }
            rows.push(...page.value.captures);
            following = page.value.next;
            cursor = following ?? undefined;
        } while (pages < RELOAD_PAGES && cursor !== undefined && rows.length < shown);
        pagesLoaded = pages;
        captures = unique(rows);
        next = following;
        if (!captures.some((row) => row.id === selectedId)) selectedId = null;
    }

    function unique(rows: ChatHistoryCaptureSummary[]) {
        const seen = new Set<string>();
        return rows.filter((row) => !seen.has(row.id) && !!seen.add(row.id));
    }

    async function loadMore() {
        if (disabled || next === null) return;
        pending = true;
        try {
            const page = await listChatHistoryCaptures(target, next);
            if (!active) return;
            if (page.outcome === "ok") {
                const previousCount = captures.length;
                pagesLoaded++;
                captures = unique([...captures, ...page.value.captures]);
                if (previousCount >= rowOffset + ROWS_PER_WINDOW && captures.length > previousCount) {
                    moveWindow(rowOffset + ROWS_PER_WINDOW);
                }
                next = page.value.next;
            } else {
                report(page);
            }
        } finally {
            pending = false;
        }
    }

    function moveWindow(offset: number) {
        rowOffset = offset;
        selectedId = null;
    }

    /**
     * Runs one action on the row. The action answers `"keep"` when the rows shown already match its outcome
     * (nothing changed, or it updated them from the server's answer) and `"reload"` otherwise; a thrown error
     * reloads too. The first window can be refreshed while keeping longer lists and their cursors intact.
     */
    function act(
        row: ChatHistoryCaptureSummary | undefined,
        action: (row: ChatHistoryCaptureSummary) => Promise<"keep" | "reload">,
    ) {
        if (disabled || !row) return;
        pending = true;
        void runChatHistoryAction(async () => {
            let after: "keep" | "reload" = "reload";
            try {
                after = await action(row);
            } catch (error) {
                alertError(error instanceof Error ? error : String(error));
            }
            if (after === "reload" && active && pagesLoaded <= RELOAD_PAGES) await reload();
        }).finally(() => (pending = false));
    }

    function failed(row: ChatHistoryCaptureSummary, failure: ChatHistoryFailure) {
        if (failure.outcome === "refused" && failure.reason === "corrupt" && !damaged.includes(row.id)) {
            damaged = [...damaged, row.id];
        }
        report(failure);
    }

    function newChat() {
        act(selected, async (row) => {
            const result = await newChatFromCapture(target, row);
            switch (result.outcome) {
                case "ok":
                    alertNormal(strings.created(result.name));
                    break;
                case "characterGone":
                    alertError(strings.errors.characterGone);
                    break;
                case "groupArchived":
                    alertError(strings.errors.groupArchived);
                    break;
                default:
                    failed(row, result);
            }
            return "reload";
        });
    }

    function saveFile() {
        act(selected, async (row) => {
            const result = await saveCaptureFile(target, row);
            if (result.outcome === "ok" || result.outcome === "cancelled") return "keep";
            failed(row, result);
            return "reload";
        });
    }

    function togglePin() {
        act(selected, async (row) => {
            const result = await pinChatHistoryCapture(row.id, !row.pinned);
            if (result.outcome !== "ok") {
                failed(row, result);
                return "reload";
            }
            if (active) captures = captures.map((capture) => (capture.id === row.id ? result.value : capture));
            return "keep";
        });
    }

    function remove() {
        act(selected, async (row) => {
            if (!(await alertConfirm(strings.deleteConfirm(new Date(row.createdAt).toLocaleString())))) return "keep";
            const result = await deleteChatHistory({ scope: "captures", ids: [row.id] });
            if (result.outcome !== "ok") {
                failed(row, result);
                return "reload";
            }
            if (active) {
                captures = captures.filter(({ id }) => id !== row.id);
                if (rowOffset > 0 && rowOffset >= captures.length) rowOffset -= ROWS_PER_WINDOW;
                selectedId = null;
                damaged = damaged.filter((id) => id !== row.id);
            }
            return "keep";
        });
    }
</script>

<div class="absolute inset-0 z-40 bg-bgcolor/70 flex justify-center items-center p-3">
    <div
        class="bg-darkbg text-textcolor p-4 rounded-md flex flex-col gap-3 max-w-3xl w-full max-h-full overflow-y-auto break-words"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chat-history-title"
        aria-busy={disabled}
    >
        <div class="flex items-start gap-3">
            <div class="min-w-0 grow">
                <h2 id="chat-history-title" class="font-bold text-lg">{language.storagePage.chatHistory.title}</h2>
                <p class="text-textcolor2 truncate">{target.chatName}</p>
                <p class="text-textcolor2 text-sm truncate">{target.characterName}</p>
            </div>
            <button
                bind:this={closeButton}
                class="text-textcolor2 hover:text-textcolor disabled:opacity-50"
                aria-label={strings.close}
                disabled={$chatHistoryBusy}
                onclick={() => {
                    if (!$chatHistoryBusy) close();
                }}><XIcon size={24} /></button
            >
        </div>
        <div class="flex flex-wrap gap-2">
            {#if characterThere}
                <button
                    class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                    disabled={disabled || !selected}
                    onclick={newChat}>{strings.newChat}</button
                >
            {/if}
            <button
                class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                disabled={disabled || !selected}
                onclick={saveFile}>{strings.saveFile}</button
            >
            <button
                class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                disabled={disabled || !selected}
                onclick={togglePin}>{selected?.pinned ? strings.unpin : strings.pin}</button
            >
            <button
                class="bg-darkbutton hover:bg-selected text-draculared rounded px-3 py-2 disabled:opacity-50"
                disabled={disabled || !selected}
                onclick={remove}>{strings.delete}</button
            >
        </div>
        {#if !characterThere}
            <p class="text-xs text-textcolor2">{ownerArchived ? strings.groupArchived : strings.characterGone}</p>
        {/if}
        {#if pending}<p role="status" class="text-textcolor2">{strings.working}</p>{/if}
        {#if captures.length === 0 && !pending}<p class="text-textcolor2">{strings.empty}</p>{/if}
        <div class="grid md:grid-cols-2 gap-4">
            <div class="flex flex-col gap-3">
                {#each days as group (group.day)}
                    <section aria-label={group.day}>
                        <h3 class="font-bold mb-2">{group.day}</h3>
                        <ul class="flex flex-col gap-2">
                            {#each group.rows as row (row.id)}
                                <li>
                                    <button
                                        class="w-full text-left border border-borderc rounded p-3 hover:bg-selected disabled:opacity-50"
                                        class:bg-selected={row.id === selectedId}
                                        class:bg-darkbutton={row.id !== selectedId}
                                        aria-pressed={row.id === selectedId}
                                        {disabled}
                                        onclick={() => (selectedId = row.id)}
                                    >
                                        <span class="flex items-center gap-2">
                                            <time class="font-semibold" datetime={new Date(row.createdAt).toISOString()}
                                                >{new Date(row.createdAt).toLocaleTimeString()}</time
                                            >
                                            {#if row.pinned}
                                                <span class="text-textcolor2" title={strings.pinned}>
                                                    <PinIcon size={14} aria-hidden="true" />
                                                    <span class="sr-only">{strings.pinned}</span>
                                                </span>
                                            {/if}
                                            {#if damaged.includes(row.id)}
                                                <span class="text-sm text-draculared">{strings.damaged}</span>
                                            {/if}
                                        </span>
                                        <span class="block text-sm text-textcolor2">{strings.reasons[row.reason]}</span>
                                        <span class="block text-sm text-textcolor2"
                                            >{strings.messageCount(row.messageCount)}</span
                                        >
                                    </button>
                                </li>
                            {/each}
                        </ul>
                    </section>
                {/each}
                <div class="flex flex-wrap gap-2">
                    {#if rowOffset > 0}
                        <button
                            class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                            {disabled}
                            onclick={() => moveWindow(rowOffset - ROWS_PER_WINDOW)}
                        >
                            {language.listWindow.previous}
                        </button>
                    {/if}
                    {#if rowOffset + ROWS_PER_WINDOW < captures.length}
                        <button
                            class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                            {disabled}
                            onclick={() => moveWindow(rowOffset + ROWS_PER_WINDOW)}
                        >
                            {language.listWindow.next}
                        </button>
                    {:else if next !== null}
                        <button
                            class="bg-darkbutton hover:bg-selected rounded px-3 py-2 disabled:opacity-50"
                            {disabled}
                            onclick={loadMore}>{strings.loadMore}</button
                        >
                    {/if}
                </div>
            </div>
            <section aria-label={strings.preview} class="bg-bgcolor rounded p-3 min-w-0">
                <h3 class="font-bold mb-2">{strings.preview}</h3>
                {#if selected}
                    {#if damaged.includes(selected.id)}
                        <p class="text-draculared text-sm mb-3">{strings.errors.corrupt}</p>
                    {/if}
                    <p class="text-textcolor2 text-sm mb-3">
                        {strings.previewCounts(
                            selected.preview.summaries,
                            selected.preview.loreEntries,
                            selected.preview.variables,
                        )}
                    </p>
                    {#each selected.preview.messages as message}
                        <div class="mb-3">
                            <p class="font-semibold">{strings.roles[message.role]}</p>
                            <p class="whitespace-pre-wrap break-words">{message.text}</p>
                        </div>
                    {/each}
                {:else}
                    <p class="text-textcolor2">{strings.selectPreview}</p>
                {/if}
            </section>
        </div>
    </div>
</div>
