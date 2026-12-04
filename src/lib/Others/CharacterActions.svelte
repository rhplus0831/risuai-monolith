<script lang="ts">
    import { EllipsisIcon, StarIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { toggleCharacterFavorite } from "src/ts/characters";

    let {
        chaId,
        name,
        favorite,
        onMenu,
    }: {
        chaId: string;
        name: string;
        favorite: boolean;
        onMenu: (chaId: string, name: string, event: MouseEvent) => void;
    } = $props();
</script>

<div class="flex items-center gap-1">
    <button
        type="button"
        class="rounded-md p-2 text-textcolor2 hover:bg-selected hover:text-textcolor"
        aria-label={`${favorite ? language.characterCatalog.removeFavorite : language.characterCatalog.addFavorite}: ${name}`}
        aria-pressed={favorite}
        onclick={() => toggleCharacterFavorite(chaId)}
    >
        <StarIcon size={18} fill={favorite ? "currentColor" : "none"} />
    </button>
    <button
        type="button"
        class="rounded-md p-2 text-textcolor2 hover:bg-selected hover:text-textcolor"
        data-character-menu-trigger
        aria-label={`${language.characterCatalog.menu}: ${name}`}
        aria-haspopup="menu"
        onclick={(event) => onMenu(chaId, name, event)}
    >
        <EllipsisIcon size={18} />
    </button>
</div>
