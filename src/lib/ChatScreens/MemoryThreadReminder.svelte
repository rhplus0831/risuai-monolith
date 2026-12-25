<script lang="ts">
    import { BellIcon } from "@lucide/svelte";
    import { onDestroy, tick, untrack } from "svelte";
    import { get } from "svelte/store";
    import { language } from "src/lang";
    import { alertError, doingAlert, terminalNotice } from "src/ts/alert";
    import { topBindingLayer } from "src/ts/gui/dialogLayers";
    import { keepClear } from "src/ts/gui/keepClear.svelte";
    import {
        chatStatusKey,
        generatingChatKeys,
        memoryQuietThreads,
        memoryQuietUnlisted,
        noteMemoryThreadEdit,
        readMemoryQuietThreads,
    } from "src/ts/process/chatStatus.svelte";
    import { isLocalSend, localSends } from "src/ts/process/localSends";
    import { memoryTaskAwaitingSync, memoryTaskFenced, memoryTaskStatus } from "src/ts/process/memoryTasks.svelte";
    import { editStructuredMemory, requestMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
    import { chatWindow, currentChatRef, findChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import { hypaV3ModalOpen } from "src/ts/stores.svelte";
    import { isValidResourceId } from "../../../shared/resources.ts";
    import type {
        MemoryThread,
        StructuredMemoryEdit,
        StructuredMemoryRebuild,
    } from "../../../shared/structuredMemory.ts";
    import { memoryReadFailureText } from "../Others/StructuredMemory/memoryText";
    import Button from "../UI/GUI/Button.svelte";
    import Portal from "../UI/GUI/Portal.svelte";

    interface Props {
        chatRef: ChatRef;
        height: string;
    }
    const { chatRef, height }: Props = $props();
    const text = language.structuredMemory.threads;
    const panelId = $props.id();
    const EDGE = 8;
    const PANEL_WIDTH = 352;
    const MAX_RETRIES = 3;

    let open = $state(false);
    let trigger: HTMLButtonElement | undefined = $state();
    let panel: HTMLDivElement | undefined = $state();
    let place = $state({ right: EDGE, top: "auto", bottom: `${EDGE}px`, maxHeight: 240, width: PANEL_WIDTH });

    const quiet = $derived(memoryQuietThreads(chatRef));
    const unlisted = $derived(memoryQuietUnlisted(chatRef));
    const detached = $derived(chatWindow(chatRef)?.hasNewer === true);
    const from = $derived.by(() => {
        if (detached) return undefined;
        const messages = findChat(chatRef)?.message ?? [];
        for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (message.disabled === true) continue;
            if (message.disabled === "allBefore") return undefined;
            return isValidResourceId(message.chatId) ? message.chatId : undefined;
        }
        return undefined;
    });

    // Reads and edits share a single in-flight slot, even if the popover closes and reopens.
    let busy = $state<"read" | "edit" | null>(null);
    let opening = 0;
    onDestroy(() => {
        opening++;
    });

    // Keys are the standing ids when the read settled. Keep the keys even on failure so the same
    // list cannot restart the read indefinitely. A new id needs a fresh record and revision.
    let checked = $state.raw<ReadonlyMap<string, MemoryThread | undefined> | null>(null);
    let revision = "";
    let rebuild = $state.raw<StructuredMemoryRebuild | null>(null);
    let refresh = $state(0);
    let checkedRefresh = $state(0);
    type ReadFailure = Exclude<Awaited<ReturnType<typeof readMemoryQuietThreads>>, { outcome: "ok" }>;
    let failure = $state.raw<ReadFailure | null>(null);
    const failureText = $derived.by(() => {
        if (!failure) return null;
        if (failure.outcome === "superseded") return quiet.length ? text.reminder.readFailed : null;
        return memoryReadFailureText(failure);
    });
    const needsRead = $derived(
        checked === null || checkedRefresh !== refresh || quiet.some(({ id }) => !checked.has(id)),
    );
    const loading = $derived(needsRead || busy === "read");
    const rows = $derived(
        quiet.flatMap(({ id, turns }) => {
            const thread = checked?.get(id);
            return thread ? [{ thread, turns }] : [];
        }),
    );

    // A held chat revision can catch up with a memory task without a store notification.
    let syncCheck = $state(0);
    $effect(() => {
        syncCheck;
        if (open && memoryTaskAwaitingSync(chatRef)) {
            const timer = setTimeout(() => syncCheck++, 1000);
            return () => clearTimeout(timer);
        }
    });
    const taskFenced = $derived.by(() => {
        syncCheck;
        return memoryTaskFenced(chatRef);
    });
    // Rebuild staging and stop state can change without a new live memory revision.
    let seenTask: { key: string; taskId?: string; state?: string; fenced: boolean } | null = null;
    $effect(() => {
        const status = memoryTaskStatus(chatRef);
        const now = { key: chatStatusKey(chatRef), taskId: status?.taskId, state: status?.state, fenced: taskFenced };
        if (
            open &&
            seenTask?.key === now.key &&
            ((seenTask.fenced && !now.fenced) ||
                ((seenTask.taskId !== now.taskId || seenTask.state !== now.state) &&
                    now.state !== "queued" &&
                    now.state !== "running"))
        ) {
            untrack(() => refresh++);
        }
        seenTask = now;
    });
    const controlsOff = $derived.by(() => {
        return (
            loading ||
            busy === "edit" ||
            failure !== null ||
            rebuild !== null ||
            isLocalSend(chatRef, $localSends) ||
            generatingChatKeys().has(chatStatusKey(chatRef)) ||
            taskFenced
        );
    });
    const suggestionsOff = $derived(controlsOff || !rows.length);

    function isCurrent(ref: ChatRef) {
        const current = currentChatRef();
        return current !== null && chatStatusKey(current) === chatStatusKey(ref);
    }

    async function read() {
        const session = opening;
        const ref = chatRef;
        const readingRefresh = refresh;
        busy = "read";
        failure = null;
        let records: Map<string, MemoryThread> | undefined;
        try {
            for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
                const result = await readMemoryQuietThreads(ref);
                if (session !== opening || !isCurrent(ref) || chatStatusKey(ref) !== chatStatusKey(chatRef)) return;
                if (result.outcome === "ok") {
                    rebuild = result.value.rebuild;
                    const byId = new Map(result.value.threads.map((thread) => [thread.id, thread]));
                    if (quiet.every(({ id }) => byId.has(id))) {
                        revision = result.value.revision;
                        records = byId;
                        return;
                    }
                } else if (result.outcome !== "superseded") {
                    failure = result;
                    return;
                }
                if (!quiet.length || !isCurrent(ref)) return;
            }
            failure = { outcome: "superseded" };
        } finally {
            if (session === opening) {
                checked = new Map(quiet.map(({ id }) => [id, records?.get(id)]));
                checkedRefresh = readingRefresh;
            }
            busy = null;
        }
    }

    $effect(() => {
        if (open && !busy && needsRead) untrack(read);
    });

    type ThreadEdit = Pick<Extract<StructuredMemoryEdit, { kind: "thread" }>, "state" | "reminder">;

    function setState(id: string, state: "done" | "cancelled" | "paused") {
        return edit(id, from ? { state, reminder: { from } } : { state });
    }

    async function edit(id: string, change: ThreadEdit) {
        if (!open || controlsOff || !quiet.some((thread) => thread.id === id)) return;
        const ref = chatRef;
        const session = opening;
        panel?.focus();
        busy = "edit";
        const result = await editStructuredMemory(ref, revision, { kind: "thread", threadId: id, ...change });
        busy = null;
        if (result.outcome === "ok" && result.value.kind === "threads") {
            noteMemoryThreadEdit(ref, result.value.data);
            if (session === opening) {
                revision = result.value.revision;
                // If a later reply lists this thread again, read its state at that point.
                const remaining = new Map(checked);
                remaining.delete(id);
                checked = remaining;
            }
        } else {
            if (result.outcome === "failed" || (result.outcome === "refused" && result.reason !== "epoch")) {
                alertError(memoryReadFailureText(result));
            }
            if (session === opening && isCurrent(ref)) checked = null;
        }
    }

    function openPanel(review: boolean) {
        if (review && suggestionsOff) return;
        close(false);
        requestMemoryPanelTarget(chatRef, { tab: "threads", view: "quiet", ...(review && { review: true }) });
        hypaV3ModalOpen.set(true);
    }

    function position() {
        if (!trigger) return false;
        const rect = trigger.getBoundingClientRect();
        const viewWidth = document.documentElement.clientWidth || window.innerWidth;
        const viewHeight = window.innerHeight;
        if (rect.bottom <= 0 || rect.top >= viewHeight || viewHeight - 2 * EDGE < 120) {
            close(false);
            return false;
        }
        const width = Math.min(PANEL_WIDTH, viewWidth - 2 * EDGE);
        const right = Math.min(Math.max(EDGE, viewWidth - rect.right), viewWidth - EDGE - width);
        const above = rect.top - 2 * EDGE;
        const below = viewHeight - rect.bottom - 2 * EDGE;
        const useAbove = above >= 120;
        const useBelow = !useAbove && below >= 120;
        place = {
            right: Math.max(EDGE, right),
            top: useBelow ? `${rect.bottom + EDGE}px` : "auto",
            bottom: useAbove ? `${viewHeight - rect.top + EDGE}px` : useBelow ? "auto" : `${EDGE}px`,
            maxHeight: useAbove ? above : useBelow ? below : viewHeight - 2 * EDGE,
            width,
        };
        return true;
    }

    async function show() {
        if (!position()) return;
        open = true;
        await tick();
        if (open && !doingAlert()) panel?.focus();
    }

    function close(restoreFocus: boolean) {
        open = false;
        opening++;
        checked = null;
        failure = null;
        rebuild = null;
        if (restoreFocus) trigger?.focus();
    }

    let seenChatKey: string | null = null;
    $effect(() => {
        const key = chatStatusKey(chatRef);
        const current = currentChatRef();
        if (detached || (seenChatKey !== null && seenChatKey !== key) || !current || chatStatusKey(current) !== key) {
            untrack(() => close(false));
        }
        seenChatKey = key;
    });

    $effect(() => {
        void height;
        if (untrack(() => open)) position();
    });

    // Reports and write fences can remove or disable the focused control between presses.
    $effect.pre(() => {
        if (!panel) return;
        const visible = rows;
        const disabled = controlsOff;
        const reviewDisabled = suggestionsOff;
        const hasSource = from !== undefined;
        const active = document.activeElement;
        if (!active || !panel.contains(active)) return;
        const row = active.closest<HTMLElement>("[data-quiet-thread]");
        if (
            (row && (disabled || !visible.some(({ thread }) => thread.id === row.dataset.quietThread))) ||
            (!hasSource && active.matches(".thread-still-going")) ||
            (reviewDisabled && active.matches(".thread-suggestions"))
        ) {
            panel.focus();
        }
    });

    function onPointerDown(event: PointerEvent) {
        const target = event.target as Node | null;
        if (!open || !target || trigger?.contains(target) || panel?.contains(target) || doingAlert()) return;
        close(false);
    }

    function onKeyDown(event: KeyboardEvent) {
        if (!open || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
        if (doingAlert() || get(terminalNotice) !== null || topBindingLayer() !== null) return;
        event.stopPropagation();
        event.preventDefault();
        close(true);
    }

    function onFocusOut(event: FocusEvent) {
        if (!open || doingAlert()) return;
        const next = event.relatedTarget as Node | null;
        if (next === null) {
            const session = opening;
            setTimeout(() => {
                const active = document.activeElement;
                if (
                    session === opening &&
                    !doingAlert() &&
                    (!document.hasFocus() || (!panel?.contains(active) && !trigger?.contains(active)))
                ) {
                    close(false);
                }
            }, 0);
        } else if (!panel?.contains(next) && !trigger?.contains(next)) {
            close(false);
        }
    }
</script>

<svelte:window
    onresize={() => {
        if (open) position();
    }}
/>
<svelte:document
    onpointerdowncapture={onPointerDown}
    onkeydowncapture={onKeyDown}
    onscrollcapture={() => {
        if (open) position();
    }}
/>

{#snippet action(label: string, press: () => void, className?: string)}
    <Button size="sm" styled="outlined" {className} disabled={controlsOff} onclick={press}>{label}</Button>
{/snippet}

{#if quiet.length || open}
    <button
        type="button"
        bind:this={trigger}
        class="memory-thread-reminder-chip mb-1 ml-4 flex shrink-0 items-center gap-1 rounded-sm px-1 text-xs leading-5 text-textcolor2 tabular-nums last:mr-2 hover:underline"
        aria-label={text.reminder.count(quiet.length)}
        title={text.reminder.count(quiet.length)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onfocusout={onFocusOut}
        onclick={() => (open ? close(false) : show())}
    >
        <BellIcon size={13} aria-hidden="true" />
        {quiet.length}
    </button>
{/if}

{#if open}
    <Portal>
        <div
            bind:this={panel}
            id={panelId}
            role="dialog"
            aria-labelledby="{panelId}-title"
            tabindex="-1"
            class="fixed z-30 flex flex-col gap-3 overflow-y-auto rounded-md border border-darkborderc bg-darkbg p-4 text-sm text-textcolor shadow-lg outline-hidden"
            style:right="{place.right}px"
            style:top={place.top}
            style:bottom={place.bottom}
            style:width="{place.width}px"
            style:max-height="{place.maxHeight}px"
            onfocusout={onFocusOut}
            {@attach keepClear}
        >
            <h2 id="{panelId}-title" class="text-base font-semibold">{text.reminder.title}</h2>
            {#if rebuild}
                <p role="status" class="text-xs text-textcolor2">
                    {language.structuredMemory.rebuild.readOnly[rebuild.mode]}
                </p>
            {/if}
            {#if loading}
                <p role="status">{language.structuredMemory.panel.loading}</p>
            {:else if failureText !== null}
                <p role="status">{failureText}</p>
            {:else if rows.length}
                <ul class="flex flex-col divide-y divide-darkborderc">
                    {#each rows as { thread, turns } (thread.id)}
                        <li class="flex flex-col gap-1 py-2" data-quiet-thread={thread.id}>
                            <span class="break-words font-semibold">{thread.title}</span>
                            <span class="text-xs text-textcolor2"
                                >{text.states[thread.state]} · {text.quietFor(turns)}</span
                            >
                            <div class="flex flex-wrap gap-1">
                                {@render action(text.done, () => setState(thread.id, "done"))}
                                {@render action(text.cancel, () => setState(thread.id, "cancelled"))}
                                {@render action(text.states.paused, () => setState(thread.id, "paused"))}
                                {#if from}
                                    {@render action(
                                        text.still,
                                        () => from && edit(thread.id, { reminder: { from } }),
                                        "thread-still-going",
                                    )}
                                {/if}
                                {@render action(text.never, () => edit(thread.id, { reminder: "never" }))}
                            </div>
                        </li>
                    {/each}
                </ul>
            {:else}
                <p role="status">{text.reminder.empty}</p>
            {/if}
            {#if unlisted > 0}
                <p class="text-xs text-textcolor2">{text.reminder.unlisted(unlisted)}</p>
            {/if}
            <div class="flex flex-wrap gap-2">
                <Button
                    size="sm"
                    className="thread-suggestions"
                    disabled={suggestionsOff}
                    onclick={() => openPanel(true)}>{text.reminder.suggestions}</Button
                >
                <Button size="sm" styled="outlined" onclick={() => openPanel(false)}>{text.reminder.openPanel}</Button>
            </div>
        </div>
    </Portal>
{/if}
