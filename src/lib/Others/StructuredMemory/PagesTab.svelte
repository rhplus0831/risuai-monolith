<script lang="ts">
    import MemoryEntryList from "./MemoryEntryList.svelte";
    import MemoryPageShifts from "./MemoryPageShifts.svelte";
    import MemoryTwoPane from "./MemoryTwoPane.svelte";
    import { focusNewMemoryForm } from "./focusNewMemoryForm";
    import {
        ChevronDownIcon,
        ChevronRightIcon,
        CircleQuestionMarkIcon,
        CornerDownLeftIcon,
        LockIcon,
        PlusIcon,
    } from "@lucide/svelte";
    import { getAbortSignal, onDestroy, tick, untrack } from "svelte";
    import { v4 } from "uuid";
    import { useEditorDraft, useEditorDraftScope } from "src/ts/gui/editorDrafts.svelte";
    import { chatOwnerToken } from "src/ts/storage/chatStore.svelte";
    import { language } from "src/lang";
    import { formatBytes } from "src/lib/Others/RequestLogs/requestLogView";
    import { alertConfirm, alertError, alertToast } from "src/ts/alert";
    import {
        CHAT_MEMORY_WRITE_DEADLINE_MS,
        editStructuredMemory,
        findStructuredMemory,
        importStructuredMemoryPackage,
        memoryItemsUsed,
        memoryPageSlotsUsed,
        memoryPanelGreeting,
        pruneStructuredMemoryTrash,
        readStructuredMemoryCoverage,
        type StructuredMemoryCoverage,
        memoryMessageIndexes,
        memoryPageHistoryView,
        memoryPageOrder,
        memoryPagesFoldedPreference,
        memoryPagesOrderPreference,
        memoryPagesSession,
        memoryPageTree,
        MEMORY_PAGE_ORDERS,
        memoryTextDiff,
        memoryTextSearch,
        parseMemoryPageOrder,
        parseMemoryPagesFolded,
        readStructuredMemoryContents,
        readStructuredMemoryFacts,
        readStructuredMemoryRecord,
        readStructuredMemorySceneBudget,
        revertStructuredMemoryChange,
        structuredMemoryPageTool,
        type MemoryDiffPart,
        type MemoryPageHistoryRow,
        type MemoryPanelTabProps,
        type StructuredMemoryFindResult,
        type StructuredMemoryResult,
    } from "src/ts/process/structuredMemory.svelte";
    import { getModelInfoForMode } from "src/ts/model/modellist";
    import { pluginHooks } from "src/ts/plugins/pluginHooks";
    import { chatDisplayIds } from "src/ts/storage/chatBinding.svelte";
    import { findCharacter } from "src/ts/storage/characterStore.svelte";
    import { settledEffectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { chatEntry, findChat, heldChatRevision, setChatMeta, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { tabTokenScope } from "src/ts/tokenizer";
    import { chatHypaV3Preset } from "../../../../shared/chatMemory.ts";
    import { hasDynamicSlot } from "../../../../shared/prompt.ts";
    import { selectSingleFileHandle } from "src/ts/util";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import type { loreBook } from "../../../../shared/database.ts";
    import {
        CHARACTER_SECTION_SLOTS,
        PAGE_SLOT_SCHEMAS,
        allowedProseSlots,
        allowedEntrySlots,
        isFreeHeadingPageType,
        isPageProseSlot,
        MEMORY_CONTEXT_MODES,
        MEMORY_CREATABLE_PAGE_TYPES,
        MEMORY_FIND_HITS_MAX,
        MEMORY_FIND_QUERY_CHARS,
        memorySectionHealthBudget,
        memorySectionOverBudget,
        memoryThreadEnded,
        relationshipTargetKey,
        type MemoryRelationship,
        type MemoryRelationshipTarget,
        storedMemoryGreeting,
        STRUCTURED_MEMORY_LIMITS,
        type MemoryContextMode,
        type MemoryCreatablePageType,
        type MemoryPage,
        type MemoryPageType,
        type MemoryFact,
        type MemoryFactHolder,
        type MemoryFactVisibility,
        type MemoryKnowledgeStance,
        MEMORY_FACT_VISIBILITIES,
        MEMORY_KNOWLEDGE_STANCES,
        type MemorySection,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryCompactPreviewResult,
        type StructuredMemoryEdit,
        type StructuredMemoryEditAnswer,
        type StructuredMemoryImportAnswer,
        type StructuredMemoryPageTool,
        type StructuredMemoryRecordAnswer,
    } from "../../../../shared/structuredMemory.ts";
    import { pressMemoryCompactPreview } from "./memoryRecordPress";
    import GreetingCitation from "./GreetingCitation.svelte";
    import MemoryFactHolders from "./MemoryFactHolders.svelte";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { codeText, memoryReadFailureText } from "./memoryText";
    import {
        DIVIDED_LIST,
        DIVIDED_LIST_ROW,
        PROSE_LINE_HEIGHT,
        SECTION_CONTENT_GAP,
        SECTION_HEADING,
        SECTION_STACK_GAP,
    } from "./panelStyles";
    import { groupPageShifts } from "./relationshipGraph";

    /**
     * Pages keeps a revision-bound copy of one page. Edits through
     * src/ts/process/structuredMemory.svelte.ts send only `StructuredMemoryEdit`, never a whole record;
     * the server decides all other fields. A refusal restores the copy and rereads; a success supplies the
     * next revision. A revert waits for the server's answer because only it knows the restored content.
     *
     * Read is the initial view, for reading: title, type, aliases, links, and non-blank sections with
     * plain text flags, the current state first. Its headings are small labels, its links to records
     * are quiet, its text column is capped, and a section's "(was: ...)" lines stay folded behind a
     * count until asked for; the fold closes again on another selection. Manage holds the page tools, section controls, sources, and history. The choice lasts across page
     * selections while mounted; trash and `only: "unsupported"` show Manage without changing that choice.
     * Links name live pages by title and select them, or open Pages from the unsupported view; missing
     * links show disabled ids, and sending disables live links.
     *
     * The tree groups title matches by type with the scene first. Each other group shows its match count.
     * Folding and order within groups are device-local. The selected page's group opens automatically,
     * and a title filter opens all matching groups and resets the row budget. The budget counts open rows
     * and extends through the selection when it is in the tree. The trash stays unfiltered. Search text
     * submits the filter input, including in chats with only events, and replaces the tree with bounded
     * plain-text hits until the trimmed input changes; its button shows only for typed text whose hits are
     * not already showing. `memoryTextSearch` reruns the submitted query on refresh. A page the last send
     * used carries a dot in the tree, which one legend line names and counts among the listed pages.
     *
     * One page lookup per selection and refresh answers what the events and threads say of the page.
     * Read asks for it at once and shows, each only when it has rows: what the page knows or believes,
     * relationship shifts grouped by counterparty with history and a 1-hop view, the threads naming it, and the events
     * naming it. Manage keeps the events alone behind a closed row and asks when it opens. The event list
     * is newest first with unknown positions last, and shows the newest `RECENT_EVENTS` and every event
     * graded important until a person asks for all, so a page every event names stays short. Chat,
     * selection or refresh changes cancel superseded reads.
     *
     * An open section editor keeps its base body. A read or revert that changes that body closes the editor
     * with `changed`, so an old draft cannot replace new writer text. Read-only keeps the draft and disables
     * Save; the read when it falls checks the same base. Title and alias drafts also close when their
     * stored base changes, so they cannot overwrite a newer name. Types and links have no editor.
     * A new page, of any type but the scene, uses the contents revision without a selected page; new
     * sections use the held page's edit route. Accepted edits refresh contents and advance its revision
     * immediately for a new page. A new character page takes one of the fixed slots as its heading.
     * Section headings use `pages.headings`, with unknown keys shown literally. All record text stays plain.
     *
     * `memoryPageHistoryView` in src/ts/process/structuredMemory.svelte.ts supplies both sides of each
     * history diff. One diff opens at a time and renders as spans. A target with `historyId`
     * selects Manage and opens that diff only after its page is held, keeping its scroll request until
     * both the diff and history list render. Only a Pages target changes this selection. A new selection
     * or a person's history click cancels the scroll.
     * With `only: "unsupported"`, this same view lists flagged pages in contents order within each plain
     * group, selects the next flagged page after resolution, and offers evidence keeps and the latest
     * retracted writer revert for flagged sections.
     * Keeps can mark text user-corrected for rebuilds; that choice lasts only while the tab is mounted.
     */

    // A tool over a page as a whole (`StructuredMemoryPageTool`) goes that way too: the server answers
    // the page to show next, the contents are read again, and that page is selected. The trash is listed
    // under the tree; a page in it shows read-only with Restore and Delete forever. Merging, splitting,
    // deleting forever, and importing a package are confirmed first. Lorebook export writes to the
    // loaded chat at its chat revision. The panel disables the export button while readOnly.
    //

    let {
        chatRef,
        transcriptComplete,
        readOnly,
        refresh,
        manualRefresh,
        focus,
        open,
        jump,
        rebuild,
        beginContentsRead,
        only,
    }: MemoryPanelTabProps & {
        beginContentsRead?: (ref: MemoryPanelTabProps["chatRef"]) => (value: StructuredMemoryContentsAnswer) => void;
        only?: "unsupported";
        manualRefresh?: number;
    } = $props();

    /** The rows a list renders at once; a long chat stays cheap behind "show more". */
    const ROWS_AT_ONCE = 200;
    const FLAGS = ["disputed", "unsupported", "userCorrected"] as const;
    const {
        sectionBodyChars,
        sectionsPerPage,
        gradeMax,
        labelChars,
        aliasesPerPage,
        importantEventGrade,
        relationshipsPerPage,
        relationshipStandingWarningChars,
    } = STRUCTURED_MEMORY_LIMITS;
    /** The newest events a page's list shows before a person asks for all of them. */
    const RECENT_EVENTS = 5;
    /** The facts a page's knowledge list shows before a person asks for all of them. */
    const FACTS_AT_ONCE = 8;
    const PAGE_FACT_ROLES = ["knows", "believes", "unaware", "about"] as const;
    const RELATIONSHIPS_AT_ONCE = 8;
    /** The section a character's every event replaces, which Read shows first and sets apart. */
    const CURRENT_STATE = "currentState";
    const GRADES = Array.from({ length: gradeMax + 1 }, (_, grade) => grade);
    /** What makes a lore entry inactive, read by the lore activation as a decorator. */
    const LORE_INACTIVE = "@@dont_activate";

    type PageReadPart = "overview" | "relationships" | "facts" | "records";

    const text = language.structuredMemory.pages;
    const factText = language.structuredMemory.facts;
    const pageFactText = text.facts;
    const toolText = text.tools;
    const compactText = text.compact;
    const panelText = language.structuredMemory.panel;
    const threadText = language.structuredMemory.threads;
    const timelineText = language.structuredMemory.timeline;
    const revertText = language.structuredMemory.revert;
    const unsupportedText = text.unsupported;
    const readPartLabels: Record<PageReadPart, string> = {
        overview: text.headings.overview,
        relationships: text.headings.relationships,
        facts: pageFactText.title,
        records: text.records.title,
    };
    let preserve = $state(true);

    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let failure = $state<string | null>(null);
    let contentsController: AbortController | undefined;
    let mounted = true;
    onDestroy(() => {
        mounted = false;
        contentsController?.abort();
        coverageController?.abort();
        recordController?.abort();
        namingController?.abort();
        factsController?.abort();
        factsRead++;
    });
    let coverage = $state.raw<StructuredMemoryCoverage | null>(null);
    let coverageFailure = $state<string | null>(null);
    let coverageController: AbortController | undefined;
    let coverageRead: number | null = null;

    let structuredFacts = $state.raw<MemoryFact[]>([]);
    let factsRevision = $state<string | null>(null);
    let factsFailure = $state<string | null>(null);
    let factsController: AbortController | undefined;
    let factsRead = 0;
    const factsScope = $derived(`${chatRef.chaId}\u0000${chatRef.chatId}\u0000${refresh}`);
    let factsRequestKey = "";
    type PageFactFields = {
        fact: string;
        visibility: MemoryFactVisibility;
        stance: MemoryKnowledgeStance;
        holders: Pick<MemoryFactHolder, "pageId" | "stance">[];
    };
    const blankPageFact = (): PageFactFields => ({ fact: "", visibility: "common", stance: "knows", holders: [] });
    let pageFactOpen = $state(false);
    let pageFactFields = $state<PageFactFields>(blankPageFact());

    let selectedId = $state<string | null>(null);
    let pane = $state<"list" | "detail">("list");
    $effect(() => {
        if (selectedId === null) pane = "list";
    });
    let highlightedEntry = $state<{ pageId: string; entryId: string } | null>(null);
    let view = $state<string | number>("read");
    /** The tab's copy of the selected page, with the revision the next edit names. */
    let copy = $state.raw<StructuredMemoryRecordAnswer<"pages"> | null>(null);
    let sceneBudget = $state.raw<StructuredMemoryRecordAnswer["sceneBudget"] | null>();
    let recordFailure = $state<string | null>(null);
    let recordController: AbortController | undefined;
    /** One edit at a time: while one is out the controls are off and no read replaces the copy. */
    let sending = $state(false);
    let compacting = $state<string | null>(null);
    let compactPreview = $state.raw<{
        result: StructuredMemoryCompactPreviewResult;
        allowUserCorrected: boolean;
    } | null>(null);
    let previewSelection = 0;

    // A late result cannot cross a page/chat change, including leaving and returning to the same page.
    $effect(() => {
        chatRef.chaId;
        chatRef.chatId;
        selectedId;
        untrack(() => {
            previewSelection++;
            compactPreview = null;
        });
    });

    /** The open section editor, with the body it opened on. */
    let editor = $state.raw<{ heading: string; base: string } | null>(null);
    let draft = $state("");
    let relEditor = $state.raw<{ id: string; baseStanding: string; baseTarget: MemoryRelationshipTarget } | null>(null);
    let relDraftStanding = $state("");
    let relLinkOpenId = $state<string | null>(null);
    let relLinkPageId = $state("");
    let relAddOpen = $state(false);
    let relAddMode = $state<"page" | "name">("page");
    let relAddPageId = $state("");
    let relAddName = $state("");
    let relAddStanding = $state("");

    let newNoteOpen = $state(false);
    let newNoteType = $state<MemoryCreatablePageType>("note");
    let newNoteTitle = $state("");
    let newNoteHeading = $state("");
    let newNoteFreeHeading = $state("");
    let newNoteBody = $state("");
    let sectionAddOpen = $state(false);
    let sectionAddHeading = $state("");
    let sectionAddBody = $state("");

    /** Naming drafts keep the stored value they opened on, independent of edits to the local text. */
    let renameBase = $state<string | null>(null);
    let renameTitle = $state("");
    let aliasesBase = $state.raw<string[] | null>(null);
    let aliasesDraft = $state<string[]>([]);
    let aliasInput = $state("");

    /** The merge target a person chose, among the live pages of the copy's type. */
    let mergeTargetId = $state("");
    /** The split form: the headings and aliases to move, and the new page's title. */
    let splitOpen = $state(false);
    let splitHeadings = $state<string[]>([]);
    let splitAliases = $state<string[]>([]);
    let splitTitle = $state("");
    /** What the last import answered, until the next one or another chat. */
    let importReport = $state.raw<StructuredMemoryImportAnswer | null>(null);

    const draftScope = useEditorDraftScope();
    const draftLifetime = untrack(() => ({ ...chatRef, owner: chatOwnerToken(chatRef.chaId) }));
    const draftIdentity = (field: string, page = selectedId) => ({
        owner: "memory-pages",
        lifetime: draftLifetime,
        field: `${page ?? "new"}:${field}`,
    });
    const pageFactDraft = useEditorDraft(() =>
        pageFactOpen
            ? {
                  identity: draftIdentity("fact-add"),
                  label: pageFactText.add,
                  base: blankPageFact(),
                  value: { ...pageFactFields, holders: pageFactFields.holders.map((holder) => ({ ...holder })) },
              }
            : null,
    );
    const sectionDraft = useEditorDraft(() =>
        editor
            ? {
                  identity: draftIdentity(`section:${editor.heading}`),
                  label: `${panelText.pages}: ${editor.heading}`,
                  base: editor.base,
                  value: draft,
              }
            : null,
    );
    const relEditDraft = useEditorDraft(() =>
        relEditor
            ? {
                  identity: draftIdentity(`relationship:${relEditor.id}`),
                  label: `${panelText.pages}: ${relationshipTargetLabel(relEditor.baseTarget)}`,
                  base: relEditor.baseStanding,
                  value: relDraftStanding,
              }
            : null,
    );
    const relAddDraft = useEditorDraft(() =>
        relAddOpen
            ? {
                  identity: draftIdentity("relationship-add"),
                  label: panelText.pages,
                  base: { mode: "page" as "page" | "name", pageId: "", name: "", standing: "" },
                  value: { mode: relAddMode, pageId: relAddPageId, name: relAddName, standing: relAddStanding },
                  untouched: !relAddPageId && !relAddName && !relAddStanding,
              }
            : null,
    );
    const renameDraft = useEditorDraft(() =>
        renameBase !== null
            ? {
                  identity: draftIdentity("rename"),
                  label: panelText.pages,
                  base: renameBase,
                  value: renameTitle,
              }
            : null,
    );
    const aliasDraft = useEditorDraft(() =>
        aliasesBase !== null
            ? {
                  identity: draftIdentity("aliases"),
                  label: panelText.pages,
                  base: { aliases: aliasesBase, input: "" },
                  value: { aliases: aliasesDraft, input: aliasInput },
              }
            : null,
    );
    const noteDraft = useEditorDraft(() =>
        newNoteOpen
            ? {
                  identity: draftIdentity("note", null),
                  label: panelText.pages,
                  base: { type: "note" as MemoryCreatablePageType, title: "", heading: "", body: "" },
                  value: { type: newNoteType, title: newNoteTitle, heading: newNoteHeading, body: newNoteBody },
              }
            : null,
    );
    const addDraft = useEditorDraft(() =>
        sectionAddOpen
            ? {
                  identity: draftIdentity("section-add"),
                  label: panelText.pages,
                  base: { heading: "", body: "" },
                  value: { heading: sectionAddHeading, body: sectionAddBody },
                  // A fixed heading is only picked from a list, and the form opens with one.
                  untouched: !sectionAddBody && !!copy && !isFreeHeadingPageType(copy.data.type),
              }
            : null,
    );
    const splitDraft = useEditorDraft(() =>
        splitOpen
            ? {
                  identity: draftIdentity("split"),
                  label: panelText.pages,
                  base: { title: "", headings: [] as string[], aliases: [] as string[] },
                  value: { title: splitTitle, headings: splitHeadings, aliases: splitAliases },
              }
            : null,
    );
    function preserveForms(conflict = false) {
        for (const slot of [
            sectionDraft,
            pageFactDraft,
            relEditDraft,
            relAddDraft,
            renameDraft,
            aliasDraft,
            noteDraft,
            addDraft,
            splitDraft,
        ])
            slot.preserve(conflict);
    }

    let shownRows = $state(ROWS_AT_ONCE);
    let query = $state("");
    let overBudgetOnly = $state(false);
    let composing = false;
    let namingOpen = $state(false);
    let recordsOpen = $state(false);
    let knowledgeOpen = $state(false);
    let readStack = $state<HTMLDivElement>();
    let namingAll = $state(false);
    let knowledgeAll = $state(false);
    let pageFactsAll = $state(false);
    let relationshipsAll = $state(false);
    /** Headings of the selected page whose "(was: ...)" lines Read is showing. */
    let wasOpen = $state<string[]>([]);
    let namingResult = $state.raw<StructuredMemoryFindResult | null>(null);
    let namingFailure = $state<string | null>(null);
    let namingController: AbortController | undefined;
    let namingRead: number | null = null;
    /** The open history entry and its diff, one at a time. */
    let openEntry = $state<string | null>(null);
    let diff = $state.raw<MemoryDiffPart[] | "failed" | null>(null);
    let diffNumber = 0;
    /** The history entry a jump asked for, until its page is the copy. */
    let askedEntry: { pageId: string; historyId: string } | null = null;
    /** A jump's scroll waits for both the diff and the contents-gated history list to render. */
    let entryScroll = $state.raw<{ ref: ChatRef; pageId: string; historyId: string } | null>(null);
    let historyList = $state<HTMLElement>();

    const heldChat = $derived(findChat(chatRef));
    const messages = $derived(transcriptComplete ? (heldChat?.message ?? []) : []);
    // The greeting of the card the chat uses (a pinned chat's snapshot): the head's would mark its citations changed.
    const effectiveCard = $derived(settledEffectiveCharacter(chatRef));
    const greeting = $derived(memoryPanelGreeting(effectiveCard, heldChat));
    // GreetingCitation compares the stored and current greetings directly. It only checks for retraction.
    const coverageEvents = $derived(new Map(coverage?.events.map((event) => [event.id, event])));
    const greetingEvents = (section: Pick<MemorySection, "provenance">) =>
        section.provenance.flatMap((id) => {
            const event = coverageEvents.get(id);
            return event && storedMemoryGreeting(event.greeting) ? [event] : [];
        });
    const usedPages = $derived(memoryItemsUsed(messages, "page"));
    const usedSlots = $derived(
        !transcriptComplete || selectedId === null ? undefined : memoryPageSlotsUsed(messages, selectedId),
    );
    const messageIndexes = $derived(memoryMessageIndexes(messages));
    const eventTitles = $derived(new Map<string, string>(contents?.events.map(({ id, title }) => [id, title])));
    const pageMeta = $derived(new Map(contents?.pages.map(({ id, title, type }) => [id, { title, type }])));
    const resolvePageMeta = (id: string) => pageMeta.get(id);
    const pageTitles = $derived(new Map<string, string>(contents?.pages.map(({ id, title }) => [id, title])));
    const scenePlacePages = $derived(
        (contents?.pages ?? [])
            .filter(({ type }) => type !== "scene")
            .toSorted((a, b) => Number(b.type === "location") - Number(a.type === "location")),
    );
    const missingProseSlots = $derived.by<string[]>(() => {
        const page = copy?.data;
        return page && !isFreeHeadingPageType(page.type)
            ? allowedProseSlots(page.type).filter((slot) => !page.sections.some((s) => s.heading === slot))
            : [];
    });
    const unsupportedIds = $derived(new Set(contents?.unsupportedPages));
    const overBudgetIds = $derived.by(() => {
        const ids = new Set(contents?.overBudgetPages);
        if (copy && !inTrash) {
            if (
                copy.data.sections.some((section) =>
                    memorySectionOverBudget(copy!.data.type, section.body, section.heading),
                )
            ) {
                ids.add(copy.data.id);
            } else {
                ids.delete(copy.data.id);
            }
        }
        return ids;
    });
    const trimmedQuery = $derived(query.trim());
    const normalizedQuery = $derived(trimmedQuery.toLowerCase());
    const queryFits = $derived(trimmedQuery.length > 0 && trimmedQuery.length <= MEMORY_FIND_QUERY_CHARS);
    const search = memoryTextSearch({ chat: () => chatRef, refresh: () => refresh, draft: () => trimmedQuery });
    const showingSearch = $derived(only !== "unsupported" && search.showing);
    /** Newest first, as `findStructuredMemory` answers a page lookup. */
    const namingEvents = $derived((namingResult?.hits ?? []).filter((hit) => hit.kind === "event"));
    const shownNamingEvents = $derived(
        namingAll
            ? namingEvents
            : namingEvents.filter(
                  ({ mention }, index) => index < RECENT_EVENTS || (mention?.grade ?? 0) >= importantEventGrade,
              ),
    );
    /** Threads still running first, each group in storage order. */
    const namingThreads = $derived(
        (namingResult?.hits ?? [])
            .filter((hit) => hit.kind === "thread")
            .toSorted((a, b) => Number(memoryThreadEnded(a.state)) - Number(memoryThreadEnded(b.state))),
    );
    const namingKnowledge = $derived(
        namingEvents.flatMap(({ id, title, mention }) =>
            (mention?.knowledge ?? []).map((item) => ({ ...item, eventId: id, eventTitle: title })),
        ),
    );
    const namingAnswered = $derived(namingResult !== null && namingFailure === null);
    const hasNamingKnowledge = $derived(namingAnswered && namingKnowledge.length > 0);
    const listedPages = $derived(
        only === "unsupported"
            ? (contents?.pages ?? []).filter(({ id }) => unsupportedIds.has(id))
            : (contents?.pages ?? []).filter(
                  ({ id, title }) =>
                      (!overBudgetOnly || overBudgetIds.has(id)) && title.toLowerCase().includes(normalizedQuery),
              ),
    );
    /** Listed pages the last send used: the tree's legend counts them and each carries a dot. */
    const usedCount = $derived(listedPages.filter(({ id }) => usedPages.has(id)).length);
    const pageOrder = $derived(parseMemoryPageOrder($memoryPagesOrderPreference));
    const foldedPageTypes = $derived(parseMemoryPagesFolded($memoryPagesFoldedPreference));
    const orderedGroups = $derived(
        memoryPageTree(listedPages).map(({ type, rows }) => ({
            type,
            rows: only === "unsupported" ? rows : memoryPageOrder(rows, pageOrder, usedPages),
        })),
    );
    const tree = $derived.by(() => {
        let openRowCount = 0;
        let selectedIndex = -1;
        const groups = orderedGroups.map(({ type, rows }) => {
            const selectedInGroup = rows.findIndex(({ id }) => id === selectedId);
            const open =
                only === "unsupported" ||
                overBudgetOnly ||
                type === "scene" ||
                selectedInGroup >= 0 ||
                normalizedQuery !== "" ||
                !foldedPageTypes.has(type);
            const firstRowIndex = openRowCount;
            if (open) {
                openRowCount += rows.length;
                if (selectedInGroup >= 0) selectedIndex = firstRowIndex + selectedInGroup;
            }
            return { type, rows, open, firstRowIndex };
        });
        return { groups, openRowCount, selectedIndex };
    });
    const rowLimit = $derived(Math.max(shownRows, tree.selectedIndex + 1));
    const remainingRows = $derived(Math.max(0, tree.openRowCount - rowLimit));
    const history = $derived(copy ? memoryPageHistoryView(copy.data) : []);
    /**
     * Newest standing entries only, matching revertChange's treatment of reverted and revert entries. The
     * entry's event is retracted, or, on a section still flagged, removed since: a person can delete a
     * retracted event, and the change it made is as unsupported as before.
     */
    const sectionReverts = $derived.by(() => {
        const entries = copy?.data.history ?? [];
        const statuses = new Map(contents?.events.map(({ id, status }) => [id, status]));
        const flagged = new Set(
            copy?.data.sections.filter(({ unsupported }) => unsupported).map(({ heading }) => heading),
        );
        const withdrawn = (eventId: string, heading: string) => {
            const status = statuses.get(eventId);
            return status === "retracted" || (status === undefined && contents !== null && flagged.has(heading));
        };
        const newest = new Set<string>();
        const rows = new Map<string, MemoryPageHistoryRow>();
        for (let index = entries.length - 1; index >= 0; index--) {
            const entry = entries[index];
            const { heading, eventId, kind, revertedBy } = entry;
            if (
                entry.relationshipId !== undefined ||
                entry.entryId !== undefined ||
                heading === null ||
                revertedBy ||
                kind === "revert" ||
                newest.has(heading)
            ) {
                continue;
            }
            newest.add(heading);
            if (eventId === undefined || !withdrawn(eventId, heading) || kind === "edit") {
                continue;
            }
            if (kind === "compact") {
                const patch = entries
                    .slice(0, index)
                    .findLast(
                        (earlier) =>
                            earlier.relationshipId === undefined &&
                            earlier.entryId === undefined &&
                            earlier.heading === heading,
                    );
                if (!patch || patch.kind === "compact" || patch.eventId !== eventId) {
                    continue;
                }
            }
            const row = history.find(({ id }) => id === entry.id);
            if (row?.revertable) {
                rows.set(heading, row);
            }
        }
        return rows;
    });
    const relationshipReverts = $derived.by(() => {
        const statuses = new Map(contents?.events.map(({ id, status }) => [id, status]));
        const flagged = new Set(copy?.data.relationships?.filter((rel) => rel.unsupported).map((rel) => rel.id));
        const newest = new Set<string>();
        const rows = new Map<string, MemoryPageHistoryRow>();
        for (const entry of history) {
            const { relationshipId, kind } = entry;
            if (relationshipId === undefined || entry.reverted || kind === "revert" || newest.has(relationshipId))
                continue;
            newest.add(relationshipId);
            const stored = copy?.data.history.find(({ id }) => id === entry.id);
            const eventId = stored?.eventId;
            if (kind === "edit" || eventId === undefined || !entry.revertable) continue;
            const status = statuses.get(eventId);
            if (status === "retracted" || (status === undefined && contents !== null && flagged.has(relationshipId)))
                rows.set(relationshipId, entry);
        }
        return rows;
    });
    const controlsOff = $derived(readOnly || sending || compacting !== null);
    const actionsOff = $derived(controlsOff || editor !== null || relEditor !== null);
    const canCreateNote = $derived(only !== "unsupported" && contents !== null && contents.adoption.adoptable === 0);
    const sectionTextFits = (heading: string, body: string) =>
        heading.trim() !== "" &&
        heading.trim().length <= labelChars &&
        body.trim() !== "" &&
        body.length <= sectionBodyChars;
    const newNoteFits = $derived(
        newNoteTitle.trim() !== "" &&
            newNoteTitle.length <= labelChars &&
            sectionTextFits(newNoteHeading, newNoteBody) &&
            (isFreeHeadingPageType(newNoteType) || allowedProseSlots(newNoteType).includes(newNoteHeading.trim())),
    );
    const sectionAddFits = $derived(
        copy !== null &&
            copy.data.type !== "scene" &&
            copy.data.sections.length < sectionsPerPage &&
            sectionTextFits(sectionAddHeading, sectionAddBody) &&
            (isFreeHeadingPageType(copy.data.type) || missingProseSlots.includes(sectionAddHeading.trim())),
    );
    const relationshipStandingFits = (standing: string) =>
        standing.trim() !== "" && standing.length <= sectionBodyChars;
    const relAddTarget = $derived<MemoryRelationshipTarget>(
        relAddMode === "page" ? { kind: "page", pageId: relAddPageId } : { kind: "name", name: relAddName.trim() },
    );
    const relAddFits = $derived(
        copy !== null &&
            relationshipStandingFits(relAddStanding) &&
            (relAddTarget.kind === "page"
                ? linkableRelationshipPages(copy.data).some(({ id }) => id === relAddTarget.pageId)
                : relAddTarget.name !== "" && relAddTarget.name.length <= labelChars) &&
            !(copy.data.relationships ?? []).some(
                (rel) => relationshipTargetKey(rel.target) === relationshipTargetKey(relAddTarget),
            ),
    );
    const draftFits = $derived(draft.trim() !== "" && draft.length <= sectionBodyChars);
    const renameFits = $derived(
        renameTitle.trim() !== "" && renameTitle.length <= labelChars && renameTitle.trim() !== copy?.data.title,
    );
    const aliasesChanged = $derived(
        aliasesBase !== null &&
            (aliasesDraft.length !== aliasesBase.length ||
                aliasesDraft.some((alias, index) => alias !== aliasesBase[index])),
    );
    /** The copy is a page in the trash: read-only, with Restore and Delete forever alone. */
    const inTrash = $derived(copy?.data.trashedAt !== undefined);
    const factPages = $derived((contents?.pages ?? []).filter(({ type }) => type !== "scene"));
    const selectedFacts = $derived(
        structuredFacts.filter(
            (fact) => fact.subjectPageId === selectedId || fact.holders.some(({ pageId }) => pageId === selectedId),
        ),
    );
    const readFacts = $derived([
        ...selectedFacts.filter(({ visibility }) => visibility === "secret"),
        ...selectedFacts.filter(({ visibility }) => visibility !== "secret"),
    ]);
    const factActionsOff = $derived(
        actionsOff ||
            inTrash ||
            only === "unsupported" ||
            !contents ||
            factsRevision !== contents.revision ||
            factsFailure !== null ||
            failure !== null,
    );
    const canAddFact = $derived(
        !!contents &&
            contents.adoption.adoptable === 0 &&
            structuredFacts.length < STRUCTURED_MEMORY_LIMITS.factsPerChat,
    );
    const pageFactFits = $derived(
        pageFactFields.fact.trim() !== "" &&
            pageFactFields.fact.length <= STRUCTURED_MEMORY_LIMITS.factChars &&
            pageFactFields.holders.length <= STRUCTURED_MEMORY_LIMITS.pageRefsPerItem &&
            pageFactFields.holders.every(({ pageId }) => factPages.some(({ id }) => id === pageId)),
    );
    const effectiveView = $derived(only === "unsupported" || inTrash ? "manage" : view);
    const readParts = $derived.by<PageReadPart[]>(() => {
        const page = copy?.data;
        if (effectiveView !== "read" || !page) return [];

        const parts: PageReadPart[] = ["overview"];
        if (PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships?.length) parts.push("relationships");
        if (
            page.type !== "scene" &&
            (factsFailure !== null || factsRevision !== contents?.revision || selectedFacts.length > 0)
        )
            parts.push("facts");
        if (!namingAnswered || namingEvents.length > 0 || namingThreads.length > 0) parts.push("records");
        return parts;
    });
    const readPartCounts = $derived({
        overview: null,
        relationships: copy?.data.relationships?.length ?? null,
        facts: factsFailure === null && factsRevision === contents?.revision ? selectedFacts.length : null,
        records: namingAnswered ? namingEvents.length : null,
    });
    /** The live pages the copy can merge into: its type, not itself. */
    const mergeTargets = $derived(
        copy && contents ? contents.pages.filter(({ type, id }) => type === copy.data.type && id !== copy.data.id) : [],
    );
    const splitFits = $derived(
        copy !== null &&
            splitHeadings.length > 0 &&
            splitHeadings.length < splittableHeadings(copy.data).length &&
            splitTitle.trim() !== "" &&
            splitTitle.length <= labelChars,
    );
    /** The chat holds nothing the tab knows of and waits for no choice, which is what an import takes. */
    const canImport = $derived(
        contents !== null &&
            [contents.pages, contents.trash, contents.events, contents.threads, contents.runs, contents.facts].every(
                ({ length }) => length === 0,
            ) &&
            contents.adoption.adoptable === 0,
    );

    function relationshipTargetLabel(target: MemoryRelationshipTarget): string {
        return target.kind === "page"
            ? (pageTitles.get(target.pageId) ?? target.fallbackName ?? target.pageId)
            : target.name;
    }

    function linkableRelationshipPages(page: MemoryPage, excludeRelId?: string) {
        const linked = new Set(
            (page.relationships ?? []).flatMap((rel) =>
                rel.id !== excludeRelId && rel.target.kind === "page" ? [rel.target.pageId] : [],
            ),
        );
        return (contents?.pages ?? []).filter(({ id, type }) => type !== "scene" && id !== page.id && !linked.has(id));
    }

    function splittableHeadings(page: MemoryPage): string[] {
        const headings = page.sections.map(({ heading }) => heading);
        if (
            PAGE_SLOT_SCHEMAS[page.type].hasRelationships &&
            (page.relationships?.length ?? 0) > 0 &&
            !headings.includes("relationships")
        )
            headings.push("relationships");
        for (const { slot } of page.entries ?? []) if (!headings.includes(slot)) headings.push(slot);
        return headings;
    }

    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    function submitSearch(event: SubmitEvent) {
        event.preventDefault();
        if (queryFits && !search.searching && !composing) {
            void search.search(trimmedQuery);
        }
    }

    /**
     * A body as runs of lines, so Read can dim code's "(was: ...)" record of a replaced value: a body
     * without one is a single run, shown as before.
     */
    function bodyParts(body: string): { text: string; was: boolean }[] {
        const parts: { text: string; was: boolean }[] = [];
        for (const line of body.split("\n")) {
            const was = /^\s*\(was:/.test(line);
            const last = parts.at(-1);
            if (last && last.was === was) {
                last.text += `\n${line}`;
            } else {
                parts.push({ text: line, was });
            }
        }
        return parts;
    }

    /** Read's sections: the ones with a body, the current state first and the rest in the page's order. */
    function readSections(page: MemoryPage): MemorySection[] {
        const sections = page.sections.filter(({ body }) => body.trim() !== "");
        return [
            ...sections.filter(({ heading }) => heading === CURRENT_STATE),
            ...sections.filter(({ heading }) => heading !== CURRENT_STATE),
        ];
    }

    function emptyFieldLabels(page: MemoryPage): string[] {
        if (page.type === "scene" || isFreeHeadingPageType(page.type)) return [];

        const headings = new Set(readSections(page).map(({ heading }) => heading));
        const labels = allowedProseSlots(page.type)
            .filter((slot) => !headings.has(slot))
            .map((slot) => codeText(text.headings, slot));
        for (const slot of allowedEntrySlots(page.type)) {
            if (!headings.has(slot) && !page.entries?.some((entry) => entry.slot === slot))
                labels.push(codeText(text.headings, slot));
        }
        if (PAGE_SLOT_SCHEMAS[page.type].hasRelationships && !page.relationships?.length)
            labels.push(text.headings.relationships);
        if (factsFailure === null && factsRevision === contents?.revision && selectedFacts.length === 0)
            labels.push(pageFactText.title);
        return labels;
    }

    function groupPageFacts(facts: MemoryFact[], pageId: string) {
        const groups: Record<(typeof PAGE_FACT_ROLES)[number], MemoryFact[]> = {
            knows: [],
            believes: [],
            unaware: [],
            about: [],
        };
        for (const fact of facts) {
            const holder = fact.holders.find((holder) => holder.pageId === pageId);
            const role = holder?.stance ?? (fact.visibility === "secret" ? "unaware" : "about");
            groups[role].push(fact);
        }
        return PAGE_FACT_ROLES.map((role) => ({ role, facts: groups[role] })).filter((group) => group.facts.length > 0);
    }

    function toggleWas(heading: string) {
        wasOpen = wasOpen.includes(heading) ? wasOpen.filter((open) => open !== heading) : [...wasOpen, heading];
    }

    async function jumpToReadPart(part: PageReadPart) {
        if (part === "records") {
            const pageId = selectedId;
            recordsOpen = true;
            await tick();
            if (selectedId !== pageId) return;
        }
        readStack?.querySelector(`[data-memory-page-part="${part}"]`)?.scrollIntoView?.({ block: "start" });
    }

    /**
     * One answer serves Read's blocks and Manage's row until the next selection or refresh. A refresh's
     * reread keeps the rows it replaces until it settles, so Read's blocks do not blink on every writer
     * run; a new selection has already emptied them.
     */
    async function readNamingEvents(id: string) {
        const ref = chatRef;
        const atRefresh = refresh;
        if (!mounted) return;
        namingController?.abort();
        const controller = new AbortController();
        namingController = controller;
        namingRead = atRefresh;
        const result = await findStructuredMemory(ref, { page: id }, controller.signal);
        if (controller.signal.aborted || !sameChat(ref) || selectedId !== id || atRefresh !== refresh) {
            return;
        }
        if (result.outcome === "ok") {
            namingResult = result.value;
            namingFailure = null;
        } else {
            namingFailure = memoryReadFailureText(result);
        }
    }

    /** Section sources stay messages; greeting citations are read from their provenance events. */
    async function readCoverage() {
        const ref = chatRef;
        const atRefresh = refresh;
        if (!mounted) return;
        coverageController?.abort();
        const controller = new AbortController();
        coverageController = controller;
        coverageRead = atRefresh;
        const result = await readStructuredMemoryCoverage(ref, CHAT_MEMORY_WRITE_DEADLINE_MS, controller.signal);
        if (controller.signal.aborted || !sameChat(ref) || refresh !== atRefresh) return;
        if (result.outcome === "ok") {
            coverage = result.value;
            coverageFailure = null;
        } else {
            coverageFailure = memoryReadFailureText(result);
        }
    }

    // Only Manage shows citations. Cancel a superseded read even when Read defers the next one.
    $effect(() => {
        if (coverageRead !== refresh) coverageController?.abort();
        if (
            effectiveView === "manage" &&
            (copy?.data.sections.some((section) => section.provenance.length > 0) ||
                copy?.data.relationships?.some((rel) => rel.provenance.length > 0)) &&
            coverageRead !== refresh
        ) {
            untrack(() => void readCoverage());
        }
    });

    async function refreshGreeting() {
        read();
        await readCoverage();
    }

    /** Reads the contents. An answer for another chat, or one a newer read replaced, changes nothing. */
    async function readContents() {
        if (!mounted) return;
        const ref = chatRef;
        const atRefresh = refresh;
        contentsController?.abort();
        const controller = new AbortController();
        contentsController = controller;
        const publish = beginContentsRead?.(ref);
        const result = await readStructuredMemoryContents(ref, controller.signal);
        if (!mounted || controller.signal.aborted || !sameChat(ref) || refresh !== atRefresh) {
            return;
        }
        if (result.outcome === "ok") {
            contents = result.value;
            publish?.(result.value);
            failure = null;
            // Only a contents answer can tell us the fact list is empty. An edit advances the
            // local revision before the list for that revision arrives.
            const key = `${factsScope}\u0000${contents.revision}`;
            if (key !== factsRequestKey) {
                factsRequestKey = key;
                void readPageFacts();
            }
            return result.value;
        } else {
            failure = memoryReadFailureText(result);
        }
    }

    async function readPageFacts() {
        if (!mounted || !contents) return;
        const ref = { ...chatRef };
        const revision = contents.revision;
        const number = ++factsRead;
        const atRefresh = refresh;
        factsController?.abort();
        const controller = new AbortController();
        factsController = controller;
        structuredFacts = [];
        factsRevision = null;
        factsFailure = null;
        if (contents.facts.length === 0) {
            factsRevision = revision;
            return;
        }
        const result = await readStructuredMemoryFacts(ref, { revision, signal: controller.signal });
        if (
            !mounted ||
            controller.signal.aborted ||
            number !== factsRead ||
            !sameChat(ref) ||
            contents?.revision !== revision ||
            refresh !== atRefresh
        )
            return;
        if (result.outcome === "ok") {
            structuredFacts = result.value.facts;
            factsRevision = result.value.revision;
        } else {
            factsFailure = memoryReadFailureText(result);
            if (result.outcome === "refused" && result.reason === "changed") void readContents();
        }
    }

    async function changePageFact(edit: Extract<StructuredMemoryEdit, { factId: string } | { kind: "factAdd" }>) {
        if (!copy || !contents || factActionsOff || (edit.kind === "factAdd" && !canAddFact)) return;
        const ref = { ...chatRef };
        const pageId = copy.data.id;
        const selection = previewSelection;
        const atRefresh = refresh;
        const before = contents;
        const beforeFacts = structuredFacts;
        const submitted = edit.kind === "factAdd" ? pageFactDraft.submit() : undefined;
        sending = true;
        factsRevision = null;
        contentsController?.abort();
        recordController?.abort();
        factsController?.abort();
        factsRead++;
        const result = await editStructuredMemory(ref, before.revision, edit);
        if (!mounted || !sameChat(ref)) return;
        contentsController?.abort();
        recordController?.abort();
        factsController?.abort();
        factsRead++;
        let pageRevision: string | undefined;
        if (result.outcome === "ok" && result.value.kind === "facts") {
            const { data, revision } = result.value;
            structuredFacts = data
                ? [...beforeFacts.filter(({ id }) => id !== data.id), data]
                : beforeFacts.filter(({ id }) => !("factId" in edit) || id !== edit.factId);
            contents = { ...before, revision };
            factsRevision = revision;
            if (copy?.data.id === pageId && previewSelection === selection) {
                if (copy.revision === before.revision) pageRevision = revision;
                copy = { ...copy, revision };
                if (edit.kind === "factAdd" && pageFactDraft.saved(submitted)) pageFactOpen = false;
            }
        } else if (result.outcome === "ok") {
            alertError(panelText.readFailed(factText.changed));
        } else if (result.outcome === "failed" || result.reason !== "epoch") {
            alertError(memoryReadFailureText(result));
        }
        // A timed-out write may have committed, so its revision must be read before another mutation.
        factsRequestKey = "";
        const refreshed = await readContents();
        if (!mounted || !sameChat(ref)) return;
        sending = false;
        // Fact edits leave page data alone. Catch up if a refresh skipped the record while sending.
        const current =
            pageRevision !== undefined &&
            refreshed?.revision === pageRevision &&
            refresh === atRefresh &&
            previewSelection === selection &&
            recordFailure === null;
        if (selectedId && !current) void readRecord(selectedId);
    }

    function startPageFact() {
        if (factActionsOff || !canAddFact) return;
        pageFactOpen = true;
        pageFactFields = pageFactDraft.restore() ?? blankPageFact();
    }

    function addPageFact() {
        if (!copy || !pageFactFits || factActionsOff || !canAddFact) return;
        const page = copy.data;
        void changePageFact({
            kind: "factAdd",
            fact: pageFactFields.fact.trim(),
            visibility: pageFactFields.visibility,
            ...(page.type !== "character" ? { subjectPageId: page.id } : {}),
            holders:
                page.type === "character"
                    ? [{ pageId: page.id, stance: pageFactFields.stance }]
                    : pageFactFields.holders.map((holder) => ({ ...holder })),
        });
    }

    async function deletePageFact(fact: MemoryFact) {
        if (!copy || factActionsOff) return;
        const ref = { ...chatRef };
        const pageId = copy.data.id;
        const selection = previewSelection;
        if (
            !(await alertConfirm(pageFactText.deleteConfirm(fact.fact))) ||
            !mounted ||
            !sameChat(ref) ||
            copy?.data.id !== pageId ||
            previewSelection !== selection ||
            factActionsOff
        )
            return;
        await changePageFact({ kind: "factDelete", factId: fact.id });
    }

    /** Whether `page` no longer holds the body the open editor opened on. */
    function editorOverrun(page: MemoryPage) {
        const opened = editor;
        return opened !== null && page.sections.find(({ heading }) => heading === opened.heading)?.body !== opened.base;
    }

    function relEditorOverrun(page: MemoryPage) {
        const opened = relEditor;
        if (!opened) return false;
        const rel = page.relationships?.find(({ id }) => id === opened.id);
        return (
            !rel ||
            rel.standing !== opened.baseStanding ||
            relationshipTargetKey(rel.target) !== relationshipTargetKey(opened.baseTarget)
        );
    }

    /** Closes naming drafts whose stored bases no longer match, including a page moved to the trash. */
    function closeOverrunNaming(page: MemoryPage) {
        if (page.trashedAt !== undefined || page.type === "scene" || renameBase !== page.title) {
            renameDraft.preserve(true);
            renameBase = null;
        }
        if (
            page.trashedAt !== undefined ||
            page.type === "scene" ||
            (aliasesBase !== null &&
                (aliasesBase.length !== page.aliases.length ||
                    aliasesBase.some((alias, index) => alias !== page.aliases[index])))
        ) {
            aliasDraft.preserve(true);
            aliasesBase = null;
        }
    }

    /** Keeps `record` as the copy; closes overrun drafts, with a section notice unless already `noticed`. */
    function keepRecord(record: StructuredMemoryRecordAnswer<"pages">, noticed = false) {
        copy = record;
        closeOverrunNaming(record.data);
        const sectionChanged = editorOverrun(record.data);
        const relationshipChanged = relEditorOverrun(record.data);
        if (sectionChanged) {
            sectionDraft.preserve(true);
            editor = null;
        }
        if (relationshipChanged) {
            relEditDraft.preserve(true);
            relEditor = null;
        }
        if ((sectionChanged || relationshipChanged) && !noticed) {
            alertError(memoryReadFailureText({ outcome: "refused", reason: "changed" }));
        }
    }

    /**
     * Opens the entry a jump asked for once its page is the copy, even one that stands open, and brings it
     * into view when its diff has rendered, or failed to, unless a person moved on meanwhile. A lost entry
     * opens nothing. A person's own click on a row never scrolls.
     */
    function openAskedEntry() {
        const asked = askedEntry;
        if (!asked || asked.pageId !== copy?.data.id) {
            return;
        }
        askedEntry = null;
        const entry = history.find(({ id, heading }) => id === asked.historyId && heading !== null);
        if (!entry) {
            return;
        }
        openEntry = null;
        void toggleEntry(entry);
        entryScroll = { ...asked, ref: chatRef };
    }

    // Effects run after render, including when a late contents read finally mounts the history list.
    $effect(() => {
        const request = entryScroll;
        if (!request) {
            return;
        }
        if (
            !sameChat(request.ref) ||
            selectedId !== request.pageId ||
            copy?.data.id !== request.pageId ||
            openEntry !== request.historyId ||
            effectiveView !== "manage" ||
            !history.some(({ id, heading }) => id === request.historyId && heading !== null)
        ) {
            entryScroll = null;
            return;
        }
        if (diff === null || !historyList) {
            return;
        }
        const row = [...historyList.querySelectorAll<HTMLElement>("[data-memory-history-id]")].find(
            ({ dataset }) => dataset.memoryHistoryId === request.historyId,
        );
        if (row) {
            entryScroll = null;
            row.scrollIntoView?.({ block: "nearest" });
        }
    });

    /** Reads page `id` into the copy. `noticed`: a refused edit has just said the memory changed. */
    async function readRecord(id: string, noticed = false) {
        const ref = chatRef;
        if (!mounted) return;
        recordController?.abort();
        const controller = new AbortController();
        recordController = controller;
        const result = await readStructuredMemoryRecord(ref, "pages", id, { signal: controller.signal });
        if (controller.signal.aborted || !sameChat(ref)) {
            return;
        }
        if (result.outcome !== "ok") {
            recordFailure = memoryReadFailureText(result);
            if (result.outcome === "refused" && (result.reason === "recordGone" || result.reason === "chatGone")) {
                preserveForms(true);
                copy = null;
                editor = null;
                resetTools();
            }
            return;
        }
        keepRecord(result.value, noticed);
        recordFailure = null;
        openAskedEntry();
    }

    // A copy replacement at the same revision can arrive while counting. Keep that request alive,
    // and reuse one successful count across view switches. A Refresh press always asks again.
    const sceneQuery = $derived.by(() => {
        const page = copy;
        const ref = chatRef;
        if (effectiveView !== "manage" || sending || page?.data.type !== "scene") return;
        // An unresolved pin makes the count unavailable. It may still have a greeting.
        if (!effectiveCard) return null;
        const ids = chatDisplayIds(ref);
        const model = getModelInfoForMode("model", ids);
        const pluginModel =
            model.id.startsWith("pluginmodel:::") && pluginHooks.providers.has(model.id.slice("pluginmodel:::".length))
                ? model
                : undefined;
        const preset = chatHypaV3Preset(
            settings.hypaV3Presets.items,
            settings.hypaV3Presets.selectedId,
            chatEntry(ref),
        );
        const promptPreset = ids.presetId ? settings.presets.find((entry) => entry.id === ids.presetId) : undefined;
        const useDynamicSlot =
            !!promptPreset?.promptTemplate &&
            !(effectiveCard.utilityBot && !promptPreset.promptSettings?.utilOverride) &&
            hasDynamicSlot(promptPreset.promptTemplate);
        const key = JSON.stringify([
            ref.chaId,
            ref.chatId,
            heldChatRevision(ref),
            // Recent name matches use the greeting's stored text, which can change on the card alone.
            greeting?.source ? greeting.text : null,
            page.data.id,
            page.revision,
            ids,
            model.id,
            tabTokenScope(ids, model),
            pluginModel,
            preset?.id,
            preset?.settings.structured?.requiredCap,
            useDynamicSlot,
            // Wait for the refreshed page before counting against its revision.
            untrack(() => manualRefresh ?? refresh),
        ]);
        return { key, ref, id: page.data.id, revision: page.revision, pluginModel };
    });
    const sceneKey = $derived(sceneQuery && sceneQuery.key);
    let countedScene: { key: string; budget: NonNullable<StructuredMemoryRecordAnswer["sceneBudget"]> } | undefined;
    $effect(() => {
        const key = sceneKey;
        sceneBudget = key === null ? null : undefined;
        if (!key) return;
        if (countedScene?.key === key) {
            sceneBudget = countedScene.budget;
            return;
        }
        countedScene = undefined;
        const { ref, id, revision, pluginModel } = untrack(() => sceneQuery)!;
        const signal = getAbortSignal();
        void readStructuredMemorySceneBudget(ref, id, { pluginModel, signal }).then((result) => {
            if (signal.aborted || sceneKey !== key) return;
            sceneBudget =
                result.outcome === "ok" && result.value.revision === revision ? result.value.sceneBudget : null;
            if (sceneBudget) countedScene = { key, budget: sceneBudget };
        });
    });

    /** Reads what the tab shows. While an edit is out the copy waits for its answer, which is newer. */
    function read(noticed = false) {
        void readContents();
        if (selectedId !== null && !sending) {
            void readRecord(selectedId, noticed);
        }
    }

    // A membership change can replace chatRef without changing the selected chat or refresh.
    $effect(() => {
        factsScope;
        factsRequestKey = "";
        factsController?.abort();
        structuredFacts = [];
        factsRevision = null;
        factsFailure = null;
    });

    $effect(() => {
        refresh;
        chatRef.chaId;
        chatRef.chatId;
        untrack(() => read());
    });

    // Import reports and new note or section forms belong to the current chat.
    $effect(() => {
        chatRef.chaId;
        chatRef.chatId;
        untrack(() => {
            preserveForms();
            importReport = null;
            newNoteOpen = false;
            overBudgetOnly = false;
            resetTools();
        });
    });

    $effect(() => {
        selectedId;
        chatRef.chaId;
        chatRef.chatId;
        untrack(() => {
            namingController?.abort();
            namingOpen = false;
            recordsOpen = false;
            knowledgeOpen = false;
            namingAll = false;
            knowledgeAll = false;
            pageFactsAll = false;
            wasOpen = [];
            relationshipsAll = false;
            namingResult = null;
            namingFailure = null;
            namingRead = null;
        });
    });

    $effect(() => {
        const id = selectedId;
        const atRefresh = refresh;
        if ((namingOpen || effectiveView === "read") && id !== null) {
            untrack(() => {
                if (namingRead !== atRefresh) {
                    void readNamingEvents(id);
                }
            });
        }
    });

    /** Forgets what the tools held of the page shown before. */
    function resetTools() {
        preserveForms();
        pageFactOpen = false;
        pageFactFields = blankPageFact();
        relEditor = null;
        relDraftStanding = "";
        relLinkOpenId = null;
        relLinkPageId = "";
        relAddOpen = false;
        relAddMode = "page";
        relAddPageId = "";
        relAddName = "";
        relAddStanding = "";
        sectionAddOpen = false;
        sectionAddHeading = "";
        sectionAddBody = "";
        renameBase = null;
        renameTitle = "";
        aliasesBase = null;
        aliasesDraft = [];
        aliasInput = "";
        mergeTargetId = "";
        splitOpen = false;
        splitHeadings = [];
        splitAliases = [];
        splitTitle = "";
    }

    async function select(id: string, { guard = true, reveal = true }: { guard?: boolean; reveal?: boolean } = {}) {
        if (id === selectedId) {
            if (reveal) pane = "detail";
            return;
        }
        const ref = chatRef;
        const previous = selectedId;
        if (guard && draftScope.dirty() && !(await draftScope.leave())) return;
        if (!mounted || !sameChat(ref) || selectedId !== previous) return;
        if (guard && overBudgetOnly && !overBudgetIds.has(id)) {
            overBudgetOnly = false;
        }
        if (reveal) pane = "detail";
        preserveForms();
        entryScroll = null;
        if (askedEntry?.pageId !== id) {
            askedEntry = null;
        }
        resetTools();
        selectedId = id;
        if (highlightedEntry?.pageId !== id) highlightedEntry = null;
        copy = null;
        recordFailure = null;
        editor = null;
        openEntry = null;
        void readRecord(id);
    }

    // The filtered tab opens the first flagged page, then moves forward through contents order.
    $effect(() => {
        if (only !== "unsupported" || !contents || sending) {
            return;
        }
        const pages = contents.pages;
        const flagged = listedPages;
        const selected = selectedId;
        if (flagged.some(({ id }) => id === selected)) {
            return;
        }
        const position = pages.findIndex(({ id }) => id === selected);
        const next = pages.slice(position + 1).find(({ id }) => unsupportedIds.has(id)) ?? flagged[0];
        untrack(() => {
            if (next) {
                void select(next.id, { guard: false, reveal: false });
            } else {
                preserveForms();
                resetTools();
                recordController?.abort();
                selectedId = null;
                copy = null;
                editor = null;
                openEntry = null;
            }
        });
    });

    // When filtering over-budget pages, open the first matching page and advance through contents order as pages clear.
    $effect(() => {
        if (only === "unsupported" || !overBudgetOnly || !contents || sending) {
            return;
        }
        const pages = contents.pages;
        const filtered = listedPages;
        const filteredIds = new Set(filtered.map(({ id }) => id));
        const selected = selectedId;
        if (selected !== null && filteredIds.has(selected)) {
            return;
        }
        const position = pages.findIndex(({ id }) => id === selected);
        const next = pages.slice(position + 1).find(({ id }) => filteredIds.has(id)) ?? filtered[0];
        untrack(() => {
            if (next) {
                void select(next.id, { guard: false, reveal: false });
            } else {
                preserveForms();
                resetTools();
                recordController?.abort();
                selectedId = null;
                copy = null;
                editor = null;
                openEntry = null;
            }
        });
    });

    // The page a jump from another tab asked for.
    $effect(() => {
        const target = focus;
        if (target?.tab === "pages" && only !== "unsupported") {
            untrack(() => {
                entryScroll = null;
                if ("filter" in target && target.filter === "overBudget") {
                    overBudgetOnly = true;
                    view = "manage";
                    askedEntry = null;
                    if (target.id !== undefined) {
                        void select(target.id, { guard: false });
                    }
                    return;
                }
                const { id, historyId } = target;
                if (id === undefined) return;
                if (overBudgetOnly && !overBudgetIds.has(id)) {
                    overBudgetOnly = false;
                }
                if (historyId !== undefined) {
                    view = "manage";
                }
                askedEntry = historyId === undefined ? null : { pageId: id, historyId };
                void select(id, { guard: false });
                openAskedEntry();
            });
        }
    });

    function togglePageGroup(type: MemoryPageType) {
        memoryPagesFoldedPreference.update((stored) => {
            const folded = parseMemoryPagesFolded(stored);
            if (!folded.delete(type)) folded.add(type);
            return [...folded].join(",");
        });
    }

    $effect(() => {
        query;
        shownRows = ROWS_AT_ONCE;
    });

    /**
     * Sends one change of the copy through `request`, with `applied` as the copy meanwhile. `keep` takes
     * the answer, and says whether it holds the page. Anything else restores the copy, shows the notice
     * (none for `epoch`, which halts on its own; `refusedText` words a failure's text, which for a tool is
     * what the pages refused), and reads again, and that read decides whether an open editor survives.
     */
    async function sendChange<T>(
        request: (ref: ChatRef, revision: string) => Promise<StructuredMemoryResult<T>>,
        applied: MemoryPage,
        keep: (answer: T) => boolean,
        refusedText?: (error: string) => string,
        ref = chatRef,
    ) {
        if (controlsOff || !copy) {
            return false;
        }
        const before = copy;
        sending = true;
        // A read on its way may have been answered from before this edit.
        recordController?.abort();
        copy = { ...before, data: applied };
        const result = await request(ref, before.revision);
        sending = false;
        if (result.outcome === "failed" && refusedText) {
            alertError(refusedText(result.error));
        } else if (result.outcome === "failed" || (result.outcome === "refused" && result.reason !== "epoch")) {
            alertError(memoryReadFailureText(result));
        }
        if (!sameChat(ref)) {
            return false;
        }
        const accepted = result.outcome === "ok" && keep(result.value);
        if (!accepted) {
            copy = before;
            read(result.outcome === "refused" && result.reason === "changed");
        }
        return accepted;
    }

    /**
     * Sends `edit` with `applied` as the copy meanwhile. A section's own success closes its editor. An edit
     * whose page is no longer the held copy, or whose tab is gone, is dropped without a notice. Page tools
     * call `sendChange` directly: a confirmed one still goes to the chat it was confirmed in.
     */
    async function send(edit: StructuredMemoryEdit, applied: MemoryPage) {
        if (!mounted || copy === null || ("pageId" in edit && copy.data.id !== edit.pageId)) {
            return false;
        }
        const slot =
            edit.kind === "section"
                ? sectionDraft
                : edit.kind === "sectionAdd"
                  ? addDraft
                  : edit.kind === "relationshipAdd"
                    ? relAddDraft
                    : edit.kind === "relationshipEdit" && edit.standing !== undefined
                      ? relEditDraft
                      : undefined;
        const submitted = slot?.submit();
        return sendChange(
            (ref, revision) => editStructuredMemory(ref, revision, edit),
            applied,
            (answer) => {
                if (answer.kind !== "pages") {
                    return false;
                }
                const cleared = slot?.saved(submitted) ?? true;
                if (!cleared) slot?.preserve(true);
                copy = { revision: answer.revision, data: answer.data };
                closeOverrunNaming(answer.data);
                if (edit.kind === "section" && cleared) {
                    editor = null;
                }
                if (edit.kind === "sectionAdd" && cleared) {
                    sectionAddOpen = false;
                }
                if (edit.kind === "sectionDelete") {
                    if (editor?.heading === edit.heading) {
                        sectionDraft.discard();
                        editor = null;
                    }
                    if (compactPreview?.result.heading === edit.heading) compactPreview = null;
                }
                if (edit.kind === "relationshipAdd" && cleared) {
                    relAddOpen = false;
                    relAddMode = "page";
                    relAddPageId = "";
                    relAddName = "";
                    relAddStanding = "";
                }
                if (edit.kind === "relationshipEdit") {
                    if (edit.standing !== undefined && cleared) relEditor = null;
                    if (edit.target !== undefined) {
                        relLinkOpenId = null;
                        relLinkPageId = "";
                    }
                }
                if (edit.kind === "relationshipDelete") {
                    if (relEditor?.id === edit.relationshipId) {
                        relEditDraft.preserve(true);
                        relEditor = null;
                    }
                    if (relLinkOpenId === edit.relationshipId) relLinkOpenId = null;
                }
                // A new note may be saved before the contents reread finishes.
                if (contents) {
                    contents = { ...contents, revision: answer.revision };
                }
                void readContents();
                return true;
            },
        );
    }

    function canCompact(section: MemorySection): boolean {
        return (
            copy !== null &&
            copy.data.type !== "scene" &&
            copy.data.trashedAt === undefined &&
            section.body.trim() !== "" &&
            !section.locked &&
            !section.disputed
        );
    }

    async function previewCompact(section: MemorySection) {
        if (controlsOff || editor !== null || relEditor !== null || !copy || !canCompact(section)) return;
        const ref = chatRef;
        const pageId = copy.data.id;
        const revision = copy.revision;
        const selection = previewSelection;
        if (!findCharacter(ref.chaId)) return;
        const allowUserCorrected = section.userCorrected === true;
        const prompt = allowUserCorrected
            ? compactText.confirm
            : memoryPagesSession.compactDraftAcknowledged
              ? null
              : compactText.confirmFirst;
        compacting = section.heading;
        try {
            if (prompt !== null) {
                if (!(await alertConfirm(prompt))) return;
                memoryPagesSession.compactDraftAcknowledged = true;
            }
            if (
                !mounted ||
                !sameChat(ref) ||
                selection !== previewSelection ||
                copy?.data.id !== pageId ||
                copy.revision !== revision ||
                readOnly ||
                sending
            )
                return;
            const result = await pressMemoryCompactPreview(ref, {
                pageId,
                heading: section.heading,
                ...(allowUserCorrected ? { allowUserCorrected: true } : {}),
            });
            if (
                mounted &&
                sameChat(ref) &&
                selection === previewSelection &&
                copy?.data.id === pageId &&
                result?.pageId === pageId &&
                result.heading === section.heading
            ) {
                compactPreview = { result, allowUserCorrected };
            }
        } finally {
            compacting = null;
        }
    }

    function compactChanged(result: StructuredMemoryCompactPreviewResult, section: MemorySection): boolean {
        return copy?.revision !== result.revision || section.body.length !== result.fromChars;
    }

    function applyCompact() {
        const held = compactPreview;
        if (!held || !copy || controlsOff || editor !== null || relEditor !== null || !("body" in held.result)) return;
        const { result, allowUserCorrected } = held;
        const section = copy.data.sections.find(({ heading }) => heading === result.heading);
        if (copy.data.id !== result.pageId || !section || !canCompact(section) || compactChanged(result, section))
            return;
        const edit: StructuredMemoryEdit = {
            kind: "sectionCompact",
            pageId: result.pageId,
            heading: result.heading,
            expectedBodyHash: result.fromHash,
            body: held.result.body,
            ...(allowUserCorrected ? { allowUserCorrected: true } : {}),
        };
        void sendChange(
            (ref) => editStructuredMemory(ref, result.revision, edit),
            copy.data,
            (answer) => {
                if (answer.kind !== "pages") return false;
                keepRecord({ revision: answer.revision, data: answer.data });
                compactPreview = null;
                if (contents) contents = { ...contents, revision: answer.revision };
                void readContents();
                return true;
            },
        );
    }

    /** Undoes the writer's change `entry` names. The notice counts the later events that stay. */
    function revert({ id }: MemoryPageHistoryRow) {
        if (!copy) {
            return;
        }
        const { data } = copy;
        void sendChange(
            (ref) => revertStructuredMemoryChange(ref, data.id, id),
            data,
            ({ revision, data: page, reverted, laterEvents }) => {
                keepRecord({ revision, data: page });
                alertToast(reverted ? revertText.done(laterEvents) : revertText.nothing);
                void readContents();
                return true;
            },
        );
    }

    function keepSection(heading: string) {
        if (copy) {
            void send({ kind: "sectionKeep", pageId: copy.data.id, heading, preserve }, copy.data);
        }
    }

    /** One in-flight change for the whole sequence; each keep names the previous answer's revision. */
    async function keepAll() {
        if (!copy || actionsOff) {
            return;
        }
        const ref = chatRef;
        const pageId = copy.data.id;
        if (
            !(await alertConfirm(unsupportedText.keepAllConfirm(copy.data.title))) ||
            !mounted ||
            !sameChat(ref) ||
            actionsOff ||
            copy?.data.id !== pageId
        ) {
            return;
        }
        const unsupportedSections = copy.data.sections.filter(({ unsupported }) => unsupported);
        const unsupportedRelationships = (copy.data.relationships ?? []).filter(({ unsupported }) => unsupported);
        const edits: StructuredMemoryEdit[] = [
            ...(copy.data.entries ?? [])
                .filter(({ unsupported }) => unsupported)
                .map(({ id }): StructuredMemoryEdit => ({ kind: "entryKeep", pageId, entryId: id, preserve })),
            ...unsupportedSections.map(({ heading }): StructuredMemoryEdit => ({
                kind: "sectionKeep",
                pageId,
                heading,
                preserve,
            })),
            ...unsupportedRelationships.map(({ id }): StructuredMemoryEdit => ({
                kind: "relationshipKeep",
                pageId,
                relationshipId: id,
                preserve,
            })),
        ];
        if (edits.length === 0) return;
        void sendChange(
            async (ref, revision) => {
                let answer: StructuredMemoryResult<StructuredMemoryEditAnswer>;
                for (const edit of edits) {
                    const result = await editStructuredMemory(ref, revision, edit);
                    if (result.outcome !== "ok") {
                        return result;
                    }
                    if (result.value.kind !== "pages") {
                        return { outcome: "failed", error: "Unexpected answer" } as const;
                    }
                    revision = result.value.revision;
                    answer = result;
                }
                return answer!;
            },
            copy.data,
            (answer) => {
                if (answer.kind !== "pages") {
                    return false;
                }
                keepRecord({ revision: answer.revision, data: answer.data });
                void readContents();
                return true;
            },
        );
    }

    /**
     * Sends `tool` over the copy. The answer names the page to show next, which is selected, or none after
     * a purge; the contents are read again either way, since a tool moves pages between the lists.
     */
    function runTool(tool: StructuredMemoryPageTool, ref = chatRef, baseRevision?: string, pageData = copy?.data) {
        if (!pageData) {
            return;
        }
        const data = pageData;
        const slot =
            tool.kind === "rename"
                ? renameDraft
                : tool.kind === "aliases"
                  ? aliasDraft
                  : tool.kind === "split"
                    ? splitDraft
                    : undefined;
        const submitted = slot?.submit();
        const pendingAlias = tool.kind === "aliases" && aliasInput.trim() !== "";
        return sendChange(
            (ref, revision) => structuredMemoryPageTool(ref, baseRevision ?? revision, tool),
            data,
            ({ revision, data: page }) => {
                // Text still in the alias input was not part of the saved alias list.
                if (pendingAlias) aliasDraft.preserve(true);
                else slot?.saved(submitted);
                preserveForms();
                editor = null;
                openEntry = null;
                resetTools();
                if (page === null) {
                    recordController?.abort();
                    selectedId = null;
                    copy = null;
                } else {
                    selectedId = page.id;
                    keepRecord({ revision, data: page }, true);
                }
                void readContents();
                return true;
            },
            toolText.refused,
            ref,
        );
    }

    function startNewNote() {
        noteDraft.preserve();
        newNoteType = "note";
        newNoteTitle = "";
        newNoteHeading = "";
        newNoteFreeHeading = "";
        newNoteBody = "";
        newNoteOpen = true;
        const restored = noteDraft.restore();
        if (restored) {
            newNoteType = restored.type;
            newNoteTitle = restored.title;
            setNewNoteHeading(restored.heading);
            newNoteBody = restored.body;
        }
    }

    function setNewNoteHeading(value: string) {
        newNoteHeading = value;
        if (isFreeHeadingPageType(newNoteType)) newNoteFreeHeading = value;
    }

    /** Keep compatible prose slots and restore a note's free heading when switching types. */
    function setNewNoteType(value: string) {
        const type = MEMORY_CREATABLE_PAGE_TYPES.find((entry) => entry === value);
        if (!type || type === newNoteType) {
            return;
        }
        if (isFreeHeadingPageType(newNoteType)) newNoteFreeHeading = newNoteHeading;
        if (isFreeHeadingPageType(type)) newNoteHeading = newNoteFreeHeading;
        else if (!isPageProseSlot(type, newNoteHeading)) newNoteHeading = allowedProseSlots(type)[0] ?? "";
        newNoteType = type;
    }

    /** A new page needs no held page; its write names the contents revision. */
    async function createPage() {
        if (controlsOff || !canCreateNote || !contents || !newNoteFits) {
            return;
        }
        const ref = chatRef;
        const type = newNoteType;
        const submitted = noteDraft.submit();
        sending = true;
        recordController?.abort();
        contentsController?.abort();
        const result = await structuredMemoryPageTool(ref, contents.revision, {
            kind: "create",
            type,
            title: newNoteTitle,
            heading: newNoteHeading,
            body: newNoteBody,
        });
        sending = false;
        if (!sameChat(ref)) {
            return;
        }
        if (result.outcome === "ok" && result.value.data) {
            const { revision, data } = result.value;
            const cleared = noteDraft.saved(submitted);
            preserveForms();
            editor = null;
            openEntry = null;
            askedEntry = null;
            recordFailure = null;
            resetTools();
            selectedId = data.id;
            view = "manage";
            keepRecord({ revision, data }, true);
            pane = "detail";
            if (cleared) {
                newNoteOpen = false;
                newNoteFreeHeading = "";
            }
            contents = { ...contents, revision };
            void readContents();
            // A server from before typed pages ignores `type` and stores a note.
            if (data.type !== type) {
                alertError(toolText.newPageSavedAs(codeText(text.types, type), codeText(text.types, data.type)));
            }
        } else {
            if (result.outcome === "failed") {
                alertError(toolText.refused(result.error));
            } else if (result.outcome === "refused" && result.reason !== "epoch") {
                alertError(memoryReadFailureText(result));
            }
            read();
        }
    }

    function startSectionAdd() {
        addDraft.preserve();
        sectionAddHeading = copy && !isFreeHeadingPageType(copy.data.type) ? (missingProseSlots[0] ?? "") : "";
        sectionAddBody = "";
        sectionAddOpen = true;
        const restored = addDraft.restore();
        if (restored) {
            sectionAddHeading = restored.heading;
            sectionAddBody = restored.body;
        }
    }

    function addSection() {
        if (
            !copy ||
            controlsOff ||
            !sectionAddFits ||
            inTrash ||
            copy.data.type === "scene" ||
            (!isFreeHeadingPageType(copy.data.type) && !missingProseSlots.includes(sectionAddHeading.trim()))
        ) {
            return;
        }
        const heading = sectionAddHeading.trim();
        const body = sectionAddBody;
        void send(
            { kind: "sectionAdd", pageId: copy.data.id, heading, body },
            {
                ...copy.data,
                sections: [
                    ...copy.data.sections,
                    {
                        heading,
                        body,
                        provenance: [],
                        sources: [],
                        locked: false,
                        userCorrected: true,
                        updatedAt: Date.now(),
                    },
                ],
            },
        );
    }

    function startRelationshipEdit(rel: MemoryRelationship) {
        if (actionsOff || inTrash) return;
        relEditDraft.preserve();
        relLinkOpenId = null;
        relEditor = { id: rel.id, baseStanding: rel.standing, baseTarget: rel.target };
        relDraftStanding = relEditDraft.restore() ?? rel.standing;
    }

    function saveRelationship() {
        if (!copy || !relEditor || controlsOff || inTrash || !relationshipStandingFits(relDraftStanding)) return;
        void send(
            {
                kind: "relationshipEdit",
                pageId: copy.data.id,
                relationshipId: relEditor.id,
                standing: relDraftStanding,
            },
            copy.data,
        );
    }

    function startRelationshipAdd(page: MemoryPage) {
        if (actionsOff || inTrash) return;
        relAddDraft.preserve();
        relAddMode = linkableRelationshipPages(page).length ? "page" : "name";
        relAddPageId = "";
        relAddName = "";
        relAddStanding = "";
        relAddOpen = true;
        const restored = relAddDraft.restore();
        if (restored) {
            relAddMode = restored.mode;
            relAddPageId = restored.pageId;
            relAddName = restored.name;
            relAddStanding = restored.standing;
        }
        if (!linkableRelationshipPages(page).length) relAddMode = "name";
    }

    function addRelationship() {
        if (
            !copy ||
            actionsOff ||
            inTrash ||
            only === "unsupported" ||
            copy.data.type !== "character" ||
            !relAddFits ||
            (copy.data.relationships?.length ?? 0) >= relationshipsPerPage
        )
            return;
        void send(
            { kind: "relationshipAdd", pageId: copy.data.id, target: relAddTarget, standing: relAddStanding },
            copy.data,
        );
    }

    function linkRelationship(rel: MemoryRelationship) {
        if (
            !copy ||
            actionsOff ||
            inTrash ||
            !linkableRelationshipPages(copy.data, rel.id).some(({ id }) => id === relLinkPageId)
        )
            return;
        void send(
            {
                kind: "relationshipEdit",
                pageId: copy.data.id,
                relationshipId: rel.id,
                target: { kind: "page", pageId: relLinkPageId },
            },
            copy.data,
        );
    }

    async function confirmRelationshipAction(
        rel: MemoryRelationship,
        kind: "relationshipDelete" | "relationshipRelease",
    ) {
        if (!copy || actionsOff || inTrash) return;
        const ref = chatRef;
        const { id: pageId } = copy.data;
        const label = relationshipTargetLabel(rel.target);
        const confirm =
            kind === "relationshipDelete"
                ? text.relationships.deleteConfirm(label)
                : text.relationships.releaseConfirm(label);
        if (
            !(await alertConfirm(confirm)) ||
            !mounted ||
            !sameChat(ref) ||
            copy?.data.id !== pageId ||
            actionsOff ||
            inTrash
        )
            return;
        void send({ kind, pageId, relationshipId: rel.id }, copy.data);
    }

    async function removeSection(heading: string) {
        if (!copy || actionsOff || inTrash || copy.data.type === "scene") return;
        const ref = chatRef;
        const { id: pageId } = copy.data;
        if (
            !(await alertConfirm(text.deleteSectionConfirm(codeText(text.headings, heading)))) ||
            !mounted ||
            !sameChat(ref) ||
            copy?.data.id !== pageId ||
            actionsOff ||
            inTrash
        )
            return;
        void send({ kind: "sectionDelete", pageId, heading }, copy.data);
    }

    function setScenePlacePage(value: string) {
        if (!copy || controlsOff || inTrash || copy.data.type !== "scene") return;
        void send({ kind: "page", pageId: copy.data.id, placePageId: value || null }, copy.data);
    }

    function startRename(page: MemoryPage) {
        renameBase = page.title;
        renameTitle = renameDraft.restore() ?? page.title;
    }

    function startAliases(page: MemoryPage) {
        aliasesBase = [...page.aliases];
        aliasesDraft = [...page.aliases];
        aliasInput = "";
        const restored = aliasDraft.restore();
        if (restored) {
            aliasesDraft = restored.aliases;
            aliasInput = restored.input;
        }
    }

    function addAlias() {
        const alias = aliasInput.trim();
        if (controlsOff || alias === "") {
            return;
        }
        aliasesDraft = [...aliasesDraft, alias];
        aliasInput = "";
    }

    function trashPage() {
        if (copy) {
            void runTool({ kind: "trash", pageId: copy.data.id });
        }
    }

    function untrashPage() {
        if (copy) {
            void runTool({ kind: "untrash", pageId: copy.data.id });
        }
    }

    async function purgePage() {
        if (!copy || controlsOff) {
            return;
        }
        const { id, title } = copy.data;
        const ref = chatRef;
        if (await alertConfirm(toolText.purgeConfirm(title))) {
            void runTool({ kind: "purge", pageId: id }, ref);
        }
    }

    async function pruneTrash(mode: "all" | "olderThan") {
        if (controlsOff || !contents?.trash.length) return;
        const ref = chatRef;
        const { revision } = contents;
        const confirm = mode === "all" ? toolText.trashEmptyConfirm : toolText.trashPruneConfirm;
        if (!(await alertConfirm(confirm)) || !mounted || !sameChat(ref) || controlsOff) return;

        sending = true;
        recordController?.abort();
        contentsController?.abort();
        const result = await pruneStructuredMemoryTrash(
            ref,
            revision,
            mode === "all" ? { mode } : { mode, maxAgeDays: 30 },
        );
        if (result.outcome !== "ok") {
            sending = false;
            if (!mounted || !sameChat(ref)) return;
            if (result.outcome === "failed") {
                alertError(toolText.refused(result.error));
            } else if (result.reason !== "epoch") {
                alertError(memoryReadFailureText(result));
            }
            read(result.outcome === "refused" && result.reason === "changed");
            return;
        }

        const refreshed = mounted && sameChat(ref) ? await readContents() : undefined;
        sending = false;
        if (!mounted || !sameChat(ref) || selectedId === null) return;
        if (refreshed && ![refreshed.pages, refreshed.trash].some((rows) => rows.some(({ id }) => id === selectedId))) {
            resetTools();
            selectedId = null;
            copy = null;
            editor = null;
            openEntry = null;
            recordFailure = null;
        } else {
            void readRecord(selectedId);
        }
    }

    async function mergePage() {
        const target = mergeTargets.find(({ id }) => id === mergeTargetId);
        if (!copy || !target || controlsOff) {
            return;
        }
        const source = copy.data;
        const { id: sourceId, title } = source;
        const { id: targetId, title: targetTitle } = target;
        const baseRevision = copy.revision;
        const ref = chatRef;
        if (!(await alertConfirm(toolText.mergeConfirm(title, targetTitle)))) {
            return;
        }
        if (
            sameChat(ref) &&
            (!mounted ||
                copy?.data.id !== sourceId ||
                inTrash ||
                controlsOff ||
                !mergeTargets.some(({ id }) => id === targetId))
        ) {
            return;
        }
        void runTool({ kind: "merge", sourceId, targetId }, ref, baseRevision, source);
    }

    function toggleSplitHeading(heading: string, moved: boolean) {
        splitHeadings = moved ? [...splitHeadings, heading] : splitHeadings.filter((entry) => entry !== heading);
    }

    function toggleSplitAlias(alias: string, moved: boolean) {
        splitAliases = moved ? [...splitAliases, alias] : splitAliases.filter((entry) => entry !== alias);
    }

    async function splitPage() {
        if (!copy || !splitFits || controlsOff) {
            return;
        }
        const ref = chatRef;
        const source = copy.data;
        const pageId = source.id;
        const baseRevision = copy.revision;
        const tool = {
            kind: "split",
            pageId,
            headings: [...splitHeadings],
            title: splitTitle.trim(),
            aliases: [...splitAliases],
        } satisfies StructuredMemoryPageTool;
        if (!(await alertConfirm(toolText.splitConfirm(tool.title, tool.headings.length)))) {
            return;
        }
        if (sameChat(ref) && (!mounted || copy?.data.id !== pageId || inTrash || controlsOff)) {
            return;
        }
        void runTool(tool, ref, baseRevision, source);
    }

    /**
     * Appends `page` to the chat's own lorebook as an inactive entry: the title and aliases as its keys, so
     * `aliasSeeds` in `server/src/prompt/memory/structured/pages.ts` reads them for the next recording. `setChatMeta`
     * in `src/ts/storage/chatStore.svelte.ts` writes `localLore`, never `globalLore`. The blank line after
     * `@@dont_activate` ends the decorator lines `CCardLib.decorator.parse` reads (called from
     * `shared/lore/activation.ts`): an adjacent `@@activate` would override it, while a rendered `## @@activate`
     * heading is plain text. This needs the chat loaded and uses its chat revision, outside the memory revision and
     * fence; `readOnly` only disables the button.
     */
    function exportToLore(page: MemoryPage) {
        const chat = findChat(chatRef);
        if (!chat) {
            alertError(toolText.exportNotLoaded);
            return;
        }
        const body = page.sections.map(({ heading, body }) => `## ${codeText(text.headings, heading)}\n${body}`);
        if (
            PAGE_SLOT_SCHEMAS[page.type].hasRelationships &&
            (page.relationships?.length ?? 0) > 0 &&
            !page.sections.some(({ heading }) => heading === "relationships")
        ) {
            body.push(
                `## ${codeText(text.headings, "relationships")}\n${page.relationships!.map((rel) => `- ${relationshipTargetLabel(rel.target)}: ${rel.standing}`).join("\n")}`,
            );
        }
        for (const slot of allowedEntrySlots(page.type)) {
            const entries = page.entries?.filter((entry) => entry.slot === slot) ?? [];
            if (entries.length)
                body.push(
                    `## ${codeText(text.headings, slot)}\n${entries.map((entry) => `- ${entry.label}: ${entry.text}`).join("\n")}`,
                );
        }
        const entry: loreBook = {
            id: v4(),
            bookVersion: 2,
            key: [page.title, ...page.aliases].join(","),
            secondkey: "",
            insertorder: 100,
            comment: page.title,
            content: `${LORE_INACTIVE}\n\n${body.join("\n\n")}`,
            mode: "normal",
            alwaysActive: false,
            selective: false,
        };
        try {
            setChatMeta(chatRef, { localLore: [...(chat.localLore ?? []), entry] });
            alertToast(toolText.exported(page.title));
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
        }
    }

    /**
     * Imports a package zip into the chat, which must hold no records: the file is unzipped here and its
     * Markdown sent. The answer is kept as the report, and the contents are read again after a write.
     */
    async function importPackage() {
        if (controlsOff || !contents) {
            return;
        }
        const ref = chatRef;
        const { revision } = contents;
        const file = await selectSingleFileHandle(["zip"]);
        if (!file || sending || (sameChat(ref) && (!mounted || controlsOff))) {
            return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (sending || (sameChat(ref) && (!mounted || controlsOff))) {
            return;
        }
        if (!(await alertConfirm(toolText.importConfirm)) || (sameChat(ref) && (!mounted || controlsOff))) {
            return;
        }
        sending = true;
        const result = await importStructuredMemoryPackage(ref, revision, bytes);
        sending = false;
        if (!sameChat(ref) || !mounted) {
            return;
        }
        if (result.outcome !== "ok") {
            if (result.outcome === "failed" || result.reason !== "epoch") {
                alertError(memoryReadFailureText(result));
                read();
            }
            return;
        }
        importReport = result.value;
        alertToast(result.value.imported ? toolText.importDone(result.value.imported) : toolText.importNothing);
        read();
    }

    /** `page` with `change` on the section under `heading`. */
    const withSection = (page: MemoryPage, heading: string, change: Partial<MemorySection>): MemoryPage => ({
        ...page,
        sections: page.sections.map((section) => (section.heading === heading ? { ...section, ...change } : section)),
    });

    function setContextMode(contextMode: MemoryContextMode) {
        if (copy) {
            void send({ kind: "page", pageId: copy.data.id, contextMode }, { ...copy.data, contextMode });
        }
    }

    function setGrade(value: string) {
        if (!copy) {
            return;
        }
        const { grade: _grade, gradeByUser: _gradeByUser, ...ungraded } = copy.data;
        const grade = value === "" ? null : Number(value);
        void send(
            { kind: "page", pageId: copy.data.id, grade },
            grade === null ? ungraded : { ...ungraded, grade, gradeByUser: true },
        );
    }

    function setLock(heading: string, locked: boolean) {
        if (copy) {
            void send(
                { kind: "sectionLock", pageId: copy.data.id, heading, locked },
                withSection(copy.data, heading, { locked }),
            );
        }
    }

    /** Asks first: the mark is all that keeps a full rebuild and the compaction off the text. */
    async function releaseSection(heading: string) {
        if (!copy || controlsOff) {
            return;
        }
        const ref = chatRef;
        const pageId = copy.data.id;
        if (
            !(await alertConfirm(text.releaseConfirm(codeText(text.headings, heading)))) ||
            !mounted ||
            !sameChat(ref) ||
            copy?.data.id !== pageId ||
            actionsOff ||
            inTrash
        ) {
            return;
        }
        void send(
            { kind: "sectionRelease", pageId, heading },
            withSection(copy.data, heading, { userCorrected: false }),
        );
    }

    function startEdit({ heading, body }: MemorySection) {
        sectionDraft.preserve();
        editor = { heading, base: body };
        draft = sectionDraft.restore() ?? body;
    }

    function saveSection() {
        if (copy && editor && draftFits) {
            const { heading } = editor;
            void send(
                { kind: "section", pageId: copy.data.id, heading, body: draft },
                withSection(copy.data, heading, { body: draft }),
            );
        }
    }

    async function toggleEntry({ id, before, after }: MemoryPageHistoryRow) {
        entryScroll = null;
        const number = ++diffNumber;
        diff = null;
        openEntry = openEntry === id ? null : id;
        if (openEntry === null) {
            return;
        }
        let parts: MemoryDiffPart[] | "failed";
        try {
            parts = await memoryTextDiff(before ?? "", after ?? "");
        } catch (error) {
            console.error("[Memory]", error);
            parts = "failed";
        }
        if (number === diffNumber) {
            diff = parts;
        }
    }

    function diffClass(change: MemoryDiffPart["change"]): string {
        return change === "added"
            ? "bg-success-500/20"
            : change === "removed"
              ? "bg-danger-500/20 line-through"
              : "text-textcolor2";
    }
</script>

{#snippet greetingSources(section: Pick<MemorySection, "provenance">)}
    {#each greetingEvents(section) as event (event.id)}
        <GreetingCitation
            {event}
            current={transcriptComplete && heldChat ? (greeting?.source ?? null) : undefined}
            {chatRef}
            revision={coverage!.revision}
            readOnly={actionsOff || inTrash || !transcriptComplete}
            {jump}
            {rebuild}
            refreshed={refreshGreeting}
        />
    {/each}
{/snippet}

{#snippet sectionBlock(section: MemorySection)}
    <section
        class="flex flex-col min-w-0 gap-1 p-2 border rounded-md border-darkborderc break-words"
        data-memory-section={section.heading}
    >
        <div class="flex flex-wrap items-center gap-2">
            <h3 class="flex-1 min-w-0 font-semibold">{codeText(text.headings, section.heading)}</h3>
            {#each FLAGS as flag (flag)}
                {#if section[flag] && flag === "userCorrected" && !inTrash}
                    <button
                        type="button"
                        class="px-1.5 rounded-sm bg-darkbutton text-textcolor2 enabled:hover:text-textcolor enabled:cursor-pointer"
                        disabled={actionsOff}
                        title={text.release}
                        data-memory-flag={flag}
                        onclick={() => releaseSection(section.heading)}
                    >
                        {text.flags[flag]}
                    </button>
                {:else if section[flag]}
                    <span class="px-1.5 rounded-sm bg-darkbutton text-textcolor2" data-memory-flag={flag}>
                        {text.flags[flag]}
                    </span>
                {/if}
            {/each}
            {#if copy && memorySectionOverBudget(copy.data.type, section.body, section.heading)}
                <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-warning-500" data-memory-flag="overBudget">
                    {text.overBudgetSectionBadge(
                        section.body.length,
                        memorySectionHealthBudget(copy.data.type, section.heading),
                    )}
                </span>
            {/if}
            {#if inTrash}
                {#if section.locked}
                    <span class="px-1.5 rounded-sm bg-darkbutton text-textcolor2">{text.locked}</span>
                {/if}
            {:else}
                <CheckInput
                    check={section.locked}
                    disabled={actionsOff}
                    margin={false}
                    name={text.locked}
                    onChange={(locked) => setLock(section.heading, locked)}
                />
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={controlsOff || editor !== null || relEditor !== null}
                    onclick={() => startEdit(section)}
                >
                    <span data-memory-section-edit>{text.edit}</span>
                </Button>
                {@render compactAction(section)}
                {#if copy?.data.type !== "scene"}
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => removeSection(section.heading)}
                    >
                        <span data-memory-section-delete={section.heading}>{text.deleteSection}</span>
                    </Button>
                {/if}
                {#if only === "unsupported" && section.unsupported}
                    {@const entry = sectionReverts.get(section.heading)}
                    {#if entry}
                        <Button size="sm" styled="outlined" disabled={actionsOff} onclick={() => revert(entry)}>
                            <span data-memory-section-revert>{revertText.button}</span>
                        </Button>
                    {/if}
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => keepSection(section.heading)}
                    >
                        <span data-memory-section-keep>{unsupportedText.keep}</span>
                    </Button>
                {/if}
            {/if}
        </div>
        {#if editor?.heading === section.heading}
            <TextAreaInput
                bind:value={draft}
                readonly={controlsOff}
                height="36"
                optimaizedInput={false}
                popupEditor={false}
                ariaLabel={text.sectionText}
            />
            <div class="flex items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2">
                    <span
                        class={draft.length > sectionBodyChars ? "text-draculared" : "text-textcolor2"}
                        data-memory-section-count
                    >
                        {text.characters(draft.length, sectionBodyChars)}
                    </span>
                    {#if copy && copy.data.type !== "scene"}
                        {@const budget = memorySectionHealthBudget(copy.data.type, section.heading)}
                        <span
                            class={draft.length > budget ? "text-warning-500" : "text-textcolor2"}
                            data-memory-section-budget
                        >
                            {text.sectionBudget(budget)}
                        </span>
                    {/if}
                </div>
                <div class="flex items-center gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={sending}
                        onclick={() => {
                            sectionDraft.discard();
                            editor = null;
                        }}
                    >
                        <span data-memory-section-cancel>{text.cancel}</span>
                    </Button>
                    <Button size="sm" disabled={controlsOff || !draftFits} onclick={saveSection}>
                        <span data-memory-section-save>{text.save}</span>
                    </Button>
                </div>
            </div>
        {:else}
            <p class="whitespace-pre-wrap" data-memory-section-body>{section.body}</p>
            {#if copy?.data.type === "scene"}
                <span class="text-textcolor2" data-memory-section-count>
                    {text.characters(section.body.length, sectionBodyChars)}
                </span>
            {/if}
        {/if}
        {@render compactComparison(section)}
        {#if copy?.data.type === "scene" && (editor?.heading === section.heading ? draft.length : section.body.length) > STRUCTURED_MEMORY_LIMITS.sceneFieldChars}
            <span class="self-start px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2">
                {text.sceneLongField}
            </span>
        {/if}
        {@render recordSources(section)}
    </section>
{/snippet}

{#snippet recordSources(section: MemorySection | MemoryRelationship)}
    {#if section.provenance.length > 0}
        <div class="flex flex-wrap items-center gap-1">
            <span class="text-textcolor2">{text.provenance}</span>
            {#each section.provenance as id}
                <MemoryLinkButton
                    label={eventTitles.get(id) ?? id}
                    disabled={!eventTitles.has(id)}
                    onclick={() => open({ tab: "timeline", id })}
                    data-memory-provenance={id}
                />
            {/each}
        </div>
    {/if}
    {#if section.sources.length > 0 || greetingEvents(section).length > 0}
        <div class="flex flex-wrap items-center gap-1">
            <span class="text-textcolor2"
                >{greetingEvents(section).length > 0 ? language.structuredMemory.greeting.sources : text.sources}</span
            >
            {@render greetingSources(section)}
            {#each section.sources as { messageId }}
                {@const index = messageIndexes.get(messageId)}
                <MemoryLinkButton
                    label={!transcriptComplete
                        ? language.serverJob.chatLoading
                        : index === undefined
                          ? text.messageGone
                          : `#${index}`}
                    disabled={index === undefined}
                    onclick={() => jump(messageId)}
                    data-memory-source={messageId}
                />
            {/each}
        </div>
    {/if}
{/snippet}

{#snippet relationshipTarget(target: MemoryRelationshipTarget)}
    {#if target.kind === "page"}
        <MemoryLinkButton
            quiet
            label={relationshipTargetLabel(target)}
            disabled={sending || !pageTitles.has(target.pageId)}
            onclick={() => (only === "unsupported" ? open({ tab: "pages", id: target.pageId }) : select(target.pageId))}
        />
    {:else}
        <span class="break-words">{target.name}</span>
        <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2">{text.relationships.unlinked}</span>
    {/if}
{/snippet}

{#snippet relationshipFlags(rel: MemoryRelationship, manage = false)}
    {#each FLAGS as flag (flag)}
        {#if rel[flag] && flag === "userCorrected" && manage && !inTrash}
            <button
                type="button"
                class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2 enabled:hover:text-textcolor"
                disabled={actionsOff}
                title={text.release}
                data-memory-flag={flag}
                onclick={() => confirmRelationshipAction(rel, "relationshipRelease")}>{text.flags[flag]}</button
            >
        {:else if rel[flag]}
            <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2" data-memory-flag={flag}
                >{text.flags[flag]}</span
            >
        {/if}
    {/each}
    {#if rel.locked && (!manage || inTrash)}
        <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2">{text.locked}</span>
    {/if}
{/snippet}

{#snippet relationshipLong(standing: string)}
    {#if standing.length >= relationshipStandingWarningChars}
        <span data-memory-relationship-long class="self-start px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2"
            >{text.relationships.longStandingWarning(relationshipStandingWarningChars)}</span
        >
    {/if}
{/snippet}

{#snippet relationshipsRead(relationships: MemoryRelationship[])}
    <section
        class={["flex flex-col max-w-2xl min-w-0 break-words", SECTION_CONTENT_GAP]}
        data-memory-page-part="relationships"
        data-memory-relationships-read
        data-memory-section="relationships"
    >
        <h3 class={SECTION_HEADING}>{text.headings.relationships} · {relationships.length}</h3>
        <div class={DIVIDED_LIST}>
            {#each relationshipsAll ? relationships : relationships.slice(0, RELATIONSHIPS_AT_ONCE) as rel (rel.id)}
                <div class={["flex flex-col min-w-0 gap-1", DIVIDED_LIST_ROW]} data-memory-relationship-row={rel.id}>
                    <div class="flex flex-wrap items-center gap-2">
                        {@render relationshipTarget(rel.target)}
                        {@render relationshipFlags(rel)}
                    </div>
                    <p class="whitespace-pre-wrap" data-memory-relationship-standing>{rel.standing}</p>
                </div>
            {/each}
        </div>
        {#if relationships.length > RELATIONSHIPS_AT_ONCE}
            <button
                type="button"
                class="self-start text-xs text-textcolor2 hover:text-textcolor"
                data-memory-relationships-all
                aria-expanded={relationshipsAll}
                onclick={() => (relationshipsAll = !relationshipsAll)}
            >
                {relationshipsAll ? text.relationships.collapse : text.relationships.showAll(relationships.length)}
            </button>
        {/if}
    </section>
{/snippet}

{#snippet relationshipBlock(page: MemoryPage, rel: MemoryRelationship)}
    <div
        class="flex flex-col min-w-0 gap-1 p-2 border rounded-md border-darkborderc break-words"
        data-memory-relationship-row={rel.id}
    >
        <div class="flex flex-wrap items-center gap-2">
            {@render relationshipTarget(rel.target)}
            {@render relationshipFlags(rel, true)}
            {#if !inTrash}
                <CheckInput
                    check={rel.locked}
                    disabled={actionsOff}
                    margin={false}
                    name={text.locked}
                    onChange={(locked) =>
                        send({ kind: "relationshipLock", pageId: page.id, relationshipId: rel.id, locked }, page)}
                />
                <Button size="sm" styled="outlined" disabled={actionsOff} onclick={() => startRelationshipEdit(rel)}>
                    <span data-memory-relationship-edit>{text.edit}</span>
                </Button>
                {#if rel.target.kind === "name" && only !== "unsupported" && linkableRelationshipPages(page, rel.id).length > 0}
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => {
                            relLinkOpenId = rel.id;
                            relLinkPageId = "";
                        }}
                    >
                        <span data-memory-relationship-link>{text.relationships.linkToPage}</span>
                    </Button>
                {/if}
                {#if only !== "unsupported"}
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => confirmRelationshipAction(rel, "relationshipDelete")}
                    >
                        <span data-memory-relationship-delete>{text.relationships.delete}</span>
                    </Button>
                {:else if rel.unsupported}
                    {@const entry = relationshipReverts.get(rel.id)}
                    {#if entry}
                        <Button size="sm" styled="outlined" disabled={actionsOff} onclick={() => revert(entry)}>
                            <span data-memory-relationship-revert>{revertText.button}</span>
                        </Button>
                    {/if}
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() =>
                            send({ kind: "relationshipKeep", pageId: page.id, relationshipId: rel.id, preserve }, page)}
                    >
                        <span data-memory-relationship-keep>{unsupportedText.keep}</span>
                    </Button>
                {/if}
            {/if}
        </div>
        {#if relEditor?.id === rel.id}
            <div data-memory-relationship-text>
                <TextAreaInput
                    bind:value={relDraftStanding}
                    readonly={controlsOff || inTrash}
                    height="36"
                    optimaizedInput={false}
                    popupEditor={false}
                    ariaLabel={text.relationships.standing}
                />
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span class={relDraftStanding.length > sectionBodyChars ? "text-draculared" : "text-textcolor2"}
                    >{text.characters(relDraftStanding.length, sectionBodyChars)}</span
                >
                <div class="flex gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={sending}
                        onclick={() => {
                            relEditDraft.discard();
                            relEditor = null;
                        }}><span data-memory-relationship-cancel>{text.cancel}</span></Button
                    >
                    <Button
                        size="sm"
                        disabled={controlsOff || inTrash || !relationshipStandingFits(relDraftStanding)}
                        onclick={saveRelationship}><span data-memory-relationship-save>{text.save}</span></Button
                    >
                </div>
            </div>
        {:else}
            <p class="whitespace-pre-wrap" data-memory-relationship-standing>{rel.standing}</p>
        {/if}
        {@render relationshipLong(relEditor?.id === rel.id ? relDraftStanding : rel.standing)}
        {#if relLinkOpenId === rel.id && !inTrash && only !== "unsupported"}
            <div class="flex flex-wrap items-center gap-2" data-memory-relationship-link-form>
                <label class="flex flex-col gap-1">
                    <span class="text-textcolor2">{text.relationships.targetPage}</span>
                    <SelectInput size="sm" bind:value={relLinkPageId} disabled={actionsOff}>
                        <OptionInput value="">{text.relationships.targetPage}</OptionInput>
                        {#each linkableRelationshipPages(page, rel.id) as target (target.id)}<OptionInput
                                value={target.id}>{target.title}</OptionInput
                            >{/each}
                    </SelectInput>
                </label>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={sending}
                    onclick={() => {
                        relLinkOpenId = null;
                        relLinkPageId = "";
                    }}>{text.cancel}</Button
                >
                <Button
                    size="sm"
                    disabled={actionsOff ||
                        !linkableRelationshipPages(page, rel.id).some(({ id }) => id === relLinkPageId)}
                    onclick={() => linkRelationship(rel)}>{text.save}</Button
                >
            </div>
        {/if}
        {@render recordSources(rel)}
    </div>
{/snippet}

{#snippet relationshipsManage(page: MemoryPage)}
    {#if PAGE_SLOT_SCHEMAS[page.type].hasRelationships && (only !== "unsupported" || page.relationships?.some((rel) => rel.unsupported))}
        {@const relationships =
            only === "unsupported"
                ? (page.relationships ?? []).filter((rel) => rel.unsupported)
                : (page.relationships ?? [])}
        <section class="flex flex-col min-w-0 gap-2" data-memory-relationships-manage>
            <h3 class={SECTION_HEADING}>{text.headings.relationships} · {relationships.length}</h3>
            {#each relationships as rel (rel.id)}
                {@render relationshipBlock(page, rel)}
            {:else}
                <p class="text-textcolor2">{text.relationships.none}</p>
            {/each}
            {#if !inTrash && only !== "unsupported" && (page.relationships?.length ?? 0) < relationshipsPerPage}
                {#if relAddOpen}
                    <div
                        class="flex flex-col min-w-0 gap-2 rounded-md border border-darkborderc p-2"
                        data-memory-relationship-add-form
                    >
                        <div class="flex flex-wrap items-center gap-3">
                            {#if linkableRelationshipPages(page).length > 0}
                                <label class="flex items-center gap-1"
                                    ><input
                                        type="radio"
                                        bind:group={relAddMode}
                                        value="page"
                                        disabled={actionsOff}
                                    />{text.relationships.addTargetModePage}</label
                                >
                            {/if}
                            <label class="flex items-center gap-1"
                                ><input type="radio" bind:group={relAddMode} value="name" disabled={actionsOff} />{text
                                    .relationships.addTargetModeName}</label
                            >
                        </div>
                        {#if linkableRelationshipPages(page).length === 0}<p class="text-xs text-textcolor2">
                                {text.relationships.noLinkablePages}
                            </p>{/if}
                        {#if relAddMode === "page"}
                            <label class="flex flex-col gap-1">
                                <span class="text-textcolor2">{text.relationships.targetPage}</span>
                                <SelectInput
                                    size="sm"
                                    bind:value={relAddPageId}
                                    disabled={actionsOff}
                                    data-memory-relationship-target-page
                                >
                                    <OptionInput value="">{text.relationships.targetPage}</OptionInput>
                                    {#each linkableRelationshipPages(page) as target (target.id)}<OptionInput
                                            value={target.id}>{target.title}</OptionInput
                                        >{/each}
                                </SelectInput>
                            </label>
                        {:else}
                            <label class="flex flex-col gap-1">
                                <span class="text-textcolor2">{text.relationships.targetName}</span>
                                <input
                                    class="rounded-md border border-darkborderc bg-transparent px-2 py-1"
                                    bind:value={relAddName}
                                    maxlength={labelChars}
                                    disabled={actionsOff}
                                    data-memory-relationship-target-name
                                />
                            </label>
                        {/if}
                        <div data-memory-relationship-text>
                            <TextAreaInput
                                bind:value={relAddStanding}
                                readonly={actionsOff}
                                height="36"
                                optimaizedInput={false}
                                popupEditor={false}
                                ariaLabel={text.relationships.standing}
                            />
                        </div>
                        <span class={relAddStanding.length > sectionBodyChars ? "text-draculared" : "text-textcolor2"}
                            >{text.characters(relAddStanding.length, sectionBodyChars)}</span
                        >
                        {@render relationshipLong(relAddStanding)}
                        <div class="flex justify-end gap-2">
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={sending}
                                onclick={() => {
                                    relAddDraft.discard();
                                    relAddOpen = false;
                                }}>{text.cancel}</Button
                            >
                            <Button size="sm" disabled={actionsOff || !relAddFits} onclick={addRelationship}
                                ><span data-memory-relationship-add-save>{text.save}</span></Button
                            >
                        </div>
                    </div>
                {:else}
                    <div>
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={actionsOff}
                            onclick={() => startRelationshipAdd(page)}
                            ><span data-memory-relationship-add>{text.relationships.add}</span></Button
                        >
                    </div>
                {/if}
            {/if}
        </section>
    {/if}
{/snippet}

{#snippet historyMarks(entry: MemoryPageHistoryRow)}
    {#if entry.highlighted}
        <span class="px-1.5 rounded-sm bg-darkbutton text-secondary-500" data-memory-history-highlighted>
            {text.highlighted}
        </span>
    {/if}
    {#if entry.reverted}
        <span class="px-1.5 rounded-sm bg-darkbutton text-textcolor2" data-memory-history-reverted>
            {revertText.reverted}
        </span>
    {/if}
{/snippet}

{#snippet historyRow(entry: MemoryPageHistoryRow)}
    {@const summary = `${codeText(text.historyKinds, entry.kind)}, ${new Date(entry.at).toLocaleString()}`}
    <li
        class="flex flex-col min-w-0 py-1 break-words"
        data-memory-history={entry.kind}
        data-memory-history-id={entry.id}
    >
        {#if entry.heading === null}
            <span class="flex flex-wrap gap-x-2 text-textcolor2">
                <span>{summary}</span>
                <span>{text.wholePage}</span>
                {@render historyMarks(entry)}
            </span>
        {:else}
            {@const expanded = openEntry === entry.id}
            <div class="flex flex-wrap items-center justify-between min-w-0 gap-2">
                <button
                    type="button"
                    class="flex items-center min-w-0 gap-2 text-left transition-colors hover:text-textcolor"
                    aria-expanded={expanded}
                    onclick={() => toggleEntry(entry)}
                >
                    {#if expanded}
                        <ChevronDownIcon size={16} class="shrink-0" />
                    {:else}
                        <ChevronRightIcon size={16} class="shrink-0" />
                    {/if}
                    <span class="flex flex-wrap min-w-0 gap-x-2 text-textcolor2">
                        <span>{summary}</span>
                        <span
                            >{entry.entryId !== undefined
                                ? `${codeText(text.headings, entry.heading)}${entry.entryLabel ? ` (${entry.entryLabel})` : ""}`
                                : entry.relationshipId !== undefined && entry.relationshipTarget
                                  ? `${codeText(text.headings, "relationships")} (${relationshipTargetLabel(entry.relationshipTarget)})`
                                  : codeText(text.headings, entry.heading)}</span
                        >
                        {@render historyMarks(entry)}
                    </span>
                </button>
                {#if entry.revertable && !inTrash}
                    <Button size="sm" styled="outlined" disabled={actionsOff} onclick={() => revert(entry)}>
                        <span data-memory-history-revert>{revertText.button}</span>
                    </Button>
                {/if}
            </div>
            {#if expanded}
                {#if diff === "failed"}
                    <p role="alert" class="pl-6 text-draculared">{text.diffFailed}</p>
                {:else if diff === null}
                    <p class="pl-6 text-textcolor2">{panelText.loading}</p>
                {:else}
                    <p class="pl-6 whitespace-pre-wrap" data-memory-history-diff>
                        {#each diff as part}
                            <span class={diffClass(part.change)} data-memory-diff={part.change}>{part.text}</span>
                        {/each}
                    </p>
                {/if}
            {/if}
        {/if}
    </li>
{/snippet}

{#snippet newNoteForm()}
    {#if canCreateNote && newNoteOpen}
        <fieldset
            class="flex flex-col min-w-0 gap-2 p-2 border rounded-md border-darkborderc"
            disabled={controlsOff}
            data-memory-new-note-form
            {@attach focusNewMemoryForm}
        >
            <legend>{toolText.newPage}</legend>
            <label class="flex flex-col min-w-0 gap-1">
                <span class="text-textcolor2">{toolText.newPageType}</span>
                <SelectInput
                    size="sm"
                    value={newNoteType}
                    disabled={controlsOff}
                    onchange={(event) => setNewNoteType(event.currentTarget.value)}
                    data-memory-new-note-type
                >
                    {#each MEMORY_CREATABLE_PAGE_TYPES as type}
                        <OptionInput value={type}>{codeText(text.types, type)}</OptionInput>
                    {/each}
                </SelectInput>
            </label>
            <label class="flex flex-col min-w-0 gap-1" data-memory-new-note-title>
                <span class="text-textcolor2">{toolText.renameTitle}</span>
                <TextInput size="sm" bind:value={newNoteTitle} disabled={controlsOff} fullwidth />
            </label>
            <label class="flex flex-col min-w-0 gap-1" data-memory-new-note-heading>
                <span class="text-textcolor2">{toolText.sectionHeading}</span>
                {#if !isFreeHeadingPageType(newNoteType)}
                    <SelectInput size="sm" bind:value={newNoteHeading} disabled={controlsOff}>
                        {#each allowedProseSlots(newNoteType) as slot}
                            <OptionInput value={slot}>{codeText(text.headings, slot)}</OptionInput>
                        {/each}
                    </SelectInput>
                {:else}
                    <TextInput
                        size="sm"
                        bind:value={() => newNoteHeading, setNewNoteHeading}
                        disabled={controlsOff}
                        fullwidth
                    />
                {/if}
            </label>
            <div data-memory-new-note-body>
                <TextAreaInput
                    bind:value={newNoteBody}
                    height="36"
                    optimaizedInput={false}
                    popupEditor={false}
                    ariaLabel={text.sectionText}
                />
            </div>
            <span
                class={newNoteBody.length > sectionBodyChars ? "text-draculared" : "text-textcolor2"}
                data-memory-new-note-count
            >
                {text.characters(newNoteBody.length, sectionBodyChars)}
            </span>
            <div class="flex flex-wrap justify-end gap-2">
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={controlsOff}
                    onclick={() => {
                        noteDraft.discard();
                        newNoteOpen = false;
                        newNoteFreeHeading = "";
                    }}
                >
                    <span data-memory-new-note-cancel>{text.cancel}</span>
                </Button>
                <Button size="sm" disabled={controlsOff || !newNoteFits} onclick={createPage}>
                    <span data-memory-new-note-save>{text.save}</span>
                </Button>
            </div>
        </fieldset>
    {/if}
{/snippet}

{#snippet sectionAddControl()}
    {#if sectionAddOpen}
        <fieldset
            class="flex flex-col min-w-0 gap-2 p-2 border rounded-md border-darkborderc"
            disabled={actionsOff}
            data-memory-section-add-form
        >
            <legend>{toolText.addSection}</legend>
            <label class="flex flex-col min-w-0 gap-1" data-memory-section-add-heading>
                <span class="text-textcolor2">{toolText.sectionHeading}</span>
                {#if copy && !isFreeHeadingPageType(copy.data.type)}
                    <SelectInput size="sm" bind:value={sectionAddHeading} disabled={actionsOff}>
                        {#each missingProseSlots as slot}
                            <OptionInput value={slot}>{codeText(text.headings, slot)}</OptionInput>
                        {/each}
                    </SelectInput>
                {:else}
                    <TextInput size="sm" bind:value={sectionAddHeading} disabled={actionsOff} fullwidth />
                {/if}
            </label>
            <div data-memory-section-add-body>
                <TextAreaInput
                    bind:value={sectionAddBody}
                    height="36"
                    optimaizedInput={false}
                    popupEditor={false}
                    ariaLabel={text.sectionText}
                />
            </div>
            <span
                class={sectionAddBody.length > sectionBodyChars ? "text-draculared" : "text-textcolor2"}
                data-memory-section-add-count
            >
                {text.characters(sectionAddBody.length, sectionBodyChars)}
            </span>
            <div class="flex flex-wrap justify-end gap-2">
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={actionsOff}
                    onclick={() => {
                        addDraft.discard();
                        sectionAddOpen = false;
                    }}
                >
                    <span data-memory-section-add-cancel>{text.cancel}</span>
                </Button>
                <Button size="sm" disabled={actionsOff || !sectionAddFits} onclick={addSection}>
                    <span data-memory-section-add-save>{text.save}</span>
                </Button>
            </div>
        </fieldset>
    {:else}
        <div>
            <Button size="sm" styled="outlined" disabled={actionsOff} onclick={startSectionAdd}>
                <span data-memory-section-add>{toolText.addSection}</span>
            </Button>
        </div>
    {/if}
{/snippet}

{#snippet renameControl(page: MemoryPage)}
    {#if renameBase !== null}
        <div class="flex flex-col min-w-0 gap-2" data-memory-rename-form>
            <label class="flex flex-col min-w-0 gap-1" data-memory-rename-input>
                <span class="text-textcolor2">{toolText.renameTitle}</span>
                <TextInput size="sm" bind:value={renameTitle} disabled={controlsOff} fullwidth />
            </label>
            <div class="flex flex-wrap justify-end gap-2">
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={controlsOff}
                    onclick={() => {
                        renameDraft.discard();
                        renameBase = null;
                    }}
                >
                    <span data-memory-rename-cancel>{text.cancel}</span>
                </Button>
                <Button
                    size="sm"
                    disabled={controlsOff || !renameFits}
                    onclick={() => runTool({ kind: "rename", pageId: page.id, title: renameTitle })}
                >
                    <span data-memory-rename-save>{text.save}</span>
                </Button>
            </div>
        </div>
    {:else}
        <div>
            <Button size="sm" styled="outlined" disabled={controlsOff} onclick={() => startRename(page)}>
                <span data-memory-rename>{toolText.rename}</span>
            </Button>
        </div>
    {/if}
{/snippet}

{#snippet aliasesControl(page: MemoryPage)}
    {#if aliasesBase !== null}
        <div class="flex flex-col min-w-0 gap-2 p-2 border rounded-md border-darkborderc" data-memory-aliases-form>
            <span class="text-textcolor2">{text.aliases}</span>
            {#each aliasesDraft as alias, index (index)}
                <div class="flex items-start justify-between min-w-0 gap-2">
                    <span class="min-w-0 break-words">{alias}</span>
                    <Button
                        size="sm"
                        styled="outlined"
                        className="shrink-0"
                        disabled={controlsOff}
                        onclick={() => (aliasesDraft = aliasesDraft.filter((_, row) => row !== index))}
                    >
                        <span data-memory-alias-remove={index}>{toolText.removeAlias}</span>
                    </Button>
                </div>
            {/each}
            <div class="flex flex-wrap items-end min-w-0 gap-2">
                <label class="flex flex-col flex-1 min-w-0 gap-1" data-memory-alias-input>
                    <span class="text-textcolor2">{toolText.alias}</span>
                    <TextInput size="sm" bind:value={aliasInput} disabled={controlsOff} fullwidth />
                </label>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={controlsOff || aliasInput.trim() === ""}
                    onclick={addAlias}
                >
                    <span data-memory-alias-add>{toolText.addAlias}</span>
                </Button>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span
                    class={aliasesDraft.length > aliasesPerPage ? "text-draculared" : "text-textcolor2"}
                    data-memory-alias-count
                >
                    {toolText.aliasCount(aliasesDraft.length, aliasesPerPage)}
                </span>
                <div class="flex gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={controlsOff}
                        onclick={() => {
                            aliasDraft.discard();
                            aliasesBase = null;
                        }}
                    >
                        <span data-memory-aliases-cancel>{text.cancel}</span>
                    </Button>
                    <Button
                        size="sm"
                        disabled={controlsOff || !aliasesChanged}
                        onclick={() => runTool({ kind: "aliases", pageId: page.id, aliases: [...aliasesDraft] })}
                    >
                        <span data-memory-aliases-save>{text.save}</span>
                    </Button>
                </div>
            </div>
        </div>
    {:else}
        <div>
            <Button size="sm" styled="outlined" disabled={controlsOff} onclick={() => startAliases(page)}>
                <span data-memory-aliases-edit>{toolText.editAliases}</span>
            </Button>
        </div>
    {/if}
{/snippet}

{#snippet pageTools(page: MemoryPage)}
    <div class="flex flex-wrap items-center gap-2" data-memory-page-tools>
        <Button size="sm" styled="outlined" disabled={readOnly} onclick={() => exportToLore(page)}>
            <span data-memory-export-lore>{toolText.export}</span>
        </Button>
        {#if page.type !== "scene"}
            <Button
                size="sm"
                styled="outlined"
                disabled={actionsOff || splittableHeadings(page).length < 2}
                onclick={() => {
                    splitDraft.preserve();
                    splitOpen = !splitOpen;
                    if (splitOpen) {
                        const restored = splitDraft.restore();
                        if (restored) {
                            splitTitle = restored.title;
                            splitHeadings = restored.headings;
                            splitAliases = restored.aliases;
                        }
                    }
                }}
            >
                <span data-memory-split-open>{toolText.split}</span>
            </Button>
            <Button size="sm" styled="outlined" disabled={actionsOff} onclick={trashPage}>
                <span data-memory-trash>{toolText.delete}</span>
            </Button>
            {#if mergeTargets.length > 0}
                <label class="flex items-center gap-1">
                    <span class="text-textcolor2">{toolText.mergeInto}</span>
                    <SelectInput size="sm" bind:value={mergeTargetId} disabled={actionsOff} data-memory-merge-target>
                        <OptionInput value="">{toolText.mergeTarget}</OptionInput>
                        {#each mergeTargets as target (target.id)}
                            <OptionInput value={target.id}>{target.title}</OptionInput>
                        {/each}
                    </SelectInput>
                </label>
                <Button size="sm" styled="outlined" disabled={actionsOff || mergeTargetId === ""} onclick={mergePage}>
                    <span data-memory-merge>{toolText.merge}</span>
                </Button>
            {/if}
        {/if}
    </div>
    {#if splitOpen && page.type !== "scene"}
        <div class="flex flex-col gap-2 p-2 border rounded-md border-darkborderc" data-memory-split-form>
            <span class="text-textcolor2">{toolText.splitHeadings}</span>
            <div class="flex flex-wrap gap-3">
                {#each splittableHeadings(page) as heading (heading)}
                    <span data-memory-split-heading={heading}>
                        <CheckInput
                            check={splitHeadings.includes(heading)}
                            disabled={actionsOff}
                            margin={false}
                            name={codeText(text.headings, heading)}
                            onChange={(moved) => toggleSplitHeading(heading, moved)}
                        />
                    </span>
                {/each}
            </div>
            {#if page.aliases.length > 0}
                <span class="text-textcolor2">{toolText.splitAliases}</span>
                <div class="flex flex-wrap gap-3">
                    {#each page.aliases as alias (alias)}
                        <span data-memory-split-alias={alias}>
                            <CheckInput
                                check={splitAliases.includes(alias)}
                                disabled={actionsOff}
                                margin={false}
                                name={alias}
                                onChange={(moved) => toggleSplitAlias(alias, moved)}
                            />
                        </span>
                    {/each}
                </div>
            {/if}
            <label class="flex flex-col gap-1" data-memory-split-title>
                <span class="text-textcolor2">{toolText.splitTitle}</span>
                <TextInput size="sm" bind:value={splitTitle} disabled={actionsOff} />
            </label>
            <div class="flex items-center justify-end gap-2">
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={sending}
                    onclick={() => {
                        splitDraft.discard();
                        splitOpen = false;
                    }}
                >
                    <span data-memory-split-cancel>{text.cancel}</span>
                </Button>
                <Button size="sm" disabled={actionsOff || !splitFits} onclick={splitPage}>
                    <span data-memory-split>{toolText.split}</span>
                </Button>
            </div>
        </div>
    {/if}
{/snippet}

{#snippet pageLinks(page: MemoryPage, quiet: boolean)}
    {#if page.links.length > 0}
        <div class={"flex flex-wrap items-center " + (quiet ? "gap-x-2" : "gap-1")} data-memory-page-links>
            <span class="text-xs text-textcolor2">{text.links}</span>
            {#each page.links as id}
                <MemoryLinkButton
                    {quiet}
                    label={pageTitles.get(id) ?? id}
                    disabled={sending || !pageTitles.has(id)}
                    onclick={() => (only === "unsupported" ? open({ tab: "pages", id }) : select(id))}
                    data-memory-page-link={id}
                />
            {/each}
        </div>
    {/if}
{/snippet}

{#snippet namingEventList(quiet: boolean)}
    <ul class={quiet ? DIVIDED_LIST : "flex flex-col items-start min-w-0 gap-1"}>
        {#each shownNamingEvents as event (event.id)}
            <li class={["flex flex-wrap items-center min-w-0 max-w-full gap-2", quiet && DIVIDED_LIST_ROW]}>
                <MemoryLinkButton
                    {quiet}
                    label={event.title}
                    disabled={sending}
                    onclick={() => open({ tab: "timeline", id: event.id })}
                    data-memory-page-event={event.id}
                />
                {#if (event.mention?.grade ?? 0) >= importantEventGrade}
                    <span
                        class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2"
                        data-memory-page-event-important
                    >
                        {text.eventImportant}
                    </span>
                {/if}
                {#if event.mention?.storyTime}
                    <span class="text-xs text-textcolor2 break-words">{event.mention.storyTime}</span>
                {/if}
            </li>
        {:else}
            <li class="text-textcolor2">{text.eventsNamingNone}</li>
        {/each}
    </ul>
    {#if namingAll || shownNamingEvents.length < namingEvents.length}
        <button
            type="button"
            class="self-start transition-colors text-textcolor2 hover:text-textcolor"
            onclick={() => (namingAll = !namingAll)}
            data-memory-page-events-all
        >
            {namingAll ? text.showFewer : text.showAll(namingEvents.length)}
        </button>
    {/if}
    {#if namingResult?.more}
        <p class="text-textcolor2" data-memory-page-events-more>{text.eventsMore(MEMORY_FIND_HITS_MAX)}</p>
    {/if}
{/snippet}

{#snippet eventsNamingPage()}
    <div class="flex flex-col min-w-0 gap-2" data-memory-page-events>
        <button
            type="button"
            class="flex items-center self-start min-w-0 gap-2 text-left transition-colors text-textcolor2 hover:text-textcolor"
            aria-expanded={namingOpen}
            onclick={() => (namingOpen = !namingOpen)}
        >
            {#if namingOpen}
                <ChevronDownIcon size={16} class="shrink-0" />
            {:else}
                <ChevronRightIcon size={16} class="shrink-0" />
            {/if}
            <span>{text.eventsNaming}</span>
        </button>
        {#if namingOpen}
            {#if namingFailure !== null}
                <p role="alert" class="text-draculared" data-memory-page-events-failure>{namingFailure}</p>
            {:else if namingResult === null}
                <p class="text-textcolor2">{panelText.loading}</p>
            {:else}
                {@render namingEventList(false)}
            {/if}
        {/if}
    </div>
{/snippet}

{#snippet pageFacts(page: MemoryPage, read: boolean)}
    {#snippet pageFactRow(fact: MemoryFact)}
        {@const holder = fact.holders.find(({ pageId }) => pageId === page.id)}
        <li class={["flex min-w-0 flex-col gap-2", DIVIDED_LIST_ROW]} data-memory-page-fact-item={fact.id}>
            <p class="whitespace-pre-wrap">{fact.fact}</p>
            <div class="flex min-w-0 flex-wrap items-center gap-1 text-xs text-textcolor2">
                {#if read}
                    {#if fact.visibility === "secret"}
                        <span class="flex items-center gap-1">
                            <LockIcon size={12} class="shrink-0" aria-hidden="true" />
                            {factText.visibilities.secret}
                        </span>
                    {/if}
                {:else}
                    <span class="rounded-sm bg-darkbutton px-1.5">{factText.visibilities[fact.visibility]}</span>
                {/if}
                {#if holder}<span class="rounded-sm bg-darkbutton px-1.5">{factText.stances[holder.stance]}</span>{/if}
                {#if fact.subjectPageId === page.id}<span>{pageFactText.about}</span>{/if}
                {#if read && page.type === "character" && !holder && fact.visibility === "secret"}
                    <span class="text-warning-500">{pageFactText.unawareBadge}</span>
                {/if}
                {#if !read && fact.locked}<span>{factText.badges.locked}</span>{/if}
                {#if !read && fact.userCorrected}<span>{factText.badges.userCorrected}</span>{/if}
                {#if fact.suppressed}<span>{factText.badges.suppressed}</span>{/if}
                {#if fact.unsupported}<span>{factText.badges.unsupported}</span>{/if}
                {#if read}
                    <MemoryLinkButton
                        quiet
                        label={pageFactText.openInFacts}
                        disabled={sending}
                        onclick={() => open({ tab: "facts", id: fact.id })}
                    />
                {/if}
            </div>
            {#if fact.visibility === "secret" && fact.holders.some(({ pageId }) => pageId !== page.id)}
                <div class="flex min-w-0 flex-wrap items-center gap-1 text-xs text-textcolor2">
                    <span>{factText.holders}:</span>
                    {#each fact.holders.filter(({ pageId }) => pageId !== page.id) as other, index (`${other.pageId}:${index}`)}
                        {#if pageTitles.has(other.pageId)}
                            <MemoryLinkButton
                                label={pageTitles.get(other.pageId)!}
                                quiet
                                disabled={sending}
                                onclick={() => open({ tab: "pages", id: other.pageId })}
                            />
                        {:else}<span>{factText.missingPage(other.pageId)}</span>{/if}
                        {#if other.stance === "believes"}<span>({factText.stances.believes})</span>{/if}
                    {/each}
                </div>
            {/if}
            {#if !read}
                <div class="flex flex-wrap gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={sending}
                        onclick={() => open({ tab: "facts", id: fact.id })}>{pageFactText.openInFacts}</Button
                    >
                    {#if !inTrash && only !== "unsupported"}
                        {#if fact.visibility === "secret"}<Button
                                size="sm"
                                styled="outlined"
                                disabled={factActionsOff}
                                onclick={() =>
                                    changePageFact({
                                        kind: "factEdit",
                                        factId: fact.id,
                                        visibility: "common",
                                    })}><span data-memory-page-fact-reveal>{pageFactText.reveal}</span></Button
                            >{/if}
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={factActionsOff}
                            onclick={() => changePageFact({ kind: "factLock", factId: fact.id, locked: !fact.locked })}
                            >{fact.locked ? factText.unlock : factText.lock}</Button
                        >
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={factActionsOff}
                            onclick={() => deletePageFact(fact)}
                            ><span data-memory-page-fact-delete>{factText.delete}</span></Button
                        >
                    {/if}
                </div>
            {/if}
        </li>
    {/snippet}

    <section class={["flex min-w-0 max-w-2xl flex-col break-words", SECTION_CONTENT_GAP]} data-memory-page-facts>
        <h3 class={SECTION_HEADING}>{pageFactText.title} · {selectedFacts.length}</h3>
        {#if factsFailure}
            <p role="alert" class="text-draculared">{factsFailure}</p>
            <Button size="sm" styled="outlined" disabled={sending} onclick={() => readPageFacts()}
                >{factText.retry}</Button
            >
        {:else if factsRevision !== contents?.revision}
            <p class="text-textcolor2">{panelText.loading}</p>
        {:else}
            {@const facts = read ? readFacts : selectedFacts}
            {@const visiblePageFacts = read && !pageFactsAll ? facts.slice(0, FACTS_AT_ONCE) : facts}
            {#if read && page.type === "character"}
                {#each groupPageFacts(visiblePageFacts, page.id) as group (group.role)}
                    <section class="flex min-w-0 flex-col gap-1" data-memory-page-fact-group={group.role}>
                        <h4 class="text-xs font-semibold text-textcolor2">{pageFactText.groups[group.role]}</h4>
                        <ul class={DIVIDED_LIST}>
                            {#each group.facts as fact (fact.id)}
                                {@render pageFactRow(fact)}
                            {/each}
                        </ul>
                    </section>
                {/each}
            {:else}
                <ul class={DIVIDED_LIST}>
                    {#each visiblePageFacts as fact (fact.id)}
                        {@render pageFactRow(fact)}
                    {:else}<li class="py-2 text-textcolor2">{pageFactText.empty}</li>{/each}
                </ul>
            {/if}
            {#if read && facts.length > FACTS_AT_ONCE}
                <button
                    type="button"
                    class="self-start text-xs transition-colors text-textcolor2 hover:text-textcolor"
                    onclick={() => (pageFactsAll = !pageFactsAll)}
                    data-memory-page-facts-all
                >
                    {pageFactsAll ? text.showFewer : text.showAll(facts.length)}
                </button>
            {/if}
        {/if}
        {#if !read && !inTrash && only !== "unsupported"}
            {#if pageFactOpen}
                <fieldset
                    class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc p-2"
                    disabled={factActionsOff || !canAddFact}
                    data-memory-page-fact-add
                >
                    <legend>{pageFactText.add}</legend>
                    <label class="flex min-w-0 flex-col gap-1">
                        <span class="text-textcolor2">{pageFactText.fact}</span>
                        <TextInput
                            size="sm"
                            bind:value={pageFactFields.fact}
                            maxlength={STRUCTURED_MEMORY_LIMITS.factChars}
                            disabled={factActionsOff}
                            fullwidth
                        />
                    </label>
                    <span class="text-xs text-textcolor2">
                        {factText.characters(pageFactFields.fact.length, STRUCTURED_MEMORY_LIMITS.factChars)}
                    </span>
                    <div class="flex flex-wrap gap-2">
                        <label class="flex flex-col gap-1"
                            ><span class="text-textcolor2">{pageFactText.visibility}</span>
                            <SelectInput size="sm" bind:value={pageFactFields.visibility} disabled={factActionsOff}
                                >{#each MEMORY_FACT_VISIBILITIES as visibility}<OptionInput value={visibility}
                                        >{factText.visibilities[visibility]}</OptionInput
                                    >{/each}</SelectInput
                            >
                        </label>
                        {#if page.type === "character"}
                            <label class="flex flex-col gap-1"
                                ><span class="text-textcolor2">{pageFactText.stance}</span>
                                <SelectInput size="sm" bind:value={pageFactFields.stance} disabled={factActionsOff}
                                    >{#each MEMORY_KNOWLEDGE_STANCES as stance}<OptionInput value={stance}
                                            >{factText.stances[stance]}</OptionInput
                                        >{/each}</SelectInput
                                >
                            </label>
                        {/if}
                    </div>
                    {#if page.type !== "character"}<MemoryFactHolders
                            bind:value={pageFactFields.holders}
                            pages={factPages}
                            disabled={factActionsOff}
                        />{/if}
                    <div class="flex justify-end gap-2">
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={sending}
                            onclick={() => {
                                pageFactDraft.discard();
                                pageFactOpen = false;
                            }}>{factText.cancel}</Button
                        >
                        <Button
                            size="sm"
                            disabled={factActionsOff || !canAddFact || !pageFactFits}
                            onclick={addPageFact}><span data-memory-page-fact-add-save>{pageFactText.add}</span></Button
                        >
                    </div>
                </fieldset>
            {:else}
                <Button
                    size="sm"
                    styled="outlined"
                    className="self-start"
                    disabled={factActionsOff || !canAddFact}
                    onclick={startPageFact}><span data-memory-page-fact-add-open>{pageFactText.add}</span></Button
                >
            {/if}
            {#if contents?.adoption.adoptable}<p class="text-xs text-textcolor2">{factText.addHeld}</p>{/if}
            {#if structuredFacts.length >= STRUCTURED_MEMORY_LIMITS.factsPerChat}<p class="text-xs text-textcolor2">
                    {factText.limitReached(STRUCTURED_MEMORY_LIMITS.factsPerChat)}
                </p>{/if}
        {/if}
    </section>
{/snippet}

{#snippet pageKnowledge()}
    {#if hasNamingKnowledge}
        <details data-memory-page-knowledge bind:open={knowledgeOpen}>
            <summary class={["cursor-pointer", SECTION_HEADING]}>
                {text.knowledge} <span class="text-xs font-normal text-textcolor2">· {namingKnowledge.length}</span>
            </summary>
            <div class={["mt-2 flex flex-col max-w-2xl min-w-0 break-words", SECTION_CONTENT_GAP]}>
                <ul class={DIVIDED_LIST}>
                    {#each knowledgeAll ? namingKnowledge : namingKnowledge.slice(0, FACTS_AT_ONCE) as item}
                        <li class={["flex flex-col min-w-0 gap-0.5", DIVIDED_LIST_ROW]}>
                            <p class="whitespace-pre-wrap">{item.fact}</p>
                            <div class="flex flex-wrap items-center min-w-0 text-xs gap-x-2 text-textcolor2">
                                {#if item.stance === "believes"}
                                    <span class="flex items-center gap-1">
                                        <CircleQuestionMarkIcon size={12} class="shrink-0" aria-hidden="true" />
                                        {text.believes}
                                    </span>
                                {/if}
                                {#if item.secret}
                                    <span class="flex items-center gap-1">
                                        <LockIcon size={12} class="shrink-0" aria-hidden="true" />
                                        {text.secret}
                                    </span>
                                {/if}
                                <MemoryLinkButton
                                    quiet
                                    label={item.eventTitle}
                                    disabled={sending}
                                    onclick={() => open({ tab: "timeline", id: item.eventId })}
                                    data-memory-page-fact-event={item.eventId}
                                />
                            </div>
                        </li>
                    {/each}
                </ul>
                {#if namingKnowledge.length > FACTS_AT_ONCE}
                    <button
                        type="button"
                        class="self-start text-xs transition-colors text-textcolor2 hover:text-textcolor"
                        onclick={() => (knowledgeAll = !knowledgeAll)}
                        data-memory-page-knowledge-all
                    >
                        {knowledgeAll ? text.showFewer : text.showAll(namingKnowledge.length)}
                    </button>
                {/if}
            </div>
        </details>
    {/if}
{/snippet}

{#snippet pageRecords(pageId: string)}
    {#if namingFailure !== null}
        <section class={["flex min-w-0 flex-col", SECTION_CONTENT_GAP]} data-memory-page-part="records">
            <h3 class={SECTION_HEADING}>{text.records.title}</h3>
            <p role="alert" class="text-draculared" data-memory-page-events-failure>{namingFailure}</p>
        </section>
    {:else if !namingAnswered}
        <section class="flex min-w-0 flex-wrap items-baseline gap-x-2" data-memory-page-part="records">
            <h3 class={SECTION_HEADING}>{text.records.title}</h3>
            <p class="text-textcolor2">{panelText.loading}</p>
        </section>
    {:else}
        {@const counterpartCount = groupPageShifts(pageId, namingEvents, resolvePageMeta).length}
        {@const counts = [
            namingEvents.length > 0 && timelineText.eventCount(namingEvents.length),
            namingThreads.length > 0 && text.records.threads(namingThreads.length),
            counterpartCount > 0 && text.records.counterparts(counterpartCount),
        ].filter(Boolean)}
        <details data-memory-page-part="records" data-memory-page-records bind:open={recordsOpen}>
            <summary class={["cursor-pointer", SECTION_HEADING]}>
                {text.records.title}
                <span class="text-xs font-normal text-textcolor2">· {counts.join(" · ")}</span>
            </summary>
            <div class={["mt-2 flex min-w-0 flex-col", SECTION_STACK_GAP]}>
                <MemoryPageShifts
                    {pageId}
                    events={namingEvents}
                    resolveMeta={resolvePageMeta}
                    onSelectPage={select}
                    {open}
                    disabled={sending}
                />
                {#if namingThreads.length > 0}
                    <section
                        class={["flex flex-col max-w-2xl min-w-0 break-words", SECTION_CONTENT_GAP]}
                        data-memory-page-threads
                    >
                        <h3 class={SECTION_HEADING}>{text.threadsNaming}</h3>
                        <ul class={DIVIDED_LIST}>
                            {#each namingThreads as thread (thread.id)}
                                <li
                                    class={["flex flex-wrap items-center min-w-0 gap-2", DIVIDED_LIST_ROW]}
                                    class:text-textcolor2={memoryThreadEnded(thread.state)}
                                    data-memory-page-thread={thread.id}
                                >
                                    <span class="min-w-0">{thread.title}</span>
                                    <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2">
                                        {codeText(threadText.states, thread.state)}
                                    </span>
                                </li>
                            {/each}
                        </ul>
                    </section>
                {/if}
                {#if namingEvents.length > 0}
                    <section
                        class={["flex flex-col max-w-2xl min-w-0 break-words", SECTION_CONTENT_GAP]}
                        data-memory-page-events
                    >
                        <h3 class={SECTION_HEADING}>{text.eventsNaming}</h3>
                        {@render namingEventList(true)}
                    </section>
                {/if}
            </div>
        </details>
    {/if}
{/snippet}

{#snippet compactAction(section: MemorySection)}
    {#if canCompact(section)}
        <Button
            size="sm"
            styled="outlined"
            disabled={controlsOff || editor !== null || relEditor !== null}
            title={compactText.hint}
            onclick={() => previewCompact(section)}
        >
            <span data-memory-compact-preview
                >{compacting === section.heading ? compactText.running : compactText.action}</span
            >
        </Button>
    {/if}
{/snippet}

{#snippet compactComparison(section: MemorySection)}
    {#if compactPreview?.result.pageId === copy?.data.id && compactPreview?.result.heading === section.heading}
        {@const result = compactPreview.result}
        {@const changed = compactChanged(result, section)}
        <div class="flex flex-col gap-2 p-2 border rounded-md border-darkborderc" data-memory-compact-comparison>
            <div>
                <h4 class="font-semibold">{compactText.before} · {compactText.characters(section.body.length)}</h4>
                <p class="whitespace-pre-wrap" data-memory-compact-before>{section.body}</p>
            </div>
            {#if "body" in result}
                <div>
                    <h4 class="font-semibold">{compactText.after} · {compactText.characters(result.bodyChars)}</h4>
                    <p class="whitespace-pre-wrap" data-memory-compact-after>{result.body}</p>
                </div>
                {#if copy && memorySectionOverBudget(copy.data.type, result.body, section.heading)}
                    <p class="text-xs text-warning-500" data-memory-compact-still-over>
                        {compactText.stillOverBudget(memorySectionHealthBudget(copy.data.type, section.heading))}
                    </p>
                {/if}
            {:else}
                <p class="text-textcolor2">{compactText.notSmaller}</p>
            {/if}
            {#if changed}
                <p class="text-textcolor2" data-memory-compact-changed>{compactText.changed}</p>
            {/if}
            <div class="flex gap-2">
                {#if "body" in result}
                    <Button
                        size="sm"
                        disabled={controlsOff ||
                            editor !== null ||
                            relEditor !== null ||
                            changed ||
                            !canCompact(section)}
                        onclick={applyCompact}
                    >
                        <span data-memory-compact-apply>{compactText.apply}</span>
                    </Button>
                {/if}
                <Button size="sm" styled="outlined" disabled={sending} onclick={() => (compactPreview = null)}>
                    <span data-memory-compact-discard>{compactText.discard}</span>
                </Button>
            </div>
        </div>
    {/if}
{/snippet}

{#snippet entryLists(page: MemoryPage, manage: boolean)}
    {#each allowedEntrySlots(page.type) as slot (slot)}
        {#key `${page.id}:${slot}`}
            <MemoryEntryList
                pageId={page.id}
                {slot}
                entries={page.entries ?? []}
                pages={(contents?.pages ?? []).filter(({ id, type }) => id !== page.id && type !== "scene")}
                threads={contents?.threads ?? []}
                disabled={actionsOff || inTrash}
                manage={manage && !inTrash}
                divided={!manage}
                onlyUnsupported={only === "unsupported"}
                highlightEntryId={highlightedEntry?.pageId === page.id ? highlightedEntry.entryId : undefined}
                {draftLifetime}
                onEdit={(edit) => send(edit, page)}
                onSelectPage={(id) => (only === "unsupported" ? open({ tab: "pages", id }) : void select(id))}
                onOpenThread={(id) => open({ tab: "threads", id })}
            />
        {/key}
    {/each}
{/snippet}

{#snippet pageDetailHeader(page: MemoryPage)}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 class="min-w-0 text-xl font-semibold break-words">{page.title}</h2>
        <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2" data-memory-page-type>
            {codeText(text.types, page.type)}
        </span>
        {#if only !== "unsupported" && !inTrash}
            <div class="ml-auto">
                <SegmentedControl
                    bind:value={view}
                    options={[
                        { value: "read", label: text.views.read },
                        { value: "manage", label: text.views.manage },
                    ]}
                    margin={false}
                    size="sm"
                    label={text.view}
                />
            </div>
        {/if}
    </div>
    {#if readParts.length > 1}
        <nav class="mt-2 flex flex-wrap gap-1" aria-label={text.jumpToSection}>
            {#each readParts as part (part)}
                {@const count = readPartCounts[part]}
                <button
                    type="button"
                    class="px-2 py-1 text-xs transition-colors border rounded-md border-darkborderc text-textcolor2 hover:text-textcolor"
                    data-memory-page-jump={part}
                    onclick={() => jumpToReadPart(part)}
                >
                    {readPartLabels[part]}{#if count !== null}
                        · {count}{/if}
                </button>
            {/each}
        </nav>
    {/if}
{/snippet}

{#snippet pageOverview(page: MemoryPage)}
    {@const sections = readSections(page)}
    {@const emptyLabels = emptyFieldLabels(page)}
    <section class={["flex min-w-0 flex-col", SECTION_STACK_GAP]} data-memory-page-part="overview">
        {#if page.aliases.length > 0 || page.links.length > 0 || (only !== "unsupported" && page.type === "scene" && page.placePageId)}
            <div class="flex flex-col max-w-2xl min-w-0 gap-1 text-xs text-textcolor2">
                {#if page.aliases.length > 0}
                    <p class="break-words" data-memory-page-aliases>
                        {text.aliases}: {page.aliases.join(", ")}
                    </p>
                {/if}
                {#if only !== "unsupported" && page.type === "scene" && page.placePageId}
                    <div class="flex flex-wrap items-center gap-x-2">
                        <span>{text.scenePlacePage}</span>
                        <MemoryLinkButton
                            quiet
                            label={pageTitles.get(page.placePageId) ?? page.placePageId}
                            disabled={sending || !pageTitles.has(page.placePageId)}
                            onclick={() => select(page.placePageId!)}
                            data-memory-scene-place-link={page.placePageId}
                        />
                    </div>
                {/if}
                {@render pageLinks(page, true)}
            </div>
        {/if}
        {#each sections as section}
            {@const parts = bodyParts(section.body)}
            {@const wasLines = parts.filter(({ was }) => was).flatMap(({ text }) => text.split("\n")).length}
            {@const showWas = wasOpen.includes(section.heading)}
            <section
                class={[
                    "flex flex-col max-w-2xl min-w-0 break-words",
                    SECTION_CONTENT_GAP,
                    section.heading === CURRENT_STATE && "p-3 rounded-md bg-darkbutton/40",
                ]}
                data-memory-section={section.heading}
            >
                <div class="flex flex-wrap items-center gap-2">
                    <h3 class={SECTION_HEADING}>{codeText(text.headings, section.heading)}</h3>
                    {#each FLAGS as flag (flag)}
                        {#if section[flag]}
                            <span
                                class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2"
                                data-memory-flag={flag}
                            >
                                {text.flags[flag]}
                            </span>
                        {/if}
                    {/each}
                    {#if memorySectionOverBudget(page.type, section.body, section.heading)}
                        <span
                            class="px-1.5 text-xs rounded-sm bg-darkbutton text-warning-500"
                            data-memory-flag="overBudget"
                        >
                            {text.overBudgetSectionBadge(
                                section.body.length,
                                memorySectionHealthBudget(page.type, section.heading),
                            )}
                        </span>
                    {/if}
                    {#if section.locked}
                        <span class="px-1.5 text-xs rounded-sm bg-darkbutton text-textcolor2">{text.locked}</span>
                    {/if}
                </div>
                <div data-memory-section-body>
                    {#each showWas ? parts : parts.filter(({ was }) => !was) as part}
                        <p class={["whitespace-pre-wrap", PROSE_LINE_HEIGHT]} class:text-textcolor2={part.was}>
                            {part.text}
                        </p>
                    {/each}
                </div>
                {#if wasLines > 0}
                    <button
                        type="button"
                        class="flex items-center self-start gap-1 text-xs transition-colors text-textcolor2 hover:text-textcolor"
                        aria-expanded={showWas}
                        onclick={() => toggleWas(section.heading)}
                        data-memory-section-was
                    >
                        {#if showWas}
                            <ChevronDownIcon size={12} class="shrink-0" />
                        {:else}
                            <ChevronRightIcon size={12} class="shrink-0" />
                        {/if}
                        {text.wasLines(wasLines)}
                    </button>
                {/if}
            </section>
        {/each}
        {@render entryLists(page, false)}
        {#if sections.length === 0 && !readParts.includes("relationships") && !page.entries?.length && !(page.type === "scene" && page.placePageId)}
            <p class="text-textcolor2">{text.noSections}</p>
        {/if}
        {#if emptyLabels.length > 0}
            <div
                class="flex flex-wrap items-center gap-x-2 gap-y-1 max-w-2xl text-xs text-textcolor2"
                data-memory-page-empty-fields
            >
                <span>{text.emptyFields}: {emptyLabels.join(" · ")}</span>
                {#if only !== "unsupported" && !inTrash}
                    <button
                        type="button"
                        class="underline decoration-dotted underline-offset-2 hover:text-textcolor transition-colors"
                        onclick={() => (view = "manage")}
                        data-memory-page-empty-manage
                    >
                        {text.addInManage}
                    </button>
                {/if}
            </div>
        {/if}
    </section>
{/snippet}

{#snippet pageDetailBody(page: MemoryPage)}
    {#if page.type === "character" && usedSlots && effectiveView !== "read"}
        {@const manifestText = language.structuredMemory.manifest}
        {@const omitted = usedSlots.omitted}
        <details data-memory-page-slots>
            <summary class="cursor-pointer text-xs text-textcolor2">
                {text.slotsSummary(
                    usedSlots.included.length,
                    CHARACTER_SECTION_SLOTS.filter((slot) => omitted?.[slot] !== undefined).length,
                )}
            </summary>
            <div class="mt-1 flex flex-col gap-0.5 text-xs text-textcolor2">
                <span class="font-semibold">{manifestText.latestStoredSections}</span>
                <span data-memory-slots-included>
                    {manifestText.included}: {usedSlots.included.length > 0
                        ? usedSlots.included.map((slot) => text.headings[slot]).join(", ")
                        : manifestText.noneIncluded}
                </span>
                {#each CHARACTER_SECTION_SLOTS as slot}
                    {@const reason = usedSlots.omitted?.[slot]}
                    {#if reason !== undefined}
                        <span data-memory-slot-omitted={slot}
                            >{text.headings[slot]}: {manifestText.slotOmissions[reason]}</span
                        >
                    {/if}
                {/each}
            </div>
        </details>
    {/if}
    {#if effectiveView === "read"}
        <div class={["flex w-full flex-col min-w-0", SECTION_STACK_GAP]} bind:this={readStack} data-memory-page-read>
            {#each readParts as part (part)}
                {#if part === "overview"}
                    {@render pageOverview(page)}
                {:else if part === "relationships"}
                    {@render relationshipsRead(page.relationships ?? [])}
                {:else if part === "facts"}
                    <section class={["flex min-w-0 flex-col", SECTION_STACK_GAP]} data-memory-page-part="facts">
                        {@render pageFacts(page, true)}
                    </section>
                {:else}
                    {@render pageRecords(page.id)}
                {/if}
            {/each}
            {@render pageKnowledge()}
        </div>
    {:else}
        {#if page.type === "scene" && sceneBudget}
            <div class="text-sm text-textcolor2" data-memory-scene-budget>
                <p>{text.sceneTokens(sceneBudget.tokens, sceneBudget.limit)}</p>
                {#if sceneBudget.requiredTokens !== sceneBudget.tokens}
                    <p>{text.requiredTokens(sceneBudget.requiredTokens, sceneBudget.limit)}</p>
                {/if}
                {#if sceneBudget.requiredTokens > sceneBudget.limit}
                    <p class="text-draculared">{text.sceneOverCap}</p>
                {/if}
            </div>
        {:else if page.type === "scene" && sceneBudget === null}
            <p class="text-sm text-textcolor2">{text.sceneCountUnavailable}</p>
        {/if}
        {#if coverageFailure && (page.sections.some((section) => section.provenance.length > 0) || page.relationships?.some((rel) => rel.provenance.length > 0) || page.entries?.some((entry) => entry.provenance.length > 0))}
            <p role="alert" class="text-draculared">{coverageFailure}</p>
        {/if}
        {#if page.type !== "scene" && !inTrash}
            {@render renameControl(page)}
        {/if}
        {#if page.aliases.length > 0}
            <p class="break-words">{text.aliases}: {page.aliases.join(", ")}</p>
        {/if}
        {#if page.type !== "scene" && !inTrash}
            {@render aliasesControl(page)}
        {/if}
        {@render pageLinks(page, false)}
        {#if page.trashedAt !== undefined}
            <p class="text-textcolor2" data-memory-trashed>{toolText.trashed}</p>
            <div class="flex flex-wrap items-center gap-2" data-memory-page-tools>
                <Button size="sm" disabled={controlsOff} onclick={untrashPage}>
                    <span data-memory-untrash>{toolText.restore}</span>
                </Button>
                <Button size="sm" styled="outlined" disabled={controlsOff} onclick={purgePage}>
                    <span data-memory-purge>{toolText.purge}</span>
                </Button>
            </div>
        {:else}
            <div class="flex flex-wrap gap-3">
                {#if page.type !== "scene"}
                    <label class="flex flex-col gap-1">
                        <span class="text-textcolor2">{text.contextMode}</span>
                        <SelectInput
                            size="sm"
                            value={page.contextMode}
                            disabled={controlsOff}
                            onchange={(event) => setContextMode(event.currentTarget.value as MemoryContextMode)}
                            data-memory-page-mode
                        >
                            {#each MEMORY_CONTEXT_MODES as mode (mode)}
                                <OptionInput value={mode}>{text.contextModes[mode]}</OptionInput>
                            {/each}
                        </SelectInput>
                    </label>
                {:else}
                    <label class="flex flex-col gap-1">
                        <span class="text-textcolor2">{text.scenePlacePage}</span>
                        <SelectInput
                            size="sm"
                            value={page.placePageId ?? ""}
                            disabled={controlsOff}
                            onchange={(event) => setScenePlacePage(event.currentTarget.value)}
                            data-memory-scene-place-page
                        >
                            <OptionInput value="">{text.noScenePlace}</OptionInput>
                            {#each scenePlacePages as target (target.id)}
                                <OptionInput value={target.id}>{target.title}</OptionInput>
                            {/each}
                        </SelectInput>
                    </label>
                {/if}
                <label class="flex flex-col gap-1">
                    <span class="text-textcolor2">{text.grade}</span>
                    <SelectInput
                        size="sm"
                        value={page.grade ?? ""}
                        disabled={controlsOff}
                        onchange={(event) => setGrade(event.currentTarget.value)}
                        data-memory-page-grade
                    >
                        <OptionInput value="">{text.noGrade}</OptionInput>
                        {#each GRADES as grade (grade)}
                            <OptionInput value={grade}>{grade}</OptionInput>
                        {/each}
                    </SelectInput>
                </label>
            </div>
            {@render pageTools(page)}
        {/if}
        {#if only === "unsupported"}
            <Button size="sm" styled="outlined" disabled={actionsOff} onclick={keepAll}>
                <span data-memory-keep-all>{unsupportedText.keepAll}</span>
            </Button>
        {/if}
        {@const sections =
            only === "unsupported" ? page.sections.filter(({ unsupported }) => unsupported) : page.sections}
        {#if !inTrash && page.type !== "scene" && (isFreeHeadingPageType(page.type) ? page.sections.length < sectionsPerPage : missingProseSlots.length > 0)}
            {@render sectionAddControl()}
        {/if}
        {#if sections.length === 0}
            <p class="text-textcolor2">{text.noSections}</p>
        {:else}
            {#each sections as section}
                {@render sectionBlock(section)}
            {/each}
        {/if}
        {@render relationshipsManage(page)}
        {@render entryLists(page, true)}
        {#if page.type !== "scene"}{@render pageFacts(page, false)}{/if}
        <h3 class={SECTION_HEADING}>{text.history}</h3>
        {#if history.length === 0}
            <p class="text-textcolor2">{text.noHistory}</p>
        {:else}
            <ul
                class="flex flex-col min-w-0 border-t divide-y divide-darkborderc border-darkborderc"
                bind:this={historyList}
            >
                {#each history as entry}
                    {@render historyRow(entry)}
                {/each}
            </ul>
        {/if}
        {@render eventsNamingPage()}
    {/if}
{/snippet}

{#snippet listControls(includeForm = true)}
    {#if only !== "unsupported"}
        <div class="flex flex-wrap items-start min-w-0 gap-2">
            <form
                class="flex flex-col flex-1 min-w-0 gap-1"
                data-memory-page-filter
                onsubmit={submitSearch}
                oncompositionstart={() => (composing = true)}
                oncompositionend={() => (composing = false)}
            >
                <TextInput bind:value={query} placeholder={text.filter} size="sm" fullwidth />
                {#if trimmedQuery !== "" && !showingSearch}
                    <button
                        type="submit"
                        class="flex items-center self-start gap-1 text-xs underline transition-colors decoration-dotted underline-offset-4 text-textcolor2 enabled:hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={!queryFits || search.searching}
                        data-memory-search-text
                    >
                        {text.searchText}
                        <CornerDownLeftIcon size={12} class="shrink-0" aria-hidden="true" />
                    </button>
                {/if}
            </form>
            {#if canCreateNote && !newNoteOpen}
                <button
                    type="button"
                    class="flex items-center gap-1 px-2 py-1.5 text-xs transition-colors border rounded-md shrink-0 border-darkborderc text-textcolor2 enabled:hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={controlsOff}
                    onclick={startNewNote}
                    data-memory-new-note
                >
                    <PlusIcon size={16} aria-hidden="true" />
                    {toolText.newPage}
                </button>
            {/if}
            {#if contents && (overBudgetIds.size > 0 || overBudgetOnly)}
                <button
                    type="button"
                    class={"flex items-center gap-1 px-2 py-1.5 text-xs transition-colors border rounded-md shrink-0 border-darkborderc " +
                        (overBudgetOnly ? "bg-selected text-textcolor" : "text-warning-500 hover:text-textcolor")}
                    aria-pressed={overBudgetOnly}
                    onclick={() => {
                        overBudgetOnly = !overBudgetOnly;
                        if (overBudgetOnly) view = "manage";
                    }}
                    data-memory-page-over-budget-filter
                >
                    {text.overBudgetFilter(overBudgetIds.size)}
                </button>
            {/if}
            {#if contents && contents.pages.length > 0}
                <SelectInput
                    size="sm"
                    className="w-full min-w-0"
                    value={pageOrder}
                    aria-label={text.order}
                    onchange={(event) =>
                        memoryPagesOrderPreference.set(parseMemoryPageOrder(event.currentTarget.value))}
                    data-memory-page-order
                >
                    {#each MEMORY_PAGE_ORDERS as order (order)}
                        <OptionInput value={order}>{text.orders[order]}</OptionInput>
                    {/each}
                </SelectInput>
            {/if}
        </div>
        {#if includeForm}{@render newNoteForm()}{/if}
    {/if}
{/snippet}

{#snippet searchHits()}
    <div class="flex flex-col min-w-0 gap-2" data-memory-find-hits>
        {#if search.failure !== null}
            <p role="alert" class="text-draculared" data-memory-find-failure>{memoryReadFailureText(search.failure)}</p>
        {:else if search.result === null}
            <p class="text-textcolor2">{panelText.loading}</p>
        {:else}
            <ul class="flex flex-col min-w-0 gap-1">
                {#each search.result.hits.filter((hit) => hit.kind !== "thread") as hit}
                    <li class="min-w-0">
                        <button
                            type="button"
                            class="flex flex-col w-full min-w-0 gap-1 px-2 py-1 text-left transition-colors rounded-md break-words hover:bg-selected disabled:cursor-not-allowed"
                            disabled={sending}
                            onclick={() =>
                                hit.kind === "page"
                                    ? (async () => {
                                          await select(hit.id);
                                          if (selectedId === hit.id)
                                              highlightedEntry = hit.entryId
                                                  ? { pageId: hit.id, entryId: hit.entryId }
                                                  : null;
                                      })()
                                    : open({ tab: hit.kind === "fact" ? "facts" : "timeline", id: hit.id })}
                            data-memory-find-kind={hit.kind}
                            data-memory-find-id={hit.id}
                        >
                            <span class="font-semibold">{hit.kind === "fact" ? hit.fact : hit.title}</span>
                            {#if hit.kind === "fact"}<span class="text-xs text-textcolor2"
                                    >{language.structuredMemory.facts.visibilities[hit.visibility]}</span
                                >{/if}
                            {#if hit.kind === "page" && hit.heading !== null}
                                <span class="text-textcolor2">{codeText(text.headings, hit.heading)}</span>
                            {/if}
                            <span class="whitespace-pre-wrap">{hit.excerpt}</span>
                        </button>
                    </li>
                {:else}
                    <li class="text-textcolor2">{text.searchNone}</li>
                {/each}
            </ul>
            {#if search.result.more}
                <p class="text-textcolor2" data-memory-find-more>{text.findMore(MEMORY_FIND_HITS_MAX)}</p>
            {/if}
        {/if}
    </div>
{/snippet}

{#snippet importControls()}
    {#if canImport && only !== "unsupported"}
        <Button size="sm" styled="outlined" disabled={controlsOff} onclick={importPackage}>
            <span data-memory-import>{toolText.import}</span>
        </Button>
    {/if}
{/snippet}

<div class="flex flex-col flex-1 min-w-0 min-h-0 gap-2 text-sm" data-memory-pages data-read-only={readOnly}>
    {#if only === "unsupported"}
        <CheckInput
            check={preserve}
            disabled={sending}
            margin={false}
            name={unsupportedText.preserve}
            onChange={(value) => (preserve = value)}
        />
        <p class="text-xs text-textcolor2">{unsupportedText.preserveDescription}</p>
    {/if}
    {#if importReport}
        <div class="flex flex-col min-w-0 gap-1 break-words" data-memory-import-report>
            <p>{importReport.imported ? toolText.importDone(importReport.imported) : toolText.importNothing}</p>
            {#if importReport.refusals.length > 0}
                <p class="text-textcolor2">{toolText.importRefusals}</p>
                <ul class="flex flex-col min-w-0 pl-4 list-disc">
                    {#each importReport.refusals as refusal}
                        <li data-memory-import-refusal={refusal.file}>
                            {refusal.file}: {codeText(toolText.importReasons, refusal.reason)}{refusal.detail
                                ? ` (${refusal.detail})`
                                : ""}
                        </li>
                    {/each}
                </ul>
            {/if}
        </div>
    {/if}
    {#if failure !== null}
        <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
    {:else if !contents}
        <p class="text-textcolor2">{panelText.loading}</p>
    {:else if only === "unsupported" && listedPages.length === 0}
        <p class="text-textcolor2" data-memory-unsupported-resolved>{unsupportedText.resolved}</p>
    {:else if contents.pages.length === 0 && contents.trash.length === 0}
        {@render listControls()}
        {#if showingSearch}
            {@render searchHits()}
        {:else}
            <p class="text-textcolor2">{text.empty}</p>
            <p class="text-textcolor2" data-memory-new-page-hint>
                {contents.adoption.adoptable > 0 ? toolText.newPageHeld : toolText.newPageHint}
            </p>
            {@render importControls()}
        {/if}
    {:else}
        <MemoryTwoPane
            bind:pane
            resetKey={selectedId}
            backLabel={text.back}
            detailAttributes={{ "data-memory-page-detail": true }}
        >
            {#snippet listHeader()}
                {@render listControls(false)}
            {/snippet}
            {#snippet list()}
                {#if only !== "unsupported"}{@render newNoteForm()}{/if}
                {#if showingSearch}
                    {@render searchHits()}
                {:else}
                    {#if usedCount > 0}
                        <p class="flex items-center gap-2 px-2 text-xs text-textcolor2" data-memory-used-legend>
                            <span class="rounded-full size-1.5 shrink-0 bg-secondary-500"></span>
                            {text.usedLegend(usedCount)}
                        </p>
                    {/if}
                    <ul class="flex flex-col min-w-0 gap-0.5">
                        {#if normalizedQuery !== "" && listedPages.length === 0}
                            <li class="px-2 text-textcolor2" data-memory-page-filter-none>{text.filterNone}</li>
                        {:else if overBudgetOnly && listedPages.length === 0}
                            <li class="px-2 text-textcolor2" data-memory-over-budget-resolved>
                                {text.overBudgetResolved}
                            </li>
                        {/if}
                        {#each tree.groups as { type, rows, open, firstRowIndex } (type)}
                            {@const visibleRows = open ? rows.slice(0, Math.max(0, rowLimit - firstRowIndex)) : []}
                            <li class="mt-2 text-xs text-textcolor2" data-memory-page-group={type}>
                                {#if type === "scene" || only === "unsupported"}
                                    <span class="px-2">{codeText(text.types, type)}</span>
                                {:else}
                                    <button
                                        type="button"
                                        class="flex items-center w-full min-w-0 gap-1 px-2 py-1 text-left transition-colors rounded-md hover:bg-selected hover:text-textcolor"
                                        aria-expanded={open}
                                        data-memory-page-group-toggle={type}
                                        onclick={() => togglePageGroup(type)}
                                    >
                                        {#if open}
                                            <ChevronDownIcon size={12} class="shrink-0" aria-hidden="true" />
                                        {:else}
                                            <ChevronRightIcon size={12} class="shrink-0" aria-hidden="true" />
                                        {/if}
                                        <span class="min-w-0 break-words">{codeText(text.types, type)}</span>
                                        <span class="ml-auto shrink-0 tabular-nums">{rows.length}</span>
                                    </button>
                                {/if}
                            </li>
                            {#each visibleRows as row (row.id)}
                                <li class="min-w-0">
                                    <button
                                        type="button"
                                        class={"flex items-center w-full min-w-0 px-2 py-1 text-left transition-colors rounded-md gap-x-2 hover:bg-selected disabled:cursor-not-allowed" +
                                            (row.id === selectedId ? " bg-selected" : "")}
                                        aria-current={row.id === selectedId}
                                        disabled={sending}
                                        onclick={() => select(row.id)}
                                        data-memory-page={row.id}
                                    >
                                        {#if usedPages.has(row.id)}
                                            <span
                                                class="rounded-full size-1.5 shrink-0 bg-secondary-500"
                                                role="img"
                                                aria-label={panelText.usedInLastSend}
                                                title={panelText.usedInLastSend}
                                                data-memory-used
                                            ></span>
                                        {:else if usedCount > 0}
                                            <span class="size-1.5 shrink-0"></span>
                                        {/if}
                                        <span class="min-w-0 break-words">{row.title}</span>
                                        {#if only !== "unsupported" && overBudgetIds.has(row.id)}
                                            <span
                                                class="ml-auto shrink-0 px-1.5 text-xs rounded-sm bg-darkbutton text-warning-500"
                                                data-memory-page-over-budget
                                            >
                                                {text.overBudgetBadge}
                                            </span>
                                        {/if}
                                    </button>
                                </li>
                            {/each}
                        {/each}
                        {#if remainingRows > 0}
                            <li>
                                <button
                                    type="button"
                                    class="px-2 py-1 my-1 transition-colors border rounded-md border-darkborderc text-textcolor2 hover:text-textcolor"
                                    onclick={() => (shownRows = rowLimit + ROWS_AT_ONCE)}
                                >
                                    {panelText.showMore(remainingRows)}
                                </button>
                            </li>
                        {/if}
                        {#if only !== "unsupported" && contents.trash.length > 0}
                            <li class="px-2 mt-2" data-memory-trash-group>
                                <p class="text-xs text-textcolor2">
                                    {toolText.trash} ·
                                    <span data-memory-trash-count>{toolText.trashCount(contents.trash.length)}</span>
                                    {#if contents.trashBytes !== undefined}
                                        · <span data-memory-trash-size>{formatBytes(contents.trashBytes)}</span>
                                    {/if}
                                </p>
                                <div class="flex flex-wrap gap-1 my-1">
                                    <Button
                                        size="sm"
                                        styled="outlined"
                                        disabled={controlsOff}
                                        onclick={() => pruneTrash("all")}
                                    >
                                        <span data-memory-trash-empty>{toolText.trashEmpty}</span>
                                    </Button>
                                    <Button
                                        size="sm"
                                        styled="outlined"
                                        disabled={controlsOff}
                                        onclick={() => pruneTrash("olderThan")}
                                    >
                                        <span data-memory-trash-prune>{toolText.trashPrune}</span>
                                    </Button>
                                </div>
                            </li>
                            {#each contents.trash as row (row.id)}
                                <li class="min-w-0">
                                    <button
                                        type="button"
                                        class={"flex flex-wrap items-center w-full min-w-0 px-2 py-1 text-left transition-colors rounded-md gap-x-2 text-textcolor2 hover:bg-selected disabled:cursor-not-allowed" +
                                            (row.id === selectedId ? " bg-selected" : "")}
                                        aria-current={row.id === selectedId}
                                        disabled={sending}
                                        onclick={() => select(row.id)}
                                        data-memory-trash-page={row.id}
                                    >
                                        <span class="min-w-0 break-words">{row.title}</span>
                                    </button>
                                </li>
                            {/each}
                        {/if}
                    </ul>
                {/if}
            {/snippet}
            {#snippet header()}
                {#if selectedId !== null && copy}{@render pageDetailHeader(copy.data)}{/if}
            {/snippet}
            {#snippet body()}
                {#if recordFailure !== null}
                    <p role="alert" class="text-draculared" data-memory-page-failure>{recordFailure}</p>
                {/if}
                {#if selectedId === null}
                    <p class="text-textcolor2">{text.select}</p>
                {:else if copy}
                    {@render pageDetailBody(copy.data)}
                {:else if recordFailure === null}
                    <p class="text-textcolor2">{panelText.loading}</p>
                {/if}
            {/snippet}
        </MemoryTwoPane>
    {/if}
</div>
