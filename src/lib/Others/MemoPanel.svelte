<script lang="ts">
    import { backdropDismiss } from "src/ts/gui/backdropDismiss";
    import { PencilIcon, PinIcon, PinOffIcon, PlusIcon, TrashIcon, XIcon } from "@lucide/svelte";
    import { onDestroy, onMount, setContext, untrack } from "svelte";
    import { get } from "svelte/store";
    import { MAX_CHAT_MEMO_TEXT } from "../../../shared/chatMemos.ts";
    import { memoPanelOpen } from "src/ts/screenVisibility";
    import { memoPanelSource } from "src/ts/gui/memoPanelSource.svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError, doingAlert, terminalNotice } from "src/ts/alert";
    import {
        addChatMemo,
        canAddChatMemo,
        chatMemoSourceLine,
        listChatMemos,
        removeChatMemo,
        saveChatMemo,
        setChatMemoPinned,
        type ChatMemoItem,
        type ChatMemoSourceLine,
        type ChatMemoWriteResult,
    } from "src/ts/chatMemos";
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
    import { topBindingLayer, topEscapeOwner, canRestoreLayerFocus } from "src/ts/gui/dialogLayers";
    import { requestMessageJump } from "src/ts/messageSearch.svelte";
    import { hostMode } from "src/ts/network/remoteHost";
    import { parseMarkdownSafe } from "src/ts/parser/parser.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import {
        createEditorDraftScope,
        draftScopeContext,
        useEditorDraft,
        restoreEditorDraft,
        sameDraft,
    } from "src/ts/gui/editorDrafts.svelte";
    import {
        currentChatRef,
        chatOwnerToken,
        chatWindow,
        chatInstallVersion,
        ensureChatMetaLoaded,
        loadChatMessageRows,
        pinChat,
    } from "src/ts/storage/chatStore.svelte";
    import { setChatOpen } from "src/ts/storage/selection.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { holdUnloadWarning } from "src/ts/storage/resourceSync.svelte";
    import { getUserName } from "src/ts/util";
    import CheckInput from "../UI/GUI/CheckInput.svelte";

    /** The selected chat's memo cards and detached editor, mounted by App over the transcript once loaded. */
    const ref = currentChatRef();
    // The open chat's card: a chat pinned to a character version names its snapshot's character.
    const currentCharacter = $derived(effectiveCharacter());
    const memos = $derived(ref ? listChatMemos(ref) : []);
    const metaReady = $derived(!chatWindow(ref)?.omittedMeta.includes("memos"));
    let hydratingMetadata = false;
    $effect(() => {
        if (metaReady || !ref || hydratingMetadata) return;
        hydratingMetadata = true;
        untrack(
            () =>
                void ensureChatMetaLoaded(ref, ["memos"])
                    .catch(alertError)
                    .finally(() => {
                        hydratingMetadata = false;
                    }),
        );
    });
    $effect(() => {
        if (metaReady && ref) {
            chatInstallVersion(ref);
            const ids = memos.flatMap(({ memo }) => [...(memo.messageIds ?? [])]);
            untrack(() => void loadChatMessageRows(ref, ids).catch(alertError));
        }
    });
    const canAdd = $derived(metaReady && ref !== null && canAddChatMemo(ref));
    let dialogEl: HTMLDivElement | undefined = $state();
    let destroyed = false;

    type MemoDraft = {
        id: string | null;
        text: string;
        messageIds: string[];
        original: { text: string; messageIds: string[] };
    };
    let draft = $state<MemoDraft | null>(null);
    const hasUnsavedDraft = $derived(
        draft !== null && !sameDraft(draft.original, { text: draft.text, messageIds: draft.messageIds }),
    );
    $effect(() => {
        if (hasUnsavedDraft) return holdUnloadWarning();
    });
    const draftScope = createEditorDraftScope();
    setContext(draftScopeContext, draftScope);
    const lifetime = ref ? { ...ref, owner: chatOwnerToken(ref.chaId) } : null;
    const identity = (id: string | null) => ({ owner: "memo", lifetime, field: id ?? "new" });
    const memoDraft = useEditorDraft(() =>
        draft
            ? {
                  identity: identity(draft.id),
                  label: language.chatMemos.title,
                  base: draft.original,
                  value: { text: draft.text, messageIds: draft.messageIds },
              }
            : null,
    );
    const conflicted = $derived(
        draft?.id != null &&
            !sameDraft(
                draft.original,
                memos.find(({ id }) => id === draft.id)?.memo && {
                    text: memos.find(({ id }) => id === draft.id).memo.text,
                    messageIds: memos.find(({ id }) => id === draft.id).memo.messageIds ?? [],
                },
            ),
    );
    $effect.pre(() => {
        if (conflicted) untrack(() => memoDraft.preserve(true));
    });
    const draftAtTop = $derived(draft !== null && (draft.id === null || !memos.some(({ id }) => id === draft.id)));

    function isCurrent(): boolean {
        const current = currentChatRef();
        return (
            !destroyed &&
            ref !== null &&
            chatOwnerToken(ref.chaId) === lifetime?.owner &&
            current?.chaId === ref.chaId &&
            current?.chatId === ref.chatId
        );
    }

    $effect(() => {
        if (!isCurrent()) {
            untrack(() => draftScope.preserve());
            memoPanelOpen.set(false);
        }
    });

    $effect(() => {
        if (!metaReady) return;
        const request = memoPanelSource.pending;
        memoPanelSource.pending = null;
        if (!request || !isCurrent() || request.ref.chaId !== ref?.chaId || request.ref.chatId !== ref?.chatId) {
            return;
        }
        if (draft) return;
        if (!canAdd) {
            alertError(language.chatMemos.errorLimit);
            return;
        }
        startEdit(undefined, request);
    });

    onMount(() => {
        const release = ref ? pinChat(ref) : () => {};
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const dialog = dialogEl;
        if (!dialog?.contains(document.activeElement)) {
            dialog?.focus();
        }
        return () => {
            release();
            const active = document.activeElement;
            if (
                previousFocus &&
                canRestoreLayerFocus(previousFocus) &&
                (!active || active === document.body || dialog?.contains(active))
            ) {
                previousFocus.focus();
            }
        };
    });

    onDestroy(() => {
        draftScope.dispose();
        destroyed = true;
        memoPanelSource.pending = null;
        memoPanelOpen.set(false);
    });

    function showFailure(result: ChatMemoWriteResult) {
        if (result.ok !== false) return;
        switch (result.reason) {
            case "limit":
                alertError(language.chatMemos.errorLimit);
                break;
            case "empty":
                alertError(language.chatMemos.errorEmpty);
                break;
            case "missing":
                alertError(language.chatMemos.errorMissing);
                break;
            case "invalid":
                alertError(`${language.chatMemos.errorInvalid} ${result.error}`);
                break;
        }
    }

    function startEdit(item?: ChatMemoItem, source?: { messageId: string; text: string }) {
        if (!metaReady || !isCurrent() || draft || (!item && !canAdd)) return;
        const text = item?.memo.text ?? "";
        const messageIds = [...(item?.memo.messageIds ?? [])];
        draft = {
            id: item?.id ?? null,
            text: source?.text ?? text,
            messageIds: source ? [source.messageId] : messageIds,
            original: { text, messageIds: [...messageIds] },
        };
        const restored = restoreEditorDraft(identity(draft.id), draft.original);
        if (restored) {
            draft.text = restored.text;
            draft.messageIds = restored.messageIds;
        }
    }

    function save() {
        if (!ref || !isCurrent() || !draft || conflicted) return;
        const submitted = memoDraft.submit();
        const messageIds = draft.messageIds.length ? [...draft.messageIds] : undefined;
        const result =
            draft.id === null
                ? addChatMemo(ref, draft.text, messageIds)
                : saveChatMemo(ref, draft.id, draft.text, messageIds);
        if (result.ok && memoDraft.saved(submitted)) draft = null;
        else showFailure(result);
    }

    async function remove(id: string) {
        if (!ref || !isCurrent() || draft) return;
        const confirmed = await alertConfirm(language.chatMemos.confirmDelete);
        if (!isCurrent() || !confirmed) return;
        showFailure(removeChatMemo(ref, id));
    }

    function togglePin({ id, memo }: ChatMemoItem) {
        if (!ref || !isCurrent()) return;
        showFailure(setChatMemoPinned(ref, id, !memo.pinned));
    }

    async function requestClose() {
        if (!isCurrent()) return;
        if ((draftScope.dirty() && !(await draftScope.leave())) || !isCurrent()) return;
        memoPanelOpen.set(false);
    }

    function closeOnEscape(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.repeat || event.isComposing || event.keyCode === 229) return;
        if (get(hostMode)) return;
        if (doingAlert() || get(terminalNotice) !== null || topBindingLayer() !== null || topEscapeOwner() === "memory")
            return;
        event.stopPropagation();
        event.preventDefault();
        void requestClose();
    }

    function sourceText(source: Extract<ChatMemoSourceLine, { present: true }>): string {
        const speaker = source.role === "user" ? getUserName() : currentCharacter?.name;
        return `${speaker ?? ""}: ${source.preview}`;
    }

    async function jump(messageId: string) {
        if (!ref || !isCurrent()) return;
        if ((draftScope.dirty() && !(await draftScope.leave())) || !isCurrent()) return;
        setChatOpen(true);
        requestMessageJump(ref, messageId);
        memoPanelOpen.set(false);
    }
