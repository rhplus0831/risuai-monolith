import type { Chat, character } from "../../../../shared/database.ts";
import { visibleResponseText } from "../../../../shared/llm/responseChecks.ts";
import {
    type HypaV2Data,
    readableChatMemos,
    type SerializableHypaV2Data,
    summaryMessages,
} from "../../../../shared/memory.ts";
import type { OpenAIChat } from "../../../../shared/openai.ts";
import { HypaProcesser } from "../embeddings.ts";
import type { MemoryHost, MemoryTokenizer } from "./host.ts";
import { resolveSupaModel, type SupaModel, UNSUPPORTED_SUPA_MODEL } from "./supaModel.ts";

/**
 * HypaMemory V2 on the server (`db.hypav2`, `server/src/prompt/assemble.ts`): `hypaMemoryV2` of the
 * former `src/ts/process/memory/hypav2.ts` on the job's `MemoryHost`
 * (`host.ts`). A provider's answer in an error text is redacted.
 *
 * Summaries come from `supaModelType` (the local `distilbart` summarizer, OpenAI completions with the
 * stored memory key, or the job's `memory` request); retrieval uses the job's embeddings. The
 * module writes nothing: `hypaMemoryV2` returns the new `hypaV2Data`, which the caller places onto
 * the value stored at the write (`mergeHypaV2Write`, `shared/memory.ts`).
 */

async function summary(
    host: MemoryHost,
    model: SupaModel,
    stringlizedChat: string,
): Promise<{ success: boolean; data: string }> {
    const db = host.db;

    if (model === "distilbart") {
        try {
            const sum = await host.summarizer(stringlizedChat);
            return { success: true, data: sum };
        } catch (error) {
            host.fence();
            return {
                success: false,
                data: "SupaMemory: Summarizer: " + `${error}`,
            };
        }
    }

    const supaPrompt =
        db.supaMemoryPrompt === ""
            ? "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output.]\n"
            : db.supaMemoryPrompt;
    let result = "";

    if (model !== "subModel") {
        const promptbody = stringlizedChat + "\n\n" + supaPrompt + "\n\nOutput:";

        const da = await host.completions({
            model,
            prompt: promptbody,
            max_tokens: 600,
            temperature: 0,
        });

        try {
            if (!da.ok) {
                return {
                    success: false,
                    data: "SupaMemory: HTTP: " + host.redact(JSON.stringify(da)),
                };
            }

            result = (await da.data)?.choices[0]?.text?.trim() ?? "";
            return { success: true, data: result };
        } catch (error) {
            return {
                success: false,
                data: "SupaMemory: HTTP: " + host.redact(`${error}`),
            };
        }
    } else {
        const promptbody = summaryMessages(supaPrompt, stringlizedChat, host.parseChatML).map((message) => ({
            ...message,
            memo: "supaPrompt",
        }));
        const da = await host.request(promptbody);
        if (da.type === "fail" || da.type === "streaming" || da.type === "multiline") {
            return {
                success: false,
                data: "SupaMemory: HTTP: " + da.result,
            };
        }
        result = da.result;
    }
    return { success: true, data: result };
}

// Helper function start
/** The old stored shape (chunks addressed by `targetId`), converted on read by `convertOldToNewHypaV2Data`. */
export interface OldHypaV2Data {
    chunks: {
        text: string;
        targetId: string;
    }[];
    mainChunks: {
        text: string;
        targetId: string;
    }[];
}

function isSubset<T>(subset: Set<T>, superset: Set<T>): boolean {
    for (const item of subset) {
        if (!superset.has(item)) {
            return false;
        }
    }
    return true;
}
function isOldHypaV2Data(obj: any): obj is OldHypaV2Data {
    return (
        typeof obj === "object" &&
        obj !== null &&
        Array.isArray(obj.chunks) &&
        Array.isArray(obj.mainChunks) &&
        obj.chunks.every(
            (chunk: any) =>
                typeof chunk === "object" &&
                chunk !== null &&
                typeof chunk.text === "string" &&
                typeof chunk.targetId === "string",
        ) &&
        obj.mainChunks.every(
            (mainChunk: any) =>
                typeof mainChunk === "object" &&
                mainChunk !== null &&
                typeof mainChunk.text === "string" &&
                typeof mainChunk.targetId === "string",
        )
    );
}
// Helper function end

