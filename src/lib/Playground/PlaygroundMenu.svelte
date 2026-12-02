<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    const tools: Partial<Record<number, ReturnType<typeof lazyComponent<import("svelte").Component>>>> = {
        3: lazyComponent(() => import("./PlaygroundEmbedding.svelte")),
        4: lazyComponent(() => import("./PlaygroundTokenizer.svelte")),
        5: lazyComponent(() => import("./PlaygroundSyntax.svelte")),
        6: lazyComponent(() => import("./PlaygroundJinja.svelte")),
        7: lazyComponent(() => import("./PlaygroundImageGen.svelte")),
        8: lazyComponent(() => import("./PlaygroundParser.svelte")),
        9: lazyComponent(() => import("./PlaygroundSubtitle.svelte")),
        10: lazyComponent(() => import("./PlaygroundImageTrans.svelte")),
        11: lazyComponent(() => import("./PlaygroundTranslation.svelte")),
        12: lazyComponent(() => import("./PlaygroundMCP.svelte")),
        13: lazyComponent(() => import("./PlaygroundDocs.svelte")),
        14: lazyComponent(() => import("./PlaygroundInlayExplorer.svelte")),
        101: lazyComponent(() => import("./ToolConversion.svelte")),
    };
</script>

<script lang="ts">
    import { ArrowLeft } from "@lucide/svelte";
    import { language } from "src/lang";
    import { PlaygroundStore, SizeStore } from "src/ts/stores.svelte";
    import { createBlankChar } from "src/ts/characters";
    import { ensureChat } from "src/ts/storage/chatStore.svelte";
    import { addCharacter, characterList, type ClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { selectCharacter } from "src/ts/storage/selection.svelte";

    let easterEggTouch = $state(0);

    const playgroundChat = () => {
        const char = characterList().find((entry) => entry?.chaId === "§playground") as ClientCharacter | undefined;
        PlaygroundStore.set(2);

        if (char) {
            char.utilityBot = true;
            char.name = "assistant";
            char.firstMessage = "{{none}}";
            ensureChat(char.chaId);

            selectCharacter(char.chaId);
            return;
        }

        const character = createBlankChar();
        character.chaId = "§playground";

        addCharacter(character);

        playgroundChat();
    };
    const Tool = $derived(tools[$PlaygroundStore]?.component);
</script>

<div class="h-full w-full flex flex-col overflow-y-auto items-center">
    {#if $PlaygroundStore === 1}
        <h2 class="text-4xl text-textcolor my-6 font-black relative">{language.playground.playground}</h2>
        <div class="grid grid-cols-1 gap-4 md:grid-cols-2 w-full max-w-4xl p-2">
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1 md:col-span-2"
                onclick={() => {
                    playgroundChat();
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.Chat}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(13);
                }}
            >
                <h1 class="text-2xl font-bold text-start">CBS Doc</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(3);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.embedding}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(4);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.tokenizer}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(5);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.syntax}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(6);
                }}
            >
                <h1 class="text-2xl font-bold text-start">Jinja</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(7);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.imageGeneration}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(8);
                }}
            >
                <h1 class="text-2xl font-bold text-start">Parser</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(9);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.subtitles}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(10);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.imageTranslation}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(11);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.translator}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(12);
                }}
            >
                <h1 class="text-2xl font-bold text-start">MCP</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(14);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.playground.inlayExplorer}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    PlaygroundStore.set(101);
                }}
            >
                <h1 class="text-2xl font-bold text-start">{language.promptConvertion}</h1>
            </button>
            <button
                class="bg-darkbg rounded-md p-6 flex flex-col transition-shadow hover:ring-1"
                onclick={() => {
                    easterEggTouch += 1;
                }}
            >
                <h1 class="text-2xl font-bold text-start">
                    {#if easterEggTouch <= 10}
                        🤗 Coming soon
                    {:else if easterEggTouch <= 30}
                        🤗 Still coming soon
                    {:else if easterEggTouch <= 50}
                        😇 Really soon
                    {/if}
                </h1>
            </button>
        </div>
    {:else}
        {#if $SizeStore.w < 1024}
            <div class="mt-14"></div>
        {/if}
        <div class="w-full max-w-4xl flex flex-col p-2">
            <div class="flex items-center mt-4">
                <button class="mr-2 text-textcolor2 hover:text-green-500" onclick={() => ($PlaygroundStore = 1)}>
                    <ArrowLeft />
                </button>
            </div>

            {#if Tool}
                <Tool />
            {/if}
        </div>
    {/if}
</div>
