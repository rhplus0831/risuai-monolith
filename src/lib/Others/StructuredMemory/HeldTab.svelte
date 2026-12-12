<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { alertConfirm, alertError } from "src/ts/alert";
    import {
        actStructuredMemoryHeld,
        readStructuredMemoryContents,
        type MemoryPanelTabProps,
    } from "src/ts/process/structuredMemory.svelte";
    import {
        compareHeldCandidatePriority,
        type MemoryHeldCandidate,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryHeldAction,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { memoryReadFailureText } from "./memoryText";

    let {
        chatRef,
        readOnly,
        refresh,
        open,
        onContents,
        beginContentsRead,
    }: MemoryPanelTabProps & {
        beginContentsRead?: (ref: MemoryPanelTabProps["chatRef"]) => (value: StructuredMemoryContentsAnswer) => void;
    } = $props();
    const text = language.structuredMemory.held;
    const panelText = language.structuredMemory.panel;
    const types = language.structuredMemory.pages.types;
    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let failure = $state<string | null>(null);
    let sending = $state(false);
    let contentsController: AbortController | undefined;
    let mounted = true;

    const ordered = $derived([...(contents?.heldCandidates ?? [])].sort(compareHeldCandidatePriority));
    const active = $derived(ordered.filter(({ dismissed }) => !dismissed));
    const dismissed = $derived(ordered.filter((entry) => entry.dismissed));
    const eventIds = $derived(new Set(contents?.events.map(({ id }) => id)));
    const controlsOff = $derived(readOnly || sending || (contents?.adoption.adoptable ?? 0) > 0);

    onDestroy(() => {
        mounted = false;
        contentsController?.abort();
    });

    const sameChat = (ref: MemoryPanelTabProps["chatRef"]) =>
        ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    async function readContents() {
        const ref = chatRef;
        if (!mounted) return;
        contentsController?.abort();
        const controller = new AbortController();
        contentsController = controller;
        const publish = beginContentsRead?.(ref);
        const result = await readStructuredMemoryContents(ref, controller.signal);
        if (!mounted || controller.signal.aborted || !sameChat(ref)) return;
        if (result.outcome === "ok") {
            contents = result.value;
            failure = null;
            if (publish) publish(result.value);
            else onContents?.(result.value, ref);
        } else {
            failure = memoryReadFailureText(result);
        }
    }

    $effect(() => {
        refresh;
        chatRef.chaId;
        chatRef.chatId;
        untrack(() => {
            if (!sending) void readContents();
        });
    });

    async function act(body: StructuredMemoryHeldAction, question?: string) {
        const before = contents;
        const ref = chatRef;
        if (controlsOff || !before) return;
        if (question && !(await alertConfirm(question))) return;
        if (!mounted || !sameChat(ref) || controlsOff || before !== contents) return;

        const atRefresh = refresh;
        sending = true;
        contentsController?.abort();
        try {
            const result = await actStructuredMemoryHeld(ref, before.revision, body);
            if (!mounted || !sameChat(ref)) return;
            if (result.outcome !== "ok") {
                alertError(memoryReadFailureText(result));
            } else {
                const { revision, heldCandidates, page } = result.value;
                contents = { ...before, revision, heldCandidates };
                onContents?.(contents, ref);
                if (page) {
                    open({ tab: "pages", id: page.id });
                    return;
                }
                // Other actions change only held candidates. Honor a refresh skipped during the write.
                if (refresh === atRefresh) return;
            }
            await readContents();
        } finally {
            sending = false;
        }
    }
</script>

{#snippet candidate(entry: MemoryHeldCandidate)}
    {@const eventId = entry.lastEventId}
    <article class="min-w-0 rounded-md border border-darkborderc p-3" data-memory-held-candidate={entry.id}>
        <div class="flex flex-wrap items-baseline gap-x-2">
            <h3 class="font-semibold wrap-break-word text-textcolor">{entry.title}</h3>
            <span class="text-xs text-textcolor2">{types[entry.type]}</span>
        </div>
        {#if entry.aliases.length}
            <p class="mt-1 wrap-break-word text-textcolor2">{text.aliases(entry.aliases.join(", "))}</p>
        {/if}
        <div class="mt-2 flex flex-wrap gap-x-3 text-xs text-textcolor2">
            <span>{text.mentions(entry.mentions)}</span>
            <span
                >{text.confidence(Math.round(entry.bestConfidence * 100), Math.round(entry.lastConfidence * 100))}</span
            >
        </div>
        {#if entry.reason}
            <p class="mt-2 wrap-break-word whitespace-pre-wrap text-textcolor">{entry.reason}</p>
        {/if}
        <div class="mt-3 flex flex-wrap items-center gap-2">
            {#if entry.dismissed}
                <Button size="sm" disabled={controlsOff} onclick={() => act({ action: "restore", id: entry.id })}>
                    {text.restore}
                </Button>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={controlsOff}
                    onclick={() => act({ action: "remove", id: entry.id }, text.removeConfirm(entry.title))}
                >
                    {text.remove}
                </Button>
            {:else}
                <Button size="sm" disabled={controlsOff} onclick={() => act({ action: "promote", id: entry.id })}>
                    {text.promote}
                </Button>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={controlsOff}
                    onclick={() => act({ action: "dismiss", id: entry.id })}
                >
                    {text.dismiss}
                </Button>
            {/if}
            {#if eventId && eventIds.has(eventId)}
                <MemoryLinkButton label={text.event} onclick={() => open({ tab: "timeline", id: eventId })} />
            {/if}
        </div>
    </article>
{/snippet}

<div class="flex min-w-0 flex-col gap-2 text-sm" data-memory-held>
    {#if failure !== null}
        <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
    {:else if !contents}
        <p class="text-textcolor2">{panelText.loading}</p>
    {:else}
        {#each active as entry (entry.id)}
            {@render candidate(entry)}
        {:else}
            <p class="text-textcolor2">{text.empty}</p>
        {/each}
        {#if dismissed.length}
            <details class="mt-2 rounded-md border border-darkborderc p-3">
                <summary class="cursor-pointer font-semibold text-textcolor">{text.dismissed(dismissed.length)}</summary
                >
                <div class="mt-3 flex flex-col items-start gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={controlsOff}
                        onclick={() => act({ action: "clearDismissed" }, text.clearConfirm)}
                    >
                        {text.clearDismissed}
                    </Button>
                    <div class="grid w-full gap-2">
                        {#each dismissed as entry (entry.id)}
                            {@render candidate(entry)}
                        {/each}
                    </div>
                </div>
            </details>
        {/if}
    {/if}
</div>