function convertOldToNewHypaV2Data(oldData: OldHypaV2Data, chats: readonly Pick<OpenAIChat, "memo">[]): HypaV2Data {
    const oldMainChunks = oldData.mainChunks.slice().reverse(); // Inversed order, old mainchunk is done by unshift instead of push
    const oldChunks = oldData.chunks.slice();
    const newData: HypaV2Data = {
        lastMainChunkID: 0,
        mainChunks: [],
        chunks: [],
    };

    const mainChunkTargetIds = new Set<string>();
    for (const mc of oldMainChunks) {
        if (mc.targetId) {
            mainChunkTargetIds.add(mc.targetId);
        }
    }

    // map chat memo to index, efficiency issues
    const chatMemoToIndex = new Map<string, number>();
    for (const tid of mainChunkTargetIds) {
        const idx = chats.findIndex((c) => c.memo === tid);
        if (idx !== -1) {
            chatMemoToIndex.set(tid, idx);
        } else {
            chatMemoToIndex.set(tid, -1);
        }
    }

    for (let i = 0; i < oldMainChunks.length; i++) {
        const oldMainChunk = oldMainChunks[i];
        const targetId = oldMainChunk.targetId;
        const mainChunkText = oldMainChunk.text;

        const previousMainChunk = i > 0 ? oldMainChunks[i - 1] : null;
        const previousMainChunkTarget = previousMainChunk ? previousMainChunk.targetId : null;

        let chatMemos = new Set<string>();

        if (previousMainChunkTarget && targetId) {
            const startIndex = chatMemoToIndex.get(previousMainChunkTarget) ?? -1;
            const endIndex = chatMemoToIndex.get(targetId) ?? -1;

            if (startIndex !== -1 && endIndex !== -1) {
                const lowerIndex = Math.min(startIndex, endIndex);
                const upperIndex = Math.max(startIndex, endIndex);

                for (let j = lowerIndex; j <= upperIndex; j++) {
                    chatMemos.add(chats[j].memo as string);
                }
            } else {
                // Can't identify the chats correctly, so discard this main chunk at all
                continue; // Technically, if this is the case Previous HypaV2Data is bugged. Discussion opened for changing it to break;
            }
        } else {
            // No previous chunk, so we gather all chats from index 0 up to the targetId's index
            if (targetId) {
                const targetIndex = chatMemoToIndex.get(targetId) ?? -1;
                if (targetIndex !== -1) {
                    // Include all memos from 0 up to targetIndex
                    for (let j = 0; j <= targetIndex; j++) {
                        chatMemos.add(chats[j].memo as string);
                    }
                } else {
                    continue; // Invalid MainChunk.
                }
            }
        }
        const newMainChunk = {
            id: newData.lastMainChunkID,
            text: mainChunkText,
            chatMemos: chatMemos,
            lastChatMemo: targetId,
        };
        newData.mainChunks.push(newMainChunk);
        newData.lastMainChunkID++;
        // Adding chunks accordingly, matching MainChunkID by leveraging same targetId
        const matchingOldChunks = oldChunks.filter((oldChunk) => oldChunk.targetId === targetId);
        for (const oldChunk of matchingOldChunks) {
            newData.chunks.push({
                mainChunkID: newMainChunk.id,
                text: oldChunk.text,
            });
        }
    }

    return newData; // updated HypaV2Data
}

function cleanInvalidChunks(chats: readonly Pick<OpenAIChat, "memo">[], data: HypaV2Data): void {
    // Greeting and prompt markers are not stored message IDs.
    const currentChatMemos = new Set([
        ...chats.map((chat) => chat.memo),
        undefined,
        null,
        "NewChat",
        "NewChatExample",
        "firstMessage",
    ]);

    // mainChunks filtering
    data.mainChunks = data.mainChunks.filter((mainChunk) => {
        return isSubset(mainChunk.chatMemos, currentChatMemos);
    });

    // chunk filtering based on mainChunk's id
    const validMainChunkIds = new Set(data.mainChunks.map((mainChunk) => mainChunk.id));
    data.chunks = data.chunks.filter((chunk) => validMainChunkIds.has(chunk.mainChunkID));
    // Update lastMainChunkID
    if (data.mainChunks.length > 0) {
        data.lastMainChunkID = data.mainChunks[data.mainChunks.length - 1].id;
    } else {
        data.lastMainChunkID = 0;
    }
}

