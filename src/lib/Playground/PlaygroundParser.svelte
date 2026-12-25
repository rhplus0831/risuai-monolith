<script lang="ts">
    import { ParseMarkdown } from "src/ts/parser/parser.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    let input = $state("");
    let output = $state("");
    const onInput = async () => {
        try {
            // Shown as text, so it requests nothing.
            output = await ParseMarkdown(input, null, "normal", -1, {}, undefined, undefined, { mayLoad: null });
        } catch (e) {
            output = `Error: ${e}`;
        }
    };
</script>

<h2 class="text-4xl text-textcolor my-6 font-black relative">Full Parser</h2>

<span class="text-textcolor text-lg">Input</span>

<TextAreaInput {onInput} bind:value={input} optimaizedInput={false} />

<span class="text-textcolor text-lg">Output HTML</span>

<TextAreaInput value={output} />
