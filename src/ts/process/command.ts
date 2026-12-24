import { isRetiredMultisend } from "../../../shared/slashCommands.ts";
import { isRunTriggerTarget } from "../../../shared/triggers.ts";
import { language } from "src/lang";
import { selectedCharacter } from "../storage/characterStore.svelte";
import { resolveEffectiveCharacterOrAlert } from "../storage/characterVersions.svelte";
import {
    appendMessage,
    type ChatRef,
    currentChatRef,
    ensureChatLoaded,
    findChat,
    isActiveChat,
    pinChat,
    removeMessagesUnasked,
    setMessageText,
} from "../storage/chatStore.svelte";
import { setChatVarOf } from "../parser/chatVar.svelte";
import { alertInput, alertMd, alertNormal, alertSelect } from "../alert";
import { debugLog } from "../diagnostics/debugLog";
import { sayTTS } from "./tts";
import { risuChatParser } from "../parser/parser.svelte";
import { loadLoreBookV3Prompt } from "./lorebook.svelte";
import { runServerManualTrigger } from "./serverCommands";

/**
 * Executes slash-command pipelines typed in the composer against a captured, pinned chat. `processMultiCommand` loads
 * the chat only for recognized commands and passes its ref to chat operations and CBS parsing. Calculator variable lookup follows
 * `src/ts/process/infunctions.ts`. An unknown command returns false after any earlier effects, allowing the caller to
 * treat the line as text. A chat deleted or moved to trash while a command waits consumes that command without effect.
 * Manual triggers delegate to `src/ts/process/serverCommands.ts`.
 */

/**
 * Runs a command line typed in the chat input. Every command writes to and reads (CBS arguments,
 * lore) `ref`: by default the chat selected when the line started. `/trigger` runs on the server (a
 * server trigger's `v2Command` runs on the server too). The chat is pinned (kept loaded) for the
 * whole line, and loaded only after recognizing a command that needs argument evaluation. Without a
 * chat (`ref` null), the commands in `chatCommands` are consumed with no effect.
 *
 * `|` outside double quotes pipes commands until `/send`, `/sendas`, or `/comment` takes the rest of the
 * input as text, trimming only its edges. The retired `/multisend` consumes the rest of the line and shows
 * one removal notice. Other commands remove one surrounding double quote pair from
 * their argument. Each command's result fills the first `{{pipe}}` and the first `{{slot}}` of the next
 * one's argument, and is that argument when it has none. `false` means the line
 * contains an unknown command, even when an earlier part of it ran: the screen then sends the line as
 * ordinary text. `/send` only appends a user message; it does not generate.
 *
 * Throws, before any command ran, when the line works from the chat's end and the chat does not end with
 * the message this tab held last: the screen shows the error and keeps the line.
 */
export async function processMultiCommand(command: string, ref: ChatRef | null = currentChatRef()) {
    const release = ref ? pinChat(ref) : null;
    try {
        return await processPinnedCommands(command, ref);
    } finally {
        release?.();
    }
}

async function processPinnedCommands(command: string, ref: ChatRef | null) {
    let pipe: string | undefined = "";
    const splited: string[] = [];
    let lastIndex = 0;
    let quoteDepth = false;
    for (let i = 0; i < command.length; i++) {
        if (i === lastIndex) {
            const segment = command.slice(lastIndex);
            if (isRetiredMultisend(segment) || matchTextCommand(segment)) break;
        }
        const char = command[i];
        if (char === '"') {
            quoteDepth = !quoteDepth;
        } else if (char === "|" && quoteDepth === false) {
            splited.push(command.slice(lastIndex, i));
            lastIndex = i + 1;
        }
    }
    splited.push(command.slice(lastIndex));
    // The first command's load can bring messages behind the last one that was on screen.
    const shown = ref && splited.some(worksFromEnd) ? { last: findChat(ref)?.message.at(-1)?.chatId } : null;
    for (let i = 0; i < splited.length; i++) {
        if (i > 0 && ref && (!findChat(ref) || !isActiveChat(ref))) {
            // The chat was deleted or trashed while an earlier command waited: the line is consumed, not sent.
            return "";
        }
        // A terminal /trigger returns undefined. A following command always receives text.
        const result = await processCommand(splited[i].trim(), pipe ?? "", ref, i === 0 ? shown : null);
        if (result === false) {
            return false;
        } else {
            pipe = result;
        }
    }
    return pipe;
}

