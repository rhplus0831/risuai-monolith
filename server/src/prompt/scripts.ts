import { createHash } from "node:crypto";
import { isCbsPlainText } from "../../../shared/cbs/evaluator.ts";
import type { CbsConditions } from "../../../shared/cbs/types.ts";
import type { character, customscript, groupChat } from "../../../shared/database.ts";
import { greetingText } from "../../../shared/greetings.ts";
import type { CallbackResult, SkippedHook } from "../../../shared/jobs.ts";
import type { triggerscript } from "../../../shared/triggers.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    createScriptCache,
    parseScriptCBS,
    regexScriptCacheKey,
    type RegexScriptEffect,
    type RegexScriptMode,
} from "../../../shared/scripts/regex.ts";
import { hasRegexFields } from "../../../shared/scripts/regexRows.ts";
import { jobModules } from "../jobs/cbsHost.ts";
import { GenerationRunnerError, type RunningJob } from "../jobs/generationJobs.ts";
import type { MessageGuard } from "../jobs/generationLock.ts";
import { asScript, moduleTriggers, type RunSetup, untilAborted } from "../jobs/runSetup.ts";
import { LuaJobFatalError } from "../lua/bindings.ts";
import type { ScriptWorkerPool } from "../scripts/workerPool.ts";
import { embeddingSpaceKey, HypaProcesser } from "./embeddings.ts";
import { createStringCache } from "./stringCache.ts";

/** The script modes the server runs on a send (`editoutput` on the completed reply). */
export type ServerScriptMode = "editinput" | "editprocess" | "editoutput";

const luaModeOf: Record<ServerScriptMode, string | null> = {
    editinput: "editInput",
    // `runLuaEditTrigger` returns `editprocess` content untouched.
    editprocess: null,
    editoutput: "editOutput",
};

/** `assetRegex` of `src/ts/parser/parser.svelte.ts`. */
const assetRegex = /{{(raw|path|img|image|video|audio|bgm|bg|emotion|asset|video-img|source)::(.+?)}}/gms;

/** `getModuleRegexScripts` of `src/ts/process/modules.ts` over the job's modules. */
function moduleRegexScripts(setup: RunSetup): customscript[] {
    let scripts: customscript[] = [];
    for (const module of jobModules(setup.scope)) {
        if (module?.regex) {
            scripts = scripts.concat(module.regex);
        }
    }
    return scripts;
}

export type ScriptProcessor = {
    /**
     * `processScriptFull(char, data, mode, chatID, cbsConditions, chatRef)` of the job's chat:
     * `{ data, emoChanged }`.
     */
    process(
        char: character,
        data: string,
        mode: ServerScriptMode,
        chatID?: number,
        cbsConditions?: CbsConditions,
        /**
         * The message `data` was made from, and its stored text then, which `@@inject` compares. A job leaves the
         * text out for its own reply, which no `@@inject` writes.
         */
        target?: { messageId: string; text?: string },
    ): Promise<{ data: string; emoChanged: boolean }>;
    /** `runLuaEditTrigger(char, "editRequest", formated)`: the messages every Lua trigger returned. */
    editRequest(char: character, formated: OpenAIChat[]): Promise<OpenAIChat[]>;
};

/** The regex scripts' result cache of a run (`JobRunState.scriptCache`). */
export type ScriptCache = ReturnType<typeof createScriptCache>;

export type SharedScriptCache = ReturnType<typeof createSharedScriptCache>;

/** Server-wide LRU of pure editprocess results and HypaV3 separator splits, keyed by SHA-256 hex digests. */
export const createSharedScriptCache = createStringCache;

function sharedScriptKey(data: string, chatID: number, scripts: customscript[], patterns: string[]): string {
    const hash = createHash("sha256").update(JSON.stringify(["editprocess", chatID !== -1, data]));
    for (const [index, script] of scripts.entries()) {
        // The engine skips an empty source pattern before CBS, even if another source expands to the same text.
        hash.update(
            JSON.stringify([patterns[index], script.out, script.flag ?? "", script.ableFlag ? 1 : 0, script.in === ""]),
        );
    }
    return hash.digest("hex");
}

