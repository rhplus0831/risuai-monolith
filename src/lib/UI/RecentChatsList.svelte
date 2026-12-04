<script lang="ts">
    import { language } from "src/lang";
    import { openPinnedChat } from "src/ts/globalApi.svelte";
    import { matchesAny, prepareQuery } from "src/ts/util/koreanSearch";
    import LazyCharImage from "./GUI/LazyCharImage.svelte";
    import ChatStatusBadge from "../SideBars/ChatStatusBadge.svelte";
    import { chatStatusLabel, type ChatStatus, type MemoryCount } from "../SideBars/chatStatus";
    import type { MemoryHealthState } from "../../../shared/structuredMemory.ts";
    import { HOME_RECENT_CHATS_COLLAPSED_LIMIT, type RecentChatItem } from "./recentChatsProjection";

    let {
        items,
        statuses,
        memoryCounts,
        healthStates,
        onAfterOpen,
        showSearch = false,
        searchQuery,
        collapsedLimit = HOME_RECENT_CHATS_COLLAPSED_LIMIT,
        unnamedFallback = language.recentChats.unnamed,
    }: {
        items: readonly RecentChatItem[];
        statuses?: ReadonlyMap<string, ChatStatus>;
        memoryCounts?: ReadonlyMap<string, MemoryCount | null>;
        healthStates?: ReadonlyMap<string, MemoryHealthState>;
        onAfterOpen?: () => void;
        showSearch?: boolean;
        searchQuery?: string;
        collapsedLimit?: number;
        unnamedFallback?: string;
    } = $props();
    let internalSearch = $state("");
    let expanded = $state(false);
    const query = $derived(prepareQuery(searchQuery ?? internalSearch));
    const filtered = $derived(
        query
            ? items.filter((item) => matchesAny([item.chatName, item.characterName, item.preview ?? ""], query))
            : items,
    );
    const visible = $derived(expanded ? filtered : filtered.slice(0, collapsedLimit));

    async function open(item: RecentChatItem) {
        await openPinnedChat({ chaId: item.chaId, chatId: item.chatId });
        onAfterOpen?.();
    }
</script>

{#if showSearch && searchQuery === undefined}
    <input
        type="search"
        data-recent-chats-search
        aria-label={language.recentChats.search}
        placeholder={language.recentChats.search}
        bind:value={internalSearch}
        class="mb-3 w-full rounded-lg border border-darkborderc bg-darkbg p-2 text-textcolor"
    />
{/if}
<div class="grid grid-cols-1 gap-3 md:grid-cols-2">
    {#each visible as item (JSON.stringify([item.chaId, item.chatId]))}
        {@const key = `${item.chaId}\u0000${item.chatId}`}
        {@const status = statuses?.get(key)}
        {@const count = status === "memory" ? (memoryCounts?.get(key) ?? null) : null}
        {@const health = status === "health" ? (healthStates?.get(key) ?? null) : null}
        {@const name = item.chatName.trim() || unnamedFallback}
        {@const statusLabel = status ? chatStatusLabel(status, name, count, health) : ""}
        <button
            type="button"
            data-recent-chat={item.chatId}
            class="flex min-w-0 items-center gap-3 rounded-xl border border-darkborderc bg-darkbg p-3 text-left text-textcolor hover:bg-selected focus-visible:ring-2 focus-visible:ring-green-500"
            aria-label={`${language.openPinnedChat(name, item.characterName)}${status ? ` · ${statusLabel}` : ""}`}
            onclick={() => open(item)}
        >
            <span class="relative h-11 w-11 shrink-0">
                <LazyCharImage path={item.characterImage} type="plain" thumb={256} class="h-full w-full">
                    {#snippet children(image)}
                        {#await image}
                            <span class="block h-full w-full rounded-lg bg-selected animate-pulse"></span>
                        {:then src}
                            <img
                                src={src || "/none.webp"}
                                alt=""
                                class="h-full w-full rounded-lg object-cover object-top"
                            />
                        {/await}
                    {/snippet}
                </LazyCharImage>
                {#if status}<ChatStatusBadge {status} label={statusLabel} {count} {health} />{/if}
            </span>
            <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-semibold">{name}</span>
                <span class="block truncate text-xs text-textcolor2">{item.characterName} · {item.agoText}</span>
                {#if item.preview}<span class="mt-1 block truncate text-sm text-textcolor2">{item.preview}</span>{/if}
            </span>
        </button>
    {:else}
        <p class="text-sm text-textcolor2">{query ? language.recentChats.noResults : language.recentChats.empty}</p>
    {/each}
</div>
{#if filtered.length > collapsedLimit}
    <button
        type="button"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
        class="mt-3 rounded-md px-2 py-1 text-sm text-textcolor2 hover:bg-selected hover:text-textcolor"
    >
        {expanded ? language.recentChats.showFewer : language.recentChats.showAll}
    </button>
{/if}
