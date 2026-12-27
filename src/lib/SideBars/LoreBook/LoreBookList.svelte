<script module lang="ts">
    import { getContext, setContext } from "svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { selectedChat } from "src/ts/storage/chatStore.svelte";
    import { offOverrideIds } from "../../../../shared/lore/overrides.ts";
    import { type loreBook } from "src/ts/storage/database.svelte";
    import { folderKey, getLoreBookSubtree, shownFolderKeysWithout } from "src/ts/process/lorebookFolders";
    import { DetachedWrapperError, recordValueIdentity } from "src/ts/storage/records.svelte";
    import { type PreparedQuery, matchesAny } from "src/ts/util/koreanSearch";

    export { folderKey };

    // The root list and its nested rows all resolve links against the same card, including pinned versions.
    const LORE_LINKS = Symbol("loreLinks");
    function createLoreLinks() {
        const parents = $derived.by(() => {
            const first = new Map<string, loreBook>();
            for (const book of effectiveCharacter()?.globalLore ?? []) {
                if (!first.has(book.id)) first.set(book.id, book);
            }
            return first;
        });
        const offIds = $derived(
            offOverrideIds(effectiveCharacter()?.globalLore ?? [], selectedChat()?.loreOverrides ?? []),
        );
        return {
            parent: (id: string) => parents.get(id),
            isOff: (id: string) => offIds.has(id),
        };
    }
    export function useLoreLinks() {
        return getContext<ReturnType<typeof createLoreLinks>>(LORE_LINKS) ?? setContext(LORE_LINKS, createLoreLinks());
    }

    /**
     * Whether another folder of `list` still shows the entries of `book`'s key without `book`: it has the same key
     * (a lorebook that was imported twice) and does not lie inside `book`.
     */
    export function folderShared(list: readonly loreBook[], book: loreBook): boolean {
        const key = folderKey(book);
        return key !== null && shownFolderKeysWithout(list, book).has(key);
    }

    /** The ids `list` no longer has without `removed`. A doubled lorebook holds each id twice. */
    export function idsLostWith(list: readonly loreBook[], removed: Iterable<loreBook>): Set<string> {
        const gone = new Set(removed);
        const ids = new Set([...gone].map((book) => book.id).filter((id): id is string => !!id));
        for (const book of list) if (!gone.has(book)) ids.delete(book.id);
        return ids;
    }

    /** Confirmed deletion set captured before dialogs and rechecked against the live list before mutation. */
    export interface LoreBookRemovalPlan {
        readonly shared: boolean;
        readonly removedIdentities: ReadonlySet<symbol>;
        readonly removedIds: ReadonlySet<string>;
    }

    const sameSet = <T,>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean => {
        if (a.size !== b.size) return false;
        for (const value of a) if (!b.has(value)) return false;
        return true;
    };

    const computeRemoval = (
        list: readonly loreBook[],
        book: loreBook,
    ): { plan: LoreBookRemovalPlan; memberCount: number; removed: Set<loreBook> } | null => {
        const key = folderKey(book);
        const shown = shownFolderKeysWithout(list, book);
        const shared = key !== null && shown.has(key);
        const subtree = getLoreBookSubtree(list, book, shared ? undefined : shown);
        const memberCount = subtree.size - 1;
        const removed = shared ? new Set([book]) : subtree;
        const removedIdentities = new Set<symbol>();
        for (const item of removed) {
            try {
                removedIdentities.add(recordValueIdentity(item));
            } catch (error) {
                if (error instanceof DetachedWrapperError) return null;
                throw error;
            }
        }
        return {
            plan: {
                shared,
                removedIdentities,
                removedIds: idsLostWith(list, removed),
            },
            memberCount,
            removed,
        };
    };

    /** Captures a folder or entry deletion plan and descendant count before confirmation dialogs. */
    export function captureRemovalPlan(
        list: readonly loreBook[],
        book: loreBook,
    ): { plan: LoreBookRemovalPlan; memberCount: number } | null {
        const computed = computeRemoval(list, book);
        return computed ? { plan: computed.plan, memberCount: computed.memberCount } : null;
    }

    /**
     * The one filter of a recursive list: the outermost `LoreBookList` owns the query and the
     * matches; each nested (folder) list reads them and adds its folder to `chain`.
     */
    interface LoreFilter {
        readonly query: PreparedQuery | null;
        readonly matches: Set<loreBook> | null;
        /** The folder keys shown by this list and the lists above it. */
        readonly chain: readonly string[];
    }
    const LORE_FILTER = Symbol("loreFilter");

    export interface LoreSelection {
        active: () => boolean;
        has: (book: loreBook) => boolean;
        toggle: (book: loreBook, checked: boolean) => void;
        visibleLists: Set<() => loreBook[]>;
    }
    export const LORE_SELECTION = Symbol("loreSelection");

    /**
     * The entries a query shows: an entry on its `comment`, `key` and `secondkey` (a
     * chat's `child` link also on the entry it links, whose name it shows), a folder on its name.
     * A folder whose name matches shows all of its entries; a shown entry shows its folders.
     * Entries appended at or after `addedFrom` also count as their own matches.
     */
    function filterMatches(
        list: readonly loreBook[],
        query: PreparedQuery,
        linked: (id: string) => loreBook | undefined,
        addedFrom: number,
    ): Set<loreBook> {
        const fields = (book: loreBook) => [book.comment, book.key, book.secondkey];
        const ownMatch = (book: loreBook, index: number) => {
            if (index >= addedFrom) return true;
            if (book.mode === "folder") return matchesAny([book.comment], query);
            if (matchesAny(fields(book), query)) return true;
            const parent = book.mode === "child" && book.id ? linked(book.id) : undefined;
            return !!parent && matchesAny(fields(parent), query);
        };
        const folders = new Map<string, loreBook>();
        for (const book of list) {
            if (book.mode === "folder" && !folders.has(book.key)) folders.set(book.key, book);
        }
        const shown = new Set<loreBook>();
        for (const [index, book] of list.entries()) {
            const chain: loreBook[] = [];
            let named = false;
            for (let key = book.folder; key;) {
                const parent = folders.get(key);
                // A folder inside itself (an imported list can hold one) ends the walk.
                if (!parent || parent === book || chain.includes(parent)) break;
                chain.push(parent);
                named ||= matchesAny([parent.comment], query);
                key = parent.folder;
            }
            if (named || ownMatch(book, index)) {
                shown.add(book);
                for (const parent of chain) shown.add(parent);
            }
        }
        return shown;
    }
