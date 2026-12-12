<script lang="ts">
    import { currentChatRef, findChat, messagePositionOf } from "src/ts/storage/chatStore.svelte";
    import { type SerializableHypaV3Data, getCurrentHypaV3Preset } from "src/ts/process/memory/hypav3";
    import { type DeepReadonly, type Message } from "src/ts/storage/database.svelte";
    import { language } from "src/lang";
    import { getFirstMessage, processRegexScript, summaryMemos } from "./utils";

    /**
     * Show the message after the furthest covered source in transcript order. Without one, show
     * the greeting or the first message. Apply the preset's optional regex processing.
     */

    interface Props {
        hypaV3Data: SerializableHypaV3Data;
        transcriptComplete: boolean;
    }

    let { hypaV3Data, transcriptComplete }: Props = $props();

    async function getNextSummarizationTarget(): Promise<DeepReadonly<Message> | null> {
        if (!transcriptComplete) return null;
        const ref = currentChatRef();
        const chat = ref && findChat(ref);
        if (!chat) {
            // The selected chat is loading.
            return null;
        }
        const shouldProcess = getCurrentHypaV3Preset(chat).settings.processRegexScript;

        // A merge can put the latest source in any row. Start at the end so a fully
        // covered transcript usually takes a single lookup in the chat's message index.
        let nextIndex = -1;
        for (let row = hypaV3Data.summaries.length - 1; row >= 0; row--) {
            const memos = summaryMemos(hypaV3Data.summaries[row]);
            for (let i = memos.length - 1; i >= 0; i--) {
                const memo = memos[i];
                const position = memo == null ? -1 : messagePositionOf(ref, memo);
                if (memo != null && position === -1) continue;
                nextIndex = Math.max(nextIndex, position + 1);
                if (nextIndex === chat.message.length) return null;
            }
        }

        if (nextIndex < 0) {
            const firstMessage = getFirstMessage();
            if (firstMessage) {
                const greeting: Message = { role: "char", chatId: "first", data: firstMessage };
                return shouldProcess ? await processRegexScript(greeting) : greeting;
            }
            nextIndex = 0;
        }
        const next = chat.message[nextIndex] ?? null;
        return next && shouldProcess ? await processRegexScript(next, nextIndex) : next;
    }
</script>

<!-- Next Summarization Target -->
<div class="mt-2 sm:mt-4">
    {#if !transcriptComplete}
        <span role="status">{language.serverJob.chatLoading}</span>
    {:else}
        {#await getNextSummarizationTarget() then nextMessage}
            {#if nextMessage}
                {@const chatId =
                    nextMessage.chatId === "first"
                        ? language.hypaV3Modal.nextSummarizationFirstMessageLabel
                        : nextMessage.chatId == null
                          ? language.hypaV3Modal.nextSummarizationNoMessageIdLabel
                          : nextMessage.chatId}
                <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
                    {language.hypaV3Modal.nextSummarizationLabel.replace("{0}", chatId)}
                </div>

                <textarea
                    class="w-full p-2 overflow-y-auto transition-colors border rounded-sm resize-none sm:p-4 min-h-40 sm:min-h-56 border-zinc-700 focus:outline-hidden text-zinc-200 bg-zinc-900"
                    readonly
                    value={nextMessage.data}></textarea>
            {:else}
                <span class="text-sm text-red-400">{language.hypaV3Modal.nextSummarizationNoMessagesFoundLabel}</span>
            {/if}
        {:catch error}
            <span class="text-sm text-red-400"
                >{language.hypaV3Modal.nextSummarizationLoadingError.replace("{0}", error.message)}</span
            >
        {/await}
    {/if}
</div>

<div class="mt-2 sm:mt-4">
    <div class="mb-2 text-xs sm:mb-4 text-zinc-400">
        {language.hypaV3Modal.summarizationConditionLabel}
    </div>

    <!-- No First Message -->
    {#if transcriptComplete && !getFirstMessage()}
        <span class="text-sm text-red-400">{language.hypaV3Modal.emptySelectedFirstMessageLabel}</span>
    {/if}
</div>
