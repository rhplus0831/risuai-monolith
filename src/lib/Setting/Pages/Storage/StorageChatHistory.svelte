<script lang="ts">
    import { Trash2Icon } from "@lucide/svelte";
    import { onMount } from "svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError, alertNormal } from "src/ts/alert";
    import Alert from "src/lib/UI/GUI/Alert.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import {
        chatHistoryDialog,
        chatHistoryFailureText,
        deleteChatHistory,
        exportChatHistoryFile,
        importChatHistoryFile,
        listChatHistoryLineages,
        pickChatHistoryFile,
        readChatHistoryStatus,
        runChatHistoryPass,
        type ChatHistoryFailure,
    } from "src/ts/checkpoints/chatHistory.svelte";
    import { isArchivedGroup } from "src/ts/storage/archivedGroup";
    import { findCharacter } from "src/ts/storage/characterStore.svelte";
    import {
        CHAT_HISTORY_LIST_LIMIT,
        type ChatHistoryLineageSummary,
        type ChatHistoryStatusAnswer,
    } from "../../../../../shared/chatHistory.ts";
    import { getStorageController } from "./storageContext";

    /**
     * Storage › Chat history's panel over `src/ts/checkpoints/chatHistory.svelte.ts`: the history's status,
     * "Run now", and the chats that have copies (lineages), with their state.
     *
     * Reads: the status, then, only when it says the store is available, the first page of lineages, on mount,
     * from Refresh, when "Not connected only" changes, after each of the panel's own actions that sent a
     * request, and when a capture dialog the panel opened closes (the dialog may have deleted copies). "Load
     * more" appends the page the last one's `next` names. A newer read supersedes an older one, whose answer
     * is dropped, and no answer is written into the panel after it unmounts. An unavailable store, or a status
     * that could not be read, leaves only Refresh: the list and every action would answer 503 or fail alike.
     *
     * Actions run one at a time, each holding the panel from its first prompt until the read after it ends:
     * "Run now", whose request lasts as long as the pass (a pass already running, timed or from another tab,
     * is refused with the busy notice); a chat's delete; "Delete all not connected"; "Delete all history";
     * "Export history"; and "Import history". Each delete asks once and sends one request, and a cancel sends
     * nothing. "Export history" downloads the history file, its progress and end in the shared alerts.
     * "Import history" asks before uploading when status supplies a nonzero count and generation. Otherwise
     * the first upload can prompt a replacement challenge. Each confirmation names the count and explains
     * retention, then sends the file once with the generation that went with that count. Refresh,
     * the filter, and "Load more" stay usable during an action. A row opens its lineage's capture dialog
     * through `chatHistoryDialog`, the one dialog `App.svelte` mounts, while no action runs.
     */

    const strings = language.storagePage.chatHistory.panel;
    const controller = getStorageController();

    let status: ChatHistoryStatusAnswer | null = $state(null);
    let statusError: string | null = $state(null);
    const ROWS_PER_WINDOW = 100;
    let rowOffset = $state(0);
    let lineages: ChatHistoryLineageSummary[] = $state([]);
    const windowRows = $derived(lineages.slice(rowOffset, rowOffset + ROWS_PER_WINDOW));
    let next: number | null = $state(null);
    let listError: string | null = $state(null);
    let listed = $state(false);
    let notConnectedOnly = $state(false);
    let reading = $state(false);
    let busy = $state(false);
    let running = $state(false);
    let importing = $state(false);
    let notice: string | null = $state(null);
    const available = $derived(status?.available === true ? status : null);
    const unavailable = $derived(status?.available === false ? status : null);

    let active = true;
    /** Advanced by each read; only the read holding the latest value writes its answer. */
    let readSeq = 0;
    /** Whether the open capture dialog is one this panel opened, so its closing reads the panel again. */
    let openedDialog = false;

    onMount(() => {
        void refresh();
        const unsubscribe = chatHistoryDialog.subscribe((target) => {
            if (target === null && openedDialog) {
                openedDialog = false;
                void refresh();
            }
        });
        return () => {
            active = false;
            unsubscribe();
        };
    });

    function current(seq: number): boolean {
        return active && seq === readSeq;
    }

    function lineageKey(lineage: ChatHistoryLineageSummary): string {
        return `${lineage.characterId}\u0000${lineage.chatId}`;
    }

    function shownName(name: string): string {
        return name === "" ? strings.unnamed : name;
    }

    function lineageStateLabel(lineage: ChatHistoryLineageSummary): string {
        const owner = findCharacter(lineage.characterId);
        if (isArchivedGroup(owner)) {
            if (lineage.state === "active") return strings.states.archivedGroup;
            if (lineage.state === "trashed") return strings.states.archivedGroupTrashed;
        }
        return strings.states[lineage.state];
    }

    function clearList() {
        rowOffset = 0;
        lineages = [];
        next = null;
        listError = null;
        listed = false;
    }

    /** The status, then the first page of lineages when the store is available. */
    async function refresh() {
        const seq = ++readSeq;
        reading = true;
        try {
            const read = await readChatHistoryStatus();
            if (!current(seq)) return;
            if (read.outcome !== "ok") {
                status = null;
                statusError = chatHistoryFailureText(read);
                clearList();
                return;
            }
            status = read.value;
            statusError = null;
            if (!read.value.available) {
                clearList();
                return;
            }
            const page = await listChatHistoryLineages({
                limit: CHAT_HISTORY_LIST_LIMIT,
                notConnected: notConnectedOnly,
            });
            if (!current(seq)) return;
            if (page.outcome !== "ok") {
                clearList();
                listError = chatHistoryFailureText(page);
                return;
            }
            rowOffset = 0;
            lineages = page.value.lineages;
            next = page.value.next;
            listError = null;
            listed = true;
        } finally {
            if (current(seq)) reading = false;
        }
    }

    async function loadMore() {
        if (reading || next === null) return;
        const seq = ++readSeq;
        const cursor = next;
        reading = true;
        try {
            const page = await listChatHistoryLineages({
                cursor,
                limit: CHAT_HISTORY_LIST_LIMIT,
                notConnected: notConnectedOnly,
            });
            if (!current(seq)) return;
            if (page.outcome !== "ok") {
                listError = chatHistoryFailureText(page);
                return;
            }
            const previousCount = lineages.length;
            const shown = new Set(lineages.map(lineageKey));
            lineages = [...lineages, ...page.value.lineages.filter((lineage) => !shown.has(lineageKey(lineage)))];
            if (previousCount >= rowOffset + ROWS_PER_WINDOW && lineages.length > previousCount) {
                rowOffset += ROWS_PER_WINDOW;
            }
            next = page.value.next;
            listError = null;
        } finally {
            if (current(seq)) reading = false;
        }
    }

    /** A read the person asked for, which also clears the last delete's notice. */
    function reread() {
        notice = null;
        void refresh();
    }

    function setNotConnectedOnly(check: boolean) {
        notConnectedOnly = check;
        reread();
    }

    function report(failure: ChatHistoryFailure) {
        alertError(chatHistoryFailureText(failure));
    }

    /**
     * Runs `action` as the panel's one action; it answers whether it sent a request, after which the panel
     * is read again before the next action may start.
     */
    async function act(action: () => Promise<boolean>) {
        if (busy) return;
        busy = true;
        notice = null;
        try {
            if ((await action()) && active) await refresh();
        } finally {
            if (active) busy = false;
        }
    }

    function runNow() {
        void act(async () => {
            running = true;
            try {
                const result = await runChatHistoryPass();
                if (!active) return false;
                if (result.outcome !== "ok") report(result);
                return true;
            } finally {
                if (active) running = false;
            }
        });
    }

    /** Asks `question` once, then sends one delete of `scope`; a cancel or an unmount sends nothing. */
    function remove(question: string, scope: Parameters<typeof deleteChatHistory>[0]) {
        void act(async () => {
            if (!(await alertConfirm(question)) || !active) return false;
            const result = await deleteChatHistory(scope);
            if (!active) return false;
            if (result.outcome === "ok") {
                notice = strings.deleted(result.value.captures, result.value.lineages);
            } else {
                report(result);
            }
            return true;
        });
    }

    function exportFile() {
        void act(async () => {
            const result = await exportChatHistoryFile();
            if (!active || result.outcome === "cancelled") return false;
            if (result.outcome === "ok") {
                alertNormal(strings.exported);
            } else {
                report(result);
            }
            return true;
        });
    }

    /** Keep the confirmed count and generation together even if Refresh answers during the prompt. */
    function importFile() {
        void act(async () => {
            const file = await pickChatHistoryFile();
            if (!file || !active) return false;
            const send = async (...options: [replace: boolean, generation?: string]) => {
                importing = true;
                try {
                    return await importChatHistoryFile(file, ...options);
                } finally {
                    if (active) importing = false;
                }
            };
            const known =
                available?.captures && available.generation
                    ? {
                          outcome: "replaceRequired" as const,
                          captures: available.captures,
                          generation: available.generation,
                      }
                    : null;
            let result = known ?? (await send(false));
            if (!active) return false;
            if (result.outcome === "replaceRequired") {
                if (!(await alertConfirm(strings.confirmImportReplacement(result.captures))) || !active) return !known;
                result = await send(true, result.generation);
                if (!active) return false;
            }
            if (result.outcome === "ok") {
                notice = strings.importComplete(result.value.captures, result.value.lineages);
            } else if (result.outcome === "replaceRequired") {
                alertError(strings.importChanged);
            } else {
                report(result);
            }
            return true;
        });
    }

    function removeLineage(lineage: ChatHistoryLineageSummary) {
        remove(strings.deleteChatConfirm(shownName(lineage.chatName)), {
            scope: "lineage",
            characterId: lineage.characterId,
            chatId: lineage.chatId,
        });
    }

    function openCaptures(lineage: ChatHistoryLineageSummary) {
        if (busy) return;
        openedDialog = true;
        chatHistoryDialog.set({
            characterId: lineage.characterId,
            chatId: lineage.chatId,
            chatName: lineage.chatName,
            characterName: lineage.characterName,
        });
    }
