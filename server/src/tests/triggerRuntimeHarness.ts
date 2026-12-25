import { calcString } from "../../../shared/cbs/calc.ts";
import type { Chat, Message, character } from "../../../shared/database.ts";
import type { GenerationQuestion } from "../../../shared/jobs.ts";
import type { RequestArgs } from "../../../shared/llm/request.ts";
import type { triggerEffect, triggerscript } from "../../../shared/triggers.ts";
import {
    applyGlobalLoreChange,
    createTextReads,
    type LuaBindingServices,
    LuaJobFatalError,
    type LuaWorkingCopy,
} from "../lua/bindings.ts";
import {
    createTriggerRuntime,
    type ModuleTrigger,
    type TriggerArg,
    type TriggerHost,
    type TriggerMode,
} from "../prompt/triggers.ts";
import { runRegexOp } from "../scripts/worker.ts";
import type { HostContext } from "../scripts/workerPool.ts";

// The server trigger tests use expectations derived from the client's effect switch
// (formerly src/ts/process/triggers.ts). They use controlled job services and the real worker regex engine.

const m = (id: string, data: string, role: "user" | "char" = "user"): Message => ({ role, data, chatId: id });
export const v = (value: string) => ({ value, valueType: "value" });
export const ef = (type: string, fields: Record<string, unknown> = {}, indent = 0) =>
    ({ type, indent, ...fields }) as unknown as triggerEffect;
export const setVar = (name: string, operator: string, value: string, indent = 0) =>
    ef("v2SetVar", { var: name, operator, ...v(value) }, indent);
export const say = (role: "user" | "char", value: string, indent = 0) =>
    ef("v2Impersonate", { role, ...v(value) }, indent);
export const out = (type: string, outputVar: string, fields: Record<string, unknown> = {}, indent = 0) =>
    ef(type, { outputVar, ...fields }, indent);
export const trig = (effect: triggerEffect[], extra: Partial<triggerscript> = {}): triggerscript =>
    ({ comment: "go", type: "manual", conditions: [], effect, ...extra }) as triggerscript;
/**
 * The runtime over fake job services: a live chat the immediate writes land on (CBS reads it, as the
 * job's CBS reads the stored chat), a stored character the patches land on, recorded notices,
 * questions, requests, images, Lua runs, and commands, a trace of every CBS parse and token count,
 * and a controller for the run's abort.
 */
