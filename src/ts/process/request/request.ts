import { type ClientCharacter, selectedCharacter } from "../../storage/characterStore.svelte";
import { resolveEffectiveCharacter, type ResolvedEffectiveCharacter } from "../../storage/characterVersions.svelte";
import {
    settings,
    activeMainProfile,
    resolveModelFallback,
    resolveModelSlot,
    activePreset,
    missingScopeTarget,
    scopedPresetRoot,
    activeModelPreset,
    type PresetScope,
} from "../../storage/settingsViews.svelte";
import { plainClone, presetFieldValue } from "../../../../shared/presets.ts";
import { applyRequestInterceptions } from "../../../../shared/llm/interception.ts";
import { isBrowserOnlyFallbackModel } from "../../../../shared/llm/modelSlots.ts";
import { withNoFallback } from "../../../../shared/llm/request.ts";
import { responseRejection } from "../../../../shared/llm/responseChecks.ts";
import { applyReverseProxyOverride } from "../../../../shared/llm/reverseProxy.ts";
import { credentialFor } from "../../model/credentials";
import { language } from "../../../lang";
import { getModelInfo, LLMFlags, LLMFormat, type LLMModel } from "../../model/modellist";
import { risuUnescape } from "../../parser/parser.svelte";
import {
    capturePluginContext,
    invokeHook,
    type FixedPluginTarget,
    type PluginCallContext,
} from "../../plugins/apiV3/pluginContext";
import { auxRequestRefusal } from "../../plugins/devicePlugins";
import { pluginHooks, type PluginProviderResult } from "../../plugins/pluginHooks";
import { type character, type ModelProfile } from "../../storage/database.svelte";
import {
    type ChatRef,
    chatEntry,
    chatOwnerToken,
    currentChatRef,
    ensureChatWindowLoaded,
    pinChat,
} from "../../storage/chatStore.svelte";
import {
    chatBinding,
    chatBindingProblems,
    chatBindingRefusalText,
    chatContextIds,
    type ChatContextIds,
} from "../../storage/chatBinding.svelte";
import { channelCallTargets } from "../../network/channelCallSource";
import { getUserName, sleep } from "../../util";
import type { OpenAIChat } from "../index.svelte";
import { getTools, type McpRequestState } from "../mcp/mcp";
import type { MCPTool } from "../mcp/mcplib";
import { unstringlizeChat } from "../stringlize";
import { applyChatTemplate } from "../templates/chatTemplate";
import { runTransformers } from "../transformers";
import { applyAdditionalParameters, applyParameters, getAdditionalParameters, type ModelModeExtended } from "./shared";
import { requestServer } from "./transport";

/**
 * Tab-side LLM request orchestration: retries and plugin replacers around model-slot routing and local adapters.
 * A chat request retains its binding and owner lifetime across awaits; loading failure, deletion, replacement,
 * or mismatched captured bindings refuse its reply. Streams keep the chat pinned until completion or cancellation.
 * Only Plugin and WebLLM formats run here; other formats use `src/ts/process/request/transport.ts`, and character
 * request triggers run only in server jobs through `server/src/llm/outer.ts`. Captured presets do not fall back to
 * the current selection after deletion. Local adapter preparation mutates the supplied request argument.
 */

/** An HTML export can also pin its tab callbacks to the displayed chat, without sending a chat request. */
export type ChatlessRequestIds = ChatContextIds | (ChatContextIds & FixedPluginTarget);

interface requestDataArgument {
    formated: OpenAIChat[];
    bias: { [key: number]: number };
    currentChar?: ClientCharacter;
    temperature?: number;
    maxTokens?: number;
    useStreaming?: boolean;
    isGroupChat?: boolean;
    /** The request's chat. Without this or a plugin context, the request is chatless. */
    chatRef?: ChatRef | null;
    /**
     * The plugin call context the request's replacers and plugin provider get: the caller's (a send's,
     * or a plugin hook's own), else `requestChatData` captures one from `chatRef` at its start.
     */
    pluginContext?: PluginCallContext;
    /**
     * The owner lifetime of the request's chat when the request began (`chatOwnerToken`; set by
     * `requestChatData`): every later stage, the transport included, refuses a chat replaced meanwhile.
     */
    chatOwner?: string;
    noMultiGen?: boolean;
    schema?: string;
    staticModel?: string;
    /** A model profile the request runs on instead of its mode's slot (`RequestArgs.profileId`). */
    profileId?: string;
    /** Set when a person reads the answer as it is (`RequestArgs.rememberToolUsage`). */
    rememberToolUsage?: boolean;
    /**
     * The ids a request without a chat runs with, captured by a caller that sends several requests as
     * one run (the tab's translator pipeline), so a selection change between them does not move the
     * later ones. A captured preset that is gone refuses the
     * request, as a plugin context's does. Without it a request without a chat reads the settings
     * views at its start; a request with a chat (its `chatRef` or plugin context) never reads it.
     * The prompt preset, model preset, and persona (`src/ts/translator/translator.ts` captures them once per run) are
     * used where a plugin context's ids would be: the preset-gone checks before each attempt, `requestChatDataMain`'s
     * scope, WebLLM's user name, and the transport's ids.
     */
    requestIds?: ChatlessRequestIds;
    tools?: MCPTool[];
    /** A nested AI access request shares its parent's guard for tool callbacks. */
    mcpState?: McpRequestState;
    /** The selection captured for MCP discovery when a request names no chat. */
    toolChatRef?: ChatRef | null;
    allowConfiguredTools?: boolean;
    blockPlugins?: boolean;
}

