<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    const settingsScreen = lazyComponent(() => import("./lib/Setting/Settings.svelte"));
    const structuredMemoryPanelScreen = lazyComponent(
        () => import("./lib/Others/StructuredMemory/StructuredMemoryPanel.svelte"),
    );
    const hypaV3ModalScreen = lazyComponent(() => import("./lib/Others/HypaV3Modal.svelte"));
    const remoteHostView = lazyComponent(() => import("./lib/Others/RemoteHostScreen.svelte"));
    const gridCatalog = lazyComponent(() => import("./lib/Others/GridCatalog.svelte"));
    const bookmarkListScreen = lazyComponent(() => import("./lib/Others/BookmarkList.svelte"));
    const memoPanelScreen = lazyComponent(() => import("./lib/Others/MemoPanel.svelte"));
    const messageSearchScreen = lazyComponent(() => import("./lib/Others/MessageSearch.svelte"));
    const oocPanelScreen = lazyComponent(() => import("./lib/Others/OocPanel.svelte"));
    const chatCheckpointsDialogScreen = lazyComponent(() => import("./lib/Others/ChatCheckpointsDialog.svelte"));
    const chatHistoryDialogScreen = lazyComponent(() => import("./lib/Others/ChatHistoryDialog.svelte"));
    const chatBindingDialogScreen = lazyComponent(() => import("./lib/Others/ChatBindingDialog.svelte"));
    const loreBudgetStopDialogScreen = lazyComponent(() => import("./lib/Others/LoreBudgetStopDialog.svelte"));
    const popupEditorScreen = lazyComponent(() => import("./lib/Others/PopupEditor.svelte"));
    const onboardingModalScreen = lazyComponent(() => import("./lib/Others/OnboardingModal.svelte"));
    const irisModalScreen = lazyComponent(() => import("./lib/Others/IrisModal.svelte"));
    const botpresetScreen = lazyComponent(() => import("./lib/Setting/botpreset.svelte"));
    const listedPersonaScreen = lazyComponent(() => import("./lib/Setting/listedPersona.svelte"));
    const realmPopUpScreen = lazyComponent(() => import("./lib/UI/Realm/RealmPopUp.svelte"));
    const unsavedEditorDraftsScreen = lazyComponent(() => import("./lib/Others/UnsavedEditorDrafts.svelte"));
    const promptCacheInspectorScreen = lazyComponent(() => import("./lib/Others/PromptCacheInspectorModal.svelte"));
    import { createKeepAliveAudio } from "./ts/keepAliveAudio";

    const keepAliveAudio = createKeepAliveAudio();
</script>

