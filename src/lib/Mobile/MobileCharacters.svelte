<script lang="ts">
    import { activeChatCount } from "src/ts/storage/chatStore.svelte";
    import BarIcon from "../SideBars/BarIcon.svelte";
    import LazyCharImage from "../UI/GUI/LazyCharImage.svelte";
    import { addCharacter, changeChar } from "src/ts/characters";
    import { keepClear } from "src/ts/gui/keepClear.svelte";
    import { MessageSquareIcon, PlusIcon } from "@lucide/svelte";
    import { makeCharacterAgoText } from "../UI/mainMenuProjection";
    import type { CharacterCatalogRow } from "../Others/characterCatalog";
    import CharacterActions from "../Others/CharacterActions.svelte";

    /**
     * The list view of the character catalog (`src/lib/Others/GridCatalog.svelte`), not a mobile shell: there is
     * none, and small screens use the desktop layout.
     */

    interface Props {
        endGrid?: () => void;
        characters: readonly CharacterCatalogRow[];
        favoriteIds?: ReadonlySet<string>;
        onMenu?: (charId: string, name: string, event: MouseEvent) => void;
    }

    const agoFormatter = new Intl.RelativeTimeFormat(navigator.languages, { style: "short" });

    let { characters, endGrid = () => {}, favoriteIds = new Set<string>(), onMenu }: Props = $props();

    function makeAgoText(time: number) {
        return makeCharacterAgoText(time, { agoFormatter, unknownText: "Unknown" });
    }
</script>

<div class="flex flex-col items-center w-full overflow-y-auto h-full">
    {#each characters as char, i (char.chaId)}
        {@const name = char.name || "Unnamed"}
        <div
            role="group"
            aria-label={name}
            class="flex w-full items-center"
            oncontextmenu={(event) => onMenu?.(char.chaId, name, event)}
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
                    <span>{name}</span>
                    <div class="text-sm text-textcolor2 flex items-center w-full flex-wrap">
                        <span class="mr-1">{activeChatCount(char.chaId)}</span>
                        <MessageSquareIcon size={14} />
                        <span class="mr-1 ml-1">|</span>
                        <span>{makeAgoText(char.interaction)}</span>
                    </div>
                </div>
            </button>
            {#if onMenu}
                <CharacterActions chaId={char.chaId} {name} favorite={favoriteIds.has(char.chaId)} {onMenu} />
            {/if}
        </div>
    {/each}
</div>

<button
    class="p-4 rounded-full absolute bottom-2 right-2 bg-borderc"
    onclick={() => {
        addCharacter();
    }}
    {@attach keepClear}
>
    <PlusIcon size={24} />
</button>
