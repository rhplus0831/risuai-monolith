<script lang="ts">
    import { backdropDismiss } from "src/ts/gui/backdropDismiss";
    import { untrack } from "svelte";
    import { requestMessageJump } from "src/ts/messageSearch.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { get } from "svelte/store";
    import { XIcon, TrashIcon, PencilIcon, BookOpenCheckIcon, BookLockIcon, ArrowRightIcon } from "@lucide/svelte";
    import Chat from "../ChatScreens/Chat.svelte";
    import RemoteMediaBanner from "../ChatScreens/RemoteMediaBanner.svelte";
    import { getCharImage } from "src/ts/characters";
    import { getUserName, getUserIcon } from "src/ts/util";
    import { createSimpleCharacter, bookmarkListOpen } from "src/ts/stores.svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertInput, alertError, doingAlert, terminalNotice } from "src/ts/alert";
    import { topBindingLayer } from "src/ts/gui/dialogLayers";
    import { setChatOpen } from "src/ts/storage/selection.svelte";
    import type { DeepReadonly, Message } from "src/ts/storage/database.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        currentChatRef,
        chatRef,
        chatInstallVersion,
        chatWindow,
        ensureFullChatLoaded,
        isChatStreamedHere,
        ensureChatWindowLoaded,
        heldMessageById,
        messagePositionOf,
        loadChatMessageRows,
        pinChat,
        findChat,
        isActiveChat,
        isStreamingMessage,
        mergeChatMeta,
        patchChatList,
        selectedChat,
    } from "src/ts/storage/chatStore.svelte";

    // The open chat's card: a chat pinned to a character version shows its snapshot's name, image, and scripts.
    const currentCharacter = $derived.by(() => {
        const character = effectiveCharacter();
        return character?.type === "character" ? character : undefined;
    });
    const close = () => ($bookmarkListOpen = false);
    const currentChat = $derived(selectedChat());
    const simpleChar = $derived(createSimpleCharacter(currentCharacter));
    const avatarThumb: 512 | undefined = $derived(settings.ui.theme === "cardboard" ? undefined : 512);

    $effect(() => {
        const ref = currentChatRef();
        const ids = currentChat?.bookmarks;
        if (!currentCharacter || !ref || !ids?.length) return;
        chatInstallVersion(ref);
        const release = pinChat(ref);
        untrack(() => void loadChatMessageRows(ref, ids).catch(alertError));
        return release;
    });

    const bookmarkedMessages = $derived.by(() => {
        if (!currentCharacter || !currentChat || !currentChat.bookmarks?.length) return [];

        const ref = chatRef(currentCharacter, currentChat);

        return [...new Set(currentChat.bookmarks)].flatMap((id) => {
            const message = heldMessageById(ref, id, "preview");
            if (!message) return [];
            const originalIndex = messagePositionOf(ref, id);
            return [{ message, originalIndex, chatRef: ref, chatId: id }];
        });
    });

    let expandedBookmarks = $state(new Set<string>());
    let expandAll = $state(false);

    function closeOnEscape(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
        if (doingAlert() || get(terminalNotice) !== null || topBindingLayer() !== null) return;
        event.stopPropagation();
        event.preventDefault();
        close();
    }

    // A local stream must keep its window. The bookmark list already holds preview text by id.
    async function preparePreview() {
        const ref = currentChatRef();
        if (!ref) return false;
        if (!isChatStreamedHere(ref)) {
            try {
                await ensureFullChatLoaded(ref);
            } catch {
                if (!isChatStreamedHere(ref)) {
                    alertError(language.chatLoadFailed.replace("{0}", language.chatUnavailable));
                    return false;
                }
            }
        }
        const current = currentChatRef();
        return current?.chaId === ref.chaId && current.chatId === ref.chatId;
    }

    async function toggleExpand(chatId: string) {
        if (!(await preparePreview())) return;
        if (expandAll) {
            expandAll = false;
            const allIds = bookmarkedMessages.map((m) => m.chatId);
            const newSet = new Set(allIds);
            newSet.delete(chatId);
            expandedBookmarks = newSet;
        } else {
            const newSet = new Set(expandedBookmarks);
            if (newSet.has(chatId)) {
                newSet.delete(chatId);
            } else {
                newSet.add(chatId);
            }
            expandedBookmarks = newSet;
        }
    }

    async function toggleExpandAll() {
        if (!(await preparePreview())) return;
        expandAll = !expandAll;
        if (expandAll) {
            expandedBookmarks.clear();
        }
    }

    async function editName(chatId: string) {
        // The chat is captured before the dialog, so a chat switch cannot redirect the rename.
        const ref = currentChatRef();
        const chat = ref ? findChat(ref) : undefined;
        const newName = await alertInput(language.bookmarkAskNameOrCancel, [], chat?.bookmarkNames?.[chatId] || "");
        if (!ref || !newName || newName.trim() === "" || !isActiveChat(ref)) return;
        // Loaded again: the dialog may have outlasted the chat's stay in memory (another chat selected).
        const current = await ensureChatWindowLoaded(ref);
        // The chat can have gone to the trash, or the bookmark been removed, while the dialog was open.
        if (!current || !isActiveChat(ref) || !current.bookmarks?.includes(chatId)) return;
        // Only this name is sent, so names another tab changed meanwhile stay.
        mergeChatMeta(ref, "bookmarkNames", { [chatId]: newName });
    }

    async function removeBookmark(chatId: string) {
        const ref = currentChatRef();
        let chat = ref ? findChat(ref) : undefined;
        if (!ref || !chat || !isActiveChat(ref)) {
            return;
        }
        const name = chat.bookmarkNames?.[chatId];
        if (name) {
            if (!(await alertConfirm(language.bookmarkRemoveConfirm(name)))) return;
            // Loaded and checked again, as after the name dialog.
            chat = await ensureChatWindowLoaded(ref);
            if (!chat || !isActiveChat(ref)) return;
        }
        if (chat.bookmarks?.includes(chatId)) {
            // Only this bookmark and its name are sent, so those another tab changed meanwhile stay.
            patchChatList(ref, "bookmarks", [], [chatId]);
            mergeChatMeta(ref, "bookmarkNames", {}, [chatId]);
        }
    }

    function goToChat(id: string) {
        // The list can be opened from the closed chat (the chat list's toolbar): the jump opens it.
        setChatOpen(true);
        const ref = currentChatRef();
        if (ref) requestMessageJump(ref, id);
        close();
    }