<script lang="ts">
    import { chatMemoryAlgorithm } from "../shared/chatMemory.ts";
    import { promptInspectorState } from "src/ts/promptInspector.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        DynamicGUI,
        settingsOpen,
        sideBarStore,
        openPresetList,
        openModelPresetList,
        openPersonaList,
        chatBindingDialog,
        loreBudgetStopDialog,
        loadedStore,
        alertStore,
        LoadingStatusState,
        bookmarkListOpen,
        memoPanelOpen,
        popupStore,
        popUpEditorStore,
        onboardingModalStore,
        irisStore,
        gridOpenStore,
    } from "./ts/stores.svelte";
    import Sidebar from "./lib/SideBars/Sidebar.svelte";
    import ChatScreen from "./lib/ChatScreens/ChatScreen.svelte";
    import AlertComp from "./lib/Others/AlertComp.svelte";
    import HandoffStatus from "./lib/Others/HandoffStatus.svelte";
    import { messageSearchPanel } from "src/ts/messageSearch.svelte";
    import { oocPanel } from "src/ts/ooc/oocPanel.svelte";
    import { editorDrafts } from "src/ts/gui/editorDrafts.svelte";
    import { hostMode } from "./ts/network/remoteHost";
    import ReloadNotice from "./lib/Others/ReloadNotice.svelte";
    import RefusedDataBanner from "./lib/UI/RefusedDataBanner.svelte";
    import TerminalNotice from "./lib/Others/TerminalNotice.svelte";
    import PushPrompt from "./lib/Others/PushPrompt.svelte";
    import { showRealmInfoStore, importDroppedFile } from "./ts/characterCards";
    import SavePopupIconComp from "./lib/Others/SavePopupIcon.svelte";
    import { chatCheckpointsDialog } from "./ts/checkpoints/chatCheckpoints.svelte";
    import { chatHistoryDialog } from "./ts/checkpoints/chatHistory.svelte";
    import { ArrowUpIcon, GlobeIcon, PlusIcon } from "@lucide/svelte";
    import {
        hypaV3ModalOpen,
        hypaV3ProgressStore,
        legacyProgressShown,
        memoryProgressFor,
        memoryProgressStore,
    } from "./ts/stores.svelte";
    import { STRUCTURED_MEMORY_ALGORITHM } from "../shared/structuredMemory.ts";
    import { currentChatRef, selectedChat } from "./ts/storage/chatStore.svelte";
    import HypaV3Progress from "./lib/Others/HypaV3Progress.svelte";
    import GenerationProgressWindow from "./lib/Others/GenerationProgressWindow.svelte";
    import PopupList from "./lib/UI/PopupList.svelte";
    import { RISU_APP_INTERNAL_DRAG_TYPE, RISU_SIDEBAR_DRAG_TYPE } from "./ts/dragTypes";
    import { startAuroraArt } from "./ts/gui/auroraArt";
    import { ColorSchemeTypeStore } from "./ts/gui/colorscheme";

    /**
     * The root component (`src/startApp.ts` mounts it before records are installed). The screen is the first match, in this
     * order: the April Fools page (April 1 by the local date at mount, until its link dismisses it), the loading
     * branch (`LoadingStatusState.text`) until `loadedStore`, `settingsOpen` → `Settings`, `gridOpenStore` →
     * `GridCatalog`, else `Sidebar` and `ChatScreen`. Settings, the grid catalog, and many overlays load through
     * `lazyComponent`. Overlays mount after the screen. `OocPanel` and `MessageSearch` mount on first open and stay
     * mounted across closes to keep their drafts and searches.
     * Host mode covers the loaded app with a lock and makes its screens and ordinary overlays inert, keeping alerts,
     * the reload and terminal notices, and the lock's own control usable.
     *
     * Only the first dropped file is imported, through `importDroppedFile` (`.risup`/`.risupreset` a prompt preset,
     * `.risum` a module, anything else a character card), and a drag that started inside the app
     * (`RISU_APP_INTERNAL_DRAG_TYPE`) or from the sidebar (`RISU_SIDEBAR_DRAG_TYPE`) is refused.
     *
     * "Keep Session Alive: Via Sound" uses one `createKeepAliveAudio` controller, held in `<script module>`. A click
     * that bubbles to the root `main` element calls `start()` while `settings.ui.keepSessionAlive` is `"sound"` (the
     * play runs inside a user gesture); the effect calls `stop()` in any other mode.
     */

    let aprilFools = $state(new Date().getMonth() === 3 && new Date().getDate() === 1);
    let aprilFoolsPage = $state(0);
    const locked = $derived($hostMode && $loadedStore);
    /** The selected chat's memory run: a chat switch shows another chat's run without a new notice. */
    const memoryProgress = $derived(memoryProgressFor($memoryProgressStore, currentChatRef()));
    const memoryProgressShown = $derived(
        !!memoryProgress || legacyProgressShown($memoryProgressStore, $hypaV3ProgressStore, currentChatRef()),
    );

    $effect(() => {
        if (settings.ui.keepSessionAlive !== "sound") {
            keepAliveAudio.stop();
        }
    });

    const getMainDropEffect = (e: DragEvent): DataTransfer["dropEffect"] => {
        if (locked) return "none";
        const types = Array.from(e.dataTransfer?.types ?? []);
        if (types.includes(RISU_SIDEBAR_DRAG_TYPE)) {
            return "none";
        }
        if (types.includes(RISU_APP_INTERNAL_DRAG_TYPE)) {
            return "none";
        }
        return types.includes("Files") ? "copy" : "none";
    };

    const markAppInternalDrag = (e: DragEvent) => {
        e.dataTransfer?.setData(RISU_APP_INTERNAL_DRAG_TYPE, "true");
    };

    /**
     * A form in a card, a plugin panel or an answer would send what is typed into it to its author's address and put
     * that page in the app's place. The app's own forms and a message's `risu-form` need only the event.
     * `method="dialog"` sends nothing: it closes the dialog around the form.
     */
    const keepFormInApp = (e: SubmitEvent) => {
        const method = e.submitter?.getAttribute("formmethod") ?? (e.target as Element).getAttribute("method");
        if (method?.toLowerCase() !== "dialog") e.preventDefault();
    };
    // Keep drafts and searches mounted across a close once the panel has first been opened.
    let openedOoc = $state(false);
    let openedMessageSearch = $state(false);
    $effect(() => {
        if (!$loadedStore) return;
        if (oocPanel.open) openedOoc = true;
        if (messageSearchPanel.open) openedMessageSearch = true;
    });

    // The Aurora theme styles the whole app from styles.css, keyed on these classes.
    $effect(() => {
        const aurora = settings.ui.theme === "aurora";
        const dark = $ColorSchemeTypeStore === "dark";
        const root = document.documentElement;
        root.classList.toggle("risu-aurora", aurora);
        root.classList.toggle("risu-aurora-light", aurora && !dark);
        root.classList.toggle("risu-aurora-font", aurora && (settings.ui.font ?? "default") === "default");
        if (!aurora) {
            return;
        }
        return startAuroraArt(dark);
    });
