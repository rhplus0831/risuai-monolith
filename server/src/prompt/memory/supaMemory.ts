import type { Chat, character } from "../../../../shared/database.ts";
import { removeThoughtsBlocks } from "../../../../shared/llm/responseChecks.ts";
import { selectLegacyHypa, type LegacyHypaEntry } from "../../../../shared/legacyHypa.ts";
import { summaryMessages } from "../../../../shared/memory.ts";
import type { OpenAIChat } from "../../../../shared/openai.ts";
import { stringlizeChat } from "../../llm/stringlize.ts";
import { HypaProcesser } from "../embeddings.ts";
import type { MemoryHost, MemoryTokenizer } from "./host.ts";
import { resolveSupaModel, type SupaModel, UNSUPPORTED_SUPA_MODEL } from "./supaModel.ts";

/**
 * SupaMemory (and HypaMemory, its `asHyper` variant) on the server: the method `assemblePrompt`
 * (`server/src/prompt/assemble.ts`) runs when no other is set, on the job's `MemoryHost` (`host.ts`). It writes no
 * chat field: its result's `memory` and `lastId` are what the caller writes as the chat's
 * `supaMemoryData` and `lastMemory`, falling back to the stored fields when a result has none.
 */

type SupaResult = {
    currentTokens: number;
    chats: OpenAIChat[];
    error?: string;
    /** Stored memory references a cursor absent from the supplied durable history (or legacy prompt). */
    cursorMissing?: true;
    memory?: string;
    lastId?: string;
};

/**
 * `supaMemory` of the former `src/ts/process/memory/supaMemory.ts` (SupaMemory, and HypaMemory with `asHyper`),
 * on a `MemoryHost`. A provider's answer in an error text is redacted.
 *
 * `Chat.supaMemoryData` (read from `room`, returned as `memory`) is one of two texts, told apart by
 * its first line: SupaMemory's `lastId + "\n" + summary` (the id of the message the next run resumes
 * at, normally the first one left unsummarized, since a read drops the chats before it; then the
 * summary), or HypaMemory's `"hypa:\n"` followed by the JSON of `LegacyHypaEntry[]` (newest first). When
 * the count exceeds the context, each mode refuses the other's text with an error, preserving the
 * stored summary. Nothing is summarized, and no `memory` is returned, while the count fits the context.
 */