/** Mutable local-adapter arguments augmented with resolved model, detached profile, preset scope, and defaults. */
export interface RequestDataArgumentExtended extends requestDataArgument {
    aiModel?: string;
    abortSignal?: AbortSignal;
    modelInfo?: LLMModel;
    /** Detached slot profile; undefined uses schema defaults for a bare/static request. */
    modelProfile?: ModelProfile;
    customURL?: string;
    mode?: ModelModeExtended;
    key?: string;
    additionalOutput?: string;
    saveSignatures?: boolean;
    /**
     * The presets the request runs with (set by `requestChatDataMain`): its plugin context's, else
     * the settings views' (a request without a chat).
     */
    presetScope?: PresetScope;
}

/** A buffered success/refusal, cumulative reply stream, or ordered user/character lines with optional metadata. */
export type requestDataResponse =
    | {
          type: "success" | "fail";
          result: string;
          /** Set only when a token limit cut the answer off. Without it an answer counts as complete. */
          endReason?: "length";
          noRetry?: boolean;
          noFallback?: boolean;
          special?: {
              emotion?: string;
          };
          failByServerError?: boolean;
          model?: string;
      }
    | {
          type: "streaming";
          result: ReadableStream<StreamResponseChunk>;
          special?: {
              emotion?: string;
          };
          model?: string;
      }
    | {
          type: "multiline";
          result: ["user" | "char", string][];
          /** The first choice's. */
          endReason?: "length";
          special?: {
              emotion?: string;
          };
          model?: string;
      };

/** Cumulative text values keyed by response index or auxiliary stream-field name. */
export interface StreamResponseChunk {
    [key: string]: string;
}

/**
 * Requests a reply for the tab (translation, suggestions, the HypaV3 modal, plugins). The request's
 * chat (its `chatRef`, else its plugin context's) is pinned and loaded from the start, before tool
 * discovery and the plugin hooks, until the request and its after-request hooks end (a streamed
 * reply keeps the transport's own pin until its stream ends). A chat that is gone fails the request.
 *
 * The retries (`requestRetrys`: an ordinary failure or a rejected answer uses one retry, an overload failure
 * half a retry with `antiServerOverloads`), the plugins' before/after request replacers, and the response
 * checks run here in the tab, around each `requestChatDataMain` attempt. The character's `request`
 * trigger runs only for a server job's requests (`server/src/llm/outer.ts`); the tab's own requests go out without it.
 * The response checks (`responseRejection` of `shared/llm/responseChecks.ts`: a banned script of `banCharacterset`,
 * then the minimum length of the request's kind) read a buffered success after the replacers. A rejected answer
 * becomes an ordinary failure with the rejection as its text and uses one retry of `requestRetrys`. A stream the
 * caller asked for (`useStreaming`) or a `multiline` answer passes through without after-request replacers or
 * response checks. A plugin provider can stream unasked: that stream is read to its end and goes on as a buffered
 * answer.
 */
export async function requestChatData(
    arg: requestDataArgument,
    model: ModelModeExtended,
    abortSignal: AbortSignal = null,
): Promise<requestDataResponse> {
    // Before the chat is pinned, the tools are discovered, and any hook runs. A withheld plugin
    // marked as needed for auxiliary requests refuses every request here, whatever its caller.
    const auxRefusal = auxRequestRefusal();
    if (auxRefusal) {
        return withNoFallback({ type: "fail", noRetry: true, result: auxRefusal });
    }
    const refusal = chatRequestRefusal(arg);
    if (refusal) {
        return refusal;
    }
    arg.pluginContext ??= capturePluginContext(arg.chatRef);
    const display = displayTarget(arg);
    const target = arg.chatRef ?? arg.pluginContext?.chatRef ?? display?.chatRef ?? null;
    arg.chatOwner ??= display?.owner ?? (target ? chatOwnerToken(target.chaId) : undefined);
    return await withRequestChat(target, () => requestPinnedChatData(arg, model, abortSignal), arg.chatOwner);
}

/** Whether a request's chat is still the one it began with (listed, same owner); true without a chat. */
export function requestChatHeld(target: ChatRef | null | undefined, owner: string | undefined): boolean {
    return (
        !target || (chatEntry(target) !== undefined && (owner === undefined || chatOwnerToken(target.chaId) === owner))
    );
}

const sameChat = (a: ChatRef, b: ChatRef) => a.chaId === b.chaId && a.chatId === b.chatId;

const sameIds = (a: ChatContextIds, b: ChatContextIds) =>
    a.presetId === b.presetId && a.modelPresetId === b.modelPresetId && a.personaId === b.personaId;

