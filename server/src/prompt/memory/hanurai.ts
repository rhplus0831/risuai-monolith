import type { OpenAIChat } from "../../../../shared/openai.ts";
import { HypaProcesser } from "../embeddings.ts";
import type { MemoryHost, MemoryTokenizer } from "./host.ts";

/**
 * Hanurai memory on the server (`db.hanuraiEnable`, ahead of HypaV2 and HypaV3 in
 * `server/src/prompt/assemble.ts`), on the job's `MemoryHost` (`host.ts`): the oldest chats are dropped
 * to leave `hanuraiTokens` of room, which a `supaMemory` card fills with the earlier chats' texts
 * (paragraphs with `hanuraiSplit`) most similar to the last few chats, through the job's embeddings.
 * It keeps no memory of its own: nothing is returned to write, and the chat's memory fields stay as
 * they are.
 */

const maxRecentChatQuery = 4;
const searchDocumentPrefix = "search_document: ";
const prefixLength = searchDocumentPrefix.length;

/**
 * `hanuraiMemory` of the former `src/ts/process/memory/hanuraiMemory.ts` on a
 * `MemoryHost`. Where the client alerts and returns `false` (no chat left to drop), this returns the
 * alert's text as `alert`: the caller ends the send with it, without the inlay error message.
 * Two deliberate departures from the former client: the `search_document: ` prefix is cut by its own
 * length, and a retrieved document that is still among the kept chats' texts is skipped.
 */
export async function hanuraiMemory(
    host: MemoryHost,
    chats: OpenAIChat[],
    arg: {
        currentTokens: number;
        maxContextTokens: number;
        tokenizer: MemoryTokenizer;
        /** `language.errors.toomuchtoken`. */
        tooMuchToken: string;
    },
): Promise<{ tokens: number; chats: OpenAIChat[] } | { alert: string }> {
    const db = host.db;
    const tokenizer = arg.tokenizer;
    let tokens = arg.currentTokens + db.hanuraiTokens;
    // With the entire history retained, every document would be skipped as a duplicate.
    if (tokens <= arg.maxContextTokens) {
        host.fence();
        chats.unshift({ role: "system", memo: "supaMemory", content: "" });
        return { tokens: arg.currentTokens, chats };
    }
    const candidates: string[] = [];
    const queryStartIndex = chats.length - maxRecentChatQuery;
    for (const [index, chat] of chats.entries()) {
        if (queryStartIndex < index) {
            break;
        }
        if (!chat?.content?.trim()) {
            continue;
        }
        if (db.hanuraiSplit) {
            const splited = chat.content.split("\n\n");
            for (const split of splited) {
                if (!split.trim()) {
                    continue;
                }
                candidates.push(searchDocumentPrefix + split.trim());
            }
        } else {
            candidates.push(searchDocumentPrefix + chat.content.trim());
        }
    }
    host.fence();

    const scoredResults: { [key: string]: number } = {};
    if (candidates.length > 0) {
        const processor = new HypaProcesser(host.embeddings);
        await processor.addText(candidates);
        host.fence();
        const queries = chats
            .slice(1 - maxRecentChatQuery)
            .reverse()
            .flatMap((chat, index) =>
                chat?.content ? [{ text: "search_query: " + chat.content, distance: index + 1 }] : [],
            );
        const vectors = await processor.getCachedQueries(queries.map((query) => query.text));
        for (const [index, vector] of vectors.entries()) {
            host.fence();
            for (const [text, score] of processor.similaritySearchVectorWithScore(vector)) {
                scoredResults[text] = (scoredResults[text] || 0) + score / queries[index].distance;
            }
        }
    }
    const vectorResult = Object.entries(scoredResults).sort((a, b) => b[1] - a[1]);

    while (tokens > arg.maxContextTokens) {
        const poped = chats.shift();
        if (!poped) {
            return { alert: arg.tooMuchToken + "\n\nRequired Tokens: " + tokens };
        }
        tokens -= await tokenizer.tokenizeChat(poped);
    }

    const keptDocumentTexts = new Set<string>();
    for (const chat of chats) {
        if (!chat?.content?.trim()) {
            continue;
        }
        const texts = db.hanuraiSplit ? chat.content.split("\n\n") : [chat.content];
        for (const text of texts) {
            if (text.trim()) {
                keptDocumentTexts.add(text.trim());
            }
        }
    }

    tokens -= db.hanuraiTokens;

    let resultTexts: string[] = [];
    for (const vector of vectorResult) {
        if (keptDocumentTexts.has(vector[0].substring(prefixLength))) {
            continue;
        }
        const tokenized =
            (await tokenizer.tokenizeChat({
                role: "system",
                memo: "supaMemory",
                content: vector[0].substring(prefixLength),
            })) + 2;
        tokens += tokenized;
        if (tokens >= arg.maxContextTokens) {
            tokens -= tokenized;
            break;
        }
        resultTexts.push(vector[0].substring(prefixLength));
    }
    chats.unshift({
        role: "system",
        memo: "supaMemory",
        content: resultTexts.join("\n\n"),
    });
    return {
        tokens,
        chats,
    };
}