export async function supaMemory(
    host: MemoryHost,
    chats: OpenAIChat[],
    currentTokens: number,
    maxContextTokens: number,
    room: Chat,
    char: Pick<character, "name">,
    tokenizer: MemoryTokenizer,
    arg: { asHyper?: boolean } = {},
): Promise<SupaResult> {
    const db = host.db;
    const tokenize = async (text: string) => {
        const tokens = await host.tokenize(text);
        host.fence();
        return tokens;
    };

    currentTokens += 10;

    if (currentTokens > maxContextTokens) {
        if (arg.asHyper && room.supaMemoryData && !room.supaMemoryData.startsWith("hypa:")) {
            return {
                currentTokens,
                chats,
                error: "Existing SupaMemory text is preserved. Turn off legacy HypaMemory to use this summary.",
            };
        }
        let coIndex = -1;
        for (let i = 0; i < chats.length; i++) {
            if (chats[i].memo === "NewChat") {
                coIndex = i;
                break;
            }
        }
        if (coIndex !== -1) {
            for (let i = 0; i < coIndex; i++) {
                currentTokens -= await tokenizer.tokenizeChat(chats[0]);
                chats.splice(0, 1);
            }
        }

        let supaMemory = "";
        let hypaChunks: string[] = [];
        let lastId = "";
        let checkpoints: LegacyHypaEntry[] = [];
        let exhaustedCursor = false;
        const durablePositions = Array.isArray(room.message)
            ? new Map(
                  room.message.flatMap((message, index) => (message.chatId ? [[message.chatId, index] as const] : [])),
              )
            : undefined;
        const cursorIndex = (id: string): number => {
            if (!durablePositions || id === "NewChat" || id === "firstMessage") {
                return chats.findIndex((chat) => chat.memo === id);
            }
            const boundary = durablePositions.get(id);
            if (boundary === undefined) return -1;
            // lastId is the first unsummarized row, so an eligible cursor itself stays in the prompt.
            const next = chats.findIndex((chat) => (durablePositions.get(chat.memo ?? "") ?? -1) >= boundary);
            return next < 0 ? chats.length : next;
        };

        if (room.supaMemoryData && room.supaMemoryData.length > 4) {
            const newline = room.supaMemoryData.indexOf("\n");
            const id = newline < 0 ? room.supaMemoryData : room.supaMemoryData.slice(0, newline);
            const data = newline < 0 ? "" : room.supaMemoryData.slice(newline + 1);

            if (id.startsWith("hypa:")) {
                if (!arg.asHyper) {
                    return {
                        currentTokens: currentTokens,
                        chats: chats,
                        error: "SupaMemory: Data saved in hypaMemory, loaded as SupaMemory.",
                    };
                }
                checkpoints = JSON.parse(data.trim());
                if (!Array.isArray(checkpoints)) {
                    return {
                        currentTokens: currentTokens,
                        chats: chats,
                        error: "hypaMemory: hypaMemory isn't Array",
                    };
                }

                let indexSelected = -1;
                for (let j = 0; j < checkpoints.length; j++) {
                    const cursor = cursorIndex(checkpoints[j].id);
                    if (cursor < 0) continue;
                    lastId = checkpoints[j].id;
                    exhaustedCursor = cursor === chats.length;
                    for (const chat of chats.slice(0, cursor)) {
                        currentTokens -= await tokenizer.tokenizeChat(chat);
                    }
                    chats = chats.slice(cursor);
                    indexSelected = j;
                    break;
                }
                if (indexSelected === -1) {
                    return {
                        currentTokens: currentTokens,
                        chats: chats,
                        error: "hypaMemory: chat ID not found",
                        cursorMissing: true,
                    };
                }

                const selected = checkpoints[indexSelected];
                supaMemory = selected.supa;
                hypaChunks =
                    selected.hypaPrefix === undefined
                        ? selected.hypa
                        : selectLegacyHypa(checkpoints, (entry) => entry === selected)[0].hypa;
            } else {
                const cursor = cursorIndex(id);
                exhaustedCursor = cursor === chats.length;
                // Keep the legacy missing-cursor error and its token ledger for partial callers.
                const removed = cursor < 0 ? chats.length : cursor;
                for (const chat of chats.slice(0, removed)) {
                    currentTokens -= await tokenizer.tokenizeChat(chat);
                }
                chats = chats.slice(removed);
                if (cursor < 0) {
                    return {
                        currentTokens,
                        chats,
                        error: "SupaMemory: chat ID not found",
                        cursorMissing: true,
                    };
                }
                lastId = id;

                supaMemory = data;
                if (db.removePunctuationHypa) {
                    supaMemory = supaMemory.replace(/[\.,\/#!$%\^&\*;:{}=\-_`~()]/g, "");
                }
                currentTokens += await tokenize(supaMemory);
            }
        }

        let hypaResult = "";

        if (arg.asHyper) {
            const hypa = new HypaProcesser(host.embeddings, db.hypaModel);
            hypa.vectors = [];
            hypaChunks = hypaChunks.filter((value) => value.length > 1);
            if (hypaChunks.length > 0) {
                await hypa.addText(
                    hypaChunks
                        .filter((value, index, self) => {
                            return self.indexOf(value) === index;
                        })
                        .map((value) => {
                            if (db.removePunctuationHypa) {
                                value = value.replace(/[\.,\/#!$%\^&\*;:{}=\-_`~()]/g, "");
                            }
                            return value;
                        })
                        .filter((v) => {
                            return !supaMemory
                                .replace(/[\.,\/#!$%\^&\*;:{}=\-_`~()]/g, "")
                                .includes(v.replace(/[\.,\/#!$%\^&\*;:{}=\-_`~()]/g, ""));
                        }),
                );
                const filteredChat = chats.filter((r) => r.role !== "system" && r.role !== "function");
                host.fence();
                const s = await hypa.similaritySearch(
                    stringlizeChat(filteredChat.slice(0, 4), char?.name ?? "", false),
                );
                host.fence();
                hypaResult = "";
                if (s.length > 0) {
                    hypaResult = "past events: " + s.slice(0, 3);
                    currentTokens += await tokenizer.tokenizeChat({
                        role: "assistant",
                        content: hypaResult,
                        memo: "hypaMemory",
                    });
                    currentTokens += 10;
                }
            }
        }

        if (currentTokens <= maxContextTokens) {
            chats.unshift({
                role: "system",
                content: supaMemory + "\n\n" + hypaResult,
                memo: "supaMemory",
            });
            return {
                currentTokens: currentTokens,
                chats: chats,
            };
        }

        async function summarize(model: SupaModel, stringlizedChat: string): Promise<string | SupaResult> {
            if (model === "distilbart") {
                try {
                    const sum = await host.summarizer(stringlizedChat);
                    if (sum.trim() === "") {
                        return {
                            currentTokens: currentTokens,
                            chats: chats,
                            error: "SupaMemory: Summarizer: " + sum,
                        };
                    }
                    return sum;
                } catch (error) {
                    host.fence();
                    return {
                        currentTokens: currentTokens,
                        chats: chats,
                        error: "SupaMemory: Summarizer: " + `${error}`,
                    };
                }
            }

            const supaPrompt =
                db.supaMemoryPrompt === ""
                    ? "[Summarize the ongoing role story, It must also remove redundancy and unnecessary text and content from the output to reduce tokens for gpt3 and other sublanguage models]\n"
                    : db.supaMemoryPrompt;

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
                            currentTokens: currentTokens,
                            chats: chats,
                            error: "SupaMemory: HTTP: " + host.redact(JSON.stringify(da.data)),
                        };
                    }

                    const result = (await da.data)?.choices[0]?.text?.trim();

                    if (!result) {
                        return {
                            currentTokens: currentTokens,
                            chats: chats,
                            error: "SupaMemory: HTTP: " + host.redact(JSON.stringify(da.data)),
                        };
                    }

                    return result;
                } catch (error) {
                    return {
                        currentTokens: currentTokens,
                        chats: chats,
                        error: "SupaMemory: HTTP: " + host.redact(`${error}`),
                    };
                }
            } else {
                const promptbody = summaryMessages(supaPrompt, stringlizedChat, host.parseChatML);
                const da = await host.request(promptbody);
                if (da.type !== "success") {
                    const reason = da.type === "fail" ? host.redact(da.result) : "Unexpected response type";
                    return { currentTokens, chats, error: "SupaMemory: HTTP: " + reason };
                }
                const visible = removeThoughtsBlocks(da.result);
                const trimmed = visible.trim();
                if (!trimmed) {
                    return { currentTokens, chats, error: "SupaMemory: HTTP: Empty summary returned" };
                }
                // Keep the original spacing of plain answers. Providers add line breaks around reasoning.
                return visible === da.result ? visible : trimmed;
            }
        }

        // A hidden cursor with no eligible successor has no new source to summarize.
        while (!exhaustedCursor && currentTokens > maxContextTokens) {
            const model = resolveSupaModel(db.supaModelType);
            if (!model) return { currentTokens, chats, error: UNSUPPORTED_SUPA_MODEL };

            const beforeToken = currentTokens;
            let maxChunkSize = Math.floor(maxContextTokens / 3);
            if (db.maxSupaChunkSize < maxChunkSize) {
                maxChunkSize = db.maxSupaChunkSize;
            }
            let summarized = false;
            let chunkSize = 0;
            let stringlizedChat = "";
            let chunkLength = 0;
            while (true) {
                const cont = chats[chunkLength];
                if (!cont) {
                    // Consuming the entire history would leave no cursor. Try consolidating existing
                    // memory once, then reduce the chunk limit until a boundary fits or we must stop.
                    currentTokens = beforeToken;
                    stringlizedChat = "";
                    chunkSize = 0;
                    chunkLength = 0;
                    if (summarized || !supaMemory) {
                        if (maxChunkSize < 500) {
                            return {
                                currentTokens: currentTokens,
                                chats: chats,
                                error: "Not Enough Tokens to summarize in SupaMemory",
                            };
                        }
                        maxChunkSize = maxChunkSize * 0.7;
                    } else {
                        const result = await summarize(model, supaMemory);
                        if (typeof result !== "string") {
                            return result;
                        }

                        currentTokens -= await tokenize(supaMemory);
                        currentTokens += await tokenize(result + "\n\n");

                        supaMemory = result + "\n\n";
                        summarized = true;
                        if (currentTokens <= maxContextTokens) {
                            break;
                        }
                    }
                    continue;
                }
                const tokens = await tokenizer.tokenizeChat(cont);
                // A chunk must advance even when its first entry alone is oversized. Keep the greeting
                // and other prompt-only entries in the chunk until a remaining message can serve as cursor.
                if (
                    chunkLength > 0 &&
                    chunkSize + tokens > maxChunkSize &&
                    cont.memo &&
                    (!durablePositions || durablePositions.has(cont.memo))
                ) {
                    lastId = cont.memo;
                    break;
                }
                stringlizedChat += `${cont.role === "assistant" ? char.name : host.userName()}: ${cont.content}\n\n`;
                chunkLength += 1;
                currentTokens -= tokens;
                chunkSize += tokens;
            }
            chats.splice(0, chunkLength);

            if (stringlizedChat !== "") {
                const result = await summarize(model, stringlizedChat);

                if (typeof result !== "string") {
                    return result;
                }

                const tokenz = await tokenize(result + "\n\n");
                hypaChunks.push(result.replace(/\n+/g, "\n"));

                let SupaMemoryList = supaMemory.split("\n\n").filter((value) => value.length > 1);
                if (SupaMemoryList.length >= (arg.asHyper ? 3 : 4)) {
                    const oldSupaMemory = supaMemory;
                    const result = await summarize(model, supaMemory);
                    if (typeof result !== "string") {
                        return result;
                    }
                    supaMemory = result;
                    currentTokens -= await tokenize(oldSupaMemory);
                    currentTokens += await tokenize(supaMemory);
                }
                SupaMemoryList = supaMemory.split("\n\n").filter((value) => value.length > 1);
                SupaMemoryList.push(result.replace(/\n+/g, "\n"));
                currentTokens += tokenz;
                supaMemory = SupaMemoryList.join("\n\n");
            }
        }

        chats.unshift({
            role: "system",
            content: supaMemory,
            memo: "supaMemory",
        });

        if (arg.asHyper) {
            if (hypaResult !== "") {
                chats.unshift({
                    role: "system",
                    content: hypaResult,
                    memo: "hypaMemory",
                });
            }

            return {
                currentTokens: currentTokens,
                chats: chats,
                memory: exhaustedCursor
                    ? room.supaMemoryData
                    : saveLegacyHypa(checkpoints, {
                          id: lastId,
                          hypa: hypaChunks,
                          supa: supaMemory,
                      }),
                lastId: lastId,
            };
        }

        return {
            currentTokens: currentTokens,
            chats: chats,
            memory: exhaustedCursor ? room.supaMemoryData : lastId + "\n" + supaMemory,
            lastId: lastId,
        };
    }
    return {
        currentTokens: currentTokens,
        chats: chats,
    };
}

/** Compact only exact prefixes. Every full row, including an imported one, can start a new history. */
function saveLegacyHypa(entries: LegacyHypaEntry[], newest: LegacyHypaEntry): string {
    const previous = entries[0];
    if (previous?.id === newest.id) {
        newest = { ...previous, ...newest };
        entries = selectLegacyHypa(entries, (entry) => entry !== previous);
    }

    let source = newest.hypa;
    for (const entry of entries) {
        if (entry?.hypaPrefix !== undefined) continue;
        const chunks = entry?.hypa;
        if (!Array.isArray(chunks)) {
            source = [];
            continue;
        }
        if (
            chunks.length &&
            chunks.length <= source.length &&
            chunks.every((chunk, index) => chunk === source[index])
        ) {
            entry.hypaPrefix = chunks.length;
            entry.hypa = [];
        } else {
            source = chunks;
        }
    }
    return "hypa:\n" + JSON.stringify([newest, ...entries], null, 2);
}