/**
 * The send guard of a chat's request: a request for a chat (its `chatRef`, else its plugin
 * context's) runs on that chat's ids, never on the tab's selection.
 *
 * - A context a job callback's hook got (its `channelCall`, while that callback still runs here)
 *   for that chat names the job's ids (its `presetChain` pick included): they must match.
 * - Otherwise the chat's binding must be complete, and a captured context must name the binding as
 *   it is now (a chat rebound since the capture is refused, not run on the old ids).
 * - A `chatRef` and a plugin context naming two chats are refused.
 *
 * A chat that is not listed is refused as gone; a request without a chat is not checked. Checked at
 * `requestChatData`'s start and again where a request enters `requestChatDataMain` (a plugin's
 * direct call, the tab-run models, after the hooks); the server checks the requests it runs too.
 */
function chatRequestRefusal(arg: requestDataArgument): requestDataResponse | undefined {
    const context = arg.pluginContext;
    if (arg.chatRef && context && !sameChat(arg.chatRef, context.chatRef)) {
        return withNoFallback({ type: "fail", noRetry: true, result: language.chatBinding.mismatch });
    }
    const target = arg.chatRef ?? context?.chatRef;
    if (!target) {
        return undefined;
    }
    const mismatch = (ids: ChatContextIds): requestDataResponse | undefined =>
        context && !sameIds(context, ids)
            ? withNoFallback({ type: "fail", noRetry: true, result: language.chatBinding.mismatch })
            : undefined;
    const call = channelCallTargets(context?.channelCall);
    if (call && sameChat(call.chatRef, target)) {
        return mismatch(call);
    }
    const binding = chatBinding(target);
    if (!binding) {
        // Not listed (deleted, or its character's chats replaced): nothing runs for it.
        return requestChatGone();
    }
    if (!binding.ok) {
        return withNoFallback({
            type: "fail",
            noRetry: true,
            result: chatBindingRefusalText(chatBindingProblems(binding)),
        });
    }
    return mismatch(chatContextIds(binding.ids));
}

const requestChatGone = (): requestDataResponse =>
    withNoFallback({
        type: "fail",
        result: "The chat this request is for no longer exists",
    });

/** The presets a request captured: its plugin context's, else (without a chat) its `requestIds`. */
function capturedPresetScope(arg: requestDataArgument): PresetScope | undefined {
    if (arg.pluginContext) {
        return arg.pluginContext;
    }
    return arg.chatRef ? undefined : arg.requestIds;
}

/** Display ids never replace a send's binding or become a request's server-side chat. */
function displayTarget(arg: requestDataArgument) {
    return !arg.chatRef && !arg.pluginContext && arg.requestIds && "chatRef" in arg.requestIds
        ? arg.requestIds
        : undefined;
}

/** A refusal of a request whose captured `scope` lost a preset, or `undefined` while both exist (or without a scope). */
function requestPresetGone(scope: PresetScope | undefined): requestDataResponse | undefined {
    const missing = scope ? missingScopeTarget(scope) : undefined;
    return missing
        ? withNoFallback({ type: "fail", result: `The ${missing} this request runs with no longer exists` })
        : undefined;
}

/**
 * Runs a request of `target`'s chat with that chat pinned and loaded from the start until `run`
 * ends: a chat that is gone, could not be loaded, or was replaced meanwhile (even under the same
 * ids) fails the request instead. Without a target `run` runs as it is.
 */
export async function withRequestChat(
    target: ChatRef | null,
    run: () => Promise<requestDataResponse>,
    owner: string = target ? chatOwnerToken(target.chaId) : "",
): Promise<requestDataResponse> {
    if (!target) {
        return await run();
    }
    const release = pinChat(target);
    // A stream handed out keeps the chat pinned until it ends (`guardStream` releases it then).
    let handedOff = false;
    try {
        let loaded;
        try {
            loaded = await ensureChatWindowLoaded(target);
        } catch (error) {
            return {
                type: "fail",
                result: `The chat could not be loaded: ${error instanceof Error ? error.message : error}`,
            };
        }
        if (!loaded || chatOwnerToken(target.chaId) !== owner) {
            return requestChatGone();
        }
        const result = await run();
        if (!requestChatHeld(target, owner)) {
            // Its chat was deleted or replaced while the reply came: the reply is not accepted.
            if (result.type === "streaming") {
                result.result.cancel().catch(() => {});
            }
            return requestChatGone();
        }
        if (result.type === "streaming") {
            handedOff = true;
            return { ...result, result: guardStream(result.result, target, owner, release) };
        }
        return result;
    } finally {
        if (!handedOff) {
            release();
        }
    }
}

/**
 * A streamed reply that is accepted only while its request's chat is the one it began with: a chunk
 * or the end after the chat was deleted or replaced errors the stream (and cancels the source). The
 * chat stays pinned until the stream ends, fails, or is cancelled (`release`).
 */
function guardStream<T>(
    source: ReadableStream<T>,
    target: ChatRef,
    owner: string,
    release: () => void,
): ReadableStream<T> {
    const reader = source.getReader();
    let done = false;
    const finish = () => {
        if (!done) {
            done = true;
            release();
        }
    };
    return new ReadableStream<T>({
        async pull(controller) {
            try {
                const { done: ended, value } = await reader.read();
                if (!requestChatHeld(target, owner)) {
                    reader.cancel().catch(() => {});
                    controller.error(new Error("The chat this request is for no longer exists"));
                    finish();
                    return;
                }
                if (ended) {
                    controller.close();
                    finish();
                    return;
                }
                controller.enqueue(value);
            } catch (error) {
                controller.error(error);
                finish();
            }
        },
        cancel(reason) {
            finish();
            return reader.cancel(reason);
        },
    });
}

