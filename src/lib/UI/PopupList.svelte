<script lang="ts">
    import { popupStore } from "src/ts/stores.svelte";
    import { onMount } from "svelte";

    /**
     * The fixed-position menu host mounted by `src/App.svelte`. The next document click clears both `children`
     * and `openId`; the listener is deferred so the opening click does not close the menu.
     */

    let styleString = $derived.by(() => {
        let styleString = "";
        const windowWidth = window.innerWidth;
        const windowHeight = window.innerHeight;
        const mouseX = popupStore.mouseX;
        const mouseY = popupStore.mouseY;

        if (mouseX < windowWidth / 2) {
            styleString += `left: ${mouseX}px;`;
        } else {
            styleString += `right: ${windowWidth - mouseX}px;`;
        }
        if (mouseY < windowHeight / 2) {
            styleString += `top: ${mouseY}px;`;
        } else {
            styleString += `bottom: ${windowHeight - mouseY}px;`;
        }
        return styleString;
    });

    const close = () => {
        popupStore.children = null;
        popupStore.openId = 0;
    };

    onMount(() => {
        const timer = setTimeout(() => document.addEventListener("click", close), 0);
        return () => {
            clearTimeout(timer);
            document.removeEventListener("click", close);
        };
    });
</script>

{#if popupStore.children}
    <div
        class="bg-darkbg border-darkborderc border rounded-md p-4 gap-2 flex flex-col fixed z-50 items-start"
        style={styleString}
    >
        {@render popupStore.children()}
    </div>
{/if}
