<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon, Trash2Icon, XIcon } from "@lucide/svelte";
    import { getAbortSignal, onDestroy, tick, untrack } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import { useEditorDraft, useEditorDraftScope } from "src/ts/gui/editorDrafts.svelte";
    import { chatOwnerToken } from "src/ts/storage/chatStore.svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError, alertToast } from "src/ts/alert";
    import {
        CHAT_MEMORY_WRITE_DEADLINE_MS,
        editStructuredMemory,
        memoryChapterLayout,
        memoryChapterOutOfDate,
        memoryEventView,
        memoryItemsUsed,
        memoryPanelGreeting,
        memoryMessageHasher,
        memoryMessageIndexes,
        memoryTextSearch,
        memoryTimelineRows,
        readStructuredMemoryChapters,
        readStructuredMemoryContents,
        readStructuredMemoryCoverageWindow,
        readStructuredMemoryRecord,
        readStructuredMemoryStoryByIds,
        reconcileMemoryCoverage,
        removeStructuredMemoryChapters,
        removeStructuredMemoryEvents,
        type MemoryPanelTabProps,
        type MemoryRunEventView,
        type MemoryTimelineRow,
        type StructuredMemoryCoverage,
    } from "src/ts/process/structuredMemory.svelte";
    import { characterList } from "src/ts/storage/characterStore.svelte";
    import { settledEffectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { chatMemorySettings } from "src/ts/storage/chatMemory.svelte";
    import { chatEntry, findChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { chatHypaV3Preset, chatMemoryEnabled } from "../../../../shared/chatMemory.ts";
    import {
        ADOPTED_WRITER_RUN,
        formatStoryDate,
        MEMORY_FIND_HITS_MAX,
        MEMORY_FIND_QUERY_CHARS,
        MEMORY_REMOVE_EVENTS_MAX,
        memoryAnchorState,
        memoryRerecordTarget,
        normalizeStructuredMemorySettings,
        storedMemoryGreeting,
        STRUCTURED_MEMORY_LIMITS,
        type MemoryChapter,
        type StructuredMemoryChaptersAnswer,
        type StructuredMemoryCoverageEvent,
        type StructuredMemoryEdit,
        type StructuredMemoryStoryEvent,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryEventFacts from "./MemoryEventFacts.svelte";
    import GreetingCitation from "./GreetingCitation.svelte";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { pressMemoryChapters, pressMemoryRecord } from "./memoryRecordPress";
    import { codeText, memoryReadFailureText, memoryReasonText, storyTimeText } from "./memoryText";

    /**
     * Timeline opens in Read and holds the view choice while mounted. Coverage supplies titles and
     * status at one revision. Held messages reconcile those facts and place them in chat order through
     * memoryTimelineRows. Both views read chapters with coverage. Read omits retracted events and reads
     * their stories by id. Missing stories leave titles readable. A failed chapter read leaves loose date groups.
     * A chapter stands at its first listed member still in Read and shows its members in current chat
     * order. Loose events inside its span follow the chapter (the latest anchor for overlapping spans).
     * Each remaining run groups by date and the preset's group size separately. Chapters and groups
     * appear newest first, 30 at a time, with the newest open by default. Presses follow chapter ids or
     * loose event ids. A chapter is a bordered card whose heading toggles its synopsis: closed, the
     * heading itself carries a two-line preview; open, the whole synopsis shows with a second toggle
     * for the member events, closed until pressed or revealed, and the chapter's actions. The
     * out-of-date label sits in the heading so a closed chapter shows it. Only matching coverage,
     * story and chapter revisions can label a chapter out of date. Each chapter action rereads
     * chapters on settlement. Only the latest read can install, including after a removal or remake.
     *
     * A reader's font may render no visible weight difference, so a title never differs from the text
     * under it by weight alone: Read sets chapter and event titles a size above their text, and a
     * heading's counts and ages are smaller and muted.
     *
     * Read can search memory text even with no events. Submitting replaces the groups with page, fact
     * and event hits until the trimmed draft changes or Read closes. Page and fact hits open Pages and
     * Facts respectively. An event hit clears the search and reveals its row. A pending reveal waits
     * for the groups to be visible to scroll.
     *
     * Read shows summaries and important stars. An open event shows its story and links to pages and
     * sources. Manage lists every event newest first, unplaced rows last, with badges, facts, edits
     * and repairs, plus retained chapters with no live members. Both views share the open record and
     * its page and thread titles. A check notice
     * counts stale or marked events once each and reveals the first in Manage without opening it.
     *
     * A jump opens its event in the current view, switching to Manage for a retracted event or an
     * explicit Manage link. In Read the reveal waits for both the story and chapter reads to settle,
     * then pages to the containing chapter or group, expands it (a chapter and its events) and
     * scrolls to the open event.
     * Manage can reveal its row as soon as coverage places it. A jump reads older windows until its row appears.
     * Only an accepted, successful answer can establish that the event is gone. All record text stays plain.
     *
     * Repairs name the coverage revision and reread whether accepted or refused: a record answer alone
     * cannot replace a status derived from held messages. Keep sends the held anchor state; an unsaved
     * local edit can therefore be refused `changed`. Retract asks first because no control reverses it.
     * A confirmed retract, release or removal is dropped once the tab is gone, the chat changed or the
     * panel turned read-only.
     * Re-record marks before pressing through `memoryRerecordTarget`; an existing mark goes straight to
     * the press, so a failed press remains retryable.
     * Edits and repairs refresh coverage, chapters and the open record, with fresh stories when Read is open.
     * Text edits and mark releases name that record's revision, because a paging or story reread can leave
     * coverage newer than the text shown. A draft keeps its base title and summary: a read that changes
     * either closes it with `changed`, and selecting another event or closing the event preserves it. Text
     * edits share the repair's send guard; greeting choices hold their own request guard and use the same
     * revisioned repair route.
     */

    let { chatRef, transcriptComplete, readOnly, refresh, focus, open, jump, rebuild }: MemoryPanelTabProps = $props();

    /** The rows a list renders at once; a long chat stays cheap behind "show more". */
    const ROWS_AT_ONCE = 200;
    const GROUPS_AT_ONCE = 30;
    const { eventTitleChars, eventSummaryChars } = STRUCTURED_MEMORY_LIMITS;

    const text = language.structuredMemory.timeline;
    const logText = language.structuredMemory.log;
    const pagesText = language.structuredMemory.pages;
    const panelText = language.structuredMemory.panel;
    const repairText = text.repairs;

    /** The route's answer, whose `revision` the next repair names. */
    let facts = $state.raw<StructuredMemoryCoverage | null>(null);
    let failure = $state<string | null>(null);
    let coverageNext = $state<number | null>(null);
    let coverageRevision = $state<string>();
    let coverageController: AbortController | undefined;
    let loadingCoverage = $state(false);
    type CoverageOutcome = "ok" | "failed" | "ignored";
    let coverageRead = $state.raw<Promise<CoverageOutcome>>();
    let view = $state<"read" | "manage">("read");
    let query = $state("");
    let composing = false;
    const trimmedQuery = $derived(query.trim());
    const search = memoryTextSearch({ chat: () => chatRef, refresh: () => refresh, draft: () => trimmedQuery });
    const canSearch = $derived(
        trimmedQuery.length > 0 &&
            trimmedQuery.length <= MEMORY_FIND_QUERY_CHARS &&
            !search.searching &&
            !search.showing,
    );
    let stories = $state.raw<ReadonlyMap<string, StructuredMemoryStoryEvent>>(new Map());
    let storyFailure = $state<string | null>(null);
    let storyRevision = $state<string | null>(null);
    let storyController: AbortController | undefined;
    let requestedStories = new Set<string>();
    /** Set once a `changed` story answer has reread coverage, so a second one in a row shows its failure. */
    let storyRetried = false;
    let readingStory = $state(false);
    let chapterAnswer = $state.raw<StructuredMemoryChaptersAnswer | null>(null);
    let chapterFailure = $state<string | null>(null);
    let chaptersController: AbortController | undefined;
    let readingChapters = $state(false);
    let chapterAction = $state(false);
    /** Numbers each chapter action; `settledAction` is the latest whose mutation has finished. */
    let actionNumber = 0;
    let settledAction = 0;
    let mounted = true;
    onDestroy(() => {
        mounted = false;
        coverageController?.abort();
        storyController?.abort();
        titlesController?.abort();
        chaptersController?.abort();
        eventController?.abort();
    });
    /** One edit or repair at a time: while one is out the buttons are off. */
    let sending = $state(false);

    let shown = $state(ROWS_AT_ONCE);
    let elementsShown = $state(GROUPS_AT_ONCE);
    let retractedChaptersShown = $state(GROUPS_AT_ONCE);
    const groupPresses = new SvelteMap<string, boolean>();
    const chapterPresses = new SvelteMap<string, boolean>();
    /** Chapters whose member events are listed; the synopsis alone is the default reading. */
    const chapterEventPresses = new SvelteMap<string, boolean>();
    /** The expanded event, one at a time, and its record once read. */
    let openId = $state<string | null>(null);
    let openEvent = $state.raw<MemoryRunEventView | null>(null);
    /** The revision that record was read at, which a text edit names: coverage can be newer than the text shown. */
    let openRevision: string | undefined;
    let openCorrected = $state(false);
    let openRetracted = $state(false);
    let openFailure = $state<string | null>(null);
    let eventController: AbortController | undefined;
    /** The stored text the draft opened on, kept apart from its editable values. */
    let editor = $state.raw<{ id: string; title: string; summary: string } | null>(null);
    let draftTitle = $state("");
    let draftSummary = $state("");
    const draftScope = useEditorDraftScope();
    const draftLifetime = untrack(() => ({ ...chatRef, owner: chatOwnerToken(chatRef.chaId) }));
    const eventDraft = useEditorDraft(() =>
        editor
            ? {
                  identity: { owner: "memory-timeline", lifetime: draftLifetime, field: editor.id },
                  label: editor.title || panelText.timeline,
                  base: {
                      eventId: editor.id,
                      baseTitle: editor.title,
                      baseSummary: editor.summary,
                      draftTitle: editor.title,
                      draftSummary: editor.summary,
                  },
                  value: {
                      eventId: editor.id,
                      baseTitle: editor.title,
                      baseSummary: editor.summary,
                      draftTitle,
                      draftSummary,
                  },
              }
            : null,
    );
    /** Page and thread titles by id; null until read, and a failed read leaves the ids. */
    let pageTitles = $state.raw<ReadonlyMap<string, string> | null>(null);
    let threadTitles = $state.raw<ReadonlyMap<string, string> | null>(null);
    /** The `refresh` the titles were last read at. */
    let titlesRead: number | null = null;
    let titlesController: AbortController | undefined;
    let timeline = $state<HTMLElement>();

    const heldChat = $derived(findChat(chatRef));
    const messages = $derived(transcriptComplete ? (heldChat?.message ?? []) : []);
    const owner = $derived(characterList().find((entry) => entry?.chaId === chatRef.chaId));
    // The greeting of the card the chat uses (a pinned chat's snapshot): the head's would mark its citations changed.
    const greeting = $derived(memoryPanelGreeting(settledEffectiveCharacter(chatRef), heldChat));
    const memoryOn = $derived(chatMemoryEnabled(chatEntry(chatRef), owner, chatMemorySettings()));
    const chapterControlsOff = $derived(readOnly || chapterAction);
    const greetingAvailable = $derived(greeting?.source != null);
    const hashOf = memoryMessageHasher();
    // Only a complete transcript can establish missing or changed citations.
    const reconciled = $derived(
        transcriptComplete && facts && heldChat
            ? reconcileMemoryCoverage(facts, messages, hashOf, greeting?.source ?? null)
            : facts,
    );
    // A nonblank reply can grow without changing its contribution to turn age.
    function turnEligibility(message: (typeof messages)[number]) {
        const { chatId, role, disabled } = message;
        const hasText = $derived(role === "char" && message.data.trim() !== "");
        return {
            chatId,
            role,
            disabled,
            get hasText() {
                return hasText;
            },
        };
    }
    const turnMessages = $derived(messages.map(turnEligibility));
    const rows = $derived(reconciled ? memoryTimelineRows(reconciled.events, turnMessages) : []);
    const manageRows = $derived(
        [...rows].sort((a, b) => {
            if (a.position === b.position) return 0;
            if (a.position === Infinity) return 1;
            if (b.position === Infinity) return -1;
            return b.position - a.position;
        }),
    );
    const toCheck = $derived(manageRows.filter(({ event }) => event.status === "stale" || event.rerecord));
    const retractedEvents = $derived(rows.flatMap(({ event }) => (event.status === "retracted" ? [event] : [])));
    /**
     * Whether something `event` cites is still in the chat, so removing it hands that back to the writer:
     * a held message, or the greeting while the chat has one. An incomplete transcript rules nothing out.
     */
    const citesHeld = (event: StructuredMemoryCoverageEvent) =>
        !transcriptComplete ||
        !heldChat ||
        event.messageIds.some((id) => messageIndexes.has(id)) ||
        (greetingAvailable && storedMemoryGreeting(event.greeting) !== null);
    const orphanedRetracted = $derived(retractedEvents.filter((event) => !citesHeld(event)));
    const eventsPerGroup = $derived(
        normalizeStructuredMemorySettings(
            chatHypaV3Preset(settings.hypaV3Presets.items, settings.hypaV3Presets.selectedId, chatEntry(chatRef))
                ?.settings.structured,
        ).eventsPerGroup,
    );
    const elements = $derived.by(() => {
        const events = rows
            .filter(({ event }) => event.status !== "retracted")
            .map((row) => {
                const id = row.event.id;
                const story = stories.get(id);
                return { ...row, id, story, date: story?.storyTime?.date };
            });
        return memoryChapterLayout(events, chapterAnswer?.chapters ?? [], eventsPerGroup).reverse();
    });
    const coveredEventIds = $derived(new Set(rows.map(({ event }) => event.id)));
    const retractedChapters = $derived.by(() => {
        if (!facts || coverageRevision !== facts.revision || chapterAnswer?.revision !== facts.revision) return [];
        const statuses = new Map(facts.events.map(({ id, status }) => [id, status]));
        return chapterAnswer.chapters
            .filter(
                ({ events }) =>
                    events.some(({ id }) => statuses.get(id) === "retracted") &&
                    events.every(({ id }) => {
                        const status = statuses.get(id);
                        // A missing member can still be live on an older coverage page.
                        return status === "retracted" || (status === undefined && coverageNext === null);
                    }),
            )
            .toReversed();
    });
    const revisionsMatch = $derived(
        storyRevision !== null && storyRevision === facts?.revision && storyRevision === chapterAnswer?.revision,
    );
    const usedEvents = $derived(memoryItemsUsed(messages, "event"));
    const messageIndexes = $derived(memoryMessageIndexes(messages));
    const controlsOff = $derived(readOnly || sending);
    const titleLength = $derived(draftTitle.trim().length);
    const draftFits = $derived(
        titleLength > 0 &&
            titleLength <= eventTitleChars &&
            draftSummary.trim() !== "" &&
            draftSummary.length <= eventSummaryChars,
    );

    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    function submitSearch(event: SubmitEvent) {
        event.preventDefault();
        if (canSearch && !composing) void search.search(trimmedQuery);
    }

    function clearSearch() {
        query = "";
        search.clear();
    }

    $effect(() => {
        if (view === "manage") {
            clearSearch();
            composing = false;
        }
    });

    type ReadElement = (typeof elements)[number];

    function elementOpen(element: ReadElement, newest: boolean) {
        if (element.kind === "chapter") return chapterPresses.get(element.chapter.id) ?? newest;
        if (element.events.some(({ id }) => groupPresses.get(id) === true)) return true;
        return newest && !element.events.some(({ id }) => groupPresses.get(id) === false);
    }

    /** `events` also lists an opened chapter's events, for a reveal that targets one of them. */
    function pressElement(element: ReadElement, expanded: boolean, events = false) {
        if (element.kind === "chapter") {
            chapterPresses.set(element.chapter.id, expanded);
            if (expanded && events) chapterEventPresses.set(element.chapter.id, true);
        } else {
            for (const { id } of element.events) groupPresses.set(id, expanded);
        }
    }

    function turnRange(element: ReadElement) {
        const ages = element.events.map(({ turnsAgo }) => turnsAgo).filter((age) => age !== null);
        if (!ages.length) return "";
        const min = Math.min(...ages);
        const max = Math.max(...ages);
        return min === max ? text.turnsAgo(min) : text.turnsAgoRange(min, max);
    }

    function chapterDates(events: ReadElement["events"]) {
        const first = events.find(({ date }) => date)?.date;
        const last = events.findLast(({ date }) => date)?.date;
        if (!first || !last) return "";
        const start = formatStoryDate(first);
        const end = formatStoryDate(last);
        return start === end ? start : text.chapters.dates(start, end);
    }

    /** A later page is valid only for the revision that produced its cursor. */
    async function readCoverage(cursor: number, revision?: string): Promise<CoverageOutcome> {
        if (!mounted) return "ignored";
        const ref = chatRef;
        const controller = new AbortController();
        coverageController?.abort();
        coverageController = controller;
        loadingCoverage = true;
        const result = await readStructuredMemoryCoverageWindow(ref, {
            cursor,
            revision,
            limit: ROWS_AT_ONCE,
            direction: "desc",
            eventsOnly: true,
            deadlineMs: CHAT_MEMORY_WRITE_DEADLINE_MS,
            signal: controller.signal,
        });
        if (!mounted || controller.signal.aborted || !sameChat(ref)) return "ignored";
        if (result.outcome === "refused" && result.reason === "changed" && revision !== undefined) {
            void readChapters();
            resetCoverage();
            return readCoverage(0);
        }
        loadingCoverage = false;
        if (result.outcome !== "ok") {
            failure = memoryReadFailureText(result);
            return "failed";
        }
        const { next, events, revision: currentRevision } = result.value;
        coverageNext = next;
        coverageRevision = currentRevision;
        facts = {
            revision: currentRevision,
            // The chapter layout breaks ties in storage order.
            events: [...events].reverse().concat(cursor === 0 ? [] : (facts?.events ?? [])),
            runs: [],
        };
        failure = null;
        if (view === "read") void readStory();
        return "ok";
    }

    function resetCoverage() {
        coverageNext = null;
        coverageRevision = undefined;
        storyController?.abort();
        storyController = undefined;
        requestedStories = new Set();
        stories = new Map();
        storyRevision = null;
        storyFailure = null;
        readingStory = false;
    }

    async function read(storyRetry = false) {
        storyRetried = storyRetry;
        resetCoverage();
        coverageRead = readCoverage(0);
        await Promise.all([coverageRead, readChapters()]);
    }

    function readOlder() {
        if (!loadingCoverage && coverageNext !== null && coverageRevision !== undefined) {
            coverageRead = readCoverage(coverageNext, coverageRevision);
        }
        return coverageRead;
    }

    async function showMore(remaining: number) {
        const mode = view;
        const ref = chatRef;
        if (remaining <= 0 && (await readOlder()) !== "ok") return;
        if (!mounted || !sameChat(ref) || view !== mode) return;
        if (mode === "read") elementsShown += GROUPS_AT_ONCE;
        else {
            shown += ROWS_AT_ONCE;
            retractedChaptersShown += GROUPS_AT_ONCE;
        }
    }

    async function readTitles() {
        const ref = chatRef;
        if (!mounted) return;
        titlesController?.abort();
        const controller = new AbortController();
        titlesController = controller;
        const result = await readStructuredMemoryContents(ref, controller.signal);
        if (!controller.signal.aborted && result.outcome === "ok" && sameChat(ref)) {
            pageTitles = new Map(result.value.pages.map(({ id, title }) => [id, title]));
            threadTitles = new Map(result.value.threads.map(({ id, title }) => [id, title]));
        }
    }

    /**
     * Request the summaries that have entered the window since the last successful story read. A revision that
     * moved after the coverage read is refused `changed`, which reads coverage and then the stories again, once.
     */
    async function readStory() {
        if (coverageRevision === undefined || !facts || storyController) return;
        const ref = chatRef;
        const revision = coverageRevision;
        const ids = facts.events.map(({ id }) => id).filter((id) => !requestedStories.has(id));
        if (ids.length === 0) {
            storyRevision = revision;
            return;
        }
        const controller = new AbortController();
        storyController = controller;
        storyRevision = null;
        readingStory = true;
        const result = await readStructuredMemoryStoryByIds(ref, ids, { revision, signal: controller.signal });
        if (!mounted || controller.signal.aborted || !sameChat(ref)) return;
        storyController = undefined;
        readingStory = false;
        if (result.outcome === "ok") {
            for (const id of ids) requestedStories.add(id);
            stories = new Map([...stories, ...result.value.events.map((event) => [event.id, event] as const)]);
            storyRevision = result.value.revision;
            storyFailure = null;
            storyRetried = false;
            if (view === "read" && facts?.events.some(({ id }) => !requestedStories.has(id))) void readStory();
        } else if (result.outcome === "refused" && result.reason === "changed" && !storyRetried) {
            void read(true);
        } else {
            storyRevision = null;
            storyFailure = memoryReadFailureText(result);
        }
    }

    async function readChapters() {
        const ref = chatRef;
        if (!mounted) return;
        chaptersController?.abort();
        const controller = new AbortController();
        chaptersController = controller;
        readingChapters = true;
        const result = await readStructuredMemoryChapters(ref, controller.signal);
        if (controller.signal.aborted || !sameChat(ref)) return;
        readingChapters = false;
        // The newest read releases a finished action's lock, also when it supersedes the action's own reread.
        if (chapterAction && settledAction === actionNumber) chapterAction = false;
        chapterAnswer = result.outcome === "ok" ? result.value : null;
        chapterFailure = result.outcome === "ok" ? null : text.chapters.readFailed(memoryReadFailureText(result));
    }

    async function runChapterAction(press: (ref: ChatRef, beforeSend: () => boolean) => Promise<void>) {
        if (chapterControlsOff) return;
        const ref = chatRef;
        const mine = ++actionNumber;
        chapterAction = true;
        try {
            await press(ref, () => {
                if (!mounted || !sameChat(ref) || readOnly) return false;
                chaptersController?.abort();
                return true;
            });
        } finally {
            settledAction = mine;
            if (mounted && sameChat(ref)) await readChapters();
            if (actionNumber === mine) chapterAction = false;
        }
    }

    function makeChapters(remake?: string) {
        // Both a batch and a remake go through record admission, which refuses a chat with memory off.
        if (!owner || !memoryOn) return;
        return runChapterAction((ref, beforeSend) => pressMemoryChapters(ref, remake, () => memoryOn && beforeSend()));
    }

    function removeChapter({ id, title }: MemoryChapter) {
        return runChapterAction(async (ref, beforeSend) => {
            if (!(await alertConfirm(text.chapters.removeConfirm(title))) || !beforeSend()) return;
            const result = await removeStructuredMemoryChapters(ref, [id]);
            if (result.outcome !== "ok") alertError(memoryReadFailureText(result));
        });
    }

    async function readOpen(id: string, noticed = false) {
        if (titlesRead !== refresh) {
            titlesRead = refresh;
            void readTitles();
        }
        const ref = chatRef;
        if (!mounted) return;
        eventController?.abort();
        const controller = new AbortController();
        eventController = controller;
        const result = await readStructuredMemoryRecord(ref, "events", id, { signal: controller.signal });
        if (!mounted || controller.signal.aborted || !sameChat(ref) || openId !== id) {
            return;
        }
        if (result.outcome === "ok") {
            const event = result.value.data;
            const view = memoryEventView(event);
            openEvent = view;
            openRevision = result.value.revision;
            openCorrected = event.userCorrected === true;
            openRetracted = event.status === "retracted";
            openFailure = null;
            // The editor's base is the view (a missing or non-string text reads as ""), so compare like with like.
            if (editor && (editor.title !== view.title || editor.summary !== view.summary || openRetracted)) {
                eventDraft.preserve(true);
                editor = null;
                if (!noticed) {
                    alertError(memoryReadFailureText({ outcome: "refused", reason: "changed" }));
                }
            }
        } else {
            eventDraft.preserve(true);
            editor = null;
            openEvent = null;
            openCorrected = false;
            openRetracted = false;
            openFailure = memoryReadFailureText(result);
        }
    }

    $effect(() => {
        refresh;
        chatRef.chaId;
        chatRef.chatId;
        untrack(() => {
            void read();
            if (openId !== null) {
                void readOpen(openId);
            }
        });
    });

    $effect(() => {
        const mode = view;
        untrack(() => {
            if (mode === "read") {
                void readStory();
            } else {
                storyController?.abort();
                storyController = undefined;
                readingStory = false;
            }
        });
    });

    async function openRow(id: string, guard = true) {
        const ref = chatRef;
        const previous = openId;
        if (guard && draftScope.dirty() && !(await draftScope.leave())) return;
        if (!mounted || !sameChat(ref) || openId !== previous) return;
        eventDraft.preserve();
        editor = null;
        openId = id;
        openEvent = null;
        openCorrected = false;
        openRetracted = false;
        openFailure = null;
        void readOpen(id);
    }

    async function toggle(id: string) {
        if (openId === id) {
            const ref = chatRef;
            if (draftScope.dirty() && !(await draftScope.leave())) return;
            if (!mounted || !sameChat(ref) || openId !== id) return;
            eventDraft.preserve();
            editor = null;
            eventController?.abort();
            openId = null;
        } else {
            openRow(id);
        }
    }

    /** Runs one edit's or repair's steps, none while the panel is read-only or another is out. */
    async function repairing(steps: () => Promise<void>) {
        if (sending || readOnly) {
            return;
        }
        sending = true;
        try {
            await steps();
        } finally {
            sending = false;
        }
    }

    /**
     * Sends a repair, made on the copy read at `facts.revision`, and shows the notice for a refusal. Either
     * way the facts are read again: the status a row shows comes from the held messages joined with
     * them, so the answer's record alone says nothing, and the next repair needs their revision. Nothing
     * is sent while the panel is read-only, which a repair's question can outlast.
     */
    async function sendRepair(edit: Extract<StructuredMemoryEdit, { kind: "event" }>, ref = chatRef): Promise<boolean> {
        if (!facts || readOnly) {
            return false;
        }
        const result = await editStructuredMemory(ref, facts.revision, edit);
        if (result.outcome === "failed" || (result.outcome === "refused" && result.reason !== "epoch")) {
            alertError(memoryReadFailureText(result));
        }
        if (sameChat(ref)) {
            await readAfterRepair();
        }
        return result.outcome === "ok";
    }

    /** Reads the facts and the open record again after a repair or removal, which has shown its own notice. */
    async function readAfterRepair() {
        await Promise.all([read(), openId !== null && readOpen(openId, true)]);
    }

    /** Refreshes every text-bearing read after either outcome; only the currently open id is reread. */
    async function sendTextEdit(edit: Extract<StructuredMemoryEdit, { kind: "eventText" | "eventRelease" }>) {
        if (openRevision === undefined) {
            return;
        }
        const ref = chatRef;
        const submitted = edit.kind === "eventText" ? eventDraft.submit() : undefined;
        // A record read already in flight may have been answered before this edit.
        eventController?.abort();
        const result = await editStructuredMemory(ref, openRevision, edit);
        if (result.outcome === "failed" || (result.outcome === "refused" && result.reason !== "epoch")) {
            alertError(memoryReadFailureText(result));
        }
        if (!sameChat(ref)) {
            return;
        }
        if (result.outcome === "ok" && edit.kind === "eventText") {
            if (eventDraft.saved(submitted)) {
                if (editor?.id === edit.eventId) editor = null;
            } else eventDraft.preserve(true);
        }
        const reads = [read()];
        if (openId !== null) {
            reads.push(readOpen(openId, result.outcome === "refused" && result.reason === "changed"));
        }
        await Promise.all(reads);
    }

    function startEdit() {
        if (!openEvent || openId === null || openRetracted || controlsOff || editor) {
            return;
        }
        const { title, summary } = openEvent;
        editor = { id: openId, title, summary };
        const restored = eventDraft.restore();
        draftTitle = restored?.draftTitle ?? title;
        draftSummary = restored?.draftSummary ?? summary;
    }

    function saveText() {
        if (!editor || !draftFits || openRetracted) {
            return;
        }
        const edit = { kind: "eventText", eventId: editor.id, title: draftTitle, summary: draftSummary } as const;
        return repairing(() => sendTextEdit(edit));
    }

    function releaseText() {
        if (openId === null || !openEvent || !openCorrected) {
            return;
        }
        const ref = chatRef;
        const id = openId;
        const title = openEvent.title;
        return repairing(async () => {
            if (
                (await alertConfirm(text.releaseConfirm(title))) &&
                mounted &&
                sameChat(ref) &&
                openId === id &&
                !readOnly
            ) {
                await sendTextEdit({ kind: "eventRelease", eventId: id });
            }
        });
    }

    /** The old event stays until the new one commits, so a press that failed can simply be pressed again. */
    function rerecord(event: StructuredMemoryCoverageEvent) {
        if (!transcriptComplete) return;
        return repairing(async () => {
            const ref = chatRef;
            const target = memoryRerecordTarget(event.sources, messages, event.greeting, greetingAvailable);
            if (target === null || !owner) {
                return;
            }
            if (
                (event.rerecord || (await sendRepair({ kind: "event", eventId: event.id, repair: "rerecord" }))) &&
                transcriptComplete &&
                sameChat(ref)
            ) {
                await pressMemoryRecord(ref, "messageId" in target ? target.messageId : undefined);
            }
        });
    }

    /** Asks first, because no control takes it back. */
    function retract({ id }: StructuredMemoryCoverageEvent) {
        const ref = chatRef;
        return repairing(async () => {
            if ((await alertConfirm(repairText.retractConfirm)) && mounted && sameChat(ref) && !readOnly) {
                await sendRepair({ kind: "event", eventId: id, repair: "retract" }, ref);
            }
        });
    }

    /**
     * Removes retracted events for good, a request's worth at a time, each naming the revision the last
     * answered. The facts are read again either way, and the open row closes when its event went.
     */
    async function sendRemove(ids: readonly string[], ref: ChatRef, orphans?: boolean) {
        let revision = facts?.revision;
        let removed = 0;
        let refused = false;
        for (let start = 0; revision !== undefined && start < ids.length; start += MEMORY_REMOVE_EVENTS_MAX) {
            const result = await removeStructuredMemoryEvents(
                ref,
                revision,
                ids.slice(start, start + MEMORY_REMOVE_EVENTS_MAX),
                orphans,
            );
            if (result.outcome !== "ok") {
                refused = true;
                if (result.outcome === "failed" || result.reason !== "epoch") {
                    alertError(memoryReadFailureText(result));
                }
                break;
            }
            removed += result.value.removed;
            revision = result.value.revision;
        }
        if (!refused || removed > 0) {
            alertToast(removed > 0 ? repairText.removed(removed) : repairText.removeNothing);
        }
        if (sameChat(ref)) {
            if (openId !== null && ids.includes(openId)) {
                toggle(openId);
            }
            await readAfterRepair();
        }
    }

    /** Asks first, and says so when what the event cites is still there to be recorded again. */
    function removeRetracted(event: StructuredMemoryCoverageEvent) {
        const ref = chatRef;
        const question = citesHeld(event) ? repairText.removeConfirmSources : repairText.removeConfirm;
        return repairing(async () => {
            if ((await alertConfirm(question)) && mounted && sameChat(ref) && !readOnly) {
                await sendRemove([event.id], ref);
            }
        });
    }

    /** Only the retracted events nothing in the chat stands behind: removing them changes no recording. */
    function removeOrphaned() {
        if (!transcriptComplete) return;
        const ref = chatRef;
        return repairing(async () => {
            // The bulk removal covers the chat, so finish reading coverage before counting its candidates.
            while (coverageNext !== null && mounted && sameChat(ref) && !readOnly && transcriptComplete) {
                if ((await readOlder()) !== "ok") return;
            }
            if (!mounted || !sameChat(ref) || readOnly || !transcriptComplete) return;
            const ids = orphanedRetracted.map(({ id }) => id);
            if (
                ids.length > 0 &&
                (await alertConfirm(repairText.removeOrphansConfirm(ids.length))) &&
                sameChat(ref) &&
                !readOnly &&
                transcriptComplete
            ) {
                await sendRemove(ids, ref, true);
            }
        });
    }

    /** Names the state the person is looking at, so the server keeps only that. */
    function keep({ id, sources }: StructuredMemoryCoverageEvent) {
        if (!transcriptComplete) return;
        return repairing(async () => {
            const state = memoryAnchorState(sources, messages, hashOf);
            await sendRepair({ kind: "event", eventId: id, repair: "keep", state });
        });
    }

    type RevealSource = "focus" | "manage" | "notice";
    type Reveal = { id: string; source: RevealSource; opened: boolean; retried: boolean };
    let pending = $state.raw<Reveal | null>(null);
    let eventGone = $state(false);

    function reveal(id: string, source: RevealSource) {
        if (source !== "focus") view = "manage";
        eventGone = false;
        pending = { id, source, opened: false, retried: false };
    }

    $effect(() => {
        if (focus?.tab === "timeline") reveal(focus.id, "focus");
    });

    $effect(() => {
        const target = pending;
        if (!target) return;
        const signal = getAbortSignal();
        const index = manageRows.findIndex(({ event }) => event.id === target.id);
        if (index < 0) {
            const latest = coverageRead;
            void latest?.then((outcome) => {
                if (signal.aborted || pending !== target || latest !== coverageRead || outcome === "ignored") return;
                if (rows.some(({ event }) => event.id === target.id)) return;
                if (outcome === "ok" && coverageNext !== null) {
                    void readOlder();
                } else if (target.retried) {
                    eventGone = outcome === "ok";
                    pending = null;
                } else {
                    target.retried = true;
                    void read();
                }
            });
            return;
        }
        if (view === "read" && manageRows[index].event.status === "retracted") {
            view = "manage";
            return;
        }
        if (view === "manage") {
            shown = Math.max(shown, index + 1);
        } else {
            if (readingStory || readingChapters || search.showing) return;
            const elementIndex = elements.findIndex((element) => element.events.some(({ id }) => id === target.id));
            if (elementIndex < 0) return;
            elementsShown = Math.max(elementsShown, elementIndex + 1);
            pressElement(elements[elementIndex], true, true);
        }
        if (!target.opened && target.source !== "notice") {
            target.opened = true;
            // Open as a press does, with a fresh record read, also when Read already had the row open. A row
            // that is already open keeps its editor: `readOpen` closes it only when the stored record changed.
            untrack(() => (openId === target.id ? void readOpen(target.id) : void openRow(target.id, false)));
        }
        const container = timeline;
        if (!container || failure !== null) return;
        void tick().then(() => {
            if (signal.aborted || pending !== target) return;
            const row = [...container.querySelectorAll<HTMLElement>("[data-memory-event]")].find(
                ({ dataset }) => dataset.memoryEvent === target.id,
            );
            if (row) {
                row.scrollIntoView?.({ block: "nearest" });
                pending = null;
            }
        });
    });
</script>

{#snippet details({ event }: MemoryTimelineRow)}
    <div class="flex flex-col gap-1 p-2 border-t border-darkborderc">
        {#if openFailure !== null}
            <p role="alert" class="text-draculared">{openFailure}</p>
        {:else if !openEvent}
            <p class="text-textcolor2">{panelText.loading}</p>
        {:else}
            {#if view === "manage"}
                <div class="flex flex-wrap items-center gap-2">
                    {#if openCorrected}
                        <button
                            type="button"
                            class="px-1.5 rounded-sm bg-darkbutton text-textcolor2 enabled:hover:text-textcolor enabled:cursor-pointer"
                            disabled={controlsOff}
                            title={text.release}
                            data-memory-event-corrected
                            onclick={releaseText}
                        >
                            {text.userCorrected}
                        </button>
                    {/if}
                    {#if event.status !== "retracted" && !openRetracted}
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={controlsOff || editor !== null}
                            onclick={startEdit}
                        >
                            <span data-memory-event-edit>{text.edit}</span>
                        </Button>
                    {/if}
                </div>
                {#if editor?.id === event.id}
                    <fieldset class="flex flex-col min-w-0 gap-2" disabled={controlsOff} data-memory-event-editor>
                        <label class="flex flex-col min-w-0 gap-1" data-memory-event-title>
                            <span class="text-textcolor2">{text.title}</span>
                            <TextInput size="sm" bind:value={draftTitle} disabled={controlsOff} fullwidth />
                        </label>
                        <span
                            class={titleLength > eventTitleChars ? "text-draculared" : "text-textcolor2"}
                            data-memory-event-title-count
                        >
                            {text.characters(titleLength, eventTitleChars)}
                        </span>
                        <label class="flex flex-col min-w-0 gap-1" data-memory-event-summary-input>
                            <span class="text-textcolor2">{text.summary}</span>
                            <TextAreaInput
                                bind:value={draftSummary}
                                height="36"
                                optimaizedInput={false}
                                popupEditor={false}
                                ariaLabel={text.summary}
                            />
                        </label>
                        <span
                            class={draftSummary.length > eventSummaryChars ? "text-draculared" : "text-textcolor2"}
                            data-memory-event-summary-count
                        >
                            {text.characters(draftSummary.length, eventSummaryChars)}
                        </span>
                        <div class="flex flex-wrap justify-end gap-2">
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={controlsOff}
                                onclick={() => {
                                    eventDraft.discard();
                                    editor = null;
                                }}
                            >
                                <span data-memory-event-cancel>{text.cancel}</span>
                            </Button>
                            <Button size="sm" disabled={controlsOff || !draftFits} onclick={saveText}>
                                <span data-memory-event-save>{text.save}</span>
                            </Button>
                        </div>
                    </fieldset>
                {:else}
                    <p class="whitespace-pre-wrap" data-memory-event-summary>{openEvent.summary}</p>
                {/if}
                {#if openEvent.writerRun === ADOPTED_WRITER_RUN}
                    <p class="text-textcolor2" data-memory-event-adopted>
                        {language.structuredMemory.adopt.adoptedEvent}
                    </p>
                {/if}
            {/if}
            {#if storyTimeText(openEvent.storyTime) !== ""}
                <p>
                    {logText.storyTime}: {storyTimeText(openEvent.storyTime)}
                </p>
            {/if}
            {#if openEvent.participants.length > 0}
                <div class="flex flex-wrap items-center gap-1">
                    <span class="text-textcolor2">{logText.participants}</span>
                    {#each openEvent.participants as id}
                        <MemoryLinkButton
                            label={pageTitles?.get(id) ?? id}
                            disabled={pageTitles !== null && !pageTitles.has(id)}
                            onclick={() => open({ tab: "pages", id })}
                            data-memory-participant={id}
                        />
                    {/each}
                </div>
            {/if}
            {#if openEvent.keyLines.length > 0}
                <h3 class="font-semibold">{logText.keyLines}</h3>
                {#each openEvent.keyLines as line}
                    {#if line.speaker !== ""}
                        <p>{line.speaker}</p>
                    {/if}
                    <blockquote
                        class="pl-2 border-l-2 whitespace-pre-wrap break-words border-darkborderc text-textcolor2"
                    >
                        {line.text}
                    </blockquote>
                {/each}
            {/if}
            {#if view === "manage"}
                <MemoryEventFacts event={openEvent} {pageTitles} {threadTitles} />
            {/if}
        {/if}
        {#if event.messageIds.length > 0 || storedMemoryGreeting(event.greeting)}
            <div class="flex flex-wrap items-center gap-1">
                <span class="text-textcolor2"
                    >{storedMemoryGreeting(event.greeting)
                        ? language.structuredMemory.greeting.sources
                        : text.sources}</span
                >
                {#if storedMemoryGreeting(event.greeting) && facts}
                    {#if view === "read"}
                        <span data-memory-greeting-source={event.id}>
                            <MemoryLinkButton
                                label={language.structuredMemory.greeting.source}
                                onclick={() => jump({ greeting: true })}
                            />
                        </span>
                    {:else}
                        <GreetingCitation
                            {event}
                            current={transcriptComplete && heldChat ? (greeting?.source ?? null) : undefined}
                            {chatRef}
                            revision={facts.revision}
                            readOnly={controlsOff || !transcriptComplete}
                            {jump}
                            {rebuild}
                            refreshed={readAfterRepair}
                        />
                    {/if}
                {/if}
                {#each event.messageIds as id}
                    {@const index = messageIndexes.get(id)}
                    <MemoryLinkButton
                        label={!transcriptComplete
                            ? language.serverJob.chatLoading
                            : index === undefined
                              ? pagesText.messageGone
                              : `#${index}`}
                        disabled={index === undefined}
                        onclick={() => jump(id)}
                        data-memory-source={id}
                    />
                {/each}
            </div>
        {/if}
        {#if view === "read"}
            <div>
                <MemoryLinkButton
                    label={text.openInManage}
                    data-memory-open-in-manage={event.id}
                    onclick={() => reveal(event.id, "manage")}
                />
            </div>
        {:else if event.status === "stale"}
            {@const off = readOnly || sending}
            <div class="flex flex-wrap gap-2 pt-1" data-memory-event-repairs>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={off ||
                        !transcriptComplete ||
                        memoryRerecordTarget(event.sources, messages, event.greeting, greetingAvailable) === null}
                    onclick={() => rerecord(event)}
                >
                    <span data-memory-repair="rerecord">{repairText.rerecord}</span>
                </Button>
                <Button size="sm" styled="outlined" disabled={off} onclick={() => retract(event)}>
                    <span data-memory-repair="retract">{repairText.retract}</span>
                </Button>
                <Button size="sm" styled="outlined" disabled={off || !transcriptComplete} onclick={() => keep(event)}>
                    <span data-memory-repair="keep">{repairText.keep}</span>
                </Button>
            </div>
        {:else if event.status === "retracted"}
            <div class="flex flex-wrap gap-2 pt-1" data-memory-event-repairs>
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={readOnly || sending}
                    onclick={() => removeRetracted(event)}
                >
                    <span data-memory-repair="remove">{repairText.remove}</span>
                </Button>
            </div>
        {/if}
    </div>
{/snippet}

{#snippet eventRow(row: MemoryTimelineRow, story?: StructuredMemoryStoryEvent)}
    {@const { event, turnsAgo } = row}
    {@const expanded = openId === event.id}
    <li
        class="flex flex-col min-w-0 border rounded-md border-darkborderc break-words"
        data-memory-event={event.id}
        data-memory-event-status={event.status}
    >
        <button
            type="button"
            class="flex items-start min-w-0 gap-2 p-2 text-left transition-colors hover:bg-selected"
            aria-expanded={expanded}
            onclick={() => toggle(event.id)}
        >
            {#if expanded}
                <ChevronDownIcon size={16} class="shrink-0 {view === 'read' ? 'mt-1' : 'mt-0.5'}" />
            {:else}
                <ChevronRightIcon size={16} class="shrink-0 {view === 'read' ? 'mt-1' : 'mt-0.5'}" />
            {/if}
            {#if view === "read"}
                <span class="w-4 shrink-0 text-base">
                    {#if story?.grade !== undefined && story.grade >= STRUCTURED_MEMORY_LIMITS.importantEventGrade}
                        <span
                            role="img"
                            aria-label={text.importantEvent}
                            class="text-secondary-500"
                            data-memory-event-star>★</span
                        >
                    {/if}
                </span>
            {/if}
            <span class="flex flex-col flex-1 min-w-0">
                <span
                    class={[
                        view === "read" && "text-base font-semibold",
                        event.status === "retracted" && "line-through text-textcolor2",
                    ]}
                    data-memory-event-title
                >
                    {event.title}
                </span>
                {#if view === "manage"}
                    <span class="flex flex-wrap gap-x-2 text-textcolor2">
                        {#if turnsAgo !== null}
                            <span>{text.turnsAgo(turnsAgo)}</span>
                        {/if}
                        {#if event.status === "stale"}
                            <span class="text-draculared" data-memory-event-badge="stale">
                                {text.stale(memoryReasonText(event.staleReason))}
                            </span>
                        {/if}
                        {#if event.rerecord}
                            <span data-memory-event-badge="rerecord">{repairText.waiting}</span>
                        {/if}
                        {#if event.suppressed}
                            <span data-memory-event-badge="suppressed">{text.suppressed}</span>
                        {/if}
                        {#if usedEvents.has(event.id)}
                            <span class="px-1.5 rounded-sm bg-darkbutton text-secondary-500" data-memory-used
                                >{panelText.usedInLastSend}</span
                            >
                        {/if}
                    </span>
                {:else if story?.summary}
                    <span class="mt-0.5 whitespace-pre-wrap break-words" data-memory-event-summary>
                        {story.summary}
                    </span>
                {/if}
            </span>
        </button>
        {#if expanded}
            {@render details(row)}
        {/if}
    </li>
{/snippet}

{#snippet chapterRemoveButton(chapter: MemoryChapter)}
    <button
        type="button"
        class="p-1 ml-auto rounded-md text-textcolor2 enabled:hover:bg-selected enabled:hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
        disabled={chapterControlsOff}
        aria-label={text.chapters.remove}
        title={text.chapters.remove}
        onclick={() => removeChapter(chapter)}
        data-memory-chapter-remove
    >
        <Trash2Icon size={16} aria-hidden="true" />
    </button>
{/snippet}

<div class="flex flex-col min-w-0 gap-2 text-sm" data-memory-timeline data-read-only={readOnly} bind:this={timeline}>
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
    {#if view === "read"}
        <form
            class="flex min-w-0 items-center gap-2"
            data-memory-timeline-search
            onsubmit={submitSearch}
            oncompositionstart={() => (composing = true)}
            oncompositionend={() => (composing = false)}
        >
            <input
                type="text"
                class="flex-1 min-w-0 px-2 py-1 text-sm transition-colors bg-transparent border rounded-md shadow-xs border-darkborderc text-textcolor focus:border-borderc focus:ring-borderc focus:ring-2 focus:outline-hidden"
                bind:value={query}
                maxlength={MEMORY_FIND_QUERY_CHARS}
                aria-label={text.search}
                placeholder={text.search}
            />
            <button
                type="submit"
                class="shrink-0 px-2 py-1 transition-colors border rounded-md border-darkborderc enabled:hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={!canSearch}
                data-memory-search-text
            >
                {pagesText.searchText}
            </button>
            {#if query !== ""}
                <button
                    type="button"
                    class="shrink-0 p-1 rounded-md text-textcolor2 hover:bg-selected"
                    aria-label={text.searchClear}
                    title={text.searchClear}
                    onclick={clearSearch}
                    data-memory-search-clear
                >
                    <XIcon size={16} aria-hidden="true" />
                </button>
            {/if}
        </form>
    {/if}
    {#if eventGone}
        <p role="status" class="text-textcolor2" data-memory-event-gone>{text.eventGone}</p>
    {/if}
    {#if view === "read" && search.showing}
        <div class="flex flex-col min-w-0 gap-2" data-memory-find-hits>
            {#if search.failure !== null}
                <p role="alert" class="text-draculared" data-memory-find-failure>
                    {memoryReadFailureText(search.failure)}
                </p>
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
                                onclick={() => {
                                    if (hit.kind === "page") {
                                        open({ tab: "pages", id: hit.id });
                                    } else if (hit.kind === "fact") {
                                        open({ tab: "facts", id: hit.id });
                                    } else {
                                        clearSearch();
                                        reveal(hit.id, "focus");
                                    }
                                }}
                                data-memory-find-kind={hit.kind}
                                data-memory-find-id={hit.id}
                            >
                                <span class="font-semibold">{hit.kind === "fact" ? hit.fact : hit.title}</span>
                                {#if hit.kind === "fact"}<span class="text-xs text-textcolor2"
                                        >{language.structuredMemory.facts.visibilities[hit.visibility]}</span
                                    >{/if}
                                {#if hit.kind === "page" && hit.heading !== null}
                                    <span class="text-textcolor2">{codeText(pagesText.headings, hit.heading)}</span>
                                {/if}
                                <span class="whitespace-pre-wrap">{hit.excerpt}</span>
                            </button>
                        </li>
                    {:else}
                        <li class="text-textcolor2">{pagesText.searchNone}</li>
                    {/each}
                </ul>
                {#if search.result.more}
                    <p class="text-textcolor2" data-memory-find-more>{pagesText.findMore(MEMORY_FIND_HITS_MAX)}</p>
                {/if}
            {/if}
        </div>
    {:else}
        {#if view === "read"}
            <button
                type="button"
                class="self-start px-2 py-1 border rounded-md border-darkborderc enabled:hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={chapterControlsOff || !memoryOn}
                onclick={() => makeChapters()}
                data-memory-chapters-make>{text.chapters.make}</button
            >
        {/if}
        {#if chapterFailure !== null}
            <p role="alert" class="text-draculared" data-memory-chapters-failure>{chapterFailure}</p>
        {/if}
        {#if view === "read" && storyFailure !== null && failure === null}
            <p role="alert" class="text-draculared" data-memory-panel-failure>{storyFailure}</p>
        {/if}
        {#if failure !== null}
            <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
        {:else if !facts}
            <p class="text-textcolor2">{panelText.loading}</p>
        {:else}
            {#if view === "read" && toCheck.length > 0}
                <div class="flex flex-wrap items-center gap-2" data-memory-check-notice>
                    <span>{text.checkNotice(toCheck.length)}</span>
                    <MemoryLinkButton
                        label={text.checkInManage}
                        onclick={() => reveal(toCheck[0].event.id, "notice")}
                    />
                </div>
            {/if}
            {#if view === "read"}
                {#if elements.length === 0}
                    <p class="text-textcolor2">{text.empty}</p>
                {:else}
                    <ul class="flex flex-col min-w-0 gap-2">
                        {#each elements.slice(0, elementsShown) as element, index (element.kind === "chapter" ? `chapter:${element.chapter.id}` : `group:${element.events[0].id}`)}
                            {@const expanded = elementOpen(element, index === 0)}
                            {#if element.kind === "chapter"}
                                {@const { chapter, events } = element}
                                {@const eventsOpen = chapterEventPresses.get(chapter.id) ?? false}
                                {@const outOfDate =
                                    revisionsMatch &&
                                    (coverageNext === null ||
                                        chapter.events.every(({ id }) => coveredEventIds.has(id))) &&
                                    memoryChapterOutOfDate(chapter, rows, stories)}
                                {@const dates = chapterDates(events)}
                                <li
                                    class="flex flex-col min-w-0 border rounded-md border-darkborderc"
                                    data-memory-chapter={chapter.id}
                                >
                                    <button
                                        type="button"
                                        class="flex min-w-0 items-start gap-2 rounded-md p-2 text-left hover:bg-selected"
                                        aria-expanded={expanded}
                                        onclick={() => pressElement(element, !expanded)}
                                    >
                                        {#if expanded}
                                            <ChevronDownIcon size={16} class="shrink-0 mt-1.5" />
                                        {:else}
                                            <ChevronRightIcon size={16} class="shrink-0 mt-1.5" />
                                        {/if}
                                        <span class="flex flex-col flex-1 min-w-0 break-words">
                                            <span class="text-lg font-semibold" data-memory-chapter-title
                                                >{chapter.title}</span
                                            >
                                            <span class="flex flex-wrap gap-x-2 text-xs text-textcolor2">
                                                {#if dates}
                                                    <span>{dates}</span>
                                                {/if}
                                                <span>{text.eventCount(events.length)}</span>
                                                <span>{turnRange(element)}</span>
                                                {#if outOfDate}
                                                    <span class="text-draculared" data-memory-chapter-stale
                                                        >{text.chapters.stale}</span
                                                    >
                                                {/if}
                                            </span>
                                            {#if !expanded}
                                                <span
                                                    class="mt-2 pl-2 border-l-2 border-darkborderc text-textcolor2 line-clamp-2"
                                                    data-memory-chapter-synopsis
                                                >
                                                    {chapter.synopsis}
                                                </span>
                                            {/if}
                                        </span>
                                    </button>
                                    {#if expanded}
                                        <p
                                            class="ml-8 mr-2 mb-2 pl-2 border-l-2 border-darkborderc whitespace-pre-wrap break-words"
                                            data-memory-chapter-synopsis
                                        >
                                            {chapter.synopsis}
                                        </p>
                                        <div class="flex flex-wrap items-center gap-2 ml-8 mr-2 mb-2">
                                            <button
                                                type="button"
                                                class="flex items-center gap-1 px-2 py-1 border rounded-md border-darkborderc hover:bg-selected"
                                                aria-expanded={eventsOpen}
                                                onclick={() => chapterEventPresses.set(chapter.id, !eventsOpen)}
                                                data-memory-chapter-events
                                            >
                                                {#if eventsOpen}
                                                    <ChevronDownIcon size={14} class="shrink-0" />
                                                {:else}
                                                    <ChevronRightIcon size={14} class="shrink-0" />
                                                {/if}
                                                {text.eventCount(events.length)}
                                            </button>
                                            {#if outOfDate}
                                                <button
                                                    type="button"
                                                    class="px-2 py-1 border rounded-md border-darkborderc enabled:hover:bg-selected disabled:opacity-50 disabled:cursor-not-allowed"
                                                    disabled={chapterControlsOff || !memoryOn}
                                                    onclick={() => makeChapters(chapter.id)}
                                                    data-memory-chapter-remake>{text.chapters.remake}</button
                                                >
                                            {/if}
                                            {@render chapterRemoveButton(chapter)}
                                        </div>
                                        {#if eventsOpen}
                                            <ul class="flex flex-col min-w-0 gap-1 mx-2 mb-2">
                                                {#each events as row (row.id)}
                                                    {@render eventRow(row, row.story)}
                                                {/each}
                                            </ul>
                                        {/if}
                                    {/if}
                                </li>
                            {:else}
                                <li class="flex flex-col min-w-0 gap-1" data-memory-group>
                                    <button
                                        type="button"
                                        class="flex min-w-0 items-start gap-2 rounded-md p-2 text-left hover:bg-selected"
                                        aria-expanded={expanded}
                                        onclick={() => pressElement(element, !expanded)}
                                    >
                                        {#if expanded}
                                            <ChevronDownIcon size={16} class="shrink-0 mt-0.5" />
                                        {:else}
                                            <ChevronRightIcon size={16} class="shrink-0 mt-0.5" />
                                        {/if}
                                        <span class="flex min-w-0 flex-wrap items-baseline gap-x-2 break-words">
                                            {#if element.date}
                                                <span class="font-semibold">
                                                    {formatStoryDate(element.date)}{element.partCount > 1
                                                        ? ` (${element.part})`
                                                        : ""}
                                                </span>
                                            {/if}
                                            <span>{text.eventCount(element.events.length)}</span>
                                            <span class="text-textcolor2">{turnRange(element)}</span>
                                        </span>
                                    </button>
                                    {#if expanded}
                                        <ul class="flex flex-col min-w-0 gap-1">
                                            {#each element.events as row (row.id)}
                                                {@render eventRow(row, row.story)}
                                            {/each}
                                        </ul>
                                    {/if}
                                </li>
                            {/if}
                        {/each}
                    </ul>
                {/if}
            {:else if manageRows.length === 0 && retractedChapters.length === 0}
                <p class="text-textcolor2">{text.empty}</p>
            {:else}
                {#if retractedChapters.length > 0}
                    <h3 class="font-semibold">{text.chapters.retractedOnly}</h3>
                    <ul class="flex flex-col min-w-0 gap-2">
                        {#each retractedChapters.slice(0, retractedChaptersShown) as chapter (chapter.id)}
                            <li
                                class="flex flex-col min-w-0 gap-2 p-2 border rounded-md border-darkborderc"
                                data-memory-chapter={chapter.id}
                            >
                                <div class="flex items-start gap-2">
                                    <span class="text-base font-semibold break-words min-w-0" data-memory-chapter-title
                                        >{chapter.title}</span
                                    >
                                    {@render chapterRemoveButton(chapter)}
                                </div>
                                <p class="whitespace-pre-wrap break-words" data-memory-chapter-synopsis>
                                    {chapter.synopsis}
                                </p>
                            </li>
                        {/each}
                    </ul>
                {/if}
                {#if retractedEvents.length > 0}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-textcolor2"
                        data-memory-retracted-events
                    >
                        <span>{repairText.retractedCount(retractedEvents.length)}</span>
                        {#if orphanedRetracted.length > 0}
                            <Button size="sm" styled="outlined" disabled={controlsOff} onclick={removeOrphaned}>
                                <span data-memory-remove-orphans>
                                    {repairText.removeOrphans(orphanedRetracted.length)}
                                </span>
                            </Button>
                        {/if}
                    </div>
                {/if}
                <ul class="flex flex-col min-w-0 gap-2">
                    {#each manageRows.slice(0, shown) as row (row.event.id)}
                        {@render eventRow(row)}
                    {/each}
                </ul>
            {/if}
            {@const remaining =
                view === "read"
                    ? elements.length - elementsShown
                    : Math.max(0, manageRows.length - shown) +
                      Math.max(0, retractedChapters.length - retractedChaptersShown)}
            {#if remaining > 0 || coverageNext !== null}
                <button
                    type="button"
                    class="self-start px-2 py-1 my-1 transition-colors border rounded-md border-darkborderc text-textcolor2 hover:text-textcolor"
                    disabled={loadingCoverage}
                    onclick={() => void showMore(remaining)}
                >
                    {remaining > 0 ? panelText.showMore(remaining) : logText.loadMore}
                </button>
            {/if}
        {/if}
    {/if}
</div>
