<script lang="ts">
    import type { customscript } from "src/ts/storage/database.svelte";
    import RegexData from "./RegexData.svelte";
    import Sortable from "sortablejs";
    import { sleep, sortableOptions } from "src/ts/util";
    import { onDestroy, onMount } from "svelte";
    import { DownloadIcon, HardDriveUploadIcon, PlusIcon, XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm } from "src/ts/alert";
    import { hasRegexFields } from "../../../../shared/scripts/regexRows.ts";
    import { exportRegex, importRegex } from "src/ts/process/regexFiles";
    import { recordValueIdentity } from "src/ts/storage/records.svelte";

    /**
     * Sortable regex list with file import and export through `src/ts/process/regexFiles.ts`.
     * Drag order sets the script array's execution order unless an enabled `<order n>` overrides
     * it in `shared/scripts/regex.ts`.
     */

    interface Props {
        value?: customscript[];
        buttons?: boolean;
        /** The record the scripts belong to; a popup opened on another record is discarded. */
        popupEditorContext?: unknown;
    }

    let { value = $bindable([]), buttons = false, popupEditorContext = undefined }: Props = $props();
    let stb: Sortable = null;
    let ele: HTMLDivElement = $state();
    let sorted = $state(0);
    let opened = 0;
    let destroyed = false;
    const createStb = () => {
        stb = Sortable.create(ele, {
            onEnd: async () => {
                let idx: number[] = [];
                ele.querySelectorAll("[data-risu-idx]").forEach((e, i) => {
                    idx.push(parseInt(e.getAttribute("data-risu-idx")));
                });
                let newValue: customscript[] = [];
                idx.forEach((i) => {
                    newValue.push(value[i]);
                });
                value = newValue;
                try {
                    stb.destroy();
                } catch (error) {}
                sorted += 1;
                await sleep(1);
                // With a row open, `onClose` recreates it when the last one closes.
                if (!destroyed && opened === 0 && ele) createStb();
            },
            ...sortableOptions,
        });
    };

    const onOpen = () => {
        opened += 1;
        if (stb) {
            try {
                stb.destroy();
            } catch (error) {}
        }
    };
    const onClose = () => {
        opened -= 1;
        if (!destroyed && opened === 0) {
            createStb();
        }
    };

    // Compare legacy primitives by value on removal, but key them by position so duplicates can render.
    function rowIdentity(row: unknown, fallback: unknown = row) {
        return row !== null && typeof row === "object" ? recordValueIdentity(row) : fallback;
    }

    function removeAt(index: number) {
        if (index < 0) return;
        value.splice(index, 1);
        value = value;
    }

    async function removeInvalid(index: number) {
        const owner = popupEditorContext;
        const list = recordValueIdentity(value);
        const row = rowIdentity(value[index]);
        if (!(await alertConfirm(language.removeConfirm + language.invalidRegexScript))) return;
        if (
            destroyed ||
            !Object.is(owner, popupEditorContext) ||
            list !== recordValueIdentity(value) ||
            !Object.is(row, rowIdentity(value[index])) ||
            hasRegexFields(value[index])
        )
            return;
        removeAt(index);
    }

    onMount(createStb);

    onDestroy(() => {
        destroyed = true;
        if (stb) {
            try {
                stb.destroy();
            } catch (error) {}
        }
    });
</script>

{#key sorted}
    <div
        class="contain w-full max-w-full mt-2 flex flex-col p-3 border-selected border-1 bg-darkbg rounded-md risu-panel risu-list"
        bind:this={ele}
    >
        {#if value.length === 0}
            <div class="text-textcolor2">No Scripts</div>
        {/if}
        {#each value as customscript, i (rowIdentity(customscript, i))}
            {#if hasRegexFields(customscript)}
                <RegexData
                    idx={i}
                    bind:value={value[i]}
                    {popupEditorContext}
                    {onOpen}
                    {onClose}
                    onRemove={(row) => {
                        if (destroyed) return;
                        removeAt(value.findIndex((script) => rowIdentity(script) === row));
                    }}
                />
            {:else}
                <div
                    data-risu-idx={i}
                    class="flex items-center justify-between text-textcolor2 risu-list-item risu-list-row"
                >
                    <span>{language.invalidRegexScript}</span>
                    <button aria-label={language.remove} onclick={() => removeInvalid(i)}><XIcon /></button>
                </div>
            {/if}
        {/each}
    </div>
{/key}
{#if buttons}
    <div class="flex gap-2 mt-2 risu-icon-row">
        <button
            class="rounded-md text-textcolor2 hover:text-textcolor focus-within:text-textcolor"
            onclick={() => {
                value.push({
                    comment: "",
                    in: "",
                    out: "",
                    type: "editinput",
                });
            }}
        >
            <PlusIcon />
        </button>
        <button
            class="rounded-md text-textcolor2 hover:text-textcolor focus-within:text-textcolor"
            onclick={() => {
                exportRegex(value);
            }}><DownloadIcon /></button
        >
        <button
            class="rounded-md text-textcolor2 hover:text-textcolor focus-within:text-textcolor"
            onclick={async () => {
                const owner = popupEditorContext;
                const list = recordValueIdentity(value);
                const imported = await importRegex([]);
                if (
                    imported.length === 0 ||
                    destroyed ||
                    !Object.is(owner, popupEditorContext) ||
                    list !== recordValueIdentity(value)
                ) {
                    return;
                }
                value = [...(value ?? []), ...imported];
            }}><HardDriveUploadIcon /></button
        >
    </div>
{/if}