/**
 * Add commands to this switch, `commandNames` and the shared `/?` help, and to `chatCommands` when they
 * read or write the chat. `shown` names the last message held when the line was sent, for the first
 * command of a line that works from the chat's end (`worksFromEnd`).
 */
async function processCommand(
    command: string,
    pipe: string,
    ref: ChatRef | null,
    shown: { last: string | undefined } | null,
): Promise<false | string | undefined> {
    const retired = isRetiredMultisend(command);
    let { commandName, arg, namedArg } = commandParser(command, pipe);
    if (!retired && !commandNames.has(commandName)) return false;
    if (!retired && ref && !(await ensureChatLoaded(ref))) return "";
    // The card the chat uses (a chat pinned to a character version runs on that snapshot). A gone or
    // unreadable snapshot is alerted and consumes the command like a missing owner.
    const currentChar = ref ? await resolveEffectiveCharacterOrAlert(ref) : selectedCharacter();
    if (!currentChar || currentChar.type === "group") {
        // Consume the recognized command when its owner is missing or archived.
        return "";
    }
    if (retired) {
        alertNormal(language.multisendRemoved);
        return "";
    }
    // The chat as it is now; chat writes go through the chat module, addressed by `ref`.
    const currentChat = ref ? findChat(ref) : undefined;
    if (ref ? !currentChat || !isActiveChat(ref) : chatCommands.has(commandName)) {
        // Consume the command when its chat was deleted or trashed during the waits above, or when it
        // needs a chat and there is none.
        return "";
    }
    if (shown && currentChat.message.at(-1)?.chatId !== shown.last) {
        // The line would delete, or write into, messages the person has not seen. It stops before its
        // first command, so sending it again repeats none of them.
        throw new Error(language.slashCommandEndNotShown);
    }

    if (!arg) {
        arg = pipe;
    }

    arg = risuChatParser(arg, {
        chara: currentChar,
        chatRef: ref,
    });

    const namedArgKeys = Object.keys(namedArg);
    for (const key of namedArgKeys) {
        namedArg[key] = risuChatParser(namedArg[key], {
            chara: currentChar,
            chatRef: ref,
        });
    }

    switch (commandName) {
        //STScript compatibility commands
        case "input": {
            pipe = await alertInput(arg);
            return pipe;
        }
        case "echo":
        case "popup": {
            alertNormal(arg);
            return pipe;
        }
        case "pass": {
            pipe = arg;
            return pipe;
        }
        case "buttons": {
            if (namedArg.labels) {
                try {
                    const JSONLabels = JSON.parse(namedArg.labels);
                    if (Array.isArray(JSONLabels)) {
                        pipe = await alertSelect(JSONLabels);
                    }
                } catch (error) {}
            }
            return pipe;
        }
        case "speak": {
            await sayTTS(currentChar, arg);
            return pipe;
        }
        case "send": {
            appendMessage(ref, { role: "user", data: arg });
            return pipe;
        }
        case "sendas": {
            //name not implemented
            appendMessage(ref, { role: "char", data: arg });
            return pipe;
        }
        case "comment": {
            //works differently, but its close enough
            const addition = `<Comment>\n${arg}\n</Comment>`;
            const last = currentChat.message.at(-1);
            if (last) {
                setMessageText(ref, last.chatId, last.data + addition);
            }
            return pipe;
        }
        case "cut": {
            const range = /^(-?\d+)-(\d+)$/.exec(arg);
            if (range) {
                // Keeps the messages of the range (as `Array.slice` does), removes the rest.
                const [, start, end] = range;
                const kept = new Set(currentChat.message.slice(parseInt(start), parseInt(end)));
                removeMessagesUnasked(
                    ref,
                    currentChat.message.filter((message) => !kept.has(message)).map((message) => message.chatId),
                );
            } else if (/^-?\d+$/.test(arg)) {
                // Removes the one message at the index; negative indexes count from the end.
                const target = currentChat.message.at(parseInt(arg));
                if (target) {
                    removeMessagesUnasked(ref, [target.chatId]);
                }
            } else {
                //For risu, doesn'ts work for STScript
                removeMessagesUnasked(ref, [arg]);
            }
            return pipe;
        }
        case "del": {
            // Keeps the last `size` messages, all of them in a shorter chat, and removes the rest. A
            // negative or missing size removes nothing.
            const size = parseInt(arg);
            if (size >= 0) {
                const kept = new Set(currentChat.message.slice(Math.max(0, currentChat.message.length - size)));
                removeMessagesUnasked(
                    ref,
                    currentChat.message.filter((message) => !kept.has(message)).map((message) => message.chatId),
                );
            }
            return pipe;
        }
        case "len": {
            try {
                const parsed = JSON.parse(arg);
                if (Array.isArray(parsed)) {
                    pipe = parsed.length.toString();
                }
            } catch (error) {}
            return pipe;
        }
        case "setvar": {
            // One variable merged (`setChatVarOf`): the chat's other variables stay as stored.
            setChatVarOf(ref, namedArg["key"], arg);
            return "";
        }
        case "addvar": {
            const current = findChat(ref)?.scriptstate?.["$" + namedArg["key"]];
            setChatVarOf(ref, namedArg["key"], (Number(current) + Number(arg)).toString());
            return "";
        }
        case "getvar": {
            // A read: a missing variable answers "null" and nothing is written.
            const value = findChat(ref)?.scriptstate?.["$" + namedArg["key"]];
            pipe = value === undefined || value === null ? "null" : value.toString();
            return pipe;
        }
        case "test_lorebook": {
            const p = await loadLoreBookV3Prompt(ref);
            debugLog(p);
            alertNormal(p.actives.map((e) => e.prompt).join("§"));
            return JSON.stringify(p);
        }
        case "trigger": {
            if (!ref || !isRunTriggerTarget(arg)) {
                return;
            }
            await runServerManualTrigger(currentChar, arg, ref);
            return;
        }
        case "?": {
            alertMd(language.slashCommandHelp);
            return "help";
        }
    }
    return false;
}