/**
 * `runLuaEditTrigger(char, mode, content, meta)` on a run's setup: the Lua edit hook `mode`
 * (`editInput`, `editOutput`, `editRequest`, `editDisplay`) on the character's and modules' Lua triggers,
 * without low-level access. A load failure returns the content
 * as it came in (the client's catch); a failure inside a handler is logged and the next trigger runs;
 * a spent budget or a pool failure is the run's (`GenerationRunnerError`).
 */
export async function runLuaEdit<T>(
    setup: RunSetup,
    characterTriggers: readonly triggerscript[] | undefined,
    mode: string,
    content: T,
    meta?: object,
): Promise<T> {
    const triggers = [...(characterTriggers ?? []), ...moduleTriggers(setup.scope)];
    let data = content;
    for (const trigger of triggers) {
        const effect = trigger?.effect?.[0];
        if (effect?.type !== "triggerlua") {
            continue;
        }
        const outcome = await setup.runLua(effect.code, {
            mode,
            lowLevelAccess: false,
            data,
            ...(meta !== undefined ? { meta } : {}),
        });
        if (outcome.error) {
            if (outcome.error.timedOut || outcome.error.failedAt === undefined) {
                throw new GenerationRunnerError(500, `Lua: ${outcome.error.message}`, { stage: "script" });
            }
            if (outcome.error.failedAt === "load") {
                return content;
            }
            console.error("[Lua]", outcome.error.message);
            continue;
        }
        if (outcome.res !== undefined && outcome.res !== null) {
            data = outcome.res as T;
        }
    }
    return data;
}

/** One lazy document set per run. Only the winning index is shared across runs. */
function createAssetSearch(setup: RunSetup, names: string[]) {
    const { nativeCtx } = setup;
    const { services } = setup.bindings;
    const env = services.embeddings(nativeCtx);
    const catalog = createHash("sha256").update(JSON.stringify([env.generation, embeddingSpaceKey(env), names]));
    let processer: HypaProcesser | undefined;

    return async (name: string) => {
        env.signal.throwIfAborted();
        const key = catalog.copy().update(name, "utf16le").digest("hex");
        const cache = env.generation === env.cache.generation() ? env.assetMatches : undefined;
        const hit = cache?.get(key);
        if (hit !== undefined) {
            services.fence(nativeCtx);
            return names[Number(hit)];
        }
        if (!processer) {
            processer = new HypaProcesser(env);
            await processer.addText(names);
            services.fence(nativeCtx);
        }
        const ranked = await processer.similaritySearchScored(name);
        services.fence(nativeCtx);
        const best = ranked[0]?.[0];
        // Newly embedded documents precede cached ones. A tie can change winners once all names are warm.
        if (best && ranked.every(([, score], i) => i === 0 || score < ranked[0][1])) {
            cache?.set(key, String(names.indexOf(best)));
        }
        return best;
    };
}

/**
 * The client's dynamic-asset step of `processScriptFull` (`db.dynamicAssets`: an asset name the
 * character does not have is replaced by the nearest one it has, by embedding), with the client's
 * conditions: never for `editinput` and `editprocess`, for `editdisplay` only with
 * `dynamicAssetsEditDisplay`. `assetMatches` is the run's best-match cache (the client's, per tab).
 */
async function applyDynamicAssets(
    setup: RunSetup,
    assetMatches: Map<string, string>,
    char: character | groupChat,
    input: string,
    mode: string,
): Promise<string> {
    const { scope } = setup;
    let data = input;
    const db = scope.db;
    if (!(db.dynamicAssets && char.type === "character" && char.additionalAssets && char.additionalAssets.length > 0)) {
        return data;
    }
    if ((!db.dynamicAssetsEditDisplay && mode === "editdisplay") || mode === "editinput" || mode === "editprocess") {
        return data;
    }
    const assetNames = char.additionalAssets.map((v) => v[0]);

    for (const module of jobModules(scope)) {
        for (const asset of module?.assets ?? []) {
            assetNames.push(asset[0]);
        }
    }

    let search: ReturnType<typeof createAssetSearch> | undefined;
    const matches = data.matchAll(assetRegex);

    for (const match of matches) {
        const type = match[1];
        const assetName = match[2];
        const cacheKey = char.chaId + "::" + assetName;
        if (type !== "emotion" && type !== "source") {
            if (assetMatches.has(cacheKey)) {
                data = data.replaceAll(match[0], `{{${type}::${assetMatches.get(cacheKey)}}}`);
            } else if (!assetNames.includes(assetName)) {
                search ??= createAssetSearch(setup, assetNames);
                const bestMatch = await search(assetName);
                if (bestMatch) {
                    data = data.replaceAll(match[0], `{{${type}::${bestMatch}}}`);
                    assetMatches.set(cacheKey, bestMatch);
                }
            }
        }
    }
    return data;
}

