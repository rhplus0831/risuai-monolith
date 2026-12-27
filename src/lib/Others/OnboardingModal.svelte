<script lang="ts">
    import { CheckIcon, CompassIcon, XIcon } from "@lucide/svelte";
    import { tick, untrack } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import { language } from "src/lang";
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
    import {
        applyOnboardingAnswers,
        getActiveOnboarding,
        getOptionValue,
        isQuestionAnswered,
        markOnboardingDone,
        onboardingActionAttr,
        onboardingVarModeAttr,
        onboardingVarNameAttr,
        onboardingVarValueAttr,
        parseMultipleValue,
        readFormAnswers,
        readOnboardingVar,
        toggleMultipleValue,
    } from "src/ts/onboarding";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { parseOnboardingHTML } from "src/ts/parser/parser.svelte";
    import { setChatVarOf } from "src/ts/parser/chatVar.svelte";
    import { holdsClosedMedia } from "src/ts/parser/remoteMedia";
    import { mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";
    import { type ClientCharacter, selectedCharacter } from "src/ts/storage/characterStore.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { type ChatRef, currentChatRef, findChat } from "src/ts/storage/chatStore.svelte";
    import type { character, OnboardingQuestion } from "src/ts/storage/database.svelte";
    import { onboardingModalStore, ReloadGUIPointer, SafeModeStore } from "src/ts/stores.svelte";
    import type { DeepReadonly } from "../../../shared/readonly.ts";
    import Button from "../UI/GUI/Button.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";

    interface Props {
        /** Shows the creator's draft on the head character without touching any chat. */
        preview?: boolean;
        onclose?: () => void;
    }

    let { preview = false, onclose }: Props = $props();

    const chatRef = $derived<ChatRef | null>(preview ? null : currentChatRef());
    const char = $derived.by((): DeepReadonly<character | ClientCharacter> | undefined => {
        const current = preview ? selectedCharacter() : effectiveCharacter(chatRef ?? undefined);
        return current?.type === "character" ? current : undefined;
    });
    const activeChat = $derived(chatRef ? findChat(chatRef) : undefined);
    const onboarding = $derived(preview ? char?.onboarding : getActiveOnboarding(char));
    const questions = $derived(onboarding?.questions?.filter((q) => q.varName) ?? []);
    const htmlBlockedBySafeMode = $derived(onboarding?.mode === "html" && $SafeModeStore);
    const fullCustom = $derived(onboarding?.mode === "html" && !!onboarding?.fullCustomHTML && !htmlBlockedBySafeMode);

    // Form answers are staged in a SvelteMap (safe for prototype keys like constructor/__proto__)
    // and only written to the chat on Done, so Skip leaves the chat untouched.
    // HTML mode writes directly to the chat (except in preview) so live CBS updates immediately.
    const answers = new SvelteMap<string, string>();
    const answerSnapshot = $derived(
        Object.assign(Object.create(null), Object.fromEntries(answers)) as Record<string, string>,
    );
    let renderedHTML = $state("");
    let htmlContainer: HTMLDivElement | undefined = $state();
    let scrollContainer: HTMLDivElement | undefined = $state();
    let showRequiredError = $state(false);
    let hasCustomCloseAction = $state(false);
    let renderSeq = 0;
    let shouldFillInputs = false;
    let lastSyncedContainer: HTMLDivElement | undefined;

    const missingRequired = $derived(
        onboarding?.mode === "form" && questions.some((q) => q.required && !isQuestionAnswered(q, answerSnapshot)),
    );
    const gate = $derived(holdsClosedMedia(renderedHTML) ? mediaGate(chatRef?.chaId ?? char?.chaId) : undefined);

    $effect(() => {
        if (htmlContainer && renderedHTML && gate) {
            return openMedia(htmlContainer, gate);
        }
    });

    // Re-sync selected state and custom close action detection after render or keyed remount.
    $effect(() => {
        const container = htmlContainer;
        void renderedHTML;
        void activeChat?.scriptstate;
        if (!container || htmlBlockedBySafeMode) {
            lastSyncedContainer = undefined;
            hasCustomCloseAction = false;
            return;
        }
        const remounted = container !== lastSyncedContainer;
        lastSyncedContainer = container;
        const fill = shouldFillInputs || remounted;
        shouldFillInputs = false;
        syncHTMLState(fill);
        hasCustomCloseAction = !!container.querySelector(
            `[${onboardingActionAttr}="done"], [${onboardingActionAttr}="close"], [${onboardingActionAttr}="skip"]`,
        );
    });

    // Reset staged form answers only when the chat, preview flag, or onboarding definition changes.
    $effect(() => {
        const currentOnboarding = onboarding;
        const targetChatRef = chatRef;
        const isPreview = preview;
        void targetChatRef?.chaId;
        void targetChatRef?.chatId;
        if (!currentOnboarding) {
            answers.clear();
            return;
        }
        const currentQuestions = currentOnboarding.questions?.filter((q) => q.varName) ?? [];
        untrack(() => {
            answers.clear();
            if (!isPreview) {
                for (const [varName, value] of Object.entries(readFormAnswers(currentQuestions, targetChatRef))) {
                    answers.set(varName, value);
                }
            }
        });
    });

    $effect(() => {
        if (!onboarding || !char) {
            renderSeq++;
            renderedHTML = "";
            return;
        }
        const mode = onboarding.mode;
        const html = onboarding.html ?? "";
        const targetChar = char;
        const targetChatRef = chatRef;
        const safeMode = $SafeModeStore;
        void $ReloadGUIPointer;
        void cssImportTrust.cssImportPolicyVersion;
        untrack(() => {
            if (mode === "html" && !safeMode) {
                void renderHTML(html, targetChar, targetChatRef);
            } else {
                renderSeq++;
                renderedHTML = "";
            }
        });
    });

    async function renderHTML(
        html: string,
        targetChar: DeepReadonly<character | ClientCharacter>,
        targetChatRef: ChatRef | null,
    ) {
        const seq = ++renderSeq;
        const savedScrollTop = scrollContainer?.scrollTop ?? 0;
        let nextHTML = "";
        try {
            nextHTML = await parseOnboardingHTML(html, targetChar, { chatRef: targetChatRef });
        } catch {
            nextHTML = "";
        }
        if (seq !== renderSeq) {
            return;
        }
        shouldFillInputs = true;
        renderedHTML = nextHTML;
        await tick();
        if (seq !== renderSeq) {
            return;
        }
        if (scrollContainer) {
            scrollContainer.scrollTop = savedScrollTop;
        }
    }

    function getBoundElements(): HTMLElement[] {
        if (!htmlContainer) {
            return [];
        }
        return Array.from(htmlContainer.querySelectorAll<HTMLElement>(`[${onboardingVarNameAttr}]`));
    }

    function isFormControl(el: Element): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
        return el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
    }

    function getCurrentValue(varName: string): string | undefined {
        if (preview) {
            return answers.get(varName);
        }
        return readOnboardingVar(varName, chatRef);
    }

    function writeHTMLVar(varName: string, value: string) {
        answers.set(varName, value);
        if (!preview && chatRef) {
            setChatVarOf(chatRef, varName, value);
        }
    }

    /**
     * Marks clickable choices whose value matches the current variable with `x-risu-selected`
     * (matching `.selected` in creator `<style>`). When `fillInputs` is set, form controls are
     * also filled from the current values.
     */
    function syncHTMLState(fillInputs: boolean) {
        for (const el of getBoundElements()) {
            const varName = el.getAttribute(onboardingVarNameAttr);
            if (!varName) {
                continue;
            }
            const current = getCurrentValue(varName);
            if (isFormControl(el)) {
                if (!fillInputs || current === undefined) {
                    continue;
                }
                if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
                    const onValue =
                        el.getAttribute(onboardingVarValueAttr) ?? (el.type === "checkbox" ? "1" : el.value);
                    el.checked = current === onValue;
                } else {
                    el.value = current;
                }
                continue;
            }
            const targetVal = el.getAttribute(onboardingVarValueAttr) ?? "";
            const isToggle = el.getAttribute(onboardingVarModeAttr) === "toggle";
            const selected =
                current !== undefined &&
                (isToggle ? parseMultipleValue(current).includes(targetVal) : current === targetVal);
            el.classList.toggle("x-risu-selected", selected);
        }
    }

    function onHTMLClick(e: MouseEvent) {
        const rawTarget = e.target as Element | null;
        const varTarget = rawTarget?.closest?.(`[${onboardingVarNameAttr}]`);
        const actionTarget = rawTarget?.closest?.(`[${onboardingActionAttr}]`);

        let updatedVar = false;
        if (varTarget && htmlContainer?.contains(varTarget) && !isFormControl(varTarget)) {
            e.preventDefault();
            const varName = varTarget.getAttribute(onboardingVarNameAttr);
            if (varName) {
                const varValue = varTarget.getAttribute(onboardingVarValueAttr) ?? "";
                if (varTarget.getAttribute(onboardingVarModeAttr) === "toggle") {
                    writeHTMLVar(varName, toggleMultipleValue(getCurrentValue(varName), varValue));
                } else {
                    writeHTMLVar(varName, varValue);
                }
                updatedVar = true;
            }
        }

        if (actionTarget && htmlContainer?.contains(actionTarget)) {
            const action = actionTarget.getAttribute(onboardingActionAttr)?.toLowerCase();
            if (action === "done") {
                e.preventDefault();
                finish();
                return;
            }
            if (action === "skip") {
                e.preventDefault();
                skip();
                return;
            }
            if (action === "close") {
                e.preventDefault();
                close();
                return;
            }
        }

        if (updatedVar && char) {
            if (!preview) {
                $ReloadGUIPointer += 1;
                syncHTMLState(false);
            } else {
                syncHTMLState(false);
                void renderHTML(onboarding?.html ?? "", char, chatRef);
            }
        }
    }

    function applyFormControlValue(target: Element): boolean {
        if (!isFormControl(target) || !target.hasAttribute(onboardingVarNameAttr)) {
            return false;
        }
        const varName = target.getAttribute(onboardingVarNameAttr);
        if (!varName) {
            return false;
        }
        const fixedValue = target.getAttribute(onboardingVarValueAttr);
        if (target instanceof HTMLInputElement && target.type === "checkbox") {
            writeHTMLVar(varName, target.checked ? (fixedValue ?? "1") : "0");
        } else if (target instanceof HTMLInputElement && target.type === "radio") {
            if (target.checked) {
                writeHTMLVar(varName, fixedValue ?? target.value);
            }
        } else {
            writeHTMLVar(varName, target.value);
        }
        return true;
    }

    function onHTMLInput(e: Event) {
        const target = e.target as Element;
        if (!applyFormControlValue(target)) {
            return;
        }
        syncHTMLState(false);
    }

    function onHTMLChange(e: Event) {
        const target = e.target as Element;
        if (!applyFormControlValue(target) || !char) {
            return;
        }
        if (!preview) {
            $ReloadGUIPointer += 1;
            syncHTMLState(false);
        } else {
            syncHTMLState(false);
            void renderHTML(onboarding?.html ?? "", char, chatRef);
        }
    }

    function selectSingle(question: DeepReadonly<OnboardingQuestion>, value: string) {
        answers.set(question.varName, value);
    }

    function toggleMultiple(question: DeepReadonly<OnboardingQuestion>, value: string) {
        answers.set(question.varName, toggleMultipleValue(answers.get(question.varName), value));
    }

    function close() {
        if (onclose) {
            onclose();
            return;
        }
        onboardingModalStore.open = false;
    }

    function skip() {
        if (!preview && chatRef) {
            markOnboardingDone(chatRef);
            $ReloadGUIPointer += 1;
        }
        close();
    }

    function finish() {
        if (missingRequired) {
            showRequiredError = true;
            return;
        }
        if (!preview && chatRef) {
            if (onboarding?.mode === "html") {
                markOnboardingDone(chatRef);
            } else {
                applyOnboardingAnswers(chatRef, answerSnapshot);
            }
            $ReloadGUIPointer += 1;
        }
        close();
    }