</script>

<script lang="ts">
    import { selectedCharacter } from "src/ts/storage/characterStore.svelte";
    import { chatFollowsHead } from "src/ts/storage/characterVersions.svelte";
    import LoreBookData from "./LoreBookData.svelte";
    import Sortable from "sortablejs/modular/sortable.core.esm.js";
    import { replaceRecordList } from "src/ts/storage/records.svelte";
    import { onDestroy, onMount, tick, untrack } from "svelte";
    import { sleep, sortableOptions } from "src/ts/util";
    import { v4 } from "uuid";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { loreWriteFenced } from "src/ts/storage/chatFieldDraft.svelte";
    import {
        chatOwnerToken,
        currentChatRef,
        ensureChatWindowLoaded,
        findChat,
        pinChat,
        setChatMeta,
    } from "src/ts/storage/chatStore.svelte";
    import { useLocalLoreDraft } from "src/ts/storage/localLoreDraft.svelte";
    import { language } from "src/lang";
    import { prepareQuery } from "src/ts/util/koreanSearch";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";

    /**
     * A lorebook list: the selected character's (`submenu` 0), the selected chat's local draft (1), or
     * `externalLoreBooks` (a module's); a folder's entries are a nested list (`showFolder`, mounted by
     * `LoreBookData.svelte` for a folder that has a key, `folderKey`). `removeEntry` deletes by identity (a folder
     * with its entries, or alone when `folderShared`), returning whether it removed the entry, and does nothing when
     * the shown list no longer holds it.
     *
     * Open details count only `mode !== "folder"` rows, and drag is off while any is open; a nested list owns its
     * members' open state. A membership change (an owner switch or a chat draft resync included) prunes stale open
     * refs and recounts, recreating Sortable synchronously at zero; creation never adds a second live instance.
     *
     * Filter: the outermost list owns the query and the match set; folder lists read them through the `LORE_FILTER`
     * context. The query resets when the owner changes (the character, the chat, or the tab between them). Matches
     * (`filterMatches`) are computed once at the root from a tracked copy of the list, reading fields untracked, so a
     * row renamed under the filter stays shown until the query or the membership changes. Entries appended while a
     * query stands, and their folder chains, stay shown until the query changes, including across chat draft resyncs.
     * Hidden rows stay mounted, keeping their open details; a shown folder opens through `forceOpen` without writing
     * `openedRefs` until a member opens inside it, which records its folder chain as open so those details stay
     * mounted across query changes. Every SortableJS instance is disabled while the query is non-empty, and a drop
     * that ends while filtering writes nothing.
     *
     * The outermost list owns bulk selection by entry identity. Its expanded folder lists contribute visible entries,
     * and drag stays disabled while selection mode is active.
     *
     * `locked` (a chat's lore while a send or job runs in the chat, passed down to folder lists) disables drag the same
     * way, and its rows disable their write controls.
     */

    const currentCharacter = $derived(selectedCharacter());
    // The selected chat's local lorebook is edited on a copy that is saved through the chat module.
    const localLore = useLocalLoreDraft();
    const links = useLoreLinks();

    interface Props {
        submenu?: number;
        externalLoreBooks?: loreBook[];
        showFolder?: string;
        ancestorHidden?: boolean;
        onMemberOpen?: () => void;
        /** The list is read-only: no drag, and every row's write controls are disabled. */
        locked?: boolean;
    }

    let {
        submenu = 0,
        externalLoreBooks = null,
        showFolder = "",
        ancestorHidden = false,
        onMemberOpen,
        locked = false,
    }: Props = $props();
    let stb: Sortable = null;
    let destroyed = false;
    // The `disabled` option `stb` has now.
    let stbDisabled = false;
    let ele: HTMLDivElement = $state();
    let sorted = $state(0);
    let idgroup = "a" + v4(); //make should it starts with alphabetic character

    // Filter. Only the outermost list renders the field; a folder's nested list (mounted by
    // `LoreBookData`) reads the root's query and matches through context.
    const parentFilter = getContext<LoreFilter | undefined>(LORE_FILTER);
    const isRootList = !parentFilter;
    // The query resets when the shown list's owner changes: the character, the chat, or the tab
    // between them. A module's list is remounted by `ModuleSettings` for another module.
    const filterOwner = $derived(
        externalLoreBooks
            ? "module"
            : submenu === 1
              ? `chat\u0000${localLore.key}`
              : `character\u0000${currentCharacter?.chaId ?? ""}`,
    );
    let query = $derived.by(() => {
        filterOwner;
        return "";
    });
    const preparedQuery = $derived(isRootList ? prepareQuery(query) : null);
    // A position survives chat draft resyncs, which replace every entry with a JSON copy.
    let additionsQuery: PreparedQuery | null | undefined;
    let addedFrom = 0;
    // Matched once for the whole list (nested lists show the same array). The entries are read as a
    // tracked copy, so any membership change matches again; their fields are read untracked, so a
    // row renamed under the filter stays shown while it is edited.
    const rootMatches = $derived.by(() => {
        const prepared = preparedQuery;
        try {
            const list = shownList();
            const books = list ? [...list] : [];
            if (prepared !== additionsQuery) {
                additionsQuery = prepared;
                addedFrom = books.length;
            }
            addedFrom = Math.min(addedFrom, books.length);
            if (!prepared) return null;
            return untrack(() => filterMatches(books, prepared, links.parent, addedFrom));
        } catch (error) {
            // The list can belong to a removed record (for example a deleted module).
            if (error instanceof DetachedWrapperError) return prepared ? new Set<loreBook>() : null;
            throw error;
        }
    });
    const folderChain = $derived([...(parentFilter?.chain ?? []), showFolder || ""]);
    setContext<LoreFilter>(
        LORE_FILTER,
        parentFilter
            ? {
                  get query() {
                      return parentFilter.query;
                  },
                  get matches() {
                      return parentFilter.matches;
                  },
                  get chain() {
                      return folderChain;
                  },
              }
            : {
                  get query() {
                      return preparedQuery;
                  },
                  get matches() {
                      return rootMatches;
                  },
                  get chain() {
                      return folderChain;
                  },
              },
    );
    /** Whether `book` is a direct entry of this list: at the root, or in the shown folder. */
    const inThisList = (book: loreBook) => (!showFolder && !book.folder) || showFolder === book.folder;
    const filtering = () => (parentFilter ? parentFilter.query : preparedQuery) !== null;
    let selectionSession = $state.raw<{ owner: string } | null>(null);
    let selectedRefs = $state(new Map<loreBook, symbol>());
    let moveDestination = $state("");
    let deletingSelection = $state(false);
    const isSelected = (book: loreBook) => selectedRefs.get(book) === recordValueIdentity(book);
    const parentSelection = getContext<LoreSelection | undefined>(LORE_SELECTION);
    const selection =
        parentSelection ??
        setContext<LoreSelection>(LORE_SELECTION, {
            active: () => selectionSession?.owner === filterOwner && !locked,
            has: isSelected,
            toggle: (book, checked) => {
                if (!selecting() || !listHolding(book) || book.mode === "folder") return;
                const next = new Map(selectedRefs);
                if (checked) next.set(book, recordValueIdentity(book));
                else next.delete(book);
                selectedRefs = next;
            },
            visibleLists: new Set(),
        });
    const selecting = () => selection.active();
    const dragOff = () => filtering() || selecting() || locked;
    const matches = $derived(parentFilter ? parentFilter.matches : rootMatches);
    /** Whether the filter hides `book` (a row the shown list holds). */
    const filteredOut = (book: loreBook) => !!matches && !matches.has(book);
    /**
     * A shown folder is expanded while filtering, without writing `openedRefs`. A folder whose key
     * this list or one above it already shows is not (an imported list can repeat a key), nor is one
     * without a key.
     */
    const filterOpens = (book: loreBook, index: number) => {
        if (!matches?.has(book) || !listHolding(book, index)) return false;
        const key = folderKey(book);
        return key !== null && !folderChain.includes(key);
    };

    // DOM stabilization waiting function
    const waitForDOMReady = async () => {
        // 1. Wait for Svelte tick - component state update completion
        await tick();

        // 2. Wait for next frame - DOM rendering completion
        await new Promise((resolve) => requestAnimationFrame(resolve));

        // 3. Element validity verification
        if (!ele || !ele.isConnected) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            if (!ele || !ele.isConnected) {
                throw new Error("Container element is not ready");
            }
        }

        // Drag is off while filtering: no instance is created to wait for.
        if (untrack(filtering)) return;

        // 4. Calculate expected number of child elements
        let expectedElements = 0;
        if (externalLoreBooks) {
            expectedElements = externalLoreBooks.filter(inThisList).length;
        } else if (submenu === 1) {
            expectedElements = localLore.value.filter(inThisList).length;
        } else {
            expectedElements = currentCharacter.globalLore.filter(inThisList).length;
        }

        // 5. Wait until all child elements are rendered (max 200ms)
        let attempts = 0;
        const maxAttempts = 20;
        while (ele.children.length < expectedElements && attempts < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 10));
            attempts++;
        }

        // 6. Final stabilization wait (short time)
        await new Promise((resolve) => setTimeout(resolve, 10));
    };

    const destroyStb = () => {
        const instance = stb;
        stb = null;
        try {
            instance?.destroy();
        } catch (error) {
            // Ignore destroy failure (may already be removed)
        }
    };

    // SortableJS recreation function
    const recreateStb = async () => {
        destroyStb();

        // Svelte reactivity trigger - force re-render {#key} block by changing sorted value
        sorted += 1;

        // Wait for DOM stabilization (dynamic measurement)
        try {
            await waitForDOMReady();
        } catch (error) {
            console.warn("DOM stabilization failed:", error);
            // Fallback to short fixed wait
            await sleep(100);
        }

        // Reactivate drag function only when lorebook detail is not open
        // (drag should be disabled when detail is open)
        if (openedDetails === 0) {
            try {
                createStb(); // Create new SortableJS instance
            } catch (error) {
                console.error("Failed to recreate sortable:", error);
                // Retry
                await sleep(50);
                try {
                    createStb();
                } catch (retryError) {
                    console.error("Retry failed:", retryError);
                }
            }
        }
    };

    const createStb = () => {
        if (stb || destroyed || !ele || openedDetails > 0) return;
        // Every instance starts with the current drag state.
        const disabled = untrack(dragOff);
        stbDisabled = disabled;
        stb = Sortable.create(ele, {
            ...sortableOptions,
            disabled,
            group: "lorebook", // Enable cross-container drag
            swapThreshold: 0.9, // More sensitive drag response
            preventOnFilter: false, // Allow click events on filtered elements
            animation: 150, // Animation
            chosenClass: "risu-chosen-item", // Class for the item being dragged
            ghostClass: "risu-ghost-item", // Class for the drop placeholder

            onEnd: async (evt) => {
                // Basic condition check
                if (!evt.from || !evt.to) {
                    alertError("Error: 'evt.from' or 'evt.to' is null");
                    await recreateStb();
                    return;
                }

                if (evt.oldIndex === undefined || evt.newIndex === undefined) {
                    alertError("Error: oldIndex or newIndex is undefined");
                    await recreateStb();
                    return;
                }

                // Cancel movement when a drop leaves the row in place or drag was disabled during the gesture.
                if ((evt.oldIndex === evt.newIndex && evt.from === evt.to) || untrack(dragOff)) {
                    // The re-render below rebuilds this list only: take the row back from another one.
                    if (evt.item.parentNode !== evt.from) {
                        evt.from.insertBefore(evt.item, evt.from.children[evt.oldIndex] ?? null);
                    }
                    await recreateStb();
                    return;
                }

                // ===== Stage 1: Revert SortableJS DOM manipulation =====
                // SortableJS automatically manipulates DOM upon drag completion,
                // but Svelte uses data-driven rendering, so DOM manipulation must be invalidated
                const originalParent = evt.from; // Drag start container
                const originalIndex = evt.oldIndex; // Drag start position

                // Invalidate DOM manipulation: return item to original position
                // (so Svelte can render correctly after data change)
                if (originalParent && evt.item.parentNode !== originalParent) {
                    const referenceNode = originalParent.children[originalIndex];
                    if (referenceNode) {
                        // Insert before if another element exists at original position
                        originalParent.insertBefore(evt.item, referenceNode);
                    } else {
                        // Append to end if original position was last
                        originalParent.appendChild(evt.item);
                    }
                }

                // ===== Stage 2: Collect drag event information =====
                // Identify source and target folders (using data-show-folder attribute)
                const sourceFolder = evt.from.getAttribute("data-show-folder") || "";
                const targetFolder = evt.to.getAttribute("data-show-folder") || "";
                const oldIndex = evt.oldIndex; // Drag start index provided by SortableJS
                const newIndex = evt.newIndex; // Drag end index provided by SortableJS

                // ===== Stage 3: Identify current data array =====
                // Select the correct data array based on component props and state
                let currentArray: loreBook[];
                if (externalLoreBooks) {
                    // Use externally passed lorebook array
                    currentArray = externalLoreBooks;
                } else if (submenu === 1) {
                    // Use local chat lorebook
                    currentArray = localLore.value;
                } else {
                    // Use character global lorebook (default)
                    currentArray = currentCharacter.globalLore;
                }

                const sourceIdx = oldIndex; // Store SortableJS provided index

                let realSourceIdx = sourceIdx;

                // Abort if invalid index (0 is valid index, so check !== undefined)
                if (realSourceIdx === undefined || realSourceIdx === null || realSourceIdx < 0) return;
                const movedItem = currentArray[realSourceIdx]; // Actual item to move
                if (!movedItem) return;

                // ===== Stage 4: Array reconstruction and data application (improved logic) =====

                // 4-1. Create copies of item to move and array
                const newArray = [...currentArray]; // Copy array
                const updatedMovedItem = { ...movedItem }; // Copy item to move
                let moveFolder = false;

                // 4-2. Change folder property of copied item
                if (sourceFolder !== targetFolder) {
                    if (targetFolder) {
                        updatedMovedItem.folder = targetFolder;
                    } else {
                        delete updatedMovedItem.folder;
                    }
                    moveFolder = true;
                }

                // 4-3. Sort item to appropriate position
                let finalNewIndex = newIndex; // Final insertion position
                if (moveFolder && oldIndex < newIndex) {
                    finalNewIndex -= 1; // Adjust index when moving folder
                }

                // 4-3-1. Move item in array using oldIndex and modified finalNewIndex
                // First remove original item from array

                newArray.splice(realSourceIdx, 1);

                // SortableJS newIndex means final target position, so use without adjustment
                let adjustedFinalIndex = finalNewIndex;

                // Only perform range check
                if (adjustedFinalIndex > newArray.length) {
                    adjustedFinalIndex = newArray.length;
                }

                // For debugging: output drag and drop information
                /*
                alertError('=== Drag and Drop Debugging Info ===\n' +
                          'finalNewIndex: ' + finalNewIndex + '\n' +
                          'realSourceIdx: ' + realSourceIdx + '\n' +
                          'newArray.length (제거 후): ' + newArray.length + '\n' +
                          'adjustedFinalIndex: ' + adjustedFinalIndex + '\n' +
                          'oldIndex < newIndex: ' + (moveFolder && oldIndex < newIndex));*/

                // Insert updated item at new position
                newArray.splice(adjustedFinalIndex, 0, updatedMovedItem);

                // 4-3-2. Reorganize entire array according to folder structure in O(N)
                const sortedArray: loreBook[] = [];
                const processedItems = new Set<loreBook>();
                const folderKeys = new Set<string>();
                for (const item of newArray) {
                    if (item.mode === "folder" && item.key) {
                        folderKeys.add(item.key);
                    }
                }
                const childrenByFolder = new Map<string, loreBook[]>();
                for (const item of newArray) {
                    if (item.folder && folderKeys.has(item.folder)) {
                        const bucket = childrenByFolder.get(item.folder);
                        if (bucket) {
                            bucket.push(item);
                        } else {
                            childrenByFolder.set(item.folder, [item]);
                        }
                    }
                }

                const visitItem = (item: loreBook) => {
                    if (processedItems.has(item)) return;
                    processedItems.add(item);
                    sortedArray.push(item);
                    if (item.mode === "folder" && item.key) {
                        const children = childrenByFolder.get(item.key);
                        if (children) {
                            for (const child of children) {
                                visitItem(child);
                            }
                        }
                    }
                };

                for (const item of newArray) {
                    if (!item.folder || !folderKeys.has(item.folder)) {
                        visitItem(item);
                    }
                }
                for (const item of newArray) {
                    if (!processedItems.has(item)) {
                        visitItem(item);
                    }
                }

                // Assign final sorted array to newArray
                newArray.splice(0, newArray.length, ...sortedArray);

                // 4-4. Apply final changed array to appropriate data store
                commitList(newArray);

                // ===== Stage 5: Force UI synchronization and SortableJS reinitialization =====
                // Remove existing SortableJS instance (prevent DOM inconsistency due to data change)
                await recreateStb();
            },
        });
    };

    onMount(createStb);
    onMount(() => {
        // A folder list is mounted only while its folder is expanded, including filter-forced expansion.
        const visibleEntries = () =>
            ancestorHidden
                ? []
                : readBooks().filter((book) => book.mode !== "folder" && inThisList(book) && !filteredOut(book));
        selection.visibleLists.add(visibleEntries);
        return () => selection.visibleLists.delete(visibleEntries);
    });

    // Keep the existing instance in sync when drag is disabled or enabled.
    $effect(() => {
        const disabled = dragOff();
        untrack(() => {
            if (stb && stbDisabled !== disabled) {
                stb.option("disabled", disabled);
                stbDisabled = disabled;
            }
        });
    });

    // Rows are keyed by their entry and bind to the entry they were mounted for. A row whose
    // entry the shown list no longer holds (deleted, or the list now belongs to another character,
    // chat, or module) gets a throwaway entry: a write it still makes while it unmounts (a focused
    // prompt's `change` as Chrome removes it) lands nowhere, and reading it never throws.
    const shownList = (): loreBook[] => {
        if (externalLoreBooks) return externalLoreBooks;
        if (submenu === 1) return localLore.value;
        return selectedCharacter()?.globalLore;
    };
    function readBooks(): loreBook[] {
        try {
            return [...(shownList() ?? [])];
        } catch (error) {
            if (error instanceof DetachedWrapperError) return [];
            throw error;
        }
    }

    function commitList(books: loreBook[]) {
        if (externalLoreBooks) {
            // Update the passed list in place, with one record write when it belongs to a module.
            replaceRecordList(externalLoreBooks, books);
        } else if (submenu === 1) {
            localLore.value = books;
        } else {
            currentCharacter.globalLore = books;
        }
    }

    function clearSelection() {
        selectedRefs = new Map();
    }

    function exitSelection() {
        selectionSession = null;
        moveDestination = "";
        clearSelection();
    }

    function toggleSelection() {
        if (locked) return;
        if (selecting()) exitSelection();
        else selectionSession = { owner: filterOwner };
    }

    $effect.pre(() => {
        if (isRootList && selectionSession && !selecting()) untrack(exitSelection);
    });

    const moveFolders = $derived(
        isRootList && selecting() ? readBooks().filter((book) => book.mode === "folder" && book.key) : [],
    );
    const canMove = $derived(moveDestination === "" || moveFolders.some((folder) => folder.key === moveDestination));

    function editableBooks(session = selectionSession): loreBook[] | null {
        if (destroyed || !selecting() || session !== selectionSession) return null;
        if (!externalLoreBooks && submenu === 1) {
            const ref = currentChatRef();
            if (!ref || localLore.key !== `${ref.chaId}\u0000${ref.chatId}` || loreWriteFenced(ref)) return null;
        }
        return readBooks();
    }

    function selectVisible() {
        if (!selecting()) return;
        const next = new Map(selectedRefs);
        for (const getVisible of selection.visibleLists) {
            for (const book of getVisible()) next.set(book, recordValueIdentity(book));
        }
        selectedRefs = next;
    }

    function updateSelected(update: (book: loreBook) => loreBook) {
        const books = editableBooks();
        if (!books) return;

        const selectedIndices = new Set<number>();
        const next = books.map((book, index) => {
            if (!isSelected(book) || book.mode === "folder") return book;
            selectedIndices.add(index);
            return update(book);
        });
        if (!next.some((book, index) => book !== books[index])) return;

        commitList(next);
        // Only this write's replacements inherit selection. External replacements are pruned by identity.
        selectedRefs = new Map(
            readBooks().flatMap((book, index) =>
                selectedIndices.has(index) ? [[book, recordValueIdentity(book)]] : [],
            ),
        );
    }

    function setSelectedActive(active: boolean) {
        updateSelected((book) =>
            book.mode === "child" || book.alwaysActive === active ? book : { ...book, alwaysActive: active },
        );
    }

    function moveSelected() {
        if (!canMove) return;
        updateSelected((book) =>
            (book.folder || "") === moveDestination ? book : { ...book, folder: moveDestination || undefined },
        );
    }

    async function deleteSelected() {
        const session = selectionSession;
        const books = editableBooks(session);
        if (!books || deletingSelection) return;
        const targets = new Map<symbol, loreBook>(
            books
                .filter((book) => isSelected(book) && book.mode !== "folder")
                .map((book) => [recordValueIdentity(book), book]),
        );
        if (targets.size === 0) return;

        const chatTarget = !externalLoreBooks && submenu === 0 ? currentChatRef() : null;
        const chatOwner = chatTarget ? chatOwnerToken(chatTarget.chaId) : null;
        const linkedTo = (entries: Iterable<loreBook>) => {
            const ids = idsLostWith(readBooks(), entries);
            return (entry: Pick<loreBook, "id" | "mode">) => entry.mode === "child" && !!entry.id && ids.has(entry.id);
        };
        if (
            chatTarget &&
            chatFollowsHead(chatTarget) &&
            loreWriteFenced(chatTarget) &&
            (selectedChat()?.localLore ?? []).some(linkedTo(targets.values()))
        ) {
            alertError(language.chatGenerating);
            return;
        }

        deletingSelection = true;
        const releaseChat = chatTarget ? pinChat(chatTarget) : undefined;
        try {
            if (!(await alertConfirm(language.loreBulk.deleteConfirm(targets.size)))) return;
            const confirmed = editableBooks(session);
            if (!confirmed) return;
            const needsLinks = confirmed.some((book) => targets.has(recordValueIdentity(book)) && book.id);
            const needsChat = chatTarget && chatFollowsHead(chatTarget) && needsLinks;
            if (needsChat) await ensureChatWindowLoaded(chatTarget);
            const chat = needsChat ? findChat(chatTarget) : undefined;
            const live = editableBooks(session);
            if (!live) return;

            const removed = live.filter((book) => book.mode !== "folder" && targets.has(recordValueIdentity(book)));
            if (removed.length === 0) return;
            if (chatTarget && chat && chatOwnerToken(chatTarget.chaId) === chatOwner && chatFollowsHead(chatTarget)) {
                const local = chat.localLore ?? [];
                const isRemovedChild = linkedTo(removed);
                if (local.some(isRemovedChild)) {
                    if (loreWriteFenced(chatTarget)) {
                        alertError(language.chatGenerating);
                        return;
                    }
                    setChatMeta(chatTarget, { localLore: local.filter((entry) => !isRemovedChild(entry)) });
                }
            }
            const removedRefs = new Set(removed);
            commitList(live.filter((book) => !removedRefs.has(book)));
        } catch (error) {
            alertError(error);
        } finally {
            releaseChat?.();
            deletingSelection = false;
        }
    }

    const listHolding = (book: loreBook, index = -1): loreBook[] | null => {
        try {
            const list = shownList();
            // Derived membership can be stale while a nested list is inert/destroyed. Read the
            // live list, using the row index only as a hint: identity must still match. This keeps
            // repeated binding reads O(1) in the usual case, with a scan only after a row moves.
            return list && (list[index] === book || list.includes(book)) ? list : null;
        } catch (error) {
            // The list itself can belong to a removed record (for example a deleted module).
            if (error instanceof DetachedWrapperError) return null;
            throw error;
        }
    };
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
    const liveEntry = (book: loreBook, index: number) => (listHolding(book, index) ? book : goneEntry());
    const replaceEntry = (book: loreBook, next: loreBook) => {
        const list = listHolding(book);
        if (!list) return;
        const index = list.indexOf(book);
        if (index !== -1) list[index] = next;
    };
    const setFolderActive = (book: loreBook, active: boolean) => {
        const list = listHolding(book);
        const key = list && folderKey(book);
        if (!key) return;
        for (const item of list) {
            if (item.folder === key && item.mode !== "child") item.alwaysActive = active;
        }
    };
    /**
     * Removes `book` (a folder with its unshared subtree, or alone when `shared`) from the shown list when
     * `expectedIdentity` and the confirmed `plan` (outer sharing, removed identities, and lost ids) still match;
     * reports whether the deletion ran.
     */
    const removeEntry = (book: loreBook, expectedIdentity: symbol | null, plan?: LoreBookRemovalPlan): boolean => {
        if (expectedIdentity === null) return false;
        const lore = listHolding(book);
        if (!lore) return false;
        try {
            if (recordValueIdentity(book) !== expectedIdentity) return false;
        } catch (error) {
            if (error instanceof DetachedWrapperError) return false;
            throw error;
        }
        const live = computeRemoval(lore, book);
        if (!live) return false;
        if (plan) {
            // Abort if outer sharing, any descendant's sharing/membership, or lost ids changed during confirmation.
            if (
                live.plan.shared !== plan.shared ||
                !sameSet(live.plan.removedIdentities, plan.removedIdentities) ||
                !sameSet(live.plan.removedIds, plan.removedIds)
            ) {
                return false;
            }
        } else if (live.plan.shared || live.removed.size !== 1) {
            return false;
        }
        for (const item of live.removed) {
            if (openedRefs.has(item)) {
                onClose(item.mode !== "folder", item);
            }
        }
        if (live.removed.size > 1) {
            // Filter out the folder and its removable descendants in place (one write of the list).
            replaceRecordList(
                lore,
                lore.filter((item) => !live.removed.has(item)),
            );
        } else {
            const index = lore.indexOf(book);
            if (index !== -1) lore.splice(index, 1);
        }
        return true;
    };

    let openedDetails = 0; // Count only lorebook details (for drag deactivation)
    let openedRefs = $state(new Set<loreBook>()); // Track both folders + lorebooks (for UI state)

    // Track list membership, never filter visibility: hidden rows keep their open details.
    const heldBooks = $derived(new Set(readBooks()));
    $effect(() => {
        const held = heldBooks;
        untrack(() => {
            const refs = new Set([...openedRefs].filter((book) => held.has(book)));
            const hadDetails = openedDetails > 0;
            openedDetails = [...refs].filter((book) => book.mode !== "folder").length;
            if (refs.size !== openedRefs.size) openedRefs = refs;
            if (hadDetails && openedDetails === 0) createStb();
            if (isRootList && selectedRefs.size > 0) {
                const retained = new Map<loreBook, symbol>();
                for (const [book, identity] of selectedRefs) {
                    if (held.has(book) && recordValueIdentity(book) === identity) retained.set(book, identity);
                }
                if (retained.size !== selectedRefs.size) selectedRefs = retained;
            }
        });
    });

    const openFolders = $derived.by(() => {
        let count = 0;
        for (const ref of openedRefs) {
            // A ref the list no longer holds may be a removed record element: never read it.
            if (heldBooks.has(ref) && ref?.mode === "folder") count++;
        }
        return count;
    });

    const onOpen = (isDetail: boolean, bookRef: loreBook) => {
        if (openedRefs.has(bookRef) || !listHolding(bookRef)) return;
        if (isDetail) {
            // Disable drag only when lorebook detail opens
            openedDetails += 1;
            destroyStb();
        }
        if (bookRef) {
            openedRefs.add(bookRef);
            openedRefs = new Set(openedRefs); // Trigger reactivity
            onMemberOpen?.();
        }
    };
    const onClose = (isDetail: boolean, bookRef: loreBook) => {
        if (!openedRefs.has(bookRef)) return;
        if (isDetail) {
            // Consider reactivating drag only when lorebook detail closes
            openedDetails -= 1;
            if (openedDetails === 0) {
                createStb();
            }
        }
        if (bookRef) {
            openedRefs.delete(bookRef);
            openedRefs = new Set(openedRefs); // Trigger reactivity
        }
    };

    onDestroy(() => {
        destroyed = true;
        destroyStb();
    });
