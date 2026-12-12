<script lang="ts">
    import { characterList, selectedCharacter } from "src/ts/storage/characterStore.svelte";
    import { changeChar, removeChar, restoreChar } from "../../ts/characters";
    import BarIcon from "../SideBars/BarIcon.svelte";
    import { ArrowLeft, User, Users, SquareMousePointer, TextSearchIcon, TrashIcon, Undo2Icon } from "@lucide/svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { language } from "src/lang";
    import { parseMultilangString } from "src/ts/util";
    import { matchesAny, prepareQuery } from "src/ts/util/koreanSearch";
    import MobileCharacters from "../Mobile/MobileCharacters.svelte";
    import LazyCharImage from "../UI/GUI/LazyCharImage.svelte";
    import { openMessageSearch } from "src/ts/messageSearch.svelte";
    import { onMount } from "svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { chatSummaryList } from "src/ts/storage/chatStore.svelte";
    import {
        CHARACTER_SORT_MODES,
        readCharacterSortMode,
        writeCharacterSortMode,
        countCatalogCharacters,
        sortAndFilterCharacters,
        type CharacterSortMode,
    } from "./characterCatalog";
    import CharacterActions from "./CharacterActions.svelte";
    import CharacterContextMenu from "./CharacterContextMenu.svelte";
    import CharacterVersionMergeDialog from "./CharacterVersionMergeDialog.svelte";
    import RecentChatsList from "../UI/RecentChatsList.svelte";
    import { collectRecentChats } from "../UI/recentChatsProjection";
    import {
        chatStatusKey,
        generatingBadgeKeys,
        memoryHealthStates,
        recoveryChatKeys,
        unseenChatKeys,
    } from "src/ts/process/chatStatus.svelte";
    import { summarizingChats } from "src/ts/process/memoryTasks.svelte";
    import { refusedItems } from "src/ts/storage/resourceSync.svelte";
    import { refusedChatKeys, resolveChatStatus, type ChatStatus } from "../SideBars/chatStatus";

    /**
     * The character catalog: the simple (mobile) list, the grid, the list, and the trash, searched by name. Trashed
     * characters show only in the trash view, which restores them (`restoreChar`) or deletes them for good; the list
     * view's delete is the soft one (`removeChar`, `trashTime`).
     */

    interface Props {
        endGrid?: any;
    }

    let { endGrid = () => {} }: Props = $props();
    let search = $state("");
    const query = $derived(prepareQuery(search));
    let selected = $state(3);

    let sortMode = $state(readCharacterSortMode());
    let favoritesOnly = $state(false);
    const favoriteIds = $derived(new Set(settings.ui.characterFavorites ?? []));
    const filter = $derived({ favoritesOnly, favoriteIds, query });
    const characters = $derived(
        sortAndFilterCharacters(characterList(), {
            sortMode,
            ...filter,
            order: settings.characterOrder,
        }),
    );
    const characterCount = $derived(
        selected === 2 || selected === 4 ? countCatalogCharacters(characterList(), filter) : characters.length,
    );
    // Archived groups remain restorable in Trash, outside the active catalog projection.
    const trashedCharacters = $derived(
        characterList().filter((c) => c.trashTime && (!query || matchesAny([c.name], query))),
    );
    let menu = $state<{ chaId: string; name: string; x: number; y: number; opener: HTMLElement | null } | null>(null);
    function openMenu(chaId: string, name: string, event: MouseEvent) {
        event.preventDefault();
        const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
        const opener = target?.querySelector<HTMLElement>("[data-character-menu-trigger]") ?? target;
        const bounds = opener?.getBoundingClientRect();
        menu = {
            chaId,
            name,
            x: event.detail === 0 && event.type === "click" ? (bounds?.left ?? 0) : event.clientX,
            y: event.detail === 0 && event.type === "click" ? (bounds?.bottom ?? 0) : event.clientY,
            opener,
        };
    }
    /** The source character of the open merge dialog (the menu's "Merge into another character"). */
    let mergeSourceId = $state<string | null>(null);
    function closeMenu(restoreFocus = false) {
        const opener = menu?.opener;
        menu = null;
        if (restoreFocus && opener?.isConnected) opener.focus();
    }
    let relativeTimeNow = $state(Date.now());
    const agoFormatter = new Intl.RelativeTimeFormat(navigator.languages, { style: "short" });
    const recentChats = $derived(
        selected === 4
            ? collectRecentChats(characterList(), chatSummaryList, {
                  query,
                  agoFormatter,
                  unknownText: language.unknownInteractionTime,
                  now: relativeTimeNow,
              })
            : [],
    );
    const summarizing = $derived(summarizingChats());
    const healthStates = $derived(memoryHealthStates());
    const statusSets = $derived({
        recovery: $recoveryChatKeys,
        refused: refusedChatKeys(refusedItems()),
        generating: generatingBadgeKeys(),
        memory: summarizing,
        unseen: $unseenChatKeys,
        health: healthStates,
    });
    const recentStatuses = $derived.by(() => {
        const statuses = new Map<string, ChatStatus>();
        if (selected !== 4) return statuses;
        for (const item of recentChats) {
            const status = resolveChatStatus(statusSets, chatStatusKey(item));
            if (status) statuses.set(chatStatusKey(item), status);
        }
        return statuses;
    });
    onMount(() => {
        const timer = window.setInterval(() => (relativeTimeNow = Date.now()), 60_000);
        return () => window.clearInterval(timer);
    });