function toSerializableHypaV2Data(data: HypaV2Data): SerializableHypaV2Data {
    return {
        ...data,
        mainChunks: data.mainChunks.map((mainChunk) => ({
            ...mainChunk,
            chatMemos: Array.from(mainChunk.chatMemos),
        })),
    };
}

function toHypaV2Data(data: SerializableHypaV2Data): HypaV2Data | null {
    const mainChunks = data.mainChunks ?? [];
    const chunks = data.chunks ?? [];
    if (
        typeof data !== "object" ||
        Array.isArray(data) ||
        !Array.isArray(mainChunks) ||
        !Array.isArray(chunks) ||
        mainChunks.some(
            (chunk) =>
                typeof chunk?.text !== "string" ||
                !Number.isFinite(chunk.id) ||
                !readableChatMemos(chunk.chatMemos, "v2"),
        ) ||
        chunks.some((chunk) => typeof chunk?.text !== "string" || !Number.isFinite(chunk.mainChunkID))
    )
        return null;

    return {
        ...data,
        chunks,
        mainChunks: mainChunks.map((mainChunk) => ({
            ...mainChunk,
            chatMemos: new Set(Array.isArray(mainChunk.chatMemos) ? mainChunk.chatMemos : []),
        })),
    };
}

/**
 * One HypaV2 step: reads `room.hypaV2Data` (the old shape converted), drops the main chunks whose
 * source messages were deleted from `room.message`, summarizes from after the last main chunk while the count is
 * over the context, and returns the history after the summarized messages behind one `supaMemory`
 * card (`<Past Events Summary>` and `<Past Events Details>`), with the whole new value as `memory`.
 * The last four chats are never summarized and the last two always stay; an error result carries no
 * `memory`. It counts with the legacy subtraction of `maxResponse`.
 */
