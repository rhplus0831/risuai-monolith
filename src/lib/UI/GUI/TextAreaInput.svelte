<script lang="ts">
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { textAreaSize, textAreaTextSize } from "src/ts/gui/guisize";
    import { onDestroy, tick, untrack } from "svelte";
    import { closePopupEditorSession, isPopupEditorSessionCurrent, popUpEditorStore } from "src/ts/stores.svelte";
    import {
        startPopupEditorSession,
        canApplyPopupEditorResult,
        finishPopupEditorSession,
        type PopupCloseReason,
    } from "src/ts/popupEditorSession.svelte";
    import { hotkeyMatches } from "src/ts/hotkey";
    import { hasAnyHotkeyModifier } from "src/ts/hotkeyModifiers";
    import { isImeComposing } from "src/ts/ime";
    import { language } from "src/lang";
    import { Maximize2Icon } from "@lucide/svelte";
    /**
     * The popup editor opens from the `popupEditor` hotkey, and from contextmenu or long-press while
     * `settings.ui.longPressToPopupEditor` is on, at every field height unless `popupEditor={false}`. `"auto"` shows
     * the expand button only for heights `32`, `36`, and `full`, or `default` while `$textAreaSize >= -2`; `true`
     * always shows it.
     *
     * Closing the popup writes its text to the binding, then, after the DOM flush, calls `onInput` and `onchange`.
     * A change of the value, of `popupEditorContext`, of the open run, or of the session,
     * or the field's unmount, drops the write-back; a value or context change while the popup is open also closes it.
     * Read-only close always preserves changed text without write-back. The optional callback receives it once on a
     * read-only close, a value or context change, or an unmount while the session still belongs to this field.
     * A field tied to a selected record passes the record's id as `popupEditorContext`: equal text alone cannot tell
     * which record the popup was opened for. Repeated rows also include a transient row identity in that context.
     */

    interface Props {
        size?: "xs" | "sm" | "md" | "lg" | "xl" | "default";
        autocomplete?: "on" | "off";
        readonly?: boolean;
        placeholder?: string;
        value: string;
        id?: string;
        padding?: boolean;
        margin?: "none" | "top" | "bottom" | "both";
        onInput?: any;
        fullwidth?: boolean;
        height?: "20" | "24" | "28" | "32" | "36" | "full" | "default";
        className?: string;
        optimaizedInput?: boolean;
        onchange?: (e: { currentTarget: HTMLTextAreaElement }) => void;
        popupLanguage?: string;
        popupMode?: typeof popUpEditorStore.mode;
        popupEditor?: boolean | "auto";
        popupEditorContext?: unknown;
        onPopupUnsaved?: (text: string) => void;
        /** A provider's, a plugin's or another text that can hold a key: the browser keeps no copy of it. */
        mayHoldKey?: boolean;
        ariaLabel?: string;
    }

    interface PopupSession {
        id: number;
        initialValue: string;
        initialContext: unknown;
        notify: (value: string, reason: PopupCloseReason) => void;
    }

    let {
        size = "default",
        autocomplete = "off",
        readonly = false,
        placeholder = "",
        value = $bindable(),
        id = undefined,
        padding = true,
        margin = "none",
        onInput = () => {},
        fullwidth = false,
        height = "default",
        className = "",
        optimaizedInput = true,
        onchange = () => {},
        popupLanguage = "markdown",
        popupMode,
        popupEditor = "auto",
        popupEditorContext = undefined,
        onPopupUnsaved,
        mayHoldKey = false,
        ariaLabel = undefined,
    }: Props = $props();
    let destroyed = false;
    let inpa = $state(0);
    let textareaDom: HTMLTextAreaElement = $state();
    let popupEditorRun = 0;
    let popupEditorContextRevision = 0;
    // svelte-ignore state_referenced_locally
    let lastPopupEditorContext = popupEditorContext;
    let activePopupEditorSession: PopupSession | null = null;

    const isPopupEditorButtonVisible = () =>
        popupEditor === true ||
        (popupEditor === "auto" &&
            (["32", "36", "full"].includes(height) || (height === "default" && $textAreaSize >= -2)));

    async function openPopupEditor() {
        if (popupEditor === false) return;
        const run = ++popupEditorRun;
        const initialValue = value;
        const initialContext = popupEditorContext;
        const initialContextRevision = popupEditorContextRevision;
        const notifyOwner = onPopupUnsaved;
        let notified = false;
        const notify = (text: string, reason: PopupCloseReason) => {
            // Supersession is retained centrally without notifying over the replacement editor.
            if (reason === "supersede" || notified || text === initialValue) return;
            notified = true;
            notifyOwner?.(text);
        };
        const fieldIsCurrent = () =>
            !destroyed &&
            run === popupEditorRun &&
            value === initialValue &&
            popupEditorContext === initialContext &&
            popupEditorContextRevision === initialContextRevision;
        const handle = startPopupEditorSession(initialValue, popupLanguage, popupMode, () => readonly, {
            label: ariaLabel || placeholder || undefined,
            opener: textareaDom,
            canAccept: fieldIsCurrent,
            hasBaselineChanged: () => popupEditorContext === initialContext && value !== initialValue,
            onUnsaved: notify,
            mayHoldKey,
            identity:
                initialContext !== undefined && (id || ariaLabel)
                    ? {
                          owner: "textarea",
                          lifetime: initialContext,
                          field: id || ariaLabel,
                      }
                    : undefined,
        });
        const session: PopupSession = { id: handle.id, initialValue, initialContext, notify };
        activePopupEditorSession = session;
        let committed = false;
        const result = await handle.closed;
        try {
            if (
                result.reason !== "accept" ||
                !canApplyPopupEditorResult(result) ||
                !fieldIsCurrent() ||
                readonly ||
                notified ||
                !isPopupEditorSessionCurrent(handle.id)
            ) {
                notify(result.value, result.reason);
                return;
            }
            value = result.value;
            // Flush the binding before change consumers read currentTarget's text.
            await tick();
            if (
                destroyed ||
                run !== popupEditorRun ||
                !isPopupEditorSessionCurrent(handle.id) ||
                value !== result.value ||
                popupEditorContext !== initialContext ||
                popupEditorContextRevision !== initialContextRevision ||
                readonly
            ) {
                notify(result.value, result.reason);
                return;
            }
            onInput();
            if (textareaDom) onchange({ currentTarget: textareaDom });
            committed = true;
        } finally {
            finishPopupEditorSession(result, committed);
            if (activePopupEditorSession === session) activePopupEditorSession = null;
        }
    }

    $effect.pre(() => {
        const currentValue = value;
        const context = popupEditorContext;
        untrack(() => {
            const session = activePopupEditorSession;
            if (session && (session.initialValue !== currentValue || session.initialContext !== context)) {
                closePopupEditorSession(session.id, "invalidate");
            }
        });
    });

    function handlePopupEditorKeyDown(e: KeyboardEvent) {
        const hotkeyModifierOptions = {
            useLegacyMacOSCtrlHotkeys: settings.ui.useLegacyMacOSCtrlHotkeys ?? false,
        };
        if (
            popupEditor !== false &&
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
    }

    function handlePopupEditorContextMenu(e: MouseEvent) {
        if (popupEditor !== false && settings.ui.longPressToPopupEditor) {
            e.preventDefault();
            void openPopupEditor();
        }
    }

    onDestroy(() => {
        destroyed = true;
        popupEditorRun += 1;
        if (activePopupEditorSession) {
            closePopupEditorSession(activePopupEditorSession.id, "unmount");
            activePopupEditorSession = null;
        }
    });

    // A real change of context, not a rerun with the same one (a refreshed record list), so a switch
    // away and back still invalidates the old write target.
    $effect.pre(() => {
        if (popupEditorContext === lastPopupEditorContext) return;
        lastPopupEditorContext = popupEditorContext;
        popupEditorContextRevision += 1;
    });
</script>

<div
    class={"risu-field border border-darkborderc relative n-scroll focus-within:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus-within:ring-borderc focus-within:ring-2 focus-within:outline-hidden transition-colors duration-200 z-20 focus-within:z-40" +
        (className ? " " + className : "")}
    class:text-sm={size === "sm" || (size === "default" && $textAreaTextSize === 1)}
    class:text-md={size === "md" || (size === "default" && $textAreaTextSize === 2)}
    class:text-lg={size === "lg" || (size === "default" && $textAreaTextSize === 3)}
    class:text-xl={size === "xl"}
    class:text-xs={size === "xs" || (size === "default" && $textAreaTextSize === 0)}
    class:w-full={fullwidth}
    class:h-20={height === "20" || (height === "default" && $textAreaSize === -5)}
    class:h-24={height === "24" || (height === "default" && $textAreaSize === -4)}
    class:h-28={height === "28" || (height === "default" && $textAreaSize === -3)}
    class:h-32={height === "32" || (height === "default" && $textAreaSize === -2)}
    class:h-36={height === "36" || (height === "default" && $textAreaSize === -1)}
    class:h-40={height === "default" && $textAreaSize === 0}
    class:h-44={height === "default" && $textAreaSize === 1}
    class:h-48={height === "default" && $textAreaSize === 2}
    class:h-52={height === "default" && $textAreaSize === 3}
    class:h-56={height === "default" && $textAreaSize === 4}
    class:h-60={height === "default" && $textAreaSize === 5}
    class:h-full={height === "full"}
    class:min-h-20={height === "20" || (height === "default" && $textAreaSize === -5)}
    class:min-h-24={height === "24" || (height === "default" && $textAreaSize === -4)}
    class:min-h-28={height === "28" || (height === "default" && $textAreaSize === -3)}
    class:min-h-32={height === "32" || (height === "default" && $textAreaSize === -2)}
    class:min-h-36={height === "36" || (height === "default" && $textAreaSize === -1)}
    class:min-h-40={height === "default" && $textAreaSize === 0}
    class:min-h-48={height === "default" && $textAreaSize === 1}
    class:min-h-56={height === "default" && $textAreaSize === 2}
    class:min-h-64={height === "default" && $textAreaSize === 3}
    class:min-h-72={height === "default" && $textAreaSize === 4}
    class:min-h-80={height === "default" && $textAreaSize === 5}
    class:mb-4={margin === "bottom"}
    class:mb-2={margin === "both"}
    class:mt-4={margin === "top"}
    class:mt-2={margin === "both"}
>
    <textarea
        class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto"
        class:px-4={padding}
        class:py-2={padding}
        class:pr-10={isPopupEditorButtonVisible()}
        aria-label={ariaLabel}
        {readonly}
        {autocomplete}
        {placeholder}
        {id}
        bind:this={textareaDom}
        bind:value
        oninput={(e) => {
            if (optimaizedInput) {
                if (inpa++ > 10) {
                    value = e.currentTarget.value;
                    inpa = 0;
                    onInput();
                }
            } else {
                value = e.currentTarget.value;
                onInput();
            }
        }}
        onchange={(e) => {
            // No write here: `bind:value` stored the text at each input. Chrome also fires this while the field leaves
            // the page, when the binding can already name the next preset's or character's text.
            if (optimaizedInput) onInput();
            onchange(e);
        }}
        onkeydown={handlePopupEditorKeyDown}
        oncontextmenu={handlePopupEditorContextMenu}></textarea>
    {#if isPopupEditorButtonVisible()}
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
