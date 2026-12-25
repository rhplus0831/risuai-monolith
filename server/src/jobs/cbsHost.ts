import { readFileSync } from "node:fs";
import path from "node:path";
import type { Chat, Database, character, groupChat, loreBook } from "../../../shared/database.ts";
import type { RisuModule } from "../../../shared/modules.ts";
import { calcString } from "../../../shared/cbs/calc.ts";
import type { CbsHost } from "../../../shared/cbs/evaluator.ts";
import { DEFAULT_CBS_MAX_WORK, type CbsLimits, type CbsUsage } from "../../../shared/cbs/limits.ts";
import type { matcherArg } from "../../../shared/cbs/types.ts";
import { pickHashRand } from "../../../shared/hashRand.ts";
import { personaLinksModule, personaModuleIdSet } from "../../../shared/personas.ts";
import type { GenerationClientEnv } from "../../../shared/jobs.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { resolveGlobalChatVar, toggleDefinitionsText } from "../../../shared/prompt/toggles.ts";
import { markDisplayFallback, recordDisplayKey, type DisplayReadTracker } from "../prompt/transformCache.ts";
import type { JobScope } from "./jobScope.ts";

type ChatRef = matcherArg["chatRef"];

/** `parseKeyValue` of `src/ts/util.ts`: `key=value` lines. */
function parseKeyValue(template: string | undefined): [string, string][] {
    if (!template) {
        return [];
    }
    const pairs: [string, string][] = [];
    for (const line of template.split("\n")) {
        const [key, value] = line.split("=");
        if (key && value) {
            pairs.push([key, value]);
        }
    }
    return pairs;
}

let appVersion: string | null = null;

/** The app version (`version.json`, the client's `appVer`), read once; `0.0.0` when it is missing. */
export function serverAppVersion(rootDir: string): string {
    if (appVersion === null) {
        try {
            const parsed = JSON.parse(readFileSync(path.join(rootDir, "version.json"), "utf8")) as {
                version?: unknown;
            };
            appVersion = typeof parsed.version === "string" ? parsed.version : "0.0.0";
        } catch {
            appVersion = "0.0.0";
        }
    }
    return appVersion;
}

/**
 * The server's CBS limits (`shared/cbs/limits.ts`): card text is evaluated on the
 * main thread, so one template is held to a work count and a wall time, and a send's or command run's templates
 * together to an allowance of evaluation time. The numbers are policy, chosen with room for large
 * inline data in card text (a multi-megabyte data URL scans at about 80 ns per character).
 */
export const SERVER_CBS_MAX_WORK = DEFAULT_CBS_MAX_WORK;
/** One template's cooperative wall-time bound; serverCbsLimits allows tests to lengthen it. */
export const SERVER_CBS_MAX_MS = 5_000;
/** Cumulative evaluation allowance shared by one send's or command run's evaluators and speakers. */
export const SERVER_CBS_JOB_MS = 60_000;

/** The wall times serverCbsLimits allows: one template's and one run's cumulative allowance (tests lengthen them). */
export type ServerCbsTimeLimits = { templateMs: number; jobMs: number };

/**
 * Limits over the caller's usage, shared across one send's or command run's evaluators and speakers.
 * `time` overrides SERVER_CBS_MAX_MS and SERVER_CBS_JOB_MS.
 */
export function serverCbsLimits(usage: CbsUsage, time?: ServerCbsTimeLimits): CbsLimits {
    return {
        maxWork: SERVER_CBS_MAX_WORK,
        maxMs: time?.templateMs ?? SERVER_CBS_MAX_MS,
        total: { usage, maxMs: time?.jobMs ?? SERVER_CBS_JOB_MS },
    };
}

/** How a job's chat variables are written: through the job (`job.write`), the change itself or false. */
export type JobChatVarWriter = (key: string, value: string) => boolean;

/** The caller supplies job-owned limits and variable writes; the CBS host never writes through a tab. */
export type JobCbsOptions = {
    rootDir: string;
    tracker?: DisplayReadTracker;
    /** Writes a chat variable of the job's chat (the client's `setChatVarOf`). */
    setChatVar: JobChatVarWriter;
    client?: GenerationClientEnv;
    /** `{{trigger_id}}`: the manual trigger's element id, if the job runs one. */
    triggerId?: string | null;
    /** The evaluation limits (`serverCbsLimits` of the job's usage). */
    limits: CbsLimits;
    /** Told the author's note each time a macro reads it. */
    onNoteRead?: (note: string | undefined) => void;
};

