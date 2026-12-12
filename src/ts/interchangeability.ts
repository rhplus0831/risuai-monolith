import { v4 } from "uuid";
import type { RisuModule } from "./process/modules.ts";
import type { character } from "./storage/database.svelte.js";
import { createBlankChar } from "src/ts/characters";

/**
 * Detached conversions between modules and characters. The character's description, first messages and
 * global-note replacement travel as constant lore entries marked `@@indicator character_desc`,
 * `character_first_message` and `replace_global_note`. The reverse conversion extracts them and accepts
 * the legacy `phi` marker. An MCP module cannot convert to a character.
 */

export function convertModuleToCharacter(m: RisuModule): character {
    const char = createBlankChar();

    if (m.mcp) {
        throw new Error("MCP modules are not supported for character conversion.");
    }

    char.name = m.name;
    char.creatorNotes = m.description;
    char.globalLore = safeStructuredClone(m.lorebook || []);
    char.customscript = m.regex || [];
    char.triggerscript = m.trigger || [];
    char.lowLevelAccess = m.lowLevelAccess || false;
    char.hideChatIcon = m.hideIcon || false;
    char.backgroundHTML = m.backgroundEmbedding || "";
    // Writable copies for the caller (an export edits its own copy); a record freezes its own copy.
    char.additionalAssets = (m.assets ?? []).map((asset) => [...asset] as [string, string, string]);
    char.moduleNamespace = m.namespace;
    char.customModuleToggle = m.customModuleToggle || "";
    char.image = m.icon || "";

    for (let i = 0; i < char.globalLore.length; i++) {
        const lore = safeStructuredClone(char.globalLore[i]);
        if (lore.content.startsWith("@@indicator replace_global_note") || lore.content.startsWith("@@indicator phi")) {
            // Backward compat: pre-rename modules stored global notes under the '@@indicator phi' marker
            char.replaceGlobalNote = lore.content.replace(/^@@indicator\s+(?:replace_global_note|phi)/, "").trim();
            char.globalLore.splice(i, 1);
            i--;
        }
        if (lore.content.startsWith("@@indicator character_desc")) {
            char.desc = lore.content.replace("@@indicator character_desc", "").trim();
            char.globalLore.splice(i, 1);
            i--;
        }
        if (lore.content.startsWith("@@indicator character_first_message")) {
            const firstMsgContent = lore.content.replace("@@indicator character_first_message", "").trim();
            const fmMatch = firstMsgContent.match(/<FM>([\s\S]*?)<\/FM>/);
            if (fmMatch) {
                char.firstMessage = fmMatch[1].trim();
            }
            const altFmMatches = [...firstMsgContent.matchAll(/<FM_alt>([\s\S]*?)<\/FM_alt>/g)];
            char.alternateGreetings = altFmMatches.map((m) => m[1].trim());
            char.globalLore.splice(i, 1);
            i--;
        }
    }

    return safeStructuredClone(char);
}

export function convertCharacterToModule(c: Omit<character, "chats" | "chatPage">): RisuModule {
    const mod: RisuModule = {
        name: c.name,
        description: c.creatorNotes,
        lorebook: c.globalLore,
        regex: c.customscript,
        trigger: c.triggerscript,
        lowLevelAccess: c.lowLevelAccess,
        hideIcon: c.hideChatIcon,
        backgroundEmbedding: c.backgroundHTML,
        assets: c.additionalAssets,
        namespace: c.moduleNamespace,
        customModuleToggle: c.customModuleToggle,
        id: v4(),
        icon: c.image,
    };
    mod.lorebook = safeStructuredClone(mod.lorebook || []);

    // Mark generated entries as current so imports preserve literal tags. Copied lore keeps its version.
    if (c.desc) {
        mod.lorebook.push({
            key: "",
            secondkey: "",
            insertorder: 0,
            comment: "From Character Description",
            content: `@@indicator character_desc\n\n${c.desc}`,
            mode: "constant",
            bookVersion: 2,
            alwaysActive: true,
            selective: false,
        });
    }

    if (c.firstMessage || (c.alternateGreetings && c.alternateGreetings.length > 0)) {
        let firstMessages = `<FM>\n${c.firstMessage}\n</FM>`;
        c.alternateGreetings ??= [];
        for (let i = 0; i < c.alternateGreetings.length; i++) {
            firstMessages += `\n<FM_alt>\n${c.alternateGreetings[i]}\n</FM_alt>`;
        }

        mod.lorebook.push({
            key: "",
            secondkey: "",
            insertorder: 0,
            comment: "From First Messages",
            content: `@@indicator character_first_message\n\n${firstMessages}`,
            mode: "constant",
            bookVersion: 2,
            alwaysActive: false,
            selective: false,
        });
    }

    if (c.replaceGlobalNote) {
        mod.lorebook.push({
            key: "",
            secondkey: "",
            insertorder: 0,
            comment: "From Global Note Replacement",
            content: `@@indicator replace_global_note\n\n${c.replaceGlobalNote}`,
            mode: "constant",
            bookVersion: 2,
            alwaysActive: true,
            selective: false,
        });
    }

    return safeStructuredClone(mod);
}
