<script lang="ts">
    import { onDestroy } from "svelte";
    import { settings, activePreset } from "src/ts/storage/settingsViews.svelte";
    import { parseToggleSyntax, type sidebarToggle, type sidebarToggleGroup } from "src/ts/util";
    import { language } from "src/lang";
    import type { PromptItem } from "src/ts/process/prompt";
    import { findChat, isActiveChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import Accordion from "../UI/Accordion.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import { getGlobalChatVar } from "src/ts/parser/chatVar.svelte";
    import { localSends } from "src/ts/process/localSends";
    import { chatToggleDefinitions, setChatToggle } from "src/ts/toggles/chatToggles.svelte";
    import { resolveGlobalChatVar, valueToggles } from "../../../shared/prompt/toggles.ts";
    import { compareTogglePreset, toggleValuesForChat } from "../../../shared/togglePresets.ts";
    import {
        applyTogglePreset,
        deleteTogglePreset,
        overwriteTogglePreset,
        renameTogglePreset,
        saveTogglePresetFromChat,
        unlinkTogglePreset,
    } from "src/ts/toggles/togglePresets.svelte";
    import { alertConfirm, alertInput } from "src/ts/alert";
    import { CircleAlertIcon, CopyPlusIcon, PencilIcon, SaveIcon, TrashIcon } from "@lucide/svelte";

    /**
     * The prompt toggles of `chatRef`'s chat, and its toggle preset link. A value resolves as the chat's value, then
     * the legacy global, then the toggle's kind default (`resolveGlobalChatVar`, `shared/prompt/toggles.ts`); a write
     * sets one key (`setChatToggle`, `src/ts/toggles/chatToggles.svelte.ts`).
     *
     * Every write goes to the chat its control was rendered for, and only while that chat is loaded and not trashed.
     * The controls are rebuilt for another chat and hold a frozen copy of their own chat's ref: the browser may commit
     * an edit while it removes them, when `chatRef` already names the next chat. The preset actions capture `chatRef`
     * at their start, and after a dialog they act only if that chat still takes writes and the panel is still mounted.
     */

    interface Props {
        chatRef: ChatRef | null;
        presets?: boolean;
    }

    let { chatRef, presets = true }: Props = $props();

    let mounted = true;
    onDestroy(() => {
        mounted = false;
    });

    // One item, so the keyed block below rebuilds its controls per chat. A `{#key}` would hand them the live prop.
    const targets = $derived([chatRef ? { chaId: chatRef.chaId, chatId: chatRef.chatId } : null]);
    const chat = $derived(chatRef ? findChat(chatRef) : undefined);
    const loaded = $derived(chat !== undefined);
    const definitionsText = $derived(chatToggleDefinitions(chatRef));
    const definitions = $derived(parseToggleSyntax(definitionsText));
    const hasValueToggles = $derived(valueToggles(definitions).length > 0);
    const valueOf = (key: string) =>
        chatRef
            ? resolveGlobalChatVar(key, chat?.GLGlobalVariables, settings.globalChatVariables, definitionsText)
            : getGlobalChatVar(key);
    const linkedId = $derived(chat?.togglePresetId ?? "");
    const savedPresets = $derived(settings.togglePresets ?? []);
    const linkedPreset = $derived(savedPresets.find((preset) => preset.id === linkedId));
    const comparison = $derived(
        presets && linkedPreset ? compareTogglePreset(linkedPreset, definitionsText, valueOf) : undefined,
    );
    const differing = $derived(new Set(comparison?.differing ?? []));
    const presetState = $derived(
        !linkedId
            ? ""
            : !linkedPreset
              ? language.togglePresets.deleted
              : comparison?.hasMismatch
                ? language.togglePresets.mismatch
                : comparison?.hasDifference
                  ? language.togglePresets.edited
                  : "",
    );

    /** Whether the chat takes writes: loaded and not trashed (`findChat` still returns a trashed chat). */
    const isWritable = (ref: ChatRef) => findChat(ref) !== undefined && isActiveChat(ref);

    async function selectPreset(event: Event & { currentTarget: HTMLSelectElement }) {
        const select = event.currentTarget;
        const previous = linkedId;
        const id = select.value;
        const ref = chatRef;
        if (!ref || !isWritable(ref)) {
            select.value = previous;
            return;
        }
        if (id === "") {
            unlinkTogglePreset(ref);
            return;
        }
        const preset = savedPresets.find((entry) => entry.id === id);
        if (!preset) {
            select.value = previous;
            return;
        }
        const { name } = preset;
        const changesValues = Object.entries(toggleValuesForChat(preset, definitionsText)).some(
            ([key, value]) => value !== valueOf(key),
        );
        if (changesValues && !(await alertConfirm(language.togglePresets.applyConfirm(name)))) {
            select.value = previous;
            return;
        }
        // Resolve again inside the operation: the record may have been removed during the dialog.
        if (!mounted || !isWritable(ref) || !applyTogglePreset(ref, id)) {
            select.value = previous;
        }
    }

    async function savePreset(asNew = false) {
        const ref = chatRef;
        if (!ref || !isWritable(ref)) return;
        if (!asNew && linkedPreset) {
            const { id, name } = linkedPreset;
            if ((await alertConfirm(language.togglePresets.overwriteConfirm(name))) && mounted && isWritable(ref)) {
                overwriteTogglePreset(ref, id);
            }
        } else {
            const name = await alertInput(language.togglePresets.namePrompt);
            if (name && mounted && isWritable(ref)) saveTogglePresetFromChat(ref, name);
        }
    }

    async function renamePreset() {
        const ref = chatRef;
        if (!ref || !isWritable(ref) || !linkedPreset) return;
        const { id, name } = linkedPreset;
        const nextName = await alertInput(language.togglePresets.namePrompt, [], name);
        if (nextName && mounted && isWritable(ref)) renameTogglePreset(id, nextName);
    }

    async function removePreset() {
        const ref = chatRef;
        if (!ref || !isWritable(ref) || !linkedPreset) return;
        const { id, name } = linkedPreset;
        if ((await alertConfirm(language.removeConfirm + name)) && mounted && isWritable(ref)) deleteTogglePreset(id);
    }

    /**
     * Writes to the control's own chat. Checks it at event time: it may have unloaded or gone to the trash since
     * rendering. An edit committed while the panel unmounts is still saved there.
     */
    function write(ref: ChatRef | null, key: string, value: string) {
        if (ref && isWritable(ref)) {
            setChatToggle(ref, key, value);
        }
    }

    // Typed text that still waits to be written, with the chat and key it was typed for.
    let typed: { ref: ChatRef | null; key: string; value: string; timer: ReturnType<typeof setTimeout> } | null = null;

    function flushTyped() {
        if (!typed) return;
        const { ref, key, value, timer } = typed;
        clearTimeout(timer);
        typed = null;
        write(ref, key, value);
    }

    /** Writes typed text at the next pause: the page or the panel can go away before the field is left. */
    function writeSoon(ref: ChatRef | null, key: string, value: string) {
        if (typed && (typed.ref !== ref || typed.key !== key)) flushTyped();
        clearTimeout(typed?.timer);
        typed = { ref, key, value, timer: setTimeout(flushTyped, 300) };
    }

    /** The field was left: writes its text now, so that nothing waits to be written over a later change. */
    function writeText(ref: ChatRef | null, key: string, value: string) {
        writeSoon(ref, key, value);
        flushTyped();
    }

    // The registry takes a send before the send saves the chat.
    onDestroy(localSends.subscribe(flushTyped));
    // A microtask later: `$state` read in a teardown is from before the update that closes the panel.
    onDestroy(() => queueMicrotask(flushTyped));
    // In the capture phase, so the save loop's own listeners find the text already queued.
    $effect(() => {
        window.addEventListener("beforeunload", flushTyped, true);
        window.addEventListener("pagehide", flushTyped, true);
        return () => {
            window.removeEventListener("beforeunload", flushTyped, true);
            window.removeEventListener("pagehide", flushTyped, true);
        };
    });

    const jailbreakToggleToken = "{{jbtoggled}}";
    const usesJailbreakToggle = (value?: string) => typeof value === "string" && value.includes(jailbreakToggleToken);
    const templateUsesJailbreakToggle = (template: PromptItem[]) =>
        template.some((item) => {
            if (item.type === "jailbreak") {
                return true;
            }
            if ("text" in item && usesJailbreakToggle(item.text)) {
                // plain, jailbreak, cot
                return true;
            }
            if ("innerFormat" in item && usesJailbreakToggle(item.innerFormat)) {
                // persona, description, lorebook, postEverything, memory
                return true;
            }
            if ("defaultText" in item && usesJailbreakToggle(item.defaultText)) {
                // author note
                return true;
            }
            return false;
        });

    let hasJailbreakPrompt = $derived.by(() => {
        const template = activePreset.promptTemplate;
        if (!template) {
            return (activePreset.jailbreak ?? "").trim().length > 0;
        }
        return templateUsesJailbreakToggle(template);
    });

    let groupedToggles = $derived.by(() => {
        let groupOpen = false;
        // group toggles together between group ... groupEnd
        return definitions.reduce<sidebarToggle[]>((acc, toggle) => {
            if (toggle.type === "group") {
                groupOpen = true;
                acc.push({ ...toggle, children: [] });
            } else if (toggle.type === "groupEnd") {
                groupOpen = false;
            } else if (groupOpen) {
                (acc.at(-1) as sidebarToggleGroup).children.push(toggle);
            } else {
                acc.push(toggle);
            }
            return acc;
        }, []);
    });
</script>

{#snippet differenceMarker(key: string)}
    {#if differing.has(key)}
        <span
            class="ml-1 shrink-0 inline-flex text-draculared"
            title={language.togglePresets.differs}
            data-toggle-differs
        >
            <CircleAlertIcon size={14} />
        </span>
    {/if}
{/snippet}

<!-- A control fills the row beside its name, and wraps below when less than its basis is left. -->
{#snippet toggles(items: sidebarToggle[], ref: ChatRef | null)}
    {#each items as toggle, index}
        {#if toggle.type === "group" && toggle.children.length > 0}
            <div class="w-full">
                <Accordion styled name={toggle.value}>
                    {@render toggles((toggle as sidebarToggleGroup).children, ref)}
                </Accordion>
            </div>
        {:else if toggle.type === "select"}
            <div class="w-full flex flex-wrap gap-2 mt-2 items-center">
                <span class="max-w-full wrap-anywhere inline-flex items-center"
                    >{toggle.value}{@render differenceMarker(toggle.key)}</span
                >
                <SelectInput
                    className="min-w-0 grow basis-40 text-ellipsis"
                    title={toggle.options[Number(valueOf(`toggle_${toggle.key}`))]}
                    value={valueOf(`toggle_${toggle.key}`)}
                    onchange={(e) => {
                        write(ref, `toggle_${toggle.key}`, e.currentTarget.value);
                    }}
                >
                    {#each toggle.options as option, i}
                        <OptionInput value={i.toString()}>{option}</OptionInput>
                    {/each}
                </SelectInput>
            </div>
        {:else if toggle.type === "text"}
            <div class="w-full flex flex-wrap gap-2 mt-2 items-center">
                <span class="max-w-full wrap-anywhere inline-flex items-center"
                    >{toggle.value}{@render differenceMarker(toggle.key)}</span
                >
                <TextInput
                    className="min-w-0 grow basis-40"
                    value={valueOf(`toggle_${toggle.key}`)}
                    oninput={(e) => {
                        writeSoon(ref, `toggle_${toggle.key}`, e.currentTarget.value);
                    }}
                    onchange={(e) => {
                        writeText(ref, `toggle_${toggle.key}`, e.currentTarget.value);
                    }}
                />
            </div>
        {:else if toggle.type === "textarea"}
            <!-- `TextAreaInput` passes no keystroke on; its textarea's input event bubbles. -->
            <div
                class="w-full flex flex-wrap gap-2 mt-2 items-start"
                oninput={(e) => {
                    writeSoon(ref, `toggle_${toggle.key}`, (e.target as HTMLTextAreaElement).value);
                }}
            >
                <span class="max-w-full wrap-anywhere mt-1.5 inline-flex items-center"
                    >{toggle.value}{@render differenceMarker(toggle.key)}</span
                >
                <TextAreaInput
                    className="min-w-0 grow basis-40"
                    height="20"
                    value={valueOf(`toggle_${toggle.key}`)}
                    popupEditorContext={ref ? `${ref.chaId}\u0000${ref.chatId}\u0000${toggle.key}` : null}
                    onchange={(e) => {
                        //check is div
                        if (e.currentTarget instanceof HTMLDivElement) {
                            writeText(ref, `toggle_${toggle.key}`, e.currentTarget.innerText);
                        } else {
                            writeText(ref, `toggle_${toggle.key}`, e.currentTarget.value);
                        }
                    }}
                />
            </div>
        {:else if toggle.type === "caption"}
            <div class="w-full mt-1 text-xs text-textcolor2">
                {toggle.value}
            </div>
        {:else if toggle.type === "divider"}
            <!-- Prevent multiple dividers appearing in a row -->
            {#if index === 0 || items[index - 1]?.type !== "divider" || items[index - 1]?.value !== toggle.value}
                <div class="w-full min-h-5 flex gap-2 mt-2 items-center justify-end">
                    {#if toggle.value}
                        <span class="shrink-0">{toggle.value}</span>
                    {/if}
                    <hr class="border-t border-darkborderc m-0 grow" />
                </div>
            {/if}
        {:else}
            <div class="w-full flex mt-2 items-center">
                <CheckInput
                    check={valueOf(`toggle_${toggle.key}`) === "1"}
                    name={toggle.value}
                    onChange={(check) => write(ref, `toggle_${toggle.key}`, check ? "1" : "0")}
                >
                    {@render differenceMarker(toggle.key)}
                </CheckInput>
            </div>
        {/if}
    {/each}
{/snippet}

{#if hasJailbreakPrompt}
    <div class="flex mt-2 items-center">
        <CheckInput bind:check={settings.ui.jailbreakToggle} name={language.jailbreakToggle} />
    </div>
{/if}
{#each targets as ref (ref ? `${ref.chaId}\u0000${ref.chatId}` : null)}
    <fieldset disabled={!loaded} class="m-0 min-w-0 border-0 p-0">
        {#if presets && hasValueToggles}
            <div class="flex min-w-0 flex-col gap-2 mt-2 mb-3" data-toggle-presets>
                <div class="flex flex-wrap items-center gap-2 text-sm text-textcolor2">
                    <span>{language.togglePresets.title}</span>
                    {#if presetState}<span data-toggle-preset-state>{presetState}</span>{/if}
                </div>
                <SelectInput
                    className="w-full min-w-0"
                    size="sm"
                    aria-label={language.togglePresets.title}
                    data-toggle-preset-select
                    value={linkedId}
                    onchange={selectPreset}
                >
                    <OptionInput value="">{language.togglePresets.none}</OptionInput>
                    {#if linkedId && !linkedPreset}
                        <OptionInput value={linkedId}>{language.togglePresets.deleted}</OptionInput>
                    {/if}
                    {#each savedPresets as preset (preset.id)}
                        <OptionInput value={preset.id}>{preset.name}</OptionInput>
                    {/each}
                </SelectInput>
                <div class="flex flex-wrap items-center gap-3">
                    <button
                        type="button"
                        class="text-textcolor2 hover:text-green-500 cursor-pointer"
                        title={language.togglePresets.save}
                        aria-label={language.togglePresets.save}
                        onclick={() => savePreset()}><SaveIcon size={18} /></button
                    >
                    <button
                        type="button"
                        class="text-textcolor2 hover:text-green-500 cursor-pointer"
                        title={language.togglePresets.saveAsNew}
                        aria-label={language.togglePresets.saveAsNew}
                        onclick={() => savePreset(true)}><CopyPlusIcon size={18} /></button
                    >
                    {#if linkedPreset}
                        <button
                            type="button"
                            class="text-textcolor2 hover:text-green-500 cursor-pointer"
                            title={language.togglePresets.rename}
                            aria-label={language.togglePresets.rename}
                            onclick={renamePreset}><PencilIcon size={18} /></button
                        >
                        <button
                            type="button"
                            class="text-textcolor2 hover:text-green-500 cursor-pointer"
                            title={language.togglePresets.remove}
                            aria-label={language.togglePresets.remove}
                            onclick={removePreset}><TrashIcon size={18} /></button
                        >
                    {/if}
                </div>
            </div>
        {/if}
        {@render toggles(groupedToggles, ref)}
    </fieldset>
{/each}
