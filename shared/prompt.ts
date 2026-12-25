// Prompt template items persisted in presets (`.risup`). Never rename `PromptItem.type` (STRUCTURE D5).

import type { botPreset } from "./database.ts";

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
     * stay in the `lorebook` card and the other entries go to the template's `dynamic` card. Missing or
     * any other value: every entry stays in the card.
     */
    loreCacheMode?: "split" | "snapshot";
    /**
     * Allow this prompt preset to send even when its template's `dynamic` card presence disagrees with
     * the global `preferDynamicSlot` preference.
     */
    ignoreDynamicSlotPreference?: boolean;
};

function isPromptItem(item: unknown): item is PromptItem {
    return item !== null && typeof item === "object" && typeof (item as { type?: unknown }).type === "string";
}

function findTrailingSplittableEndChat(template: readonly PromptItem[]): number {
    for (let i = template.length - 1; i >= 0; i--) {
        const item = template[i];
        if (!isPromptItem(item)) continue;
        if (item.type === "chat" && (item.rangeEnd === "end" || item.rangeStart === -1000)) {
            return item.rangeStart <= 0 ? i : -1;
        }
    }
    return -1;
}

/** Whether `template` declares at least one `dynamic` slot item. */
export function hasDynamicSlot(template: readonly PromptItem[] | null | undefined): boolean {
    return Array.isArray(template) && template.some((item) => isPromptItem(item) && item.type === "dynamic");
}

/**
 * Whether `template` places its first `dynamic` slot before its first `chat` item. Allowed for
 * memory-centric presets, though chat messages placed after `dynamic` will not reuse prompt cache
 * when dynamic content changes.
 */
export function dynamicSlotBeforeChat(template: readonly PromptItem[] | null | undefined): boolean {
    if (!Array.isArray(template)) return false;
    const firstDynamic = template.findIndex((item) => isPromptItem(item) && item.type === "dynamic");
    if (firstDynamic === -1) return false;
    const firstChat = template.findIndex((item) => isPromptItem(item) && item.type === "chat");
    return firstChat !== -1 && firstDynamic < firstChat;
}

/** Whether `template` places its first `dynamic` slot before an explicit `memory` item. */
export function dynamicSlotBeforeMemory(template: readonly PromptItem[] | null | undefined): boolean {
    if (!Array.isArray(template)) return false;
    const firstDynamic = template.findIndex((item) => isPromptItem(item) && item.type === "dynamic");
    if (firstDynamic === -1) return false;
    return template.some((item, index) => index > firstDynamic && isPromptItem(item) && item.type === "memory");
}

export type DynamicSlotMismatch = "missing" | "unexpected";

/**
 * Checks whether a prompt template's explicit `dynamic` slot agrees with the global
 * `preferDynamicSlot` setting whenever Structured Memory or Lorebook prompt caching is active.
 */
export function checkDynamicSlotPreference(arg: {
    preferDynamicSlot: boolean;
    promptTemplate: readonly PromptItem[] | null | undefined;
    ignoreDynamicSlotPreference?: boolean;
    usesDynamicContent: boolean;
}): DynamicSlotMismatch | null {
    if (!arg.usesDynamicContent || arg.ignoreDynamicSlotPreference === true) {
        return null;
    }
    const hasSlot = hasDynamicSlot(arg.promptTemplate);
    if (arg.preferDynamicSlot && !hasSlot) {
        return "missing";
    }
    if (!arg.preferDynamicSlot && hasSlot) {
        return "unexpected";
    }
    return null;
}

/**
 * Whether `insertDynamicSlotBeforeLastTurn` can safely place a `dynamic` slot right before the final
 * turn without altering short-history behavior or placing dynamic text after trailing cards.
 * Requires no existing `dynamic` slot and a trailing end-covering `chat` item with `rangeStart <= 0`.
 */
export function canInsertDynamicSlotBeforeLastTurn(template: readonly PromptItem[] | null | undefined): boolean {
    if (!Array.isArray(template) || hasDynamicSlot(template)) {
        return false;
    }
    return findTrailingSplittableEndChat(template) !== -1;
}

/**
 * Inserts a `dynamic` slot immediately before the final chat message in `template`.
 * Splits the trailing `chat` item around `-1` when it covers more than the last message.
 * Returns an unchanged copy if a `dynamic` slot already exists or no safe split point exists.
 */
