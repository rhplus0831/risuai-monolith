import type { character, groupChat } from "../database.ts";
import type { CbsParseArg } from "./evaluator.ts";
import { defaultCBSRegisterArg, registerCBS } from "./registry.ts";
import type { CBSRegisterArg } from "./types.ts";

/**
 * `isCbsHistoryFree` proves that text can run against held rows without reading omitted history. It accepts
 * plain text and safe-list names (including normalized aliases); recursive field texts must themselves be
 * proven through the same host, character and chat. Call headers cannot contain nested calls.
 *
 * Transcript readers and unknown syntax stay unproven, as do all blocks, including `#if`: suppressed bodies
 * may still evaluate calls. `bkspc`/`erase` can rewrite enclosing calls; `#each`, `call::`/`#func` and decoding
 * blocks can synthesize or re-feed CBS. Nested headers can change the called function. CBS with a group
 * character and newer unloaded rows is unproven because the evaluator selects the last held speaker.
 * New registry functions remain unproven until reviewed onto the safe list; additions must read only their
 * arguments or their own row, never other transcript rows.
 */

/** Only the reads needed to prove recursive fields; callbacks are never executed by the proof. */
export type CbsHistoryHost = Pick<CBSRegisterArg, "getDatabase" | "getPersonaPrompt" | "getSelectedCharID"> & {
    findCharacterById: (id: string) => character;
};

const normalize = (name: string) => name.toLocaleLowerCase().replace(/[\s_-]/g, "");
// This is deliberately a positive list. A new registry entry must be reviewed before it can avoid hydration.
const safeNames = new Set(
    `
char user triggerid chatindex firstmsgindex blank messagetime messagedate unixtime time isotime isodate
br model axmodel role isfirstmsg jbtoggled maxcontext lastmessageid tempvar settempvar return getvar calc
addvar setvar setdefaultvar getglobalvar button risu equal notequal greater less greaterequal lessequal and or not
file startswith endswith contains replace split join spread trim length arraylength lower upper capitalize round
floor ceil abs remaind tonumber pow arrayelement dictelement objectassert element arrayshift arraypop arraypush
arraysplice arrayassert makearray makedict emotionlist assetlist prefillsupported screenwidth screenheight cbr
 decbo decbc bo bc displayescapedbracketopen displayescapedbracketclose displayescapedanglebracketopen
 displayescapedanglebracketclose displayescapedcolon displayescapedsemicolon chardisplayasset range date
moduleenabled moduleassetlist filter all any min max sum average fixnum unicodeencode unicodedecode u ue hash
randint dice fromhex tohex metadata iserror xor xordecrypt crypt random pick roll rollp hiddenkey reverse comment
tex ruby codeblock declare asset emotion audio bg bgm video videoimg image img path inlay inlayed inlayeddata source
`
        .trim()
        .split(/\s+/),
);
const fields = new Set([
    "personality",
    "description",
    "scenario",
    "exampledialogue",
    "persona",
    "mainprompt",
    "jb",
    "globalnote",
    "authornote",
]);
const names = new Map<string, string>();
registerCBS({
    ...defaultCBSRegisterArg,
    registerFunction: ({ name, alias }) => {
        const canonical = normalize(name);
        if (safeNames.has(canonical) || fields.has(canonical)) {
            for (const spelling of [name, ...alias]) names.set(normalize(spelling), canonical);
        }
    },
});

/**
 * Proves a bounded subset of CBS history-free. Unknown syntax, blocks and dynamic headers are not proofs.
 * Every nested argument is checked, including bodies the evaluator might suppress. Callback output is not
 * scanned again by the evaluator; recursive field callbacks are the exception and are checked separately.
 */
export function isCbsHistoryFree(text: string, host: CbsHistoryHost, arg: CbsParseArg = {}, hasNewer = false): boolean {
    if (!text.includes("{{") && !text.includes("{#") && !/<(user|char|bot)>/i.test(text)) return true;
    let remaining = 200_000;
    const visiting = new Set<string>();
    const contextChar = () => {
        const db = host.getDatabase();
        return arg.chatRef
            ? db.characters.find((entry) => entry?.chaId === arg.chatRef!.chaId)
            : db.characters[host.getSelectedCharID()];
    };
    const contextChat = () => {
        const owner = contextChar();
        return arg.chatRef
            ? owner?.chats?.find((chat) => chat.id === arg.chatRef!.chatId)
            : owner?.chats?.[owner.chatPage];
    };
    const fieldText = (name: string): string | undefined => {
        const db = host.getDatabase();
        if (name === "persona") return host.getPersonaPrompt(arg.chatRef);
        if (name === "mainprompt") return db.mainPrompt;
        if (name === "jb") return db.jailbreak;
        if (name === "globalnote") return db.globalNote;
        if (name === "authornote") {
            const note = contextChat()?.note;
            if (note) return note;
            for (const entry of db.promptTemplate ?? []) {
                if (entry.type === "authornote" && entry.defaultText) return entry.defaultText;
            }
            return "";
        }
        let chara: character | groupChat | undefined = typeof arg.chara === "object" ? arg.chara : undefined;
        if (chara?.type === "group") {
            if (hasNewer) return undefined;
            const chat = arg.chatRef
                ? chara.chats.find((chat) => chat.id === arg.chatRef!.chatId)
                : chara.chats[chara.chatPage];
            chara = chat?.message.length ? host.findCharacterById(chat.message.at(-1)?.saying ?? "") : undefined;
            if (chara?.name === "Unknown Character") chara = undefined;
        }
        chara ??= contextChar();
        if (!chara) return undefined;
        if (chara.type === "group") return "";
        switch (name) {
            case "personality":
                return chara.personality;
            case "description":
                return chara.desc;
            case "scenario":
                return chara.scenario;
            case "exampledialogue":
                return chara.exampleMessage;
        }
    };
    const prove = (source: string, depth: number): boolean => {
        if (typeof source !== "string" || depth > 20 || (remaining -= source.length) < 0) return false;
        source = source.replace(/<(user|char|bot)>/gi, "{{$1}}");
        if (!source.includes("{{") && !source.includes("{#")) return true;
        if (
            source.includes("{#") ||
            source.includes("#}") ||
            (hasNewer && typeof arg.chara === "object" && arg.chara?.type === "group")
        )
            return false;
        const stack: { header: string; args: boolean }[] = [];
        for (let i = 0; i < source.length; i++) {
            if (source.startsWith("{{", i)) {
                const parent = stack.at(-1);
                // An evaluated header can turn even an unknown function into a transcript reader.
                if (parent && !parent.args) return false;
                if (stack.length >= 64) return false;
                stack.push({ header: "", args: false });
                i++;
            } else if (source.startsWith("}}", i) && stack.length) {
                const frame = stack.pop()!;
                const name = names.get(normalize(frame.header));
                if (!name) return false;
                if (fields.has(name)) {
                    if (visiting.has(name)) return false;
                    visiting.add(name);
                    const expanded = fieldText(name);
                    if (expanded === undefined || !prove(expanded, depth + 1)) return false;
                    visiting.delete(name);
                }
                i++;
            } else {
                const frame = stack.at(-1);
                if (frame && !frame.args) {
                    if (source[i] === ":") frame.args = true;
                    else frame.header += source[i];
                }
            }
        }
        return stack.length === 0;
    };
    try {
        return prove(text, 0);
    } catch {
        return false;
    }
}
