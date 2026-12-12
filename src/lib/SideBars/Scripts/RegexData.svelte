<script lang="ts">
    import { XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { ReloadGUIPointer } from "src/ts/stores.svelte";
    import { alertConfirm } from "src/ts/alert";
    import type { customscript } from "src/ts/storage/database.svelte";
    import { recordValueIdentity } from "src/ts/storage/records.svelte";
    import Check from "../../UI/GUI/CheckInput.svelte";
    import TextInput from "../../UI/GUI/TextInput.svelte";
    import TextAreaInput from "../../UI/GUI/TextAreaInput.svelte";
    import SelectInput from "../../UI/GUI/SelectInput.svelte";
    import OptionInput from "../../UI/GUI/OptionInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import { onDestroy } from "svelte";

    /**
     * Edits one regex script, offering `editinput`, `editoutput`, `editprocess`, `editdisplay`,
     * `edittrans`, and `disabled`. Flags are native `g/i/m/u/s` plus `<move_top>`, `<move_bottom>`,
     * `<repeat_back>`, `<cbs>`, and `<no_end_nl>`; the order input writes `<order n>`.
     * Execution gates custom flags on `ableFlag` in `shared/scripts/regex.ts`; its cache key
     * also expands a `<cbs>` input only when `ableFlag` is on.
     */

    interface Props {
        value: customscript;
        onRemove?: (row: symbol) => void;
        onClose?: () => void;
        onOpen?: () => void;
        idx: number;
        popupEditorContext?: unknown;
    }

    let {
        value = $bindable(),
        onRemove = () => {},
        onClose = () => {},
        onOpen = () => {},
        idx,
        popupEditorContext = undefined,
    }: Props = $props();
    let destroyed = false;
    onDestroy(() => (destroyed = true));

    // The owner alone cannot distinguish same-text scripts after a remote reorder.
    let cachedPopupEditorContext: { owner: unknown; row: symbol } | undefined;
    const rowPopupEditorContext = $derived.by(() => {
        const owner = popupEditorContext;
        const row = recordValueIdentity(value);
        // Keep popup write-back callbacks when a parent rebuild retains this backing row.
        if (
            !cachedPopupEditorContext ||
            !Object.is(cachedPopupEditorContext.owner, owner) ||
            cachedPopupEditorContext.row !== row
        ) {
            cachedPopupEditorContext = { owner, row };
        }
        return cachedPopupEditorContext;
    });

    // Display legacy rows without writing defaults into their backing records.
    const comment = $derived(typeof value.comment === "string" ? value.comment : "");
    const name = $derived(comment || language.unnamedRegexScript);
    const currentFlag = $derived(value.flag ?? "g");

    // Keep each action block intact, including comma-separated actions and order metadata.
    const flagTokens = (): string[] => currentFlag.match(/<.+?>|[\s\S]/g) ?? [];

    const toggleFlag = (flag: string) => {
        const tokens = flagTokens();
        value.flag = tokens.includes(flag) ? tokens.filter((token) => token !== flag).join("") : currentFlag + flag;
    };

    const getOrder = (flag: string) => {
        const order = flag.match(/<order (-?\d+)>/)?.[1];
        if (order === undefined || order === null) {
            return 0;
        }
        return parseInt(order);
    };

    const changeOrder = (order: number) => {
        if (currentFlag.includes("<order")) {
            value.flag = currentFlag.replace(/<order (-?\d+)>/, `<order ${order}>`);
        } else {
            value.flag = currentFlag + `<order ${order}>`;
        }
    };

    const flags = [
        //Vanila JS flags
        ["Global (g)", "g"],
        ["Case Insensitive (i)", "i"],
        ["Multi Line (m)", "m"],
        ["Unicode (u)", "u"],
        ["Dot All (s)", "s"],

        //Custom flags
        ["Move Top", "<move_top>"],
        ["Move Bottom", "<move_bottom>"],
        ["Repeat Back", "<repeat_back>"],
        ["IN CBS Parsing", "<cbs>"],
        ["No Newline Subfix", "<no_end_nl>"],
    ];

    let open = $state(false);
</script>

<div
    class="w-full flex flex-col pt-2 mt-2 border-t border-t-selected first:pt-0 first:mt-0 first:border-0"
    data-risu-idx={idx}
>
    <div class="flex items-center transition-colors w-full">
        <button
            class="endflex valuer border-borderc"
            onclick={() => {
                open = !open;
                if (open) {
                    onOpen();
                } else {
                    onClose();
                }
            }}
        >
            <span>{name}</span>
        </button>
        <button
            class="valuer"
            onclick={async () => {
                const context = rowPopupEditorContext;
                const d = await alertConfirm(language.removeConfirm + name);
                if (d && !destroyed && context === rowPopupEditorContext) {
                    if (!open) {
                        onClose();
                    }
                    onRemove(context.row);
                }
            }}
        >
            <XIcon />
        </button>
    </div>
    {#if open}
        <div class="seperator p-2">
            <span class="text-textcolor mt-6">{language.name}</span>
            <TextInput
                size="sm"
                bind:value={() => comment, (next) => (value.comment = next)}
                onchange={(e) => {
                    $ReloadGUIPointer += 1;
                }}
            />
            <span class="text-textcolor mt-4">Modification Type</span>
            <SelectInput
                bind:value={value.type}
                onchange={(e) => {
                    $ReloadGUIPointer += 1;
                }}
            >
                <OptionInput value="editinput">{language.editInput}</OptionInput>
                <OptionInput value="editoutput">{language.editOutput}</OptionInput>
                <OptionInput value="editprocess">{language.editProcess}</OptionInput>
                <OptionInput value="editdisplay">{language.editDisplay}</OptionInput>
                <OptionInput value="edittrans">{language.editTranslationDisplay}</OptionInput>
                <OptionInput value="disabled">{language.disabled}</OptionInput>
            </SelectInput>
            <span class="text-textcolor mt-6">IN:</span>
            <TextInput size="sm" bind:value={value.in} />
            <span class="text-textcolor mt-6">OUT:</span>
            <TextAreaInput
                autocomplete="off"
                size="sm"
                bind:value={value.out}
                popupEditorContext={rowPopupEditorContext}
                onInput={(e) => {
                    $ReloadGUIPointer += 1;
                }}
            />
            {#if value.ableFlag}
                <!-- <span class="text-textcolor mt-6">FLAG:</span>
                <TextInput size="sm" bind:value={value.flag} /> -->
                <Accordion styled name="FLAGS">
                    {@const activeFlags = flagTokens()}
                    <span class="text-textcolor mt-3">Normal Flag</span>
                    <div class="grid w-full grid-cols-2 rounded-md border border-darkborderc">
                        {#each flags as flag, i}
                            {@const active = activeFlags.includes(flag[1])}
                            <button
                                class="w-full bg-darkbg border-darkborderc text-sm py-1"
                                class:border-r-1={i % 2 === 0}
                                class:border-b-1={i < flags.length - 2}
                                class:text-textcolor2={!active}
                                class:text-textcolor={active}
                                onclick={() => {
                                    toggleFlag(flag[1]);
                                }}
                            >
                                <span>{flag[0]}</span>
                            </button>
                        {/each}
                    </div>

                    <span class="text-textcolor mt-3">Order Flag</span>
                    <NumberInput
                        value={getOrder(currentFlag)}
                        onChange={(e) => {
                            changeOrder(parseInt(e.currentTarget.value));
                        }}
                    />
                </Accordion>
            {/if}
            <div class="flex items-center mt-4">
                <Check
                    bind:check={value.ableFlag}
                    onChange={() => {
                        if (!value.flag) {
                            value.flag = "g";
                        }
                    }}
                />
                <span>Custom Flag</span>
            </div>
        </div>
    {/if}
</div>

<style>
    .valuer:hover {
        color: rgba(16, 185, 129, 1);
        cursor: pointer;
    }

    .endflex {
        display: flex;
        flex-grow: 1;
        cursor: pointer;
    }

    .seperator {
        border: none;
        outline: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        margin-bottom: 0.5rem;
    }
</style>