export async function hypaMemoryV2(
    host: MemoryHost,
    chats: OpenAIChat[],
    currentTokens: number,
    maxContextTokens: number,
    room: Chat,
    _char: Pick<character, "name">,
    tokenizer: MemoryTokenizer,
): Promise<{
    currentTokens: number;
    chats: OpenAIChat[];
    error?: string;
    memory?: SerializableHypaV2Data;
}> {
    const db = host.db;
    // Partial legacy callers have only prompt memos; a supplied durable list is authoritative.
    const durableOrder = Array.isArray(room.message)
        ? room.message.map((message) => ({ memo: message.chatId }))
        : undefined;
    const sourceOrder = durableOrder
        ? [
              ...chats.filter(
                  (chat) => !chat.memo || ["NewChat", "NewChatExample", "firstMessage"].includes(chat.memo),
              ),
              ...durableOrder,
          ]
        : chats;
    let data: HypaV2Data = {
        lastMainChunkID: 0,
        chunks: [],
        mainChunks: [],
    };

    // Subtract maxResponse from currentTokens to fix the token calculation issue.
    // This is not a fundamental solution but rather a temporary fix.
    // It is designed to minimize impact on other code.
    // The job's final token recheck keeps the response budget free afterwards.
    currentTokens -= db.maxResponse;

    if (room.hypaV2Data != null) {
        if (isOldHypaV2Data(room.hypaV2Data)) {
            data = convertOldToNewHypaV2Data(room.hypaV2Data, sourceOrder);
        } else {
            const saved = toHypaV2Data(room.hypaV2Data);
            if (!saved) {
                return {
                    currentTokens,
                    chats,
                    error: "[HypaV2] Invalid saved memory chunks. Check this chat's memory data.",
                };
            }
            data = saved;
        }
    }

    // Clean invalid HypaV2 data
    cleanInvalidChunks(sourceOrder, data);

    let allocatedTokens = db.hypaAllocatedTokens;
    let chunkSize = db.hypaChunkSize;
    currentTokens += allocatedTokens; // WARNING: VIRTUAL VALUE. This token is NOT real. This is a placeholder appended to calculate the maximum amount of HypaV2 memory retrieved data.
    let mainPrompt = "";
    const lastTwoChats = chats.slice(-2);
    // Error handling for failed summarization
    let summarizationFailures = 0;
    const maxSummarizationFailures = 3;

    // Find the index to start summarizing from
    let idx = 0;
    if (data.mainChunks.length > 0) {
        const lastMainChunk = data.mainChunks[data.mainChunks.length - 1];
        const lastChatMemo = lastMainChunk.lastChatMemo ?? undefined;
        const boundary =
            lastChatMemo && !["NewChat", "NewChatExample", "firstMessage"].includes(lastChatMemo)
                ? (durableOrder?.findIndex((chat) => chat.memo === lastChatMemo) ?? -1)
                : -1;
        if (boundary >= 0) {
            const positions = new Map(
                durableOrder!.flatMap((chat, index) => (chat.memo ? [[chat.memo, index] as const] : [])),
            );
            const next = chats.findIndex((chat) => (positions.get(chat.memo ?? "") ?? -1) > boundary);
            idx = next === -1 ? chats.length : next;
        } else {
            // Synthetic memos still use their prompt position.
            idx = chats.findIndex((chat) => chat.memo === lastChatMemo) + 1;
        }
        if (idx > 0) {
            // Subtract tokens of summarized chats
            const summarizedChats = chats.slice(0, idx);
            for (const chat of summarizedChats) {
                currentTokens -= await tokenizer.tokenizeChat(chat);
            }
        }
    }
    // Starting chat index of new mainChunk to be generated

    // Token management loop (If current token usage exceeds allowed amount)
    while (currentTokens > maxContextTokens) {
        const halfData: OpenAIChat[] = [];
        let halfDataTokens = 0;

        const startIdx = idx;

        // Accumulate chats to summarize
        while (
            halfDataTokens < chunkSize &&
            idx < chats.length - 4 // keep the last two chats from summarizing(else, the roles will be fucked up)
        ) {
            const chat = chats[idx];
            const chatTokens = await tokenizer.tokenizeChat(chat);

            // Skip index 0 ([Start a new chat])
            if (idx === 0) {
                idx++;
                continue;
            }

            // Skip if the content of this chat is empty
            if (!chat.content.trim()) {
                idx++;
                continue;
            }

            // Check if adding this chat would exceed our chunkSize limit
            if (halfDataTokens + chatTokens > chunkSize) {
                // Can't add this chat without going over chunkSize
                // Break out, and summarize what we have so far.
                break;
            }

            // Add this chat to the halfData batch
            halfData.push(chat);
            halfDataTokens += chatTokens;
            idx++;
        }

        // If no chats were added, break to avoid infinite loop
        if (halfData.length === 0) {
            // Case 1: Can't summarize the last 4 chats
            if (idx >= chats.length - 4) {
                return {
                    currentTokens: currentTokens,
                    chats: chats,
                    error: `[HypaV2] Input tokens (${currentTokens}) exceeds max context size (${maxContextTokens}), but can't summarize last 4 messages. Please increase max context size to at least ${currentTokens}.`,
                };
            }

            // Case 2: Chat too large for chunk size
            const chatTokens = await tokenizer.tokenizeChat(chats[idx]);
            return {
                currentTokens: currentTokens,
                chats: chats,
                error: `[HypaV2] Message tokens (${chatTokens}) exceeds chunk size (${chunkSize}). Please increase chunk size to at least ${chatTokens}.`,
            };
        }

        const model = resolveSupaModel(db.supaModelType);
        if (!model) return { currentTokens, chats, error: UNSUPPORTED_SUPA_MODEL };

        const stringlizedChat = halfData.map((e) => `${e.role}: ${e.content}`).join("\n");

        // Summarize the accumulated chunk
        const summaryData = await summary(host, model, stringlizedChat);

        // A reasoning-only answer retries this window even when the model's minimum length is zero.
        const visible = summaryData.success ? visibleResponseText(summaryData.data) : "";
        const trimmed = visible.trim();
        if (!trimmed) {
            summarizationFailures++;
            if (summarizationFailures >= maxSummarizationFailures) {
                return {
                    currentTokens: currentTokens,
                    chats: chats,
                    error: "[HypaV2] Summarization failed multiple times. Aborting to prevent infinite loop.",
                };
            }
            // Retry the same messages so a later chunk cannot advance coverage past a failed window.
            idx = startIdx;
            continue;
        }

        summarizationFailures = 0; // Reset on success

        // Preserve plain answer spacing, dropping line breaks around provider reasoning.
        const text = visible === summaryData.data ? visible : trimmed;
        const summaryDataToken = await tokenizer.tokenizeChat({
            role: "system",
            content: text,
        });

        // Update lastMainChunkID and create a new mainChunk
        data.lastMainChunkID++;
        const newMainChunkId = data.lastMainChunkID;

        const chatMemos = new Set(halfData.map((chat) => chat.memo as string));
        const lastChatMemo = halfData[halfData.length - 1].memo as string;

        data.mainChunks.push({
            id: newMainChunkId,
            text,
            chatMemos: chatMemos,
            lastChatMemo: lastChatMemo,
        });

        // Split the summary into chunks
        data.chunks.push(
            ...summaryParagraphs(text).map((text) => ({
                mainChunkID: newMainChunkId,
                text,
            })),
        );

        currentTokens -= halfDataTokens;
    }

    // Construct the mainPrompt from mainChunks
    mainPrompt = "";
    let mainPromptTokens = 0;
    const renderedParagraphs = new Set<string>();
    for (const chunk of data.mainChunks) {
        const chunkTokens = await tokenizer.tokenizeChat({
            role: "system",
            content: chunk.text,
        });
        if (mainPromptTokens + chunkTokens > allocatedTokens / 2) break;
        mainPrompt += `\n\n${chunk.text}`;
        mainPromptTokens += chunkTokens;
        for (const paragraph of summaryParagraphs(chunk.text)) {
            renderedParagraphs.add(paragraph);
        }
    }

    // Fetch additional memory from chunks
    const searchDocumentPrefix = "search_document: ";
    const prefixLength = searchDocumentPrefix.length;
    const detailTexts = data.chunks.map((chunk) => chunk.text.trim());
    const candidates = detailTexts.filter((text) => text.length > 0 && !renderedParagraphs.has(text));

    host.fence();
    const scoredResults: { [key: string]: number } = {};
    if (candidates.length > 0) {
        const processor = new HypaProcesser(host.embeddings, db.hypaModel);
        await processor.addText(candidates.map((text) => searchDocumentPrefix + text));
        host.fence();
        const queries = chats
            .slice(-3)
            .reverse()
            .map((chat) => `search_query: ${chat.content}`);
        const vectors = await processor.getCachedQueries(queries);
        for (const [i, vector] of vectors.entries()) {
            host.fence();
            for (const result of processor.similaritySearchVectorWithScore(vector)) {
                const score = result[1] / (i + 1);
                scoredResults[result[0]] = (scoredResults[result[0]] || 0) + score;
            }
        }
    }

    const scoredArray = Object.entries(scoredResults).sort((a, b) => b[1] - a[1]);
    let chunkResultPrompts = "";
    let chunkResultTokens = 0;
    while (allocatedTokens - mainPromptTokens - chunkResultTokens > 0 && scoredArray.length > 0) {
        const [text] = scoredArray.shift()!;
        const content = text.substring(prefixLength);
        const tokenized = await tokenizer.tokenizeChat({
            role: "system",
            content: content,
        });
        if (tokenized > allocatedTokens - mainPromptTokens - chunkResultTokens) break;
        chunkResultPrompts += content + "\n\n";
        chunkResultTokens += tokenized;
    }

    const fullResult = `<Past Events Summary>${mainPrompt}</Past Events Summary>\n<Past Events Details>${chunkResultPrompts}</Past Events Details>`;
    const fullResultTokens = await tokenizer.tokenizeChat({
        role: "system",
        content: fullResult,
    });
    currentTokens += fullResultTokens;

    // Filter out summarized chats and prepend the memory prompt
    const unsummarizedChats: OpenAIChat[] = [
        {
            role: "system",
            content: fullResult,
            memo: "supaMemory",
        },
        ...chats.slice(idx), // Use the idx to slice out the summarized chats
    ];

    // Remove this later, as this is already done by the index
    for (const chat of lastTwoChats) {
        if (!unsummarizedChats.find((c) => c.memo === chat.memo)) {
            unsummarizedChats.push(chat);
        }
    }

    currentTokens -= allocatedTokens; // Virtually added memory tokens got removed. Bad way, but had no choice.

    return {
        currentTokens: currentTokens,
        chats: unsummarizedChats,
        memory: toSerializableHypaV2Data(data),
    };
}

function summaryParagraphs(text: string): string[] {
    return text
        .split("\n\n")
        .map((paragraph) => paragraph.trim())
        .filter((paragraph) => paragraph.length > 0);
}
