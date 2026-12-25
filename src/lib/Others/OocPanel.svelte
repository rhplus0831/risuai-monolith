<script lang="ts">
    import { SettingsIcon, XIcon } from "@lucide/svelte";
    import { untrack } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import { get } from "svelte/store";
    import { language } from "src/lang";
    import { alertConfirm, alertError, doingAlert, terminalNotice } from "src/ts/alert";
    import { topBindingLayer } from "src/ts/gui/dialogLayers";
    import { useEditorDraft } from "src/ts/gui/editorDrafts.svelte";
    import { keepClear } from "src/ts/gui/keepClear.svelte";
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
    import { messageSearchPanel } from "src/ts/messageSearch.svelte";
    import { closeOocPanel, oocPanel } from "src/ts/ooc/oocPanel.svelte";
    import {
        answerOocToggleOffer,
        oocToggleMap,
        oocToggleOfferHandled,
        oocToggleSuggestion,
        ownOocTexts,
        presetOocToggles,
        useOwnOocToggles,
    } from "src/ts/ooc/oocToggleSettings.svelte";
    import {
        askOoc,
        clearOocLog,
        captureOocRemoval,
        deleteOocExchange,
        oocAnchorExists,
        oocMessagesAfterAnchor,
        readOocSegments,
        readOocState,
        refreshOoc,
        retryOoc,
        stopOoc,
        toggleOocAttachment,
    } from "src/ts/ooc/oocSession.svelte";
    import { chatStatusKey, generatingChatKeys } from "src/ts/process/chatStatus.svelte";
    import { isLocalSend, localSends } from "src/ts/process/localSends";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import {
        currentChatRef,
        chatWindow,
        findChat,
        pinChat,
        ensureChatMetaLoaded,
        mergeChatMeta,
        type ChatRef,
    } from "src/ts/storage/chatStore.svelte";
    import { chatToggleDefinitions } from "src/ts/toggles/chatToggles.svelte";
    import { bookmarkListOpen, createSimpleCharacter } from "src/ts/stores.svelte";
    import { isPlainObject } from "../../../shared/valueKinds.ts";
    import OocToggleEditor from "../Setting/OocToggleEditor.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import ChatBody from "../ChatScreens/ChatBody.svelte";
    import RemoteMediaBanner from "../ChatScreens/RemoteMediaBanner.svelte";

    /**
     * The selected chat's OOC metadata thread. App keeps this component mounted after loading so
     * the draft survives a close; the wide panel leaves the chat beside it interactive.
     */
    let draft = $state("");
    let asking = $state.raw<{ target: ChatRef; text: string } | null>(null);
    useEditorDraft(() => {
        // While its answer is on the way, the chat's log holds the question too.
        const logged = asking?.text === draft && readOocState(asking.target).streamingExchangeId !== null;
        return { label: language.oocPanel.title, base: "", value: logged || !draft.trim() ? "" : draft };
    });
    let panel: HTMLDivElement | undefined = $state();
    let settingsFor = $state<string | null>(null);
    let settingsContainer: HTMLDivElement | undefined = $state();
    let settingsButton: HTMLButtonElement | undefined = $state();
    let settingsPopover: HTMLDivElement | undefined = $state();

    const ref = $derived(currentChatRef());
    $effect(() => {
        if (!oocPanel.open || !ref || !chatWindow(ref)?.omittedMeta.includes("oocLog")) return;
        const target = ref;
        untrack(() => void ensureChatMetaLoaded(target, ["oocLog"]).catch(alertError));
    });
    const rowScope = $derived(oocPanel.open && ref ? chatStatusKey(ref) : null);
    const chat = $derived(ref ? findChat(ref) : undefined);
    // The card the chat uses: a chat pinned to a character version renders with its snapshot's scripts and assets.
    const character = $derived(effectiveCharacter(ref));
    const simpleCharacter = $derived(createSimpleCharacter(character));
    const canEditToggles = $derived(!!ref && !!chat && !!character && character.type !== "group");
    const toggleDefinitions = $derived(canEditToggles ? chatToggleDefinitions(ref) : "");
    const presetToggles = $derived(ref && canEditToggles ? presetOocToggles(ref) : null);
    const ownToggles = $derived(isPlainObject(chat?.oocToggles));
    const settingsOpen = $derived(canEditToggles && ref && settingsFor === chatStatusKey(ref));
    const suggestion = $derived(
        presetToggles?.scope.presetId && !oocToggleOfferHandled(presetToggles.scope.presetId)
            ? oocToggleSuggestion(toggleDefinitions, chat?.oocToggles, presetToggles.map)
            : undefined,
    );
    $effect(() => {
        if (!oocPanel.open || !settingsOpen) settingsFor = null;
    });
    const session = $derived(ref ? readOocState(ref) : null);
    const oocLogOmitted = $derived(!!ref && !!chatWindow(ref)?.omittedMeta.includes("oocLog"));
    const segments = $derived(ref && chat ? readOocSegments(ref) : []);
    const hasEarlier = $derived(segments.some((segment) => !segment.current));
    // isChatBusy's default local-send read is synchronous; subscribe to that source here.
    const chatBusy = $derived(
        ref !== null && (isLocalSend(ref, $localSends) || generatingChatKeys().has(chatStatusKey(ref))),
    );
    const busyReason = $derived(
        session?.busy
            ? language.oocPanel.asking
            : chatBusy
              ? language.oocPanel.chatBusy
              : !draft.trim()
                ? language.oocPanel.emptyQuestion
                : "",
    );
    const anchorExists = $derived(ref ? oocAnchorExists(ref) : null);
    const messagesAfterAnchor = $derived(ref ? oocMessagesAfterAnchor(ref) : null);
    const notice = $derived(
        ref && chat && anchorExists === false
            ? language.oocPanel.anchorGone
            : ref && chat && (anchorExists === null || messagesAfterAnchor === null)
              ? language.oocPanel.anchorNotLoaded
              : session?.error?.kind === "oocMemoryAhead"
                ? language.oocPanel.memoryAhead
                : "",
    );
    const picks = $derived(
        oocLogOmitted
            ? []
            : (session?.picks ?? []).flatMap((id) => {
                  const exchange = chat?.oocLog?.[id];
                  return exchange ? [exchange] : [];
              }),
    );

    type BodyState = { translated: boolean; translating: boolean; retranslate: boolean; root?: HTMLElement | null };
    // Translation bindings survive text updates within the current open chat.
    const rowFlags = $derived.by(() => {
        rowScope;
        return {
            bodyStates: new Map<string, { question: BodyState; answer: BodyState }>(),
            expanded: new SvelteMap<string, boolean>(),
        };
    });

    $effect(() => {
        const { bodyStates, expanded } = rowFlags;
        if (rowScope === null) return;
        const segmentIds = new Set(segments.map(({ id }) => id));
        const exchangeIds = new Set(segments.flatMap(({ exchanges }) => exchanges.map(({ id }) => id)));
        for (const id of bodyStates.keys()) {
            if (!exchangeIds.has(id)) bodyStates.delete(id);
        }
        for (const id of expanded.keys()) {
            if (!segmentIds.has(id)) expanded.delete(id);
        }
    });

    function bodyState(id: string) {
        const value = rowFlags.bodyStates.get(id);
        if (value) return value;
        const created = $state({
            question: { translated: false, translating: false, retranslate: false },
            answer: { translated: false, translating: false, retranslate: false },
        });
        rowFlags.bodyStates.set(id, created);
        return created;
    }

    function chipLabel(question: string) {
        const text = question.replace(/\s+/g, " ").trim();
        return text.length > 48 ? `${text.slice(0, 48)}…` : text;
    }

    async function send() {
        const target = ref;
        const text = draft.trim();
        if (!target || !chat || character?.type === "group" || !text || session?.busy || chatBusy) return;
        const submitted = draft;
        const question = { target, text: submitted };
        asking = question;
        const result = await askOoc(target, text);
        if (asking === question) asking = null;
        // An error names an exchange only once the question is stored; until then the box holds the only copy.
        const stored = result.status === "done" || result.error.exchangeId !== undefined;
        // A late answer must not erase text edited while the question was in flight.
        if (stored && draft === submitted) draft = "";
    }

    function composerKeydown(event: KeyboardEvent) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void send();
        }
    }

    async function clearEarlier(target: ChatRef) {
        const release = pinChat(target);
        try {
            await ensureChatMetaLoaded(target, ["oocLog"]);
            const plan = captureOocRemoval(target);
            if (plan.ids.length === 0) return;
            if (await alertConfirm(language.oocPanel.clearConfirm)) await clearOocLog(plan);
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
        } finally {
            release();
        }
    }

    async function deleteExchange(target: ChatRef, id: string, question: string) {
        const release = pinChat(target);
        try {
            if (await alertConfirm(language.oocPanel.deleteConfirm(chipLabel(question)))) {
                await deleteOocExchange(target, id);
            }
        } finally {
            release();
        }
    }

    function toggleSettings() {
        const target = ref;
        if (!target || !findChat(target)) return;
        settingsFor = settingsOpen ? null : chatStatusKey(target);
    }

    /** Switching the chat's own toggles off deletes them, so texts typed there are named and asked about first. */
    async function switchOwnToggles(target: ChatRef, enabled: boolean) {
        const definitions = toggleDefinitions;
        const asked = new Set<string>();
        const release = pinChat(target);
        try {
            // Another device can add a text during the question, which is then asked about too.
            while (!enabled) {
                const lost = ownOocTexts(target, definitions).filter(([key]) => !asked.has(key));
                if (lost.length === 0) break;
                if (!(await alertConfirm(language.oocToggles.ownOffConfirm(lost.map(([, name]) => name))))) return;
                for (const [key] of lost) asked.add(key);
            }
            useOwnOocToggles(target, enabled);
        } finally {
            release();
        }
    }

    function closeSettingsOutside(event: PointerEvent) {
        // A press in the dialog that the settings opened answers it and leaves them open.
        if (doingAlert()) return;
        if (settingsOpen && event.target instanceof Node && !settingsContainer?.contains(event.target)) {
            // A field saves its text when it is left. Safari and Firefox report no change for one that is removed.
            const field = document.activeElement;
            if (field instanceof HTMLElement && settingsPopover?.contains(field)) field.blur();
            settingsFor = null;
        }
    }

    function closeOnEscape(event: KeyboardEvent) {
        if (!oocPanel.open || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
        if (
            messageSearchPanel.open ||
            get(bookmarkListOpen) ||
            doingAlert() ||
            get(terminalNotice) !== null ||
            topBindingLayer() !== null
        )
            return;
        if (event.target !== document.body && !(event.target instanceof Node && panel?.contains(event.target))) return;
        event.stopPropagation();
        event.preventDefault();
        if (settingsOpen && event.target instanceof Node && settingsPopover?.contains(event.target)) {
            settingsFor = null;
            settingsButton?.focus();
            return;
        }
        closeOocPanel();
    }
</script>

{#snippet body(text: string, role: "user" | "char", bindings: BodyState, streaming = false)}
    <div
        class="chattext prose max-w-none"
        class:prose-invert={$ColorSchemeTypeStore !== "light"}
        bind:this={bindings.root}
    >
        <ChatBody
            character={simpleCharacter}
            msgDisplay={text}
            {role}
            idx={-1}
            mediaRoot={bindings.root}
            {streaming}
            bind:translated={bindings.translated}
            bind:translating={bindings.translating}
            bind:retranslate={bindings.retranslate}
        />
    </div>
{/snippet}

<svelte:document onkeydowncapture={closeOnEscape} onpointerdowncapture={closeSettingsOutside} />

{#if oocPanel.open}
    <div
        bind:this={panel}
        class="fixed inset-y-0 right-0 z-30 flex h-full w-full flex-col border-l border-darkborderc bg-darkbg text-textcolor lg:w-[28rem]"
        role="dialog"
        aria-modal="false"
        aria-labelledby="ooc-panel-title"
        data-ooc-panel
    >
        <header class="shrink-0 border-b border-darkborderc p-3">
            <div class="flex items-center gap-2">
                <h2 id="ooc-panel-title" class="text-xl font-bold">{language.oocPanel.title}</h2>
                <div class="relative ml-auto" bind:this={settingsContainer}>
                    {#if canEditToggles && ref && chat && presetToggles}
                        {@const target = ref}
                        <button
                            type="button"
                            bind:this={settingsButton}
                            class="text-textcolor2 hover:text-textcolor"
                            title={language.oocToggles.settings}
                            aria-label={language.oocToggles.settings}
                            aria-expanded={!!settingsOpen}
                            aria-controls="ooc-toggle-settings"
                            onclick={toggleSettings}><SettingsIcon size={22} /></button
                        >
                        {#if settingsOpen}
                            <div
                                id="ooc-toggle-settings"
                                bind:this={settingsPopover}
                                class="absolute right-0 top-full z-10 mt-2 max-h-[60dvh] w-[min(24rem,calc(100vw-1.5rem))] overflow-y-auto rounded-md border border-darkborderc bg-darkbg p-3 shadow-lg"
                                role="region"
                                aria-label={language.oocToggles.settings}
                            >
                                <CheckInput
                                    name={language.oocToggles.own}
                                    bind:check={() => ownToggles, (enabled) => void switchOwnToggles(target, enabled)}
                                />
                                {#if ownToggles}
                                    <div class="mt-3">
                                        <!-- The editor keeps the chat it was opened for: the browser may store an edit
                                             while it removes the field, when `ref` already names the next chat. -->
                                        {#each [{ ...target }] as owner (chatStatusKey(owner))}
                                            <OocToggleEditor
                                                definitionsText={toggleDefinitions}
                                                value={oocToggleMap(chat.oocToggles)}
                                                onchange={(next, key) => {
                                                    if (!findChat(owner)) return;
                                                    // Only this toggle is sent, so those another device changed stay.
                                                    if (Object.hasOwn(next, key))
                                                        mergeChatMeta(owner, "oocToggles", { [key]: next[key] });
                                                    else mergeChatMeta(owner, "oocToggles", {}, [key]);
                                                }}
                                            />
                                        {/each}
                                    </div>
                                {:else}
                                    <p class="mt-3 text-xs text-textcolor2">
                                        {language.oocToggles.presetApplies(Object.keys(presetToggles.map).length)}
                                    </p>
                                {/if}
                            </div>
                        {/if}
                    {/if}
                </div>
                <button
                    class="text-textcolor2 hover:text-textcolor"
                    title={language.oocPanel.close}
                    aria-label={language.oocPanel.close}
                    onclick={closeOocPanel}
                >
                    <XIcon size={24} />
                </button>
            </div>
            {#if ref && chat && character?.type !== "group"}
                {@const target = ref}
                <div class="mt-3 flex flex-wrap gap-2 text-sm">
                    <button
                        class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected disabled:opacity-50"
                        disabled={session?.busy}
                        data-ooc-refresh
                        onclick={() => refreshOoc(target)}>{language.oocPanel.refresh}</button
                    >
                    <button
                        class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected disabled:opacity-50"
                        disabled={!hasEarlier || oocLogOmitted}
                        onclick={() => clearEarlier(target)}>{language.oocPanel.clearEarlier}</button
                    >
                </div>
                {#if suggestion && presetToggles}
                    {@const presetId = presetToggles.scope.presetId}
                    {@const key = suggestion.key}
                    <div class="mt-3 rounded-md border border-darkborderc p-2 text-sm" data-ooc-toggle-suggestion>
                        <p class="text-textcolor2">{language.oocToggles.suggestion(suggestion.label)}</p>
                        <div class="mt-2 flex flex-wrap gap-2">
                            <button
                                type="button"
                                class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected"
                                onclick={() => answerOocToggleOffer(target, presetId, key, true)}
                                >{language.oocToggles.forceOn}</button
                            >
                            <button
                                type="button"
                                class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected"
                                onclick={() => answerOocToggleOffer(target, presetId, key, false)}
                                >{language.oocToggles.notNow}</button
                            >
                        </div>
                    </div>
                {/if}
                {#if notice}
                    <p class="mt-2 text-xs text-textcolor2" role="status" data-ooc-notice>{notice}</p>
                {:else if chat.oocSegment && messagesAfterAnchor !== null}
                    <p class="mt-2 text-xs text-textcolor2" data-ooc-refresh-count>
                        {language.oocPanel.newMessages(messagesAfterAnchor)}
                    </p>
                {/if}
            {/if}
        </header>

        {#if !ref || !chat || !character || !session}
            <p class="p-3 text-xs text-textcolor2">{language.oocPanel.noChat}</p>
        {:else if character.type === "group"}
            <p class="p-3 text-xs text-textcolor2">{language.ooc.group}</p>
        {:else}
            {@const target = ref}
            <!-- A narrow panel covers the chat, and the question above it. -->
            <div class="shrink-0 lg:hidden"><RemoteMediaBanner chaId={target.chaId} /></div>
            <div class="min-h-0 flex-1 overflow-y-auto p-3">
                {#each segments as segment (`${chatStatusKey(target)}\u0000${segment.id}`)}
                    <section class="mb-4" data-ooc-segment={segment.id} data-ooc-current={segment.current}>
                        {#if segment.current}
                            <h3 class="mb-2 font-semibold">{language.oocPanel.currentSegment}</h3>
                        {:else}
                            <h3>
                                <button
                                    class="mb-2 w-full rounded-md border border-darkborderc p-2 text-left text-sm hover:bg-selected"
                                    aria-expanded={rowFlags.expanded.get(segment.id) ?? false}
                                    onclick={() =>
                                        rowFlags.expanded.set(segment.id, !rowFlags.expanded.get(segment.id))}
                                    >{language.oocPanel.earlierSegment(segment.exchanges.length)}</button
                                >
                            </h3>
                        {/if}
                        {#if segment.current || rowFlags.expanded.get(segment.id)}
                            {#each segment.exchanges as exchange (exchange.id)}
                                {@const { question: questionBody, answer: answerBody } = bodyState(exchange.id)}
                                {@const streaming = session.busy && session.streamingExchangeId === exchange.id}
                                {@const answer =
                                    !session.busy && exchange.answer !== undefined
                                        ? exchange.answer
                                        : session.streamingExchangeId === exchange.id && session.streamingText
                                          ? session.streamingText
                                          : exchange.answer}
                                <article
                                    class="mb-3 rounded-md border border-darkborderc p-3"
                                    data-ooc-exchange={exchange.id}
                                >
                                    <div class="min-w-0 break-words" data-ooc-question>
                                        <h4 class="mb-1 text-sm font-semibold text-textcolor2">
                                            {language.oocPanel.question}
                                        </h4>
                                        {@render body(exchange.question, "user", questionBody)}
                                    </div>
                                    <div class="mt-3 min-w-0 break-words" data-ooc-answer>
                                        <h4 class="mb-1 text-sm font-semibold text-textcolor2">
                                            {language.oocPanel.answer}
                                        </h4>
                                        {#if answer !== undefined}
                                            {@render body(answer, "char", answerBody, streaming)}
                                        {/if}
                                        {#if exchange.answer === undefined && !streaming}
                                            <p class="text-sm text-textcolor2">
                                                {segment.current && session.error?.exchangeId === exchange.id
                                                    ? session.error.message
                                                    : language.oocPanel.noAnswer}
                                            </p>
                                            {#if segment.current}
                                                <button
                                                    class="mt-2 rounded-md border border-darkborderc px-2 py-1 text-sm hover:bg-selected disabled:opacity-50"
                                                    disabled={session.busy || chatBusy}
                                                    data-ooc-retry
                                                    onclick={() => retryOoc(target, exchange.id)}
                                                    >{language.oocPanel.retry}</button
                                                >
                                            {/if}
                                        {:else if streaming && answer === undefined}
                                            <p class="text-sm text-textcolor2" role="status">
                                                {language.oocPanel.asking}
                                            </p>
                                        {/if}
                                    </div>
                                    <div class="mt-3 flex flex-wrap gap-2 text-sm">
                                        {#if exchange.answer !== undefined}
                                            <button
                                                class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected"
                                                onclick={() =>
                                                    navigator.clipboard.writeText(exchange.answer!).catch(() => {})}
                                                >{language.oocPanel.copyAnswer}</button
                                            >
                                        {/if}
                                        <button
                                            class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected"
                                            onclick={() => deleteExchange(target, exchange.id, exchange.question)}
                                            >{language.oocPanel.delete}</button
                                        >
                                        {#if !segment.current && exchange.answer !== undefined}
                                            <button
                                                class="rounded-md border border-darkborderc px-2 py-1 hover:bg-selected"
                                                class:bg-selected={session.picks.includes(exchange.id)}
                                                aria-pressed={session.picks.includes(exchange.id)}
                                                data-ooc-attach
                                                onclick={() => toggleOocAttachment(target, exchange.id)}
                                                >{language.oocPanel.attach}</button
                                            >
                                        {/if}
                                    </div>
                                </article>
                            {/each}
                        {/if}
                    </section>
                {/each}
            </div>

            <form
                class="shrink-0 border-t border-darkborderc p-3"
                onsubmit={(event) => {
                    event.preventDefault();
                    void send();
                }}
                {@attach keepClear}
            >
                {#if session.error && session.error.exchangeId === undefined}
                    <p class="mb-2 text-sm text-textcolor2" role="alert" data-ooc-notice>{session.error.message}</p>
                {/if}
                {#if picks.length}
                    <div class="mb-2 flex flex-wrap gap-2" data-ooc-chips>
                        {#each picks as exchange (exchange.id)}
                            <span
                                class="inline-flex max-w-full items-center gap-1 rounded-md border border-darkborderc bg-selected px-2 py-1 text-sm"
                                data-ooc-chip={exchange.id}
                            >
                                <span class="truncate">{chipLabel(exchange.question)}</span>
                                <button
                                    type="button"
                                    aria-label={language.oocPanel.removeAttachment(chipLabel(exchange.question))}
                                    title={language.oocPanel.removeAttachment(chipLabel(exchange.question))}
                                    onclick={() => toggleOocAttachment(target, exchange.id)}><XIcon size={16} /></button
                                >
                            </span>
                        {/each}
                    </div>
                {/if}
                <textarea
                    class="w-full resize-y rounded-md border border-darkborderc bg-transparent px-3 py-2 text-textcolor focus:border-borderc focus:outline-hidden focus:ring-2 focus:ring-borderc"
                    rows={3}
                    aria-label={language.oocPanel.placeholder}
                    placeholder={language.oocPanel.placeholder}
                    bind:value={draft}
                    onkeydown={composerKeydown}></textarea>
                <div class="mt-2 flex items-center gap-2">
                    {#if busyReason}
                        <p id="ooc-busy-reason" class="text-sm text-textcolor2" data-ooc-busy-reason>{busyReason}</p>
                    {/if}
                    {#if session.busy}
                        <button
                            type="button"
                            class="ml-auto rounded-md border border-darkborderc px-3 py-1 hover:bg-selected"
                            data-ooc-stop
                            onclick={() => stopOoc(target)}>{language.oocPanel.stop}</button
                        >
                    {:else}
                        <button
                            type="submit"
                            class="ml-auto rounded-md border border-darkborderc px-3 py-1 hover:bg-selected disabled:opacity-50"
                            disabled={!!busyReason}
                            aria-describedby={busyReason ? "ooc-busy-reason" : undefined}
                            data-ooc-send>{language.oocPanel.send}</button
                        >
                    {/if}
                </div>
            </form>
        {/if}
    </div>
{/if}