async function requestPinnedChatData(
    arg: requestDataArgument,
    model: ModelModeExtended,
    abortSignal: AbortSignal,
): Promise<requestDataResponse> {
    const pluginContext = arg.pluginContext ?? displayTarget(arg);
    // The request's captured presets (its plugin context's, else a chatless caller's `requestIds`),
    // else the selected ones. A captured preset that is gone refuses the request, here and before
    // every attempt below.
    const capturedScope = capturedPresetScope(arg);
    const presetGone = requestPresetGone(capturedScope);
    if (presetGone) {
        return presetGone;
    }
    // The request's chat chooses the module MCP servers, not the selection now. After every await
    // below, the chat must still be the one the request began with.
    const target = arg.chatRef ?? pluginContext?.chatRef;
    const held = () => requestChatHeld(target, arg.chatOwner);
    let tools = arg.tools;
    const toolChatRef = !target && tools == null ? currentChatRef() : undefined;
    try {
        tools ??= await getTools(
            target ?? toolChatRef,
            pluginContext ?? capturePluginContext(toolChatRef),
            abortSignal,
        );
    } catch (error) {
        if (abortSignal?.aborted) {
            return { type: "fail", result: "Aborted" };
        }
        throw error;
    }
    if (!held()) {
        return requestChatGone();
    }
    let da: requestDataResponse;
    let trys = 0;
    let onFallback = false;
    let activeProfileId = arg.profileId;

    const baseFormated = safeStructuredClone(arg.formated).map((m) => {
        m.content = risuUnescape(m.content);
        return m;
    });
    arg.formated = safeStructuredClone(baseFormated);

    const switchToFallback = (failed: requestDataResponse): boolean => {
        if (onFallback || abortSignal?.aborted || (failed.type === "fail" && failed.noFallback)) {
            return false;
        }
        const resolvedFallback = resolveModelFallback(
            model,
            {
                staticModel: arg.staticModel,
                primaryProfileId: arg.profileId,
                isEligible: (profile) => {
                    const raw = getModelInfo(profile.modelId, capturedScope, profile);
                    const info: LLMModel = {
                        ...raw,
                        flags: [...(raw.flags ?? [])],
                        parameters: [...(raw.parameters ?? [])],
                    };
                    applyReverseProxyOverride(profile.modelId, info, {
                        customProxyRequestModel: presetFieldValue(
                            profile as unknown as Record<string, unknown>,
                            "customProxyRequestModel",
                        ) as string,
                        customAPIFormat: presetFieldValue(
                            profile as unknown as Record<string, unknown>,
                            "customAPIFormat",
                        ) as LLMFormat,
                    });
                    return !isBrowserOnlyFallbackModel(profile.modelId, info.format);
                },
            },
            capturedScope,
        );
        if (resolvedFallback.kind !== "profile") {
            return false;
        }
        onFallback = true;
        trys = 0;
        activeProfileId = resolvedFallback.profile.id;
        arg.formated = safeStructuredClone(baseFormated);
        return true;
    };

    while (true) {
        if (abortSignal?.aborted) {
            return {
                type: "fail",
                result: "Aborted",
            };
        }
        if (!held()) {
            // Each attempt (a retry after a wait too) starts only for the chat the request began with.
            return requestChatGone();
        }
        const goneBefore = requestPresetGone(capturedScope);
        if (goneBefore) {
            return goneBefore;
        }

        if (pluginHooks.replacerbeforeRequest.size > 0) {
            for (const replacer of pluginHooks.replacerbeforeRequest) {
                arg.formated = await invokeHook(replacer, pluginContext, arg.formated, model);
                if (!held()) {
                    return requestChatGone();
                }
            }
            const goneAfterHooks = requestPresetGone(capturedScope);
            if (goneAfterHooks) {
                return goneAfterHooks;
            }
        }

        // The character's `request` trigger runs only in server jobs: the tab's own
        // requests (translation, suggestions, the HypaV3 modal, plugins) go out without it.
        da = await requestChatDataMain(
            {
                ...arg,
                ...(activeProfileId !== undefined ? { profileId: activeProfileId } : {}),
                tools: tools,
                ...(toolChatRef !== undefined && tools.length > 0 ? { toolChatRef } : {}),
                ...(arg.tools === undefined && tools.length === 0 ? { allowConfiguredTools: true } : {}),
            },
            model,
            abortSignal,
        );
        if (da.type === "streaming" && !arg.useStreaming) {
            da = await bufferStreamedAnswer(da, abortSignal, held);
        }

        if (abortSignal?.aborted) {
            return {
                type: "fail",
                result: "Aborted",
            };
        }
        if (!held()) {
            // Its chat was replaced or deleted while the reply came: the reply is not accepted.
            if (da.type === "streaming") {
                da.result.cancel().catch(() => {});
            }
            return requestChatGone();
        }

        if (da.type === "success" && pluginHooks.replacerafterRequest.size > 0) {
            for (const replacer of pluginHooks.replacerafterRequest) {
                da.result = await invokeHook(replacer, pluginContext, da.result, model);
                if (!held()) {
                    return requestChatGone();
                }
            }
        }

        if (da.type === "success") {
            const { result, ...fields } = da;
            const rejection = responseRejection(result, settings.providers, { mode: model });
            if (rejection !== null) {
                da = { ...fields, type: "fail", result: rejection };
            }
        }

        // A text the app needs whole would be cut off, and paid for, again. A chat reply is asked for again.
        if (da.type !== "fail" || (da.endReason === "length" && model !== "model")) {
            return da;
        }

        if (da.noRetry) {
            if (switchToFallback(da)) {
                continue;
            }
            return da;
        }

        if (da.failByServerError) {
            await sleep(1000);
            if (settings.providers.antiServerOverloads) {
                trys -= 0.5; // reduce trys by 0.5, so that it will retry twice as much
            }
        }

        trys += 1;
        if (trys > settings.providers.requestRetrys) {
            if (switchToFallback(da)) {
                continue;
            }
            return da;
        }
    }
}