</script>

{#if isRootList}
    <TextInput
        size="sm"
        className={locked ? "block h-7 w-full mb-2" : "block h-7 w-[calc(100%-5.5rem)]"}
        placeholder={language.search}
        bind:value={() => query, (next) => (query = next)}
    />
    {#if !locked}
        <Button size="sm" styled="outlined" className="block -mt-7 mb-2 ml-auto h-7 w-20" onclick={toggleSelection}>
            {selecting() ? language.loreBulk.done : language.loreBulk.select}
        </Button>
    {/if}
    {#if selecting()}
        <div class="mb-2 flex flex-col gap-2">
            <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm text-textcolor2" role="status">
                    {language.loreBulk.selectedCount(selectedRefs.size)}
                </span>
                <Button size="sm" styled="outlined" onclick={selectVisible}>{language.loreBulk.selectVisible}</Button>
                <Button size="sm" styled="outlined" disabled={selectedRefs.size === 0} onclick={clearSelection}
                    >{language.loreBulk.clear}</Button
                >
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={selectedRefs.size === 0}
                    onclick={() => setSelectedActive(true)}>{language.loreBulk.alwaysActiveOn}</Button
                >
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={selectedRefs.size === 0}
                    onclick={() => setSelectedActive(false)}>{language.loreBulk.alwaysActiveOff}</Button
                >
                <Button
                    size="sm"
                    styled="danger"
                    disabled={selectedRefs.size === 0 || deletingSelection}
                    onclick={deleteSelected}>{language.loreBulk.deleteSelected}</Button
                >
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <label class="flex min-w-0 items-center gap-2 text-sm text-textcolor2">
                    {language.loreBulk.moveToFolder}
                    <SelectInput
                        size="sm"
                        className="min-w-0"
                        bind:value={moveDestination}
                        disabled={selectedRefs.size === 0}
                    >
                        <option value="">{language.loreBulk.noFolder}</option>
                        {#each moveFolders as folder (folder)}
                            <option value={folder.key}>{folder.comment || language.loreBulk.unnamedFolder}</option>
                        {/each}
                    </SelectInput>
                </label>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={selectedRefs.size === 0 || !canMove}
                    onclick={moveSelected}>{language.loreBulk.apply}</Button
                >
            </div>
        </div>
    {/if}
{/if}
{#key sorted}
    <div
        class="border-solid border-selected p-2 flex flex-col border-1 rounded-md risu-panel risu-list"
        bind:this={ele}
        data-show-folder={showFolder || ""}
    >
        {#if externalLoreBooks}
            {@const visibleItems = externalLoreBooks.filter((book) => inThisList(book) && !filteredOut(book))}
            {@const lastVisibleItem = visibleItems[visibleItems.length - 1]}
            {#if externalLoreBooks.length === 0}
                <span class="text-textcolor2">No Lorebook</span>
            {:else}
                {#if isRootList && filtering() && visibleItems.length === 0}
                    <span class="text-textcolor2">{language.noMatchingLorebooks}</span>
                {/if}
                {#each externalLoreBooks as book, i (book)}
                    {#if inThisList(book)}
                        <LoreBookData
                            {idgroup}
                            bind:value={() => liveEntry(book, i), (next) => replaceEntry(book, next)}
                            idx={i}
                            isOpen={!!listHolding(book, i) && openedRefs.has(book)}
                            forceOpen={filterOpens(book, i)}
                            hidden={filteredOut(book)}
                            {ancestorHidden}
                            {openFolders}
                            isLastInContainer={book === lastVisibleItem}
                            onRemove={(expectedIdentity, plan) => removeEntry(book, expectedIdentity, plan)}
                            onFolderActive={(active) => setFolderActive(book, active)}
                            onOpen={(isDetail = true) => onOpen(isDetail, book)}
                            onClose={(isDetail = true) => onClose(isDetail, book)}
                            {locked}
                            {externalLoreBooks}
                        />
                    {:else}
                        <!-- Hidden marker for filtered items (for SortableJS) -->
                        <div data-risu-idx={i} data-risu-idgroup={idgroup} style="display: none;"></div>
                    {/if}
                {/each}
            {/if}
        {:else if submenu === 0}
            {@const visibleItems = currentCharacter.globalLore.filter((book) => inThisList(book) && !filteredOut(book))}
            {@const lastVisibleItem = visibleItems[visibleItems.length - 1]}
            {#if currentCharacter.globalLore.length === 0}
                <span class="text-textcolor2">No Lorebook</span>
            {:else}
                {#if isRootList && filtering() && visibleItems.length === 0}
                    <span class="text-textcolor2">{language.noMatchingLorebooks}</span>
                {/if}
                {#each currentCharacter.globalLore as book, i (book)}
                    {#if inThisList(book)}
                        <LoreBookData
                            {idgroup}
                            bind:value={() => liveEntry(book, i), (next) => replaceEntry(book, next)}
                            idx={i}
                            isOpen={!!listHolding(book, i) && openedRefs.has(book)}
                            forceOpen={filterOpens(book, i)}
                            hidden={filteredOut(book)}
                            {ancestorHidden}
                            {openFolders}
                            isLastInContainer={book === lastVisibleItem}
                            onRemove={(expectedIdentity, plan) => removeEntry(book, expectedIdentity, plan)}
                            onFolderActive={(active) => setFolderActive(book, active)}
                            onOpen={(isDetail = true) => onOpen(isDetail, book)}
                            onClose={(isDetail = true) => onClose(isDetail, book)}
                            {locked}
                            bind:externalLoreBooks={currentCharacter.globalLore}
                        />
                    {:else}
                        <!-- Hidden marker for filtered items (for SortableJS) -->
                        <div data-risu-idx={i} data-risu-idgroup={idgroup} style="display: none;"></div>
                    {/if}
                {/each}
            {/if}
        {:else if submenu === 1}
            {@const visibleItems = localLore.value.filter((book) => inThisList(book) && !filteredOut(book))}
            {@const lastVisibleItem = visibleItems[visibleItems.length - 1]}
            {#if localLore.value.length === 0}
                <span class="text-textcolor2">No Lorebook</span>
            {:else}
                {#if isRootList && filtering() && visibleItems.length === 0}
                    <span class="text-textcolor2">{language.noMatchingLorebooks}</span>
                {/if}
                {#each localLore.value as book, i (book)}
                    {#if inThisList(book)}
                        <LoreBookData
                            {idgroup}
                            bind:value={() => liveEntry(book, i), (next) => replaceEntry(book, next)}
                            idx={i}
                            isOpen={!!listHolding(book, i) && openedRefs.has(book)}
                            forceOpen={filterOpens(book, i)}
                            hidden={filteredOut(book)}
                            {ancestorHidden}
                            {openFolders}
                            isLastInContainer={book === lastVisibleItem}
                            onRemove={(expectedIdentity, plan) => removeEntry(book, expectedIdentity, plan)}
                            onFolderActive={(active) => setFolderActive(book, active)}
                            onOpen={(isDetail = true) => onOpen(isDetail, book)}
                            onClose={(isDetail = true) => onClose(isDetail, book)}
                            {locked}
                            bind:externalLoreBooks={localLore.value}
                        />
                    {:else}
                        <!-- Hidden marker for filtered items (for SortableJS) -->
                        <div data-risu-idx={i} data-risu-idgroup={idgroup} style="display: none;"></div>
                    {/if}
                {/each}
            {/if}
        {/if}
    </div>
{/key}