</script>

<svelte:window onkeydowncapture={closeOnEscape} />

{#snippet sourceLine(messageId: string)}
    {@const source = ref ? chatMemoSourceLine(ref, messageId) : { present: false as const }}
    {#if source.present}
        <button
            type="button"
            class="min-w-0 flex-1 truncate text-left text-textcolor2 hover:text-textcolor"
            title={language.chatMemos.jumpToSource}
            onclick={() => jump(messageId)}
        >
            {sourceText(source)}
        </button>
    {:else}
        <span class="min-w-0 flex-1 truncate text-textcolor2">{language.chatMemos.sourceGone}</span>
    {/if}
{/snippet}

{#snippet editor(editing: MemoDraft)}
    <div class="min-w-0 rounded-lg border border-darkborderc p-3 flex flex-col gap-3">
        <textarea
            class="w-full min-w-0 max-w-full resize-y rounded-md border border-darkborderc bg-darkbg p-2 text-textcolor"
            rows="6"
            maxlength={MAX_CHAT_MEMO_TEXT}
            aria-label={language.chatMemos.text}
            bind:value={editing.text}></textarea>
        {#each editing.messageIds as messageId (messageId)}
            <div class="flex min-w-0 items-center gap-2 text-sm">
                {@render sourceLine(messageId)}
                <button
                    type="button"
                    class="shrink-0 p-1 text-textcolor2 hover:text-textcolor"
                    title={language.chatMemos.removeSource}
                    aria-label={language.chatMemos.removeSource}
                    onclick={() => {
                        editing.messageIds = editing.messageIds.filter((id) => id !== messageId);
                    }}
                >
                    <XIcon size={18} />
                </button>
            </div>
        {/each}
        <div class="flex flex-wrap gap-2">
            <button
                type="button"
                class="rounded-md border border-darkborderc px-3 py-1 hover:bg-selected"
                disabled={!metaReady || conflicted}
                onclick={save}
            >
                {language.chatMemos.save}
            </button>
            <button
                type="button"
                class="rounded-md border border-darkborderc px-3 py-1 hover:bg-selected"
                onclick={() => {
                    memoDraft.discard();
                    draft = null;
                }}
            >
                {language.chatMemos.cancel}
            </button>
        </div>
    </div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed top-0 left-0 w-full h-full z-30 bg-black/50 flex justify-center items-center p-2"
    {@attach backdropDismiss(() => void requestClose())}
    onkeydown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            void requestClose();
        }
    }}
>
    <div
        bind:this={dialogEl}
        role="dialog"
        aria-modal="true"
        aria-label={language.chatMemos.title}
        tabindex="-1"
        class="bg-darkbg text-textcolor p-3 rounded-md flex flex-col gap-4 min-w-0 max-w-4xl w-full max-h-[90%] overflow-y-auto overflow-x-hidden"
    >
        <div class="flex flex-wrap items-start gap-3">
            <div class="min-w-0 flex-1 basis-40">
                <h2 class="text-xl font-bold">{language.chatMemos.title}</h2>
                <p class="text-xs text-textcolor2">{language.chatMemos.notInPrompt}</p>
            </div>
            <CheckInput
                bind:check={settings.ui.memoMarkdown}
                name={language.chatMemos.markdown}
                margin={false}
                className="min-w-0 self-center break-words text-sm"
            />
            <div class="flex shrink-0 items-center gap-2">
                <button
                    type="button"
                    class="flex items-center gap-1 rounded-md border border-darkborderc px-2 py-1 hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={!canAdd || draft !== null}
                    onclick={() => startEdit()}
                >
                    <PlusIcon size={18} />
                    {language.chatMemos.add}
                </button>
                <button
                    type="button"
                    class="p-1 text-textcolor2 hover:text-textcolor"
                    title={language.chatMemos.close}
                    aria-label={language.chatMemos.close}
                    onclick={requestClose}
                >
                    <XIcon size={24} />
                </button>
            </div>
        </div>

        {#if metaReady && memos.length === 0 && !draft}
            <p class="text-xs text-textcolor2">{language.chatMemos.empty}</p>
        {:else}
            <div class="flex min-w-0 flex-col gap-3">
                {#if draftAtTop && draft}
                    {@render editor(draft)}
                {/if}
                {#each memos as item (item.id)}
                    {#if draft?.id === item.id}
                        {@render editor(draft)}
                    {:else}
                        <div class="min-w-0 rounded-lg border border-darkborderc p-3 flex flex-col gap-3">
                            {#if settings.ui.memoMarkdown}
                                <div
                                    class="prose max-w-none min-w-0 break-words overflow-x-auto"
                                    class:prose-invert={$ColorSchemeTypeStore !== "light"}
                                >
                                    {@html parseMarkdownSafe(item.memo.text, { forbidTags: ["mark", "form"] })}
                                </div>
                            {:else}
                                <div class="whitespace-pre-wrap break-words">{item.memo.text}</div>
                            {/if}
                            {#each item.memo.messageIds ?? [] as messageId (messageId)}
                                <div class="flex min-w-0 text-sm">
                                    {@render sourceLine(messageId)}
                                </div>
                            {/each}
                            <div class="flex justify-end gap-2">
                                <button
                                    type="button"
                                    class="p-1 text-textcolor2 hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                                    title={item.memo.pinned ? language.chatMemos.unpin : language.chatMemos.pin}
                                    aria-label={item.memo.pinned ? language.chatMemos.unpin : language.chatMemos.pin}
                                    disabled={!metaReady}
                                    onclick={() => togglePin(item)}
                                >
                                    {#if item.memo.pinned}
                                        <PinOffIcon size={18} />
                                    {:else}
                                        <PinIcon size={18} />
                                    {/if}
                                </button>
                                <button
                                    type="button"
                                    class="p-1 text-textcolor2 hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                                    title={language.chatMemos.edit}
                                    aria-label={language.chatMemos.edit}
                                    disabled={!metaReady || draft !== null}
                                    onclick={() => startEdit(item)}
                                >
                                    <PencilIcon size={18} />
                                </button>
                                <button
                                    type="button"
                                    class="p-1 text-textcolor2 hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                                    title={language.chatMemos.delete}
                                    aria-label={language.chatMemos.delete}
                                    disabled={!metaReady || draft !== null}
                                    onclick={() => remove(item.id)}
                                >
                                    <TrashIcon size={18} />
                                </button>
                            </div>
                        </div>
                    {/if}
                {/each}
            </div>
        {/if}
    </div>
</div>