/**
 * The server's CBS host over a job's scope: what the client host (`src/ts/parser/parser.svelte.ts`
 * `clientCbsHost`, with `risuChatParserScoped`'s preset and persona) answers for the same data. Chat
 * variables read the chat's `scriptstate` with the `defaultVariables`/`templateDefaultVariables`
 * fallback and write through the job; globals read the chat's `GLGlobalVariables` override; the
 * persona is the job's frozen effective one for its chat (`createLuaBindings` gives scripts its prompt
 * as stored); modules resolve as the client's `getModules`. The viewport and language are the tab's
 * (`context.client`). Both hosts report `isMobile` as false. Message objects omit candidate and
 * checkpoint payloads; an assembling reroll also omits its carrier. Views are cached by stored
 * chat identity and hidden carrier, so repeated macros do not traverse message lists again.
 *
 * The host carries `options.limits`, so its evaluator is bounded (`shared/cbs/limits.ts`). The
 * default variables are parsed once per source text, not per missing variable.
 */
export function createJobCbsHost(
    scope: JobScope,
    options: JobCbsOptions,
): CbsHost & { findCharacterById: (id: string) => character } {
    const db = scope.db;
    const tracker = options.tracker;
    // History macros serialize whole messages: candidate payloads never enter the CBS database.
    type ScopeCharacter = character | groupChat;
    type StoredChat = ScopeCharacter["chats"][number];
    const chatViews = new WeakMap<StoredChat, Map<string | undefined, StoredChat>>();
    const characterViews = new WeakMap<
        ScopeCharacter,
        { chats: ScopeCharacter["chats"]; views: Map<string | undefined, ScopeCharacter> }
    >();
    const databaseViews = new WeakMap<Database["characters"], Map<string | undefined, Database>>();
    const chatView = (stored: StoredChat, hidden: string | undefined): StoredChat => {
        let views = chatViews.get(stored);
        const cached = views?.get(hidden);
        if (cached) return cached;
        const messages = stored.message
            .filter((message) => !hidden || message.chatId !== hidden)
            .map((message) => {
                if (
                    !["candidates", "selected", "candidatesRevision", "scriptstateCheckpoint"].some((key) =>
                        Object.hasOwn(message, key),
                    )
                )
                    return message;
                const {
                    candidates: _candidates,
                    selected: _selected,
                    candidatesRevision: _revision,
                    scriptstateCheckpoint: _checkpoint,
                    ...visible
                } = message;
                return visible;
            });
        const view = {
            ...stored,
            // Synchronous setters replace these fields before the next stored-chat refresh.
            get scriptstate() {
                return stored.scriptstate;
            },
            get note() {
                options.onNoteRead?.(stored.note);
                return stored.note;
            },
            message: messages,
        };
        if (tracker) {
            Object.defineProperties(view, {
                message: {
                    enumerable: true,
                    get() {
                        tracker.readTranscript = true;
                        if (stored.id !== scope.chatId) markDisplayFallback(tracker);
                        return messages;
                    },
                },
                scriptstate: {
                    enumerable: true,
                    get() {
                        tracker.scriptStateKeys = "all";
                        return stored.scriptstate;
                    },
                },
                GLGlobalVariables: {
                    enumerable: true,
                    get() {
                        tracker.globalVarKeys = "all";
                        return stored.GLGlobalVariables;
                    },
                },
            });
        }
        if (!views) chatViews.set(stored, (views = new Map()));
        views.set(hidden, view);
        return view;
    };
    const characterView = <T extends ScopeCharacter>(char: T): T => {
        const hidden = char.chaId === scope.characterId ? scope.rerollHistoryMessageId || undefined : undefined;
        let cached = characterViews.get(char);
        // Scope refreshes replace chat lists and chat objects, while keeping the owner when possible.
        if (!cached || cached.chats !== char.chats) {
            cached = { chats: char.chats, views: new Map() };
            characterViews.set(char, cached);
        }
        const previous = cached.views.get(hidden);
        if (previous) return previous as T;
        const view = {
            ...char,
            chats: char.chats.map((chat) => chatView(chat, chat.id === scope.chatId ? hidden : undefined)),
        };
        cached.views.set(hidden, view);
        return view;
    };
    const getDatabase = (): Database => {
        const characters = db.characters;
        const hidden = scope.rerollHistoryMessageId || undefined;
        let views = databaseViews.get(characters);
        let cached = views?.get(hidden);
        let changed: Database["characters"] | undefined =
            !cached || cached.characters.length !== characters.length ? [] : undefined;
        // Character refreshes may mutate this array in place. Check identities without reading messages.
        for (const [index, char] of characters.entries()) {
            const view = characterView(char);
            if (!changed && cached!.characters[index] !== view) changed = cached!.characters.slice(0, index);
            changed?.push(view);
        }
        if (changed) {
            cached = { ...db, characters: changed };
            if (tracker) {
                Object.defineProperty(cached, "globalChatVariables", {
                    enumerable: true,
                    get() {
                        tracker.globalVarKeys = "all";
                        return db.globalChatVariables;
                    },
                });
            }
            if (!views) databaseViews.set(characters, (views = new Map()));
            views.set(hidden, cached);
        }
        return cached!;
    };
    const isJobChat = (ref?: ChatRef) => !ref || (ref.chaId === scope.characterId && ref.chatId === scope.chatId);
    const characterOf = (ref?: ChatRef): character | groupChat | undefined =>
        ref ? db.characters.find((entry) => entry?.chaId === ref.chaId) : selectedCharacter();
    const selectedCharacter = () => db.characters.find((entry) => entry?.chaId === scope.characterId);
    const chatOf = (ref?: ChatRef): Chat | undefined => {
        const char = characterOf(ref);
        if (!char) {
            return undefined;
        }
        return (ref ? char.chats.find((chat) => chat.id === ref.chatId) : char.chats[char.chatPage]) as
            Chat | undefined;
    };
    /** `checkPersonaBinded`: the job's chat has its frozen effective persona; another chat its binding. */
    const personaFor = (ref?: ChatRef) => {
        if (isJobChat(ref)) {
            return scope.effectivePersona;
        }
        const bound = chatOf(ref)?.bindedPersona;
        return bound ? db.personas.find((persona) => persona.id === bound) : undefined;
    };
    // The defaults of the last character asked for, by their source texts: the first pair of a key
    // wins, the character's before the template's.
    let defaultsOf: { character: string | undefined; template: string | undefined; map: Map<string, string> } | null =
        null;
    const defaultVariable = (char: ScopeCharacter, key: string): string | undefined => {
        const characterText = char.defaultVariables;
        const templateText = db.templateDefaultVariables;
        if (!defaultsOf || defaultsOf.character !== characterText || defaultsOf.template !== templateText) {
            const map = new Map<string, string>();
            for (const [name, value] of parseKeyValue(characterText).concat(parseKeyValue(templateText))) {
                if (!map.has(name)) {
                    map.set(name, value);
                }
            }
            defaultsOf = { character: characterText, template: templateText, map };
        }
        return defaultsOf.map.get(key);
    };
    const getChatVar = (key: string, ref?: ChatRef): string => {
        if (isJobChat(ref)) recordDisplayKey(tracker, "scriptStateKeys", "$" + key);
        else markDisplayFallback(tracker);
        const char = characterOf(ref);
        if (!char) {
            return "null";
        }
        const state = chatOf(ref)?.scriptstate?.["$" + key];
        if (state === undefined || state === null) {
            return defaultVariable(char, key) ?? "null";
        }
        return state.toString();
    };
    const getGlobalChatVar = (key: string, ref?: ChatRef): string => {
        recordDisplayKey(tracker, "globalVarKeys", key);
        if (!isJobChat(ref)) markDisplayFallback(tracker);
        return resolveGlobalChatVar(key, chatOf(ref)?.GLGlobalVariables, db.globalChatVariables, () => {
            const char = characterOf(ref);
            // The scope forwards the job's preset roots; even a cross-chat ref has only that preset.
            // The shared resolver caches by text so live character overlays can change definitions.
            return toggleDefinitionsText(
                db.customPromptTemplateToggle,
                jobModules(scope, ref)
                    .map((module) => (typeof module.customModuleToggle === "string" ? module.customModuleToggle : ""))
                    .join("\n"),
                char?.type === "character" ? char.customModuleToggle : undefined,
            );
        });
    };
    const findCharacterById = (id: string): character => {
        const char = db.characters.find((entry) => entry?.chaId === id);
        if (char?.type === "character") {
            return characterView(char);
        }
        return { name: "Unknown Character", chats: [], chatPage: 0 } as unknown as character;
    };
    return {
        getDatabase,
        getUserName: (ref) => {
            const persona = personaFor(ref);
            return persona ? persona.name : (db.username ?? "User");
        },
        getPersonaPrompt: (ref) => {
            const persona = personaFor(ref);
            return persona ? persona.personaPrompt : (db.personaPrompt ?? "");
        },
        safeStructuredClone: (value) => structuredClone(value),
        getChatVar,
        setChatVar: (key, value, ref) => {
            // Only the job's chat is writable from a job; another chat is not part of its scope.
            if (isJobChat(ref)) {
                options.setChatVar(key, value);
            }
        },
        getGlobalChatVar,
        // The client binds the calculator to the selected chat (`src/ts/process/infunctions.ts`).
        // The calculator reads and converts a variable at every reference: here one calculation reads
        // it once and hands over its number (the same text the calculator's own conversion gives).
        calcString: (text) => {
            const once = (read: (key: string) => string) => {
                const numbers = new Map<string, string>();
                return (key: string) => {
                    let number = numbers.get(key);
                    if (number === undefined) {
                        number = String(parseFloat(read(key)));
                        numbers.set(key, number);
                    }
                    return number;
                };
            };
            return calcString(text, {
                getChatVar: once((key) => getChatVar(key)),
                getGlobalChatVar: once((key) => getGlobalChatVar(key)),
            }) as number;
        },
        getModules: (ref) => jobModules(scope, ref),
        getModuleLorebooks: (ref) => jobModuleLorebooks(scope, ref),
        pickHashRand,
        getSelectedCharID: () => db.characters.findIndex((entry) => entry?.chaId === scope.characterId),
        getModelInfo: (model) =>
            resolveModelInfo(model, {
                enableCustomFlags: db.enableCustomFlags,
                customFlags: db.customFlags,
                customModels: db.customModels,
                pluginModels: scope.request.db.pluginModels,
            }),
        isMobile: false,
        appVer: serverAppVersion(options.rootDir),
        getTriggerId: () => options.triggerId ?? null,
        getViewport: () => {
            if (tracker) tracker.readViewport = true;
            return options.client?.viewport ?? { width: 0, height: 0 };
        },
        getBrowserLanguage: () => {
            if (tracker) tracker.readBrowserLanguage = true;
            return options.client?.browserLanguage ?? "en";
        },
        ...(tracker
            ? {
                  noteVolatile: () => {
                      tracker.volatile = true;
                  },
              }
            : {}),
        findCharacterById,
        limits: options.limits,
    };
}

