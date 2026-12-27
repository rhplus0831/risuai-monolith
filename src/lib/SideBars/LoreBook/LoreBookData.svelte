<script lang="ts">
    import { selectedCharacter } from "src/ts/storage/characterStore.svelte";
    import { chatFollowsHead, settledEffectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { localLoreDraft, useLocalLoreDraft } from "src/ts/storage/localLoreDraft.svelte";
    import { DetachedWrapperError, recordValueIdentity } from "src/ts/storage/records.svelte";
    import { getContext } from "svelte";
    import { XIcon, LinkIcon, SunIcon, BookCopyIcon, FolderIcon, FolderOpen, PlusIcon } from "@lucide/svelte";
    import { v4 } from "uuid";
    import { language } from "../../../lang";
    import { type loreBook } from "../../../ts/storage/database.svelte";
    import {
        chatOwnerToken,
        currentChatRef,
        ensureChatWindowLoaded,
        findChat,
        pinChat,
        selectedChat,
        setChatMeta,
    } from "../../../ts/storage/chatStore.svelte";
    import { loreWriteFenced } from "src/ts/storage/chatFieldDraft.svelte";
    import { alertConfirm, alertError, alertMd } from "../../../ts/alert";
    import Check from "../../UI/GUI/CheckInput.svelte";
    import TextInput from "../../UI/GUI/TextInput.svelte";
    import LoreEntryFields from "./LoreEntryFields.svelte";
    import LoreBookList, {
        captureRemovalPlan,
        folderKey,
        LORE_SELECTION,
        type LoreBookRemovalPlan,
        type LoreSelection,
        useLoreLinks,
    } from "./LoreBookList.svelte";

    /**
     * One lorebook row (an entry, a folder with its nested list, or a chat's `child` link) and its open body.
     * `activateLocally` adds or re-enables a live `mode: "child"` link in the chat's local lore draft, independent
     * of its frozen overrides. A pinned chat can link only an id its loaded snapshot holds. The checkbox shows
     * active links and unchecking removes only `mode: "child"` links with the entry's id, so
     * a plain chat entry that kept the same id (an import) is neither shown as linked nor deleted. Off wins over a
     * local activation: an off override (`offOverrideIds`, `shared/lore/overrides.ts`) shows its notice under the
     * checkbox and on a `child` row. The checkbox is disabled, and a change refused before any write (the entry's id
     * included), while a send or job runs in the selected chat (`loreWriteFenced`). An inactive keyless link can
     * also be enabled on its chat row when the settled card holds the parent and the chat leaves it on. This works
     * even when only the pinned snapshot holds the parent.
     *
     * `locked` (the row belongs to a chat's lore under that fence) disables every write control of the row and its
     * folder list, and opening the row writes nothing.
     *
     * A folder without a key (`folderKey`) owns no entries: it shows no nested list, and its `+` button gives
     * it a key before adding the first entry.
     *
     * Delete captures the entry's identity (`recordValueIdentity`) and primitives, whether a folder's members
     * (`folder` equal to its key) stay in another folder (`folderShared`), the ids that go (`idsLostWith`), whether
     * it is in the selected character's `globalLore`, the chat ref, and the owner token before either dialog. A
     * character entry whose ids the captured chat links (`child`) while the chat follows its head
     * (`chatFollowsHead`) is not removed while that chat is fenced: the click is refused before the dialogs when the
     * selected chat shows such a link, and again after them, once `ensureChatWindowLoaded` has the pinned chat and
     * the owner token and head-following state still hold; otherwise `onRemove` (verifying the captured identity)
     * and the removal of the matching links in one `setChatMeta` run together. A pinned chat, a chat that fails to
     * load, or a replaced owner leaves pinned or unrelated chat links untouched. A chat-local row (a child link or a
     * nested folder member included) is removed only through its list's draft, with no separate id cascade.
     */

    interface Props {
        value: loreBook;
        /** `plan`: confirmed sharing, removed entry identities, and lost ids revalidated before mutation. */
        onRemove?: (expectedIdentity: symbol | null, plan?: LoreBookRemovalPlan) => boolean | void;
        onClose?: (isDetail?: boolean) => void;
        onOpen?: (isDetail?: boolean) => void;
        onFolderActive?: (active: boolean) => void;
        idx: number;
        externalLoreBooks?: loreBook[];
        idgroup: string;
        isOpen?: boolean;
        /** The list's filter shows this folder expanded: shown open, its toggle does nothing. */
        forceOpen?: boolean;
        /** The list's filter hides this row (it stays mounted, keeping its state). */
        hidden?: boolean;
        ancestorHidden?: boolean;
        openFolders?: number;
        isLastInContainer?: boolean;
        /** The row belongs to a chat's lore while a send or job runs in it: its write controls are disabled. */
        locked?: boolean;
    }

    let {
        value = $bindable(),
        onRemove = () => {},
        onClose = (isDetail = true) => {},
        onOpen = (isDetail = true) => {},
        onFolderActive = (active) => {},
        idx,
        externalLoreBooks = $bindable(),
        idgroup,
        isOpen = false,
        forceOpen = false,
        hidden = false,
        ancestorHidden = false,
        openFolders = 0,
        isLastInContainer = false,
        locked = false,
    }: Props = $props();

    const selection = getContext<LoreSelection | undefined>(LORE_SELECTION);
    let open = $derived(isOpen);
    const shownOpen = $derived(open || forceOpen);

    const links = useLoreLinks();
    // The selected chat's lore is fenced: the local activation checkbox writes it from any tab.
    const chatFenced = $derived.by(() => {
        const ref = currentChatRef();
        return ref !== null && loreWriteFenced(ref);
    });

    function hasLinkParent(book: loreBook) {
        if (!book.id || !settledEffectiveCharacter()) return false;
        const parent = links.parent(book.id);
        return !!parent && parent.mode !== "folder" && parent.mode !== "child";
    }
    function canActivateLocally(book: loreBook) {
        const ref = currentChatRef();
        if (!ref || !selectedChat() || !selectedCharacter()?.globalLore?.includes(book)) return false;
        return chatFollowsHead(ref) || hasLinkParent(book);
    }
    function canEnableChild(book: loreBook) {
        if (book.mode !== "child" || book.alwaysActive || book.key || !book.id) return false;
        const ref = currentChatRef();
        return (
            !!ref &&
            localLoreDraft.key === `${ref.chaId}\u0000${ref.chatId}` &&
            localLoreDraft.value.includes(book) &&
            hasLinkParent(book) &&
            !links.isOff(book.id)
        );
    }
    function isLocallyActivated(book: loreBook) {
        // Activation skips a keyless link when its always-active flag is off.
        return (
            !!book.id &&
            selectedChat()?.localLore.some(
                (entry) => entry.mode === "child" && entry.id === book.id && (entry.alwaysActive || entry.key),
            )
        );
    }
    function activateLocally(book: loreBook) {
        if (!book.id) book.id = v4();
        const localLore = useLocalLoreDraft().value;
        const link = localLore.find((entry) => entry.mode === "child" && entry.id === book.id);
        if (link) {
            link.alwaysActive = true;
            return;
        }

        const childLore: loreBook = {
            key: "",
            comment: "",
            content: "",
            mode: "child",
            insertorder: 100,
            alwaysActive: true,
            secondkey: "",
            selective: false,
            id: book.id,
        };
        localLore.push(childLore);
    }
    function deactivateLocally(book: loreBook) {
        if (!book.id) return;
        const draft = useLocalLoreDraft();
        if (draft.value.some((e) => e.mode === "child" && e.id === book.id)) {
            draft.value = draft.value.filter((e) => e.mode !== "child" || e.id !== book.id);
        }
    }
    function toggleLocalActive(check: boolean, book: loreBook) {
        if (!canActivateLocally(book)) return;
        const ref = currentChatRef();
        if (ref && loreWriteFenced(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        if (check) {
            activateLocally(book);
        } else {
            deactivateLocally(book);
        }
    }
    function captureIdentity(book: loreBook): symbol | null {
        try {
            return recordValueIdentity(book);
        } catch (error) {
            if (error instanceof DetachedWrapperError) return null;
            throw error;
        }
    }
    function getParentLoreName(book: loreBook) {
        if (book.mode === "child") {
            // A chat's link names an entry of the card that chat uses.
            const value = links.parent(book.id);
            if (value) {
                return value.comment.length === 0
                    ? value.key.length === 0
                        ? "Unnamed Lore"
                        : value.key
                    : value.comment;
            }
        }
    }
</script>

<div
    class={"w-full flex flex-col risu-list-item " +
        (isLastInContainer
            ? "pb-0 mb-0 border-0" // Last item in container: no border
            : "pb-2 mb-2 border-b border-b-selected last:pb-0 last:mb-0 last:border-0")}
    class:no-sort={value.mode === "folder" && openFolders > 0}
    class:hidden
    data-risu-idx={idx}
    data-risu-idgroup={idgroup}
>
    <div class="flex items-center transition-colors w-full p-1 risu-list-row">
        {#if selection?.active() && value.mode !== "folder"}
            <input
                type="checkbox"
                class="mr-2 shrink-0 accent-selected"
                aria-label={language.loreBulk.selectEntry(
                    getParentLoreName(value) || value.comment || value.key || language.loreBulk.unnamedEntry,
                )}
                checked={selection.has(value)}
                onclick={(event) => event.stopPropagation()}
                onchange={(event) => selection.toggle(value, event.currentTarget.checked)}
            />
        {/if}
        {#if value.mode !== "child"}
            <button
                class="endflex valuer border-darkborderc flex items-center"
                onclick={() => {
                    if (forceOpen) return;
                    if (!locked) value.secondkey = value.secondkey ?? "";
                    if (!open) {
                        open = true;
                        onOpen(value.mode !== "folder"); // If not a folder, pass true
                    } else {
                        open = false;
                        onClose(value.mode !== "folder"); // If not a folder, pass true
                    }
                }}
            >
                {#if value.mode === "folder"}
                    {#if shownOpen}
                        <FolderOpen size={20} class="mr-1" />
                    {:else}
                        <FolderIcon size={20} class="mr-1" />
                    {/if}
                {/if}
                {#if value.mode === "folder"}
                    <span>{value.comment.length === 0 ? "Unnamed Folder" : value.comment}</span>
                {:else}
                    <span
                        >{value.comment.length === 0
                            ? value.key.length === 0
                                ? "Unnamed Lore"
                                : value.key
                            : value.comment}</span
                    >
                {/if}
            </button>
            <button
                class="mr-1 disabled:opacity-50 disabled:cursor-not-allowed"
                class:text-textcolor2={!value.alwaysActive}
                class:text-textcolor={value.alwaysActive}
                disabled={locked}
                onclick={async () => {
                    if (locked) return;
                    if (value.mode === "folder") {
                        onFolderActive(!value.alwaysActive);
                    }
                    value.alwaysActive = !value.alwaysActive;
                }}
            >
                {#if value.alwaysActive}
                    <SunIcon size={20} />
                {:else}
                    <LinkIcon size={20} />
                {/if}
            </button>
            <button
                class="valuer"
                disabled={locked}
                onclick={async () => {
                    if (locked) return;
                    const expectedIdentity = captureIdentity(value);
                    if (expectedIdentity === null) return;
                    // Keep only the entry's primitives, identity symbols, and the chat address across the dialogs.
                    const list = externalLoreBooks ?? [];
                    const captured = captureRemovalPlan(list, value);
                    if (!captured) return;
                    const { plan, memberCount } = captured;
                    const { shared, removedIds } = plan;
                    const isCharacterEntry = !!selectedCharacter()?.globalLore.includes(value);
                    const chatTarget = currentChatRef();
                    const chatOwner = chatTarget ? chatOwnerToken(chatTarget.chaId) : null;
                    const removeMessage = language.removeConfirm + (value.comment || "Unnamed Folder");
                    const isRemovedChild = (entry: Pick<loreBook, "id" | "mode">) =>
                        entry.mode === "child" && !!entry.id && removedIds.has(entry.id);
                    const cascades =
                        isCharacterEntry && removedIds.size > 0 && !!chatTarget && chatFollowsHead(chatTarget);
                    if (
                        cascades &&
                        chatTarget &&
                        loreWriteFenced(chatTarget) &&
                        (selectedChat()?.localLore ?? []).some(isRemovedChild)
                    ) {
                        alertError(language.chatGenerating);
                        return;
                    }
                    const unpin = cascades ? pinChat(chatTarget) : undefined;
                    try {
                        if (memberCount > 0) {
                            const question = shared ? language.sharedFolderRemoveConfirm : language.folderRemoveConfirm;
                            if (!(await alertConfirm(question))) return;
                        }
                        if (!(await alertConfirm(removeMessage))) return;
                        if (!cascades || !chatTarget) {
                            onRemove(expectedIdentity, plan);
                            return;
                        }

                        try {
                            await ensureChatWindowLoaded(chatTarget);
                        } catch (error) {
                            onRemove(expectedIdentity, plan);
                            alertError(error);
                            return;
                        }
                        const chat = findChat(chatTarget);
                        const localLore =
                            chat && chatOwnerToken(chatTarget.chaId) === chatOwner && chatFollowsHead(chatTarget)
                                ? (chat.localLore ?? [])
                                : [];
                        const linked = localLore.some(isRemovedChild);
                        // Refused before the entry goes: removing it alone would leave the chat's links behind.
                        if (linked && loreWriteFenced(chatTarget)) {
                            alertError(language.chatGenerating);
                            return;
                        }
                        if (!onRemove(expectedIdentity, plan) || !linked) return;
                        try {
                            setChatMeta(chatTarget, { localLore: localLore.filter((entry) => !isRemovedChild(entry)) });
                        } catch (error) {
                            alertError(error);
                        }
                    } finally {
                        unpin?.();
                    }
                }}
            >
                <XIcon size={20} />
            </button>
        {:else}
            <button class="endflex valuer border-darkborderc" onclick={() => alertMd(language.childLoreDesc)}>
                <BookCopyIcon size={20} class="mr-1" />
                <span>{getParentLoreName(value)}</span>
            </button>
            {#if canEnableChild(value)}
                <button
                    class="mr-1 flex items-center gap-1 rounded-md bg-darkbutton px-2 py-1 text-xs text-textcolor hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                    title={language.alwaysActiveInChat}
                    disabled={locked || chatFenced}
                    onclick={() => {
                        if (locked || chatFenced || !canEnableChild(value)) return;
                        value.alwaysActive = true;
                    }}
                >
                    <SunIcon size={16} />{language.enable}
                </button>
            {/if}
            <button
                class="valuer"
                disabled={locked}
                onclick={async () => {
                    if (locked) return;
                    const expectedIdentity = captureIdentity(value);
                    if (expectedIdentity === null) return;
                    const d = await alertConfirm(language.removeConfirm + getParentLoreName(value));
                    if (d) {
                        onRemove(expectedIdentity);
                    }
                }}
            >
                <XIcon size={20} />
            </button>
        {/if}
    </div>
    {#if value.mode === "child" && links.isOff(value.id)}
        <p class="text-xs text-textcolor2 mt-1">{language.chatLoreOverrides.linkOffNotice}</p>
    {/if}
    {#if shownOpen}
        {#if value.mode === "folder"}
            <div class="border-0 outline-hidden w-full mt-2 flex flex-col mb-2 risu-list-editor">
                <span class="text-textcolor mt-6 mb-2">{language.folderName}</span>
                <TextInput size="sm" disabled={locked} bind:value={value.comment} />

                {#if folderKey(value) !== null}
                    <div class="mt-4">
                        <LoreBookList
                            {externalLoreBooks}
                            {locked}
                            ancestorHidden={ancestorHidden || hidden}
                            showFolder={value.key}
                            onMemberOpen={() => {
                                if (open) return;
                                open = true;
                                onOpen(false);
                            }}
                        />
                    </div>
                {/if}

                <div class="mt-2 flex gap-1 risu-icon-row">
                    <button
                        class="text-textcolor2 hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={locked}
                        onclick={() => {
                            if (locked) return;
                            let key = folderKey(value);
                            if (key === null) {
                                // The prefix of `addLorebookFolder`: activation skips a folder row by it.
                                key = "\uf000folder:" + v4();
                                value.key = key;
                            }
                            externalLoreBooks.push({
                                key: "",
                                comment: "",
                                content: "",
                                mode: "normal",
                                bookVersion: 2,
                                insertorder: 100,
                                alwaysActive: true,
                                secondkey: "",
                                selective: false,
                                folder: key,
                            });
                        }}
                    >
                        <PlusIcon size={20} />
                    </button>
                </div>
            </div>
        {:else}
            <LoreEntryFields bind:value disabled={locked}>
                {#snippet localActivation()}
                    {#if !value.alwaysActive && settings.ui.localActivationInGlobalLorebook && canActivateLocally(value)}
                        <div class="flex items-center mt-2">
                            <Check
                                disabled={chatFenced}
                                check={isLocallyActivated(value)}
                                onChange={(check: boolean) => toggleLocalActive(check, value)}
                                name={language.alwaysActiveInChat}
                            />
                        </div>
                        {#if links.isOff(value.id)}
                            <p class="text-xs text-textcolor2 mt-1">{language.chatLoreOverrides.linkOffNotice}</p>
                        {/if}
                    {/if}
                {/snippet}
            </LoreEntryFields>
        {/if}
    {/if}
</div>

<style>
    .valuer:hover:not(:disabled) {
        color: rgba(16, 185, 129, 1);
        cursor: pointer;
    }

    .valuer:disabled {
        cursor: not-allowed;
        opacity: 0.5;
    }

    .endflex {
        display: flex;
        flex-grow: 1;
        cursor: pointer;
    }

    /* Styles for SortableJS drag-and-drop feedback */
    :global(.risu-chosen-item) {
        /* The item being dragged */
        padding-bottom: 0.5rem;
        margin-bottom: 0.5rem;
        border-bottom: 1px solid;
        border-bottom-color: var(--risu-theme-selected);
        opacity: 0.7;
    }

    :global(.risu-ghost-item) {
        /* The placeholder for the drop location */
        background-color: rgba(var(--risu-theme-selected-rgb), 0.2);
    }
</style>