/**
 * The part of `processScriptFull` after the plugin hook, on the run's chat: CBS, the regex scripts
 * (`presetRegex`, the character's, the modules') in a script worker with CBS, `@@repeat_back`, and
 * the effects (`applyEffect`) answered here while the worker waits, then the dynamic-asset step;
 * the result cached in `cache` by the client's key (a non-empty hit returns at once, applying no
 * effect). Pure `editprocess` results, including plain-text parses, can also be reused across jobs. A regex worker
 * failure is the run's; a fatal host failure inside the worker's run is latched and raised after it.
 */
export async function runScriptTail(
    deps: {
        setup: RunSetup;
        scriptWorkers: ScriptWorkerPool;
        cache: ScriptCache;
        sharedCache?: SharedScriptCache;
        assetMatches: Map<string, string>;
    },
    char: character | groupChat,
    input: string,
    mode: RegexScriptMode,
    chatID: number,
    cbsConditions: CbsConditions,
    applyEffect: (effect: RegexScriptEffect) => void,
    target?: { messageId: string },
): Promise<string> {
    const { setup, scriptWorkers, cache } = deps;
    const { bindings, nativeCtx, scope } = setup;
    const { services, evaluator } = bindings;
    const chatRef = { chaId: scope.characterId, chatId: scope.chatId };
    // What these two modes return is stored as the message.
    const forStorage = mode === "editinput" || mode === "editoutput";
    const parse = (text: string) => evaluator.risuChatParser(text, { chatID, cbsConditions, chatRef, forStorage });
    let data = parseScriptCBS(input, parse);
    const scripts = (scope.db.presetRegex ?? [])
        .concat(char.customscript ?? [])
        .concat(moduleRegexScripts(setup))
        .filter((script) => script?.type === mode && hasRegexFields(script));
    // editprocess has no Lua hook or dynamic asset step, and the plugin and input CBS already ran.
    const sharedCache = mode === "editprocess" && scripts.length > 0 ? deps.sharedCache : undefined;
    const patterns: string[] = [];
    const hash = regexScriptCacheKey(
        scripts,
        data,
        mode,
        chatID,
        `${chatRef.chaId}/${chatRef.chatId}`,
        parse,
        sharedCache ? (pattern) => patterns.push(pattern) : undefined,
    );
    const cached = cache.get(hash);
    // The client's `if (cached)`: an empty result is computed again (its effects run again).
    if (cached) {
        return cached;
    }
    if (scripts.length > 0) {
        const sharedKey = sharedCache && sharedScriptKey(data, chatID, scripts, patterns);
        if (sharedCache && sharedKey !== undefined) {
            const hit = sharedCache.get(sharedKey);
            if (hit !== undefined) {
                setup.check();
                if (hit !== "") {
                    cache.set(hash, hit);
                }
                return hit;
            }
        }

        let pure = true;
        /** A host answer the engine would swallow: a fatal failure is latched (aborting the run) first. */
        const guarded =
            <A extends unknown[], R>(fn: (...args: A) => R, isPure?: (...args: A) => boolean) =>
            (...args: A): R => {
                if (!isPure?.(...args)) pure = false;
                try {
                    services.fence(nativeCtx);
                    return fn(...args);
                } catch (error) {
                    if (error instanceof LuaJobFatalError || error instanceof GenerationRunnerError) {
                        throw services.latch(error);
                    }
                    throw error;
                }
            };
        const result = await scriptWorkers.runScripts(
            { data, scripts, mode, chatID },
            {
                signal: nativeCtx.signal,
                host: {
                    // Plain text still goes through the fence, real parser's CBS budget, and fatal-error latch.
                    parse: guarded(parse, isCbsPlainText),
                    repeatBack: guarded(() => {
                        if (setup.tracker) setup.tracker.readTranscript = true;
                        // The chat `chatID` indexes, and its owner's greeting.
                        const chat = services.liveChat();
                        const owner = scope.db.characters.find((entry) => entry?.chaId === chatRef.chaId) as character;
                        let lastChat = greetingText(owner, chat.fmIndex);
                        const targetIndex = target
                            ? chat.message.findIndex((message) => message.chatId === target.messageId)
                            : chatID;
                        const targetMessage = chat.message[targetIndex];
                        if (!targetMessage) return lastChat;
                        let pointer = targetIndex - 1;
                        while (pointer >= 0) {
                            if (chat.message[pointer].role === targetMessage.role) {
                                lastChat = chat.message[pointer].data;
                                break;
                            }
                            pointer--;
                        }
                        return lastChat;
                    }),
                    effect: guarded(applyEffect),
                },
            },
        );
        setup.check();
        if ("error" in result) {
            throw new GenerationRunnerError(500, `Regex scripts: ${result.error}`, { stage: "script" });
        }
        if (pure && sharedCache && sharedKey !== undefined) {
            sharedCache.set(sharedKey, result.data);
        }
        data = result.data;
    }
    data = await applyDynamicAssets(setup, deps.assetMatches, char, data, mode);
    cache.set(hash, data);
    return data;
}

