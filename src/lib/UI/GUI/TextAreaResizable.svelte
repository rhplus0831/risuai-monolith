<script lang="ts">
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { onDestroy, onMount, tick, untrack } from "svelte";
    import { Maximize2Icon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { hotkeyMatches } from "src/ts/hotkey";
    import { hasAnyHotkeyModifier } from "src/ts/hotkeyModifiers";
    import { isImeComposing } from "src/ts/ime";
    import { closePopupEditorSession, isPopupEditorSessionCurrent } from "src/ts/stores.svelte";
    import {
        startPopupEditorSession,
        canApplyPopupEditorResult,
        finishPopupEditorSession,
        popupEditorSessionValue,
    } from "src/ts/popupEditorSession.svelte";

    /**
     * A textarea that grows with its text, or with `stableHeight` keeps a fixed height and scrolls. The popup editor
     * (button and hotkey) is opt-in with `popupEditor`. Its text is written back only while the value is the one it
     * opened with and the session is still current; a value change while it is open, or the unmount, closes it
     * unwritten. A retained message draft also takes the current popup text when streaming remounts its row.
     */

    let textarea: HTMLTextAreaElement = $state();
    let previousScrollHeight = 0;
    let resizeRequest = 0;
    let popupEditorRun = 0;
    let activePopupEditorSessionId: number | null = null;
    let initialPopupValue: string;
    interface Props {
        value?: string;
        popupEditor?: boolean;
        popupLanguage?: string;
        onchange?: () => void;
        stableHeight?: boolean;
        readonly?: boolean;
        retainPopupDraftOnUnmount?: boolean;
        /** The popup editor closed with changed text and kept it as this unsaved editor draft. */
        onPopupUnsaved?: (draftId: number) => void;
        ariaLabel?: string;
    }

    let {
        value = $bindable(""),
        popupEditor = false,
        popupLanguage = "markdown",
        onchange = () => {},
        stableHeight = false,
        readonly = false,
        retainPopupDraftOnUnmount = false,
        onPopupUnsaved,
        ariaLabel = language.input,
    }: Props = $props();

    function resize() {
        if (!textarea || stableHeight) return;
        textarea.style.height = "0px"; // Reset the textarea height
        textarea.style.height = `calc(${textarea.scrollHeight}px + 1rem)`; // Set the new height
    }

    function handleInput() {
        if (!textarea || stableHeight) return;
        if (textarea.scrollHeight !== previousScrollHeight) {
            previousScrollHeight = textarea.scrollHeight;
            resize();
        }
    }

    async function openPopupEditor() {
        if (!popupEditor) return;
        const run = ++popupEditorRun;
        const initialValue = value;
        const current = () => run === popupEditorRun && value === initialValue;
        const handle = startPopupEditorSession(value, popupLanguage, undefined, () => readonly, {
            label: ariaLabel,
            opener: textarea,
            canAccept: current,
            hasBaselineChanged: () => value !== initialValue,
            onUnsaved: () => onPopupUnsaved?.(handle.draftId),
        });
        activePopupEditorSessionId = handle.id;
        initialPopupValue = initialValue;
        const result = await handle.closed;
        let committed = false;
        try {
            if (
                result.reason !== "accept" ||
                !canApplyPopupEditorResult(result) ||
                !current() ||
                readonly ||
                !isPopupEditorSessionCurrent(handle.id)
            )
                return;
            value = result.value;
            await tick();
            if (run !== popupEditorRun || readonly || value !== result.value || !isPopupEditorSessionCurrent(handle.id))
                return;
            onchange();
            resize();
            committed = true;
        } finally {
            finishPopupEditorSession(result, committed);
            if (activePopupEditorSessionId === handle.id) activePopupEditorSessionId = null;
        }
    }

    $effect.pre(() => {
        const currentValue = value;
        untrack(() => {
            if (activePopupEditorSessionId !== null && currentValue !== initialPopupValue) {
                closePopupEditorSession(activePopupEditorSessionId, "invalidate");
            }
        });
    });

    onMount(() => {
        resize();
    });

    onDestroy(() => {
        popupEditorRun += 1;
        resizeRequest += 1;
        if (activePopupEditorSessionId !== null) {
            const text = popupEditorSessionValue(activePopupEditorSessionId);
            // Message bindings are retained draft buffers; no persistence callback runs during teardown.
            if (retainPopupDraftOnUnmount && value === initialPopupValue && text !== undefined) {
                value = text;
            }
            closePopupEditorSession(activePopupEditorSessionId, "unmount");
            activePopupEditorSessionId = null;
        }
    });

    $effect(() => {
        void value;
        void stableHeight;
        const request = ++resizeRequest;
        void tick().then(() => {
            if (request !== resizeRequest || !textarea) return;
            previousScrollHeight = textarea.scrollHeight;
            resize();
        });
    });
</script>

<div class="relative w-full">
    <textarea
        aria-label={ariaLabel}
        {readonly}
        bind:this={textarea}
        oninput={handleInput}
        onkeydown={(e) => {
            const hotkeyModifierOptions = {
                useLegacyMacOSCtrlHotkeys: settings.ui.useLegacyMacOSCtrlHotkeys ?? false,
            };
            if (
                popupEditor &&
                !isImeComposing(e) &&
                hasAnyHotkeyModifier(e, hotkeyModifierOptions) &&
                hotkeyMatches(
                    settings.hotkeys.find((hk) => hk.action === "popupEditor"),
                    e,
                    hotkeyModifierOptions,
                )
            ) {
                e.preventDefault();
                void openPopupEditor();
            }
        }}
        bind:value
        class="rounded-md p-2 text-textcolor bg-transparent resize-none border border-darkborderc w-full message-edit-area"
        class:pr-10={popupEditor}
        class:overflow-y-auto={stableHeight}
        class:overflow-y-hidden={!stableHeight}
        style:height={stableHeight ? "16rem" : undefined}
        style:min-height={stableHeight ? "12rem" : undefined}
        style:max-height={stableHeight ? "60vh" : undefined}
        style:font-size="{0.875 * (settings.ui.zoomsize / 100)}rem"
        style:line-height="{(settings.ui.lineHeight ?? 1.25) * (settings.ui.zoomsize / 100)}rem"></textarea>

    {#if popupEditor}
        <button
            type="button"
            class="absolute right-1 top-1 z-60 flex h-7 w-7 items-center justify-center rounded-md text-textcolor2 transition-colors hover:bg-darkbutton hover:text-textcolor focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-borderc"
            aria-label={language.hotkeyDesc.popupEditor}
            title={language.hotkeyDesc.popupEditor}
            onclick={() => void openPopupEditor()}
        >
            <Maximize2Icon size={16} />
        </button>
    {/if}
</div>