</script>

<svelte:window
    onkeydown={(e) => {
        if (e.key === "Escape") {
            close();
        }
    }}
/>

{#snippet choice(selected: boolean, multiple: boolean, label: string, onclick: () => void)}
    <button
        type="button"
        class="flex items-center gap-3 w-full text-left px-3 py-2.5 rounded-md border transition-colors {selected
            ? 'border-borderc bg-selected text-textcolor'
            : 'border-darkborderc bg-textcolor/5 text-textcolor/80 hover:bg-textcolor/10'}"
        role={multiple ? "checkbox" : "radio"}
        aria-checked={selected}
        {onclick}
    >
        <span
            class="shrink-0 w-4 h-4 flex items-center justify-center border transition-colors {multiple
                ? 'rounded-sm'
                : 'rounded-full'} {selected ? 'border-textcolor bg-textcolor text-bgcolor' : 'border-textcolor/40'}"
        >
            {#if selected}
                {#if multiple}
                    <CheckIcon size={12} strokeWidth={3} />
                {:else}
                    <span class="w-1.5 h-1.5 rounded-full bg-bgcolor"></span>
                {/if}
            {/if}
        </span>
        <span class="text-sm break-any">{label}</span>
    </button>
{/snippet}

{#if fullCustom}
    <div
        class="fixed inset-0 z-50 w-full h-dvh overflow-y-auto"
        role="presentation"
        bind:this={scrollContainer}
        onclick={(e) => {
            if (e.target === e.currentTarget) close();
        }}
    >
        {#key `${$ReloadGUIPointer} ${gate?.key}`}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
                class="chattext w-full min-h-full text-textcolor"
                bind:this={htmlContainer}
                onclick={onHTMLClick}
                oninput={onHTMLInput}
                onchange={onHTMLChange}
                onsubmit={(e) => e.preventDefault()}
            >
                {@html renderedHTML}
            </div>
        {/key}

        {#if preview}
            <button
                type="button"
                class="fixed top-4 right-4 z-[60] flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-darkbg/90 text-textcolor border border-darkborderc shadow-lg text-xs hover:bg-selected transition-colors"
                onclick={close}
                aria-label={language.onboardingClose}
            >
                <span>{language.preview}</span>
                <XIcon size={14} />
            </button>
        {/if}

        {#if !hasCustomCloseAction}
            <div
                class="fixed bottom-4 right-4 z-[60] flex items-center gap-2 p-2 rounded-lg bg-darkbg/90 border border-darkborderc shadow-xl"
            >
                <Button styled="outlined" size="sm" onclick={skip}>{language.onboardingSkip}</Button>
                <Button size="sm" onclick={finish}>{language.onboardingDone}</Button>
                <button
                    type="button"
                    class="text-textcolor/60 hover:text-textcolor p-1 transition-colors"
                    onclick={close}
                    aria-label={language.onboardingClose}
                >
                    <XIcon size={16} />
                </button>
            </div>
        {/if}
    </div>
{:else}
    <div
        class="fixed inset-0 z-50 bg-black/60 flex justify-center items-center p-4"
        role="presentation"
        onclick={(e) => {
            if (e.target === e.currentTarget) close();
        }}
    >
        <div class="bg-darkbg rounded-lg flex flex-col w-full max-w-2xl max-h-[90vh] overflow-hidden shadow-xl">
            <div class="flex items-center justify-between gap-2 px-5 py-3 border-b border-textcolor/10 shrink-0">
                <span class="flex items-center gap-2 min-w-0 text-base font-semibold text-textcolor/90">
                    <CompassIcon size={18} class="shrink-0" />
                    <span class="truncate">{onboarding?.title || char?.name || language.onboarding}</span>
                    {#if preview}
                        <span
                            class="shrink-0 px-2 py-0.5 rounded text-xs font-medium bg-textcolor/10 text-textcolor/60"
                        >
                            {language.preview}
                        </span>
                    {/if}
                </span>
                <button
                    type="button"
                    class="text-textcolor/50 hover:text-textcolor/90 transition-colors"
                    onclick={close}
                    aria-label={language.onboardingClose}
                >
                    <XIcon size={18} />
                </button>
            </div>

            <div class="overflow-y-auto flex-1 px-5 py-4 flex flex-col gap-5 break-any" bind:this={scrollContainer}>
                {#if !onboarding}
                    <p class="text-textcolor/40 text-sm">{language.noData}</p>
                {:else if htmlBlockedBySafeMode}
                    <p class="text-textcolor2 text-sm">{language.onboardingSafeModeDisabled}</p>
                {:else if onboarding.mode === "html"}
                    {#key `${$ReloadGUIPointer} ${gate?.key}`}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div
                            class="chattext prose max-w-full wrap-break-word text-textcolor"
                            class:prose-invert={$ColorSchemeTypeStore !== "light"}
                            bind:this={htmlContainer}
                            onclick={onHTMLClick}
                            oninput={onHTMLInput}
                            onchange={onHTMLChange}
                            onsubmit={(e) => e.preventDefault()}
                        >
                            {@html renderedHTML}
                        </div>
                    {/key}
                {:else}
                    {#if onboarding.description}
                        <p class="text-sm text-textcolor/70 whitespace-pre-wrap">{onboarding.description}</p>
                    {/if}
                    {#each questions as question (question.id)}
                        {@const invalid =
                            showRequiredError && question.required && !isQuestionAnswered(question, answerSnapshot)}
                        <section class="flex flex-col gap-2">
                            <div>
                                <h3 class="text-sm font-semibold text-textcolor/90">
                                    {question.title || question.varName}
                                    {#if question.required}
                                        <span class="text-draculared">*</span>
                                    {/if}
                                </h3>
                                {#if question.description}
                                    <p class="text-xs text-textcolor/50 mt-0.5 whitespace-pre-wrap">
                                        {question.description}
                                    </p>
                                {/if}
                            </div>
                            {#if question.type === "text"}
                                <TextInput
                                    size="sm"
                                    fullwidth
                                    placeholder={question.placeholder ?? ""}
                                    value={answers.get(question.varName) ?? ""}
                                    oninput={(e) => {
                                        answers.set(question.varName, (e.currentTarget as HTMLInputElement).value);
                                    }}
                                />
                            {:else}
                                <div
                                    class="flex flex-col gap-1.5"
                                    role={question.type === "single" ? "radiogroup" : "group"}
                                >
                                    {#each question.options as option}
                                        {@const value = getOptionValue(option)}
                                        {#if question.type === "multiple"}
                                            {@render choice(
                                                parseMultipleValue(answers.get(question.varName)).includes(value),
                                                true,
                                                option.label || value,
                                                () => toggleMultiple(question, value),
                                            )}
                                        {:else}
                                            {@render choice(
                                                answers.get(question.varName) === value,
                                                false,
                                                option.label || value,
                                                () => selectSingle(question, value),
                                            )}
                                        {/if}
                                    {/each}
                                </div>
                            {/if}
                            {#if invalid}
                                <span class="text-xs text-draculared">{language.onboardingRequiredMissing}</span>
                            {/if}
                        </section>
                    {/each}
                {/if}
            </div>

            <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-textcolor/10 shrink-0">
                <Button styled="outlined" size="sm" onclick={skip}>{language.onboardingSkip}</Button>
                <Button size="sm" onclick={finish} className={missingRequired ? "opacity-60" : ""}>
                    {language.onboardingDone}
                </Button>
            </div>
        </div>
    </div>
{/if}
