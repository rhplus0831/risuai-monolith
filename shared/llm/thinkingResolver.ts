import { LLMFlags, type LLMParameter } from "../llm.ts";

/**
 * Resolves thinking modes and reasoning effort from catalogue capabilities without changing persisted preferences.
 * Budget mode becomes adaptive only when budget thinking is absent and adaptive thinking is present; all other
 * values, including undefined and unsupported selections, pass through for request and display callers.
 */

/** The stored Claude thinking preference. */
export type ClaudeThinkingType = "off" | "budget" | "adaptive";

/** Resolves the request and display mode; the stored value is never rewritten. */
export function resolveClaudeThinkingType(
    flags: readonly LLMFlags[],
    thinkingType: ClaudeThinkingType | undefined,
): ClaudeThinkingType | undefined {
    if (
        thinkingType === "budget" &&
        !flags.includes(LLMFlags.claudeThinking) &&
        flags.includes(LLMFlags.claudeAdaptiveThinking)
    ) {
        return "adaptive";
    }
    return thinkingType;
}

/** A saved low, minimal or disabled effort can carry over from a model with a lower minimum. */
export function resolveReasoningEffort(parameters: readonly LLMParameter[], effort: number) {
    if (effort < 1 && parameters.includes("reasoning_effort_min_medium")) return "medium";
    switch (effort) {
        case -1:
            return parameters.includes("reasoning_effort_none") ? "none" : "minimal";
        case 0:
            return "low";
        case 2:
            return "high";
        case 3:
            return parameters.includes("reasoning_effort_xhigh") ? "xhigh" : "high";
        case 4:
            return parameters.includes("reasoning_effort_max")
                ? "max"
                : parameters.includes("reasoning_effort_xhigh")
                  ? "xhigh"
                  : "high";
        default:
            return "medium";
    }
}
