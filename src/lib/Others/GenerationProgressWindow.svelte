<script lang="ts">
    import { onMount } from "svelte";
    import { ChevronDownIcon, ChevronUpIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { openPinnedChat } from "src/ts/globalApi.svelte";
    import { freeSpace, keepClear } from "src/ts/gui/keepClear.svelte";
    import { connectedClients } from "src/ts/network/handoff";
    import { generationClientId } from "src/ts/network/generationJobs";
    import {
        generationAverageTokensPerSecond,
        generationElapsedMs,
        generationSamples,
        generationServerNow,
        generationTokensPerSecond,
        runningGenerations,
    } from "src/ts/process/generationProgress.svelte";
    import { findCharacter } from "src/ts/storage/characterStore.svelte";
    import { chatEntry, currentChatRef } from "src/ts/storage/chatStore.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { DynamicGUI, gridOpenStore, settingsOpen, sideBarStore } from "src/ts/stores.svelte";
    import {
        activeStoredTranslations,
        cancelStoredTranslation,
        type ActiveStoredTranslation,
    } from "src/ts/translator/storedTranslation.svelte";
    import {
        runningRenderedTranslations,
        type RenderedTranslationEntry,
    } from "src/ts/translator/translationBusy.svelte";
    import { resolveProgressIndicatorPosition } from "../../../shared/database.ts";
    import type { GenerationProgressEntry } from "../../../shared/events.ts";

    /**
     * Shows while `generationProgressWindow` is on and at least one non-preview generation job or
     * active message translation (stored or rendered) is in progress.
     * Rows put the selected chat first, then sort by start time ascending. Generation rows show
     * locally known character and chat names (or generic labels), stage, elapsed time, and any
     * retry, other-device name, output token count, and speed; there is no Stop button for
     * generations here. Translation rows show character and chat names, state (`waiting`/`running`),
     * part count, elapsed time, retries, and a Cancel button for stored translations. Clicking a row
     * opens its chat through `openPinnedChat`.
     *
     * Placement follows `settings.ui.progressIndicatorPosition`. At the lower right, the default, the
     * window stands in `freeSpace`, above the message box and the memory progress pill. In the other
     * places `memoryProgressShown` stacks it next to that pill so the two never overlap.
     * Collapsed state lives only in component memory and starts collapsed below 768 px at mount.
     */
    type ProgressItem =
        | {
              kind: "generation";
              key: string;
              characterId: string;
              chatId: string;
              sortTime: number;
              entry: GenerationProgressEntry;
          }
        | {
              kind: "storedTranslation";
              key: string;
              characterId: string;
              chatId: string;
              sortTime: number;
              entry: ActiveStoredTranslation;
          }
        | {
              kind: "renderedTranslation";
              key: string;
              characterId: string | null;
              chatId: string | null;
              sortTime: number;
              entry: RenderedTranslationEntry;
          };

    let { memoryProgressShown = false }: { memoryProgressShown?: boolean } = $props();
    let collapsed = $state(false);
    let aside = $state<HTMLElement | null>(null);
    let now = $state(Date.now());
    const clientId = generationClientId();

    onMount(() => {
        collapsed = window.innerWidth < 768;
    });

    const listed = $derived.by((): ProgressItem[] => {
        const selected = currentChatRef();
        const serverOffset = generationServerNow(0);
        const isSelected = (item: ProgressItem) =>
            item.characterId !== null &&
            item.chatId !== null &&
            item.characterId === selected?.chaId &&
            item.chatId === selected?.chatId;
        const items: ProgressItem[] = [];
        for (const entry of runningGenerations()) {
            if (entry.kind === "preview" || entry.kind === "previewPrompt") continue;
            items.push({
                kind: "generation",
                key: `gen:${entry.jobId}`,
                characterId: entry.characterId,
                chatId: entry.chatId,
                sortTime: entry.startedAt - serverOffset,
                entry,
            });
        }
        for (const entry of activeStoredTranslations()) {
            items.push({
                kind: "storedTranslation",
                key: `stored-tr:${entry.key}`,
                characterId: entry.characterId,
                chatId: entry.chatId,
                sortTime: entry.startedAt,
                entry,
            });
        }
        for (const entry of runningRenderedTranslations()) {
            items.push({
                kind: "renderedTranslation",
                key: `rendered-tr:${entry.id}`,
                characterId: entry.characterId,
                chatId: entry.chatId,
                sortTime: entry.startedAt,
                entry,
            });
        }
        return items.sort((a, b) => Number(isSelected(b)) - Number(isSelected(a)) || a.sortTime - b.sortTime);
    });
    const shown = $derived(settings.ui.generationProgressWindow && listed.length > 0);
    const serverNow = $derived(generationServerNow(now));
    const position = $derived(resolveProgressIndicatorPosition(settings.ui.progressIndicatorPosition));
    const isBottom = $derived(position !== "top-right");
    const isBottomRight = $derived(position === "bottom-right");
    const space = freeSpace(() => (isBottomRight ? aside : null));
    const positionClass = $derived(
        position === "top-right"
            ? memoryProgressShown
                ? "right-4 top-[4.5rem]"
                : "right-4 top-4"
            : position === "bottom-left"
              ? `left-4 ${memoryProgressShown ? "bottom-[8.5rem]" : "bottom-20"}`
              : "right-4",
    );
    const listMaxHeightClass = $derived(
        position === "top-right"
            ? "max-h-[min(24rem,calc(100dvh-8rem))]"
            : position === "bottom-left"
              ? memoryProgressShown
                  ? "max-h-[min(24rem,calc(100dvh-12rem))]"
                  : "max-h-[min(24rem,calc(100dvh-8.5rem))]"
              : "",
    );

    $effect(() => {
        if (!shown) return;
        now = Date.now();
        const timer = setInterval(() => (now = Date.now()), 1000);
        return () => clearInterval(timer);
    });

    function revealChat() {
        settingsOpen.set(false);
        gridOpenStore.set(false);
        if ($DynamicGUI) sideBarStore.set(false);
    }

    function formatElapsed(ms: number): string {
        const seconds = Math.max(0, Math.floor(ms / 1000));
        const minutes = Math.floor(seconds / 60);
        const tail = String(seconds % 60).padStart(2, "0");
        return minutes < 60
            ? `${minutes}:${tail}`
            : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${tail}`;
    }

    function pillDetail(item: ProgressItem): string {
        if (item.kind === "generation") {
            return formatElapsed(generationElapsedMs(item.entry, serverNow));
        }
        if (item.kind === "storedTranslation" && item.entry.kind === "waiting") {
            return language.translationStatus.waiting;
        }
        return formatElapsed(now - item.entry.startedAt);
    }
</script>

{#if shown}
    <aside
        bind:this={aside}
        aria-label={language.generationProgress.windowLabel}
        data-progress-position={position}
        class="fixed z-40 max-w-[calc(100vw-2rem)] border border-darkborderc bg-darkbg text-textcolor shadow-lg {positionClass} {collapsed
            ? 'rounded-full'
            : 'rounded-lg'}"
        style:bottom={isBottomRight ? `calc(${space.bottom}px + 0.75rem)` : null}
        {@attach position !== "bottom-left" && keepClear}
    >
        {#if collapsed}
            <button
                type="button"
                class="flex items-center gap-2 rounded-full px-3 py-2 text-sm hover:bg-darkbutton"
                aria-label={language.generationProgress.expand}
                aria-expanded="false"
                onclick={() => (collapsed = false)}
            >
                <span>{language.generationProgress.jobs.replace("{count}", () => String(listed.length))}</span>
                <span class="tabular-nums text-textcolor2">{pillDetail(listed[0])}</span>
                {#if isBottom}
                    <ChevronUpIcon size={16} />
                {:else}
                    <ChevronDownIcon size={16} />
                {/if}
            </button>
        {:else}
            <div class="w-72 max-w-full">
                <div class="flex items-center justify-between gap-2 border-b border-darkborderc px-3 py-2">
                    <span class="text-sm"
                        >{language.generationProgress.jobs.replace("{count}", () => String(listed.length))}</span
                    >
                    <button
                        type="button"
                        class="rounded p-1 text-textcolor2 hover:bg-darkbutton hover:text-textcolor"
                        aria-label={language.generationProgress.collapse}
                        aria-expanded="true"
                        onclick={() => (collapsed = true)}
                    >
                        {#if isBottom}
                            <ChevronDownIcon size={16} />
                        {:else}
                            <ChevronUpIcon size={16} />
                        {/if}
                    </button>
                </div>
                <div
                    class="{listMaxHeightClass} overflow-y-auto"
                    style:max-height={isBottomRight ? `min(24rem, ${space.height}px - 4.25rem)` : null}
                >
                    {#each listed as item (item.key)}
                        {#if item.kind === "generation"}
                            {@const entry = item.entry}
                            {@const ref = { chaId: entry.characterId, chatId: entry.chatId }}
                            {@const speed = generationTokensPerSecond(generationSamples(entry.jobId))}
                            {@const averageSpeed = generationAverageTokensPerSecond(entry.output)}
                            <button
                                type="button"
                                data-progress-kind="generation"
                                class="flex w-full flex-col gap-1 border-b border-darkborderc px-3 py-2 text-left last:border-b-0 hover:bg-darkbutton"
                                onclick={() => openPinnedChat(ref, revealChat)}
                            >
                                <span class="w-full truncate text-sm"
                                    >{findCharacter(entry.characterId)?.name ||
                                        language.generationProgress.character}</span
                                >
                                <span class="w-full truncate text-xs text-textcolor2"
                                    >{chatEntry(ref)?.name || language.generationProgress.chat}</span
                                >
                                <span
                                    class="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-textcolor2"
                                >
                                    {#if entry.stage}
                                        <span>{language.serverJob.stopOther.stages[entry.stage]}</span>
                                    {/if}
                                    <span class="tabular-nums"
                                        >{formatElapsed(generationElapsedMs(entry, serverNow))}</span
                                    >
                                    {#if entry.retry !== undefined}
                                        <span
                                            >{language.serverJob.retried.replace("{count}", () =>
                                                String(entry.retry),
                                            )}</span
                                        >
                                    {/if}
                                </span>
                                {#if entry.clientId !== clientId}
                                    <span class="w-full truncate text-xs text-textcolor2"
                                        >{$connectedClients.find((client) => client.clientId === entry.clientId)
                                            ?.name || language.generationProgress.anotherDevice}</span
                                    >
                                {/if}
                                {#if entry.output}
                                    <span class="flex flex-wrap gap-x-2 text-xs tabular-nums text-textcolor2">
                                        <span
                                            >{language.generationProgress.tokens.replace("{tokens}", () =>
                                                String(entry.output.tokens),
                                            )}</span
                                        >
                                        {#if speed !== null}
                                            <span>{speed.toFixed(1)} {language.generationProgress.tokensPerSecond}</span
                                            >
                                        {/if}
                                        {#if averageSpeed !== null}
                                            <span
                                                >{language.generationProgress.averageTokensPerSecond.replace(
                                                    "{speed}",
                                                    () => averageSpeed.toFixed(1),
                                                )}</span
                                            >
                                        {/if}
                                    </span>
                                {/if}
                            </button>
                        {:else if item.kind === "storedTranslation"}
                            {@const entry = item.entry}
                            {@const ref = { chaId: entry.characterId, chatId: entry.chatId }}
                            <div
                                data-progress-kind="translation"
                                data-translation-status={entry.kind}
                                class="flex items-start border-b border-darkborderc last:border-b-0"
                            >
                                <button
                                    type="button"
                                    class="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2 text-left hover:bg-darkbutton"
                                    onclick={() => openPinnedChat(ref, revealChat)}
                                >
                                    <span class="w-full truncate text-sm"
                                        >{findCharacter(entry.characterId)?.name ||
                                            language.generationProgress.character}</span
                                    >
                                    <span class="w-full truncate text-xs text-textcolor2"
                                        >{chatEntry(ref)?.name || language.generationProgress.chat}</span
                                    >
                                    <span
                                        class="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-textcolor2"
                                    >
                                        <span
                                            >{entry.kind === "waiting"
                                                ? language.translationStatus.waiting
                                                : language.translationStatus.running}</span
                                        >
                                        {#if entry.kind === "running"}
                                            {#if entry.part}
                                                <span class="tabular-nums" data-translation-part
                                                    >{entry.part.index}/{entry.part.total}</span
                                                >
                                            {/if}
                                            <span class="tabular-nums" data-translation-elapsed
                                                >{formatElapsed(now - entry.startedAt)}</span
                                            >
                                            {#if entry.retry}
                                                <span data-translation-retry
                                                    >{language.serverJob.retried.replace("{count}", () =>
                                                        String(entry.retry),
                                                    )}</span
                                                >
                                            {/if}
                                        {/if}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    class="mr-2 mt-2 shrink-0 rounded border border-darkborderc px-2 py-1 text-xs text-textcolor2 hover:bg-darkbutton hover:text-textcolor"
                                    aria-label={language.cancel}
                                    data-translation-cancel
                                    onclick={() => void cancelStoredTranslation(ref, entry.messageId)}
                                >
                                    {language.cancel}
                                </button>
                            </div>
                        {:else}
                            {@const entry = item.entry}
                            {@const ref =
                                entry.characterId && entry.chatId
                                    ? { chaId: entry.characterId, chatId: entry.chatId }
                                    : null}
                            {#if ref}
                                <button
                                    type="button"
                                    data-progress-kind="translation"
                                    data-translation-status="running"
                                    class="flex w-full flex-col gap-1 border-b border-darkborderc px-3 py-2 text-left last:border-b-0 hover:bg-darkbutton"
                                    onclick={() => openPinnedChat(ref, revealChat)}
                                >
                                    <span class="w-full truncate text-sm"
                                        >{findCharacter(ref.chaId)?.name || language.generationProgress.character}</span
                                    >
                                    <span class="w-full truncate text-xs text-textcolor2"
                                        >{chatEntry(ref)?.name || language.generationProgress.chat}</span
                                    >
                                    <span
                                        class="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-textcolor2"
                                    >
                                        <span>{language.translationStatus.running}</span>
                                        <span class="tabular-nums" data-translation-elapsed
                                            >{formatElapsed(now - entry.startedAt)}</span
                                        >
                                    </span>
                                </button>
                            {:else}
                                <div
                                    data-progress-kind="translation"
                                    data-translation-status="running"
                                    class="flex w-full flex-col gap-1 border-b border-darkborderc px-3 py-2 text-left last:border-b-0"
                                >
                                    <span class="w-full truncate text-sm">{language.generationProgress.character}</span>
                                    <span class="w-full truncate text-xs text-textcolor2"
                                        >{language.generationProgress.chat}</span
                                    >
                                    <span
                                        class="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-textcolor2"
                                    >
                                        <span>{language.translationStatus.running}</span>
                                        <span class="tabular-nums" data-translation-elapsed
                                            >{formatElapsed(now - entry.startedAt)}</span
                                        >
                                    </span>
                                </div>
                            {/if}
                        {/if}
                    {/each}
                </div>
            </div>
        {/if}
    </aside>
{/if}