/**
 * A streamed answer read to its end as a buffered one: a `success` with the last cumulative snapshot's text, or a
 * `fail` with the stream's error text; `model` and `special` carry over. An abort, or a chat that is no longer
 * `held`, cancels the stream and ends the read early; the caller refuses such an answer.
 */
async function bufferStreamedAnswer(
    da: Extract<requestDataResponse, { type: "streaming" }>,
    abortSignal: AbortSignal | null,
    held: () => boolean,
): Promise<requestDataResponse> {
    const { result: stream, ...fields } = da;
    const reader = stream.getReader();
    const cancel = () => {
        reader.cancel(abortSignal?.reason).catch(() => {});
    };
    abortSignal?.addEventListener("abort", cancel, { once: true });
    let text = "";
    try {
        if (abortSignal?.aborted) {
            cancel();
        }
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            if (!held()) {
                cancel();
                break;
            }
            text = value[Object.keys(value)[0]] ?? text;
        }
        return { ...fields, type: "success", result: text };
    } catch (error) {
        return { ...fields, type: "fail", result: error instanceof Error ? error.message : `${error}` };
    } finally {
        abortSignal?.removeEventListener("abort", cancel);
        reader.releaseLock();
    }
}

/**
 * The tab's copy of `server/src/llm/request.ts` `reformater`, for the formats that run in the tab (Plugin, WebLLM),
 * with the profile's system replacements. The leading system block kept with `hasFirstSystemPrompt` is left out of the
 * role alternation and the start-with-user handling, and is put back in front afterwards.
 * Message objects are mutated. Empty and all-system prompts still apply start-with-user handling and return with
 * any collected system block restored at the front.
 */
export function reformater(
    formated: OpenAIChat[],
    modelInfo: LLMModel | LLMFlags[],
    profile: Pick<ModelProfile, "systemContentReplacement" | "systemRoleReplacement"> = activeMainProfile,
) {
    const flags = Array.isArray(modelInfo) ? modelInfo : modelInfo.flags;

    let systemPrompt: OpenAIChat | null = null;

    if (!flags.includes(LLMFlags.hasFullSystemPrompt)) {
        if (flags.includes(LLMFlags.hasFirstSystemPrompt)) {
            while (formated.length > 0 && formated[0].role === "system") {
                if (systemPrompt) {
                    systemPrompt.content += "\n\n" + formated[0].content;
                } else {
                    systemPrompt = formated[0];
                }
                formated = formated.slice(1);
            }
        }

        for (let i = 0; i < formated.length; i++) {
            if (formated[i].role === "system") {
                formated[i].content = profile.systemContentReplacement
                    ? profile.systemContentReplacement.replace("{{slot}}", () => formated[i].content)
                    : `system: ${formated[i].content}`;
                formated[i].role = profile.systemRoleReplacement || "user";
            }
        }
    }

    if (flags.includes(LLMFlags.requiresAlternateRole)) {
        let newFormated: OpenAIChat[] = [];
        for (let i = 0; i < formated.length; i++) {
            const m = formated[i];
            if (newFormated.length === 0) {
                newFormated.push(m);
                continue;
            }

            if (newFormated[newFormated.length - 1].role === m.role) {
                newFormated[newFormated.length - 1].content += "\n" + m.content;

                if (m.multimodals) {
                    if (!newFormated[newFormated.length - 1].multimodals) {
                        newFormated[newFormated.length - 1].multimodals = [];
                    }
                    newFormated[newFormated.length - 1].multimodals.push(...m.multimodals);
                }

                if (m.thoughts) {
                    if (!newFormated[newFormated.length - 1].thoughts) {
                        newFormated[newFormated.length - 1].thoughts = [];
                    }
                    newFormated[newFormated.length - 1].thoughts.push(...m.thoughts);
                }

                if (m.cachePoint) {
                    if (!newFormated[newFormated.length - 1].cachePoint) {
                        newFormated[newFormated.length - 1].cachePoint = true;
                    }
                }

                continue;
            } else {
                newFormated.push(m);
            }
        }
        formated = newFormated;
    }

    if (flags.includes(LLMFlags.mustStartWithUserInput)) {
        if (formated.length === 0 || formated[0].role !== "user") {
            formated.unshift({
                role: "user",
                content: " ",
            });
        }
    }

    if (systemPrompt) {
        formated.unshift(systemPrompt);
    }

    return formated;
}

