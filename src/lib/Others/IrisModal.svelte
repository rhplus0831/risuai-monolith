<script module lang="ts">
    // Keep one request across modal mounts so reopening cannot start a second turn.
    let pendingReply = $state.raw<Promise<boolean> | null>(null);
    let retryQuestion = $state("");
</script>

<script lang="ts">
    import {
        activeModelPreset,
        activePersona,
        activePreset,
        resolveModelSlot,
        settings,
        type PresetScope,
    } from "src/ts/storage/settingsViews.svelte";
    import { PRESET_DEFAULTS } from "../../../shared/presets.ts";
    import { countTokensInScope, tabTokenScope } from "src/ts/tokenizer";
    import { fade, fly } from "svelte/transition";
    import { onMount } from "svelte";
    import IrisImage from "../../etc/Airisu.webp";
    import { irisStore } from "src/ts/stores.svelte";
    import { requestChatData } from "src/ts/process/request/request";
    import { alertError, alertToast } from "src/ts/alert";
    import { language } from "src/lang";
    import type { MCPTool } from "src/ts/process/mcp/mcplib";
    import { compactIrisPrompt, getIrisSystemPrompt } from "src/ts/iris";
    import { RisuAccessClient } from "src/ts/process/mcp/risuaccess";
    import { getModelInfo, LLMFormat } from "src/ts/model/modellist";
    import { auxRequestRefusal } from "src/ts/plugins/devicePlugins";

    /**
     * Visual-novel-style Iris assistant using `requestChatData(..., "otherAx")` with RisuAccess tools.
     * Dialogue persists in `settings.ui.irisDialogue`, the server-saved `ui` settings record. Older
     * browser copies are imported by `src/ts/storage/browserLocalImport.ts`, awaited at boot by
     * `src/ts/bootstrap.ts` before plugins load.
     */

    interface DialogueLine {
        speaker: string;
        text: string;
        tip?: string; // Optional tooltip for the line
    }

    interface OpenAIChat {
        role: "system" | "user" | "assistant";
        content: string;
    }

    const introDialogue: Record<string, DialogueLine[]> = {
        en: [
            {
                speaker: "Iris",
                text: "Hello there. I've been waiting for you.",
                tip: "Iris can access various data through the Risuai system. It uses ax model defined in config.",
            },
        ],
        ko: [
            {
                speaker: "Iris",
                text: "안녕하세요. 아이리스라고 합니다~.",
                tip: "아이리스는 보조 모델을 사용하며, Risuai의 전반적인 데이터에 접근할 수 있습니다.",
            },
        ],
        "zh-Hant": [
            {
                speaker: "Iris",
                text: "你好，我一直在等你。",
                tip: "Iris 可以通過 Risuai 系統訪問各種數據。它使用配置中定義的輔助模型。",
            },
        ],
    };

    const unsupportedModelDialogue: Record<string, DialogueLine[]> = {
        en: [
            {
                speaker: "Iris",
                text: "It seems your current model doesn't support me responding... Please switch to a compatible model, like GPT, Claude, or Gemini which are not plugins.",
            },
        ],
        ko: [
            {
                speaker: "Iris",
                text: "현재 모델이 제가 응답하는걸 지원하지 않는 것 같아요. 플러그인이 아닌 GPT, Claude, Gemini 모델로 전환해주세요.",
            },
        ],
        "zh-Hant": [
            {
                speaker: "Iris",
                text: "看起来您当前的模型不支持我响应... 请切换到兼容的模型，如 GPT、Claude 或 Gemini，这些都不是插件。",
            },
        ],
    };

    let dialogue = $state<DialogueLine[]>(introDialogue[settings.ui.language] ?? introDialogue.en);

    let currentIndex = $state(0);
    let displayedText = $state("");
    let isTyping = $state(false);
    let showBacklog = $state(false);
    let backlogEl = $state<HTMLDivElement | null>(null);

    // User input state
    let userInput = $state("");
    let userInputEl = $state<HTMLInputElement | null>(null);

    const resolved = $derived(resolveModelSlot("otherAx"));
    const modelInfo = $derived(
        resolved.kind === "refused"
            ? undefined
            : getModelInfo(resolved.modelId, undefined, resolved.kind === "profile" ? resolved.profile : null),
    );
    const isUnsupportedModel = $derived(
        !modelInfo ||
            !(
                modelInfo.format === LLMFormat.Anthropic ||
                modelInfo.format === LLMFormat.OpenAICompatible ||
                modelInfo.format === LLMFormat.VertexAIGemini ||
                modelInfo.format === LLMFormat.GoogleCloud
            ),
    );

    let typingTimeout: ReturnType<typeof setTimeout> | null = null;
    let mounted = false;

    const atEnd = $derived(!isTyping && currentIndex >= dialogue.length - 1);
    const waitingForReply = $derived(pendingReply !== null);
    const seenDialogue = $derived(dialogue.slice(0, currentIndex + 1));

    function startTyping(text: string) {
        if (!mounted) return;
        if (typingTimeout !== null) clearTimeout(typingTimeout);
        displayedText = "";
        isTyping = true;
        let i = 0;

        function typeNext() {
            if (i < text.length) {
                displayedText += text[i];
                i++;
                typingTimeout = setTimeout(typeNext, 30);
            } else {
                typingTimeout = null;
                isTyping = false;
            }
        }

        typeNext();
    }

    function finishTyping() {
        if (typingTimeout !== null) clearTimeout(typingTimeout);
        typingTimeout = null;
        displayedText = dialogue[currentIndex].text;
        isTyping = false;
    }

    function hide() {
        irisStore.open = false;
    }

    function advance() {
        if (showBacklog || atEnd) return;

        if (isTyping) {
            finishTyping();
            return;
        }

        if (currentIndex < dialogue.length - 1) {
            currentIndex++;
            startTyping(dialogue[currentIndex].text);
        }
    }

    function splitSentences(text: string): string[] {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
        return Array.from(segmenter.segment(text))
            .map((s) => s.segment.trim())
            .filter((s) => s.length > 0);
    }

    function trimDialogueMeta({ speaker, text }: DialogueLine): string {
        // The question can itself be about a {{marker}}.
        if (speaker === "Iris") {
            // Only strip a recognizable leading action. A parenthesis can be part of a card name or a regex.
            text = text
                .replace(/\{\{.*?\}\}/g, "")
                .replace(/^\s*\((?:smiles|nods|laughs|giggles|sighs|waves|winks)\)(?=\s|$)/i, "");
        }
        return text.replace(/<.*?>(.*?)<\/.*?>/g, "").trim();
    }

    /** Push a new line and immediately advance to it.
     *  Iris lines are split into individual sentences. */
    function pushDialogue(line: DialogueLine) {
        const plain = trimDialogueMeta(line);
        const sentences = line.speaker === "You" ? [plain] : splitSentences(plain);

        const wasAtEnd = currentIndex === dialogue.length - 1;

        for (const text of sentences) {
            dialogue.push({ speaker: line.speaker, text });
        }

        if (wasAtEnd && sentences.length > 0) {
            currentIndex++;
            startTyping(dialogue[currentIndex].text);
        }
    }

    function saveDialogue() {
        // Saved with the root settings on the server.
        settings.ui.irisDialogue = safeStructuredClone($state.snapshot(dialogue));
    }

    function submitUserInput() {
        const trimmed = userInput.trim();
        if (!trimmed || !atEnd || isUnsupportedModel || pendingReply) return;
        // Refused before the question leaves the input: the text stays and the dialogue is unchanged.
        const refusal = auxRequestRefusal();
        if (refusal) {
            alertError(refusal);
            return;
        }
        const question = userInput;
        pushDialogue({ speaker: "You", text: trimmed });
        userInput = "";

        // Persist both lines together once the provider has replied.
        const reply: Promise<boolean> = requestLLM(() => pendingReply === reply)
            .then(
                (text) => {
                    if (pendingReply !== reply) return false;
                    pushDialogue({ speaker: "Iris", text });
                    saveDialogue();
                    return true;
                },
                (error: unknown) => {
                    if (pendingReply !== reply) return false;
                    retryQuestion = question;
                    dialogue.pop();
                    currentIndex = dialogue.length - 1;
                    finishTyping();
                    alertError(
                        "Failed to get response from LLM: " + (error instanceof Error ? error.message : String(error)),
                    );
                    return false;
                },
            )
            .finally(() => {
                if (pendingReply === reply) pendingReply = null;
            });
        pendingReply = reply;
    }

    function handleKey(e: KeyboardEvent) {
        if (e.key === "Escape") {
            if (showBacklog) {
                showBacklog = false;
                return;
            }
            hide();
            return;
        }
        if (e.key === "l" || e.key === "L") {
            showBacklog = !showBacklog;
            return;
        }
        if (showBacklog || atEnd) return;
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            advance();
        }
    }

    function handleInputKey(e: KeyboardEvent) {
        if (e.key === "Enter") {
            e.preventDefault();
            submitUserInput();
        }
        e.stopPropagation();
    }

    function openBacklog() {
        showBacklog = true;
        // scroll to bottom after paint
        setTimeout(
            () =>
                backlogEl?.scrollTo({
                    top: backlogEl.scrollHeight,
                    behavior: "instant",
                }),
            50,
        );
    }

    // Keep the question intact. Work backwards in batches so long saved logs need only
    // recent token counts, and never start in the middle of a multi-sentence reply.
    async function requestHistory(lines: DialogueLine[], system: string, tools: MCPTool[], scope: PresetScope) {
        const profile = resolved.kind === "profile" ? resolved.profile : undefined;
        const context = profile?.maxContext ?? PRESET_DEFAULTS.maxContext;
        const overhead = resolved.modelId?.startsWith("gpt") ? 5 : 3;
        // Estimate Iris's own input. The tab's request scope still uses the main model for biases.
        const tokenScope = {
            ...tabTokenScope(scope, modelInfo),
            aiModel: resolved.modelId ?? "",
            customTokenizer: profile?.customTokenizer ?? PRESET_DEFAULTS.customTokenizer,
            currentPluginProvider: "",
            pluginTokenizer: "none",
        };
        const count = (text: string) => countTokensInScope(text, tokenScope);
        const last = lines.length - 1;
        const budget = context - activePreset.maxResponse - 2 * overhead;
        // Include the function wrappers used by Chat Completions. Gemini and Claude have shorter wrappers.
        const toolTokens = (list: MCPTool[]) => {
            const functions = list.map(({ name, description, inputSchema }) => ({
                type: "function",
                function: { name, description, parameters: inputSchema },
            }));
            return count(JSON.stringify(functions));
        };
        const [instructions, descriptors, question] = await Promise.all([
            count(system),
            toolTokens(tools),
            count(lines[last].text),
        ]);
        const historyStart = async (remaining: number) => {
            let cursor = last;
            let start = cursor;
            while (cursor > 0 && remaining > 0) {
                const batch = lines.slice(Math.max(0, cursor - 32), cursor);
                // An old line the tokenizer refuses ends the usable history.
                const counts = await Promise.all(batch.map((line) => count(line.text).catch(() => Infinity)));
                for (let i = batch.length - 1; i >= 0; i--) {
                    remaining -= counts[i] + overhead;
                    if (remaining < 0) break;
                    cursor--;
                    if (cursor === 0 || batch[i].speaker === "You") start = cursor;
                }
            }
            return start;
        };
        let remaining = budget - question - instructions - descriptors;
        let start = await historyStart(remaining);
        // Retry with shorter instructions when even one complete preceding turn would be lost.
        if (remaining < 0 || (start === last && last > 0)) {
            const compact = compactIrisPrompt(tools);
            const [promptCost, toolCost] = await Promise.all([count(compact.system), toolTokens(compact.tools)]);
            if (promptCost + toolCost < instructions + descriptors) {
                ({ system, tools } = compact);
                remaining = budget - question - promptCost - toolCost;
                start = await historyStart(remaining);
            }
        }
        if (remaining < 0) throw new Error(language.errors.irisContextTooSmall);
        const history = lines
            .slice(start)
            .filter((line) => line.speaker === "You" || line.speaker === "Iris")
            .map<OpenAIChat>((line) => ({ role: line.speaker === "You" ? "user" : "assistant", content: line.text }));
        return { system, tools, history };
    }

    async function requestLLM(current: () => boolean) {
        const client = new RisuAccessClient();
        const listed = await client.getToolList();
        if (!current()) return "";
        const requestIds = {
            presetId: activePreset.id ?? "",
            modelPresetId: activeModelPreset.id ?? "",
            personaId: activePersona.id ?? "",
        };
        const { system, tools, history } = await requestHistory(
            dialogue,
            getIrisSystemPrompt(client),
            listed,
            requestIds,
        );
        if (!current()) return "";
        if (history.length === 1 && dialogue.some((line, i) => line.speaker === "You" && i < dialogue.length - 1)) {
            alertToast(language.irisHistoryOmitted);
        }
        const res = await requestChatData(
            {
                formated: [{ role: "system", content: system }, ...history],
                requestIds,
                bias: {},
                tools,
                rememberToolUsage: false,
            },
            "otherAx",
        );
        if (res.type !== "success") throw new Error(String(res.result));
        return res.result;
    }

    function loadDialogue() {
        const saved = settings.ui.irisDialogue;
        dialogue = saved?.length
            ? safeStructuredClone($state.snapshot(saved))
            : (introDialogue[settings.ui.language] ?? introDialogue.en);
        currentIndex = dialogue.length - 1;
        startTyping(dialogue[currentIndex].text);
    }

    onMount(() => {
        mounted = true;
        loadDialogue();
        const openedDialogue = dialogue;
        void pendingReply?.then((saved) => {
            if (saved && mounted && dialogue === openedDialogue && !pendingReply) loadDialogue();
        });
        return () => {
            mounted = false;
            if (typingTimeout !== null) clearTimeout(typingTimeout);
        };
    });

    $effect(() => {
        if (atEnd && !waitingForReply && userInputEl) {
            if (retryQuestion) {
                userInput = retryQuestion;
                retryQuestion = "";
            }
            userInputEl.focus();
        }
    });

    $effect(() => {
        if (showBacklog && backlogEl) {
            void seenDialogue.length;
            setTimeout(
                () =>
                    backlogEl?.scrollTo({
                        top: backlogEl.scrollHeight,
                        behavior: "smooth",
                    }),
                50,
            );
        }
    });

    function resetDialogue() {
        pendingReply = null;
        retryQuestion = "";
        dialogue = introDialogue[settings.ui.language] ?? introDialogue.en;
        currentIndex = 0;
        saveDialogue();
        startTyping(dialogue[0].text);
    }
