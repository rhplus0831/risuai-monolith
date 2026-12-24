import { englishSlashCommandHelp, isRetiredMultisend } from "../../../shared/slashCommands.ts";
import { isRunTriggerTarget } from "../../../shared/triggers.ts";
import type { character, Chat, groupChat, Message } from "../../../shared/database.ts";
import type { LuaBindingServices } from "../lua/bindings.ts";
import type { HostContext } from "../scripts/workerPool.ts";
import { randomUUID } from "node:crypto";

/** The job a command line runs in. */
type CommandHost = {
    services: LuaBindingServices;
    ctx: HostContext;
    /** The job's chat's character as stored now (the client's `ref.chaId` lookup). */
    character(): character | groupChat | undefined;
    /** The job's history view of stored `chat` hides the carrier during reroll assembly. */
    historyMessages(chat: Chat): readonly Message[];
    /** `/trigger`: a manual trigger on the job's chat as stored now, its result applied after. */
    runManualTrigger(name: string, parentDepth: number): Promise<void>;
};

/**
 * The messages a line's numbers count in: the ids of the history view when the line started, changed since
 * only by the line's own commands. A question can stay open while other devices add and delete messages.
 */
type LineView = { ids: string[] };

const HELP_TEXT = englishSlashCommandHelp("trigger");

/**
 * Runs a trigger's command line against the job's chat. Every unquoted pipe separates commands
 * until the retired `/multisend` consumes the rest of the line. Commands remove one pair of
 * surrounding double quotes before pipe/slot substitution and CBS evaluation of their arguments.
 * Each command reads and writes the job's chat as stored when it runs. `/comment`, indexed/ranged
 * `/cut`, and `/del` touch only messages of its history view that the line knows (`LineView`). Alerts and
 * questions go through the job's channel (`/speak` as a `tts` notice, `/?` as `alertMd`). An unanswered
 * question ends the line with its error.
 */