const commandNames = new Set([
    "input",
    "echo",
    "popup",
    "pass",
    "buttons",
    "speak",
    "send",
    "sendas",
    "comment",
    "cut",
    "del",
    "len",
    "setvar",
    "addvar",
    "getvar",
    "test_lorebook",
    "trigger",
    "?",
]);

/** The commands that use `ref` or `currentChat` without a null check of their own. */
const chatCommands = new Set([
    "send",
    "sendas",
    "comment",
    "cut",
    "del",
    "setvar",
    "addvar",
    "getvar",
    "test_lorebook",
]);

/**
 * Whether a written command works from the end of the chat: `/comment`, `/del`, and a `/cut` by a negative
 * index, by a range (it also removes what lies behind it) or by a value known only when it runs.
 */
function worksFromEnd(command: string): boolean {
    const { commandName, arg } = commandParser(command.trim(), "{{pipe}}");
    if (commandName === "cut") return !arg || /\{\{|^-\d+$|^-?\d+-\d+$/.test(arg);
    return commandName === "comment" || commandName === "del";
}

function matchTextCommand(command: string) {
    return /^\s*\/?(send|sendas|comment)(?=\s|$)/.exec(command);
}

function commandParser(command: string, pipe: string) {
    const textCommand = matchTextCommand(command);
    if (textCommand) {
        const arg = command
            .slice(textCommand[0].length)
            .trim()
            .replace("{{pipe}}", pipe) //STScript compatibility
            .replace("{{slot}}", pipe); //Risu default
        return { commandName: textCommand[1], arg, namedArg: {} };
    }
    if (command.startsWith("/")) {
        command = command.slice(1);
    }
    const sliced = command.split(" ").filter((e) => e != "");
    const commandName = sliced[0];
    let argArray: string[] = [];
    let namedArg: { [key: string]: string } = {};
    for (let i = 1; i < sliced.length; i++) {
        if (sliced[i].includes("=")) {
            const [key, value] = sliced[i].split("=");
            namedArg[key] = value;
        } else {
            argArray.push(sliced[i]);
        }
    }
    let arg = argArray.join(" ");
    if (arg.length >= 2 && arg.startsWith('"') && arg.endsWith('"')) {
        arg = arg.slice(1, -1);
    }
    arg = arg
        .replace("{{pipe}}", pipe) //STScript compatibility
        .replace("{{slot}}", pipe); //Risu default
    return { commandName, arg, namedArg };
}
