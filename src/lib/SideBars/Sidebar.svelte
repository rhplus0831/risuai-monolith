<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    const characterEditor = lazyComponent(() => import("./CharConfig.svelte"));
    const devToolScreen = lazyComponent(() => import("./DevTool.svelte"));
</script>

<script lang="ts">
    import { selectCharacter, selection } from "src/ts/storage/selection.svelte";
    import { selectedCharacter, characterList } from "src/ts/storage/characterStore.svelte";
    import { activeChatList, selectedChatId } from "src/ts/storage/chatStore.svelte";
    import {
        chatStatusKey,
        generatingBadgeKeys,
        memoryHealthStates,
        recoveryChatKeys,
        unseenChatKeys,
    } from "src/ts/process/chatStatus.svelte";
    import { summarizingChats } from "src/ts/process/memoryTasks.svelte";
    import { refusedItems } from "src/ts/storage/resourceSync.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        CharEmotion,
        DynamicGUI,
        botMakerMode,
        settingsOpen,
        sideBarClosing,
        sideBarStore,
        sidebarLeaveDevTool,
        OpenRealmStore,
        PlaygroundStore,
        additionalHamburgerMenu,
    } from "../../ts/stores.svelte";
    import type { folder } from "../../ts/storage/database.svelte";
    import BarIcon from "./BarIcon.svelte";
    import SidebarIndicator from "./SidebarIndicator.svelte";
    import {
        ShellIcon,
        Settings,
        ListIcon,
        LayoutGridIcon,
        FolderOpenIcon,
        HomeIcon,
        WrenchIcon,
        User2Icon,
    } from "@lucide/svelte";
    import { addCharacter, changeChar } from "../../ts/characters";
    import { isArchivedGroup } from "src/ts/storage/archivedGroup";
    import { language } from "../../lang";
    import SidebarAvatar from "./SidebarAvatar.svelte";
    import LazyCharImage from "../UI/GUI/LazyCharImage.svelte";
    import BaseRoundedButton from "../UI/BaseRoundedButton.svelte";
    import { getCharacterIndexObject } from "src/ts/util";
    import { v4 } from "uuid";
    import { checkCharOrder, openPinnedChat } from "src/ts/globalApi.svelte";
    import FolderSettings, { folderIcons } from "./FolderSettings.svelte";
    import SideChatList from "./SideChatList.svelte";
    import PinnedChatsRail from "./PinnedChatsRail.svelte";
    import { collectPinnedChats } from "./pinnedChats";
    import ChatStatusBadge from "./ChatStatusBadge.svelte";
    import {
        chatStatusLabel,
        collectCharacterStatuses,
        collectMemoryProgress,
        folderStatus,
        groupHealthState,
        groupMemoryCount,
        resolveChatStatus,
        refusedChatKeys,
        type ChatStatus,
        type MemoryCount,
    } from "./chatStatus";
    import OpenChatPanel from "./OpenChatPanel.svelte";
    import { sideBarSize } from "src/ts/gui/guisize";
    import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
    import { RISU_SIDEBAR_DRAG_TYPE } from "src/ts/dragTypes";
    import { sidebarTouchDrag } from "src/ts/gui/sidebarTouchDrag";

    /**
     * The sidebar: the character rail (the characters and folders of `settings.characterOrder`, reordered by
     * drag/drop carrying `RISU_SIDEBAR_DRAG_TYPE` from `src/ts/dragTypes.ts`; each order write is followed by
     * `checkCharOrder`, `src/ts/storage/characterOrder.ts`) and the settings pane (`SideChatList`, `OpenChatPanel`,
     * `CharConfig`, or `DevTool`). The chat tab shows `SideChatList` while the chat is closed and `OpenChatPanel`
     * while it is open (`selection.chatOpen`); the playground always shows the list.
     *
     * The pane publishes its side padding as `--sidebar-gutter`. A child that scrolls itself (the `SideChatList`
     * list, the `OpenChatPanel` root) stretches over it with `-mr-(--sidebar-gutter) pr-(--sidebar-gutter)`, so its
     * scrollbar sits at the pane's edge; a new self-scrolling child does the same.
     *
     * Status badges come from `src/lib/SideBars/chatStatus.ts` over `statusSets`: a top-level character and a member
     * of an open folder show their character's status, a collapsed folder shows `folderStatus` over its members, and
     * an open folder's own row has no badge.
     */

    const currentCharacter = $derived(selectedCharacter());
    const pinnedChats = $derived(
        collectPinnedChats(characterList(), settings.characterOrder, activeChatList, language.unnamedPinnedChat),
    );
    const summarizing = $derived(summarizingChats());
    const healthStates = $derived(memoryHealthStates());
    /** Read reactively; only chat refusals count (`refusedChatKeys`). */
    const statusSets = $derived({
        recovery: $recoveryChatKeys,
        refused: refusedChatKeys(refusedItems()),
        generating: generatingBadgeKeys(),
        memory: summarizing,
        unseen: $unseenChatKeys,
        health: healthStates,
    });
    /** Each character's status, aggregated once per change of `statusSets`; rows and folders read from it. */
    const characterStatuses = $derived(collectCharacterStatuses(statusSets));
    const memoryProgress = $derived(collectMemoryProgress(summarizing));
    /** Each pinned chat's own status, resolved per chat rather than read from its character. */
    const pinnedStatuses = $derived.by(() => {
        const statuses = new Map<string, ChatStatus>();
        for (const item of pinnedChats) {
            const key = chatStatusKey(item);
            const status = resolveChatStatus(statusSets, key);
            if (status) {
                statuses.set(key, status);
            }
        }
        return statuses;
    });
    /**
     * A character's or folder's memory count, only when memory is the status it shows; with several summarizing
     * chats, or only a queued task, the badge shows the status without a count (`groupMemoryCount`).
     */
    function memoryCountOf(status: ChatStatus | null, chaIds: readonly string[]): MemoryCount | null {
        return status === "memory" ? groupMemoryCount(memoryProgress, chaIds) : null;
    }
    let menuMode = $state(0);
    let devTool = $state(false);
    // The DevTool view shows in place of the chat and character tabs: a request for one of them
    // (`sidebarLeaveDevTool`) leaves it, mounted already or at the next mount, and is cleared.
    $effect(() => {
        if ($sidebarLeaveDevTool) {
            devTool = false;
            sidebarLeaveDevTool.set(false);
        }
    });

    function reseter() {
        menuMode = 0;
        settingsOpen.set(false);
        CharEmotion.set({});
    }

    type sortTypeNormal = { type: "normal"; img: string; chaId: string; name: string; orderIndex: number };
    type sortType =
        | sortTypeNormal
        | {
              type: "folder";
              folder: sortTypeNormal[];
              id: string;
              name: string;
              color: string;
              img?: string;
              icon?: string;
              orderIndex: number;
          };
    const IconRounded = $derived(settings.ui.roundIcons);
    let openFolders: string[] = $state([]);
    let editingFolder: string | null = $state(null);
    let currentDrag: DragData | null = $state(null);
    interface Props {
        openGrid?: any;
        hidden?: boolean;
    }

    let { openGrid = () => {}, hidden = false }: Props = $props();

    sideBarClosing.set(false);

    /**
     * A character's rail row. `name` and `img` read the record where the template shows them, so an edit of one
     * updates that row alone.
     */
    function characterRow(cha: ReturnType<typeof characterList>[number], orderIndex: number): sortTypeNormal {
        return {
            type: "normal",
            chaId: cha.chaId,
            orderIndex,
            get name() {
                return cha.name;
            },
            get img() {
                return cha.image ?? "";
            },
        };
    }

    /**
     * The rail's rows, rebuilt when the order, the character list, or a listed character's trash state or type
     * changes. A removed record's fields throw when read: `name`, `img` and `color` are getters for the template,
     * which takes the new rows before it reads them. Other code reads only the plain fields.
     */
    const charImages = $derived.by(() => {
        const rows: sortType[] = [];
        const idObject = getCharacterIndexObject();
        // Keep persisted positions: hidden ids still occupy root and folder slots.
        for (const [orderIndex, id] of settings.characterOrder.entries()) {
            if (typeof id === "string") {
                const index = Object.hasOwn(idObject, id) ? idObject[id] : -1;
                if (index !== -1) {
                    const cha = characterList()[index];
                    if (cha.trashTime || isArchivedGroup(cha)) continue;
                    rows.push(characterRow(cha, orderIndex));
                }
            } else {
                const folder = id;
                let folderCharImages: sortTypeNormal[] = [];
                for (const [orderIndex, id] of folder.data.entries()) {
                    const index = Object.hasOwn(idObject, id) ? idObject[id] : -1;
                    if (index !== -1) {
                        const cha = characterList()[index];
                        if (cha.trashTime || isArchivedGroup(cha)) continue;
                        folderCharImages.push(characterRow(cha, orderIndex));
                    }
                }
                rows.push({
                    folder: folderCharImages,
                    type: "folder",
                    id: folder.id,
                    get name() {
                        return folder.name;
                    },
                    get color() {
                        return folder.color;
                    },
                    get img() {
                        return folder.imgFile;
                    },
                    get icon() {
                        return folder.icon;
                    },
                    orderIndex,
                });
            }
        }
        return rows;
    });

    const inserter = (mainIndex: DragData, targetIndex: DragData) => {
        if (mainIndex.index === targetIndex.index && mainIndex.folder === targetIndex.folder) {
            return;
        }
        const order = settings.characterOrder;
        let mainFolderIndex = mainIndex.folder ? getFolderIndex(mainIndex.folder) : null;
        let targetFolderIndex = targetIndex.folder ? getFolderIndex(targetIndex.folder) : null;
        // Another tab can change the order during a drag. `order` is the live record, so both ends are checked
        // before the first write. The target is an insertion slot: the one after the last entry is valid.
        if (mainFolderIndex === -1 || targetFolderIndex === -1) {
            return;
        }
        const mainList = mainIndex.folder ? (order[mainFolderIndex] as folder).data : order;
        const targetList = targetIndex.folder ? (order[targetFolderIndex] as folder).data : order;
        if (mainIndex.index >= mainList.length || targetIndex.index > targetList.length) {
            return;
        }
        let mainFolderId = mainIndex.folder ? (order[mainFolderIndex] as folder).id : "";
        let movingFolder: folder | false = false;
        let mainId = "";
        if (mainIndex.folder) {
            mainId = (order[mainFolderIndex] as folder).data[mainIndex.index];
        } else {
            const da = order[mainIndex.index];
            if (typeof da !== "string") {
                mainId = da.id;
                movingFolder = $state.snapshot(da);
                if (targetIndex.folder) {
                    return;
                }
            } else {
                mainId = da;
            }
        }
        if (targetIndex.folder) {
            const folder = order[targetFolderIndex] as folder;
            folder.data.splice(targetIndex.index, 0, mainId);
            order[targetFolderIndex] = folder;
        } else if (movingFolder) {
            order.splice(targetIndex.index, 0, movingFolder);
        } else {
            order.splice(targetIndex.index, 0, mainId);
        }
        if (mainIndex.folder) {
            mainFolderIndex = -1;
            for (let i = 0; i < order.length; i++) {
                const a = order[i];
                if (typeof a !== "string") {
                    if (a.id === mainFolderId) {
                        mainFolderIndex = i;
                        break;
                    }
                }
            }
            if (mainFolderIndex !== -1) {
                const folder: folder = order[mainFolderIndex] as folder;
                const ind =
                    mainIndex.index > targetIndex.index ? folder.data.lastIndexOf(mainId) : folder.data.indexOf(mainId);
                if (ind !== -1) {
                    folder.data.splice(ind, 1);
                }
                order[mainFolderIndex] = folder;
            }
        } else if (movingFolder) {
            let idList: string[] = [];
            for (const ord of order) {
                idList.push(typeof ord === "string" ? ord : ord.id);
            }
            const ind = mainIndex.index > targetIndex.index ? idList.lastIndexOf(mainId) : idList.indexOf(mainId);
            if (ind !== -1) {
                order.splice(ind, 1);
            }
        } else {
            const ind = mainIndex.index > targetIndex.index ? order.lastIndexOf(mainId) : order.indexOf(mainId);
            if (ind !== -1) {
                order.splice(ind, 1);
            }
        }

        settings.characterOrder = order;
        checkCharOrder();
    };

    function getFolderIndex(id: string) {
        for (let i = 0; i < settings.characterOrder.length; i++) {
            const data = settings.characterOrder[i];
            if (typeof data !== "string" && data.id === id) {
                return i;
            }
        }
        return -1;
    }

    let scrollTimer: ReturnType<typeof setTimeout> | undefined;

    function scrollToActiveCharacter() {
        clearTimeout(scrollTimer);
        const characterId = selectedCharacter()?.chaId;
        if (!characterId) return;

        let targetFolderId: string | null = null;

        for (const item of charImages) {
            if (item.type === "folder") {
                const foundChar = item.folder.find((c) => c.chaId === characterId);
                if (foundChar) {
                    targetFolderId = item.id;
                    break;
                }
            }
        }

        if (targetFolderId && !openFolders.includes(targetFolderId)) {
            openFolders.push(targetFolderId);
            openFolders = openFolders;
        }

        scrollTimer = setTimeout(() => {
            const activeElement = document.querySelector(`[data-char-id="${CSS.escape(characterId)}"]`);
            if (activeElement) {
                activeElement.scrollIntoView({
                    behavior: "smooth",
                    block: "start",
                });
            }
        }, 100);
    }

    $effect(() => {
        if (typeof window === "undefined") return;

        const handler = () => {
            scrollToActiveCharacter();
        };

        window.addEventListener("scrollToActiveCharacter", handler);

        return () => {
            window.removeEventListener("scrollToActiveCharacter", handler);
            clearTimeout(scrollTimer);
        };
    });

    const createFolder = (mainIndex: DragData, targetIndex: DragData) => {
        if (mainIndex.index === targetIndex.index && mainIndex.folder === targetIndex.folder) {
            return;
        }
        const order = settings.characterOrder;
        let mainFolderIndex = mainIndex.folder ? getFolderIndex(mainIndex.folder) : null;
        if (targetIndex.folder || mainFolderIndex === -1) {
            return;
        }
        let mainFolder = order[mainFolderIndex] as folder;
        const main = mainIndex.folder ? mainFolder.data[mainIndex.index] : order[mainIndex.index];
        const target = order[targetIndex.index];
        // Another tab can change the order during a drag: either position can be past its end now.
        if (typeof main !== "string" || target === undefined) {
            return;
        }
        if (typeof target === "string") {
            const newFolder: folder = {
                name: "New Folder",
                data: [main, target],
                color: "",
                id: v4(),
            };
            order[targetIndex.index] = newFolder;
            if (mainIndex.folder) {
                mainFolder.data.splice(mainIndex.index, 1);
                order[mainFolderIndex] = mainFolder;
            } else {
                order.splice(mainIndex.index, 1);
            }
        } else {
            target.data.push(main);
            if (mainIndex.folder) {
                mainFolder.data.splice(mainIndex.index, 1);
                order[mainFolderIndex] = mainFolder;
            } else {
                order.splice(mainIndex.index, 1);
            }
        }

        settings.characterOrder = order;
        checkCharOrder();
    };

    type DragEv = DragEvent & {
        currentTarget: EventTarget & HTMLDivElement;
    };
    type DragData = {
        index: number;
        folder?: string;
    };
    const avatarDragStart = (ind: DragData, e: DragEv) => {
        e.dataTransfer.setData("text/plain", "");
        e.dataTransfer.setData(RISU_SIDEBAR_DRAG_TYPE, "true");
        currentDrag = ind;
        const avatar = e.currentTarget.querySelector(".avatar");
        if (avatar) {
            e.dataTransfer.setDragImage(avatar, 10, 10);
        }
    };

    const clearCurrentDrag = () => {
        currentDrag = null;
    };

    $effect(() => {
        if (typeof window === "undefined") return;

        window.addEventListener("dragend", clearCurrentDrag);
        window.addEventListener("drop", clearCurrentDrag);
        window.addEventListener("blur", clearCurrentDrag);

        return () => {
            window.removeEventListener("dragend", clearCurrentDrag);
            window.removeEventListener("drop", clearCurrentDrag);
            window.removeEventListener("blur", clearCurrentDrag);
        };
    });

    const getCurrentSidebarDrag = (e: DragEvent) => {
        if (!currentDrag || !e.dataTransfer?.types.includes(RISU_SIDEBAR_DRAG_TYPE)) {
            return null;
        }
        return currentDrag;
    };

    const avatarDragOver = (e: DragEv) => {
        if (!getCurrentSidebarDrag(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
    };

    const avatarDrop = (ind: DragData, e: DragEv) => {
        const drag = getCurrentSidebarDrag(e);
        if (!drag) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        try {
            createFolder(drag, ind);
        } catch (error) {
            console.error("avatarDrop error:", error);
        } finally {
            clearCurrentDrag();
        }
    };

    const preventAll = (e: DragEvent) => {
        if (!getCurrentSidebarDrag(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        return false;
    };
</script>

<div
    class="sidebar-layout-slot h-full shrink-0 overflow-hidden"
    class:dynamic-sidebar-slot={$DynamicGUI}
    class:risu-sidebar-slot={!$sideBarClosing}
    class:risu-sidebar-slot-close={$sideBarClosing}
    class:hidden
    onanimationend={(event) => {
        if (event.currentTarget !== event.target || !$sideBarClosing) {
            return;
        }
        $sideBarClosing = false;
        sideBarStore.set(false);
    }}
>
    <div class="sidebar-motion-panel h-full flex shrink-0" class:dynamic-sidebar-panel={$DynamicGUI}>
        {#if settings.ui.menuSideBar}
            <div
                class="h-full w-20 min-w-20 flex-col items-center overflow-y-auto bg-bgcolor text-textcolor shadow-lg relative rs-sidebar"
                class:flex={!hidden}
            >
                <button
                    class="flex items-center justify-center py-2 flex-col gap-1 w-full mt-4"
                    class:text-textcolor2={!(
                        currentCharacter === undefined &&
                        $PlaygroundStore === 0 &&
                        !$settingsOpen
                    )}
                    onclick={() => {
                        reseter();
                        selectCharacter(null);
                        PlaygroundStore.set(0);
                        OpenRealmStore.set(false);
                    }}
                >
                    <HomeIcon />
                    <span class="text-xs">{language.home}</span>
                </button>
                <button
                    class="flex items-center justify-center py-2 flex-col gap-1 w-full"
                    class:text-textcolor2={!$settingsOpen}
                    onclick={() => {
                        if ($settingsOpen) {
                            reseter();
                            settingsOpen.set(false);
                        } else {
                            reseter();
                            settingsOpen.set(true);
                        }
                    }}
                >
                    <Settings />
                    <span class="text-xs">{language.settings}</span>
                </button>
                <button
                    class="flex items-center justify-center py-2 flex-col gap-1 w-full"
                    class:text-textcolor2={!(currentCharacter !== undefined)}
                    onclick={() => {
                        reseter();
                        openGrid();
                    }}
                >
                    <User2Icon />
                    <span class="text-xs">{language.character}</span>
                </button>
                <button
                    class="flex items-center justify-center py-2 flex-col gap-1 w-full"
                    class:text-textcolor2={!(currentCharacter === undefined && $PlaygroundStore !== 0)}
                    onclick={() => {
                        reseter();
                        selectCharacter(null);
                        PlaygroundStore.set(1);
                    }}
                >
                    <ShellIcon />
                    <span class="text-xs">{language.playground.playground}</span>
                </button>
                {#each additionalHamburgerMenu as menu (menu.id)}
                    <button
                        class="flex items-center justify-center py-2 flex-col gap-1 w-full text-textcolor2"
                        title={menu.name}
                        onclick={() => {
                            reseter();
                            menu.callback();
                        }}
                    >
                        {#if menu.iconType !== "none"}
                            <PluginDefinedIcon ico={menu} />
                        {/if}
                        <span class="max-w-full truncate text-xs">{menu.name}</span>
                    </button>
                {/each}
                <PinnedChatsRail
                    items={pinnedChats}
                    statuses={pinnedStatuses}
                    memoryCounts={summarizing}
                    {healthStates}
                    selectedChaId={selection.chatOpen ? selection.characterId : null}
                    selectedChatId={selection.characterId ? selectedChatId(selection.characterId) : null}
                    rounded={IconRounded}
                    onOpen={(item) => openPinnedChat(item, reseter)}
                />
            </div>
        {:else}
            <div
                class="h-full w-20 min-w-20 flex-col items-center bg-bgcolor text-textcolor shadow-lg relative rs-sidebar"
                class:flex={!hidden}
            >
                {#if !settings.ui.hamburgerButtonBottom}
                    <button
                        class="flex h-8 min-h-8 w-14 min-w-14 cursor-pointer text-white mt-2 items-center justify-center rounded-md bg-textcolor2 transition-colors hover:bg-blue-500 risu-sidebar-menu"
                        onclick={() => {
                            menuMode = 1 - menuMode;
                        }}
                        ><ListIcon />
                    </button>
                    <div class="mt-2 border-b border-b-selected w-full relative text-white">
                        {#if menuMode === 1}
                            <div
                                class="absolute w-20 min-w-20 flex border-b-selected border-b bg-bgcolor flex-col items-center pt-2 rounded-b-md z-20 pb-2 risu-sidebar-popout"
                            >
                                <BarIcon
                                    onClick={() => {
                                        if ($settingsOpen) {
                                            reseter();
                                            settingsOpen.set(false);
                                        } else {
                                            reseter();
                                            settingsOpen.set(true);
                                        }
                                    }}><Settings /></BarIcon
                                >
                                <div class="mt-2"></div>
                                <BarIcon
                                    onClick={() => {
                                        reseter();
                                        selectCharacter(null);
                                        PlaygroundStore.set(0);
                                        OpenRealmStore.set(false);
                                    }}><HomeIcon /></BarIcon
                                >
                                <div class="mt-2"></div>
                                <BarIcon
                                    onClick={() => {
                                        reseter();
                                        if (currentCharacter === undefined && $PlaygroundStore !== 0) {
                                            PlaygroundStore.set(0);
                                            return;
                                        }
                                        selectCharacter(null);
                                        PlaygroundStore.set(1);
                                    }}><ShellIcon /></BarIcon
                                >
                                {#each additionalHamburgerMenu as menu}
                                    <div class="mt-2"></div>
                                    <BarIcon
                                        onClick={() => {
                                            reseter();
                                            menu.callback();
                                        }}
                                    >
                                        <PluginDefinedIcon ico={menu} />
                                    </BarIcon>
                                {/each}
                                <div class="mt-2"></div>
                                <BarIcon
                                    onClick={() => {
                                        reseter();
                                        openGrid();
                                    }}><LayoutGridIcon /></BarIcon
                                >
                            </div>
                        {/if}
                    </div>
                {/if}
                <PinnedChatsRail
                    items={pinnedChats}
                    statuses={pinnedStatuses}
                    memoryCounts={summarizing}
                    {healthStates}
                    selectedChaId={selection.chatOpen ? selection.characterId : null}
                    selectedChatId={selection.characterId ? selectedChatId(selection.characterId) : null}
                    rounded={IconRounded}
                    onOpen={(item) => openPinnedChat(item, reseter)}
                />
                <div class="flex grow w-full flex-col items-center overflow-x-hidden overflow-y-auto pr-0">
                    <div
                        class="h-4 min-h-4 w-14"
                        role="listitem"
                        ondragover={(e) => {
                            if (!getCurrentSidebarDrag(e)) {
                                return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = "move";
                            e.currentTarget.classList.add("bg-green-500");
                        }}
                        ondragleave={(e) => {
                            e.currentTarget.classList.remove("bg-green-500");
                        }}
                        ondrop={(e) => {
                            const drag = getCurrentSidebarDrag(e);
                            if (!drag) {
                                return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            e.currentTarget.classList.remove("bg-green-500");
                            try {
                                inserter(drag, { index: 0 });
                            } finally {
                                clearCurrentDrag();
                            }
                        }}
                        ondragenter={preventAll}
                    ></div>
                    {#each charImages as char}
                        {@const status =
                            char.type === "normal"
                                ? (characterStatuses.get(char.chaId) ?? null)
                                : !openFolders.includes(char.id)
                                  ? folderStatus(
                                        characterStatuses,
                                        char.folder.map((member) => member.chaId),
                                    )
                                  : null}
                        {@const statusChaIds =
                            char.type === "normal" ? [char.chaId] : char.folder.map((member) => member.chaId)}
                        {@const statusCount = memoryCountOf(status, statusChaIds)}
                        {@const statusHealth =
                            status === "health" ? groupHealthState(healthStates, statusChaIds) : null}
                        {@const statusLabel = status
                            ? chatStatusLabel(status, char.name, statusCount, statusHealth)
                            : ""}
                        {@const name = status ? `${char.name} · ${statusLabel}` : char.name}
                        <!-- Its own value, so rebuilt rows showing the same image do not load it again. -->
                        {@const img = char.img ?? ""}
                        <div
                            class="group relative flex items-center px-2"
                            role="listitem"
                            draggable="true"
                            use:sidebarTouchDrag
                            ondragstart={(e) => {
                                avatarDragStart({ index: char.orderIndex }, e);
                            }}
                            ondragend={clearCurrentDrag}
                            ondragover={avatarDragOver}
                            ondrop={(e) => {
                                avatarDrop({ index: char.orderIndex }, e);
                            }}
                            ondragenter={preventAll}
                        >
                            <SidebarIndicator
                                isActive={char.type === "normal" && currentCharacter?.chaId === char.chaId}
                            />
                            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                            <div
                                class="relative"
                                role="button"
                                tabindex="0"
                                aria-label={status ? name : undefined}
                                data-risu-chat-status={status ?? undefined}
                                onclick={() => {
                                    if (char.type === "normal") {
                                        changeChar(char.chaId, { reseter });
                                    }
                                }}
                                onkeydown={(e) => {
                                    if (e.key === "Enter") {
                                        if (char.type === "normal") {
                                            changeChar(char.chaId, { reseter });
                                        }
                                    }
                                }}
                            >
                                {#if char.type === "normal"}
                                    <LazyCharImage path={img} type="plain" thumb={256}>
                                        {#snippet children(image)}
                                            <SidebarAvatar
                                                src={img ? image : "/none.webp"}
                                                size="56"
                                                rounded={IconRounded}
                                                {name}
                                                chaId={char.chaId}
                                            />
                                        {/snippet}
                                    </LazyCharImage>
                                {:else if char.type === "folder"}
                                    <LazyCharImage path={img} type="plain" thumb={256}>
                                        {#snippet children(image)}
                                            {#key char.color}
                                                {#key char.name}
                                                    <SidebarAvatar
                                                        src="slot"
                                                        size="56"
                                                        rounded={IconRounded}
                                                        bordered
                                                        {name}
                                                        color={char.color}
                                                        backgroundimg={img ? image : ""}
                                                        oncontextmenu={(e) => {
                                                            e.preventDefault();
                                                            editingFolder = char.id;
                                                        }}
                                                        onClick={() => {
                                                            if (char.type !== "folder") {
                                                                return;
                                                            }
                                                            if (openFolders.includes(char.id)) {
                                                                openFolders.splice(openFolders.indexOf(char.id), 1);
                                                            } else {
                                                                openFolders.push(char.id);
                                                            }
                                                            openFolders = openFolders;
                                                        }}
                                                    >
                                                        {#if settings.ui.showFolderName}
                                                            <div class="h-full w-full flex justify-center items-center">
                                                                <span class="hyphens-auto truncate font-bold"
                                                                    >{char.name}</span
                                                                >
                                                            </div>
                                                        {:else if openFolders.includes(char.id) && !char.icon}
                                                            <FolderOpenIcon />
                                                        {:else}
                                                            {@const Icon =
                                                                folderIcons[char.icon ?? "folder"] ??
                                                                folderIcons.folder}
                                                            <Icon />
                                                        {/if}
                                                    </SidebarAvatar>
                                                {/key}
                                            {/key}
                                        {/snippet}
                                    </LazyCharImage>
                                {/if}
                                {#if status}
                                    <ChatStatusBadge
                                        {status}
                                        label={statusLabel}
                                        count={statusCount}
                                        health={statusHealth}
                                    />
                                {/if}
                            </div>
                        </div>
                        {#if char.type === "folder" && openFolders.includes(char.id)}
                            {#key char.color}
                                <div class="p-1 flex flex-col items-center py-1 mt-1 rounded-lg relative">
                                    <div
                                        class="absolute top-0 left-1 border border-selected w-full h-full rounded-lg z-0 {char.color ===
                                        'red'
                                            ? 'bg-red-700/20'
                                            : char.color === 'yellow'
                                              ? 'bg-yellow-700/20'
                                              : char.color === 'green'
                                                ? 'bg-green-700/20'
                                                : char.color === 'blue'
                                                  ? 'bg-blue-700/20'
                                                  : char.color === 'indigo'
                                                    ? 'bg-indigo-700/20'
                                                    : char.color === 'purple'
                                                      ? 'bg-purple-700/20'
                                                      : char.color === 'pink'
                                                        ? 'bg-pink-700/20'
                                                        : 'bg-darkbg/20'}"
                                    ></div>
                                    <div
                                        class="h-4 min-h-4 w-14 relative z-10"
                                        role="listitem"
                                        ondragover={(e) => {
                                            if (!getCurrentSidebarDrag(e)) {
                                                return;
                                            }
                                            e.preventDefault();
                                            e.stopPropagation();
                                            e.dataTransfer.dropEffect = "move";
                                            e.currentTarget.classList.add("bg-green-500");
                                        }}
                                        ondragleave={(e) => {
                                            e.currentTarget.classList.remove("bg-green-500");
                                        }}
                                        ondrop={(e) => {
                                            const drag = getCurrentSidebarDrag(e);
                                            if (!drag) {
                                                return;
                                            }
                                            e.preventDefault();
                                            e.stopPropagation();
                                            e.currentTarget.classList.remove("bg-green-500");
                                            try {
                                                if (char.type === "folder") {
                                                    inserter(drag, { index: 0, folder: char.id });
                                                }
                                            } finally {
                                                clearCurrentDrag();
                                            }
                                        }}
                                        ondragenter={preventAll}
                                    ></div>
                                    {#each char.folder as char2}
                                        {@const memberStatus = characterStatuses.get(char2.chaId)}
                                        {@const memberCount = memoryCountOf(memberStatus ?? null, [char2.chaId])}
                                        {@const memberHealth =
                                            memberStatus === "health"
                                                ? groupHealthState(healthStates, [char2.chaId])
                                                : null}
                                        {@const memberStatusLabel = memberStatus
                                            ? chatStatusLabel(memberStatus, char2.name, memberCount, memberHealth)
                                            : ""}
                                        {@const memberImg = char2.img ?? ""}
                                        {@const memberName = memberStatus
                                            ? `${char2.name} · ${memberStatusLabel}`
                                            : char2.name}
                                        <div
                                            class="group relative flex items-center px-2 z-10"
                                            role="listitem"
                                            draggable="true"
                                            use:sidebarTouchDrag
                                            ondragstart={(e) => {
                                                if (char.type === "folder") {
                                                    avatarDragStart({ index: char2.orderIndex, folder: char.id }, e);
                                                }
                                            }}
                                            ondragend={clearCurrentDrag}
                                            ondragover={avatarDragOver}
                                            ondrop={(e) => {
                                                if (char.type === "folder") {
                                                    avatarDrop({ index: char2.orderIndex, folder: char.id }, e);
                                                }
                                            }}
                                            ondragenter={preventAll}
                                        >
                                            <SidebarIndicator isActive={currentCharacter?.chaId === char2.chaId} />
                                            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                                            <div
                                                class="relative"
                                                role="button"
                                                tabindex="0"
                                                aria-label={memberStatus ? memberName : undefined}
                                                data-risu-chat-status={memberStatus}
                                                onclick={() => {
                                                    if (char2.type === "normal") {
                                                        changeChar(char2.chaId, { reseter });
                                                    }
                                                }}
                                                onkeydown={(e) => {
                                                    if (e.key === "Enter") {
                                                        if (char2.type === "normal") {
                                                            changeChar(char2.chaId, { reseter });
                                                        }
                                                    }
                                                }}
                                            >
                                                <LazyCharImage path={memberImg} type="plain" thumb={256}>
                                                    {#snippet children(image)}
                                                        <SidebarAvatar
                                                            src={memberImg ? image : "/none.webp"}
                                                            size="56"
                                                            rounded={IconRounded}
                                                            name={memberName}
                                                            chaId={char2.chaId}
                                                        />
                                                    {/snippet}
                                                </LazyCharImage>
                                                {#if memberStatus}
                                                    <ChatStatusBadge
                                                        status={memberStatus}
                                                        label={memberStatusLabel}
                                                        count={memberCount}
                                                        health={memberHealth}
                                                    />
                                                {/if}
                                            </div>
                                        </div>
                                        <div
                                            class="h-4 min-h-4 w-14 relative z-20"
                                            role="listitem"
                                            ondragover={(e) => {
                                                if (!getCurrentSidebarDrag(e)) {
                                                    return;
                                                }
                                                e.preventDefault();
                                                e.stopPropagation();
                                                e.dataTransfer.dropEffect = "move";
                                                e.currentTarget.classList.add("bg-green-500");
                                            }}
                                            ondragleave={(e) => {
                                                e.currentTarget.classList.remove("bg-green-500");
                                            }}
                                            ondrop={(e) => {
                                                const drag = getCurrentSidebarDrag(e);
                                                if (!drag) {
                                                    return;
                                                }
                                                e.preventDefault();
                                                e.stopPropagation();
                                                e.currentTarget.classList.remove("bg-green-500");
                                                try {
                                                    if (char.type === "folder") {
                                                        inserter(drag, {
                                                            index: char2.orderIndex + 1,
                                                            folder: char.id,
                                                        });
                                                    }
                                                } finally {
                                                    clearCurrentDrag();
                                                }
                                            }}
                                            ondragenter={preventAll}
                                        ></div>
                                    {/each}
                                </div>
                            {/key}
                        {/if}
                        <div
                            class="h-4 min-h-4 w-14"
                            role="listitem"
                            ondragover={(e) => {
                                if (!getCurrentSidebarDrag(e)) {
                                    return;
                                }
                                e.preventDefault();
                                e.stopPropagation();
                                e.dataTransfer.dropEffect = "move";
                                e.currentTarget.classList.add("bg-green-500");
                            }}
                            ondragleave={(e) => {
                                e.currentTarget.classList.remove("bg-green-500");
                            }}
                            ondrop={(e) => {
                                const drag = getCurrentSidebarDrag(e);
                                if (!drag) {
                                    return;
                                }
                                e.preventDefault();
                                e.stopPropagation();
                                e.currentTarget.classList.remove("bg-green-500");
                                try {
                                    inserter(drag, { index: char.orderIndex + 1 });
                                } finally {
                                    clearCurrentDrag();
                                }
                            }}
                            ondragenter={preventAll}
                        ></div>
                    {/each}
                    <div
                        class="flex flex-col items-center gap-2 px-2 risu-sidebar-add"
                        class:risu-round-icons={IconRounded}
                    >
                        <BaseRoundedButton
                            onClick={async () => {
                                addCharacter({ reseter });
                            }}
                            ><svg viewBox="0 0 24 24" width="1.2em" height="1.2em"
                                ><path
                                    fill="none"
                                    stroke="currentColor"
                                    stroke-linecap="round"
                                    stroke-linejoin="round"
                                    stroke-width="2"
                                    d="M12 6v6m0 0v6m0-6h6m-6 0H6"
                                /></svg
                            ></BaseRoundedButton
                        >
                    </div>
                </div>
                {#if settings.ui.hamburgerButtonBottom}
                    <div class="border-t border-t-selected w-full relative text-white">
                        {#if menuMode === 1}
                            <div
                                class="absolute bottom-full w-20 min-w-20 flex border-t-selected border-t bg-bgcolor flex-col items-center pt-2 rounded-t-md z-20 pb-2 risu-sidebar-popout"
                            >
                                <BarIcon
                                    onClick={() => {
                                        if ($settingsOpen) {
                                            reseter();
                                            settingsOpen.set(false);
                                        } else {
                                            reseter();
                                            settingsOpen.set(true);
                                        }
                                    }}><Settings /></BarIcon
                                >
                                <div class="mt-2"></div>
                                <BarIcon
                                    onClick={() => {
                                        reseter();
                                        selectCharacter(null);
                                        PlaygroundStore.set(0);
                                        OpenRealmStore.set(false);
                                    }}><HomeIcon /></BarIcon
                                >
                                <div class="mt-2"></div>
                                <BarIcon
                                    onClick={() => {
                                        reseter();
                                        if (currentCharacter === undefined && $PlaygroundStore !== 0) {
                                            PlaygroundStore.set(0);
                                            return;
                                        }
                                        selectCharacter(null);
                                        PlaygroundStore.set(1);
                                    }}><ShellIcon /></BarIcon
                                >
                                {#each additionalHamburgerMenu as menu}
                                    <div class="mt-2"></div>
                                    <BarIcon
                                        onClick={() => {
                                            reseter();
                                            menu.callback();
                                        }}
                                    >
                                        <PluginDefinedIcon ico={menu} />
                                    </BarIcon>
                                {/each}
                                <div class="mt-2"></div>
                                <BarIcon
                                    onClick={() => {
                                        reseter();
                                        openGrid();
                                    }}><LayoutGridIcon /></BarIcon
                                >
                            </div>
                        {/if}
                    </div>
                    <button
                        class="flex h-8 min-h-8 w-14 min-w-14 cursor-pointer text-white mb-2 mt-2 items-center justify-center rounded-md bg-textcolor2 transition-colors hover:bg-blue-500 risu-sidebar-menu"
                        onclick={() => {
                            menuMode = 1 - menuMode;
                        }}
                        ><ListIcon />
                    </button>
                {/if}
            </div>
        {/if}
        <div
            class="setting-area h-full flex-col overflow-y-auto overflow-x-hidden bg-darkbg py-6 text-textcolor max-h-full"
            class:w-96={$sideBarSize === 0}
            class:w-110={$sideBarSize === 1}
            class:w-124={$sideBarSize === 2}
            class:w-138={$sideBarSize === 3}
            class:min-w-96={!$DynamicGUI && $sideBarSize === 0}
            class:min-w-110={!$DynamicGUI && $sideBarSize === 1}
            class:min-w-124={!$DynamicGUI && $sideBarSize === 2}
            class:min-w-138={!$DynamicGUI && $sideBarSize === 3}
            class:px-2={$DynamicGUI}
            class:px-4={!$DynamicGUI}
            style:--sidebar-gutter={$DynamicGUI ? "0.5rem" : "1rem"}
            class:hidden
            class:flex={!hidden}
        >
            <button
                class="flex w-full justify-end text-textcolor"
                onclick={async () => {
                    if ($sideBarClosing) {
                        return;
                    }
                    $sideBarClosing = true;
                }}
            >
                <!-- <button class="border-none bg-transparent p-0 text-textcolor"><X /></button> -->
            </button>
            {#if currentCharacter === undefined || $settingsOpen}
                <div>
                    <h1 class="text-xl">{language.welcomeToRisuai}</h1>
                    <span class="text-xs text-textcolor2">{language.selectBotToStartChatting}</span>
                </div>
            {:else if currentCharacter?.chaId === "§playground"}
                <SideChatList chara={currentCharacter} />
            {:else}
                <div
                    class="w-full h-8 min-h-8 border-l border-b border-r border-selected relative bottom-6 rounded-b-md flex risu-sidebar-tabs"
                >
                    <button
                        onclick={() => {
                            devTool = false;
                            botMakerMode.set(false);
                        }}
                        class="grow border-r border-r-selected rounded-bl-md"
                        class:text-textcolor2={$botMakerMode || devTool}>{language.Chat}</button
                    >
                    <button
                        onclick={() => {
                            devTool = false;
                            botMakerMode.set(true);
                        }}
                        class="grow rounded-br-md"
                        class:text-textcolor2={!$botMakerMode || devTool}>{language.character}</button
                    >
                    {#if settings.ui.enableDevTools}
                        <button
                            onclick={() => {
                                devTool = true;
                            }}
                            class="border-l border-l-selected rounded-br-md px-1"
                            class:text-textcolor2={!devTool}
                        >
                            <WrenchIcon size={18} />
                        </button>
                    {/if}
                </div>
                {#if devTool}
                    {#if devToolScreen.component}
                        <devToolScreen.component />
                    {/if}
                {:else if $botMakerMode}
                    {#if characterEditor.component}
                        <characterEditor.component />
                    {/if}
                {:else if selection.chatOpen}
                    <OpenChatPanel />
                {:else}
                    <SideChatList chara={currentCharacter} />
                {/if}
            {/if}
        </div>
    </div>
</div>

{#if $DynamicGUI}
    <div
        role="button"
        tabindex="0"
        class="sidebar-dismiss-area h-full"
        class:hidden
        onclick={() => {
            if ($sideBarClosing) {
                return;
            }
            $sideBarClosing = true;
        }}
        onkeydown={(e) => {
            if (e.key === "Enter") {
                e.currentTarget.click();
            }
        }}
        class:sidebar-dark-animation={!$sideBarClosing}
        class:sidebar-dark-close-animation={$sideBarClosing}
    ></div>
{/if}

{#if editingFolder}
    <FolderSettings id={editingFolder} onclose={() => (editingFolder = null)} />
{/if}

<style>
    .sidebar-layout-slot {
        --sidebar-rail-size: 5rem;
        /* themes that put margins around the two panels set --sidebar-gutter-size to their sum */
        --sidebar-natural-size: calc(var(--sidebar-size) + var(--sidebar-rail-size) + var(--sidebar-gutter-size, 0rem));
        --sidebar-total-size: var(--sidebar-natural-size);
        width: var(--sidebar-total-size);
        min-width: var(--sidebar-total-size);
    }

    .sidebar-motion-panel {
        width: var(--sidebar-total-size);
        min-width: var(--sidebar-total-size);
    }

    .dynamic-sidebar-slot {
        --sidebar-dismiss-size: 3rem;
        --sidebar-total-size: min(var(--sidebar-natural-size), calc(100vw - var(--sidebar-dismiss-size)));
    }

    @keyframes sidebar-slot-open {
        from {
            width: 0;
            min-width: 0;
        }
        to {
            width: var(--sidebar-total-size);
            min-width: var(--sidebar-total-size);
        }
    }

    @keyframes sidebar-slot-close {
        from {
            width: var(--sidebar-total-size);
            min-width: var(--sidebar-total-size);
        }
        to {
            width: 0;
            min-width: 0;
        }
    }

    @keyframes sidebar-panel-open {
        from {
            transform: translateX(-100%);
        }
        to {
            transform: translateX(0);
        }
    }

    @keyframes sidebar-panel-close {
        from {
            transform: translateX(0);
        }
        to {
            transform: translateX(-100%);
        }
    }

    @keyframes sidebar-dim-open {
        from {
            opacity: 0;
        }
        to {
            opacity: 1;
        }
    }

    @keyframes sidebar-dim-close {
        from {
            opacity: 1;
        }
        45%,
        to {
            opacity: 0;
        }
    }

    .risu-sidebar-slot:not(.dynamic-sidebar-slot) {
        animation: sidebar-slot-open var(--risu-animation-speed) ease;
    }

    .risu-sidebar-slot:not(.dynamic-sidebar-slot) .sidebar-motion-panel {
        animation: sidebar-panel-open var(--risu-animation-speed) ease;
    }

    .risu-sidebar-slot-close:not(.dynamic-sidebar-slot) {
        animation: sidebar-slot-close var(--risu-animation-speed) ease forwards;
    }

    .risu-sidebar-slot-close:not(.dynamic-sidebar-slot) .sidebar-motion-panel {
        animation: sidebar-panel-close var(--risu-animation-speed) ease forwards;
    }

    .dynamic-sidebar-slot {
        position: absolute;
        inset: 0 auto 0 0;
        z-index: 1;
        overflow: hidden;
    }

    .dynamic-sidebar-slot.risu-sidebar-slot {
        animation: sidebar-panel-open var(--risu-animation-speed) ease;
    }

    .dynamic-sidebar-slot.risu-sidebar-slot-close {
        animation: sidebar-panel-close var(--risu-animation-speed) ease forwards;
    }

    .sidebar-dismiss-area {
        position: absolute;
        inset: 0;
        z-index: 0;
        min-width: 0;
        background-color: rgba(0, 0, 0, 0.35);
        touch-action: manipulation;
        will-change: opacity;
    }

    .sidebar-dark-animation {
        animation: sidebar-dim-open var(--risu-animation-speed) ease;
        opacity: 1;
    }

    .sidebar-dark-close-animation {
        animation: sidebar-dim-close var(--risu-animation-speed) ease forwards;
        opacity: 0;
    }
</style>