</script>

<svelte:window onkeydown={handleKey} />

<div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/60"
    transition:fade={{ duration: 300 }}
    role="presentation"
>
    <!-- Close button (mobile only) -->
    <button
        onclick={hide}
        class="absolute right-4 top-4 flex items-center gap-1 rounded-md bg-black/40 px-2 py-1 text-xs text-white/50 transition hover:bg-black/60 hover:text-white/80"
        aria-label="Close"
    >
        <svg class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
        Close
    </button>

    <!-- Character sprite -->
    <div class="absolute bottom-55 left-1/2 -translate-x-1/2" transition:fly={{ y: 20, duration: 400 }}>
        <img src={IrisImage} alt="Iris" class="h-120 w-auto object-contain drop-shadow-2xl" />
    </div>

    <!-- Backlog overlay -->
    {#if showBacklog}
        <div
            class="absolute inset-0 z-10 flex items-center justify-center bg-black/70"
            transition:fade={{ duration: 200 }}
        >
            <div
                class="flex w-full max-w-2xl flex-col rounded-2xl border border-white/15 bg-black/90 shadow-2xl"
                style="max-height: 70vh;"
                transition:fly={{ y: -20, duration: 250 }}
            >
                <!-- Header -->
                <div class="flex items-center justify-end border-b border-white/10 px-6 py-3 gap-3">
                    <button
                        class="text-white/40 transition hover:text-white/80"
                        aria-label="Reset"
                        onclick={() => {
                            resetDialogue();
                            showBacklog = false;
                        }}
                    >
                        <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                            <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                            />
                        </svg>
                    </button>
                    <button
                        onclick={() => (showBacklog = false)}
                        class="text-white/40 transition hover:text-white/80"
                        aria-label="Close backlog"
                    >
                        <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <!-- Scrollable log -->
                <div bind:this={backlogEl} class="flex-1 overflow-y-auto px-6 py-4 space-y-4">
                    {#each seenDialogue as line, i}
                        <div class="flex flex-col gap-0.5 {line.speaker === 'You' ? 'items-end' : 'items-start'}">
                            <span
                                class="text-xs font-semibold {line.speaker === 'You'
                                    ? 'text-emerald-400'
                                    : 'text-indigo-400'}"
                            >
                                {line.speaker}
                            </span>
                            <div
                                class="max-w-prose rounded-xl px-4 py-2 text-sm leading-relaxed text-white/90
                {line.speaker === 'You' ? 'rounded-tr-sm bg-emerald-900/60' : 'rounded-tl-sm bg-indigo-900/60'}
                {i === currentIndex ? 'ring-1 ring-white/20' : ''}"
                            >
                                {line.text}
                            </div>
                        </div>
                    {/each}
                </div>
            </div>
        </div>
    {/if}

    <!-- Dialogue box -->
    <div class="relative mb-6 w-full max-w-4xl px-4" transition:fly={{ y: 40, duration: 300 }}>
        <div class="relative rounded-xl border border-white/20 bg-black/80 px-8 py-6 shadow-2xl">
            <!-- Backlog button -->
            <button
                onclick={openBacklog}
                title="View backlog (L)"
                class="absolute right-4 top-4 flex items-center gap-1 rounded-md px-2 py-1 text-xs text-white/40 transition hover:bg-white/10 hover:text-white/70"
            >
                <svg class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M4 14h10" />
                </svg>
                Log
            </button>

            <!-- Speaker name tag -->
            {#if dialogue[currentIndex].speaker}
                <div
                    class="absolute -top-5 left-6 rounded-md px-4 py-1 text-sm font-semibold tracking-wide text-white shadow-lg
            {dialogue[currentIndex].speaker === 'You' ? 'bg-emerald-600' : 'bg-indigo-600'}"
                >
                    {dialogue[currentIndex].speaker}
                </div>
            {/if}

            <!-- Dialogue text -->
            <div
                onclick={advance}
                role="button"
                tabindex="0"
                onkeydown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        advance();
                    }
                }}
                aria-label={isTyping
                    ? "Dialogue loading…"
                    : `${dialogue[currentIndex].speaker}: ${displayedText}. Click to advance.`}
                aria-live="polite"
                aria-atomic="true"
                class="min-h-20 cursor-pointer select-none text-base leading-relaxed text-white/90"
            >
                {displayedText}
                {#if isTyping}
                    <span class="animate-pulse" aria-hidden="true">▌</span>
                {:else if dialogue[currentIndex].tip}
                    <div class="mt-2 rounded-md bg-white/10 px-3 py-2 text-sm text-white/70">
                        {dialogue[currentIndex].tip}
                    </div>
                {/if}
                {#if isUnsupportedModel}
                    <div class="mt-2 rounded-md bg-red-600/80 px-3 py-2 text-sm text-white">
                        {unsupportedModelDialogue[settings.ui.language]?.[0].text ??
                            unsupportedModelDialogue.en[0].text}
                    </div>
                {/if}
            </div>

            <!-- Waiting-for-reply loading dots -->
            {#if atEnd && waitingForReply}
                <div class="mt-1 flex items-center gap-2" transition:fade={{ duration: 150 }}>
                    <span class="text-xs text-white/40">{language.irisTypingIndicator}</span>
                    <span class="flex gap-1">
                        <span class="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:0ms]"
                        ></span>
                        <span class="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:150ms]"
                        ></span>
                        <span class="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:300ms]"
                        ></span>
                    </span>
                </div>
            {/if}

            {#if atEnd}
                <div class="mt-4 flex items-center gap-2" transition:fly={{ y: 8, duration: 200 }}>
                    <input
                        bind:this={userInputEl}
                        bind:value={userInput}
                        onkeydown={handleInputKey}
                        type="text"
                        placeholder={waitingForReply ? "Waiting for reply…" : "Type a message…"}
                        disabled={waitingForReply}
                        class="flex-1 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-sm text-white placeholder-white/30 outline-none transition focus:border-indigo-400 focus:bg-white/15 disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <button
                        onclick={submitUserInput}
                        disabled={!userInput.trim() || waitingForReply || isUnsupportedModel}
                        class="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
                    >
                        Send
                    </button>
                </div>
            {/if}
        </div>
    </div>

    <!-- Click-to-advance overlay -->
    {#if !atEnd && !showBacklog}
        <button
            onclick={advance}
            class="absolute inset-0 -z-10 h-full w-full cursor-pointer bg-transparent"
            aria-label="Advance dialogue"
        ></button>
    {/if}
</div>
