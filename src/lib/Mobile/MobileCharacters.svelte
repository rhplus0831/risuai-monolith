<script lang="ts">
    import { characterList } from "src/ts/storage/characterStore.svelte";
    import { activeChatCount } from "src/ts/storage/chatStore.svelte";
    import BarIcon from "../SideBars/BarIcon.svelte";
    import LazyCharImage from "../UI/GUI/LazyCharImage.svelte";
    import { addCharacter, changeChar } from "src/ts/characters";
    import { MessageSquareIcon, PlusIcon } from "@lucide/svelte";
    import { makeCharacterAgoText } from "../UI/mainMenuProjection";
    import { prepareQuery } from "src/ts/util/koreanSearch";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { sortAndFilterCharacters, type CharacterSortMode } from "../Others/characterCatalog";
    import CharacterActions from "../Others/CharacterActions.svelte";

    /**
     * The list view of the character catalog (`src/lib/Others/GridCatalog.svelte`), not a mobile shell: there is
     * none, and small screens use the desktop layout.
     */

    interface Props {
        endGrid?: () => void;
        search?: string;
        hideTrash?: boolean;
        sortMode?: CharacterSortMode;
        favoriteIds?: ReadonlySet<string>;
        favoritesOnly?: boolean;
        onMenu?: (charId: string, name: string, event: MouseEvent) => void;
    }

    const agoFormatter = new Intl.RelativeTimeFormat(navigator.languages, { style: "short" });

    let {
        endGrid = () => {},
        search,
        hideTrash = false,
        sortMode = "recent",
        favoriteIds = new Set<string>(),
        favoritesOnly = false,
        onMenu,
    }: Props = $props();
    const query = $derived(prepareQuery(search ?? ""));

    function makeAgoText(time: number) {
        return makeCharacterAgoText(time, { agoFormatter, unknownText: "Unknown" });
    }

    const characters = $derived(
        sortAndFilterCharacters(hideTrash ? characterList().filter((c) => !c.trashTime) : characterList(), {
            sortMode,
            favoriteIds,
            favoritesOnly,
            query,
            order: settings.characterOrder,
        }).map((c) => ({
            ...c,
            name: c.name || "Unnamed",
            chats: activeChatCount(c.chaId),
            agoText: makeAgoText(c.interaction),
        })),
    );
</script>

<div class="flex flex-col items-center w-full overflow-y-auto h-full">
    {#each characters as char, i (char.chaId)}
        <div
            role="group"
            aria-label={char.name}
            class="flex w-full items-center"
            oncontextmenu={(event) => onMenu?.(char.chaId, char.name, event)}
        >
            <button
                class="flex p-2 border-t-darkborderc gap-2 w-full"
                class:border-t={i !== 0}
                onclick={() => {
                    changeChar(char.chaId);
                    endGrid();
                }}
            >
                <LazyCharImage path={char.image} type="css" thumb={256} class="shrink-0">
                    {#snippet children(image)}
                        <BarIcon additionalStyle={image}></BarIcon>
                    {/snippet}
                </LazyCharImage>
                <div class="flex flex-1 w-full flex-col justify-start items-start text-start">
                    <span>{char.name}</span>
                    <div class="text-sm text-textcolor2 flex items-center w-full flex-wrap">
                        <span class="mr-1">{char.chats}</span>
                        <MessageSquareIcon size={14} />
                        <span class="mr-1 ml-1">|</span>
                        <span>{char.agoText}</span>
                    </div>
                </div>
            </button>
            {#if onMenu}
                <CharacterActions chaId={char.chaId} name={char.name} favorite={favoriteIds.has(char.chaId)} {onMenu} />
            {/if}
        </div>
    {/each}
</div>

<button
    class="p-4 rounded-full absolute bottom-2 right-2 bg-borderc"
    onclick={() => {
        addCharacter();
    }}
>
    <PlusIcon size={24} />
</button>
