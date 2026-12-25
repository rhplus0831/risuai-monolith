<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    const moduleChatMenu = lazyComponent(() => import("../Setting/Pages/Module/ModuleChatMenu.svelte"));
</script>

<script lang="ts">
    import { untrack } from "svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { getCustomBackground, getEmotion } from "../../ts/util";

    import { CharEmotion } from "../../ts/stores.svelte";
    import ResizeBox from "./ResizeBox.svelte";
    import DefaultChatScreen from "./DefaultChatScreen.svelte";
    import defaultWallpaper from "../../etc/bg.jpg";
    import ChatList from "../Others/ChatList.svelte";
    import TransitionImage from "./TransitionImage.svelte";
    import BackgroundDom from "./BackgroundDom.svelte";
    import SideBarArrow from "../UI/GUI/SideBarArrow.svelte";

    /**
     * The chat screen's layout around `DefaultChatScreen.svelte`: the `waifu` theme puts the open chat's character's
     * emotion image (unless its `viewScreen` is "none") beside the chat column, both widths from the settings;
     * every other theme keeps the classic layout. A custom background that finishes loading after a newer one was
     * chosen is dropped, so the newest choice always wins.
     */

    // The open chat's card (`effectiveCharacter`): a chat pinned to a character version lays out its
    // snapshot's `viewScreen`.
    const currentCharacter = $derived.by(() => {
        const character = effectiveCharacter();
        return character?.type === "character" ? character : undefined;
    });
    let openChatList = $state(false);
    let openModuleList = $state(false);
    /** The side menu's arrow stands at the left edge of this area, the chat column in its middle or further right. */
    let areaWidth = $state<number>();

    const wallPaper = `background: url(${defaultWallpaper})`;
    const externalStyles =
        "background: " +
        (settings.ui.textScreenColor ? settings.ui.textScreenColor + "80" : "var(--risu-text-screen)") +
        ";\n" +
        (settings.ui.textBorder
            ? "text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000;"
            : "") +
        (settings.ui.textScreenRounded ? "border-radius: 2rem; padding: 1rem;" : "") +
        (settings.ui.textScreenBorder ? `border: 0.3rem solid ${settings.ui.textScreenBorder};` : "");
    let bgImg = $state("");
    $effect.pre(() => {
        const background = settings.ui.customBackground;
        let current = true;
        void untrack(() => getCustomBackground(background)).then((result) => {
            if (current) bgImg = result;
        });
        return () => {
            current = false;
        };
    });
</script>

<!-- `isolate`: bot HTML/CSS with a high z-index stays inside the chat screen, under the app's popups and alerts. -->
{#if settings.ui.theme === "waifu"}
    <div
        class="isolate grow h-full flex justify-center relative"
        style={bgImg.length < 4 ? wallPaper : bgImg}
        bind:clientWidth={areaWidth}
    >
        <SideBarArrow />
        <BackgroundDom />
        {#if currentCharacter !== undefined}
            {#if currentCharacter.viewScreen !== "none"}
                <div
                    class="h-full mr-10 flex justify-end halfw"
                    style:width="{42 * (settings.ui.waifuWidth2 / 100)}rem"
                >
                    <TransitionImage classType="waifu" src={getEmotion($CharEmotion, "plain")} />
                </div>
            {/if}
        {/if}
        <div
            class="h-full w-2xl"
            style:width="{42 * (settings.ui.waifuWidth / 100)}rem"
            class:halfwp={currentCharacter !== undefined && currentCharacter.viewScreen !== "none"}
        >
            <DefaultChatScreen
                {areaWidth}
                customStyle={`${externalStyles}backdrop-filter: blur(4px);`}
                bind:openChatList
                bind:openModuleList
            />
        </div>
    </div>
{:else}
    <div class="isolate grow h-full min-w-0 relative justify-center flex" bind:clientWidth={areaWidth}>
        <SideBarArrow />
        <BackgroundDom />
        <div style={bgImg} class="h-full w-full" class:max-w-6xl={settings.ui.classicMaxWidth}>
            {#if currentCharacter !== undefined}
                {#if currentCharacter.viewScreen !== "none" && !currentCharacter.inlayViewScreen}
                    <ResizeBox />
                {/if}
            {/if}
            <DefaultChatScreen
                {areaWidth}
                customStyle={bgImg.length > 2 ? `${externalStyles}` : ""}
                bind:openChatList
                bind:openModuleList
            />
        </div>
    </div>
{/if}
{#if openChatList}
    <ChatList
        close={() => {
            openChatList = false;
        }}
    />
{:else if openModuleList && moduleChatMenu.component}
    <moduleChatMenu.component
        close={() => {
            openModuleList = false;
        }}
    />
{/if}

<style>
    .halfw {
        max-width: calc(50% - 5rem);
    }
    .halfwp {
        max-width: calc(50% - 5rem);
    }
</style>
