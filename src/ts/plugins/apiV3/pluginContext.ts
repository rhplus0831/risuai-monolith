import { untrack } from "svelte";
import { chatDisplayIds } from "../../storage/chatBinding.svelte";
import { chatOwnerToken, type ChatRef } from "../../storage/chatStore.svelte";

/**
 * Hook targeting across the iframe RPC boundary. Runners hand context over synchronously through
 * `invokeHook`; `src/ts/plugins/apiV3/v3.svelte.ts` owns a separate stack for each loaded API instance.
 * Host functions capture that instance's context before awaiting; unrelated instances never inherit it.
 * An instance bound to one chat (`FixedPluginTarget`) has a target with no hook in flight too:
 * `fixedTargetContext` builds the context of such a call, which never goes on a stack.
 */

/**
 * The call context of a plugin hook: the chat a hook runs for and its prompt preset, model preset,
 * and persona when its runner started: the chat's binding, or a job callback's targets. A chat whose
 * binding is not complete gets its display ids (each bound id that exists, else the tab's); a send or
 * request with such a context is refused by the send guard, never run on them. A runner
 * captures it before its first await and hands it to each hook it calls (`invokeHook`); the hook's
 * wrapper (`v3.svelte.ts`) takes it synchronously and keeps it on its plugin instance's stack until
 * the hook settles, so the selection-dependent host functions that plugin calls meanwhile act on the
 * hook's chat and preset instead of the tab's selection (`currentContext`).
 *
 * Attribution is per loaded plugin instance (the stack's owner is the instance's opaque `contextOwner`
 * from `createPluginInstanceRecord`, not the plugin's name): another plugin's call during a hook's await
 * never sees the hook's context, and neither does a reloaded instance of the same plugin. Recorded
 * limits: two hooks of one plugin in flight resolve to the innermost; a hook that never settles
 * keeps its context; a plugin's own timers and UI callbacks, and its hooks without a chat, see an
 * ambient context while one of its hooks is in flight. Exact attribution would need a correlation id
 * in the sandbox RPC (a transport change).
 */
export interface PluginCallContext {
    /** Tab-side transform continuations cannot write durable data through the host API. */
    readonly purpose?: "transform";
    readonly chatRef: ChatRef;
    /** The prompt preset. */
    readonly presetId: string;
    /** The model preset. */
    readonly modelPresetId: string;
    readonly personaId: string;
    /**
     * The chat's owner lifetime when the context was captured (`chatOwnerToken`): a host function
     * refuses the hook's chat once its character's chats were replaced, even under the same ids.
     */
    readonly owner?: string;
    /**
     * The job callback the hook runs as (`jobChannel.ts` sets it for every hook it runs; a context
     * captured from a chat never has one): an aux request made with this context names it as its
     * parent (`channelCall`), so the request ends with that callback. A request the tab's UI starts
     * carries none, whatever callback runs meanwhile. The per-instance attribution above applies: a
     * plugin's timer or UI callback during one of its hooks sees that hook's context, and with it
     * this callback.
     */
    readonly channelCall?: { readonly jobId: string; readonly callbackId: string };
}

/**
 * A required hook target is gone: character/chat checks and scoped parsing refuse rather than
 * redirect to selection. The plugin API's scoped parses via `src/ts/parser/parser.svelte.ts:risuChatParserScoped`
 * check both presets and the persona before evaluating. Database access checks only the presets its
 * keys need; `src/ts/process/request/request.ts` returns a failed request for a missing captured preset.
 */
export class PluginTargetGoneError extends Error {
    constructor(target: string) {
        super(`The ${target} this plugin hook runs for no longer exists`);
        this.name = "PluginTargetGoneError";
    }
}

/** The context of a hook for `chatRef` (none without a chat), from its binding as it is now. */
export function capturePluginContext(chatRef: ChatRef | null | undefined): PluginCallContext | undefined {
    if (!chatRef) {
        return undefined;
    }
    return untrack(() => bindingContext(chatRef, chatOwnerToken(chatRef.chaId)));
}