/**
 * One request attempt. It resolves the slot with `resolveModelSlot` (the shared resolver over the captured model
 * preset, with the request's `profileId`); a refusal fails with `noRetry`. `LLMFormat.Plugin` and `LLMFormat.WebLLM`
 * run here with a detached copy of the resolved profile (its system replacement, plugin provider, and chat template)
 * and its named-key decision (`credentialFor`; a refused binding fails with `noRetry`), through `requestPlugin` and
 * `requestWebLLM` after `reformater`. Before `reformater`, the request interception rules of the request's mode
 * (`settings.providers.requestInterceptions`, `shared/llm/interception.ts`) are inserted into the cloned prompt. Every
 * other format goes through `requestServer` (`src/ts/process/request/transport.ts`) with the checked context and
 * the original prompt. The server inserts its interception rules there.
 *
 * It mutates its argument object: do not reuse the argument after the call. Plugin v3 calls it directly
 * (`src/ts/plugins/apiV3/v3.svelte.ts`), skipping `requestChatData`'s retries and replacers.
 */
export async function requestChatDataMain(
    arg: requestDataArgument,
    model: ModelModeExtended,
    abortSignal: AbortSignal = null,
): Promise<requestDataResponse> {
    // A chat's request decides its model with the chat's ids, also when the caller captured none.
    if (arg.chatRef && !arg.pluginContext) {
        arg.pluginContext = capturePluginContext(arg.chatRef);
    }
    const refusal = chatRequestRefusal(arg);
    if (refusal) {
        return refusal;
    }
    // Snapshot the caller's arguments before applying defaults. The transport takes the chat and
    // binding together from the checked plugin context.
    const { chatRef: _chatRef, ...original } = arg;
    const targ: RequestDataArgumentExtended = arg;

    // Model decisions follow the request's captured presets (its plugin context), else the settings
    // views (a request without a chat: what the screen shows, the selected chat's bound presets where
    // they exist, else the tab's selection), read once
    // now, so the tab routes and tokenizes with the model preset whose id the server receives
    // (`requestServer` reads the same ids). A bare scope: a chatless request carries no `chatRef`.
    const scope: PresetScope = capturedPresetScope(arg) ?? {
        presetId: activePreset.id ?? "",
        modelPresetId: activeModelPreset.id ?? "",
    };
    targ.presetScope = scope;
    const presetGone = requestPresetGone(scope);
    if (presetGone) {
        return presetGone;
    }
    const resolved = resolveModelSlot(model, scope, arg.staticModel, arg.profileId);
    if (resolved.kind === "refused") {
        return withNoFallback({
            type: "fail",
            noRetry: true,
            result:
                resolved.reason === "missingNamedProfile"
                    ? language.modelProfiles.missingNamedRequest
                    : resolved.reason === "missingProfile"
                      ? language.modelProfiles.missingRequest(
                            model === "model"
                                ? language.model
                                : model === "submodel"
                                  ? language.submodel
                                  : language.modelProfiles.auxModes[model],
                        )
                      : language.modelProfiles.requiredRequest(resolved.modelId!),
        });
    }
    targ.aiModel = resolved.modelId;
    targ.modelProfile = resolved.kind === "profile" ? plainClone(resolved.profile) : undefined;
    targ.modelInfo = safeStructuredClone(getModelInfo(targ.aiModel, scope, targ.modelProfile ?? null));
    if (targ.aiModel === "reverse_proxy") {
        applyReverseProxyOverride(targ.aiModel, targ.modelInfo, {
            customProxyRequestModel: presetFieldValue(targ.modelProfile, "customProxyRequestModel") as string,
            customAPIFormat: presetFieldValue(targ.modelProfile, "customAPIFormat") as LLMFormat,
        });
    }

    if (targ.aiModel.startsWith("pluginmodel:::") && targ.modelInfo.format !== LLMFormat.Plugin) {
        if (arg.blockPlugins) {
            return withNoFallback({
                type: "fail",
                result: "Plugin calls are blocked by the caller.",
            });
        }
        return withNoFallback({
            type: "fail",
            result: language.pluginProviderNotFound,
            model: targ.aiModel,
            noRetry: true,
        });
    }

    if (arg.blockPlugins && targ.modelInfo.format === LLMFormat.Plugin) {
        return withNoFallback({
            type: "fail",
            result: "Plugin calls are blocked by the caller.",
        });
    }

    // Every format but the two that run in this tab goes to the server
    // (`POST /api/llm/request`), which reads the settings and credentials itself.
    if (targ.modelInfo.format !== LLMFormat.Plugin && targ.modelInfo.format !== LLMFormat.WebLLM) {
        return requestServer(original, model, abortSignal);
    }

    const credential = credentialFor(targ.modelProfile, targ.aiModel);
    if (credential.state === "refused") {
        return withNoFallback({
            type: "fail",
            noRetry: true,
            result: language.sharedApiKeys.refused[credential.reason],
        });
    }

    targ.formated = applyRequestInterceptions(
        safeStructuredClone(arg.formated),
        settings.providers.requestInterceptions,
        model,
    ).formated;
    targ.maxTokens = arg.maxTokens ?? (scopedPresetRoot(scope, "maxResponse") as number);
    targ.abortSignal = abortSignal;
    targ.mode = model;

    const format = targ.modelInfo.format;

    targ.formated = reformater(targ.formated, targ.modelInfo, {
        systemContentReplacement: presetFieldValue(targ.modelProfile, "systemContentReplacement") as string,
        systemRoleReplacement: presetFieldValue(
            targ.modelProfile,
            "systemRoleReplacement",
        ) as ModelProfile["systemRoleReplacement"],
    });

    switch (format) {
        case LLMFormat.Plugin:
            return requestPlugin(targ);
        case LLMFormat.WebLLM:
            return requestWebLLM(targ);
    }

    return {
        type: "fail",
        result: language.errors.unknownModel,
    };
}

