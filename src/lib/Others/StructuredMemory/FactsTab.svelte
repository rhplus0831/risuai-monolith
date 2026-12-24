<script lang="ts">
    import { onDestroy, tick, untrack } from "svelte";
    import { LockIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { useEditorDraft } from "src/ts/gui/editorDrafts.svelte";
    import { chatOwnerToken, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import {
        editStructuredMemory,
        memoryFactPeople,
        readStructuredMemoryContents,
        readStructuredMemoryFacts,
        type MemoryPanelTabProps,
    } from "src/ts/process/structuredMemory.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import {
        isAsymmetricMemoryFact,
        MEMORY_FACT_VISIBILITIES,
        STRUCTURED_MEMORY_LIMITS as limits,
        type MemoryFact,
        type MemoryFactHolder,
        type MemoryFactVisibility,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryEdit,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryFactHolders from "./MemoryFactHolders.svelte";
    import MemoryFactMatrix from "./MemoryFactMatrix.svelte";
    import MemoryFactPeople from "./MemoryFactPeople.svelte";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import MemoryTwoPane from "./MemoryTwoPane.svelte";
    import { focusNewMemoryForm } from "./focusNewMemoryForm";
    import { DIVIDED_LIST, DIVIDED_LIST_ROW, SECTION_HEADING, SECTION_STACK_GAP } from "./panelStyles";
    import { memoryReadFailureText } from "./memoryText";

    let {
        chatRef,
        readOnly,
        refresh,
        focus,
        open,
        onContents,
        beginContentsRead,
    }: MemoryPanelTabProps & {
        beginContentsRead?: (ref: ChatRef) => (value: StructuredMemoryContentsAnswer) => void;
    } = $props();

    const ROWS_AT_ONCE = 200;
    const BADGES = ["locked", "userCorrected", "suppressed", "unsupported"] as const;
    const ROLES = ["knows", "believes", "unaware", "about"] as const;
    const text = language.structuredMemory.facts;
    const panelText = language.structuredMemory.panel;
    type Filter = keyof typeof text.filters;
    type ViewMode = keyof typeof text.views;
    type Role = (typeof ROLES)[number];
    const views = [
        { value: "list", label: text.views.list },
        { value: "matrix", label: text.views.matrix },
    ];
    type FactEdit = Extract<StructuredMemoryEdit, { factId: string } | { kind: "factAdd" }>;
    type Fields = {
        fact: string;
        visibility: MemoryFactVisibility;
        subjectPageId: string;
        holders: Pick<MemoryFactHolder, "pageId" | "stance">[];
    };
    const blank = (): Fields => ({ fact: "", visibility: "common", subjectPageId: "", holders: [] });
    const fieldsOf = (fact: MemoryFact): Fields => ({
        fact: fact.fact,
        visibility: fact.visibility,
        subjectPageId: fact.subjectPageId ?? "",
        holders: fact.holders.map(({ pageId, stance }) => ({ pageId, stance })),
    });

    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let facts = $state.raw<MemoryFact[]>([]);
    let stageIds = $state.raw<ReadonlySet<string>>(new Set());
    let failure = $state<string | null>(null);
    let notice = $state<string | null>(null);
    let loading = $state(true);
    let sending = $state(false);
    let controller: AbortController | undefined;
    let readNumber = 0;
    let generation = 0;
    let mounted = true;
    let currentKey = "";
    let factList: HTMLDivElement | undefined = $state();
    let filterBar: HTMLDivElement | undefined = $state();
    let viewMode = $state<ViewMode>("list");
    const controlsOff = $derived(
        readOnly || sending || loading || failure !== null || contents === null || viewMode === "matrix",
    );
    const pages = $derived((contents?.pages ?? []).filter(({ type }) => type !== "scene"));
    const characters = $derived(pages.filter(({ type }) => type === "character"));
    const characterIds = $derived(new Set(characters.map(({ id }) => id)));
    const stageCharacters = $derived(characters.filter(({ id }) => stageIds.has(id)));
    const pageTitles = $derived(new Map(pages.map(({ id, title }) => [id, title])));
    const pageTitle = (id: string) => pageTitles.get(id) ?? text.missingPage(id);
    const people = $derived(memoryFactPeople(facts, pages));
    const peopleEntries = $derived([...people.characters, ...people.others, ...people.without]);
    const eventTitles = $derived(new Map((contents?.events ?? []).map(({ id, title }) => [id, title])));
    const canAdd = $derived(
        contents !== null && contents.adoption.adoptable === 0 && facts.length < limits.factsPerChat,
    );

    let filter = $state<Filter>("asymmetric");
    let query = $state("");
    let pageFilter = $state("");
    let shown = $state(ROWS_AT_ONCE);
    let detailsId = $state<string | null>(null);
    let highlightedId = $state<string | null>(null);
    let addOpen = $state(false);
    let addFields = $state<Fields>(blank());
    let editing = $state.raw<MemoryFact | null>(null);
    let editFields = $state<Fields>(blank());
    let lifetime = $state.raw(untrack(() => ({ ...chatRef, owner: chatOwnerToken(chatRef.chaId) })));
    const addDraft = useEditorDraft(() =>
        addOpen
            ? {
                  identity: { owner: "memory-facts", lifetime, field: "new" },
                  label: text.add,
                  base: blank(),
                  value: { ...addFields, holders: addFields.holders.map((holder) => ({ ...holder })) },
              }
            : null,
    );
    const editDraft = useEditorDraft(() =>
        editing
            ? {
                  identity: { owner: "memory-facts", lifetime, field: editing.id },
                  label: text.edit,
                  base: fieldsOf(editing),
                  value: { ...editFields, holders: editFields.holders.map((holder) => ({ ...holder })) },
              }
            : null,
    );
    const actionsOff = $derived(controlsOff || editing !== null || addOpen);
    const validPages = (fields: Fields) =>
        (!fields.subjectPageId || pageTitles.has(fields.subjectPageId)) &&
        fields.holders.length <= limits.pageRefsPerItem &&
        new Set(fields.holders.map(({ pageId }) => pageId)).size === fields.holders.length &&
        fields.holders.every(({ pageId }) => pageTitles.has(pageId));
    const fits = (fields: Fields) =>
        !!fields.fact.trim() && fields.fact.length <= limits.factChars && validPages(fields);
    const addFits = $derived(fits(addFields));
    const editFits = $derived(fits(editFields));
    function matches(fact: MemoryFact, value: Filter) {
        switch (value) {
            case "all":
                return true;
            case "asymmetric":
                return isAsymmetricMemoryFact(fact);
            case "suppressed":
                return !!fact.suppressed;
            case "unsupported":
                return !!fact.unsupported;
            default:
                return fact.visibility === value;
        }
    }
    const ordered = $derived(facts.toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)));
    const personFacts = $derived(
        ordered.filter(
            (fact) =>
                !pageFilter ||
                fact.subjectPageId === pageFilter ||
                fact.holders.some(({ pageId }) => pageId === pageFilter),
        ),
    );
    const filters = $derived.by(() =>
        (["asymmetric", "secret", "common", "all", "suppressed", "unsupported"] as Filter[]).flatMap((value) => {
            const count = personFacts.filter((fact) => matches(fact, value)).length;
            return (value === "suppressed" || value === "unsupported") && count === 0 && filter !== value
                ? []
                : [{ value, label: `${text.filters[value]} (${count})` }];
        }),
    );
    const filtered = $derived(
        personFacts.filter(
            (fact) =>
                matches(fact, filter) &&
                (!query.trim() || `${fact.fact}\n${fact.quote}`.toLowerCase().includes(query.trim().toLowerCase())),
        ),
    );
    function factRole(fact: MemoryFact, id: string): Role {
        if (fact.holders.some(({ pageId, stance }) => pageId === id && stance === "knows")) return "knows";
        if (fact.holders.some(({ pageId, stance }) => pageId === id && stance === "believes")) return "believes";
        return fact.visibility === "secret" ? "unaware" : "about";
    }
    const roleGroups = $derived.by(() => {
        if (!pageFilter) return [];
        const rows: Record<Role, MemoryFact[]> = { knows: [], believes: [], unaware: [], about: [] };
        for (const fact of filtered) rows[factRole(fact, pageFilter)].push(fact);
        return ROLES.map((role) => ({ role, rows: rows[role] }));
    });
    const rendered = $derived(
        pageFilter
            ? roleGroups.flatMap(({ rows }) => rows)
            : filter === "all"
              ? [
                    ...filtered.filter((fact) => fact.visibility === "secret"),
                    ...filtered.filter((fact) => fact.visibility === "common"),
                ]
              : filtered,
    );
    const visibleFacts = $derived(rendered.slice(0, shown));
    const visibleRoleGroups = $derived.by(() => {
        const visible = new Set(visibleFacts);
        return roleGroups.map(({ role, rows }) => ({ role, rows: rows.filter((fact) => visible.has(fact)) }));
    });
    const factGroups = $derived(
        (["secret", "common"] as const).map((visibility) => ({
            visibility,
            count: filtered.filter((fact) => fact.visibility === visibility).length,
            rows: visibleFacts.filter((fact) => fact.visibility === visibility),
        })),
    );
    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    onDestroy(() => {
        mounted = false;
        controller?.abort();
        readNumber++;
        generation++;
    });

    /** Install contents and fact bodies together, retrying a moved revision without mixing reads. */
    async function load(editedRevision?: string) {
        if (!mounted) return;
        const ref = { ...chatRef };
        const number = ++readNumber;
        controller?.abort();
        const request = new AbortController();
        controller = request;
        const current = () => mounted && number === readNumber && !request.signal.aborted && sameChat(ref);
        loading = true;
        for (let attempt = 0; attempt < 3; attempt++) {
            const publish = beginContentsRead?.(ref);
            const listed = await readStructuredMemoryContents(ref, request.signal);
            if (!current()) return;
            if (listed.outcome !== "ok") {
                failure = memoryReadFailureText(listed);
                break;
            }
            // A revision-bound edit already supplied the only changed fact, but the first one added can store
            // others from old events. Contents still owns panel counts.
            if (listed.value.revision !== editedRevision || listed.value.facts.length !== facts.length) {
                const read = await readStructuredMemoryFacts(ref, {
                    revision: listed.value.revision,
                    signal: request.signal,
                    includeSceneParticipants: listed.value.pages.some(({ type }) => type === "scene"),
                });
                if (!current()) return;
                if (read.outcome !== "ok") {
                    if (read.outcome === "refused" && read.reason === "changed" && attempt < 2) continue;
                    failure = memoryReadFailureText(read);
                    break;
                }
                facts = read.value.facts;
                stageIds = new Set(read.value.sceneParticipants);
            }
            if (editing && JSON.stringify(facts.find(({ id }) => id === editing?.id)) !== JSON.stringify(editing)) {
                editDraft.preserve(true);
                editing = null;
                notice = text.changed;
            }
            contents = listed.value;
            failure = null;
            if (pageFilter && !peopleEntries.some(({ id }) => id === pageFilter)) pageFilter = "";
            if (publish) publish(listed.value);
            else onContents?.(listed.value, ref);
            break;
        }
        loading = false;
    }

    $effect(() => {
        const key = `${chatRef.chaId}\u0000${chatRef.chatId}`;
        refresh;
        untrack(() => {
            if (key !== currentKey) {
                generation++;
                currentKey = key;
                addDraft.preserve();
                editDraft.preserve();
                contents = null;
                facts = [];
                stageIds = new Set();
                editing = null;
                addOpen = false;
                lifetime = { ...chatRef, owner: chatOwnerToken(chatRef.chaId) };
                sending = false;
                filter = "asymmetric";
                viewMode = "list";
                query = "";
                pageFilter = "";
                detailsId = null;
                highlightedId = null;
                notice = null;
                appliedFocus = null;
            }
            if (!sending) void load();
        });
    });
    $effect(() => {
        filter;
        query;
        pageFilter;
        shown = ROWS_AT_ONCE;
    });
    $effect(() => {
        if (pageFilter && !peopleEntries.some(({ id }) => id === pageFilter)) pageFilter = "";
    });
    $effect(() => {
        if (editing && (detailsId !== editing.id || !visibleFacts.some(({ id }) => id === editing?.id))) {
            untrack(() => {
                editDraft.preserve();
                editing = null;
            });
        }
    });

    function setViewMode(value: ViewMode) {
        if (value === viewMode) return;
        if (value === "matrix") {
            addDraft.preserve();
            editDraft.preserve();
            addOpen = false;
            editing = null;
        }
        viewMode = value;
    }

    async function reveal(id: string) {
        viewMode = "list";
        query = "";
        pageFilter = "";
        const targetFact = facts.find((fact) => fact.id === id);
        if (targetFact && !matches(targetFact, filter)) filter = "all";
        highlightedId = id;
        detailsId = id;
        const atGeneration = generation;
        await tick();
        if (!mounted || generation !== atGeneration || highlightedId !== id) return;
        shown = Math.max(ROWS_AT_ONCE, rendered.findIndex((fact) => fact.id === id) + 1);
        await tick();
        if (!mounted || generation !== atGeneration || highlightedId !== id) return;
        const row = Array.from(factList?.querySelectorAll<HTMLElement>("[data-memory-fact-item]") ?? []).find(
            (element) => element.dataset.memoryFactItem === id,
        );
        row?.scrollIntoView?.({ block: "nearest" });
        row?.focus({ preventScroll: true });
    }
    let appliedFocus: MemoryPanelTabProps["focus"] = null;
    $effect(() => {
        const target = focus;
        if (!loading && !failure && contents && target !== appliedFocus) {
            appliedFocus = target;
            if (target?.tab !== "facts") return;
            const { filter: targetFilter, id: targetId } = target;
            if (targetFilter === "unsupported") {
                // The status counts the whole chat, even when Facts is already open on one person.
                viewMode = "list";
                filter = targetFilter;
                query = "";
                pageFilter = "";
                detailsId = null;
                highlightedId = null;
                addOpen = false;
                void tick().then(() => {
                    if (!mounted || focus !== target) return;
                    const selected = filterBar?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
                    selected?.scrollIntoView({ block: "nearest", inline: "center" });
                    factList?.scrollIntoView({ block: "start" });
                    factList
                        ?.querySelector<HTMLButtonElement>("[data-memory-fact-toggle]")
                        ?.focus({ preventScroll: true });
                });
            } else if (targetId)
                untrack(() => {
                    if (facts.some(({ id }) => id === targetId)) void reveal(targetId);
                    else notice = text.focusGone;
                });
        }
    });

    function startAdd() {
        if (controlsOff || !canAdd) return;
        editDraft.preserve();
        editing = null;
        addOpen = true;
        addFields = addDraft.restore() ?? blank();
        notice = null;
    }
    function startEdit(fact: MemoryFact) {
        if (controlsOff) return;
        editDraft.preserve();
        if (editing?.id === fact.id) {
            editing = null;
            return;
        }
        addDraft.preserve();
        addOpen = false;
        editing = fact;
        editFields = editDraft.restore() ?? fieldsOf(fact);
        notice = null;
    }

    /** One mutation at a time; an uncertain write always rereads before allowing another edit. */
    async function change(edit: FactEdit): Promise<boolean> {
        if (controlsOff || !contents || (edit.kind === "factAdd" && !canAdd)) return false;
        const ref = { ...chatRef };
        const atGeneration = generation;
        const before = contents;
        const slot =
            edit.kind === "factAdd"
                ? addDraft
                : edit.kind === "factEdit" && editing?.id === edit.factId
                  ? editDraft
                  : undefined;
        const submitted = slot?.submit();
        sending = true;
        controller?.abort();
        readNumber++;
        const result = await editStructuredMemory(ref, before.revision, edit);
        if (!mounted || generation !== atGeneration || !sameChat(ref)) return false;
        const answer = result.outcome === "ok" && result.value.kind === "facts" ? result.value : null;
        let savedRevision: string | undefined;
        if (
            answer &&
            (edit.kind === "factDelete"
                ? answer.data === null
                : answer.data && (edit.kind === "factAdd" || answer.data.id === edit.factId))
        ) {
            const { data, revision } = answer;
            savedRevision = revision;
            if (edit.kind === "factAdd" && data) facts = [...facts, data];
            else if (edit.kind === "factDelete") facts = facts.filter(({ id }) => id !== edit.factId);
            else if (data) facts = facts.map((fact) => (fact.id === data.id ? data : fact));
            contents = { ...before, revision };
            if (slot?.saved(submitted)) {
                if (edit.kind === "factAdd") addOpen = false;
                else editing = null;
            }
            if (edit.kind === "factAdd" && data) void reveal(data.id);
        } else {
            if (result.outcome === "ok") alertError(panelText.readFailed(text.changed));
            else if (result.outcome === "failed" || result.reason !== "epoch")
                alertError(memoryReadFailureText(result));
        }
        await load(savedRevision);
        if (mounted && generation === atGeneration && sameChat(ref)) sending = false;
        return savedRevision !== undefined;
    }
    function saveNew() {
        if (!addFits) return;
        void change({
            kind: "factAdd",
            fact: addFields.fact.trim(),
            visibility: addFields.visibility,
            ...(addFields.subjectPageId ? { subjectPageId: addFields.subjectPageId } : {}),
            holders: addFields.holders.map((holder) => ({ ...holder })),
        });
    }
    function saveEdit() {
        if (!editing || !editFits) return;
        void change({
            kind: "factEdit",
            factId: editing.id,
            fact: editFields.fact.trim(),
            visibility: editFields.visibility,
            subjectPageId: editFields.subjectPageId || null,
            holders: editFields.holders.map((holder) => ({ ...holder })),
        });
    }
    async function confirmChange(fact: MemoryFact, kind: "factDelete" | "factRelease") {
        if (actionsOff) return;
        const ref = { ...chatRef };
        const atGeneration = generation;
        if (
            !(await alertConfirm(
                kind === "factDelete" ? text.deleteConfirm(fact.fact) : text.releaseConfirm(fact.fact),
            )) ||
            !mounted ||
            generation !== atGeneration ||
            !sameChat(ref) ||
            actionsOff ||
            !facts.some(({ id }) => id === fact.id)
        )
            return;
        await change({ kind, factId: fact.id });
    }
