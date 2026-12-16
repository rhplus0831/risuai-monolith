// Prompt template items persisted in presets (`.risup`). Never rename `PromptItem.type` (STRUCTURE D5).

export type PromptItem =
    | PromptItemPlain
    | PromptItemTyped
    | PromptItemChat
    | PromptItemAuthorNote
    | PromptItemChatML
    | PromptItemCache
    | PromptItemDynamic;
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
     * stay in the `lorebook` card and the other entries go to the template's `dynamic` card, or without
     * one right before the latest user turn. Missing or any other value: every entry stays in the card.
     */
    loreCacheMode?: "split" | "snapshot";
};

/**
 * Whether `PromptSettings.loreCacheMode` can take effect with `template`: it has exactly one `lorebook`
 * card, that card comes before the first `chat` card and before the first `dynamic` card if there is
 * one, and it has no `cache` card. A `cache` card puts its markers by depth from its own place, so text
 * moved in front of the latest user turn could land inside the part a marker covers. A `dynamic` card in
 * front of the `lorebook` card would put text that changes on every send before the card: taking
 * entries out of the card would then save nothing, and the snapshot's prefix hash would not see that
 * text. A missing template never applies.
 */
export function loreCacheApplies(template: readonly PromptItem[] | null | undefined): boolean {
    if (!template) {
        return false;
    }
    let lorebook = -1;
    let firstChat = -1;
    let firstDynamic = -1;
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
        } else if (type === "dynamic" && firstDynamic === -1) {
            firstDynamic = i;
        }
    }
    return (
        lorebook !== -1 && firstChat !== -1 && lorebook < firstChat && (firstDynamic === -1 || lorebook < firstDynamic)
    );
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

/**
 * Where the text that can change on every send goes, kept apart so the prompt in front of it stays
 * cacheable: the lorebook cache's tail, then Structured Memory's volatile part. Only a template's first
 * one counts. Without one, that text goes right before the latest user turn.
 */
export interface PromptItemDynamic {
    type: "dynamic";
    name?: string;
}
