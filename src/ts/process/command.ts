import { isRetiredMultisend } from "../../../shared/slashCommands.ts";
import { isRunTriggerTarget } from "../../../shared/triggers.ts";
import { language } from "src/lang";
import { selectedCharacter } from "../storage/characterStore.svelte";
import { resolveEffectiveCharacter, type ResolvedEffectiveCharacter } from "../storage/characterVersions.svelte";
import {
    appendMessage,
    chatCoordinates,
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
 * Throws, before any command ran, when the chat's character version cannot be read or is gone, when the
 * line works from the chat's end and the chat does not end with the message this tab held last, and when a
 * number in the line means another message by now. The screen shows the error and keeps the line.
 */
export async function processMultiCommand(command: string, ref: ChatRef | null = currentChatRef()) {
    const release = ref ? pinChat(ref) : null;
    try {
        return await processPinnedCommands(command, ref);
    } finally {
        release?.();
    }
}

/** The commands of a line, and the messages the tab held when it was sent: from number `start` on, of `total`. */
type SentLine = { commands: string[]; held: string[]; start: number; total: number };

/** The messages a line's numbers count in. */
type LineView = {
    /**
     * The chat's message ids once the line's first command has loaded it, changed since only by the line's
     * own commands: a question can stay open while other devices add and delete messages. Null before that,
     * and after a `/trigger`, whose edits belong to the line.
     */
    ids: string[] | null;
    /** Where the line was sent; null once the first command has checked its numbers (`meansTheSame`). */
    sent: SentLine | null;
    /** The card the command before used (`characterOf`). */
    character?: ResolvedEffectiveCharacter["character"];
};

/** The commands of a line as written, cut at each `|` that separates two (`processMultiCommand`). */
function splitLine(command: string): string[] {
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
    return splited;
}

/** Whether a typed line consists of known commands only. Any other line is sent as text. */
export function isCommandLine(line: string): boolean {
    return (
        line.startsWith("/") &&
        splitLine(line).every((part) => {
            const command = part.trim();
            return isRetiredMultisend(command) || commandNames.has(commandParser(command, "").commandName);
        })
    );
}

async function processPinnedCommands(command: string, ref: ChatRef | null) {
    let pipe: string | undefined = "";
    const splited = splitLine(command);
    const { startIndex: start = 0, totalMessages: total = 0 } = chatCoordinates(ref) ?? {};
    const held = ref ? (findChat(ref)?.message ?? []).map((message) => message.chatId) : [];
    const view: LineView = { ids: null, sent: { commands: splited, held, start, total } };
    for (let i = 0; i < splited.length; i++) {
        if (i > 0 && ref && (!findChat(ref) || !isActiveChat(ref))) {
            // The chat was deleted or trashed while an earlier command waited: the line is consumed, not sent.
            return "";
        }
        // A terminal /trigger returns undefined. A following command always receives text.
        const result = await processCommand(splited[i].trim(), pipe ?? "", ref, view);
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
 * read or write the chat. A command that finds messages by number takes them from `view`.
 */
async function processCommand(
    command: string,
    pipe: string,
    ref: ChatRef | null,
    view: LineView,
): Promise<false | string | undefined> {
    const retired = isRetiredMultisend(command);
    let { commandName, arg, namedArg } = commandParser(command, pipe);
    if (!retired && !commandNames.has(commandName)) return false;
    if (!retired && ref) {
        const loaded = await ensureChatLoaded(ref);
        if (!loaded) return "";
        if (!view.ids) {
            view.ids = loaded.message.map((message) => message.chatId);
            if (view.sent && !meansTheSame(view.sent, view.ids)) {
                // The load brought another end of the chat than the one on screen, or moved the messages. The line
                // would delete, or write into, messages the person did not mean. It stops before its first command,
                // so sending it again repeats none of them.
                throw new Error(language.slashCommandEndNotShown);
            }
            view.sent = null;
        }
    }
    const currentChar = ref ? (view.character = await characterOf(ref, view.character)) : selectedCharacter();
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
    // `{{lastmessageid}}` counts in the line's view, as the numbers beside it do.
    const totalMessages = view.ids?.length;

    if (!arg) {
        arg = pipe;
    }

    arg = risuChatParser(arg, {
        chara: currentChar,
        chatRef: ref,
        totalMessages,
    });

    const namedArgKeys = Object.keys(namedArg);
    for (const key of namedArgKeys) {
        namedArg[key] = risuChatParser(namedArg[key], {
            chara: currentChar,
            chatRef: ref,
            totalMessages,
        });
    }

    /** Removes those of `ids` the chat still holds, and takes them from the line's view. */
    const removeMessages = (ids: readonly string[]) => {
        removeMessagesUnasked(ref, ids);
        const removed = new Set(ids);
        view.ids = view.ids.filter((id) => !removed.has(id));
    };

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
            // The last message the line knows that the chat still holds.
            const known = new Set(view.ids);
            const last = currentChat.message.findLast((message) => known.has(message.chatId));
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
                const kept = new Set(view.ids.slice(parseInt(start), parseInt(end)));
                removeMessages(view.ids.filter((id) => !kept.has(id)));
            } else if (/^-?\d+$/.test(arg)) {
                // Removes the one message at the index; negative indexes count from the end.
                const target = view.ids.at(parseInt(arg));
                if (target) {
                    removeMessages([target]);
                }
            } else {
                //For risu, doesn'ts work for STScript
                removeMessages([arg]);
            }
            return pipe;
        }
        case "del": {
            // Keeps the last `size` messages, all of them in a shorter chat, and removes the rest. A
            // negative or missing size removes nothing.
            const size = parseInt(arg);
            if (size >= 0) {
                removeMessages(view.ids.slice(0, Math.max(0, view.ids.length - size)));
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
            view.ids = null;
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
 * The card the chat uses now (a chat pinned to a character version runs on that snapshot), or undefined when its
 * owner is not in the character list. Throws the notice for a snapshot that is gone or cannot be read: the
 * person can switch the version or try again, so the screen keeps the line. Once a command of the line ran, the
 * next try would run it again: the line then goes on with that command's card, `before`.
 */
async function characterOf(ref: ChatRef, before: ResolvedEffectiveCharacter["character"]) {
    let resolved: ResolvedEffectiveCharacter;
    try {
        resolved = await resolveEffectiveCharacter(ref);
    } catch (error) {
        if (before) return before;
        throw new Error(language.characterVersions.loadFailed, { cause: error });
    }
    if (resolved.missingVersionId === undefined) return resolved.character;
    if (before) return before;
    throw new Error(language.characterVersions.gone);
}

/**
 * Whether a line means the messages in the loaded chat (`now`) that it meant where it was sent. One that works from
 * the end (`worksFromEnd`) must find the message there that the tab held as the chat's last, and each number of a
 * `/cut` must name the same message. Those before and behind the held ones count as the same while there are as many.
 */
function meansTheSame({ commands, held, start, total }: SentLine, now: string[]): boolean {
    if (commands.some(worksFromEnd) && (now.at(-1) !== held.at(-1) || total > start + held.length)) return false;
    const known = new Set(held);
    const older = now.findIndex((id) => known.has(id)) === start ? now.slice(0, start) : Array(start).fill(null);
    const newer = now.slice(now.findLastIndex((id) => known.has(id)) + 1);
    let before: string[] = [...older, ...held, ...(newer.length === total - start - held.length ? newer : [])];
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);
    const parsed = commands.map((command) => commandParser(command.trim(), "{{pipe}}"));
    // Only `/cut` takes the number of a message, which counts in what the commands before it leave.
    const numbered = parsed.slice(0, parsed.findLastIndex(({ commandName }) => commandName === "cut") + 1);
    for (const { commandName, arg } of numbered) {
        // What a `/del` or a trigger leaves for the next number, or a number known only when it runs, needs an
        // unchanged chat.
        const runtime = commandName === "cut" && (!arg || arg.includes("{{"));
        if (commandName === "del" || commandName === "trigger" || runtime) return same(before, now);
        if (commandName !== "cut") continue;
        const range = /^(-?\d+)-(\d+)$/.exec(arg);
        if (range) {
            // What is left is then the same for the rest of the line.
            const [first, end] = [parseInt(range[1]), parseInt(range[2])];
            return same(before.slice(first, end), now.slice(first, end));
        }
        const index = /^-?\d+$/.test(arg) ? parseInt(arg) : undefined;
        if (index !== undefined && before.at(index) !== now.at(index)) return false;
        const cut = index === undefined ? arg : now.at(index);
        [before, now] = [before, now].map((ids) => ids.filter((id) => id !== cut));
    }
    return true;
}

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