/**
 * `getModuleByIds` of `src/ts/process/modules.ts`: stored order, by id or namespace, or linked by
 * the persona (`personaLinksModule`), first of an id.
 */
function modulesByIds(modules: RisuModule[], ids: string[], personaIds: ReadonlySet<string>): RisuModule[] {
    const idSet = new Set(ids);
    const matched = modules.filter(
        (module) =>
            idSet.has(module.id) ||
            (module.namespace && idSet.has(module.namespace)) ||
            personaLinksModule(personaIds, module),
    );
    const seen = new Set<string>();
    const out: RisuModule[] = [];
    for (const module of matched) {
        if (seen.has(module.id)) {
            continue;
        }
        seen.add(module.id);
        out.push(module);
    }
    return out;
}

/**
 * `getModules` of `src/ts/process/modules.ts` over the scope: the global enabled list, the chat's and
 * the character's modules, the bound persona's embedded module id, and `moduleIntergration` (by id
 * or namespace), plus the bound persona's linked modules, matched apart (by id only, MCP modules
 * excepted: `personaLinksModule`). The embedded object is appended when no stored module has its
 * id; a stored module of that id takes precedence, as on the client.
 */
export function jobModules(scope: JobScope, ref?: ChatRef): RisuModule[] {
    const db = scope.db;
    const target = ref ?? { chaId: scope.characterId, chatId: scope.chatId };
    const character = db.characters.find((entry) => entry?.chaId === target.chaId);
    const chat = character?.chats?.find((entry) => entry.id === target.chatId);
    const bound = chat?.bindedPersona ? db.personas.find((persona) => persona.id === chat.bindedPersona) : null;
    let ids: string[] = db.enabledModules ?? [];
    if (chat) {
        ids = ids.concat(chat.modules ?? []);
    }
    if (character && character.modules) {
        ids = ids.concat(character.modules);
    }
    if (bound && bound.embeddedModule) {
        ids = ids.concat([bound.embeddedModule?.id]);
    }
    if (db.moduleIntergration) {
        ids = ids.concat(db.moduleIntergration.split(",").map((s) => s.trim()));
    }
    const modules = modulesByIds(db.modules ?? [], ids, personaModuleIdSet(bound));
    const embeddedModule = bound?.embeddedModule;
    if (embeddedModule && !modules.some((module) => module.id === embeddedModule.id)) {
        modules.push(embeddedModule);
    }
    return modules;
}

/** `getModuleLorebooks`: the lore of `jobModules`, in module order. */
export function jobModuleLorebooks(scope: JobScope, ref?: ChatRef): loreBook[] {
    let lorebooks: loreBook[] = [];
    for (const module of jobModules(scope, ref)) {
        if (module?.lorebook) {
            lorebooks = lorebooks.concat(module.lorebook);
        }
    }
    return lorebooks;
}
