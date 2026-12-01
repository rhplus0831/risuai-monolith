import type { Chat, character, groupChat } from "../../../../shared/database.ts";
import type { OpenAIChat } from "../../../../shared/openai.ts";
import { stringlizeChat } from "../../llm/stringlize.ts";
import { HypaProcesser } from "../embeddings.ts";
import type { MemoryHost, MemoryTokenizer } from "./host.ts";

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
 * statement for statement, on a `MemoryHost`. A provider's answer in an error text is redacted.
 *
 * `Chat.supaMemoryData` (read from `room`, returned as `memory`) is one of two texts, told apart by
 * its first line: SupaMemory's `lastId + "\n" + summary` (the id of the message the next run resumes
 * at, normally the first one left unsummarized, since a read drops the chats before it; then the
 * summary), or HypaMemory's `"hypa:\n"` followed by the JSON of `HypaData[]` (newest first). Each
 * mode refuses the other's text with an error, except that `asHyper` starts over from a SupaMemory
 * text. Nothing is summarized, and no `memory` is returned, while the count fits the context.
 */
export async function supaMemory(
    host: MemoryHost,
    chats: OpenAIChat[],
    currentTokens: number,
    maxContextTokens: number,
    room: Chat,
    char: character | groupChat,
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
        let HypaData: HypaData[] = [];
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
            const splited = room.supaMemoryData.split("\n");
            let id = splited.splice(0, 1)[0];
            const data = splited.join("\n");

            if (arg.asHyper && !id.startsWith("hypa:")) {
                supaMemory = "";
            } else {
                if (id.startsWith("hypa:")) {
                    if (!arg.asHyper) {
                        return {
                            currentTokens: currentTokens,
                            chats: chats,
                            error: "SupaMemory: Data saved in hypaMemory, loaded as SupaMemory.",
                        };
                    }
                    HypaData = JSON.parse(data.trim());
                    if (!Array.isArray(HypaData)) {
                        return {
                            currentTokens: currentTokens,
                            chats: chats,
                            error: "hypaMemory: hypaMemory isn't Array",
                        };
                    }

                    let indexSelected = -1;
                    for (let j = 0; j < HypaData.length; j++) {
                        const cursor = cursorIndex(HypaData[j].id);
                        if (cursor < 0) continue;
                        lastId = HypaData[j].id;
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

                    supaMemory = HypaData[indexSelected].supa;
                    hypaChunks = HypaData[indexSelected].hypa;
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

        if (currentTokens < maxContextTokens) {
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

        async function summarize(stringlizedChat: string): Promise<string | SupaResult> {
            if (db.supaModelType === "distilbart") {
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

            let result = "";

            if (db.supaModelType !== "subModel") {
                const promptbody = stringlizedChat + "\n\n" + supaPrompt + "\n\nOutput:";

                const da = await host.completions({
                    model:
                        db.supaModelType === "curie"
                            ? "text-curie-001"
                            : db.supaModelType === "instruct35"
                              ? "gpt-3.5-turbo-instruct"
                              : "text-davinci-003",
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

                    result = (await da.data)?.choices[0]?.text?.trim();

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
                const parsedPrompt = host.parseChatML(supaPrompt.replaceAll("{{slot}}", stringlizedChat));
                const promptbody: OpenAIChat[] = parsedPrompt ?? [
                    {
                        role: "user",
                        content: stringlizedChat,
                    },
                    {
                        role: "system",
                        content: supaPrompt,
                    },
                ];
                const da = await host.request(promptbody);
                if (
                    da.type === "fail" ||
                    da.type === "streaming" ||
                    da.type === "multiline" ||
                    da.result.trim() === ""
                ) {
                    return {
                        currentTokens: currentTokens,
                        chats: chats,
                        error: "SupaMemory: HTTP: " + da.result,
                    };
                }
                result = da.result;
            }
            return result;
        }

        // A hidden cursor with no eligible successor has no new source to summarize.
        while (!exhaustedCursor && currentTokens > maxContextTokens) {
            const beforeToken = currentTokens;
            let maxChunkSize = Math.floor(maxContextTokens / 3);
            if (db.maxSupaChunkSize < maxChunkSize) {
                maxChunkSize = db.maxSupaChunkSize;
            }
            let summarized = false;
            let chunkSize = 0;
            let stringlizedChat = "";
            let spiceLen = 0;
            while (true) {
                const cont = chats[spiceLen];
                if (!cont) {
                    currentTokens = beforeToken;
                    stringlizedChat = "";
                    chunkSize = 0;
                    spiceLen = 0;
                    if (summarized) {
                        if (maxChunkSize < 500) {
                            return {
                                currentTokens: currentTokens,
                                chats: chats,
                                error: "Not Enough Tokens to summarize in SupaMemory",
                            };
                        }
                        maxChunkSize = maxChunkSize * 0.7;
                    } else {
                        const result = await summarize(supaMemory);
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
                if (chunkSize + tokens > maxChunkSize) {
                    if (stringlizedChat === "") {
                        if (cont.role !== "function" && cont.role !== "system") {
                            stringlizedChat += `${cont.role === "assistant" ? (char.type === "group" ? "" : char.name) : host.userName()}: ${cont.content}\n\n`;
                            spiceLen += 1;
                            currentTokens -= tokens;
                            chunkSize += tokens;
                        }
                    }
                    lastId = cont.memo as string;
                    break;
                }
                stringlizedChat += `${cont.role === "assistant" ? (char.type === "group" ? "" : char.name) : host.userName()}: ${cont.content}\n\n`;
                spiceLen += 1;
                currentTokens -= tokens;
                chunkSize += tokens;
            }
            chats.splice(0, spiceLen);

            if (stringlizedChat !== "") {
                const result = await summarize(stringlizedChat);

                if (typeof result !== "string") {
                    return result;
                }

                const tokenz = await tokenize(result + "\n\n");
                hypaChunks.push(result.replace(/\n+/g, "\n"));

                let SupaMemoryList = supaMemory.split("\n\n").filter((value) => value.length > 1);
                if (SupaMemoryList.length >= (arg.asHyper ? 3 : 4)) {
                    const oldSupaMemory = supaMemory;
                    const result = await summarize(supaMemory);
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

            if (HypaData[0] && HypaData[0].id === lastId) {
                HypaData[0].hypa = hypaChunks;
                HypaData[0].supa = supaMemory;
            } else {
                HypaData.unshift({
                    id: lastId,
                    hypa: hypaChunks,
                    supa: supaMemory,
                });
            }

            return {
                currentTokens: currentTokens,
                chats: chats,
                memory: exhaustedCursor ? room.supaMemoryData : "hypa:\n" + JSON.stringify(HypaData, null, 2),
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

type HypaData = { id: string; supa: string; hypa: string[] };