</script>

<div class="h-full w-full flex justify-center">
    <div class="h-full p-6 bg-darkbg max-w-full w-2xl flex flex-col overflow-y-auto">
        <div class="mx-4 mb-6 flex flex-col">
            <div class="flex items-center gap-3 mb-2">
                <button
                    class="flex items-center justify-center p-2 rounded-lg hover:bg-selected transition-colors shrink-0"
                    onclick={() => endGrid()}
                    title="Back"
                >
                    <ArrowLeft size={20} />
                </button>
                <div class="flex-1">
                    <TextInput placeholder="Search" bind:value={search} size="lg" autocomplete="off" fullwidth={true} />
                </div>
                <button
                    class="flex items-center justify-center p-2 rounded-lg hover:bg-selected transition-colors shrink-0"
                    onclick={() => openMessageSearch({ kind: "all" })}
                    title={language.messageSearch.open}
                    aria-label={language.messageSearch.open}
                    data-message-search-open
                >
                    <TextSearchIcon size={20} />
                </button>
            </div>
            <div class="flex flex-wrap gap-2 mt-2">
                <Button
                    styled={selected === 3 ? "primary" : "outlined"}
                    size="sm"
                    onclick={() => {
                        selected = 3;
                    }}
                >
                    {language.simple}
                </Button>
                <Button
                    styled={selected === 0 ? "primary" : "outlined"}
                    size="sm"
                    onclick={() => {
                        selected = 0;
                    }}
                >
                    {language.grid}
                </Button>
                <Button
                    styled={selected === 1 ? "primary" : "outlined"}
                    size="sm"
                    onclick={() => {
                        selected = 1;
                    }}
                >
                    {language.list}
                </Button>
                <Button
                    styled={selected === 2 ? "primary" : "outlined"}
                    size="sm"
                    onclick={() => {
                        selected = 2;
                    }}
                >
                    {language.trash}
                </Button>
                <button
                    type="button"
                    data-catalog-tab="recent-chats"
                    class="rounded-md border border-darkborderc px-3 py-1 text-sm hover:bg-selected"
                    class:bg-selected={selected === 4}
                    aria-pressed={selected === 4}
                    onclick={() => (selected = 4)}>{language.recentChats.tab}</button
                >
                <div class="grow"></div>
                <span class="text-textcolor2 text-sm">
                    {characterCount}
                    {language.character}
                </span>
            </div>
            {#if selected !== 2 && selected !== 4}
                <div class="mt-3 flex flex-wrap items-center gap-2">
                    <select
                        data-character-sort
                        aria-label={language.characterCatalog.sort}
                        value={sortMode}
                        onchange={(event) =>
                            (sortMode = writeCharacterSortMode(event.currentTarget.value as CharacterSortMode))}
                        class="rounded-md border border-darkborderc bg-darkbg p-2 text-textcolor"
                    >
                        {#each CHARACTER_SORT_MODES as mode}<option value={mode}
                                >{language.characterCatalog[mode]}</option
                            >{/each}
                    </select>
                    <button
                        type="button"
                        data-character-favorites-filter
                        aria-pressed={favoritesOnly}
                        class="rounded-md border border-darkborderc p-2 text-sm text-textcolor hover:bg-selected"
                        class:bg-selected={favoritesOnly}
                        onclick={() => (favoritesOnly = !favoritesOnly)}
                    >
                        {language.characterCatalog.favoritesOnly}
                    </button>
                </div>
            {/if}
        </div>
        {#if selected === 0}
            <div class="w-full flex justify-center">
                <div class="flex flex-wrap gap-2 w-full justify-center">
                    {#each characters as char (char.chaId)}
                        <div
                            role="group"
                            aria-label={char.name}
                            class="flex flex-col items-center text-textcolor"
                            oncontextmenu={(event) => openMenu(char.chaId, char.name, event)}
                        >
                            {#if char.image}
                                <LazyCharImage path={char.image} type="css" thumb={256}>
                                    {#snippet children(image)}
                                        <BarIcon
                                            onClick={() => {
                                                changeChar(char.chaId);
                                            }}
                                            additionalStyle={image}
                                        ></BarIcon>
                                    {/snippet}
                                </LazyCharImage>
                            {:else}
                                <BarIcon
                                    onClick={() => {
                                        changeChar(char.chaId);
                                    }}
                                    additionalStyle={char.chaId === selectedCharacter()?.chaId
                                        ? "background:var(--risu-theme-selected)"
                                        : ""}
                                >
                                    {#if char.type === "group"}
                                        <Users />
                                    {:else}
                                        <User />
                                    {/if}
                                </BarIcon>
                            {/if}
                            <span class="max-w-28 truncate text-sm">{char.name}</span>
                            <CharacterActions
                                chaId={char.chaId}
                                name={char.name}
                                favorite={favoriteIds.has(char.chaId)}
                                onMenu={openMenu}
                            />
                        </div>
                    {/each}
                </div>
            </div>
        {:else if selected === 1}
            {#each characters as char (char.chaId)}
                <div
                    role="group"
                    aria-label={char.name}
                    class="flex p-2 border border-darkborderc rounded-md mb-2"
                    oncontextmenu={(event) => openMenu(char.chaId, char.name, event)}
                >
                    <LazyCharImage path={char.image} type="css" thumb={256} class="shrink-0">
                        {#snippet children(image)}
                            <BarIcon
                                onClick={() => {
                                    changeChar(char.chaId);
                                }}
                                additionalStyle={image}
                            ></BarIcon>
                        {/snippet}
                    </LazyCharImage>
                    <div class="flex-1 flex flex-col ml-2">
                        <h4 class="text-textcolor font-bold text-lg mb-1">{char.name || "Unnamed"}</h4>
                        <span class="text-textcolor2"
                            >{parseMultilangString(char.creatorNotes ?? "")["en"] ||
                                parseMultilangString(char.creatorNotes ?? "")["xx"] ||
                                "No description"}</span
                        >
                        <div class="flex gap-2 justify-end">
                            <CharacterActions
                                chaId={char.chaId}
                                name={char.name}
                                favorite={favoriteIds.has(char.chaId)}
                                onMenu={openMenu}
                            />
                            <button
                                class="hover:text-textcolor text-textcolor2"
                                onclick={() => {
                                    changeChar(char.chaId);
                                }}
                            >
                                <SquareMousePointer />
                            </button>
                            <button
                                class="hover:text-textcolor text-textcolor2"
                                onclick={() => {
                                    removeChar(char.chaId, char.name);
                                }}
                            >
                                <TrashIcon />
                            </button>
                        </div>
                    </div>
                </div>
            {/each}
        {:else if selected === 2}
            <span class="text-textcolor2 text-sm mb-2">{language.trashDesc}</span>
            {#each trashedCharacters as char (char.chaId)}
                <div class="flex p-2 border border-darkborderc rounded-md mb-2">
                    <LazyCharImage path={char.image} type="css" thumb={256} class="shrink-0">
                        {#snippet children(image)}
                            <BarIcon
                                onClick={() => {
                                    changeChar(char.chaId);
                                }}
                                additionalStyle={image}
                            ></BarIcon>
                        {/snippet}
                    </LazyCharImage>
                    <div class="flex-1 flex flex-col ml-2">
                        <h4 class="text-textcolor font-bold text-lg mb-1">{char.name || "Unnamed"}</h4>
                        <span class="text-textcolor2"
                            >{parseMultilangString(char.creatorNotes ?? "")["en"] ||
                                parseMultilangString(char.creatorNotes ?? "")["xx"] ||
                                "No description"}</span
                        >
                        <div class="flex gap-2 justify-end">
                            <button
                                class="hover:text-textcolor text-textcolor2"
                                onclick={() => {
                                    restoreChar(char.chaId);
                                }}
                            >
                                <Undo2Icon />
                            </button>
                            <button
                                class="hover:text-textcolor text-textcolor2"
                                onclick={() => {
                                    removeChar(char.chaId, char.name, "permanent");
                                }}
                            >
                                <TrashIcon />
                            </button>
                        </div>
                    </div>
                </div>
            {/each}
        {:else if selected === 3}
            <MobileCharacters {characters} {endGrid} {favoriteIds} onMenu={openMenu} />
        {:else if selected === 4}
            <RecentChatsList
                items={recentChats}
                statuses={recentStatuses}
                memoryCounts={summarizing}
                {healthStates}
                searchQuery={search}
                onAfterOpen={endGrid}
            />
        {/if}
    </div>
</div>

{#if menu}
    {#key menu}
        <CharacterContextMenu
            chaId={menu.chaId}
            name={menu.name}
            x={menu.x}
            y={menu.y}
            favorite={favoriteIds.has(menu.chaId)}
            onClose={closeMenu}
            onMerge={(chaId) => {
                mergeSourceId = chaId;
            }}
        />
    {/key}
{/if}

{#if mergeSourceId !== null}
    <CharacterVersionMergeDialog
        sourceChaId={mergeSourceId}
        close={() => {
            mergeSourceId = null;
        }}
    />
{/if}