</script>

<div
    class="flex min-w-0 flex-col gap-3 border-t border-darkborderc pt-3 text-sm text-textcolor"
    aria-busy={reading || busy}
>
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold">{strings.status}</h3>
        <div class="flex flex-wrap items-center gap-2">
            {#if reading}<span role="status" class="text-textcolor2">{strings.loading}</span>{/if}
            <Button size="sm" disabled={reading} onclick={reread}>{strings.refresh}</Button>
            {#if available}
                <Button size="sm" disabled={busy} onclick={runNow}>{running ? strings.running : strings.runNow}</Button>
            {/if}
        </div>
    </div>
    {#if statusError !== null}
        <Alert status="error" role="status" size="sm">{statusError}</Alert>
    {:else if unavailable}
        <Alert status="error" role="status" size="sm">{strings.unavailable(unavailable.reason)}</Alert>
    {:else if available}
        <dl class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            <dt class="text-textcolor2">{strings.newCopies}</dt>
            <dd>{available.enabled ? strings.on : strings.off}</dd>
            <dt class="text-textcolor2">{strings.copies}</dt>
            <dd>{available.captures.toLocaleString()}</dd>
            <dt class="text-textcolor2">{strings.chats}</dt>
            <dd>{available.lineages.toLocaleString()}</dd>
            <dt class="text-textcolor2">{strings.countedBytes}</dt>
            <dd>{controller.formatBytes(available.countedBytes)}</dd>
            <dt class="text-textcolor2">{strings.fileBytes}</dt>
            <dd>{controller.formatBytes(available.fileBytes)}</dd>
            <dt class="text-textcolor2">{strings.lastPass}</dt>
            <dd class="flex min-w-0 flex-col break-words">
                {#if available.lastPass}
                    <span>{controller.date(available.lastPass.at)}</span>
                    <span>{strings.passCounts(available.lastPass.captured, available.lastPass.skipped)}</span>
                    {#if available.lastPass.hookErrors > 0}
                        <span class="text-draculared">{strings.hookErrors(available.lastPass.hookErrors)}</span>
                    {/if}
                    {#if available.lastPass.error !== null}
                        <span class="text-draculared">{strings.passError(available.lastPass.error)}</span>
                    {/if}
                {:else}
                    <span>{strings.noPass}</span>
                {/if}
            </dd>
        </dl>
        {#if available.lastPass?.shortage}
            <Alert status="warning" size="sm">{strings.shortage}</Alert>
        {/if}
        {#if available.overCap}
            <Alert status="warning" size="sm">{strings.overCap}</Alert>
        {/if}
    {/if}

    {#if available}
        <section class="flex min-w-0 flex-col gap-2" aria-label={strings.chatsTitle}>
            <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 class="font-semibold">{strings.chatsTitle}</h3>
                <CheckInput
                    check={notConnectedOnly}
                    onChange={setNotConnectedOnly}
                    name={strings.notConnectedOnly}
                    margin={false}
                />
            </div>
            <p class="text-xs text-textcolor2">{strings.notConnectedHelp}</p>
            {#if listError !== null}
                <Alert status="error" role="status" size="sm">{listError}</Alert>
            {/if}
            {#if listed && lineages.length === 0}
                <p class="text-textcolor2">{notConnectedOnly ? strings.emptyNotConnected : strings.empty}</p>
            {/if}
            {#if lineages.length > 0}
                <ul class="min-w-0 rounded-md border border-darkborderc bg-darkbg">
                    {#each windowRows as lineage (lineageKey(lineage))}
                        <li class="flex min-w-0 items-center gap-2 border-b border-darkborderc p-1 last:border-b-0">
                            <button
                                type="button"
                                class="flex min-w-0 flex-1 flex-col gap-1 rounded-md p-2 text-start hover:bg-bgcolor focus-visible:ring-2 focus-visible:ring-selected disabled:opacity-50"
                                disabled={busy}
                                onclick={() => openCaptures(lineage)}
                            >
                                <span class="truncate">{shownName(lineage.chatName)}</span>
                                <span class="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-textcolor2">
                                    <span class="truncate">{shownName(lineage.characterName)}</span>
                                    <span
                                        class:text-draculared={lineage.state === "chatGone" ||
                                            lineage.state === "characterGone"}>{lineageStateLabel(lineage)}</span
                                    >
                                    <span>{strings.copyCount(lineage.captureCount)}</span>
                                    <span class="wrap-anywhere"
                                        >{lineage.newestAt === null
                                            ? strings.noCopies
                                            : strings.newest(controller.date(lineage.newestAt))}</span
                                    >
                                </span>
                            </button>
                            <button
                                type="button"
                                class="shrink-0 rounded-md p-2 text-draculared hover:bg-bgcolor focus-visible:ring-2 focus-visible:ring-selected disabled:opacity-50"
                                aria-label={strings.deleteChat(shownName(lineage.chatName))}
                                title={strings.deleteChat(shownName(lineage.chatName))}
                                disabled={busy}
                                onclick={() => removeLineage(lineage)}
                            >
                                <Trash2Icon size={16} aria-hidden="true" />
                            </button>
                        </li>
                    {/each}
                </ul>
            {/if}
            <div class="flex flex-wrap gap-2">
                {#if rowOffset > 0}
                    <Button size="sm" disabled={reading} onclick={() => (rowOffset -= ROWS_PER_WINDOW)}>
                        {language.listWindow.previous}
                    </Button>
                {/if}
                {#if rowOffset + ROWS_PER_WINDOW < lineages.length}
                    <Button size="sm" disabled={reading} onclick={() => (rowOffset += ROWS_PER_WINDOW)}>
                        {language.listWindow.next}
                    </Button>
                {:else if next !== null}
                    <Button size="sm" disabled={reading} onclick={() => void loadMore()}>{strings.loadMore}</Button>
                {/if}
            </div>
        </section>
        {#if notice !== null}<p role="status" class="text-textcolor2">{notice}</p>{/if}
        <section class="flex min-w-0 flex-col gap-2" aria-label={strings.fileTitle}>
            <h3 class="font-semibold">{strings.fileTitle}</h3>
            <p class="text-xs text-textcolor2">{strings.fileHelp}</p>
            <div class="flex min-w-0 flex-wrap gap-2">
                <Button size="sm" disabled={busy} onclick={exportFile}>{strings.exportFile}</Button>
                <Button size="sm" disabled={busy} onclick={importFile}
                    >{importing ? strings.importing : strings.importFile}</Button
                >
            </div>
        </section>
        <div class="flex min-w-0 flex-wrap gap-2">
            <button
                type="button"
                class="max-w-full rounded-md border border-danger-600 bg-danger-700 px-2 py-1 text-sm text-textcolor hover:bg-danger-600 focus-visible:outline-2 focus-visible:outline-danger-500 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={busy}
                onclick={() => remove(strings.deleteNotConnectedConfirm, { scope: "notConnected" })}
                >{strings.deleteNotConnected}</button
            >
            <button
                type="button"
                class="max-w-full rounded-md border border-danger-600 bg-danger-700 px-2 py-1 text-sm text-textcolor hover:bg-danger-600 focus-visible:outline-2 focus-visible:outline-danger-500 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={busy}
                onclick={() => remove(strings.deleteAllConfirm, { scope: "all" })}>{strings.deleteAll}</button
            >
        </div>
    {/if}
</div>
