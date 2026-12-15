// Prompt template items persisted in presets (`.risup`). Never rename `PromptItem.type` (STRUCTURE D5).

export type PromptItem =
    PromptItemPlain | PromptItemTyped | PromptItemChat | PromptItemAuthorNote | PromptItemChatML | PromptItemCache;
export type PromptType = PromptItem["type"];
export type PromptSettings = {
    assistantPrefill: string;
    postEndInnerFormat: string;
    sendChatAsSystem: boolean;
    sendName: boolean;
    utilOverride: boolean;
    customChainOfThought?: boolean;
    maxThoughtTagDepth?: number;
    trimStartNewChat?: boolean;
    /**
     * How lorebook entries are placed to keep the prompt in front of the chat history unchanged between
     * sends (see `loreCacheApplies` for the templates it works with). `"split"`: always-active entries
     * stay in the `lorebook` card and the other entries go right before the latest user turn. Missing or
     * any other value: every entry stays in the card.
     */
    loreCacheMode?: "split" | "snapshot";
};

/**
 * Whether `PromptSettings.loreCacheMode` can take effect with `template`: it has exactly one `lorebook`
 * card, that card comes before the first `chat` card, and it has no `cache` card. A `cache` card puts
 * its markers by depth from its own place, so text moved in front of the latest user turn could land
 * inside the part a marker covers. A missing template never applies.
 */
export function loreCacheApplies(template: readonly PromptItem[] | null | undefined): boolean {
    if (!template) {
        return false;
    }
    let lorebook = -1;
    let firstChat = -1;
    for (let i = 0; i < template.length; i++) {
        const type = template[i].type;
        if (type === "cache") {
            return false;
        }
        if (type === "lorebook") {
            if (lorebook !== -1) {
                return false;
            }
            lorebook = i;
        } else if (type === "chat" && firstChat === -1) {
            firstChat = i;
        }
    }
    return lorebook !== -1 && firstChat !== -1 && lorebook < firstChat;
}

export type PromptRole = "user" | "bot" | "system";

export interface PromptItemPlain {
    type: "plain" | "jailbreak" | "cot";
    type2: "normal" | "globalNote" | "main";
    text: string;
    role: PromptRole;
    name?: string;
}

export interface PromptItemChatML {
    type: "chatML";
    text: string;
    name?: string;
}

export interface PromptItemTyped {
    type: "persona" | "description" | "lorebook" | "postEverything" | "memory";
    innerFormat?: string;
    role2?: PromptRole;
    name?: string;
}

export interface PromptItemAuthorNote {
    type: "authornote";
    innerFormat?: string;
    defaultText?: string;
    role2?: PromptRole;
    name?: string;
}

export interface PromptItemChat {
    type: "chat";
    rangeStart: number;
    rangeEnd: number | "end";
    chatAsOriginalOnSystem?: boolean;
    name?: string;
}

export interface PromptItemCache {
    type: "cache";
    name: string;
    depth: number;
    role: "user" | "assistant" | "system" | "all";
}