const abortedRequestResponse = (model?: string): requestDataResponse =>
    withNoFallback({
        type: "fail",
        noRetry: true,
        result: "Aborted",
        ...(model !== undefined ? { model } : {}),
    });

/** Plugin streams carry strings, but some providers return UTF-8 bytes, as on the job channel. */
async function readPluginFailure(
    stream: ReadableStream<string | Uint8Array>,
    abortSignal?: AbortSignal | null,
): Promise<{ text: string; aborted: boolean }> {
    if (abortSignal?.aborted) {
        void stream.cancel(abortSignal.reason).catch(() => {});
        return { text: "Aborted", aborted: true };
    }
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let aborted = false;
    let onAbort: (() => void) | undefined;
    const abortPromise = abortSignal
        ? new Promise<{ done: true; value: undefined }>((resolve) => {
              onAbort = () => {
                  aborted = true;
                  void reader.cancel(abortSignal.reason).catch(() => {});
                  resolve({ done: true, value: undefined });
              };
              abortSignal.addEventListener("abort", onAbort, { once: true });
          })
        : null;
    try {
        for (;;) {
            const read = reader.read();
            const { done, value } = abortPromise ? await Promise.race([read, abortPromise]) : await read;
            if (aborted) {
                // Swallow late rejection when releasing a reader with a pending read.
                void read.catch(() => {});
                return { text: "Aborted", aborted: true };
            }
            if (done) return { text: text + decoder.decode(), aborted: false };
            text += typeof value === "string" ? value : decoder.decode(value, { stream: true });
        }
    } finally {
        if (onAbort && abortSignal) {
            abortSignal.removeEventListener("abort", onAbort);
        }
        try {
            reader.releaseLock();
        } catch {}
    }
}

/** Converts a plugin provider stream to cumulative snapshots while propagating abort to the source reader. */
function streamPluginResponse(
    source: ReadableStream<string | Uint8Array>,
    abortSignal?: AbortSignal | null,
): ReadableStream<StreamResponseChunk> {
    const reader = source.getReader();
    const decoder = new TextDecoder();
    let fullText = "";
    let settled = false;
    let onAbort: (() => void) | undefined;
    const cleanup = () => {
        if (onAbort && abortSignal) {
            abortSignal.removeEventListener("abort", onAbort);
            onAbort = undefined;
        }
    };
    const release = () => {
        cleanup();
        try {
            reader.releaseLock();
        } catch {}
    };
    return new ReadableStream<StreamResponseChunk>({
        start(controller) {
            if (!abortSignal) return;
            onAbort = () => {
                if (settled) return;
                settled = true;
                const reason = abortSignal.reason ?? new DOMException("Aborted", "AbortError");
                void reader.cancel(reason).catch(() => {});
                release();
                controller.error(reason);
            };
            if (abortSignal.aborted) {
                onAbort();
                return;
            }
            abortSignal.addEventListener("abort", onAbort, { once: true });
        },
        async pull(controller) {
            if (settled) return;
            try {
                const { done, value } = await reader.read();
                if (settled) return;
                if (done) {
                    settled = true;
                    const tail = decoder.decode();
                    if (tail) {
                        fullText += tail;
                        controller.enqueue({ "0": fullText });
                    }
                    release();
                    controller.close();
                    return;
                }
                fullText += typeof value === "string" ? value : decoder.decode(value, { stream: true });
                controller.enqueue({ "0": fullText });
            } catch (error) {
                if (settled) return;
                settled = true;
                release();
                controller.error(error);
            }
        },
        cancel(reason) {
            if (settled) return;
            settled = true;
            cleanup();
            const cancelling = reader.cancel(reason).catch(() => {});
            try {
                reader.releaseLock();
            } catch {}
            return cancelling;
        },
    });
}