/**
 * The server's `processScriptFull` (the former `src/ts/process/scripts.ts`) for one run's
 * setup, in the client's order: the Lua edit hook (`runLuaEdit`; none for `editprocess`), the plugin
 * hook as a channel callback named the mode when the owner registered one, then `runScriptTail`.
 * `@@emo` becomes an `emotion` notice; `@@inject` writes the explicit target ID, or resolves a
 * numeric caller's `chatID` before hooks await. It is skipped while any generation owns that message,
 * this job's included (the client's
 * `setMessageText` without a capability is refused there), and once the stored text is neither the
 * one the run read (`target.text`) nor its own last write. The job's processors share its regex
 * results and dynamic-asset matches. Pure `editprocess` runs (including plain-text parses) also populate the server cache.
 *
 * Failures: as `runLuaEdit` and `runScriptTail`. A plugin hook that failed ends the send, as the
 * client's unguarded `invokeHook` does; a hook no longer registered keeps the text, any other refusal
 * ends the job. An `editoutput` hook nobody could answer (`disconnected`: no owner tab before the
 * deadline) keeps the text too and is recorded in `skipped`, since the reply is already stored raw
 * and failing would only drop the scripts after it; `editinput` and `editprocess` still end the job,
 * so no request goes out with a prompt the plugin did not see.
 */
