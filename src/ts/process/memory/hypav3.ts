import { language } from "src/lang";
import { debugLog } from "../../diagnostics/debugLog";
import { resolveModelSlot, settings as appSettings } from "../../storage/settingsViews.svelte";
import { parseChatML } from "src/ts/parser/chatML";
import type { OpenAIChat } from "../index.svelte";
import { requestChatData } from "../request/request";
import { chatCompletion } from "../webllm";
import { replaceInlayTokens } from "src/ts/util/inlayTokens";
import { removeThoughtsBlocks } from "../../../../shared/llm/responseChecks.ts";
import { type HypaV3Preset, type HypaV3Settings, summaryMessages } from "../../../../shared/memory.ts";
import { chatHypaV3Preset, chatMemoryProfileId, type ChatMemoryInput } from "../../../../shared/chatMemory.ts";
import { chatEntry, currentChatRef, type ChatRef } from "src/ts/storage/chatStore.svelte";
import { capturePluginContext, type PluginCallContext } from "src/ts/plugins/apiV3/pluginContext";

/**
 * The chat and plugin context captured when the summary action began. Without one, the request
 * uses the current selection.
 */
export type SummarizeContext = {
    chatRef?: ChatRef | null;
    pluginContext?: PluginCallContext;
    signal?: AbortSignal;
};

export type { SerializableHypaV3Data, SerializableSummary } from "../../../../shared/memory.ts";
export { createHypaV3Preset } from "../../../../shared/hypaV3Presets.ts";

const logPrefix = "[HypaV3]";

function sanitizeSummaryContent(content: string): string {
    return replaceInlayTokens(content, "[Image]");
}

/**
 * One summary of `oaiMessages` (`isResummarize` picks the re-summarization prompt): inlay tokens
 * become `[Image]` and the prompt goes through `parseChatML` for the context's chat before
 * `{{slot}}` expands.
 * - `subModel`: `requestChatData(..., "memory")` with the chat's named connection and plugin context
 *   (`context`, else captured now); `<Thoughts>` blocks are stripped.
 * - Any other value is a WebLLM model: `chatCompletion` with the system message first; `<think>`
 *   blocks are stripped.
 *
 * A failed or empty answer throws, and so does one that a token limit cut off (the error's `cause` is
 * "length"). The preset and connection are read before awaiting from the context's chat list entry, or
 * the current chat when no context was supplied. The modal passes the chat captured when the action began.
 */
export async function summarize(
    oaiMessages: OpenAIChat[],
    isResummarize: boolean = false,
    context?: SummarizeContext,
): Promise<string> {
    const ref = context ? (context.chatRef ?? context.pluginContext?.chatRef) : currentChatRef();
    const settings = getCurrentHypaV3Preset(ref ? chatEntry(ref) : undefined).settings;
    const profileId = chatMemoryProfileId(ref ? chatEntry(ref) : undefined);
    return summarizeWithSettings(oaiMessages, isResummarize, context, settings, profileId);
}

/** Runs a summary with its captured settings and connection. */
export async function summarizeWithSettings(
    oaiMessages: OpenAIChat[],
    isResummarize: boolean,
    context: SummarizeContext | undefined,
    settings: HypaV3Settings,
    profileId: string | undefined,
): Promise<string> {
    context?.signal?.throwIfAborted();
    const strMessages = oaiMessages.map((chat) => `${chat.role}: ${sanitizeSummaryContent(chat.content)}`).join("\n");

    const summarizationPrompt = isResummarize
        ? settings.reSummarizationPrompt.trim() === ""
            ? "Re-summarize this summaries."
            : settings.reSummarizationPrompt
        : settings.summarizationPrompt.trim() === ""
          ? "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output.]"
          : settings.summarizationPrompt;

    const formated = summaryMessages(summarizationPrompt, strMessages, (text) =>
        parseChatML(text, context?.chatRef ?? context?.pluginContext?.chatRef),
    );

    // API
    if (settings.summarizationModel === "subModel") {
        const scope = context?.pluginContext ?? capturePluginContext(context?.chatRef);
        let modelId = "";
        try {
            modelId = resolveModelSlot("memory", scope, undefined, profileId).modelId ?? "";
        } catch {
            // A gone model preset or named connection: the request below refuses it.
        }
        debugLog(logPrefix, `Using ax model ${modelId} for summarization.`);

        const response = await requestChatData(
            {
                formated,
                bias: {},
                tools: [],
                allowConfiguredTools: true,
                useStreaming: false,
                noMultiGen: true,
                ...(context?.chatRef ? { chatRef: context.chatRef } : {}),
                ...(profileId !== undefined ? { profileId } : {}),
                ...(scope ? { pluginContext: scope } : {}),
            },
            "memory",
            context?.signal,
        );

        if (response.type === "streaming" || response.type === "multiline") {
            throw new Error("Unexpected response type");
        }

        // Before a failure's own text: an answer without any room for text fails by itself.
        if (response.endReason === "length") {
            throw new Error(language.hypaV3Modal.summaryCutOff, { cause: "length" });
        }

        if (response.type === "fail") {
            throw new Error(response.result);
        }

        if (!response.result || response.result.trim().length === 0) {
            throw new Error("Empty summary returned");
        }

        // Remove thoughts content for API
        const result = removeThoughtsBlocks(response.result).trim();

        if (result.length === 0) {
            throw new Error("Empty summary after removing thoughts content");
        }

        return result;
    }

    // Local — ensure system message comes first for WebLLM models
    const firstSystemIndex = formated.findIndex((m) => m.role === "system");
    if (firstSystemIndex > 0) {
        const [system] = formated.splice(firstSystemIndex, 1);
        formated.unshift(system);
    }

    const content = await chatCompletion(
        formated,
        settings.summarizationModel,
        {
            max_tokens: 8192,
            temperature: 0,
            extra_body: {
                enable_thinking: false,
            },
        },
        context?.signal,
    );

    if (!content || content.trim().length === 0) {
        throw new Error("Empty summary returned");
    }

    // Remove think content
    const thinkRegex = /<think>[\s\S]*?<\/think>/g;
    const result = content.replace(thinkRegex, "").trim();

    if (result.length === 0) {
        throw new Error("Empty summary after removing think content");
    }

    return result;
}

/** The chat's memory preset, falling back to the Settings default; throws when the list is empty. */
export function getCurrentHypaV3Preset(chat: ChatMemoryInput | null | undefined): HypaV3Preset {
    const preset = chatHypaV3Preset(appSettings.hypaV3Presets.items, appSettings.hypaV3Presets.selectedId, chat);

    if (!preset) {
        throw new Error("Preset not found. Please select a valid preset.");
    }

    return preset;
}
