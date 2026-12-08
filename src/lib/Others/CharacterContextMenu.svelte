<script lang="ts">
    import { onMount } from "svelte";
    import { language } from "src/lang";
    import { duplicateCharacter, removeChar, toggleCharacterFavorite } from "src/ts/characters";

    let {
        chaId,
        name,
        x,
        y,
        favorite,
        onClose,
        onMerge,
    }: {
        chaId: string;
        name: string;
        x: number;
        y: number;
        favorite: boolean;
        onClose: (restoreFocus?: boolean) => void;
        /** Opens the merge dialog with this row's character as the source; called after the menu closed. */
        onMerge: (chaId: string) => void;
    } = $props();
    let menu: HTMLDivElement;
    let left = $state(0);
    let top = $state(0);

    onMount(() => {
        const bounds = menu.getBoundingClientRect();
        left = Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8));
        top = Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8));
        menu.querySelector<HTMLButtonElement>("button")?.focus();
        const outside = (event: MouseEvent) => {
            if (!menu.contains(event.target as Node)) onClose(false);
        };
        const keydown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopImmediatePropagation();
                onClose(true);
            } else if (event.key === "Tab") {
                onClose(false);
            } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button")];
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                    event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? buttons.length - 1
                          : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                buttons[next]?.focus();
            }
        };
        window.addEventListener("pointerdown", outside, true);
        window.addEventListener("click", outside, true);
        window.addEventListener("keydown", keydown, true);
        return () => {
            window.removeEventListener("pointerdown", outside, true);
            window.removeEventListener("click", outside, true);
            window.removeEventListener("keydown", keydown, true);
        };
    });

    async function act(action: "favorite" | "duplicate" | "merge" | "delete") {
        const id = chaId;
        const characterName = name;
        const merge = onMerge;
        onClose(true);
        if (action === "favorite") toggleCharacterFavorite(id);
        else if (action === "duplicate") await duplicateCharacter(id);
        else if (action === "merge") merge(id);
        else await removeChar(id, characterName);
    }
</script>

<div
    bind:this={menu}
    role="menu"
    tabindex="-1"
    aria-label={`${language.characterCatalog.menu}: ${name}`}
    class="fixed z-50 min-w-48 max-w-[calc(100vw-1rem)] rounded-lg border border-darkborderc bg-darkbg p-1 text-textcolor shadow-xl"
    style:left={`${left}px`}
    style:top={`${top}px`}
>
    <button
        role="menuitem"
        class="block w-full rounded p-2 text-left hover:bg-selected focus:bg-selected"
        onclick={() => act("favorite")}
    >
        {favorite ? language.characterCatalog.removeFavorite : language.characterCatalog.addFavorite}
    </button>
    <button
        role="menuitem"
        class="block w-full rounded p-2 text-left hover:bg-selected focus:bg-selected"
        onclick={() => act("duplicate")}
    >
        {language.characterCatalog.duplicate}
    </button>
    <button
        role="menuitem"
        class="block w-full rounded p-2 text-left hover:bg-selected focus:bg-selected"
        onclick={() => act("merge")}
    >
        {language.characterVersions.merge}
    </button>
    <button
        role="menuitem"
        class="block w-full rounded p-2 text-left hover:bg-selected focus:bg-selected"
        onclick={() => act("delete")}
    >
        {language.characterCatalog.delete}
    </button>
</div>
