<script lang="ts">
    import { untrack } from "svelte";
    import { encodeMultilangString, languageCodes, parseMultilangString, toLangName } from "src/ts/util";
    import TextAreaInput from "./TextAreaInput.svelte";

    interface Props {
        value: string;
        className?: string;
        onInput?: any;
        popupEditorContext?: unknown;
    }

    let { value = $bindable(), className = "", onInput = () => {}, popupEditorContext = undefined }: Props = $props();

    let addingLang = $state(false);
    let selectedLang = $state("en");
    let valueObject: { [code: string]: string } = $state({});

    let hasSynced = false;
    let lastSyncedValue: string | undefined = undefined;
    let lastContext: unknown = undefined;

    const textAreaPopupContext = $derived.by(() => ({
        context: popupEditorContext,
        lang: selectedLang,
    }));

    function parseEditorState(rawValue: string): { [code: string]: string } {
        const parsed = parseMultilangString(rawValue);
        const keys = Object.keys(parsed);
        if (keys.length === 1 && keys[0] === "xx") {
            return { en: parsed.xx };
        }
        if (parsed.xx === "") {
            delete parsed.xx;
        }
        return parsed;
    }

    function syncFromExternal(rawValue: string, resetSelected: boolean) {
        const next = parseEditorState(rawValue);
        valueObject = next;
        addingLang = false;
        const nextKeys = Object.keys(next);
        if (resetSelected || !Object.hasOwn(next, selectedLang)) {
            selectedLang = Object.hasOwn(next, "en") ? "en" : (nextKeys[0] ?? "en");
        }
        lastSyncedValue = rawValue;
        lastContext = popupEditorContext;
        hasSynced = true;
    }

    function pruneEmptyTabs(keepLang: string) {
        for (const key of Object.keys(valueObject)) {
            if (key !== keepLang && valueObject[key] === "") {
                delete valueObject[key];
            }
        }
    }

    function commitValue() {
        const nonEmpty: { [code: string]: string } = {};
        for (const key of Object.keys(valueObject)) {
            if (valueObject[key] !== "" && valueObject[key] !== undefined) {
                nonEmpty[key] = valueObject[key];
            }
        }
        const nextValue = encodeMultilangString(nonEmpty);
        lastSyncedValue = nextValue;
        value = nextValue;
        onInput();
    }

    $effect.pre(() => {
        const currentValue = value;
        const currentContext = popupEditorContext;
        untrack(() => {
            const contextChanged = !hasSynced || !Object.is(currentContext, lastContext);
            if (contextChanged || currentValue !== lastSyncedValue) {
                syncFromExternal(currentValue, contextChanged);
            }
        });
    });
</script>

<div class="flex flex-wrap max-w-fit p-1 gap-2 risu-filter-chips">
    {#each Object.keys(valueObject) as lang}
        <button
            type="button"
            class="bg-bgcolor py-2 rounded-lg px-4"
            class:ring-1={selectedLang === lang}
            onclick={() => {
                selectedLang = lang;
                pruneEmptyTabs(lang);
            }}>{toLangName(lang)}</button
        >
    {/each}
    <button
        type="button"
        class="text-nowrap bg-bgcolor py-2 rounded-lg px-4"
        class:ring-1={addingLang}
        onclick={() => {
            addingLang = !addingLang;
        }}>+</button
    >
</div>
{#if addingLang}
    <div class="m-1 p-1 g-2 flex max-w-fit rounded-md border-t-bgcolor flex-wrap gap-1 risu-filter-chips">
        {#each languageCodes as lang}
            {#if !Object.hasOwn(valueObject, lang) && toLangName(lang) !== lang}
                <button
                    type="button"
                    class="bg-bgcolor py-2 rounded-lg px-4 text-nowrap"
                    onclick={() => {
                        if (Object.hasOwn(valueObject, lang)) {
                            selectedLang = lang;
                            addingLang = false;
                            return;
                        }
                        valueObject[lang] = "";
                        selectedLang = lang;
                        addingLang = false;
                        pruneEmptyTabs(lang);
                    }}>{toLangName(lang)}</button
                >
            {/if}
        {/each}
    </div>
{/if}
<TextAreaInput
    autocomplete="off"
    optimaizedInput={false}
    bind:value={valueObject[selectedLang]}
    popupEditorContext={textAreaPopupContext}
    onInput={() => {
        commitValue();
    }}
    {className}
/>