export function harness(options: {
    triggers: triggerscript[];
    limits?: Parameters<typeof createTriggerRuntime>[1];
    chat?: Partial<Chat>;
    char?: Partial<character>;
    moduleTriggers?: ModuleTrigger[];
    templateDefaultVariables?: string;
    selectedPersonaPrompt?: string;
    effectivePersonaId?: string | null;
    cbs?: Record<string, string>;
}) {
    const controller = new AbortController();
    const trace: string[] = [];
    const notices: { kind: string; payload: Record<string, unknown> }[] = [];
    const questions: GenerationQuestion[] = [];
    const answers: unknown[] = [];
    const metaWrites: Record<string, unknown>[] = [];
    /** The store's side of a variable setter: one key per change, as the job's coalescer takes it. */
    const varWrites: [string, string][] = [];
    const chatOps: unknown[] = [];
    const characterPatches: Record<string, unknown>[] = [];
    const personaWrites: [string, string][] = [];
    const requests: { arg: RequestArgs; mode: string }[] = [];
    const images: { prompt: string; negative: string; characterId: string }[] = [];
    const similarities: { source: string; values: string[] }[] = [];
    const luaRuns: { code: string; mode: string; lowLevelAccess: boolean; working: LuaWorkingCopy }[] = [];
    const commands: string[] = [];
    const listeners = new Set<(characterId: string, patch: Record<string, unknown>) => void>();
    const state = {
        chatGone: false,
        characterGone: false,
        personaGone: false,
        /** The effective persona's prompt as stored. */
        personaPrompt: options.selectedPersonaPrompt ?? "selected persona",
        fatal: null as LuaJobFatalError | null,
        requestAnswer: { type: "success", result: "llm said" } as unknown,
        imageAnswer: "inlay-1" as string | null,
        /** The similarity service's ranking; the default reverses the values (an order the input does not have). */
        similarityAnswer: null as null | ((source: string, values: string[]) => string[]),
        tokens: async (text: string) => text.length,
        lua: null as null | ((code: string, working: LuaWorkingCopy) => Promise<{ stopSending: boolean }>),
    };
    const live: Chat = {
        id: "k",
        name: "K",
        message: [m("m1", "greeting", "char"), m("m2", "hi there")],
        scriptstate: {},
        fmIndex: -1,
        ...options.chat,
    } as Chat;
    const stored: character = {
        chaId: "c",
        type: "character",
        name: "C",
        desc: "d0",
        firstMessage: "first",
        alternateGreetings: ["alt0", "alt1"],
        defaultVariables: "dv=7\nbad\n=x",
        lowLevelAccess: true,
        replaceGlobalNote: "",
        globalLore: [],
        triggerscript: options.triggers,
        ...options.char,
    } as unknown as character;
    /** A stand-in CBS: `{{getvar::x}}` reads the live chat (the job's stored chat), `{{trigger_id}}` the job's. */
    const parse = (text: string) => {
        trace.push(`parse:${text}`);
        return text
            .replace(/\{\{getvar::([^}]+)\}\}/g, (_, key: string) => {
                const value = live.scriptstate?.[`$${key}`];
                return value === undefined || value === null ? "null" : String(value);
            })
            .replace(/\{\{trigger_id\}\}/g, "tid")
            .replace(/\{\{([a-z_]+)\}\}/g, (whole, key: string) => options.cbs?.[key] ?? whole);
    };
    const latch = (error: unknown) => {
        state.fatal ??= error instanceof LuaJobFatalError ? error : new LuaJobFatalError(String(error));
        return state.fatal;
    };
    const fence = (ctx?: HostContext) => {
        if (state.fatal) {
            throw state.fatal;
        }
        if (controller.signal.aborted || ctx?.signal.aborted) {
            throw latch(new LuaJobFatalError("request aborted"));
        }
    };
    const textReads = createTextReads();
    const services: LuaBindingServices = {
        textReads,
        fence,
        latch,
        liveChat: () => live,
        chatExists: () => !state.chatGone,
        refresh: () => !state.chatGone,
        writeChat(build, ctx) {
            fence(ctx);
            if (state.chatGone) {
                return;
            }
            const ops = build(live);
            for (const op of ops ?? []) {
                if (op.op === "meta") {
                    Object.assign(live, structuredClone(op.set));
                    metaWrites.push(op.set ?? {});
                } else {
                    chatOps.push(op);
                }
            }
        },
        setChatVar(key, value, ctx) {
            fence(ctx);
            if (state.chatGone || live.scriptstate?.[`$${key}`] === value) {
                return false;
            }
            live.scriptstate = { ...live.scriptstate, [`$${key}`]: value };
            varWrites.push([key, value]);
            return true;
        },
        getChatVar: (key) => String(live.scriptstate?.[`$${key}`] ?? "null"),
        patchCharacter(patch, ctx, lore) {
            fence(ctx);
            if (state.characterGone) {
                return false;
            }
            const texts = Object.entries(patch);
            if (texts.some(([key]) => textReads.edited(key, stored[key as keyof character]))) {
                return false;
            }
            for (const [key, value] of texts) {
                textReads.wrote(key, value);
            }
            if (lore) {
                const globalLore = applyGlobalLoreChange(stored.globalLore, lore);
                if (!globalLore) return false;
                patch = { ...patch, globalLore };
            }
            characterPatches.push(structuredClone(patch));
            Object.assign(stored, structuredClone(patch));
            return true;
        },
        personaPrompt: () => (state.personaGone ? undefined : state.personaPrompt),
        patchPersonaPrompt(personaId, value, ctx) {
            fence(ctx);
            if (state.personaGone || textReads.edited("personaPrompt", state.personaPrompt)) {
                return false;
            }
            textReads.wrote("personaPrompt", value);
            personaWrites.push([personaId, value]);
            state.personaPrompt = value;
            return true;
        },
        async ask(question, ctx) {
            fence(ctx);
            questions.push(question);
            const answer = answers.shift();
            return typeof answer === "function" ? await (answer as () => Promise<unknown>)() : answer;
        },
        notice: (notice) => notices.push(notice as { kind: string; payload: Record<string, unknown> }),
        async request(arg, mode, ctx) {
            fence(ctx);
            requests.push({ arg, mode });
            return state.requestAnswer as never;
        },
        async generateImageInlay(prompt, negative, characterId, ctx) {
            fence(ctx);
            images.push({ prompt, negative, characterId });
            return state.imageAnswer;
        },
        tokenize: async (text) => {
            trace.push(`tokens:${text}`);
            return state.tokens(text);
        },
        activateLore: async () => ({ actives: [] }) as never,
        parse,
        calc: (text) => calcString(text, { getChatVar: () => "0", getGlobalChatVar: () => "0" }) as number,
        // The harness has no embeddings service: the production refusal of a job without one.
        embeddings: () => {
            throw new Error("The embeddings service is not available");
        },
        async similarity(source, values, ctx) {
            fence(ctx);
            similarities.push({ source, values: [...values] });
            return state.similarityAnswer ? state.similarityAnswer(source, values) : [...values].reverse();
        },
    };
    const ctx: HostContext = {
        access: "lowLevel",
        signal: controller.signal,
        regex: async (op) => {
            trace.push(`regex:${op.op}:${op.pattern}`);
            return runRegexOp(op);
        },
    };
    const effects = { count: 0 };
    const host: TriggerHost = {
        services,
        chatRef: { chaId: "c", chatId: "k" },
        ctx,
        observeCharacterPatches(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        async runLua(code, runOptions) {
            luaRuns.push({ code, ...runOptions });
            return state.lua ? await state.lua(code, runOptions.working) : { stopSending: false };
        },
        moduleTriggers: () => options.moduleTriggers ?? [],
        templateDefaultVariables: options.templateDefaultVariables ?? "tv=9",
        selectedPersonaPrompt: options.selectedPersonaPrompt ?? "selected persona",
        effectivePersonaId: options.effectivePersonaId === undefined ? "u" : options.effectivePersonaId,
        async runCommand(line) {
            commands.push(line);
        },
        effects,
    };
    const runtime = createTriggerRuntime(host, options.limits);
    /** A Lua setter wrote the run's character: the bindings notify every running trigger. */
    const luaPatched = (patch: Record<string, unknown>) => {
        Object.assign(stored, patch);
        for (const [key, value] of Object.entries(patch)) {
            textReads.wrote(key, value);
        }
        for (const listener of [...listeners]) {
            listener("c", patch);
        }
    };
    const run = (mode: TriggerMode = "manual", arg: Partial<TriggerArg> = {}) =>
        runtime.runTrigger(structuredClone(stored), mode, {
            chat: structuredClone(live),
            ...(mode === "manual" ? { manualName: "go" } : {}),
            ...arg,
        });
    return {
        host,
        runtime,
        run,
        live,
        stored,
        controller,
        trace,
        notices,
        questions,
        answers,
        metaWrites,
        varWrites,
        chatOps,
        characterPatches,
        personaWrites,
        requests,
        images,
        similarities,
        luaRuns,
        commands,
        effects,
        state,
        services,
        ctx,
        luaPatched,
        listeners,
    };
}

export const texts = (chat: Chat | undefined) =>
    chat?.message.map((message) => `${message.role}:${message.data}`) ?? [];