export function insertDynamicSlotBeforeLastTurn(template: readonly PromptItem[]): PromptItem[] {
    if (!Array.isArray(template) || hasDynamicSlot(template)) {
        return Array.isArray(template) ? [...template] : [];
    }
    const lastEndChat = findTrailingSplittableEndChat(template);
    if (lastEndChat === -1) {
        return [...template];
    }
    const next = [...template];
    const card = next[lastEndChat] as PromptItemChat;
    if (card.rangeStart === -1) {
        next.splice(lastEndChat, 0, { type: "dynamic" });
        return next;
    }
    if (card.rangeStart === -1000 || card.rangeStart === 0) {
        next.splice(
            lastEndChat,
            1,
            { ...card, rangeStart: 0, rangeEnd: -1 },
            { type: "dynamic" },
            { ...card, rangeStart: -1, rangeEnd: "end" },
        );
        return next;
    }
    next.splice(
        lastEndChat,
        1,
        { ...card, rangeStart: card.rangeStart, rangeEnd: -1 },
        { type: "dynamic" },
        { ...card, rangeStart: -1, rangeEnd: "end" },
    );
    return next;
}

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/** One text of a preset without a template: `assemblePrompt` splits it at the lines that name a role. */
function textItems(type: "plain" | "jailbreak", type2: PromptItemPlain["type2"], text: string): PromptItemPlain[] {
    const parts = `@@system\n${text}`.split(/@@@?(user|assistant|system)\n/);
    const items: PromptItemPlain[] = [];
    for (let i = 1; i < parts.length; i += 2) {
        const part = parts[i + 1].trim();
        // A text that starts with such a line has nothing in front of it.
        if (part === "" && parts.length > 3) continue;
        const last = items.at(-1);
        // An item cannot hold half a condition: its other half would be sent as text, whatever the condition says.
        if (last && count(last.text, /\{\{#/g) > count(last.text, /\{\{\/(?!\/)/g)) {
            last.text += `\n@@${parts[i]}\n${part}`;
            continue;
        }
        const role = parts[i] === "assistant" ? "bot" : (parts[i] as "user" | "system");
        items.push({ type, type2: items.length === 0 ? type2 : "normal", text: part, role });
    }
    return items;
}

/**
 * The first template of a preset without one: its three texts and the sections of `formatingOrder`, so that the
 * next request holds what `assemblePrompt` made of the same preset before. No item can stand for a character's own
 * system prompt, which only a preset without a template sends. None can take its role from a condition either: one
 * around a line that names a role stays whole, and sends that line as text while it is on.
 */
export function templateFromTexts(
    preset: Pick<botPreset, "mainPrompt" | "jailbreak" | "globalNote" | "formatingOrder" | "promptPreprocess">,
    additionalPrompt: string,
): PromptItem[] {
    const items: PromptItem[] = [];
    for (const section of preset.formatingOrder) {
        switch (section) {
            case "main": {
                const added = preset.promptPreprocess && additionalPrompt ? `\n${additionalPrompt}` : "";
                items.push(...textItems("plain", "main", preset.mainPrompt + added));
                break;
            }
            case "jailbreak":
                // An empty item would only bring up the jailbreak switch in the sidebar.
                if (preset.jailbreak.trim() !== "") items.push(...textItems("jailbreak", "normal", preset.jailbreak));
                break;
            case "globalNote":
                // Also an empty one: a character's own note takes its place.
                items.push(...textItems("plain", "globalNote", preset.globalNote));
                break;
            case "personaPrompt":
                items.push({ type: "persona" });
                break;
            case "authorNote":
                items.push({ type: "authornote" });
                break;
            case "chats":
                items.push({ type: "chat", rangeStart: 0, rangeEnd: -1 });
                break;
            case "lastChat":
                if (items.at(-1)?.type === "chat") {
                    items[items.length - 1] = { type: "chat", rangeStart: 0, rangeEnd: "end" };
                } else {
                    items.push({ type: "chat", rangeStart: -1, rangeEnd: "end" });
                }
                break;
            default:
                items.push({ type: section });
        }
    }
    return items;
}

/**
 * Whether `PromptSettings.loreCacheMode` can take effect with `template`: it has exactly one `lorebook`
 * card, at least one `dynamic` card, that `lorebook` card comes before the first `chat` card and before
 * the first `dynamic` card, and it has no `cache` card. A `cache` card puts its markers by depth from
 * its own place, so dynamic text could land inside the part a marker covers. A `dynamic` card in front
 * of the `lorebook` card would put text that changes on every send before the card: taking entries out
 * of the card would then save nothing, and the snapshot's prefix hash would not see that text. A
 * missing template or one without a `dynamic` card never applies.
 */
export function loreCacheApplies(template: readonly PromptItem[] | null | undefined): boolean {
    if (!template) {
        return false;
    }
    let lorebook = -1;
    let firstChat = -1;
    let firstDynamic = -1;
    for (let i = 0; i < template.length; i++) {
        const item = template[i];
        if (!isPromptItem(item)) continue;
        const type = item.type;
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
        lorebook !== -1 && firstChat !== -1 && firstDynamic !== -1 && lorebook < firstChat && lorebook < firstDynamic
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
 * one counts. Without one, dynamic splitting and lorebook prompt caching stay off.
 */
export interface PromptItemDynamic {
    type: "dynamic";
    name?: string;
}
