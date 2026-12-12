import type { PromptItem, PromptRole } from "../../../shared/prompt.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { debugLog } from "../diagnostics/debugLog";

function normalizeImportedPromptRole(role: unknown): PromptRole {
    if (role === "user" || role === "bot" || role === "system") {
        return role;
    }
    if (role === "assistant" || role === "char") {
        return "bot";
    }
    return "system";
}

/**
 * SillyTavern chat completion uses global character id 100001. Its default preset also carries
 * an earlier order under 100000. Prefer the global order, even when empty, and fall back to the
 * first usable order for older exports. Missing prompt lists or orders leave the preset list
 * importer free to try its native format.
 */
export function convertSillyTavernPrompts(pre: unknown): PromptItem[] | undefined {
    if (!isPlainObject(pre) || !Array.isArray(pre.prompts) || !Array.isArray(pre.prompt_order)) {
        return;
    }
    const orders = pre.prompt_order.filter((entry) => Array.isArray(entry?.order));
    const selected =
        orders.find((entry) => entry.character_id === 100001 || entry.character_id === "100001") ?? orders[0];
    if (!selected) {
        return;
    }

    const items: PromptItem[] = [];
    for (const entry of selected.order) {
        if (!entry?.enabled) {
            continue;
        }
        const prompt = pre.prompts.find((p) => p?.identifier === entry.identifier);
        if (!prompt) {
            debugLog("Prompt not found", entry);
            continue;
        }
        switch (prompt.identifier) {
            case "dialogueExamples":
            case "charPersonality":
            case "scenario":
            case "worldInfoAfter":
                break;
            case "chatHistory":
                items.push({ type: "chat", rangeEnd: "end", rangeStart: 0 });
                break;
            case "worldInfoBefore":
                items.push({ type: "lorebook" });
                break;
            case "charDescription":
                items.push({ type: "description" });
                break;
            case "personaDescription":
                items.push({ type: "persona" });
                break;
            default:
                items.push({
                    type: prompt.identifier === "jailbreak" || prompt.identifier === "nsfw" ? "jailbreak" : "plain",
                    type2: prompt.identifier === "main" ? "main" : "normal",
                    text: prompt.content ?? "",
                    role: normalizeImportedPromptRole(prompt.role),
                });
        }
    }
    if (pre.assistant_prefill) {
        items.push({ type: "postEverything" });
        items.push({
            type: "plain",
            type2: "main",
            text: `{{#if {{prefill_supported}}}}${pre.assistant_prefill}{{/if}}`,
            role: "bot",
        });
    }
    return items;
}
