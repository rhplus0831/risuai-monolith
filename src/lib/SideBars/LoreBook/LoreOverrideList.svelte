<script lang="ts">
    import { v4 } from "uuid";
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { effectiveCharacterState, settledEffectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import {
        chatOwnerToken,
        currentChatRef,
        ensureChatWindowLoaded,
        findChat,
        pinChat,
        selectedChat,
        setChatMeta,
        type ChatRef,
    } from "src/ts/storage/chatStore.svelte";
    import { loreWriteFenced } from "src/ts/storage/chatFieldDraft.svelte";
    import { useLoreOverridesDraft } from "src/ts/storage/loreOverridesDraft.svelte";
    import { DetachedWrapperError } from "src/ts/storage/records.svelte";
    import type { Chat, ChatLoreOverride, loreBook } from "../../../../shared/database.ts";
    import type { DeepReadonly } from "../../../../shared/readonly.ts";
    import { mergeOwnerLore, offOverrideIds } from "../../../../shared/lore/overrides.ts";
    import LoreOverrideRow, { type EntryState, type FolderState } from "./LoreOverrideRow.svelte";

    /**
     * The selected chat's lore overrides: the `globalLore` of the card the chat uses (`effectiveCharacter`: the
     * owner's, or the snapshot's for a chat pinned to a character version), nested by
     * non-empty string folder key with repeated and cyclic keys guarded, and the orphans. An entry's override is the
     * first draft override with the id of the owner's first entry with that id, as `mergeOwnerLore`
     * (`shared/lore/overrides.ts`) matches before any folder grouping.
     *
     * Override or Off pins a full copy into `useLoreOverridesDraft` (`src/ts/storage/loreOverridesDraft.svelte.ts`)
     * in one push, after the loaded-chat and send-fence (`loreWriteFenced`) checks, giving a missing or duplicate
     * original id a fresh UUID through a nested character write (a snapshot's entry is frozen, so such an entry
     * of a pinned chat is not overridden); Override ↔ Off flips `off` on the copy and keeps its edits. A folder's
     * Off sets `off` on its override, or pins the folder with `off: true`; On removes every override
     * with its id from the draft without confirmation, so members return to their own states; a parent never changes
     * a nested folder. Turn-off-all sets each entry inside the folder, nested folders' included, Off on its own in one
     * draft change, without confirmation (an existing override keeps its edits, a missing one is pinned); no folder's
     * state changes, so a later-added entry is not turned off.
     *
     * Release (an entry back to Original, and a folder's bulk release of the overrides its indicator counts by the
     * owner's current keys: entry overrides and nested folders that are off, never the folder's own) captures the
     * chat ref, owner token, and target ids, pins the chat window, and rechecks the owner and fence. Only an
     * entry release re-reads its owner's lore by the captured `chaId`, to confirm only when a collected copy differs
     * from its owner entry (an owner folder's copy never counts); bulk always confirms the collected count and keeps
     * its captured ids. After a dialog it rechecks the owner, the fence, and the collected overrides
     * again, writing nothing if they changed; then one `setChatMeta` removes every override with a target id.
     *
     * Orphans: delete and move target the selected override object, never every duplicate id; move, only for an on
     * override, removes it while appending a deep copy to `localLore` (a fresh id, its mode, no folder key) in one
     * write. Both pin the loaded chat through confirmation and recheck the owner, version, orphan and send fence.
     * Off wins over a local activation: a row whose override is off while the chat holds its `child` link gets the
     * off-precedence notice (`offOverrideIds`).
     *
     * While the mounted chat is fenced, every row and orphan control is disabled (`locked`); the action checks above
     * stay for a fence that arrives during a dialog.
     */

    const draft = useLoreOverridesDraft();
    // The section remounts for another chat; stale input events cannot edit its draft.
    const mountedRef = currentChatRef();
    const keyOf = (ref: ChatRef | null) => (ref ? `${ref.chaId}\u0000${ref.chatId}` : "");
    const mountedKey = keyOf(mountedRef);
    const locked = $derived(mountedRef !== null && loreWriteFenced(mountedRef));
    const ownerState = $derived(effectiveCharacterState());
    const ownerSettled = $derived(ownerState.state === "head" || ownerState.state === "ready");
    // The lore of the card the chat uses: a chat pinned to a character version overrides its snapshot's entries.
    const ownerLore = () => (ownerSettled ? (ownerState.character.globalLore ?? []) : []);
    /** A pinned chat's card is a frozen snapshot: its entries cannot be written. */
    const ownerFrozen = () => ownerState.state === "ready";
    const goneEntry = (): loreBook => ({
        key: "",
        comment: "",
        content: "",
        mode: "normal",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
    });
    const isGroupKey = (key: unknown): key is string => typeof key === "string" && key !== "";
    // Match in owner order, before grouping for display. Keep live positions for late binding reads.
    const ownerIndex = $derived.by(() => {
        const positions = new Map<loreBook, number>();
        const first = new Map<string, loreBook>();
        const duplicates = new Map<string, number>();
        const byFolder = new Map<string, loreBook[]>();
        for (const [index, book] of ownerLore().entries()) {
            positions.set(book, index);
            const { id, folder } = book;
            if (id) {
                if (!first.has(id)) first.set(id, book);
                else if (first.get(id) !== book) duplicates.set(id, (duplicates.get(id) ?? 0) + 1);
            }
            if (isGroupKey(folder)) {
                const members = byFolder.get(folder) ?? [];
                members.push(book);
                byFolder.set(folder, members);
            }
        }
        return { positions, first, duplicates, byFolder };
    });
    const draftPositions = $derived.by(() => {
        const first = new Map<string, number>();
        for (const [index, override] of draft.value.entries()) {
            const id = override.entry.id;
            if (id && !first.has(id)) first.set(id, index);
        }
        return first;
    });
    function holdsOriginal(book: loreBook) {
        try {
            if (keyOf(currentChatRef()) !== mountedKey) return false;
            const index = ownerIndex.positions.get(book);
            return index !== undefined && ownerLore()[index] === book;
        } catch (error) {
            if (error instanceof DetachedWrapperError) return false;
            throw error;
        }
    }
    const liveOriginal = (book: loreBook) => (holdsOriginal(book) ? book : goneEntry());
    function liveOverride(target: ChatLoreOverride): ChatLoreOverride {
        const index = draftPositions.get(target.entry.id);
        return keyOf(currentChatRef()) === mountedKey &&
            draft.key === mountedKey &&
            index !== undefined &&
            draft.value[index] === target
            ? target
            : { entry: { ...goneEntry(), id: "" }, off: false };
    }
    function replaceEntry(target: ChatLoreOverride, entry: loreBook) {
        liveOverride(target).entry = entry;
    }
    function overrideFor(book: loreBook): ChatLoreOverride | undefined {
        if (!holdsOriginal(book) || draft.key !== mountedKey || !book.id) return;
        if (ownerIndex.first.get(book.id) !== book) return;
        const index = draftPositions.get(book.id);
        return index === undefined ? undefined : draft.value[index];
    }

    type Node = { book: loreBook; children: Node[] };
    // Show every owner entry once, including dangling folders and cycles. Owner order decides
    // override matching before this presentation grouping ever runs.
    const tree = $derived.by(() => {
        const lore = ownerLore();
        const shown = new Set<loreBook>();
        const expandedKeys = new Set<string>();
        function node(book: loreBook): Node {
            shown.add(book);
            const children: Node[] = [];
            // Only a non-empty string key groups entries, as in mergeOwnerLore: a keyless folder holds none.
            if (book.mode === "folder" && isGroupKey(book.key) && !expandedKeys.has(book.key)) {
                expandedKeys.add(book.key);
                for (const child of ownerIndex.byFolder.get(book.key) ?? []) {
                    if (!shown.has(child)) children.push(node(child));
                }
            }
            return { book, children };
        }
        const roots: Node[] = [];
        for (const book of lore) {
            if (!book.folder && !shown.has(book)) roots.push(node(book));
        }
        for (const book of lore) {
            if (!shown.has(book)) roots.push(node(book));
        }
        return roots;
    });
    /**
     * The owner entries inside the folders with these keys, by the owner's current folder keys: an
     * entry whose `folder` equals a collected key is inside, and a folder inside adds its own key until
     * nothing changes (the key set ends cycles), the membership rule of `mergeOwnerLore`.
     */
    function membersOf(keys: unknown[]): Set<loreBook> {
        const seen = new Set<string>();
        const pending: string[] = [];
        const add = (key: unknown) => {
            if (isGroupKey(key) && !seen.has(key)) {
                seen.add(key);
                pending.push(key);
            }
        };
        keys.forEach(add);
        const members = new Set<loreBook>();
        while (pending.length > 0) {
            const key = pending.pop()!;
            for (const book of ownerIndex.byFolder.get(key) ?? []) {
                if (members.has(book)) continue;
                members.add(book);
                if (book.mode === "folder") add(book.key);
            }
        }
        return members;
    }
    // Entries and folders that an off folder drops from this chat's lore.
    const offMembers = $derived(
        membersOf(
            ownerLore()
                .filter((book) => book.mode === "folder" && overrideFor(book)?.off === true)
                .map((book) => book.key),
        ),
    );
    /** A folder member's override when the indicator counts it: an entry's, or a nested folder's that is off. */
    function countedOverride(book: loreBook): ChatLoreOverride | undefined {
        const override = overrideFor(book);
        return override && (book.mode !== "folder" || override.off) ? override : undefined;
    }
    /** Whether a folder member is an entry that is not off in this chat. */
    const isEntryOn = (book: loreBook) => book.mode !== "folder" && overrideFor(book)?.off !== true;
    /** The ids of the overrides a folder's indicator counts (`countedOverride`), never the folder's own. */
    function changedIds(folder: loreBook): string[] {
        if (!holdsOriginal(folder)) return [];
        const own = overrideFor(folder)?.entry.id;
        const ids = new Set<string>();
        for (const book of membersOf([folder.key])) {
            if (book === folder) continue;
            const override = countedOverride(book);
            if (override && override.entry.id !== own) ids.add(override.entry.id);
        }
        return [...ids];
    }
    type FolderCounts = { changed: number; on: number };
    const NO_COUNTS: FolderCounts = { changed: 0, on: 0 };
    /**
     * The lengths of `changedIds` and `entriesOn` for every owner folder, so a row reads its two without
     * walking its members. An entry has one `folder` key, so the members of different keys never overlap:
     * a folder's count is the sum over the distinct keys reachable from its own, which counts a key with
     * two parents once and ends cycles. An override matches only the owner's first entry with its id, so
     * counted members and counted ids are the same number.
     */
    const folderCounts = $derived.by(() => {
        const direct = new Map<string, FolderCounts & { nested: Set<string> }>();
        for (const [key, members] of ownerIndex.byFolder) {
            const own = { changed: 0, on: 0, nested: new Set<string>() };
            for (const book of new Set(members)) {
                if (countedOverride(book)) own.changed += 1;
                if (isEntryOn(book)) own.on += 1;
                if (book.mode === "folder" && isGroupKey(book.key)) own.nested.add(book.key);
            }
            direct.set(key, own);
        }
        const totals = new Map<string, FolderCounts & { keys: Set<string> }>();
        function totalOf(key: string) {
            const known = totals.get(key);
            if (known) return known;
            const total = { changed: 0, on: 0, keys: new Set([key]) };
            // The iteration also visits the keys added during it.
            for (const reached of total.keys) {
                const own = direct.get(reached);
                if (!own) continue;
                total.changed += own.changed;
                total.on += own.on;
                for (const nested of own.nested) total.keys.add(nested);
            }
            totals.set(key, total);
            return total;
        }
        const counts = new Map<loreBook, FolderCounts>();
        for (const book of ownerIndex.positions.keys()) {
            if (book.mode !== "folder" || !isGroupKey(book.key)) continue;
            const { changed, on, keys } = totalOf(book.key);
            // A cycle can put the folder inside itself. It never counts itself.
            const countsItself = isGroupKey(book.folder) && keys.has(book.folder) && !!countedOverride(book);
            counts.set(book, { changed: countsItself ? changed - 1 : changed, on });
        }
        return counts;
    });
    /** A folder row's counts, zero once its book is no longer one of the mounted owner's entries. */
    const countsOf = (folder: loreBook) =>
        holdsOriginal(folder) ? (folderCounts.get(folder) ?? NO_COUNTS) : NO_COUNTS;
    const orphans = $derived(
        ownerSettled ? mergeOwnerLore(ownerLore(), selectedChat()?.loreOverrides ?? []).orphans : [],
    );
    const offIds = $derived(
        ownerSettled ? offOverrideIds(ownerLore(), selectedChat()?.loreOverrides ?? []) : new Set<string>(),
    );
    const linkedIds = $derived(
        new Set(
            selectedChat()
                ?.localLore?.filter((entry) => entry.mode === "child")
                .map((entry) => entry.id),
        ),
    );
    function hasOffLink(override: ChatLoreOverride | undefined) {
        return !!override && offIds.has(override.entry.id) && linkedIds.has(override.entry.id);
    }
    function refuseFenced(ref: ChatRef) {
        if (!loreWriteFenced(ref)) return false;
        alertError(language.chatGenerating);
        return true;
    }
    const entryState = (override?: ChatLoreOverride): EntryState =>
        !override ? "original" : override.off ? "off" : "overridden";
    const folderState = (override?: ChatLoreOverride): FolderState => (override?.off ? "off" : "on");
    /** The mounted chat while it is still selected with its draft, and `book` is one of its owner's entries. */
    function writableRef(book: loreBook): ChatRef | undefined {
        const ref = currentChatRef();
        if (!ref || !selectedChat() || keyOf(ref) !== mountedKey || draft.key !== mountedKey) return;
        // While a pinned chat's snapshot loads, failed, or is missing, its lore is not settled: nothing is overridden.
        const owner = effectiveCharacterState(ref).state;
        if (owner !== "head" && owner !== "ready") return;
        return holdsOriginal(book) ? ref : undefined;
    }
    /** Callers check the chat and fence, then pass only originals without overrides. */
    function pin(books: loreBook[], off: boolean) {
        // Count extra uses locally so the last remaining owner keeps its id without rebuilding the index.
        const duplicates = new Map(ownerIndex.duplicates);
        for (const book of books) {
            const extra = book.id ? (duplicates.get(book.id) ?? 0) : 0;
            if (!book.id || extra > 0) {
                // A frozen snapshot cannot accept the new id this override needs.
                if (ownerFrozen()) continue;
                if (book.id) duplicates.set(book.id, extra - 1);
                book.id = v4();
            }
            const entry = JSON.parse(JSON.stringify($state.snapshot(book))) as ChatLoreOverride["entry"];
            draft.value.push({ entry, off });
        }
    }
    function setRowState(book: loreBook, next: EntryState | FolderState) {
        const ref = writableRef(book);
        if (!ref) return;
        const override = overrideFor(book);
        if (book.mode === "folder") {
            if (next === folderState(override) || (next !== "on" && next !== "off")) return;
            if (refuseFenced(ref)) return;
            if (!override) {
                pin([book], true);
                return;
            }
            if (next === "off") {
                // An on folder override can arrive through data; turning it off keeps that copy.
                liveOverride(override).off = true;
                return;
            }
            // A folder copy holds no edits: remove every override with its id, leaving members as they were.
            const id = override.entry.id;
            for (let i = draft.value.length - 1; i >= 0; i--) {
                if (draft.value[i].entry.id === id) draft.value.splice(i, 1);
            }
            return;
        }
        if (next === entryState(override) || next === "on") return;
        if (!override) {
            if (!refuseFenced(ref)) pin([book], next === "off");
        } else if (next === "original") {
            void release(ref, [override.entry.id], false);
        } else if (!refuseFenced(ref)) {
            // The copy and its edits stay; only the state changes.
            liveOverride(override).off = next === "off";
        }
    }
    /** The entries inside a folder, nested folders' included, that are not off in this chat. */
    function entriesOn(folder: loreBook): loreBook[] {
        if (!holdsOriginal(folder)) return [];
        return [...membersOf([folder.key])].filter(isEntryOn);
    }
    /** Turns each entry inside the folder off on its own; folder states, the folder's own included, stay. */
    function turnOffAll(folder: loreBook) {
        const ref = writableRef(folder);
        if (!ref || refuseFenced(ref)) return;
        // Assigning ids and pushing copies invalidate the indexes. Finish both sets of lookups first.
        const additions: loreBook[] = [];
        const entries = new Set(entriesOn(folder));
        for (const book of ownerLore()) {
            if (!entries.has(book)) continue;
            const override = overrideFor(book);
            // An existing copy keeps its edits, as a single row's Off does.
            if (override) liveOverride(override).off = true;
            else additions.push(book);
        }
        pin(additions, true);
    }
    function releaseAll(folder: loreBook) {
        const ref = writableRef(folder);
        const ids = ref ? changedIds(folder) : [];
        if (ref && ids.length) void release(ref, ids, true);
    }
    /** Whether releasing changes more than the state: a collected entry copy differs from its original. */
    function hasEdits({ chaId, chatId }: ChatRef, collected: DeepReadonly<ChatLoreOverride[]>) {
        const lore = settledEffectiveCharacter({ chaId, chatId })?.globalLore ?? [];
        return collected.some((override) => {
            const original = lore.find((entry) => entry.id === override.entry.id);
            if (original?.mode === "folder") return false;
            return (
                !original ||
                JSON.stringify($state.snapshot(override.entry)) !== JSON.stringify($state.snapshot(original))
            );
        });
    }
    /**
     * Removes every override with one of `ids` from the captured chat, which may no longer be the
     * selected one. A single entry confirms only when its copy holds edits; a folder's bulk release
     * always confirms. Changed overrides after the dialog write nothing, so the user decides again.
     */
    async function release(ref: ChatRef, ids: string[], bulk: boolean) {
        const owner = chatOwnerToken(ref.chaId);
        const targets = new Set(ids);
        if (!targets.size || refuseFenced(ref)) return;
        const collect = (chat: DeepReadonly<Chat>) =>
            (chat.loreOverrides ?? []).filter((override) => targets.has(override.entry.id));
        // Synchronous, so nothing runs between these checks and the comparison and write that follow.
        function captured() {
            const chat = findChat(ref);
            return chat && chatOwnerToken(ref.chaId) === owner && !refuseFenced(ref) ? chat : undefined;
        }
        const unpin = pinChat(ref);
        try {
            await ensureChatWindowLoaded(ref);
            let chat = captured();
            if (!chat) return;
            const collected = collect(chat);
            if (!collected.length) return;
            if (bulk || hasEdits(ref, collected)) {
                const before = JSON.stringify($state.snapshot(collected));
                const count = new Set(collected.map((override) => override.entry.id)).size;
                const strings = language.chatLoreOverrides;
                if (!(await alertConfirm(bulk ? strings.releaseAllConfirm(count) : strings.releaseConfirm))) return;
                await ensureChatWindowLoaded(ref);
                chat = captured();
                if (!chat || JSON.stringify($state.snapshot(collect(chat))) !== before) return;
            }
            const loreOverrides = (chat.loreOverrides ?? []).filter((override) => !targets.has(override.entry.id));
            setChatMeta(ref, { loreOverrides });
        } catch (error) {
            alertError(error);
        } finally {
            unpin();
        }
    }
    function settledOrphanVersion(
        ref: ChatRef,
        chat: DeepReadonly<Chat>,
        target: DeepReadonly<ChatLoreOverride>,
    ): { settled: true; versionId: string | undefined } | { settled: false } {
        const state = effectiveCharacterState(ref);
        if (state.state !== "head" && state.state !== "ready") return { settled: false };
        const overrides = chat.loreOverrides ?? [];
        if (
            !overrides.includes(target) ||
            !mergeOwnerLore(state.character.globalLore ?? [], overrides).orphans.includes(target)
        ) {
            return { settled: false };
        }
        return { settled: true, versionId: state.versionId };
    }
    async function resolveOrphan(target: DeepReadonly<ChatLoreOverride>, move: boolean) {
        const ref = currentChatRef();
        const chat = selectedChat();
        if (!ref || !chat || keyOf(ref) !== mountedKey || (move && target.off)) return;
        const before = settledOrphanVersion(ref, chat, target);
        if (!before.settled) return;
        const owner = chatOwnerToken(ref.chaId);
        if (refuseFenced(ref)) return;
        // The window already holds both lore lists. Loading the full transcript would replace the target object.
        const unpin = pinChat(ref);
        try {
            if (
                !(await alertConfirm(
                    move ? language.chatLoreOverrides.moveConfirm : language.chatLoreOverrides.deleteConfirm,
                ))
            )
                return;
            const current = findChat(ref);
            if (!current || chatOwnerToken(ref.chaId) !== owner || refuseFenced(ref)) return;
            const after = settledOrphanVersion(ref, current, target);
            if (!after.settled || after.versionId !== before.versionId) return;
            const overrides = current.loreOverrides ?? [];
            const loreOverrides = overrides.filter((override) => override !== target);
            if (move) {
                const entry: loreBook = JSON.parse(JSON.stringify(target.entry));
                entry.id = v4();
                delete entry.folder;
                setChatMeta(ref, { localLore: [...(current.localLore ?? []), entry], loreOverrides });
            } else {
                setChatMeta(ref, { loreOverrides });
            }
        } catch (error) {
            alertError(error);
        } finally {
            unpin();
        }
    }
</script>

<div class="flex flex-col gap-2">
    <p class="text-xs text-textcolor2">{language.chatLoreOverrides.hint}</p>
    {#if ownerState.state === "loading"}
        <p class="text-xs text-textcolor2" role="status">{language.loading}</p>
    {:else if ownerState.state === "failed"}
        <p class="text-xs text-textcolor2" role="status">{language.characterVersions.loadFailed}</p>
    {:else if ownerState.state === "missing"}
        <p class="text-xs text-textcolor2" role="status">{language.characterVersions.pinnedGoneNotice}</p>
    {:else}
        {#each orphans as orphan (orphan)}
            <div class="border border-darkborderc rounded-md p-2">
                <p class="text-textcolor2 text-xs">{language.chatLoreOverrides.originalDeleted}</p>
                <p class="text-textcolor break-words">
                    {orphan.entry.comment || orphan.entry.key || language.chatLoreOverrides.unnamedEntry}
                </p>
                <div class="flex flex-wrap gap-2 mt-2">
                    <button
                        class="rounded-md bg-darkbutton text-textcolor px-2 py-1 hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={locked}
                        onclick={() => resolveOrphan(orphan, false)}>{language.chatLoreOverrides.delete}</button
                    >
                    {#if !orphan.off}
                        <button
                            class="rounded-md bg-darkbutton text-textcolor px-2 py-1 hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                            disabled={locked}
                            onclick={() => resolveOrphan(orphan, true)}>{language.chatLoreOverrides.move}</button
                        >
                    {/if}
                </div>
            </div>
        {/each}
        {@render rows(tree)}
        {#if tree.length === 0 && orphans.length === 0}
            <p class="text-xs text-textcolor2">{language.chatLoreOverrides.empty}</p>
        {/if}
    {/if}
</div>

{#snippet rows(nodes: Node[])}
    {#each nodes as node (node.book)}
        {@const book = node.book}
        {@const folder = liveOriginal(book).mode === "folder"}
        {@const override = overrideFor(book)}
        {@const counts = folder ? countsOf(book) : NO_COUNTS}
        <LoreOverrideRow
            original={() => liveOriginal(book)}
            {override}
            {liveOverride}
            {replaceEntry}
            rowState={folder ? folderState(override) : entryState(override)}
            setRowState={(next) => setRowState(book, next)}
            changed={counts.changed}
            entriesOn={counts.on}
            notApplied={folder && (override?.off === true || offMembers.has(book))}
            inOffFolder={offMembers.has(book)}
            offNotice={hasOffLink(override)}
            releaseAll={() => releaseAll(book)}
            turnOffAll={() => turnOffAll(book)}
            {locked}
        >
            {@render rows(node.children)}
        </LoreOverrideRow>
    {/each}
{/snippet}