export function createCommandExecutor(host: CommandHost) {
    const { services, ctx } = host;

    /** The ids of the history view as stored now. */
    const storedIds = () => host.historyMessages(services.liveChat()).map((message) => message.chatId!);

    /** Removes those of `ids` still stored, and takes from `view` the ones the write really removed. */
    function removeMessages(view: LineView, ids: readonly string[]) {
        const removing = new Set(ids);
        services.writeChat((chat) => {
            const present = chat.message.map((message) => message.chatId!).filter((id) => removing.has(id));
            return present.length > 0 ? [{ op: "remove", ids: present }] : null;
        }, ctx);
        const left = new Set(storedIds());
        view.ids = view.ids.filter((id) => !removing.has(id) || left.has(id));
    }

    async function processMultiCommand(
        command: string,
        lowLevelAccess: boolean,
        triggerDepth: number,
    ): Promise<string | false | undefined> {
        let pipe: string | undefined = "";
        const splited: string[] = [];
        let lastIndex = 0;
        let quoteDepth = false;
        for (let i = 0; i < command.length; i++) {
            if (i === lastIndex && isRetiredMultisend(command.slice(lastIndex))) break;
            const char = command[i];
            if (char === '"') {
                quoteDepth = !quoteDepth;
            } else if (char === "|" && quoteDepth === false) {
                splited.push(command.slice(lastIndex, i));
                lastIndex = i + 1;
            }
        }
        splited.push(command.slice(lastIndex));
        const view: LineView = { ids: [] };
        for (let i = 0; i < splited.length; i++) {
            services.fence(ctx);
            // Each command reads the chat as stored when it runs (an earlier one may have waited).
            if (!services.refresh()) {
                // The chat went away while an earlier command waited: the line is consumed, not sent.
                return "";
            }
            if (i === 0) view.ids = storedIds();
            // A terminal /trigger returns undefined. A following command always receives text.
            const result = await processCommand(splited[i].trim(), pipe ?? "", lowLevelAccess, triggerDepth, view);
            if (result === false) {
                return false;
            } else {
                pipe = result;
            }
        }
        return pipe;
    }

    async function processCommand(
        command: string,
        pipe: string,
        lowLevelAccess: boolean,
        triggerDepth: number,
        view: LineView,
    ): Promise<false | string | undefined> {
        const currentChar = host.character();
        if (currentChar?.type !== "character") {
            // The command still consumes the line when its character is unavailable.
            return "";
        }
        if (isRetiredMultisend(command)) return "";
        const parsed = commandParser(command, pipe);
        const { commandName, namedArg } = parsed;
        let { arg } = parsed;

        // Speaking can reach a provider. Refusing it still consumes the command.
        if (!lowLevelAccess && commandName === "speak") {
            return pipe;
        }

        if (!arg) {
            arg = pipe;
        }

        // `{{lastmessageid}}` counts in the line's view, as the numbers beside it do.
        arg = services.parse(arg, currentChar, view.ids.length);

        const namedArgKeys = Object.keys(namedArg);
        for (const key of namedArgKeys) {
            namedArg[key] = services.parse(namedArg[key], currentChar, view.ids.length);
        }

        const answer = async (question: Parameters<LuaBindingServices["ask"]>[0]) => {
            const value = await services.ask(question, ctx);
            services.fence(ctx);
            return typeof value === "string" ? value : String(value ?? "");
        };

        switch (commandName) {
            //STScript compatibility commands
            case "input": {
                pipe = await answer({ kind: "alertInput", payload: { message: arg } });
                return pipe;
            }
            case "echo":
            case "popup": {
                services.notice({ kind: "alertNormal", payload: { message: arg } });
                return pipe;
            }
            case "pass": {
                pipe = arg;
                return pipe;
            }
            case "buttons": {
                if (namedArg.labels) {
                    let labels: unknown = null;
                    try {
                        labels = JSON.parse(namedArg.labels);
                    } catch {}
                    if (Array.isArray(labels)) {
                        pipe = await answer({ kind: "alertSelect", payload: { options: labels.map(String) } });
                    }
                }
                return pipe;
            }
            case "setinput": {
                //NOT IMPLEMENTED
                return false;
            }
            case "speak": {
                services.notice({ kind: "tts", payload: { chaId: currentChar.chaId, text: arg } });
                return pipe;
            }
            case "send": {
                const message: Message = { role: "user", data: arg, chatId: randomUUID() };
                services.writeChat(() => [{ op: "append", messages: [message], anchor: { end: true } }], ctx);
                view.ids.push(message.chatId!);
                return pipe;
            }
            case "sendas": {
                //name not implemented
                const message: Message = { role: "char", data: arg, chatId: randomUUID() };
                services.writeChat(() => [{ op: "append", messages: [message], anchor: { end: true } }], ctx);
                view.ids.push(message.chatId!);
                return pipe;
            }
            case "comment": {
                // Appends the comment to the last message the line knows that is still in the history view.
                const addition = `<Comment>\n${arg}\n</Comment>`;
                const known = new Set(view.ids);
                services.writeChat((chat) => {
                    const last = host.historyMessages(chat).findLast((message) => known.has(message.chatId!));
                    return last?.chatId ? [{ op: "setText", id: last.chatId, text: last.data + addition }] : null;
                }, ctx);
                return pipe;
            }
            case "cut": {
                const range = /^(-?\d+)-(\d+)$/.exec(arg);
                if (range) {
                    // Keeps the line's range (as `Array.slice` does), removes the rest of its messages.
                    const [, start, end] = range;
                    const kept = new Set(view.ids.slice(parseInt(start), parseInt(end)));
                    removeMessages(
                        view,
                        view.ids.filter((id) => !kept.has(id)),
                    );
                } else if (/^-?\d+$/.test(arg)) {
                    // Removes the line's indexed message; negative indexes count from its end.
                    const target = view.ids.at(parseInt(arg));
                    if (target) removeMessages(view, [target]);
                } else {
                    // An explicit id addresses the stored chat. As in the composer, skip absent ids.
                    removeMessages(view, [arg]);
                }
                return pipe;
            }
            case "del": {
                // Keeps the line's last `size` messages, all of them in a shorter chat, and removes its rest.
                // A negative or missing size removes nothing.
                const size = parseInt(arg);
                if (size >= 0) removeMessages(view, view.ids.slice(0, Math.max(0, view.ids.length - size)));
                return pipe;
            }
            case "len": {
                try {
                    const parsedArg = JSON.parse(arg);
                    if (Array.isArray(parsedArg)) {
                        pipe = parsedArg.length.toString();
                    }
                } catch {}
                return pipe;
            }
            case "setvar":
            case "addvar": {
                const key = "$" + namedArg["key"];
                // Read and merge at the write boundary, including after a retry.
                services.writeChat((chat) => {
                    const stored = chat.scriptstate?.[key];
                    const value = commandName === "addvar" ? (Number(stored) + Number(arg)).toString() : arg;
                    if (stored === value) return null;
                    return [{ op: "meta", set: { scriptstate: { ...chat.scriptstate, [key]: value } } }];
                }, ctx);
                return "";
            }
            case "getvar": {
                // A read: a missing variable answers "null" and nothing is written.
                const value = services.liveChat().scriptstate?.["$" + namedArg["key"]];
                pipe = value === undefined || value === null ? "null" : value.toString();
                return pipe;
            }
            case "test_lorebook": {
                const p = await services.activateLore(lowLevelAccess ? ctx : { ...ctx, access: "safe" });
                services.fence(ctx);
                console.debug(p);
                services.notice({
                    kind: "alertNormal",
                    payload: { message: p.actives.map((e) => e.prompt).join("§") },
                });
                return JSON.stringify(p);
            }
            case "trigger": {
                // An empty name would select every manual trigger.
                if (!isRunTriggerTarget(arg)) return undefined;
                await host.runManualTrigger(arg, triggerDepth);
                services.fence(ctx);
                // The trigger's edits belong to the line: its later numbers count in the chat it leaves.
                if (services.refresh()) view.ids = storedIds();
                return undefined;
            }
            case "?": {
                services.notice({ kind: "alertMd", payload: { message: HELP_TEXT } });
                return "help";
            }
        }
        return false;
    }

    return { processMultiCommand };
}

function commandParser(command: string, pipe: string) {
    if (command.startsWith("/")) {
        command = command.slice(1);
    }
    const sliced = command.split(" ").filter((e) => e != "");
    const commandName = sliced[0];
    const argArray: string[] = [];
    const namedArg: { [key: string]: string } = {};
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
