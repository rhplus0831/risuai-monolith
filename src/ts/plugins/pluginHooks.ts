import { writable } from "svelte/store";
import type { OpenAIChat } from "../process/index.svelte";

/**
 * Live tab-side hook registries. `src/ts/network/jobChannel.ts` lists hook names at job creation
 * (`registeredHooks`) and reads the current registry when a server callback runs; a job does not
 * retain the original functions. `src/ts/plugins/plugins.svelte.ts` must wait for plugin work to
 * become idle before a remote change replaces these registrations.
 *
 * `pluginHooks` is what every reader walks. A job's callbacks walk it through `jobHooks`, which
 * can serve one registering instance's entries from another registry for that job only: the job's
 * bindings (`setJobHookBindings`) name, per instance, the private sets that stand in. A wrapped
 * hook's instance is the owner `recordHookOwner` stored for it; an entry without one, and every
 * entry of a job without bindings, is walked as it stands in `pluginHooks`.
 * Wrapped script hooks also carry their loaded plugin identity and first-registration ordinals
 * for deterministic transform caching; this does not change the opaque instance ownership.
 */

/** Provider names for UI consumers; `apiV3/v3.svelte.ts` maintains one entry per registered name. */
export const customProviderStore = writable([] as string[]);

export type PluginProviderArgument = {
    prompt_chat: OpenAIChat[];
    frequency_penalty: number;
    min_p: number;
    presence_penalty: number;
    repetition_penalty: number;
    top_k: number;
    top_p: number;
    temperature: number;
    mode: string;
    max_tokens: number;
};

/**
 * `tokenizerFunc` is retained for compatibility but never called: token counting runs on the server,
 * which uses `cl100k_base` for a provider's `custom` tokenizer (`server/src/prompt/tokens.ts`).
 */
export type PluginProviderOptions = {
    tokenizer?: string;
    tokenizerFunc?: (content: string) => number[] | Promise<number[]>;
};

export type PluginProviderResult = {
    success: boolean;
    content: string | ReadableStream<string>;
    /** On a failed result, true tells request retries not to retry the request. */
    noRetry?: boolean;
};

export type EditFunction = (content: string) => string | null | undefined | Promise<string | null | undefined>;
export type ReplacerFunction = (content: OpenAIChat[], type: string) => OpenAIChat[] | Promise<OpenAIChat[]>;
export type AfterRequestReplacerFunction = (content: string, type: string) => string | Promise<string>;
type ChatOutputListenerArg = { char: any; chat: any; characterIndex: number; chatIndex: number; messageIndex: number };
/** Only the job's JSON payloads can bypass the sandbox's nested transferable scan. */
export const chatOutputArguments = new WeakSet<ChatOutputListenerArg>();
export type ChatOutputListener = (arg: ChatOutputListenerArg) => void | Promise<void>;

type PluginHookFunctions = {
    editdisplay: EditFunction;
    editoutput: EditFunction;
    editprocess: EditFunction;
    editinput: EditFunction;
    replacerbeforeRequest: ReplacerFunction;
    replacerafterRequest: AfterRequestReplacerFunction;
    chatOutput: ChatOutputListener;
};
export type PluginHookKind = keyof PluginHookFunctions;
/** The script-handler, replacer and chat-listener sets one plugin instance registers into. */
export type PluginHookSets = { [K in PluginHookKind]: Set<PluginHookFunctions[K]> };

/** Empty sets of every kind, private to whoever holds the result: no reader of `pluginHooks` sees them. */
export function createPluginHookSets(): PluginHookSets {
    return {
        editdisplay: new Set(),
        editoutput: new Set(),
        editprocess: new Set(),
        editinput: new Set(),
        replacerbeforeRequest: new Set(),
        replacerafterRequest: new Set(),
        chatOutput: new Set(),
    };
}

/** Registrations are live until removed or reloaded; context-aware callers use `apiV3/pluginContext.ts:invokeHook`. */
export const pluginHooks = {
    providers: new Map<
        string,
        (arg: PluginProviderArgument, abortSignal?: AbortSignal) => Promise<PluginProviderResult>
    >(),
    providerOptions: new Map<string, PluginProviderOptions>(),
    ...createPluginHookSets(),
};

/**
 * The instance (its context owner, `apiV3/v3.svelte.ts:makeRisuaiAPIV3`) that wrapped each hook.
 * Weak, so a removed wrapper leaves no record.
 */
const hookOwners = new WeakMap<Function, object>();

export type PluginHookOwnerMetadata = { readonly pluginName: string; readonly scriptDigest: string };
/** Metadata lives on the wrapper, so it is collected with it and never enters shared plugin data. */
export type FingerprintedHook = Function & {
    readonly transformFingerprint?: PluginHookOwnerMetadata & {
        readonly ordinals: Partial<Record<PluginHookKind, number>>;
    };
};
const ownerOrdinals = new WeakMap<object, Partial<Record<PluginHookKind, number>>>();

/**
 * Records opaque job ownership and, when supplied, the loaded script identity. A mode's ordinal
 * is assigned only on its first registration: removing and re-adding a wrapper preserves it.
 */
