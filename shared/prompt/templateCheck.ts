import type { PromptItem } from "../prompt.ts";

/**
 * Checks structural coverage of a `shared/prompt.ts` prompt template without changing it.
 * Missing templates return no warnings. Range connectivity is checked by matching endpoints,
 * not by building the final prompt or verifying token budgets; warnings do not block a send.
 */

/** The prompt template's structural warnings (shared by the client and the server). */
export function templateCheck(db: { promptTemplate?: PromptItem[] }) {
    const temp = db.promptTemplate;
    if (!temp) {
        return [];
    }

    let mainPrompts = 0;
    let notePrompts = 0;
    let endRanges: number[] = [];
    let startRanges: number[] = [];
    let hasDescription = false;
    let hasLorebook = false;
    let dynamicItems = 0;
    let firstChatIndex = -1;
    let firstDynamicIndex = -1;
    let lastMemoryIndex = -1;
    let reachEnd = false;

    for (let i = 0; i < temp.length; i++) {
        const c = temp[i];
        if (c.type === "jailbreak" || c.type === "plain") {
            if (c.type2 === "globalNote") {
                notePrompts++;
            }
            if (c.type2 === "main") {
                mainPrompts++;
            }
        } else if (c.type === "chat") {
            if (firstChatIndex === -1) {
                firstChatIndex = i;
            }
            if (c.rangeStart !== -1000) {
                if (c.rangeStart !== 0) {
                    startRanges.push(c.rangeStart);
                }
                if (c.rangeEnd !== "end") {
                    endRanges.push(c.rangeEnd);
                } else {
                    reachEnd = true;
                }
            }
        } else if (c.type === "description") {
            hasDescription = true;
        } else if (c.type === "lorebook") {
            hasLorebook = true;
        } else if (c.type === "memory") {
            lastMemoryIndex = i;
        } else if (c.type === "dynamic") {
            if (firstDynamicIndex === -1) {
                firstDynamicIndex = i;
            }
            dynamicItems++;
        }
    }

    let warnings: string[] = [];

    let unresolvedRanges = startRanges
        .filter((x) => !endRanges.includes(x))
        .concat(endRanges.filter((x) => !startRanges.includes(x)));

    if (mainPrompts === 0) {
        warnings.push("No main prompt entry found");
    }
    if (mainPrompts > 1) {
        warnings.push("Multiple main prompt entries found, this can result in unexpected behavior");
    }
    if (notePrompts === 0) {
        warnings.push("No global notes entry found");
    }
    if (notePrompts > 1) {
        warnings.push("Multiple global notes entries found, this can result in unexpected behavior");
    }
    if (!hasDescription) {
        warnings.push("No description entry found");
    }
    if (!hasLorebook) {
        warnings.push("No lorebook entry found");
    }
    if (dynamicItems > 1) {
        warnings.push("Multiple dynamic content entries found, only the first one is used");
    }
    if (firstDynamicIndex !== -1 && lastMemoryIndex > firstDynamicIndex) {
        warnings.push(
            "Dynamic content entry is placed before a memory entry, which prevents long-term memory from reusing prompt cache",
        );
    }
    if (firstDynamicIndex !== -1 && firstChatIndex !== -1 && firstDynamicIndex < firstChatIndex) {
        warnings.push(
            "Dynamic content entry is placed before chat history; chat messages after it will not reuse prompt cache when dynamic content changes",
        );
    }
    if (!reachEnd) {
        warnings.push('No chat entry found with range end set to "Until chat end"');
    }

    if (unresolvedRanges.length > 0) {
        warnings.push(`Chat are not connected: [${unresolvedRanges.join(", ")}]`);
    }

    return warnings;
}