</script>

{#snippet fields(draft: Fields)}
    <label class="flex min-w-0 flex-col gap-1">
        <span class="text-textcolor2">{text.fact}</span>
        <TextInput size="sm" bind:value={draft.fact} maxlength={limits.factChars} disabled={controlsOff} fullwidth />
    </label>
    <span class="text-xs text-textcolor2">{text.characters(draft.fact.length, limits.factChars)}</span>
    <div class="flex min-w-0 flex-wrap gap-2">
        <label class="flex min-w-0 flex-col gap-1">
            <span class="text-textcolor2">{text.visibility}</span>
            <SelectInput size="sm" bind:value={draft.visibility} disabled={controlsOff}>
                {#each MEMORY_FACT_VISIBILITIES as visibility}<OptionInput value={visibility}
                        >{text.visibilities[visibility]}</OptionInput
                    >{/each}
            </SelectInput>
        </label>
        <label class="flex min-w-0 flex-col gap-1">
            <span class="text-textcolor2">{text.subject}</span>
            <SelectInput size="sm" bind:value={draft.subjectPageId} disabled={controlsOff}>
                <OptionInput value="">{text.noSubject}</OptionInput>
                {#if draft.subjectPageId && !pageTitles.has(draft.subjectPageId)}<OptionInput
                        value={draft.subjectPageId}>{text.missingPage(draft.subjectPageId)}</OptionInput
                    >{/if}
                {#each pages as page (page.id)}<OptionInput value={page.id}>{page.title}</OptionInput>{/each}
            </SelectInput>
        </label>
    </div>
    <MemoryFactHolders bind:value={draft.holders} {pages} disabled={controlsOff} />
    {#if !validPages(draft)}<p class="text-warning-500" role="status">{text.invalidPages}</p>{/if}
{/snippet}

{#snippet pageLink(id: string)}
    {#if pageTitles.has(id)}
        <MemoryLinkButton label={pageTitles.get(id)!} disabled={sending} onclick={() => open({ tab: "pages", id })} />
    {:else}<span class="text-textcolor2">{text.missingPage(id)}</span>{/if}
{/snippet}

{#snippet factRow(fact: MemoryFact)}
    {@const isSecret = fact.visibility === "secret"}
    {@const holderIds = new Set(fact.holders.map(({ pageId }) => pageId))}
    {@const knowers = fact.holders.filter(({ stance }) => stance === "knows").map(({ pageId }) => pageTitle(pageId))}
    {@const believers = fact.holders
        .filter(({ stance }) => stance === "believes")
        .map(({ pageId }) => pageTitle(pageId))}
    {@const unawareSubjectId =
        isSecret && fact.subjectPageId && characterIds.has(fact.subjectPageId) && !holderIds.has(fact.subjectPageId)
            ? fact.subjectPageId
            : null}
    {@const unawareOnStage =
        isSecret && fact.holders.length
            ? stageCharacters.filter(({ id }) => id !== unawareSubjectId && !holderIds.has(id))
            : []}
    <li
        class={`flex min-w-0 flex-col gap-2 ${DIVIDED_LIST_ROW} focus:outline-hidden focus:ring-2 focus:ring-borderc`}
        class:bg-selected={highlightedId === fact.id}
        class:border-l-2={isSecret}
        class:border-l-primary-400={isSecret}
        class:pl-3={isSecret}
        tabindex="-1"
        aria-current={highlightedId === fact.id ? "true" : undefined}
        data-memory-fact-item={fact.id}
    >
        <button
            type="button"
            class="flex min-w-0 flex-col gap-1 text-left"
            aria-expanded={detailsId === fact.id}
            data-memory-fact-toggle
            onclick={() => (detailsId = detailsId === fact.id ? null : fact.id)}
        >
            <span class="whitespace-pre-wrap break-words font-medium">{fact.fact}</span>
            <span class="flex w-full min-w-0 flex-wrap items-center gap-1 break-words text-xs text-textcolor2">
                {#if isSecret}
                    <LockIcon size={12} class="shrink-0" role="img" aria-label={text.visibilities.secret} />
                {/if}
                {#if fact.subjectPageId}
                    <span class="min-w-0 rounded-sm bg-darkbutton px-1.5 py-0.5">
                        {text.about}: {pageTitle(fact.subjectPageId)}
                    </span>
                {/if}
                {#if knowers.length}
                    <span class="min-w-0 rounded-sm bg-darkbutton px-1.5 py-0.5">
                        {text.knownBy}: {knowers.join(", ")}
                    </span>
                {/if}
                {#if believers.length}
                    <span class="min-w-0 rounded-sm border border-darkborderc px-1.5 py-0.5">
                        {text.believedBy}: {believers.join(", ")}
                    </span>
                {/if}
                {#if !fact.holders.length}
                    <span class="rounded-sm bg-darkbutton px-1.5 py-0.5">{text.noHolders}</span>
                {/if}
                {#if unawareSubjectId}
                    <span
                        class="min-w-0 rounded-sm bg-darkbutton px-1.5 py-0.5 text-warning-500"
                        data-memory-fact-unaware-subject
                    >
                        {text.unawareSubject}: {pageTitle(unawareSubjectId)}
                    </span>
                {/if}
                {#if unawareOnStage.length}
                    <span
                        class="min-w-0 rounded-sm bg-darkbutton px-1.5 py-0.5 text-warning-500"
                        data-memory-fact-unaware-stage
                    >
                        {text.unawareStage}: {unawareOnStage.map(({ title }) => title).join(", ")}
                    </span>
                {/if}
                {#each BADGES as flag}
                    {#if fact[flag]}<span class="rounded-sm bg-darkbutton px-1.5 py-0.5">{text.badges[flag]}</span>{/if}
                {/each}
            </span>
        </button>
        {#if detailsId === fact.id}
            {#if fact.subjectPageId}
                <div class="flex min-w-0 flex-wrap items-center gap-1 text-xs">
                    <span class="text-textcolor2">{text.about}:</span>{@render pageLink(fact.subjectPageId)}
                </div>
            {/if}
            <div class="flex min-w-0 flex-wrap items-center gap-1" aria-label={text.holders}>
                {#each fact.holders as holder, index (`${holder.pageId}:${index}`)}
                    <span
                        class="inline-flex max-w-full items-center gap-1 rounded-full border border-darkborderc px-2 py-0.5 text-xs"
                        >{@render pageLink(holder.pageId)}<span>{text.stances[holder.stance]}</span></span
                    >
                {:else}<span class="text-xs text-textcolor2">{text.noHolders}</span>{/each}
            </div>
            <div class="flex min-w-0 flex-col gap-2 text-xs" data-memory-fact-evidence>
                {#if fact.quote}<div>
                        <h3 class="font-semibold text-textcolor2">{text.quote}</h3>
                        <blockquote class="whitespace-pre-wrap break-words border-l-2 border-darkborderc pl-2">
                            {fact.quote}
                        </blockquote>
                    </div>{/if}
                {#if fact.provenance.length}
                    <div class="flex min-w-0 flex-wrap items-center gap-1">
                        <span class="text-textcolor2">{text.provenance}:</span>
                        {#each fact.provenance as id}<MemoryLinkButton
                                label={eventTitles.get(id) ?? id}
                                disabled={sending}
                                onclick={() => open({ tab: "timeline", id })}
                            />{/each}
                    </div>
                {:else}<p class="text-textcolor2">{text.noEvidence}</p>{/if}
            </div>
            <div class="flex flex-wrap gap-2">
                {#if isSecret}<Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => change({ kind: "factEdit", factId: fact.id, visibility: "common" })}
                        ><span data-memory-fact-reveal>{text.reveal}</span></Button
                    >{/if}
                <Button size="sm" styled="outlined" disabled={controlsOff} onclick={() => startEdit(fact)}
                    ><span data-memory-fact-edit>{text.edit}</span></Button
                >
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={actionsOff}
                    onclick={() => change({ kind: "factLock", factId: fact.id, locked: !fact.locked })}
                    >{fact.locked ? text.unlock : text.lock}</Button
                >
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={actionsOff}
                    onclick={() => change({ kind: "factSuppress", factId: fact.id, suppressed: !fact.suppressed })}
                    >{fact.suppressed ? text.show : text.suppress}</Button
                >
                {#if fact.unsupported}
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => change({ kind: "factKeep", factId: fact.id, preserve: false })}
                        >{text.keep}</Button
                    >
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => change({ kind: "factKeep", factId: fact.id, preserve: true })}
                        >{text.keepPreserve}</Button
                    >
                {/if}
                {#if fact.userCorrected}<Button
                        size="sm"
                        styled="outlined"
                        disabled={actionsOff}
                        onclick={() => confirmChange(fact, "factRelease")}>{text.release}</Button
                    >{/if}
                <Button
                    size="sm"
                    styled="outlined"
                    disabled={actionsOff}
                    onclick={() => confirmChange(fact, "factDelete")}
                    ><span data-memory-fact-delete>{text.delete}</span></Button
                >
            </div>
            {#if fact.unsupported}<p class="text-xs text-textcolor2">{text.keepHint}</p>{/if}
            {#if editing?.id === fact.id}
                <fieldset
                    class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc p-2"
                    disabled={controlsOff}
                    data-memory-fact-edit-form
                >
                    <legend>{text.edit}</legend>
                    {@render fields(editFields)}
                    <div class="flex justify-end gap-2">
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={sending}
                            onclick={() => {
                                editDraft.discard();
                                editing = null;
                            }}>{text.cancel}</Button
                        >
                        <Button size="sm" disabled={controlsOff || !editFits} onclick={saveEdit}>{text.save}</Button>
                    </div>
                </fieldset>
            {/if}
        {/if}
    </li>
{/snippet}

<div
    class="flex flex-1 min-w-0 min-h-0 flex-col gap-3 text-sm"
    data-memory-facts
    data-read-only={readOnly}
    aria-busy={loading || sending}
>
    {#if failure}
        <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
        <Button size="sm" styled="outlined" disabled={loading || sending} onclick={() => load()}>{text.retry}</Button>
    {/if}
    {#if notice}<p role="status" class="text-textcolor2">{notice}</p>{/if}
    {#if !contents && loading}<p class="text-textcolor2">{panelText.loading}</p>{/if}
    {#if contents}
        {#if contents.adoption.adoptable > 0}<p class="text-textcolor2">{text.addHeld}</p>{/if}
        {#if facts.length >= limits.factsPerChat}<p class="text-textcolor2">
                {text.limitReached(limits.factsPerChat)}
            </p>{/if}
        <MemoryTwoPane narrow="detail" resetKey={pageFilter} backLabel={language.structuredMemory.pages.back}>
            {#snippet list()}
                <MemoryFactPeople {people} bind:value={pageFilter} />
            {/snippet}
            {#snippet header()}
                <div class="flex min-w-0 flex-col gap-2">
                    <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div class="max-w-full overflow-x-auto" bind:this={filterBar} data-memory-fact-filter={filter}>
                            <SegmentedControl
                                bind:value={() => filter, (value) => (filter = value as Filter)}
                                options={filters}
                                size="sm"
                                margin={false}
                                label={text.filterGroup}
                            />
                        </div>
                        <div class="max-w-full overflow-x-auto" data-memory-fact-view={viewMode}>
                            <SegmentedControl
                                bind:value={() => viewMode, (value) => setViewMode(value as ViewMode)}
                                options={views}
                                size="sm"
                                margin={false}
                                label={text.viewLabel}
                            />
                        </div>
                    </div>
                    <div class="flex min-w-0 flex-wrap items-end gap-2">
                        <label class="min-w-0 flex-1">
                            <span class="sr-only">{text.search}</span>
                            <TextInput size="sm" bind:value={query} placeholder={text.search} fullwidth />
                        </label>
                        <label class="flex min-w-0 flex-col gap-1 sm:hidden">
                            <span class="text-xs text-textcolor2">{text.pageFilter}</span>
                            <SelectInput size="sm" bind:value={pageFilter} data-memory-fact-person-select>
                                <OptionInput value="">{text.filters.all}</OptionInput>
                                {#each peopleEntries as page (page.id)}<OptionInput value={page.id}
                                        >{page.title}</OptionInput
                                    >{/each}
                            </SelectInput>
                        </label>
                        {#if viewMode === "list" && !addOpen}
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={controlsOff || !canAdd || editing !== null}
                                onclick={startAdd}><span data-memory-fact-add-open>{text.add}</span></Button
                            >
                        {/if}
                    </div>
                </div>
            {/snippet}
            {#snippet body()}
                {#if viewMode === "matrix"}
                    <MemoryFactMatrix
                        facts={filtered}
                        {characters}
                        {stageIds}
                        resetKey={JSON.stringify([filter, query, pageFilter])}
                        onSelectFact={(id) => void reveal(id)}
                    />
                {:else}
                    {#if addOpen}
                        <fieldset
                            class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc p-3"
                            disabled={controlsOff || !canAdd}
                            data-memory-fact-add
                            {@attach focusNewMemoryForm}
                        >
                            <legend>{text.add}</legend>
                            {@render fields(addFields)}
                            <div class="flex justify-end gap-2">
                                <Button
                                    size="sm"
                                    styled="outlined"
                                    disabled={sending}
                                    onclick={() => {
                                        addDraft.discard();
                                        addOpen = false;
                                    }}>{text.cancel}</Button
                                >
                                <Button size="sm" disabled={controlsOff || !canAdd || !addFits} onclick={saveNew}
                                    ><span data-memory-fact-add-save>{text.add}</span></Button
                                >
                            </div>
                        </fieldset>
                    {/if}

                    <div class={`flex min-w-0 flex-col pb-1 ${SECTION_STACK_GAP}`} bind:this={factList}>
                        {#if !rendered.length}
                            <p class="text-textcolor2">{facts.length ? text.emptyFilter : text.empty}</p>
                        {:else if pageFilter}
                            {#each visibleRoleGroups as group (group.role)}
                                {#if group.rows.length}
                                    <section
                                        class="flex min-w-0 flex-col gap-2"
                                        data-memory-fact-role-group={group.role}
                                    >
                                        <h3 class={SECTION_HEADING}>{text.roleGroups[group.role]}</h3>
                                        <ul class={DIVIDED_LIST}>
                                            {#each group.rows as fact (fact.id)}{@render factRow(fact)}{/each}
                                        </ul>
                                    </section>
                                {/if}
                            {/each}
                        {:else if filter === "all"}
                            {#each factGroups as group (group.visibility)}
                                {#if group.rows.length}
                                    <section
                                        class="flex min-w-0 flex-col gap-2"
                                        data-memory-fact-group={group.visibility}
                                    >
                                        <h3 class={SECTION_HEADING}>{text.groups[group.visibility]} ({group.count})</h3>
                                        <ul class={DIVIDED_LIST}>
                                            {#each group.rows as fact (fact.id)}{@render factRow(fact)}{/each}
                                        </ul>
                                    </section>
                                {/if}
                            {/each}
                        {:else}
                            <ul class={DIVIDED_LIST}>
                                {#each visibleFacts as fact (fact.id)}{@render factRow(fact)}{/each}
                            </ul>
                        {/if}
                    </div>
                    {#if rendered.length > shown}
                        <Button
                            size="sm"
                            styled="outlined"
                            className="self-start"
                            onclick={() => (shown += ROWS_AT_ONCE)}
                            >{panelText.showMore(rendered.length - shown)}</Button
                        >
                    {/if}
                {/if}
            {/snippet}
        </MemoryTwoPane>
    {/if}
</div>