</script>

<svelte:document onsubmitcapture={keepFormInApp} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<main
    class="flex bg-bg w-full h-full max-w-100vw text-textcolor"
    ondragover={(e) => {
        const dropEffect = getMainDropEffect(e);
        e.preventDefault();
        e.dataTransfer.dropEffect = dropEffect;
    }}
    ondragstart={markAppInternalDrag}
    ondrop={async (e) => {
        if (locked) {
            e.preventDefault();
            return;
        }
        const types = Array.from(e.dataTransfer.types ?? []);
        if (types.includes(RISU_APP_INTERNAL_DRAG_TYPE) || types.includes(RISU_SIDEBAR_DRAG_TYPE)) {
            e.preventDefault();
            return;
        }
        const file = e.dataTransfer.files[0];
        if (!file) {
            e.preventDefault();
            return;
        }
        e.preventDefault();
        await importDroppedFile(file);
    }}
    onclick={() => {
        const aliveMode = settings.ui.keepSessionAlive;
        switch (aliveMode) {
            case "sound": {
                keepAliveAudio.start();
                break;
            }
        }
    }}
>
    <div class="contents" inert={locked}>
        {#if aprilFools}
            <div class="bg-[#212121] w-full h-screen min-h-screen text-black flex relative">
                <div class="w-full max-w-3xl mx-auto py-8 px-4 flex justify-center items-center">
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div class="flex flex-col w-full items-center text-[#bbbbbb]">
                        {#if aprilFoolsPage === 0}
                            <h1 class="text-3xl text-white font-bold mb-6">What can I help you?</h1>
                            <div
                                class="resize-none relative w-full bg-[#303030] rounded-3xl h-[110px] mb-6 text-[#bbbbbb]"
                                placeholder="Ask me"
                                onkeydown={(e) => {
                                    if (e.key === "Enter") {
                                        aprilFoolsPage = 1;
                                    }
                                }}
                            >
                                <textarea
                                    class="absolute top-0 left-0 w-full placeholder-[#bbbbbb] rounded-3xl h-full p-4 bg-transparent resize-none"
                                    placeholder="Ask me"></textarea>
                                <div class="absolute bottom-2 left-4 flex gap-1.5">
                                    <button class="p-2 rounded-full border border-[#bbbbbb30]">
                                        <PlusIcon size={18} color="#bbbbbb" />
                                    </button>
                                    <button class="p-2 rounded-full border border-[#bbbbbb30]">
                                        <GlobeIcon size={18} color="#bbbbbb" />
                                    </button>
                                </div>
                                <div class="absolute bottom-2 right-4 flex">
                                    <button class="p-2 rounded-full bg-[#bbbbbb]">
                                        <ArrowUpIcon size={18} color="#00000080" />
                                    </button>
                                </div>
                            </div>
                            <!-- svelte-ignore a11y_click_events_have_key_events -->
                            <div
                                class="flex gap-1.5"
                                onclick={() => {
                                    aprilFoolsPage = 1;
                                }}
                            >
                                <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                    <span class="text-[#bbbbbb]">🔍</span>
                                    Search
                                </button>
                                <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                    <span class="text-[#bbbbbb]">🎮</span>
                                    Games
                                </button>
                                <button class="rounded-full border border-[#bbbbbb15] px-4 py-2">
                                    <span class="text-[#bbbbbb]">🎨</span>
                                    Roleplay
                                </button>
                                <button class="rounded-full border border-[#bbbbbb15] px-4 py-2"> More </button>
                            </div>
                        {:else}
                            <h1 class="text-3xl text-white font-bold mb-6">We do not have search results.</h1>
                            <p class="text-[#bbbbbb] mb-6">
                                <!-- svelte-ignore a11y_missing_attribute -->
                                <!-- svelte-ignore a11y_click_events_have_key_events -->
                                <a
                                    class="text-blue-500 cursor-pointer"
                                    onclick={() => {
                                        aprilFoolsPage = 0;
                                        aprilFools = false;
                                    }}
                                >
                                    Go to Risuai
                                </a>
                            </p>
                        {/if}
                    </div>
                </div>
                <span class="absolute top-4 left-4 font-bold text-[#bbbbbb] text-md md:text-lg"
                    >RisyGTP 9+ Mytho Ultra Free</span
                >
            </div>
        {:else if !$loadedStore}
            <div class="w-full h-full flex justify-center items-center text-textcolor text-xl bg-gray-900 flex-col">
                <div class="flex flex-row items-center">
                    <svg
                        class="animate-spin -ml-1 mr-3 h-5 w-5 text-textcolor"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                    >
                        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"
                        ></circle>
                        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        ></path>
                    </svg>
                    <span>Loading...</span>
                </div>

                <span class="text-sm mt-2 text-textcolor2">{LoadingStatusState.text}</span>
            </div>
        {:else if $settingsOpen}
            {#if settingsScreen.component}
                <settingsScreen.component />
            {/if}
        {:else}
            {#if $gridOpenStore}
                {#if gridCatalog.component}
                    <gridCatalog.component
                        endGrid={() => {
                            $gridOpenStore = false;
                        }}
                    />
                {/if}
            {:else}
                {#if !$DynamicGUI}
                    <Sidebar
                        openGrid={() => {
                            $gridOpenStore = true;
                        }}
                        hidden={!$sideBarStore}
                    />
                {:else}
                    <div
                        class="top-0 w-full h-full left-0 z-30 flex flex-row items-center risu-sidebar-overlay"
                        class:fixed={$sideBarStore}
                        class:hidden={!$sideBarStore}
                    >
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <Sidebar
                            openGrid={() => {
                                $gridOpenStore = true;
                            }}
                            hidden={false}
                        />
                    </div>
                {/if}
                <ChatScreen />
            {/if}
        {/if}
    </div>
    {#if $alertStore.type !== "none"}
        <AlertComp />
    {/if}
    {#if promptInspectorState.active}
        {#if promptCacheInspectorScreen.component}
            <promptCacheInspectorScreen.component request={promptInspectorState.active} />
        {/if}
    {/if}
    {#if locked}
        {#if remoteHostView.component}
            <remoteHostView.component />
        {/if}
    {/if}
    <div class="contents" inert={locked}>
        <RefusedDataBanner form="app" />
    </div>
    <ReloadNotice />
    <div class="contents" inert={locked}>
        <HandoffStatus />
    </div>
    <TerminalNotice />
    <div class="contents" inert={locked}>
        {#if $loadedStore}
            <PushPrompt />
        {/if}
        {#if $showRealmInfoStore}
            {#if realmPopUpScreen.component}
                <realmPopUpScreen.component bind:openedData={$showRealmInfoStore} />
            {/if}
        {/if}
        <!-- Before the picker lists: a list opened from the binding dialog's rows paints on top of it. -->
        {#if $chatBindingDialog}
            {#if chatBindingDialogScreen.component}
                <chatBindingDialogScreen.component
                    chatRef={$chatBindingDialog}
                    close={() => {
                        $chatBindingDialog = null;
                    }}
                />
            {/if}
        {/if}
        {#if $chatCheckpointsDialog}
            {#key `${$chatCheckpointsDialog.chaId}\u0000${$chatCheckpointsDialog.chatId}`}
                {#if chatCheckpointsDialogScreen.component}
                    <chatCheckpointsDialogScreen.component
                        chatRef={$chatCheckpointsDialog}
                        close={() => {
                            $chatCheckpointsDialog = null;
                        }}
                    />
                {/if}
            {/key}
        {/if}
        {#if $chatHistoryDialog}
            {#key `${$chatHistoryDialog.characterId}\u0000${$chatHistoryDialog.chatId}`}
                {#if chatHistoryDialogScreen.component}
                    <chatHistoryDialogScreen.component
                        target={$chatHistoryDialog}
                        close={() => {
                            $chatHistoryDialog = null;
                        }}
                    />
                {/if}
            {/key}
        {/if}
        {#if $openPresetList}
            {#if botpresetScreen.component}
                <botpresetScreen.component
                    chatRef={typeof $openPresetList === "object" ? $openPresetList.chatRef : undefined}
                    close={() => {
                        $openPresetList = false;
                    }}
                />
            {/if}
        {/if}
        {#if $openModelPresetList}
            {#if botpresetScreen.component}
                <botpresetScreen.component
                    kind="model"
                    chatRef={typeof $openModelPresetList === "object" ? $openModelPresetList.chatRef : undefined}
                    close={() => {
                        $openModelPresetList = false;
                    }}
                />
            {/if}
        {/if}
        {#if $openPersonaList}
            {#if listedPersonaScreen.component}
                <listedPersonaScreen.component
                    chatRef={typeof $openPersonaList === "object" ? $openPersonaList.chatRef : undefined}
                    close={() => {
                        $openPersonaList = false;
                    }}
                />
            {/if}
        {/if}
        <!-- After the picker lists: a stop can arrive while one is open, and its dialog paints on top. Keyed: one
         instance per request. -->
        {#if $loreBudgetStopDialog}
            {#key $loreBudgetStopDialog}
                {#if loreBudgetStopDialogScreen.component}
                    <loreBudgetStopDialogScreen.component request={$loreBudgetStopDialog} />
                {/if}
            {/key}
        {/if}
        {#if $bookmarkListOpen}
            {#if bookmarkListScreen.component}
                <bookmarkListScreen.component />
            {/if}
        {/if}
        {#if $loadedStore && openedOoc}
            {#if oocPanelScreen.component}
                <oocPanelScreen.component />
            {/if}
        {/if}
        {#if $loadedStore && openedMessageSearch}
            {#if messageSearchScreen.component}
                <messageSearchScreen.component />
            {/if}
        {/if}
        <!-- The selected chat's memory: shown once that chat is loaded. -->
        {#if $hypaV3ModalOpen && selectedChat()}
            {#if chatMemoryAlgorithm(selectedChat()) === STRUCTURED_MEMORY_ALGORITHM}
                {#if structuredMemoryPanelScreen.component}
                    <structuredMemoryPanelScreen.component />
                {/if}
            {:else}
                {#if hypaV3ModalScreen.component}
                    <hypaV3ModalScreen.component />
                {/if}
            {/if}
        {/if}
        <!-- The selected chat's memos: shown once that chat is loaded. -->
        {#if $memoPanelOpen && selectedChat()}
            {#if memoPanelScreen.component}
                <memoPanelScreen.component />
            {/if}
        {/if}
        <SavePopupIconComp />
        <!-- The selected chat's own memory run, else the legacy overlay. At the lower right it is the lowest box:
             each one there keeps off those before it in the page. -->
        {#if memoryProgressShown}
            <HypaV3Progress entry={memoryProgress} />
        {/if}
        {#if $loadedStore}
            <GenerationProgressWindow {memoryProgressShown} />
        {/if}
        {#if popupStore.children}
            <PopupList />
        {/if}
        {#if editorDrafts.records.some((record) => record.state !== "editing")}
            {#if unsavedEditorDraftsScreen.component}
                <unsavedEditorDraftsScreen.component />
            {/if}
        {/if}
        {#if popUpEditorStore.open}
            {#key popUpEditorStore.sessionId}
                {#if popupEditorScreen.component}
                    <popupEditorScreen.component />
                {/if}
            {/key}
        {/if}
        {#if onboardingModalStore.open}
            {#if onboardingModalScreen.component}
                <onboardingModalScreen.component />
            {/if}
        {/if}
        {#if irisStore.open}
            {#if irisModalScreen.component}
                <irisModalScreen.component />
            {/if}
        {/if}
    </div>
</main>