export function recordHookOwner(
    hook: FingerprintedHook,
    owner: object,
    metadata?: PluginHookOwnerMetadata,
    mode?: PluginHookKind,
) {
    hookOwners.set(hook, owner);
    if (metadata && !hook.transformFingerprint) {
        Object.defineProperty(hook, "transformFingerprint", { value: { ...metadata, ordinals: {} } });
    }
    const fingerprint = hook.transformFingerprint;
    if (fingerprint && mode && fingerprint.ordinals[mode] === undefined) {
        let counters = ownerOrdinals.get(owner);
        if (!counters) {
            counters = {};
            ownerOrdinals.set(owner, counters);
        }
        fingerprint.ordinals[mode] = counters[mode] ?? 0;
        counters[mode] = fingerprint.ordinals[mode] + 1;
    }
}

/** How many `pluginHooks` entries of `kind` were wrapped by `owner`; an entry with no recorded owner counts for nobody. */
export function ownedHookCount(kind: PluginHookKind, owner: object): number {
    const sets: PluginHookSets = pluginHooks;
    let count = 0;
    for (const hook of sets[kind]) {
        if (hookOwners.get(hook) === owner) count++;
    }
    return count;
}

/**
 * The sets that stand in for one instance's `pluginHooks` entries during a job. `alive` answers
 * false once those sets must not be called any more (their sandbox is gone).
 */
export type JobHookBinding = {
    hooks: PluginHookSets;
    alive: () => boolean;
};

/** Per job id: the context owner of an instance registered in `pluginHooks` to its binding. */
const jobHookBindings = new Map<string, ReadonlyMap<object, JobHookBinding>>();

/** Makes the job's `jobHooks` walks serve each listed owner's entries from its binding. Replaces earlier bindings. */
export function setJobHookBindings(jobId: string, bindings: ReadonlyMap<object, JobHookBinding>) {
    jobHookBindings.set(jobId, bindings);
}

/** Returns the job's walks to `pluginHooks` as it stands. */
export function dropJobHookBindings(jobId: string) {
    jobHookBindings.delete(jobId);
}

/**
 * The hooks of one kind a job's callback calls, in `pluginHooks` order and live: an entry removed
 * before the walk reaches it is not visited, one added during the walk is.
 *
 * Without a job id or bindings for it, this is the `pluginHooks` set itself. With them, the first
 * entry of a bound owner decides for the rest of the walk. If its binding is alive and holds
 * entries of this kind, those are walked (live as well) in place of that entry, and the owner's
 * later entries of the kind are passed over, so the plugin runs once and in one instance.
 * Otherwise the owner's `pluginHooks` entries are walked as usual, even if the binding gains
 * entries before a later one. Entries of other owners, and entries no owner is recorded for, are
 * always walked.
 *
 * Emptiness is a property of `pluginHooks[kind]`: a caller tests its `size`, not this walk.
 */
export function jobHooks<K extends PluginHookKind>(kind: K, jobId?: string): Iterable<PluginHookFunctions[K]> {
    const sets: PluginHookSets = pluginHooks;
    const registered = sets[kind];
    const bindings = jobId === undefined ? undefined : jobHookBindings.get(jobId);
    return bindings ? boundHooks(kind, registered, bindings) : registered;
}

function* boundHooks<K extends PluginHookKind>(
    kind: K,
    registered: Set<PluginHookFunctions[K]>,
    bindings: ReadonlyMap<object, JobHookBinding>,
): Generator<PluginHookFunctions[K], void, undefined> {
    // Per bound owner met so far: whether its binding's entries were walked in its place.
    const replaced = new Map<object, boolean>();
    for (const hook of registered) {
        const owner = hookOwners.get(hook);
        const binding = owner && bindings.get(owner);
        if (!binding) {
            yield hook;
            continue;
        }
        let stoodIn = replaced.get(owner);
        if (stoodIn === undefined) {
            const standIns = binding.hooks[kind];
            stoodIn = binding.alive() && standIns.size > 0;
            replaced.set(owner, stoodIn);
            if (stoodIn) {
                yield* standIns;
            }
        }
        if (!stoodIn) {
            yield hook;
        }
    }
}

/** Clears provider callbacks, options, and UI names together; `apiV3/v3.svelte.ts` resets model metadata separately. */
export function clearPluginProviders() {
    pluginHooks.providers.clear();
    pluginHooks.providerOptions.clear();
    customProviderStore.set([]);
}

/**
 * Resets provider, script-handler, and chat-output registries before unload starts. Replacers rely
 * on per-plugin unload cleanup. `apiV3/v3.svelte.ts:loadV3Plugins` clears providers and model metadata
 * again after termination as a backstop; each unloading instance refuses new registrations.
 */
export function clearPluginHooks() {
    clearPluginProviders();
    pluginHooks.editdisplay.clear();
    pluginHooks.editoutput.clear();
    pluginHooks.editprocess.clear();
    pluginHooks.editinput.clear();
    pluginHooks.chatOutput.clear();
}