</script>

<svelte:document onkeydowncapture={closeOnEscape} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed top-0 left-0 w-full h-full z-30 bg-black/50 flex justify-center items-center"
    {@attach backdropDismiss(() => close())}
    onkeydown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            close();
        }
    }}
>
    <div class="bg-darkbg p-3 rounded-md flex flex-col max-w-4xl w-full max-h-[90%] overflow-y-auto">
        <div class="flex items-center text-textcolor mb-4">
            <h2 class="text-xl font-bold">{language.bookmarks}</h2>
            <div class="ml-auto flex items-center gap-2">
                <button
                    class="text-textcolor2 hover:text-green-500"
                    onclick={toggleExpandAll}
                    title={expandAll ? language.collapseAll : language.expandAll}
                >
                    {#if expandAll}
                        <BookLockIcon size={20} />
                    {:else}
                        <BookOpenCheckIcon size={20} />
                    {/if}
                </button>
                <button class="text-textcolor2 hover:text-green-500" onclick={close}>
                    <XIcon size={24} />
                </button>
            </div>
        </div>

        {#if currentCharacter}<RemoteMediaBanner chaId={currentCharacter.chaId} />{/if}
        {#if bookmarkedMessages.length === 0}
            <p class="text-textcolor2">{language.noBookmarks}</p>
        {:else}
            <div class="flex flex-col gap-2">
                {#each bookmarkedMessages as msg (JSON.stringify([msg.chatRef.chaId, msg.chatRef.chatId, msg.chatId]))}
                    <div class="border border-darkborderc rounded-lg">
                        <div
                            class="flex items-center p-3 cursor-pointer hover:bg-selected transition-colors"
                            onclick={() => toggleExpand(msg.chatId)}
                            onkeydown={(e) => e.key === "Enter" && toggleExpand(msg.chatId)}
                            role="button"
                            tabindex="0"
                        >
                            <span class="grow text-left truncate"
                                >{currentChat?.bookmarkNames?.[msg.chatId] ||
                                    msg.message.data.substring(0, 30) + "..."}</span
                            >
                            <div class="shrink-0 flex items-center gap-2 ml-2">
                                <button
                                    class="text-textcolor2 hover:text-blue-500"
                                    title={language.goToChat}
                                    onclick={(e) => {
                                        e.stopPropagation();
                                        goToChat(msg.chatId);
                                    }}
                                >
                                    <ArrowRightIcon size={20} />
                                </button>
                                <button
                                    class="text-textcolor2 hover:text-green-500"
                                    onclick={(e) => {
                                        e.stopPropagation();
                                        editName(msg.chatId);
                                    }}
                                >
                                    <PencilIcon size={16} />
                                </button>
                                <button
                                    class="text-textcolor2 hover:text-red-500"
                                    onclick={(e) => {
                                        e.stopPropagation();
                                        removeBookmark(msg.chatId);
                                    }}
                                >
                                    <TrashIcon size={16} />
                                </button>
                            </div>
                        </div>

                        {#if expandAll || expandedBookmarks.has(msg.chatId)}
                            <div class="p-1 border-t border-darkborderc">
                                {#if msg.originalIndex < 0}
                                    <!-- A detached preview has no transcript position for CBS or row actions. -->
                                    <div class="p-2 text-textcolor whitespace-pre-wrap break-words">
                                        {msg.message.data}
                                    </div>
                                {:else}
                                    <Chat
                                        chatRef={msg.chatRef}
                                        bookmarkMessageId={msg.chatId}
                                        streamingOverride={isStreamingMessage(msg.chatRef, msg.chatId)}
                                        idx={msg.originalIndex}
                                        absoluteChatIndex={(chatWindow(msg.chatRef)?.startIndex ?? 0) +
                                            msg.originalIndex}
                                        message={msg.message.data}
                                        name={msg.message.role === "user" ? getUserName() : currentCharacter.name}
                                        img={msg.message.role === "user"
                                            ? getCharImage(getUserIcon(), "css", avatarThumb)
                                            : getCharImage(currentCharacter.image, "css", avatarThumb)}
                                        role={msg.message.role}
                                        messageGenerationInfo={msg.message.generationInfo}
                                        rerollIcon={false}
                                        largePortrait={currentCharacter.largePortrait}
                                        character={simpleChar}
                                        isLastMemory={false}
                                    />
                                {/if}
                            </div>
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>