async function requestPlugin(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    const isV3Model = arg.aiModel.startsWith("pluginmodel:::");
    const responseModel = isV3Model ? arg.aiModel : "custom";
    const model = isV3Model
        ? arg.aiModel.replace("pluginmodel:::", "")
        : (presetFieldValue(arg.modelProfile, "currentPluginProvider") as string);
    if (arg.abortSignal?.aborted) {
        return abortedRequestResponse(responseModel);
    }
    try {
        const formated = arg.formated;
        const maxTokens = arg.maxTokens;
        const providerFunction = pluginHooks.providers.get(model);

        const d: PluginProviderResult = providerFunction
            ? await invokeHook(
                  providerFunction,
                  arg.pluginContext ?? displayTarget(arg) ?? capturePluginContext(arg.chatRef),
                  applyParameters(
                      {
                          prompt_chat: formated,
                          mode: arg.mode,
                          bias: [],
                          max_tokens: maxTokens,
                      },
                      [
                          "frequency_penalty",
                          "min_p",
                          "presence_penalty",
                          "repetition_penalty",
                          "top_k",
                          "top_p",
                          "temperature",
                      ],
                      { scope: arg.presetScope },
                  ) as any,
                  arg.abortSignal,
              )
            : {
                  success: false,
                  content: language.pluginProviderNotFound,
              };

        if (!d) {
            return {
                type: "fail",
                result: language.errors.unknownModel,
                model: responseModel,
            };
        } else if (d.content instanceof ReadableStream && arg.abortSignal?.aborted) {
            void d.content.cancel(arg.abortSignal.reason).catch(() => {});
            return abortedRequestResponse(responseModel);
        } else if (!d.success) {
            if (d.content instanceof ReadableStream) {
                const failure = await readPluginFailure(d.content, arg.abortSignal);
                if (failure.aborted) {
                    return abortedRequestResponse(responseModel);
                }
                return {
                    type: "fail",
                    result: failure.text,
                    ...(d.noRetry === true ? { noRetry: true } : {}),
                    model: responseModel,
                };
            }
            return {
                type: "fail",
                result: d.content,
                ...(d.noRetry === true ? { noRetry: true } : {}),
                model: responseModel,
            };
        } else if (d.content instanceof ReadableStream) {
            return {
                type: "streaming",
                result: streamPluginResponse(d.content, arg.abortSignal),
                model: responseModel,
            };
        } else {
            return {
                type: "success",
                result: d.content ?? "",
                model: responseModel,
            };
        }
    } catch (error) {
        if (arg.abortSignal?.aborted) {
            return abortedRequestResponse(responseModel);
        }
        console.error(error);
        return {
            type: "fail",
            result: `Plugin Error from ${model}: ` + (error instanceof Error ? error.message : JSON.stringify(error)),
            model: responseModel,
        };
    }
}

async function requestWebLLM(arg: RequestDataArgumentExtended): Promise<requestDataResponse> {
    if (arg.abortSignal?.aborted) {
        return abortedRequestResponse();
    }
    const formated = arg.formated;
    const aiModel = arg.aiModel;
    const sampling = applyParameters({}, ["temperature"], { temperature: arg.temperature, scope: arg.presetScope });
    // The names of the request's chat, read once now (the selected chat can change during the run):
    // its character and its persona (the captured context's), else the selected ones.
    const context = arg.pluginContext ?? displayTarget(arg);
    const chatRef = arg.chatRef ?? context?.chatRef;
    // The name comes from the card the chat uses: a chat pinned to a character version has its
    // snapshot's name, as the server's requests for it have.
    let currentChar = chatRef ? undefined : selectedCharacter();
    if (chatRef) {
        let resolved: ResolvedEffectiveCharacter;
        try {
            resolved = await resolveEffectiveCharacter(chatRef);
        } catch (error) {
            if (arg.abortSignal?.aborted) {
                return abortedRequestResponse();
            }
            console.error("[Request]", error);
            return { type: "fail", result: language.characterVersions.loadFailed };
        }
        if (arg.abortSignal?.aborted) {
            return abortedRequestResponse();
        }
        if (resolved.missingVersionId !== undefined) {
            return { type: "fail", result: language.characterVersions.gone };
        }
        currentChar = resolved.character;
    }
    const characterName = currentChar?.name ?? "";
    const personaId = context?.personaId ?? (chatRef ? undefined : arg.requestIds?.personaId);
    const userName =
        personaId !== undefined
            ? (settings.personas.find((persona) => persona?.id === personaId)?.name ?? "User")
            : getUserName();
    const maxTokens = arg.maxTokens;
    // Resolved internal ids carry proxy request models and custom internal ids; catalogue entries
    // default to hf::: ids. Fall back to the id suffix if unresolved, then strip a leading hf:::.
    const realModel = (arg.modelInfo.internalID || aiModel.split(":::")[1])?.replace(/^hf:::/, "");
    const prompt = await applyChatTemplate(formated, { profile: arg.modelProfile ?? null, characterName, userName });
    if (arg.abortSignal?.aborted) {
        return abortedRequestResponse();
    }

    const ooba = scopedPresetRoot(arg.presetScope, "ooba") as typeof activePreset.ooba;
    const transformersParams = {
        ...sampling,
        max_new_tokens: maxTokens,
        top_k: ooba.top_k,
        top_p: ooba.top_p,
        repetition_penalty: ooba.repetition_penalty,
        typical_p: ooba.typical_p,
    } as any;

    const finalParams = applyAdditionalParameters(transformersParams, {}, getAdditionalParameters(arg.aiModel));

    let v: Awaited<ReturnType<typeof runTransformers>>;
    try {
        v = await (arg.abortSignal
            ? runTransformers(prompt, realModel, finalParams, "wasm", arg.abortSignal)
            : runTransformers(prompt, realModel, finalParams));
    } catch (error) {
        if (arg.abortSignal?.aborted) {
            return abortedRequestResponse();
        }
        throw error;
    }
    if (arg.abortSignal?.aborted) {
        return abortedRequestResponse();
    }
    return {
        type: "success",
        result: unstringlizeChat((v.generated_text as string) ?? "", formated, characterName, userName),
    };
}