/** Untracked by the callers. The list entry: the binding holds also while the chat is not loaded. */
function bindingContext(chatRef: ChatRef, owner: string): PluginCallContext {
    const { presetId, modelPresetId, personaId } = chatDisplayIds(chatRef);
    return {
        chatRef: { chaId: chatRef.chaId, chatId: chatRef.chatId },
        presetId,
        modelPresetId,
        personaId,
        owner,
    };
}

/**
 * The one chat an API instance acts on for its whole life, and that chat's owner lifetime
 * (`chatOwnerToken`) when the instance was created. With no hook in flight, the instance's
 * selection-dependent host functions act on this chat instead of the tab's selection, and refuse
 * once it is no longer a member under that lifetime.
 */
export interface FixedPluginTarget {
    readonly chatRef: ChatRef;
    readonly owner: string;
}

/** The fixed target for `chatRef`, under its owner lifetime as it is now. */
export function captureFixedTarget(chatRef: ChatRef): FixedPluginTarget {
    return {
        chatRef: { chaId: chatRef.chaId, chatId: chatRef.chatId },
        owner: untrack(() => chatOwnerToken(chatRef.chaId)),
    };
}

/**
 * The context of one host call a chat-bound instance makes with no hook in flight: the chat's
 * binding as it is at this call (read as `capturePluginContext` reads it, so a preset bound since
 * the last call is used), under the owner lifetime the instance was created with, so every later
 * check of the call refuses a chat replaced under the same ids. It names no `channelCall`: only a
 * hook run as a job callback has a parent. The caller checks the chat's membership first; this does
 * not.
 */
export function fixedTargetContext(target: FixedPluginTarget): PluginCallContext {
    return untrack(() => bindingContext(target.chatRef, target.owner));
}

let handoff: PluginCallContext | undefined;

/**
 * Calls a hook with `context` in the handoff slot, from which the hook's wrapper takes it at its
 * first line (before any await). The slot is restored afterwards, whatever the hook does.
 */
export function invokeHook<A extends unknown[], R>(
    hook: (...args: A) => R,
    context: PluginCallContext | undefined,
    ...args: A
): R {
    const previous = handoff;
    handoff = context;
    try {
        return hook(...args);
    } finally {
        handoff = previous;
    }
}

/** Takes the context `invokeHook` handed over (clearing the slot), or none. */
export function takeHandoff(): PluginCallContext | undefined {
    const context = handoff;
    handoff = undefined;
    return context;
}

type StackEntry = { readonly context: PluginCallContext };

const stacks = new WeakMap<object, StackEntry[]>();

/** Puts `context` on `owner`'s stack; the returned function removes exactly that entry (settle order may differ). */
export function enterContext(owner: object, context: PluginCallContext): () => void {
    const entry: StackEntry = { context };
    const stack = stacks.get(owner) ?? [];
    stack.push(entry);
    stacks.set(owner, stack);
    return () => {
        const current = stacks.get(owner);
        const index = current?.lastIndexOf(entry) ?? -1;
        if (current && index !== -1) {
            current.splice(index, 1);
        }
    };
}

/**
 * The context of `owner`'s innermost hook in flight, or none: the instance's fixed target applies
 * then (`fixedTargetContext`), else the tab's selection.
 */
export function currentContext(owner: object): PluginCallContext | undefined {
    const stack = stacks.get(owner);
    return stack?.[stack.length - 1]?.context;
}

/**
 * A writable hook can overlap a transform on this instance and become the innermost context.
 * Refuse durable writes while ANY transform is active; exact attribution needs an RPC call id.
 */
export function hasReadOnlyContext(owner: object): boolean {
    return stacks.get(owner)?.some((entry) => entry.context.purpose === "transform") ?? false;
}
