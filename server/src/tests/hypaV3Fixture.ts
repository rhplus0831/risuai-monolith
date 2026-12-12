import type { OpenAIChat } from "../../../shared/openai.ts";
import type { MemoryHost, MemoryTokenizer } from "../prompt/memory/host.ts";
import {
    emptyHypaV3Execution,
    executeHypaV3Plan,
    type HypaV3Result,
    type HypaV3Room,
    planHypaV3Summaries,
    prepareHypaV3,
    selectHypaV3,
} from "../prompt/memory/hypav3.ts";

/**
 * Run the server parts against the frozen browser fixture. The experimental client reported
 * planning errors before making requests and charged all planned windows even on provider failure.
 * Standard mode ran the valid prefix and charged only the completed windows on provider failure.
 */
export async function runHypaV3Fixture(
    host: MemoryHost,
    chats: OpenAIChat[],
    currentTokens: number,
    maxContextTokens: number,
    room: HypaV3Room,
    tokenizer: MemoryTokenizer,
): Promise<HypaV3Result> {
    const outcome = await prepareHypaV3(host, chats, currentTokens, maxContextTokens, room, tokenizer);
    if (!outcome.ok) return outcome.result;
    const { prepared } = outcome;
    const plan = await planHypaV3Summaries(prepared);
    const experimental = prepared.implementation === "experimental";
    const execution =
        experimental && plan.error !== undefined
            ? emptyHypaV3Execution(prepared)
            : await executeHypaV3Plan(host, prepared, plan, { checkpoint: () => "committed" });
    if (execution.endReason !== "complete" && execution.endReason !== "providerFailed") {
        throw new Error(`Unexpected fixture stop: ${execution.endReason}`);
    }
    const failed = execution.endReason === "providerFailed";
    if (failed || plan.error !== undefined) {
        return {
            currentTokens: failed && !experimental ? execution.currentTokens : plan.predictedTokens,
            chats,
            error: failed ? execution.error : plan.error,
            memory: execution.baseline ?? { summaries: [] },
        };
    }
    return selectHypaV3(host, prepared, execution);
}