export function createScriptProcessor(deps: {
    job: RunningJob;
    setup: RunSetup;
    scriptWorkers: ScriptWorkerPool;
    lock: MessageGuard;
    /** The job's cache (`JobRunState.scriptCache`), shared by every processor of the job. */
    cache: ScriptCache;
    sharedCache?: SharedScriptCache;
    /** The job's dynamic-asset matches (`JobRunState.assetMatches`): `<chaId>::<name>` to the asset chosen. */
    assetMatches: Map<string, string>;
    /** `@@emo`: the emotion shown (`showEmotion` of the job: its history and the notice). */
    showEmotion(chaId: string, name: string, image: string): void;
    /** Where a skipped `editoutput` hook is recorded (`JobRunState.skippedHooks`). */
    skipped: SkippedHook[];
}): ScriptProcessor {
    const { job, setup, lock } = deps;
    const { bindings, nativeCtx, scope } = setup;
    const { services } = bindings;
    const chatRef = { chaId: scope.characterId, chatId: scope.chatId };

    const pluginHook = async (mode: ServerScriptMode, text: string): Promise<string> => {
        if (!job.hooks.scripts.includes(mode)) {
            return text;
        }
        services.fence(nativeCtx);
        let result: CallbackResult;
        try {
            result = await untilAborted(job.channel.callback(mode, { text }), nativeCtx.signal);
        } finally {
            services.refresh();
        }
        services.fence(nativeCtx);
        switch (result.outcome) {
            case "answered":
                return result.value === null || result.value === undefined ? text : String(result.value);
            case "disconnected":
                if (mode === "editoutput") {
                    deps.skipped.push({ name: "editoutput" });
                    return text;
                }
                throw services.latch(new LuaJobFatalError(`The ${mode} callback ended: ${result.outcome}`));
            case "refused":
                // Only a hook no longer registered keeps the text; a queue or nesting refusal would skip
                // a transformation the tab runs.
                if (result.refusal === "unregistered") {
                    return text;
                }
                throw services.latch(
                    new LuaJobFatalError(`The ${mode} callback was refused (${result.refusal ?? "unknown"})`),
                );
            case "failed":
                if (result.failure === "hook") {
                    throw new GenerationRunnerError(500, `The ${mode} plugin hook failed: ${result.error}`, {
                        stage: "script",
                    });
                }
                throw services.latch(
                    new LuaJobFatalError(`The ${mode} callback failed (${result.failure}): ${result.error}`),
                );
            default:
                throw services.latch(new LuaJobFatalError(`The ${mode} callback ended: ${result.outcome}`));
        }
    };

    return {
        editRequest: (char, formated) => runLuaEdit(setup, char.triggerscript, "editRequest", formated),
        // A failure anywhere in it (Lua, a plugin hook or its callback, the regex scripts and their
        // host) is a script's, unless a write or a request inside named its own stage.
        process: (char, input, mode, chatID = -1, cbsConditions = {}, target) =>
            asScript(() => processScripts(char, input, mode, chatID, cbsConditions, target)),
    };

    async function processScripts(
        char: character,
        input: string,
        mode: ServerScriptMode,
        chatID: number,
        cbsConditions: CbsConditions,
        target?: { messageId: string; text?: string },
    ): Promise<{ data: string; emoChanged: boolean }> {
        let data = input;
        let emoChanged = false;
        // Capture the identity and the text read before hooks await; a missing explicit target never falls back to
        // its old index.
        const indexed = target || chatID === -1 ? undefined : services.liveChat()?.message[chatID];
        const injectMessageId = target ? target.messageId : indexed?.chatId;
        let injectSource = target ? target.text : indexed?.data;
        const capturedTarget = target ? { messageId: injectMessageId! } : undefined;
        const luaMode = luaModeOf[mode];
        if (luaMode) {
            data = await runLuaEdit(setup, char.triggerscript, luaMode, data, { index: chatID });
        }
        data = await pluginHook(mode, data);

        const applyEffect = (effect: RegexScriptEffect) => {
            if (effect.kind === "emotion") {
                const image = (char as character).emotionImages?.find((emo) => emo[0] === effect.name);
                if (image) {
                    deps.showEmotion(char.chaId, image[0], image[1]);
                    emoChanged = true;
                }
                return;
            }
            if (!injectMessageId) {
                return;
            }
            if (lock.holder(chatRef.chaId, chatRef.chatId, injectMessageId) !== null) {
                console.warn("[Script] @@inject skipped a message being generated");
                return;
            }
            let edited = false;
            services.writeChat((chat) => {
                const message = chat.message.find((entry) => entry.chatId === injectMessageId);
                if (!message || message.data === effect.text) return null;
                edited = message.data !== injectSource;
                return edited ? null : [{ op: "setText", id: injectMessageId, text: effect.text }];
            }, nativeCtx);
            if (edited) {
                console.warn("[Script] @@inject skipped a message edited since the script read it");
                return;
            }
            // A later script of this run builds on this write.
            injectSource = effect.text;
        };
        data = await runScriptTail(deps, char, data, mode, chatID, cbsConditions, applyEffect, capturedTarget);
        return { data, emoChanged };
    }
}
