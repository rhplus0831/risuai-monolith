import { Sha256 } from "@aws-crypto/sha256-js";
import isEqual from "lodash/isEqual";
import { debugLog } from "../../diagnostics/debugLog";
import { textHash } from "../../../../shared/textHash.ts";
import { chatMemoryAlgorithm, chatMemoryMode } from "../../../../shared/chatMemory.ts";
import { selectedCharacter, characterList } from "../../storage/characterStore.svelte";
import { isArchivedGroup } from "../../storage/archivedGroup";
import { settings } from "../../storage/settingsViews.svelte";
import {
    allowedDbKeys,
    handlePluginInstallViaPlugin,
    loadPlugins,
    reloadPluginsWhenIdle,
    type RisuPlugin,
} from "../plugins.svelte";
import {
    clearPluginProviders,
    createPluginHookSets,
    customProviderStore,
    dropJobHookBindings,
    ownedHookCount,
    pluginHooks,
    recordHookOwner,
    setJobHookBindings,
    type ChatOutputListener,
    type EditFunction,
    type JobHookBinding,
    type PluginHookKind,
    type PluginHookSets,
    type PluginProviderArgument,
    type PluginProviderOptions,
    type PluginProviderResult,
    type ReplacerFunction,
} from "../pluginHooks";
import { provideJobChatInstances, type JobChatInstances } from "../jobChatInstances";
import { hostCallSignal, SandboxHost, type GuestStartup } from "./factory";
import { databaseAccessRecorderScript } from "./developMode";
import {
    PLUGIN_DATABASE_READ,
    PLUGIN_READ_TOKEN,
    PLUGIN_STORAGE_REVISION,
    RPC_DATABASE_INPUT,
    databaseReadOf,
    databaseValuePrint,
    isMergedDatabaseList,
    mergeDatabaseList,
    rememberDatabaseRead,
    takeDatabaseValue,
    openPluginReads,
    revokePluginReads,
    rememberPluginRead,
    capturePluginRead,
    pluginReadAvailable,
    consumePluginRead,
    stripPluginReadTokens,
    type CapturedPluginRead,
    type PluginDatabaseRead,
    type PluginWriteOptions,
    type PluginWriteResult,
} from "./pluginReadBaselines";
import * as pluginAlerts from "src/ts/alert";
import {
    cachedDetachedChat,
    cachedDetachedChatsForRead,
    detachedChatReadHitCurrent,
    type DetachedChatReadHit,
    detachedChatCacheGeneration,
    detachedChatCacheHitCurrent,
    forgetDetachedChat,
    rememberDetachedChat,
    touchDetachedChatCache,
    type DetachedChatCacheHit,
} from "./detachedChatCache";
import {
    addPreparedCharacters,
    checkCharacterInput,
    prepareNewCharacter,
    removeCharacters,
    reconcileCharacterFields,
    replaceCharacterFields,
} from "src/ts/storage/characterStore.svelte";
import {
    checkPluginInput,
    setCharacterOrder,
    setEnabledModules,
    setModules,
    setPersonas,
    setPluginArgument,
    settingsWriteScope,
    updateSettings,
    upsertPlugin,
} from "src/ts/storage/collectionStore.svelte";
import {
    MutationTargetGoneError,
    MutationValidationError,
    requireArray,
    requireJsonData,
} from "src/ts/storage/mutationValidation";
import {
    pluginAllowsLegacyUnsafeWrites,
    pluginArgumentValue,
    pluginInstanceLocalKeys,
    preservePluginArguments,
} from "../../../../shared/plugins.ts";
import {
    clearOwnedPluginStorage,
    getOwnedPluginStorageValue,
    readOwnedPluginStorageItem,
    type PluginStorageExpectation,
    hasOwnedPluginStorageItem,
    mergeOwnPluginStorageEntries,
    OWNED_PLUGIN_STORAGE_KEY,
    ownedPluginStorageKeyAt,
    ownedPluginStorageKeyCount,
    ownedPluginStorageKeys,
    ownPluginStorageEntries,
    removeOwnedPluginStorageItem,
    replacePluginCustomStorage,
    setPluginCustomValue,
    setOwnedPluginStorageItem,
} from "src/ts/storage/pluginStorageStore.svelte";
import { waitForResourceFlush } from "src/ts/storage/resourceFlushWait";
import { liveFeedCurrent } from "src/ts/network/eventFeed";
import {
    assertSaveAdmission,
    flushResources,
    onPluginStorageDiscarded,
    onRemoteRecordApplied,
} from "src/ts/storage/resourceSync.svelte";
import { selection, selectPersona } from "src/ts/storage/selection.svelte";
import { batchRecordWrites, pluginStorageRevision } from "src/ts/storage/records.svelte";
import {
    isForwardedPresetRoot,
    missingPresetTarget,
    readPresetFieldOf,
    readSettingsRoot,
    tabPersonaRecord,
    type PresetScope,
} from "src/ts/storage/settingsViews.svelte";
import {
    archivedGroupIds,
    buildDatabaseSubset,
    pluginCharacterList,
    pluginCharacterOrder,
} from "src/ts/storage/snapshots.svelte";
import {
    captureFixedTarget,
    currentContext,
    enterContext,
    fixedTargetContext,
    hasReadOnlyContext,
    PluginTargetGoneError,
    takeHandoff,
    type FixedPluginTarget,
    type PluginCallContext,
} from "./pluginContext";
import {
    aliasedChatBaseline,
    appendMessage,
    applyChatResult,
    captureChatBaseline,
    chatHasUnackedWork,
    chatHydrationHold,
    activeChatList,
    activeChatCount,
    isActiveChat,
    installChatTrashState,
    chatMemberPage,
    chatMembershipVersion,
    chatOwnerToken,
    chatProjectionState,
    currentChatRef,
    ensureChatLoaded,
    chatWindow,
    chatEntry,
    findChat,
    heldChatRevision,
    installChatProjection,
    isChatBehind,
    isCharacterGenerating,
    chatsLoaded,
    loadChats,
    onChatRemoved,
    pinChat,
    pinChats,
    reconcileCharacterChats,
    selectChat,
    selectedChatIndex,
    withChatsCopy,
    type ChatRef,
} from "src/ts/storage/chatStore.svelte";
import { readChatRefsDetached, type DetachedChatRead } from "src/ts/storage/chatEdits";
import { getResourceEpoch } from "src/ts/storage/resourceClient";
import { readWithDeadline } from "src/ts/storage/readDeadline";
import { SafeLocalPluginStorage, SafeLocalStorage, tagWhitelist } from "../pluginSafeClass";
import DOMPurify from "dompurify";
import {
    additionalChatMenu,
    additionalFloatingActionButtons,
    additionalHamburgerMenu,
    additionalSettingsMenu,
    bodyIntercepterStore,
    chatPanelStore,
    ReloadGUIPointer,
    type MenuDef,
} from "src/ts/stores.svelte";
import { v4 } from "uuid";
import { sleep } from "src/ts/util";
import { safeBootClosedAtQuestion } from "src/ts/safeBoot";
import {
    alertConfirm,
    alertConfirmWithChecklist,
    alertError,
    alertNormal,
    openAlertDialog,
    terminalNoticeShown,
} from "../../alert";
import { language } from "src/lang";
import { checkCharOrder, fetchNative, getFetchLogs, globalFetch, readImage, saveAsset } from "src/ts/globalApi.svelte";
import { changeColorScheme, updateColorScheme, updateTextThemeAndCSS, type ColorScheme } from "src/ts/gui/colorscheme";
import { applyDisplaySettings } from "src/ts/gui/displayApply";
import { SECTION_FIELDS } from "../../../../shared/sections.ts";
import { get } from "svelte/store";
import { registerMCPModule, registeredCustomPluginMCPs, unregisterMCPModule } from "src/ts/process/mcp/pluginmcp";
import { createInlayFromData, getInlayAsset } from "src/ts/process/files/inlays";
import { getLLMCache, searchLLMCache } from "src/ts/translator/translator";
import {
    allowPluginPrivateNetwork,
    getLastGrantTime,
    getPermissionResetCount,
    hasPermissionGrant,
    hasPermissionRefusal,
    hasStandingGrant,
    listPermissionKeys,
    onPermissionAnswersAdded,
    onPermissionGrantsRemoved,
    onPluginPrivateNetworkChange,
    recordPermissionGrants,
    recordPermissionRefusal,
    revokePermissionGrants,
    setStandingPermissionGrants,
    StalePermissionListError,
} from "./permissionStore";
import { isRestrictedNetworkUrl } from "../../../../shared/localNetwork.ts";
import { classifyCssImport } from "../../../../shared/cssImportPolicy.ts";
import { hasher, risuChatParser, risuChatParserScoped, type CbsConditions } from "src/ts/parser/parser.svelte";
import { closeRemoteMedia } from "src/ts/parser/remoteMedia";
import { canNameFileServer, MAX_FILE_SERVERS } from "./pluginFramePolicy";
import { guardedChanges, styleServers, styleSettings, type GuardedChange } from "./pluginGuardedWrites";
import { customV3ProviderMetaStore } from "./providerMeta";
import { registerV3Runtime } from "./runtime";
import {
    cleanPluginPermissionGrants,
    permissionTimeKeys,
    pluginInQuestion,
    pluginPermissions,
    textInQuestion,
} from "./permissionIdentity";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer, type LLMModel } from "src/ts/model/types";
import { sendChat as processSendChat } from "src/ts/process/index.svelte";
import { isChatBusy } from "src/ts/process/chatStatus.svelte";
import { loadOverrideOwner, overrideOwnerUnloaded, refuseOrphanedOverrides } from "src/ts/process/loreOverrides";
import { checkServerJobBinding } from "src/ts/process/serverCommands";
import { localSendRefusal } from "../devicePlugins";
import { readStructuredMemoryProjection, readStructuredMemoryRevisions } from "src/ts/process/structuredMemory.svelte";
import { anyLocalSend } from "src/ts/process/localSends";
import {
    channelCallbacksRunning,
    generationPluginWorkActive,
    holdGenerationPluginWork,
    onGenerationPluginWork,
} from "src/ts/network/generationJobs";
import { captureTransform, serverProcessScript } from "src/ts/parser/transformClient";
import { getModelInfoForMode } from "src/ts/model/modellist";
import type { ModelModeExtended } from "src/ts/process/request/shared";
import type { RegexScriptMode as ScriptMode } from "../../../../shared/scripts/regex.ts";
import { supaMemoryOnCount } from "../../../../shared/characters.ts";
import { isFileAddress, type OpenAIChat } from "../../../../shared/openai.ts";
import { plainClone } from "../../../../shared/presets.ts";
import { isPlainObject } from "../../../../shared/valueKinds.ts";
import { mergeOwnerLore } from "../../../../shared/lore/overrides.ts";
import {
    isSealedHypaV3Data,
    MEMORY_PROJECTIONS_PER_READ,
    MEMORY_RECHECK_WINDOW_MS,
    MEMORY_REFRESH_DEADLINE_MS,
    MEMORY_REVISION_CHATS_MAX,
    STRUCTURED_MEMORY_ALGORITHM,
} from "../../../../shared/structuredMemory.ts";
import type { Chat } from "../../../../shared/database.ts";
import { compareRevision } from "../../../../shared/resources.ts";
import { isModelDescriptor } from "../../../../shared/llm/validate.ts";
import { requestChatDataMain, withRequestChat } from "src/ts/process/request/request";
import { HypaProcesser } from "src/ts/process/memory/hypamemory";
import { getModuleLorebooks } from "src/ts/process/modules";
import {
    registerTTSPreprocessor,
    unregisterTTSPreprocessor,
    registerTTSPostprocessor,
    unregisterTTSPostprocessor,
    type BeforeTTSContext,
    type BeforeTTSResult,
    type AfterTTSContext,
    type AfterTTSResult,
    type TTSHookFn,
} from "src/ts/process/ttsHooks";

/**
 * Host implementation of the guest's `risuai` global, declared by `src/ts/plugins/apiV3/risuai.d.ts`.
 * `src/ts/plugins/apiV3/factory.ts` turns every guest call into async RPC: expose flat functions,
 * describe nested aliases in `_getAliases`, and constants in `_getPropertiesForInitialization`.
 * Values must be serializable data, remote instances marked `__classType = 'REMOTE_REQUIRED'`, or
 * callback parameters; nested classes and callbacks inside arrays/objects are unsupported.
 *
 * Each loaded plugin instance owns its hook context stack, keyed by its `contextOwner`
 * (`src/ts/plugins/apiV3/pluginContext.ts`).
 * Selection-dependent APIs capture `targetContext` synchronously before awaiting, after any
 * synchronous write refusal: the hook's `currentContext`, else a chat instance's fixed target;
 * hook calls keep their captured targets; calls without either use the current selection/settings
 * views. Missing required targets are refused, never redirected.
 * Host APIs that mutate shared application data check every active context before awaiting and
 * refuse without throwing while a transform context is active. Plugin storage and the plugin's own
 * arguments stay writable. New UI and hooks need `addPluginUnloadCallback` cleanup, and external
 * HTML/URLs need sanitization.
 *
 * An API object is made for a role (`PluginInstanceRole`). A plugin's main instance is the one above.
 * A chat instance (`startChatInstance`) runs the same script for one chat: without a hook in flight
 * its selection-dependent APIs act on that chat, it has no UI and asks the user nothing, and only
 * its script handlers, replacers and chat listeners are registered, in sets of its own. A new
 * selection-dependent API reads `targetContext`, a new permission check goes through the API's own
 * `permission`, and a new registration or dialog needs its chat-role branch.
 */

const pluginChannels = new Map<string, Map<string, Function>>();
type TrackedEventListener = {
    eventTarget: EventTarget;
    type: string;
    listener: EventListenerOrEventListenerObject;
    options: AddEventListenerOptions;
};
// Weaken the whole registration: retaining its listener would also retain the guest callback
// and, for once listeners, the wrapper. Live targets keep records through pluginEventIds below.
const pluginEventListeners: WeakRef<TrackedEventListener>[] = [];
// Re-querying the same target must retain the IDs returned by earlier wrappers.
const pluginEventIds = new WeakMap<EventTarget, Map<string, TrackedEventListener>>();

// Key events reach a plugin after a random delay. A listener's waiting deliveries are kept under its
// id, which outlives the tracked registration: a `once` listener is forgotten before its delivery waits.
const pendingKeyDeliveries = new Map<string, Set<ReturnType<typeof setTimeout>>>();
// Raised while `loadV3Plugins` unloads the instances and until it has removed their DOM listeners.
// The listeners stay attached for the unload wait, and no key listener schedules a delivery meanwhile,
// whenever it was added.
let pluginUnloadsRunning = 0;

function cancelKeyDeliveries(id: string) {
    for (const timer of pendingKeyDeliveries.get(id) ?? []) clearTimeout(timer);
    pendingKeyDeliveries.delete(id);
}

function cancelAllKeyDeliveries() {
    for (const id of [...pendingKeyDeliveries.keys()]) cancelKeyDeliveries(id);
}

/**
 * Calls a guest callback whose result the host does not use. A synchronous throw reaches the caller;
 * a rejection (the callback failed in the guest) is logged here, as nothing else would handle it.
 * Termination rejects the callbacks still pending with this exact message, which is expected.
 */
function callGuestCallback(callback: Function, ...args: unknown[]) {
    const result = callback(...args);
    if (!(result instanceof Promise)) return;
    result.catch((error) => {
        if (error instanceof Error && error.message === "The plugin was unloaded") return;
        console.error("[Plugin] A guest callback failed:", error);
    });
}

function prunePluginEventListeners(removed?: TrackedEventListener) {
    for (let i = pluginEventListeners.length - 1; i >= 0; i--) {
        const tracked = pluginEventListeners[i].deref();
        if (!tracked || tracked === removed) pluginEventListeners.splice(i, 1);
    }
}

/**
 * `data-plugin-secret` marks fields where a password or credential can be typed as visible text.
 * Check the real event target and its closest marked container before scheduling key delivery;
 * password inputs are secret according to their type at the time of the event.
 */
function isSecretKeyEvent(event: Event): boolean {
    const target = event.target;
    return (
        target instanceof Element &&
        (target.matches('input[type="password"]') || target.closest("[data-plugin-secret]") !== null)
    );
}

class SafeElement {
    #element: HTMLElement;
    #eventTarget: EventTarget;
    __classType = "REMOTE_REQUIRED" as const;

    constructor(element: HTMLElement, eventTarget: EventTarget = element) {
        this.#element = element;
        this.#eventTarget = eventTarget;
        this.#eventIdMap = pluginEventIds.get(eventTarget) ?? new Map();
        pluginEventIds.set(eventTarget, this.#eventIdMap);
    }

    public appendChild(child: SafeElement) {
        this.#element.appendChild(child.#element);
    }

    public removeChild(child: SafeElement) {
        this.#element.removeChild(child.#element);
    }

    public replaceChild(newChild: SafeElement, oldChild: SafeElement) {
        this.#element.replaceChild(newChild.#element, oldChild.#element);
    }

    public replaceWith(newElement: SafeElement) {
        this.#element.replaceWith(newElement.#element);
    }

    public cloneNode(deep: boolean = false): SafeElement {
        const cloned = this.#element.cloneNode(deep);
        return new SafeElement(cloned as HTMLElement);
    }

    public prepend(child: SafeElement) {
        this.#element.prepend(child.#element);
    }

    public remove() {
        this.#element.remove();
    }

    public innerText(): string {
        return this.#element.innerText;
    }

    public textContent(): string | null {
        return this.#element.textContent;
    }

    public setTextContent(value: string) {
        this.#element.textContent = value;
    }

    public setInnerText(value: string) {
        this.#element.innerText = value;
    }

    public setAttribute(name: string, value: string) {
        if (!name.startsWith("x-")) {
            throw new Error(
                "Can only set attributes starting with 'x-' for security reasons. for other attributes, use dedicated methods.",
            );
        }
        this.#element.setAttribute(name, value);
    }
    public getAttribute(name: string): string | null {
        if (!name.startsWith("x-")) {
            throw new Error(
                "Can only get attributes starting with 'x-' for security reasons. for other attributes, use dedicated methods.",
            );
        }
        return this.#element.getAttribute(name);
    }
    public setStyle(property: string, value: string) {
        (this.#element.style as any)[property] = value;
    }
    public getStyle(property: string): string {
        return (this.#element.style as any)[property];
    }
    public getStyleAttribute(): string {
        return this.#element.getAttribute("style") || "";
    }
    public setStyleAttribute(value: string) {
        this.#element.setAttribute("style", value);
    }
    public addClass(className: string) {
        //
        this.#element.classList.add(className);
    }
    public removeClass(className: string) {
        //
        this.#element.classList.remove(className);
    }
    public setClassName(className: string) {
        this.#element.className = className;
    }
    public getClassName() {
        return this.#element.className;
    }
    public hasClass(className: string): boolean {
        //We don't need to check the className here since we're just checking
        return this.#element.classList.contains(className);
    }
    public focus() {
        this.#element.focus();
    }
    public getChildren(): SafeClassArray<SafeElement> {
        const children: SafeElement[] = [];
        this.#element.childNodes.forEach((node) => {
            if (node instanceof HTMLElement) {
                children.push(new SafeElement(node));
            }
        });
        return new SafeClassArray<SafeElement>(children);
    }
    public getParent(): SafeElement | null {
        if (this.#element.parentElement) {
            return new SafeElement(this.#element.parentElement);
        }
        return null;
    }
    public getInnerHTML(): string {
        return this.#element.innerHTML;
    }
    public getOuterHTML(): string {
        return this.#element.outerHTML;
    }
    public clientHeight(): number {
        return this.#element.clientHeight;
    }
    public clientWidth(): number {
        return this.#element.clientWidth;
    }
    public clientTop(): number {
        return this.#element.clientTop;
    }
    public clientLeft(): number {
        return this.#element.clientLeft;
    }
    public nodeName(): string {
        return this.#element.nodeName;
    }
    public nodeType(): number {
        return this.#element.nodeType;
    }
    public querySelectorAll(selector: string): SafeClassArray<SafeElement> {
        const nodeList = this.#element.querySelectorAll(selector);
        const elements: SafeElement[] = [];
        nodeList.forEach((node) => {
            if (node instanceof HTMLElement) {
                elements.push(new SafeElement(node));
            }
        });
        return new SafeClassArray<SafeElement>(elements);
    }
    public querySelector(selector: string): SafeElement | null {
        const element = this.#element.querySelector(selector);
        if (element instanceof HTMLElement) {
            return new SafeElement(element);
        }
        return null;
    }
    public getElementById(id: string): SafeElement | null {
        const element = this.querySelector("#" + id);
        return element;
    }
    public getElementsByClassName(className: string): SafeClassArray<SafeElement> {
        return this.querySelectorAll("." + className);
    }
    public getClientRects(): DOMRect[] {
        // Only the individual DOMRects can be cloned across postMessage.
        return Array.from(this.#element.getClientRects());
    }
    public getBoundingClientRect(): DOMRect {
        return this.#element.getBoundingClientRect();
    }
    public setInnerHTML(value: string) {
        const san = DOMPurify.sanitize(value);
        this.#element.innerHTML = san;
    }
    public setOuterHTML(value: string) {
        const san = DOMPurify.sanitize(value);
        this.#element.outerHTML = san;
    }
    public scrollIntoView(options?: boolean | ScrollIntoViewOptions) {
        this.#element.scrollIntoView(options);
    }
    #eventIdMap: Map<string, TrackedEventListener>;

    public async addEventListener(
        type: string,
        listener: (event: any) => void,
        options?: boolean | AddEventListenerOptions,
    ): Promise<string> {
        const realOptions = typeof options === "boolean" ? { capture: options } : options || {};

        //allowed with unlimited
        const allowedDocumentEventListeners = [
            "click",
            "dblclick",
            "contextmenu",
            "mousedown",
            "mouseup",
            "mousemove",
            "mouseover",
            "mouseleave",
            "pointercancel",
            "pointerdown",
            "pointerenter",
            "pointerleave",
            "pointermove",
            "pointerout",
            "pointerover",
            "pointerup",
            "scroll",
            "scrollend",
        ];

        //allowed, but it has fingerprinting issues,
        //so it will be delayed random ms.
        const allowedDelayedEventListeners = ["keydown", "keyup", "keypress"];

        const id = v4();

        const trimEvent = (event: MouseEvent | KeyboardEvent | Event) => {
            if (event instanceof MouseEvent) {
                return {
                    type: event.type,
                    clientX: event.clientX,
                    clientY: event.clientY,
                    button: event.button,
                    buttons: event.buttons,
                    altKey: event.altKey,
                    ctrlKey: event.ctrlKey,
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                };
            } else if (event instanceof KeyboardEvent) {
                return {
                    type: event.type,
                    key: event.key,
                    code: event.code,
                    repeat: event.repeat,
                    altKey: event.altKey,
                    ctrlKey: event.ctrlKey,
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                };
            } else {
                return {
                    type: event.type,
                };
            }
        };

        let modifiedListener: EventListener;
        if (allowedDocumentEventListeners.includes(type)) {
            modifiedListener = (event: any) => {
                callGuestCallback(listener, trimEvent(event));
            };
        } else if (allowedDelayedEventListeners.includes(type)) {
            modifiedListener = (event: any) => {
                // No key typed while the terminal notice is up reaches a plugin: the notice stops
                // only bubbling, and capture listeners on the document or the notice's ancestors run first.
                if (pluginUnloadsRunning > 0 || terminalNoticeShown() || isSecretKeyEvent(event)) {
                    return;
                }
                let delay = 0;
                try {
                    delay = (crypto.getRandomValues(new Uint32Array(1))[0] / 100) % 100; //0-99 ms
                } catch (error) {}
                const waiting = pendingKeyDeliveries.get(id) ?? new Set<ReturnType<typeof setTimeout>>();
                pendingKeyDeliveries.set(id, waiting);
                const timer = setTimeout(() => {
                    waiting.delete(timer);
                    if (waiting.size === 0) pendingKeyDeliveries.delete(id);
                    // The notice may have come up while the key waited.
                    if (terminalNoticeShown()) return;
                    callGuestCallback(listener, trimEvent(event));
                }, delay);
                waiting.add(timer);
            };
        } else {
            throw new Error(`Event listener of type '${type}' is not allowed for security reasons.`);
        }

        const tracked: TrackedEventListener = {
            eventTarget: this.#eventTarget,
            type,
            listener: realOptions.once
                ? (event) => {
                      this.#forgetEventListener(id);
                      modifiedListener(event);
                  }
                : modifiedListener,
            options: realOptions,
        };
        this.#eventIdMap.set(id, tracked);
        prunePluginEventListeners();
        pluginEventListeners.push(new WeakRef(tracked));
        tracked.eventTarget.addEventListener(tracked.type, tracked.listener, tracked.options);
        return id;
    }

    /** Also cancels the listener's key events that still wait, even for a `once` listener already forgotten. */
    public removeEventListener(type: string, id: string, options?: boolean | EventListenerOptions) {
        cancelKeyDeliveries(id);
        this.#forgetEventListener(id);
    }

    #forgetEventListener(id: string) {
        // Replay the stored registration instead of the caller's type and options:
        // DOM removal silently does nothing when type/capture differ from the registration.
        const tracked = this.#eventIdMap.get(id);
        if (tracked) {
            tracked.eventTarget.removeEventListener(tracked.type, tracked.listener, tracked.options);
            prunePluginEventListeners(tracked);
            this.#eventIdMap.delete(id);
        }
    }

    public matches(selector: string): boolean {
        return this.#element.matches(selector);
    }
}

class SafeDocument extends SafeElement {
    __classType = "REMOTE_REQUIRED" as const;
    constructor(document: Document) {
        super(document.documentElement, document);
    }
    createElement(tagName: string): SafeElement {
        if (!tagWhitelist.includes(tagName.toLowerCase())) {
            console.warn(`Creation of <${tagName}> elements is restricted. Creating a <div> instead.`);
            tagName = "div";
        }
        if (tagName.toLowerCase() === "a") {
            console.warn(
                `<a> can be created but href attribute cannot be set directly for security reasons. Use .createAnchorElement(href: string) to create safe anchor elements.`,
            );
        }
        const element = document.createElement(tagName);
        return new SafeElement(element);
    }
    createAnchorElement(href: string): SafeElement {
        const anchor = document.createElement("a");
        try {
            const url = new URL(href);
            if (url.protocol !== "http:" && url.protocol !== "https:") {
                throw new Error("Invalid protocol");
            }
            anchor.setAttribute("href", url.toString());
        } catch (error) {
            console.warn(`Invalid URL provided for anchor element: ${href}. Setting href to '#' instead.`);
            anchor.setAttribute("href", "#");
        }
        return new SafeElement(anchor);
    }
}

type SafeMutationRecordObject = {
    type: string;
    target: SafeElement;
    addedNodes: SafeElement[];
    removedNodes: SafeElement[];
};

class SafeClassArray<T> {
    #items: T[];
    __classType = "REMOTE_REQUIRED" as const;
    constructor(items: T[] = []) {
        this.#items = items;
    }
    at(index: number): T {
        return this.#items.at(index);
    }
    length(): number {
        return this.#items.length;
    }
    push(item: T) {
        this.#items.push(item);
    }
}

class SafeMutationRecord {
    __classType = "REMOTE_REQUIRED" as const;
    #type: string;
    #target: SafeElement;
    #addedNodes: SafeClassArray<SafeElement>;
    #removedNodes: SafeClassArray<SafeElement>;
    constructor(type: string, target: SafeElement, addedNodes: SafeElement[], removedNodes: SafeElement[]) {
        this.#type = type;
        this.#target = target;
        this.#addedNodes = new SafeClassArray<SafeElement>(addedNodes);
        this.#removedNodes = new SafeClassArray<SafeElement>(removedNodes);
    }
    getType(): string {
        return this.#type;
    }
    getTarget(): SafeElement {
        return this.#target;
    }
    getAddedNodes(): SafeClassArray<SafeElement> {
        return this.#addedNodes;
    }
    getRemovedNodes(): SafeClassArray<SafeElement> {
        return this.#removedNodes;
    }
}

type SafeMutationCallback = (mutations: SafeClassArray<SafeMutationRecord>) => void;

class SafeMutationObserver {
    #observer: MutationObserver;
    __classType = "REMOTE_REQUIRED" as const;
    #instance: PluginInstanceRecord;
    #canObserve: () => boolean;
    #untrack?: () => void;

    constructor(callback: SafeMutationCallback, instance: PluginInstanceRecord, canObserve: () => boolean) {
        this.#instance = instance;
        this.#canObserve = canObserve;
        this.#observer = new MutationObserver((mutations) => {
            const safeMutations = mutations.flatMap<SafeMutationRecordObject>((mutation) => {
                // Text mutations belong to their containing element; raw nodes cannot cross the sandbox.
                const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
                if (!target) return [];
                const elementMapHelper = (nodeList: NodeList): SafeElement[] => {
                    const elements: SafeElement[] = [];
                    nodeList.forEach((node) => {
                        if (node instanceof HTMLElement) {
                            elements.push(new SafeElement(node));
                        }
                    });
                    return elements;
                };

                return [
                    {
                        type: mutation.type,
                        target: new SafeElement(target as HTMLElement),
                        addedNodes: elementMapHelper(mutation.addedNodes),
                        removedNodes: elementMapHelper(mutation.removedNodes),
                    },
                ];
            });

            const safeClassed = new SafeClassArray<SafeMutationRecord>([]);
            for (const record of safeMutations) {
                safeClassed.push(
                    new SafeMutationRecord(record.type, record.target, record.addedNodes, record.removedNodes),
                );
            }
            callback(safeClassed);
        });
    }

    observe(element: SafeElement, options: MutationObserverInit) {
        if (!this.#canObserve()) return;
        const identifier = v4();
        element.setAttribute("x-identifier", identifier);
        const rawElement = document.querySelector(`[x-identifier="${identifier}"]`) as HTMLElement;
        if (rawElement) {
            this.#observer.observe(rawElement, options);
            this.#untrack ??= addPluginUnloadCallback(this.#instance, () => this.disconnect());
            element.setAttribute("x-identifier", "");
        }
    }

    disconnect() {
        this.#observer.disconnect();
        this.#untrack?.();
        this.#untrack = undefined;
    }
}

class EmbeddingIndex {
    #processer: HypaProcesser;
    #checkPermission: () => Promise<boolean>;
    #isUnloading: () => boolean;
    // HypaProcesser.addText pushes cached vectors before embedding missing texts and can leave
    // partial additions behind on failure. Reserve texts upfront so concurrent calls and retries
    // do not index the same text twice.
    #indexedTexts = new Set<string>();
    __classType = "REMOTE_REQUIRED" as const;

    constructor(processer: HypaProcesser, checkPermission: () => Promise<boolean>, isUnloading: () => boolean) {
        this.#processer = processer;
        this.#checkPermission = checkPermission;
        this.#isUnloading = isUnloading;
    }

    public async addText(texts: string[]): Promise<void> {
        const callSignal = hostCallSignal();
        if (this.#isUnloading() || callSignal?.aborted) return;
        if (!(await this.#checkPermission()) || this.#isUnloading() || callSignal?.aborted) {
            return;
        }
        if (!Array.isArray(texts) || !texts.every((text) => typeof text === "string")) {
            throw new Error("texts must be an array of strings");
        }
        const newTexts = [...new Set(texts)].filter((text) => !this.#indexedTexts.has(text));
        if (newTexts.length === 0) {
            return;
        }
        for (const text of newTexts) {
            this.#indexedTexts.add(text);
        }
        try {
            await this.#processer.addText(newTexts);
        } catch (error) {
            const indexed = new Set(this.#processer.vectors.map((vector) => vector.content));
            for (const text of newTexts) {
                if (!indexed.has(text)) {
                    this.#indexedTexts.delete(text);
                }
            }
            throw error;
        }
    }

    public async similaritySearchScored(query: string): Promise<[string, number][]> {
        const callSignal = hostCallSignal();
        if (this.#isUnloading() || callSignal?.aborted) return [];
        if (!(await this.#checkPermission()) || this.#isUnloading() || callSignal?.aborted) {
            return [];
        }
        if (typeof query !== "string") {
            throw new Error("query must be a string");
        }
        return await this.#processer.similaritySearchScored(query);
    }
}

/** Combines abort signals, using AbortSignal.any when available (missing before Safari 17.4). */
const combineAbortSignals = (signals: AbortSignal[]): { signal: AbortSignal; dispose: () => void } => {
    if (typeof AbortSignal.any === "function") {
        return { signal: AbortSignal.any(signals), dispose: () => {} };
    }
    const controller = new AbortController();
    const listeners: Array<[AbortSignal, () => void]> = [];
    const dispose = () => {
        for (const [target, listener] of listeners) {
            target.removeEventListener("abort", listener);
        }
        listeners.length = 0;
    };
    for (const source of signals) {
        if (source.aborted) {
            controller.abort(source.reason);
            return { signal: controller.signal, dispose: () => {} };
        }
        const onAbort = () => {
            controller.abort(source.reason);
            dispose();
        };
        listeners.push([source, onAbort]);
        source.addEventListener("abort", onAbort, { once: true });
    }
    return { signal: controller.signal, dispose };
};

/**
 * Host-side state of one API instance, made before its API (`makeRisuaiAPIV3`) and kept beside its
 * sandbox host. It never goes on the API object: the sandbox exposes every function of that object
 * to the guest.
 */
export type PluginInstanceRecord = {
    /** Keys the instance's hook context stack (`pluginContext.ts`) and is the owner recorded for each hook it wraps. */
    readonly contextOwner: object;
    /** Where the instance's script handlers, replacers and chat listeners are registered and removed. */
    readonly hooks: PluginHookSets;
    /** Cleanup of what this instance registered, in registration order; the first entry fences later registrations. */
    readonly unloadCallbacks: Function[];
    /** Hooks of this instance the app waits for now, and its provider functions, which may wait for an answer. */
    runningHooks: number;
    runningProviders: number;
};

/** A record for an instance that registers into `hooks`: `pluginHooks`, which every hook reader walks, unless given. */
export function createPluginInstanceRecord(hooks: PluginHookSets = pluginHooks): PluginInstanceRecord {
    return { contextOwner: {}, hooks, unloadCallbacks: [], runningHooks: 0, runningProviders: 0 };
}

const addPluginUnloadCallback = (instance: PluginInstanceRecord, callback: Function) => {
    instance.unloadCallbacks.push(callback);
    return () => {
        const index = instance.unloadCallbacks.indexOf(callback);
        if (index !== -1) instance.unloadCallbacks.splice(index, 1);
    };
};

/**
 * Takes the instance's unload callbacks and calls each one, in registration order, before
 * returning: the first sets the registration fence, so nothing may yield ahead of it. Returns the
 * promises the callbacks returned. A callback that throws cannot skip later cleanup.
 */
const callInstanceUnloadCallbacks = (instance: PluginInstanceRecord): Promise<void>[] => {
    const callbacks = instance.unloadCallbacks.splice(0);
    const promises: Promise<void>[] = [];
    for (const callback of callbacks) {
        try {
            const result = callback();
            if (result instanceof Promise) promises.push(result);
        } catch (error) {
            console.error("[Plugin] Error running an unload callback:", error);
        }
    }
    return promises;
};

/**
 * Runs one instance's cleanup and leaves every other instance's registered, including another
 * instance of the same plugin name. The callbacks are called synchronously, as
 * `callInstanceUnloadCallbacks` describes; the returned promise waits for the asynchronous ones for
 * up to one second. The caller terminates the sandbox afterwards, which rejects the callbacks
 * still pending.
 */
export function runInstanceUnloadCallbacks(instance: PluginInstanceRecord): Promise<unknown> {
    const promises = callInstanceUnloadCallbacks(instance);
    return Promise.any([
        Promise.all(promises),
        sleep(1000), //timeout after 1 second
    ]);
}

/**
 * Removes the entry stored at `index` now, and leaves a later registration under the same id in place.
 * The entry is read back from the store because Svelte wraps inserted entries.
 */
const makeMenuUnloadCallback = (index: number, menuStore: MenuDef[]) => {
    const registered = menuStore[index];
    return () => {
        const current = menuStore.findIndex((item) => item === registered);
        if (current !== -1) {
            menuStore.splice(current, 1);
        }
    };
};

/** Whether sanitized HTML carries a style element (HTML or SVG): inserted into the main document, its rules are app-wide. */
const hasStyleElement = (html: string): boolean => {
    const template = document.createElement("template");
    template.innerHTML = html;
    return template.content.querySelector("style") !== null;
};

/**
 * The count of calls per panel id, over every plugin (ids are one namespace): a `setChatPanel` that
 * waited for consent applies only while its call is still the latest, and a removal counts as a call.
 */
const chatPanelCalls = new Map<string, number>();
const claimChatPanel = (id: string): number => {
    const call = (chatPanelCalls.get(id) ?? 0) + 1;
    chatPanelCalls.set(id, call);
    return call;
};

const removeChatPanel = (id: string) => {
    claimChatPanel(id);
    const index = chatPanelStore.findIndex((item) => item.id === id);
    if (index !== -1) {
        chatPanelStore.splice(index, 1);
    }
};

/**
 * Runs the loaded instance's own cleanup (`runInstanceUnloadCallbacks`) before terminating its
 * sandbox (which rejects pending RPC callbacks). Hook registrations remove their replacers/script
 * handlers from the registry the instance wrote to; `registerMCP` unregisters only the client it
 * installed, preserving a replacement at the same identifier. Async cleanup gets up to one second;
 * the instance refuses new registrations from the start of its unload callbacks, which run with no
 * await ahead of them. Invalidates pending consent so a replacement script cannot inherit the
 * unloaded instance's answer.
 *
 * The plugin's chat instances go with it. Their disposal begins here, ahead of the main instance's
 * unload callbacks and with no await before either, and has ended before the main sandbox is
 * terminated.
 */
const unloadV3Plugin = async (pluginName: string) => {
    forgetPluginPermissions(pluginName, true);
    bumpPermissionGeneration(pluginName);
    const index = v3PluginInstances.findIndex((p) => p.name === pluginName);
    const instance = index === -1 ? undefined : v3PluginInstances.splice(index, 1)[0];
    const chatDisposals = [...liveChatInstances]
        .filter((chat) => chat.main.name === pluginName)
        .map((chat) => disposeChatInstance(chat));
    const cleanup = instance ? runInstanceUnloadCallbacks(instance.record) : undefined;
    if (chatDisposals.length > 0) {
        await Promise.all(chatDisposals);
    }
    if (cleanup) {
        await cleanup;
    }
    try {
        instance?.host?.terminate();
    } catch (error) {
        console.error(`Error terminating plugin ${pluginName}:`, error);
    }
    notifyPluginWork();
    notifyPluginActivity(pluginName);
};

/**
 * Ends the plugin after one of its frames, the main or a chat instance's, opened another page. That frame is closed
 * already. `host` is the main instance's: one that a reload loaded since then stays.
 */
const endReplacedPlugin = (pluginName: string, host: SandboxHost) => {
    console.warn(
        `[RisuAI Plugin: ${pluginName}] The plugin opened another page in its frame, so it was ended. It starts again when plugins are reloaded.`,
    );
    if (getV3PluginInstance(pluginName)?.host === host) void unloadV3Plugin(pluginName);
};

// A reload after a remote plugin change waits until `pluginWorkIdle`; `onPluginWorkChange` listeners hear
// whenever it may have become true.
const pluginWorkListeners = new Set<() => void>();
const pluginActivityListeners = new Set<(name: string) => void>();
// Host-side hook invocations still running (a wrapped hook, a provider awaiting its permission prompt).
let runningHostHooks = 0;
const runningHostHooksByName = new Map<string, number>();

function notifyPluginWork() {
    for (const listener of [...pluginWorkListeners]) {
        try {
            listener();
        } catch (error) {
            console.error(error);
        }
    }
}

function notifyPluginActivity(name: string) {
    for (const listener of [...pluginActivityListeners]) {
        try {
            listener(name);
        } catch (error) {
            console.error(error);
        }
    }
}

function hostHookStarted(name: string) {
    runningHostHooks++;
    runningHostHooksByName.set(name, (runningHostHooksByName.get(name) ?? 0) + 1);
}

function hostHookSettled(name: string) {
    runningHostHooks--;
    const remaining = runningHostHooksByName.get(name)! - 1;
    if (remaining === 0) {
        runningHostHooksByName.delete(name);
    } else {
        runningHostHooksByName.set(name, remaining);
    }
    notifyPluginWork();
    notifyPluginActivity(name);
}

/** Runs a hook invocation counted as plugin work, and in `instance`, until it returns or, for a promise, settles. */
function trackHostHook<T>(name: string, instance: PluginInstanceRecord, run: () => T): T {
    const settled = () => {
        instance.runningHooks--;
        hostHookSettled(name);
    };
    hostHookStarted(name);
    instance.runningHooks++;
    let result: T;
    try {
        result = run();
    } catch (error) {
        settled();
        throw error;
    }
    if (result && typeof (result as { then?: unknown }).then === "function") {
        Promise.resolve(result).then(settled, settled);
    } else {
        settled();
    }
    return result;
}

/** Resolves once every loaded guest has reported its startup (ready, failed, or stopped). */
export function pluginGuestsSettled(): Promise<void> {
    return Promise.allSettled(v3PluginInstances.map(({ host }) => host.startup)).then(() => undefined);
}

const sandboxIdle = ({ host }: { host: SandboxHost }): boolean => host.isIdle?.() ?? true;

/**
 * Whether a remote reload may replace this tab's hooks without interrupting work: no local send
 * (`src/ts/process/localSends.ts`), no job that may still call hooks (`src/ts/network/generationJobs.ts`),
 * no host hook invocation (including a provider awaiting permission), and every sandbox idle
 * (`src/ts/plugins/apiV3/factory.ts:SandboxHost.isIdle`), the chat instances' included. Work with no
 * end keeps reload waiting. The sandbox of a plugin that is no longer in the list does not count: a
 * question that it has open would hold up the reload that removes it.
 */
export function pluginWorkIdle(): boolean {
    const mayEnd = (name: string, sandbox: { host: SandboxHost }) =>
        sandboxIdle(sandbox) || !settings.plugins?.some((plugin) => plugin.name === name);
    return (
        !get(anyLocalSend) &&
        !generationPluginWorkActive() &&
        runningHostHooks === 0 &&
        v3PluginInstances.every((instance) => mayEnd(instance.name, instance)) &&
        [...liveChatInstances].every((chat) => mayEnd(chat.main.name, chat))
    );
}

/**
 * Whether the named running plugin has sandbox work, in its main instance or in a chat instance of
 * its name, or host hooks in flight; false without a loaded main instance.
 */
export function pluginBusy(name: string): boolean {
    const instance = getV3PluginInstance(name);
    if (!instance) return false;
    if (!sandboxIdle(instance) || (runningHostHooksByName.get(name) ?? 0) > 0) return true;
    for (const chat of liveChatInstances) {
        if (chat.main.name === name && !sandboxIdle(chat)) return true;
    }
    return false;
}

/**
 * Reports the plugin's name on sandbox activity, host-hook settlement, and unload.
 * Returns the unsubscribe function; listener errors are logged without interrupting other listeners.
 */
export function onPluginActivity(listener: (name: string) => void): () => void {
    pluginActivityListeners.add(listener);
    return () => {
        pluginActivityListeners.delete(listener);
    };
}

/** Calls `listener` whenever `pluginWorkIdle` may have changed; returns the unsubscribe function. */
export function onPluginWorkChange(listener: () => void): () => void {
    pluginWorkListeners.add(listener);
    const offChat = anyLocalSend.subscribe(() => listener());
    const offJobs = onGenerationPluginWork(listener);
    return () => {
        pluginWorkListeners.delete(listener);
        offChat();
        offJobs();
    };
}

type PluginPermission = (typeof pluginPermissions)[number];

/** The plugin as it was loaded: the hash of this script, not of the database copy, keys its grants. */
type PluginIdentity = ReturnType<typeof capturePluginIdentity>;

/** What `onStorageDiscarded` listeners get (`risuai.d.ts` `StorageDiscardedEvent`). */
type StorageDiscardedEvent = {
    type: "storageDiscarded";
    pluginStorage: string[];
    localPluginStorage: string[];
    customStorage: boolean;
};

/** Answers given this page load, cleared on unload, reset, or removal of their persisted grant. `late`: a call waited for it. */
const permissionAnswers = new Map<string, { granted: boolean; grantKey: string; late?: boolean }>();
/**
 * Questions of this page load answered No or closed without an answer, by plugin and grant key. An unload keeps
 * them, so a plugin cannot bring a question back by reloading itself; a reset, a saved permission list or a later
 * Yes from another device ends them.
 */
const declinedQuestions = new Map<string, "no" | "closed">();
/** The guarded changes that the person agreed to and no save has applied yet. */
const agreedChanges = new Set<string>();
const agreedChangeKey = (plugin: PluginIdentity, { what, value }: GuardedChange) =>
    permissionAnswerKey(plugin.name, `${plugin.scriptDigest}_${what}_${value}`);
/** The servers in the texts of `styleSettings` that a plugin saved over. It may put them back. */
const replacedStyleServers = new Set<string>();
/** The open question about guarded changes, by plugin. */
const guardedQuestions = new Map<string, Promise<void>>();
const permissionResetGenerations = new Map<string, number>();

/** `closed`: Escape, or a question cancelled by a reset or unload. `saved`: answered on another page or device. */
type ConsentAnswer = "yes" | "no" | "closed" | "saved";
type OpenQuestion = {
    pluginName: string;
    openedAt: number;
    /** What an answer saved elsewhere brings: the grant key, and the grant's time when the question renews a Yes. */
    keys: readonly string[];
    settle: (answer: ConsentAnswer) => void;
};
/** Permission questions shown or queued now, the oldest first. */
const openQuestions = new Set<OpenQuestion>();
const permissionAnswerKey = (pluginName: string, permission: string) => `${pluginName}\u0000${permission}`;

globalThis.addEventListener?.("pagehide", () => {
    if (openQuestions.size > 0) safeBootClosedAtQuestion();
});

function bumpPermissionGeneration(pluginName: string) {
    permissionResetGenerations.set(pluginName, (permissionResetGenerations.get(pluginName) ?? 0) + 1);
    for (const question of [...openQuestions]) {
        if (question.pluginName === pluginName) question.settle("closed");
    }
}

// An answer given on another page or device counts here at once. What this page answered itself matches already.
onPermissionAnswersAdded((keys) => {
    for (const question of [...openQuestions]) {
        if (question.keys.some((key) => keys.has(key))) question.settle("saved");
    }
    for (const key of [...declinedQuestions.keys()]) {
        const grantKey = key.slice(key.lastIndexOf("\u0000") + 1);
        if (keys.has(grantKey) && hasPermissionGrant(grantKey)) declinedQuestions.delete(key);
    }
    let given = false;
    let taken = false;
    for (const [key, { granted, grantKey }] of permissionAnswers) {
        if (!keys.has(grantKey) || hasPermissionGrant(grantKey) === granted) continue;
        permissionAnswers.delete(key);
        if (granted) taken = true;
        else given = true;
    }
    // What the plugin could not register, or registered with the old answer, follows with a new start.
    if (taken) void reloadPluginsWhenIdle();
    else if (given) restartForMore();
});

onPermissionGrantsRemoved((removed, resetPlugins) => {
    for (const name of resetPlugins) {
        bumpPermissionGeneration(name);
        forgetPluginPermissions(name);
    }
    for (const [key, answer] of permissionAnswers) {
        if (answer.granted && removed.has(answer.grantKey)) permissionAnswers.delete(key);
    }
});

const forgetPluginPermissions = (pluginName: string, unloading = false) => {
    const kept = [declinedQuestions, agreedChanges, replacedStyleServers];
    for (const answers of unloading ? [permissionAnswers] : [permissionAnswers, ...kept]) {
        for (const key of [...answers.keys()]) if (key.startsWith(`${pluginName}\u0000`)) answers.delete(key);
    }
};

/** Whether a No stands against this grant key. A No of this page also counts while its save is under way or failed. */
const questionRefused = (pluginName: string, grantKey: string) =>
    declinedQuestions.get(permissionAnswerKey(pluginName, grantKey)) === "no" || hasPermissionRefusal(grantKey);

const scriptHash = (script: string) => hasher(new TextEncoder().encode(script));

type ScriptFingerprint = Pick<RisuPlugin, "script" | "scriptLanguage"> & { scriptDigest: string };

function fingerprintScript(script: string, language: RisuPlugin["scriptLanguage"], previous?: ScriptFingerprint) {
    if (previous && previous.script === script && previous.scriptLanguage === language) return previous.scriptDigest;
    const hookHash = new Sha256();
    hookHash.update(JSON.stringify([script, language ?? "javascript"]));
    return Array.from(hookHash.digestSync(), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Reuse only the hook fingerprint across reloads. The permission hash stays local to a main instance and its chats. */
function capturePluginIdentity(
    { name, script }: Pick<RisuPlugin, "name" | "script">,
    language: RisuPlugin["scriptLanguage"],
    previous?: ScriptFingerprint,
) {
    let permission: Promise<string> | undefined;
    return {
        name,
        script,
        scriptLanguage: language,
        scriptDigest: fingerprintScript(script, language, previous),
        permissionHash: () =>
            (permission ??= scriptHash(script).catch((error) => {
                permission = undefined;
                throw error;
            })),
    } as const;
}

/**
 * Resets both settings and still-loaded scripts, invalidating local consent immediately and persisting
 * a reset count to invalidate other tabs' pending consent even when no grants or times existed.
 */
export async function resetPluginPermissions(name: string, script: string): Promise<void> {
    bumpPermissionGeneration(name);
    forgetPluginPermissions(name);
    // Capture before the first await: a reload can unload the old script while hashing runs.
    const scripts = new Set([script]);
    for (const instance of v3PluginInstances) {
        if (instance.name === name) scripts.add(instance.script);
    }
    const prefixes = (await Promise.all([...scripts].map(scriptHash))).map((hash) => `${hash}_`);
    const timeKeys = new Set(permissionTimeKeys(name));
    try {
        await revokePermissionGrants(
            (key) => prefixes.some((prefix) => key.startsWith(prefix)),
            (key) => timeKeys.has(key),
            name,
        );
    } finally {
        forgetPluginPermissions(name);
    }
}

/** Keeps grants for installed scripts and scripts still running during a deferred reload. */
export async function removeOrphanPluginPermissionGrants(): Promise<void> {
    return cleanPluginPermissionGrants([...(settings.plugins ?? []), ...v3PluginInstances], scriptHash);
}

type PluginV3ProviderOptions = PluginProviderOptions & {
    model?: LLMModel;
};

/** An installed plugin's name for a question or a notice. */
const installedInQuestion = ({ name }: { name: string }) =>
    pluginInQuestion(settings.plugins?.find((plugin) => plugin.name === name) ?? { name }, settings.plugins);

/** Read at prompt time so consent uses the current UI language. */
const permissionConsentTexts: Record<PluginPermission, () => string> = {
    fetchLogs: () => language.fetchLogConsent,
    db: () => language.getFullDatabaseConsent,
    dbWrite: () => language.dbWriteConsent,
    mainDom: () => language.mainDomAccessConsent,
    replacer: () => language.replacerPermissionConsent,
    provider: () => language.providerPermissionConsent,
    sendChat: () => language.sendChatConsent,
    inlay: () => language.inlayPermissionConsent,
    globalStyle: () => language.globalStyleConsent,
    embedding: () => language.embeddingConsent,
};

/**
 * The settings permission list for one plugin, asked on its settings row and when a plugin is imported
 * or updated: one dialog with every permission and every server allowed or refused, checked where `script`
 * holds a grant, or where `previousScript` (the version an update replaces) held one. Confirming makes the
 * checked ones standing grants of `script`, revokes the unchecked ones (for the scripts of this name still
 * running too), and counts a reset, so every tab reloads the plugin; the caller reloads this tab's
 * plugins. Answers whether the permissions were saved: declining changes nothing (but see `installing`), and
 * neither does confirming a list that is already saved while no running script of the name and no cached
 * answer holds an unchecked permission, and no question was answered No (what is unchecked asks again once
 * the list is saved).
 * A list that a reset of the plugin (from any tab, a removal included) made stale while it was open is
 * not saved and throws; so is a confirmed list whose `stillCurrent` answers false (the caller's target,
 * replaced meanwhile without a reset). `installing` tells the user that declining does not cancel the
 * import and that the plugin asks first, so declining takes back what is saved for the script. When the same
 * script is installed again, declining leaves it what it was allowed.
 */
export async function reviewPluginPermissions(
    plugin: { name: string; displayName?: string; script: string },
    {
        previousScript,
        installing = false,
        stillCurrent,
    }: { previousScript?: string; installing?: boolean; stillCurrent?: () => boolean } = {},
): Promise<boolean> {
    const { name, script } = plugin;
    const openedAtResets = getPermissionResetCount(name);
    const hash = await scriptHash(script);
    const previousHash =
        previousScript !== undefined && previousScript !== script ? await scriptHash(previousScript) : undefined;
    const carriedOver = (permission: string) =>
        previousHash !== undefined && hasPermissionGrant(`${previousHash}_${permission}`);
    const servers = [
        ...listPermissionKeys("grants", `${hash}_fetch_`),
        ...listPermissionKeys("refused", `${hash}_fetch_`),
        ...(previousHash === undefined ? [] : listPermissionKeys("grants", `${previousHash}_fetch_`)),
    ].map((key) => key.slice(key.indexOf("_") + 1));
    const permissions = [...new Set([...pluginPermissions, ...servers])];
    const message = [
        language.pluginPermissionsReview.replace("{name}", () => pluginInQuestion(plugin, settings.plugins)),
        installing && previousScript !== script
            ? language.pluginPermissionsInstallNote
            : language.pluginPermissionsSaveNote,
        ...(permissions.some(carriedOver) ? [language.pluginPermissionsCarriedOver] : []),
        language.pluginPermissionLimits,
    ].join("\n\n");
    const answer = await alertConfirmWithChecklist(
        message,
        permissions.map((permission) => ({
            id: permission,
            label:
                (language.pluginPermissionNames[permission as PluginPermission] ??
                    language.pluginServerPermissionName.replace("{host}", permission.slice("fetch_".length))) +
                (hasPermissionRefusal(`${hash}_${permission}`) ? ` ${language.pluginPermissionRefused}` : ""),
            checked: hasPermissionGrant(`${hash}_${permission}`) || carriedOver(permission),
        })),
    );
    if (!answer.confirmed) {
        // The dialog has said that the plugin asks first, so no older answer about this script may stand.
        const own = `${hash}_`;
        const answered = listPermissionKeys("grants", own).length + listPermissionKeys("refused", own).length > 0;
        if (installing && previousScript !== script && answered) {
            await revokePermissionGrants(
                (key) => key.startsWith(own),
                () => false,
                name, // Every open page forgets its answers too.
            );
        }
        return false;
    }
    if (stillCurrent?.() === false) throw new Error(language.pluginPermissionsStale);
    const chosen = permissions.filter((permission) => answer.checked.includes(permission));
    // Capture before the next await: a reload can unload the old script while hashing runs.
    const running = v3PluginInstances.filter((instance) => instance.name === name).map((instance) => instance.script);
    const hashes = new Set([hash, ...(await Promise.all(running.map(scriptHash)))]);
    // Read now, not when the dialog opened: grants and answers may have changed meanwhile.
    const saved = permissions.every((permission) =>
        chosen.includes(permission)
            ? hasStandingGrant(`${hash}_${permission}`)
            : ![...hashes].some((each) => hasPermissionGrant(`${each}_${permission}`)) &&
              permissionAnswers.get(permissionAnswerKey(name, permission))?.granted !== true,
    );
    const declined =
        [...hashes].some((each) => listPermissionKeys("refused", `${each}_`).length > 0) ||
        [...declinedQuestions.keys()].some((key) => key.startsWith(`${name}\u0000`));
    if (saved && !declined) return false;

    bumpPermissionGeneration(name);
    forgetPluginPermissions(name);
    const revoked = permissions.filter((permission) => !chosen.includes(permission));
    const revokedGrants = new Set([...hashes].flatMap((each) => revoked.map((permission) => `${each}_${permission}`)));
    const revokedTimes = new Set(revoked.map((permission) => `${name}_${permission}_lastGrantTime`));
    try {
        await setStandingPermissionGrants(
            name,
            chosen.map((permission) => `${hash}_${permission}`),
            (key) => revokedGrants.has(key),
            (key) => revokedTimes.has(key),
            openedAtResets,
            stillCurrent,
            (key) => hashes.has(key.split("_", 1)[0]),
        );
    } catch (error) {
        if (error instanceof StalePermissionListError) throw new Error(language.pluginPermissionsStale);
        throw error;
    } finally {
        forgetPluginPermissions(name);
    }
    return true;
}

/** A question holds a hook only until it has been open this long: the server ends a hook's callback after 60 seconds. */
const HOOK_QUESTION_MS = 20_000;
/** Permissions some calls ask about again after three days: every Yes to them is dated, whichever call asked. */
const reconfirmedPermissions = new Set(["db", "dbWrite", "replacer", "provider", "inlay", "embedding"]);

/**
 * Whether a check asks nobody (every check of a chat instance), holds a hook for a while, waits for the answer, or
 * holds nothing (the question a plugin's start opens).
 */
type ConsentMode = "silent" | "hook" | "wait" | "start";
/**
 * `"periodically"`: ask again about a grant older than three days. `"once"`: ask once per script version, and let a
 * grant pass without caching the answer, so that a later periodic check of the page still asks.
 */
type Reconfirm = boolean | "periodically" | "once";

/** `asked` resolves once a question holds the check. `refusedStart`: that lasted too long for a plugin still starting. */
type PendingCheck = { answer: Promise<boolean>; asked: Promise<void>; refusedStart?: boolean };
/** Checks still deciding, by plugin, permission and reset generation. */
const pendingPermissionChecks = new Map<string, PendingCheck>();

/**
 * Whether the plugin holds a permission, or may reach a server (`fetch_<host>`), asking when that is open.
 * Uses page-cached answers until unload, reset, or revocation. On an uncached check, a grant in the
 * server-owned `pluginPermissions` resource counts; `"periodically"` asks about it again when it is older
 * than three days, except for a standing grant (given from the settings permission list), and the call goes
 * on meanwhile: only a No takes the grant back, and restarts the plugins. A No is kept in the same resource
 * and not asked again; a question closed with Escape is not asked again in this page load, and without a
 * grant counts as refused. A reset learned locally, through a live update, or on a write conflict invalidates
 * pending consent; unload does too. Invalidated grants neither persist nor remain cached, including while the
 * consent write waits in the permission store's queue. An answer saved on another device closes the question.
 * Calls of one plugin for the same permission share one check while it decides, so a plugin that repeats a
 * call behind an open prompt opens no second prompt.
 *
 * A `hook` check is refused, uncached, once the oldest open question of any plugin has been open for
 * `HOOK_QUESTION_MS`; its question stays open for the next call. A plugin whose call a question holds counts as
 * started. A `silent` check asks nobody and changes nothing (`silentPluginConsent`).
 */
const checkPluginConsent = (
    plugin: PluginIdentity,
    permission: string,
    prompt: () => string,
    reconfirm: Reconfirm,
    mode: ConsentMode,
): Promise<boolean> => {
    if (mode === "silent") return silentPluginConsent(plugin, permission);
    const answerKey = permissionAnswerKey(plugin.name, permission);
    const answered = permissionAnswers.get(answerKey);
    if (answered !== undefined) return Promise.resolve(answered.granted);
    const generation = permissionResetGenerations.get(plugin.name) ?? 0;
    const pendingKey = [plugin.name, permission, generation].join("\u0000");
    const check = pendingPermissionChecks.get(pendingKey) ?? ({} as PendingCheck);
    if (!check.answer) {
        let ask!: () => void;
        check.asked = new Promise((resolve) => (ask = resolve));
        check.answer = decidePluginConsent(plugin, permission, prompt, reconfirm, generation, ask)
            .then((granted) => {
                if (granted && check.refusedStart) restartForMore();
                return granted;
            })
            .finally(() => {
                if (pendingPermissionChecks.get(pendingKey) === check) pendingPermissionChecks.delete(pendingKey);
            });
        pendingPermissionChecks.set(pendingKey, check);
    }
    const host = getV3PluginInstance(plugin.name)?.host;
    if (mode !== "start") void check.asked.then(() => host?.countAsStarted?.());
    if (mode !== "hook") return check.answer;
    const outOfTime = check.asked.then(hookPatienceEnds).then(() => {
        // While a hook runs, the plugin's own start looks like one. A late Yes then starts the plugin again.
        if (host?.isStarting?.()) check.refusedStart = true;
        // A Yes given in time counts even while its save is still under way.
        return permissionAnswers.get(answerKey)?.granted === true;
    });
    return Promise.race([check.answer, outOfTime]);
};

/** Resolves once the oldest open question has been open for `HOOK_QUESTION_MS`, or when none is open. */
async function hookPatienceEnds(): Promise<void> {
    while (true) {
        const [oldest] = openQuestions;
        const left = oldest ? oldest.openedAt + HOOK_QUESTION_MS - Date.now() : 0;
        if (left <= 0) return;
        await sleep(left);
    }
}

/** A named permission. Rejects unknown names before consulting grants or prompting. */
const getPluginPermission = (
    plugin: PluginIdentity,
    permissionDesc: PluginPermission,
    reconfirm: Reconfirm,
    mode: ConsentMode,
): Promise<boolean> => {
    if (!Object.hasOwn(permissionConsentTexts, permissionDesc)) return Promise.resolve(false);
    const prompt = () => permissionConsentTexts[permissionDesc]().replace("{}", () => installedInQuestion(plugin));
    return checkPluginConsent(plugin, permissionDesc, prompt, reconfirm, mode);
};

/** `setting` is the name of the setting that would load files from this server, if the plugin does not do it itself. */
const getPluginFetchPermission = (
    plugin: PluginIdentity,
    host: string,
    mode: ConsentMode,
    setting?: string,
): Promise<boolean> => {
    const prompt = () => {
        const name = installedInQuestion(plugin);
        const server = textInQuestion(host, 300);
        return setting ? language.pluginStyleConsent(name, setting, server) : language.pluginFetchConsent(name, server);
    };
    return checkPluginConsent(plugin, `fetch_${host}`, prompt, false, mode);
};

/**
 * A check that opens no prompt: the page's answer when there is one, else whether the script holds a
 * saved grant, else false. A grant due for its periodic reconfirmation counts, standing or not, and
 * is not renewed. It joins no pending check and writes neither the page's answers nor the permission
 * store, so a prompt another instance has open is decided by its own answer alone. Hashing awaits:
 * an answer given meanwhile wins, and a reset or unload meanwhile answers false.
 */
const silentPluginConsent = async (plugin: PluginIdentity, permission: string): Promise<boolean> => {
    const answerKey = permissionAnswerKey(plugin.name, permission);
    const answered = permissionAnswers.get(answerKey);
    if (answered !== undefined) return answered.granted;
    const generation = permissionResetGenerations.get(plugin.name) ?? 0;
    const grantKey = (await plugin.permissionHash()) + `_${permission}`;
    const answeredMeanwhile = permissionAnswers.get(answerKey);
    if (answeredMeanwhile !== undefined) return answeredMeanwhile.granted;
    if (generation !== (permissionResetGenerations.get(plugin.name) ?? 0)) return false;
    return !questionRefused(plugin.name, grantKey) && hasPermissionGrant(grantKey);
};

async function confirmPluginConsent(
    pluginName: string,
    prompt: string,
    keys: readonly string[],
    isCurrent: () => boolean,
    moot?: () => boolean,
): Promise<ConsentAnswer> {
    const place = [language.settings, language.plugin, language.pluginPermissionsEdit].join(" → ");
    const note = language.pluginConsentNote.replace("{place}", () => place);
    const { value: confirmed, dialog } = openAlertDialog(() => alertConfirm(prompt, note));
    let settle!: OpenQuestion["settle"];
    const settled = new Promise<ConsentAnswer>((resolve) => {
        settle = (answer) => {
            dialog?.cancel();
            resolve(answer);
        };
    });
    const question: OpenQuestion = { pluginName, openedAt: Date.now(), keys, settle };
    openQuestions.add(question);
    // Another device can have saved what is asked about.
    const stopListening = moot && onRemoteRecordApplied(() => moot() && settle("saved"));
    const answer = async (): Promise<ConsentAnswer> => {
        if (await confirmed) return "yes";
        // Only the No button closes the dialog with "no": Escape must not decide for later pages and devices.
        return (await dialog?.closed) === "" ? "closed" : "no";
    };
    try {
        if (!isCurrent()) settle("closed");
        return await Promise.race([answer(), settled]);
    } finally {
        openQuestions.delete(question);
        stopListening?.();
        makeNewFrames();
    }
}

/**
 * One uncached check of `checkPluginConsent`, begun at reset generation `generation`. Calls `asked` when its
 * question holds the call; a question about a grant that is due opens beside it.
 */
const decidePluginConsent = async (
    plugin: PluginIdentity,
    permission: string,
    prompt: () => string,
    reconfirm: Reconfirm,
    generation: number,
    asked: () => void,
): Promise<boolean> => {
    const isCurrent = () => generation === (permissionResetGenerations.get(plugin.name) ?? 0);
    const answerKey = permissionAnswerKey(plugin.name, permission);
    const lastGrantTimeKey = plugin.name + "_" + permission + "_lastGrantTime";

    const grantKey = (await plugin.permissionHash()) + `_${permission}`;
    if (!isCurrent()) return false;
    const refused = questionRefused(plugin.name, grantKey);
    const held = !refused && hasPermissionGrant(grantKey);
    const ask = () => askPluginConsent(plugin, permission, prompt(), grantKey, held, isCurrent);

    let requiresReconfirm = false;
    if (reconfirm === "periodically") {
        const lastGrantTime = getLastGrantTime(lastGrantTimeKey);
        const now = Date.now();
        if (!hasStandingGrant(grantKey) && (!lastGrantTime || now - lastGrantTime > 3 * 24 * 60 * 60 * 1000)) {
            //3 days
            requiresReconfirm = true;
        }
    } else if (reconfirm === true) {
        requiresReconfirm = true;
    }

    const declined = declinedQuestions.has(permissionAnswerKey(plugin.name, grantKey));
    if (held || refused || declined) {
        if (!held || reconfirm !== "once") permissionAnswers.set(answerKey, { granted: held, grantKey });
        if (held && requiresReconfirm && !declined) ask().catch(console.error);
        return held;
    }
    const answer = ask();
    asked();
    const granted = await answer;
    if (granted && permission === "replacer") {
        // Its chat instances were refused silently: they lack the hooks that the main instance registers now.
        for (const instance of [...liveChatInstances]) {
            if (instance.main.name === plugin.name) void disposeChatInstance(instance);
        }
    }
    return granted;
};

/** Opens the question and takes in its answer. `held`: it is about a grant that is due and counts meanwhile. */
const askPluginConsent = async (
    plugin: PluginIdentity,
    permission: string,
    prompt: string,
    grantKey: string,
    held: boolean,
    isCurrent: () => boolean,
): Promise<boolean> => {
    const answerKey = permissionAnswerKey(plugin.name, permission);
    const lastGrantTimeKey = plugin.name + "_" + permission + "_lastGrantTime";
    const keys = held ? [grantKey, lastGrantTimeKey] : [grantKey];
    const reply = await confirmPluginConsent(plugin.name, prompt, keys, isCurrent);
    if (!isCurrent()) return false;
    if (reply === "yes") {
        const answer = { granted: true, grantKey, late: !held };
        permissionAnswers.set(answerKey, answer);
        try {
            await recordPermissionGrants(
                {
                    grants: [grantKey],
                    lastGrantTime: reconfirmedPermissions.has(permission)
                        ? { [lastGrantTimeKey]: Date.now() }
                        : undefined,
                },
                isCurrent,
            );
        } catch (error) {
            // Unless reset or unloaded, the grant holds for this page load and is asked again after reload.
            console.error(`[RisuAI Plugin: ${plugin.name}] Could not save the permission grant:`, error);
        }
        const stillCurrent = isCurrent();
        if (!stillCurrent && permissionAnswers.get(answerKey) === answer) permissionAnswers.delete(answerKey);
        return stillCurrent;
    }
    if (reply !== "saved") declineQuestion(plugin.name, reply, [grantKey], lastGrantTimeKey);
    const granted = !questionRefused(plugin.name, grantKey) && hasPermissionGrant(grantKey);
    permissionAnswers.set(answerKey, { granted, grantKey, late: !held });
    // What the plugin registered under the Yes it had goes with a new start.
    if (reply === "no" && held) void reloadPluginsWhenIdle();
    return granted;
};

/** Takes in a No or a closed question. The refused call does not wait for the save, and only a reset voids a No. */
const declineQuestion = (pluginName: string, reply: "no" | "closed", keys: string[], timeKey?: string) => {
    for (const key of keys) declinedQuestions.set(permissionAnswerKey(pluginName, key), reply);
    if (reply === "closed") return;
    const resets = getPermissionResetCount(pluginName);
    const stands = () => getPermissionResetCount(pluginName) === resets;
    recordPermissionRefusal(keys, timeKey, stands).catch((error) => {
        console.error(`[RisuAI Plugin: ${pluginName}] Could not save the refused permission:`, error);
    });
};

/**
 * Asks about the changes of a save that need an agreement of their own (`pluginGuardedWrites.ts`), eight at a time;
 * `list` finds them in the save as it stands. A Yes covers the values shown, for one save. A No covers all of them
 * and is kept for the record like a refused permission. A hook waits as it does for a permission, and a later Yes
 * counts for the plugin's next save. `PluginWriteSafety.leaveOut` undoes what has no Yes when the save is applied.
 */
const askGuardedChanges = async (plugin: PluginIdentity, mode: ConsentMode, list: () => GuardedChange[]) => {
    if (mode === "silent" || list().length === 0) return;
    const generation = permissionResetGenerations.get(plugin.name) ?? 0;
    const isCurrent = () => generation === (permissionResetGenerations.get(plugin.name) ?? 0);
    const hash = await plugin.permissionHash();
    const keyOf = ({ what }: GuardedChange) => `${hash}_${what}`;
    const declined = (key: string) =>
        declinedQuestions.has(permissionAnswerKey(plugin.name, key)) || hasPermissionRefusal(key);
    const open = () =>
        list().filter((change) => !declined(keyOf(change)) && !agreedChanges.has(agreedChangeKey(plugin, change)));
    const ask = async (changes: GuardedChange[]) => {
        const shown = changes.slice(0, 8);
        const lines = shown.map((change) => `- ${change.text}`);
        if (changes.length > shown.length) lines.push(language.pluginGuardedMore(changes.length - shown.length));
        const prompt = language.pluginGuardedConsent(installedInQuestion(plugin), lines.join("\n"));
        const keys = changes.map(keyOf);
        const reply = await confirmPluginConsent(plugin.name, prompt, keys, isCurrent, () => open().length === 0);
        if (!isCurrent() || reply === "saved") return;
        if (reply !== "yes") return declineQuestion(plugin.name, reply, keys);
        for (const change of shown) agreedChanges.add(agreedChangeKey(plugin, change));
    };
    for (let changes = open(); changes.length > 0 && isCurrent(); changes = open()) {
        const question =
            guardedQuestions.get(plugin.name) ?? ask(changes).finally(() => guardedQuestions.delete(plugin.name));
        guardedQuestions.set(plugin.name, question);
        getV3PluginInstance(plugin.name)?.host?.countAsStarted?.();
        if (mode !== "hook") await question;
        else if (await Promise.race([question.then(() => false), hookPatienceEnds().then(() => true)])) return;
    }
};

const urlBlacklist = ["risuai.xyz", "risuai.net", "sionyw.com"];

/** Validates standalone and page-relative hostnames, blocking listed domains and subdomains without changing the URL. */
const assertPluginUrlAllowed = (url: string) => {
    if (typeof url !== "string") {
        throw new Error("Invalid URL");
    }
    const hostnames: string[] = [];
    const pageUrl = globalThis.location?.href;
    for (const base of pageUrl ? [undefined, pageUrl] : [undefined]) {
        try {
            hostnames.push(new URL(url, base).hostname.toLowerCase().replace(/\.+$/, ""));
        } catch {}
    }
    if (hostnames.length === 0) {
        throw new Error("Invalid URL");
    }
    for (const blocked of urlBlacklist) {
        if (hostnames.some((hostname) => hostname === blocked || hostname.endsWith("." + blocked))) {
            throw new Error(`Requests to ${blocked} are blocked for security reasons.`);
        }
    }
};

/** The tab can log a request before URL validation. Keep the entry without exposing an unparsed URL. */
function pluginFetchLogUrl(value: string): string {
    try {
        const url = new URL(value);
        return url.origin + url.pathname;
    } catch {
        return "";
    }
}

function resolvePluginFetchUrl(url: string): URL {
    try {
        return new URL(url, globalThis.location?.href || undefined);
    } catch {
        throw new Error("Invalid URL");
    }
}

/** A server as questions and grants name it. */
const pluginFetchHost = (url: URL) =>
    url.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.+$/, "");

/** Whether a plugin's frame may load files from this server once it is allowed. */
function canAllowFileServer(host: string): boolean {
    const url = `http://${host}`;
    try {
        assertPluginUrlAllowed(url);
        return canNameFileServer(host) && (allowPluginPrivateNetwork() || !isRestrictedNetworkUrl(url));
    } catch {
        return false;
    }
}

/** The servers a frame made now may load files from: those allowed for the script. */
async function allowedFileServers(plugin: PluginIdentity): Promise<string[]> {
    const prefix = `${await plugin.permissionHash()}_fetch_`;
    return listPermissionKeys("grants", prefix)
        .map((key) => key.slice(prefix.length))
        .filter(canAllowFileServer)
        .slice(-MAX_FILE_SERVERS);
}

/** The server of a file that a frame refused; null when no answer could let the file in. */
function refusedFileServer(origin: unknown): string | null {
    try {
        const url = new URL(origin as string);
        const host = pluginFetchHost(url);
        if (!/^https?:$/.test(url.protocol) || url.origin === location.origin) return null;
        return canAllowFileServer(host) ? host : null;
    } catch {
        return null;
    }
}

/** At most this many servers are asked about for refused files, per plugin and page load. */
const MAX_FILE_QUESTIONS = 5;
const fileQuestions = new Map<string, Set<string>>();

/** Whether the plugin may load a refused file from its server after all. Asks if need be, and holds nothing. */
async function askForFileServer(plugin: PluginIdentity, host: string): Promise<boolean> {
    const grantKey = `${await plugin.permissionHash()}_fetch_${host}`;
    if (!hasPermissionGrant(grantKey)) {
        if (declinedQuestions.has(permissionAnswerKey(plugin.name, grantKey)) || hasPermissionRefusal(grantKey)) {
            return false;
        }
        const asked = fileQuestions.get(plugin.name) ?? new Set();
        if (asked.size >= MAX_FILE_QUESTIONS && !asked.has(host)) return false;
        fileQuestions.set(plugin.name, asked.add(host));
    }
    return getPluginFetchPermission(plugin, host, "start");
}

/** For a file that the plugin's frame refused. After a Yes it needs a new frame. */
async function askForFrameServer(plugin: PluginIdentity, host: string, frame: HTMLIFrameElement) {
    if (!(await askForFileServer(plugin, host)) || !(await allowedFileServers(plugin)).includes(host)) return;
    if (windowOpen({ iframe: frame })) pluginAlerts.alertToast?.(language.pluginFilesLater.replace("{host}", host));
    newFramesNeeded = true;
    makeNewFrames();
}

const windowOpen = ({ iframe }: Pick<V3PluginInstance, "iframe">) => iframe.style.display !== "none";
/** Something was allowed that a plugin can use only after a new start, such as a server for its frame's files. */
let newFramesNeeded = false;
let newFramesTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Restarts the plugins for what they may do now. A restart empties a plugin window, so it waits for open ones, and for
 * running work itself, during which another could be opened.
 */
function restartForMore() {
    if (pluginWorkIdle() && !v3PluginInstances.some(windowOpen)) return void reloadPluginsWhenIdle();
    newFramesNeeded = true;
    makeNewFrames();
}

/**
 * Restarts the plugins for what was allowed meanwhile, once no plugin window and no question is open. The wait lets a
 * plugin save what it saves as it closes its window; `pluginFilesLater` tells the person to wait as well.
 */
function makeNewFrames() {
    clearTimeout(newFramesTimer);
    if (!newFramesNeeded) return;
    newFramesTimer = setTimeout(() => {
        if (!newFramesNeeded || openQuestions.size > 0 || v3PluginInstances.some(windowOpen)) return;
        // A restart that waited for running work would close a window opened meanwhile.
        if (!pluginWorkIdle()) return makeNewFrames();
        newFramesNeeded = false;
        void reloadPluginsWhenIdle();
    }, 3_000);
}

onPluginPrivateNetworkChange(() => {
    // The frames made before the switch was turned off would go on loading files from there.
    if (v3PluginInstances.some(({ fileServers }) => !fileServers.every(canAllowFileServer))) {
        void reloadPluginsWhenIdle();
    }
});

async function ensurePluginFetchAllowed(identity: PluginIdentity, url: string, mode: ConsentMode): Promise<void> {
    const parsed = resolvePluginFetchUrl(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Unsupported plugin fetch protocol: ${parsed.protocol}`);
    }
    if (isRestrictedNetworkUrl(parsed.href) && !allowPluginPrivateNetwork()) {
        throw new Error(
            "Access to local, private, or metadata network addresses is blocked for plugins unless enabled in Plugin Settings.",
        );
    }
    const normalizedHost = pluginFetchHost(parsed);
    const allowed = await getPluginFetchPermission(identity, normalizedHost, mode);
    if (!allowed) {
        throw new Error(`Permission denied for plugin "${identity.name}" to access host "${normalizedHost}".`);
    }
}

const authorizationHeaders = ["x-api-key", "authorization", "proxy-authorization"];

function pluginCharacter(chaId: string | undefined | null) {
    if (chaId == null) return undefined;
    return characterList().find((entry) => entry?.chaId === chaId && !isArchivedGroup(entry));
}

/** Check in the caller's turn before loading and again before using the loaded chat. */
function checkPluginChat(ref: ChatRef, owner: string, loaded = true) {
    if (!pluginCharacter(ref.chaId)) throw new PluginTargetGoneError("character");
    if (!loaded || chatOwnerToken(ref.chaId) !== owner || !isActiveChat(ref)) throw new PluginTargetGoneError("chat");
}

/**
 * The character and chat a hook's context names, found by id as they are now. Throws
 * `PluginTargetGoneError` when either was deleted: the call is refused, never redirected.
 */
function contextTarget(context: PluginCallContext) {
    const member = contextMember(context);
    const chat = findChat(context.chatRef);
    if (!chat) {
        // A listed chat that is not loaded: the caller loads it first (`ensureChatLoaded`).
        throw new Error("The chat this plugin hook runs for is not loaded");
    }
    return { ...member, chat };
}

/**
 * The hook's character and chat by membership (the chat may be unloaded): refused with
 * `PluginTargetGoneError` when either is gone. For checks before a load and for index reads, and
 * the test a chat instance's fixed target passes at each call made outside a hook.
 */
function contextMember(context: Pick<PluginCallContext, "chatRef" | "owner">) {
    const characters = pluginCharacterList();
    const characterIndex = characters.findIndex((entry) => entry?.chaId === context.chatRef.chaId);
    const character = characters[characterIndex];
    if (!character) {
        throw new PluginTargetGoneError("character");
    }
    const chatIndex = activeChatList(character.chaId).findIndex((entry) => entry.id === context.chatRef.chatId);
    if (chatIndex === -1 || (context.owner !== undefined && chatOwnerToken(character.chaId) !== context.owner)) {
        // Gone, or replaced (its character's chats installed again) since the hook began.
        throw new PluginTargetGoneError("chat");
    }
    return { characterIndex, character, chatIndex };
}

/** The run asking about each chat now, by chat key: a read of that chat joins it instead of asking too. */
const chatChecksInFlight = new Map<string, Promise<void>>();

/**
 * When each chat's last check settled (`performance.now()`), by chat key and oldest first: an update
 * deletes and sets, and a refresh drops what is past the window, so this holds the chats checked within it.
 */
const chatChecksSettled = new Map<string, number>();

/** Where the next cut of the chats asked, and of the moved ones fetched, starts (`rotatingWindow`). */
const revisionCursor = { at: 0 };
const projectionCursor = { at: 0 };

/**
 * `list` cut to `size`: its first entry, then a window of the rest from `cursor`, which moves past what
 * it took, so that across reads a long list's tail gets its turn.
 */
function rotatingWindow<T>(list: readonly T[], size: number, cursor: { at: number }): readonly T[] {
    if (list.length <= size) {
        return list;
    }
    const [first, ...rest] = list;
    const start = cursor.at % rest.length;
    cursor.at = start + size - 1;
    return [first, ...[...rest, ...rest].slice(start, cursor.at)];
}

/** Snapshot of selected ids; memoized selectors must reflect membership/order changes before returning. */
type ChatMemberSelector = (chaId: string) => readonly { id: string }[];

/** The chat a read is made for: a hook's context, or a chat instance's fixed target. */
type ReadAbout = Pick<PluginCallContext, "chatRef">;

/**
 * The selected members a read of `chaIds` returns (all by default), the chat it is about first:
 * the hook's or the chat instance's (`context`), else the selected one.
 * That order is what `refreshChatProjections` keeps when it has to cut the list.
 */
function chatsOfRead(
    chaIds: readonly (string | undefined)[],
    context: ReadAbout | undefined,
    members: ChatMemberSelector = activeChatList,
): ChatRef[] {
    if (chaIds.length === 0) return [];
    const about = context?.chatRef ?? currentChatRef();
    const visible = new Set(pluginCharacterList().map(({ chaId }) => chaId));
    const refs = chaIds.flatMap((chaId) =>
        chaId === undefined || !visible.has(chaId) ? [] : members(chaId).map(({ id }) => ({ chaId, chatId: id })),
    );
    const first = refs.findIndex(({ chaId, chatId }) => chaId === about?.chaId && chatId === about.chatId);
    return first > 0 ? [refs[first], ...refs.slice(0, first), ...refs.slice(first + 1)] : refs;
}

/**
 * Brings the held projections of `refs` (`chatsOfRead`), which a plugin read is about to return, up to the
 * chats' records. A read asks only about chats with no check in flight and none in the last
 * `MEMORY_RECHECK_WINDOW_MS`, in one request, and only a chat whose revision moved costs a projection. It
 * waits for that run and for any run already asking about its other chats, fetches included, so a read with
 * nothing due takes what is held, with no request and no wait. For a chat using another algorithm its projection
 * goes with no request, whatever the window says. A chat that is not loaded, that HypaV3 owns, or that is
 * not on the server yet is left out, and so never counts as checked. Whatever fails, a deadline included,
 * leaves the held value in place and counts as a check: this never rejects, so it never changes what the
 * read would otherwise answer or throw.
 *
 * `src/ts/process/structuredMemory.svelte.ts` supplies both reads; `src/ts/storage/chatStore.svelte.ts`
 * fences each answer through `installChatProjection`. A moved chat skipped by the projection cap keeps
 * its held memory token, so a later check still finds it moved; server tokens are not cached separately.
 */
async function refreshChatProjections(refs: readonly ChatRef[]): Promise<void> {
    try {
        const chats = refs.flatMap((ref) => {
            const state = chatProjectionState(ref);
            if (!state) return [];
            if (chatMemoryAlgorithm(state.chat) !== STRUCTURED_MEMORY_ALGORITHM) {
                installChatProjection(ref, state, null);
                return [];
            }
            return [{ ref, state }];
        });
        const now = performance.now();
        for (const [key, settled] of chatChecksSettled) {
            if (now - settled < MEMORY_RECHECK_WINDOW_MS) {
                break;
            }
            chatChecksSettled.delete(key);
        }
        const eligible = chats
            .filter(({ state }) => !state.hypaV3Owned && state.chatRevision !== null)
            .map((chat) => ({ ...chat, key: `${chat.ref.chaId}\u0000${chat.ref.chatId}` }));
        const runs = new Set(eligible.flatMap(({ key }) => chatChecksInFlight.get(key) ?? []));
        // Only the chats this run asks count as checked: one past the cut is asked by the next read.
        const asked = rotatingWindow(
            eligible.filter(({ key }) => !chatChecksInFlight.has(key) && !chatChecksSettled.has(key)),
            MEMORY_REVISION_CHATS_MAX,
            revisionCursor,
        );
        if (asked.length > 0) {
            const run = readWithDeadline(MEMORY_REFRESH_DEADLINE_MS, "The memory refresh timed out", async (signal) => {
                const read = await readStructuredMemoryRevisions(
                    asked.map(({ ref }) => ref),
                    signal,
                );
                if (read.outcome !== "ok" || signal.aborted) {
                    return;
                }
                const { revisions } = read.value;
                asked.forEach(({ ref, state }, index) => {
                    if (revisions[index] === null && pluginCharacter(ref.chaId)) {
                        installChatProjection(ref, state, null);
                    }
                });
                const moved = asked.filter(
                    ({ state }, index) => revisions[index] !== null && revisions[index] !== state.memoryRevision,
                );
                for (const { ref, state } of rotatingWindow(moved, MEMORY_PROJECTIONS_PER_READ, projectionCursor)) {
                    if (signal.aborted) {
                        return;
                    }
                    if (!pluginCharacter(ref.chaId)) continue;
                    const answer = await readStructuredMemoryProjection(ref, signal);
                    if (answer.outcome === "ok" && !signal.aborted && pluginCharacter(ref.chaId)) {
                        installChatProjection(ref, state, answer.value.hypaV3Data);
                    }
                }
            })
                .catch(() => {
                    // The deadline, an ordinary failed answer: the read goes on with what is held.
                })
                .finally(() => {
                    const settled = performance.now();
                    for (const { key } of asked) {
                        chatChecksInFlight.delete(key);
                        chatChecksSettled.delete(key);
                        chatChecksSettled.set(key, settled);
                    }
                });
            for (const { key } of asked) {
                chatChecksInFlight.set(key, run);
            }
            runs.add(run);
        }
        await Promise.all(runs);
    } catch {
        // A refresh never decides what the read answers.
    }
}

/** Re-importing chats under a stored id replaces their owner. Deletions are left to the caller. */
function checkPluginOwners(owners: ReadonlyMap<string, string>) {
    for (const [chaId, owner] of owners) {
        if (chatOwnerToken(chaId) !== owner && characterList().some((entry) => entry?.chaId === chaId)) {
            throw new PluginTargetGoneError("character");
        }
    }
}

/**
 * Runs `run` (synchronous) once the chats of `chaIds` are loaded, with them pinned from before the
 * load until it returns. A character can gain a chat (not loaded) while another one loads, so every
 * target is checked again right before `run`, and loaded again (a few rounds) when it is incomplete.
 * The targets are captured by id before the load and found again inside `run`. Setters can pass
 * owners captured before consent, so a replacement during the prompt also refuses the operation.
 *
 * A read that returns chats passes `refreshed`, the chats it returns once they are loaded, and waits for
 * their projections (`refreshChatProjections`). The targets are checked once more after that await, since
 * a collection update can add a chat to them during it, within the same rounds.
 */
async function withChatsLoaded<T>(
    chaIds: readonly (string | undefined)[],
    run: () => T,
    refreshed?: () => readonly ChatRef[],
    capturedOwners?: ReadonlyMap<string, string>,
    checkTargets?: () => void,
): Promise<T> {
    const ids = [...new Set(chaIds.filter((chaId): chaId is string => typeof chaId === "string"))];
    const owners = capturedOwners ?? new Map(ids.map((chaId) => [chaId, chatOwnerToken(chaId)]));
    const checkOwners = () => {
        checkTargets?.();
        checkPluginOwners(owners);
    };
    checkOwners();
    const releases = ids.map((chaId) => pinChats(chaId));
    try {
        let round = 0;
        let refresh = refreshed;
        for (;;) {
            const visible = ids.length ? new Set(pluginCharacterList().map(({ chaId }) => chaId)) : undefined;
            const missing = ids.filter((chaId) => visible?.has(chaId) && !chatsLoaded(chaId));
            if (missing.length > 0) {
                if (round === 3) {
                    throw new Error("The chats could not be loaded");
                }
                round += 1;
                for (const chaId of missing) {
                    if (pluginCharacter(chaId)) {
                        try {
                            await loadChats(chaId);
                        } finally {
                            checkOwners();
                        }
                    }
                }
            } else if (refresh) {
                await refreshChatProjections(refresh());
                checkOwners();
                refresh = undefined;
            } else {
                break;
            }
        }
        checkOwners();
        return run();
    } finally {
        for (const release of releases) {
            release();
        }
    }
}

/** Whether the held-store snapshot would change this JSON value by dropping an own `__proto__`. */
function needsChatSnapshot(value: unknown): boolean {
    return (
        value !== null &&
        typeof value === "object" &&
        (Object.hasOwn(value, "__proto__") || Object.values(value).some(needsChatSnapshot))
    );
}

/** Detached server copies omit sealed projections outside structured memory, without changing the cache. */
function detachedPluginChat(chat: Chat): Chat {
    if (chatMemoryAlgorithm(chat) !== STRUCTURED_MEMORY_ALGORITHM && isSealedHypaV3Data(chat.hypaV3Data)) {
        const copy = { ...chat };
        delete copy.hypaV3Data;
        return copy;
    }
    return chat;
}

const PAGE_LOAD_CONCURRENCY = 4;
const PAGE_ASSEMBLY_ATTEMPTS = 3;

const sameChatMembers = (before: readonly { id: string }[], after: readonly { id: string }[]) =>
    before.length === after.length && before.every(({ id }, index) => id === after[index].id);

/**
 * Copies a page synchronously while its selected chats are pinned. The fast path requires every
 * member held and current, so it never flushes global resource work. Fallback mode accepts held
 * state (including behind/protected chats) and loads only missing page members, at most four at
 * once. Hooks use the same loading mode. Owner and page order are rechecked after loading and
 * projection refresh, with three attempts for moving pages.
 * A fast-path miss returns undefined. Exhausting the loading attempts refuses the read. `about` orders the
 * projection refresh (`chatsOfRead`).
 */
async function withHeldChatPage<T>(
    chaId: string,
    run: () => T,
    members: ChatMemberSelector,
    load: boolean,
    about?: ReadAbout,
): Promise<{ value: T } | undefined> {
    const owner = chatOwnerToken(chaId);
    const page = () => (pluginCharacter(chaId) ? members(chaId) : []);
    const checkOwner = () => {
        if (chatOwnerToken(chaId) !== owner && characterList().some((entry) => entry?.chaId === chaId)) {
            throw new PluginTargetGoneError("character");
        }
    };
    const needsLoad = (ref: ChatRef) => !findChat(ref) || !!chatWindow(ref);
    for (let attempt = 0; attempt < PAGE_ASSEMBLY_ATTEMPTS; attempt++) {
        checkOwner();
        const selected = page();
        const refs = selected.map(({ id }) => ({ chaId, chatId: id }));
        if (!load && refs.some((ref) => needsLoad(ref) || isChatBehind(ref))) return undefined;
        const releases = refs.map(pinChat);
        try {
            const missing = refs.filter(needsLoad);
            for (let start = 0; start < missing.length; start += PAGE_LOAD_CONCURRENCY) {
                // Settle the group before releasing any pins, including when one load rejects.
                const results = await Promise.allSettled(
                    missing.slice(start, start + PAGE_LOAD_CONCURRENCY).map(ensureChatLoaded),
                );
                checkOwner();
                const failure = results.find((result) => result.status === "rejected");
                if (failure?.status === "rejected") throw failure.reason;
                if (!sameChatMembers(selected, page())) break;
            }
            checkOwner();
            if (!sameChatMembers(selected, page()) || refs.some(needsLoad)) continue;
            await refreshChatProjections(chatsOfRead([chaId], about, () => selected));
            checkOwner();
            if (!sameChatMembers(selected, page()) || refs.some(needsLoad)) continue;
            if (!load && refs.some(isChatBehind)) return undefined;
            return { value: run() };
        } finally {
            for (const release of releases) release();
        }
    }
    if (load) throw new Error("The chats could not be loaded");
    return undefined;
}

type DetachedRevisionOf = (ref: ChatRef) => string | undefined;

type SharedDetachedRead = {
    read: DetachedChatRead;
    needsSnapshot: boolean;
    /** Classification of the response body under the fallback captured before the read. */
    structured: boolean;
    /** Classification of the list entry when the read was claimed. */
    capturedStructured: boolean;
};
const detachedReadsInFlight = new Map<string, Promise<SharedDetachedRead>>();

/**
 * Claim every cold ref before dispatching one batch. Identical overlapping callers join per-ref
 * promises; epoch, owner, held revision, algorithm and cache generation separate incompatible reads.
 * Snapshot scanning and cache sizing happen once per answer. Callers retain their own assembly and
 * held-work checks, including the captured algorithm returned with every answer; rejection clears
 * only the pending entries belonging to this batch.
 */
async function readSharedDetachedChats(refs: readonly ChatRef[]): Promise<Map<ChatRef, SharedDetachedRead>> {
    const generation = detachedChatCacheGeneration();
    const epoch = getResourceEpoch();
    const claimed: {
        ref: ChatRef;
        key: string;
        owner: string;
        capturedStructured: boolean;
        promise: Promise<SharedDetachedRead>;
        resolve: (value: SharedDetachedRead) => void;
        reject: (reason: unknown) => void;
    }[] = [];
    const pending = refs.map((ref) => {
        const owner = chatOwnerToken(ref.chaId);
        const capturedStructured = chatMemoryAlgorithm(chatEntry(ref)) === STRUCTURED_MEMORY_ALGORITHM;
        const key = JSON.stringify([
            epoch,
            owner,
            ref.chaId,
            ref.chatId,
            heldChatRevision(ref),
            capturedStructured,
            generation,
        ]);
        let promise = detachedReadsInFlight.get(key);
        if (!promise) {
            let resolve!: (value: SharedDetachedRead) => void;
            let reject!: (reason: unknown) => void;
            promise = new Promise<SharedDetachedRead>((done, fail) => {
                resolve = done;
                reject = fail;
            });
            claimed.push({ ref, key, owner, capturedStructured, promise, resolve, reject });
            detachedReadsInFlight.set(key, promise);
        }
        return promise.then((value) => [ref, value] as const);
    });
    if (claimed.length > 0) {
        void (async () => {
            try {
                const reads = await readChatRefsDetached(claimed.map(({ ref }) => ref));
                const visible = new Set(pluginCharacterList().map(({ chaId }) => chaId));
                for (const { ref, owner, capturedStructured, resolve } of claimed) {
                    const read = reads.get(ref.chaId)?.get(ref.chatId) ?? "absent";
                    if (
                        typeof read !== "string" &&
                        visible.has(ref.chaId) &&
                        epoch === getResourceEpoch() &&
                        owner === chatOwnerToken(ref.chaId)
                    ) {
                        installChatTrashState(ref, read.revision, read.trashedAt);
                    }
                    const needsSnapshot = typeof read !== "string" && needsChatSnapshot(read.data);
                    const structured =
                        typeof read === "string"
                            ? capturedStructured
                            : chatMemoryAlgorithm(read.data) === STRUCTURED_MEMORY_ALGORITHM;
                    if (
                        typeof read !== "string" &&
                        !needsSnapshot &&
                        visible.has(ref.chaId) &&
                        epoch === getResourceEpoch() &&
                        owner === chatOwnerToken(ref.chaId)
                    ) {
                        rememberDetachedChat(ref, read, structured, generation);
                    }
                    resolve({ read, needsSnapshot, structured, capturedStructured });
                }
            } catch (error) {
                for (const { reject } of claimed) reject(error);
            } finally {
                for (const { key, promise } of claimed) {
                    if (detachedReadsInFlight.get(key) === promise) detachedReadsInFlight.delete(key);
                }
            }
        })();
    }
    return new Map(await Promise.all(pending));
}

/**
 * Fully held current pages copy without flushing; other reads save queued work before using any
 * unloaded server copies. Cold reads are shared across callers, keeping
 * server copies outside the chat store. Cached bodies check their separate projection on every
 * structured-memory reuse. Loaded members stay pinned and are copied in `run`'s synchronous pass.
 * Unsafe copies use held-state loading. A page loads only its members, in batches of up to four.
 * Each caller rechecks owners, local work, cache hits and membership after awaits, with a few assembly
 * attempts before held-state fallback. The optional selector names one character's page and limits
 * its reads and refreshes to those members.
 * Final synchronous assembly fences unloaded copies by the algorithm of both their read and the
 * preceding settings flush. A chat's mode change discards only its copies; a global fallback change
 * discards all detached copies. Either retries once after flushing; a second switch uses held-state
 * loading. A body whose mode disagrees with its list entry takes the held path for that ref alone.
 * A restore halt refuses every result, including fully held pages and held-state fallbacks.
 * `about` (a chat instance's chat, for a read it makes outside a hook) orders the projection
 * refreshes in place of the selected chat (`chatsOfRead`). The output listener path skips the
 * getter's flush and held projection refresh; see `withChatOutputChats`.
 */
async function withDetachedDatabaseChats<T>(
    chaIds: readonly (string | undefined)[],
    run: (detached?: ReadonlyMap<string, ReadonlyMap<string, Chat>>, revisionOf?: DetachedRevisionOf) => T,
    options: { selectMembers?: ChatMemberSelector; about?: ReadAbout; purpose?: "chatOutput" } = {},
): Promise<T> {
    const { selectMembers, about, purpose } = options;
    const ids = [...new Set(chaIds.filter((chaId): chaId is string => typeof chaId === "string"))];
    const owners = new Map(ids.map((chaId) => [chaId, chatOwnerToken(chaId)]));
    const visible = new Set<string>();
    const members: ChatMemberSelector = (chaId) => (visible.has(chaId) ? (selectMembers ?? activeChatList)(chaId) : []);
    const releases: (() => void)[] = [];
    const pinned = new Set<string>();
    const pinLoadedMembers = () => {
        for (const chaId of ids) {
            for (const { id } of members(chaId)) {
                const ref = { chaId, chatId: id };
                const key = `${chaId}\u0000${id}`;
                if (!pinned.has(key) && findChat(ref)) {
                    releases.push(pinChat(ref));
                    pinned.add(key);
                }
            }
        }
    };
    const checkOwners = () => {
        assertSaveAdmission();
        visible.clear();
        for (const character of characterList()) {
            const owner = owners.get(character.chaId);
            if (owner !== undefined && chatOwnerToken(character.chaId) !== owner) {
                throw new PluginTargetGoneError("character");
            }
            if (owner !== undefined && !isArchivedGroup(character)) visible.add(character.chaId);
        }
    };
    checkOwners();
    pinLoadedMembers();
    const refreshed = purpose === "chatOutput" ? undefined : () => chatsOfRead(ids, about, members);
    const loaded = async () => {
        checkOwners();
        if (selectMembers) {
            const result = await withHeldChatPage(
                ids[0],
                () => {
                    checkOwners();
                    return run();
                },
                members,
                true,
                about,
            );
            return result!.value;
        }
        return withChatsLoaded(
            ids,
            () => {
                checkOwners();
                return run();
            },
            refreshed,
        );
    };
    try {
        // A viewed transcript may hold a slice; plugin snapshots still require complete histories.
        for (const chaId of ids)
            for (const { id } of members(chaId)) {
                const ref = { chaId, chatId: id };
                if (chatWindow(ref)) {
                    await ensureChatLoaded(ref);
                    checkOwners();
                }
            }
        if (selectMembers) {
            const held = await withHeldChatPage(
                ids[0],
                () => {
                    checkOwners();
                    return run();
                },
                members,
                false,
                about,
            );
            checkOwners();
            if (held) return held.value;
        }
        const fallback = new Set<string>();
        const flush = async () => {
            // The job owns the flush around all listeners; `needsLoaded` checks chat work.
            if (purpose === "chatOutput") return liveFeedCurrent();
            let flushed: Awaited<ReturnType<typeof flushResources>>;
            try {
                flushed = await waitForResourceFlush(flushResources());
            } catch {
                assertSaveAdmission();
                return false;
            }
            checkOwners();
            for (const chaId of ids) {
                if (
                    [...flushed.discarded, ...flushed.refused].some(
                        (key) =>
                            key === `characters/${chaId}` ||
                            key === `chats/${chaId}` ||
                            key.startsWith(`chats/${chaId}/`),
                    )
                ) {
                    fallback.add(chaId);
                }
            }
            return true;
        };
        if (!(await flush())) return await loaded();
        const reads = new Map<string, Map<string, SharedDetachedRead>>();
        const cacheHits = new Map<string, { ref: ChatRef; hit: DetachedChatReadHit }>();
        const discardInvalidHits = () => {
            let discarded = false;
            for (const [key, { ref, hit }] of cacheHits) {
                if (detachedChatReadHitCurrent(ref, hit)) continue;
                reads.get(ref.chaId)?.delete(ref.chatId);
                forgetDetachedChat(ref, hit.entry);
                cacheHits.delete(key);
                if (members(ref.chaId).some(({ id }) => id === ref.chatId)) discarded = true;
            }
            return discarded;
        };
        const needsLoaded = (chaId: string) =>
            members(chaId).some(({ id }) => {
                const ref = { chaId, chatId: id };
                if (isChatBehind(ref)) return true;
                if (findChat(ref)) return false;
                const detached = reads.get(chaId)?.get(id);
                // A mode change gets its per-ref flush and retry at assembly (except in chatOutput,
                // which does not flush). Its pending meta write or older response revision must not
                // force all of this character's otherwise valid detached members to load.
                if (
                    purpose !== "chatOutput" &&
                    chatHydrationHold(ref) !== "held" &&
                    detached &&
                    detached.capturedStructured !==
                        (chatMemoryAlgorithm(chatEntry(ref)) === STRUCTURED_MEMORY_ALGORITHM)
                )
                    return false;
                if (chatHasUnackedWork(ref) || chatHydrationHold(ref) !== "none") return true;
                const read = detached?.read;
                if (read === "gone" || read === "absent" || read?.trashedAt != null) return true;
                const held = heldChatRevision(ref);
                return read !== undefined && held !== null && (compareRevision(read.revision, held) ?? -1) < 0;
            });
        let refreshedAlgorithm = false;
        for (let round = 0; round < 3; round++) {
            checkOwners();
            const prepared = selectMembers ? new Map(ids.map((chaId) => [chaId, members(chaId)])) : undefined;
            pinLoadedMembers();
            discardInvalidHits();
            for (const chaId of ids) {
                if (!fallback.has(chaId) && needsLoaded(chaId)) fallback.add(chaId);
            }
            if (selectMembers && fallback.size > 0) return await loaded();
            const wanted = ids.flatMap((chaId) =>
                fallback.has(chaId)
                    ? []
                    : members(chaId).flatMap(({ id }) =>
                          findChat({ chaId, chatId: id }) || reads.get(chaId)?.has(id) ? [] : [{ chaId, chatId: id }],
                      ),
            );
            const hits = await cachedDetachedChatsForRead(wanted, MEMORY_REFRESH_DEADLINE_MS);
            checkOwners();
            const missing: ChatRef[] = [];
            for (const ref of wanted) {
                if (!visible.has(ref.chaId)) continue;
                const hit = hits.get(ref);
                if (!hit || !detachedChatReadHitCurrent(ref, hit)) {
                    missing.push(ref);
                    continue;
                }
                let held = reads.get(ref.chaId);
                if (!held) reads.set(ref.chaId, (held = new Map()));
                held.set(ref.chatId, {
                    read: { revision: hit.entry.revision, trashedAt: null, data: hit.data },
                    needsSnapshot: false,
                    structured: hit.entry.structured,
                    capturedStructured: hit.entry.structured,
                });
                cacheHits.set(`${ref.chaId}\u0000${ref.chatId}`, { ref, hit });
            }
            if (missing.length > 0) {
                try {
                    const read = await readSharedDetachedChats(missing);
                    for (const [ref, chat] of read) {
                        let held = reads.get(ref.chaId);
                        if (!held) reads.set(ref.chaId, (held = new Map()));
                        held.set(ref.chatId, chat);
                        // The normal snapshot drops own __proto__ keys; raw JSON would differ.
                        if (chat.needsSnapshot) fallback.add(ref.chaId);
                    }
                } catch {
                    assertSaveAdmission();
                    return await loaded();
                }
            }
            checkOwners();
            discardInvalidHits();
            for (const chaId of ids) {
                if (!fallback.has(chaId) && needsLoaded(chaId)) fallback.add(chaId);
            }
            if (selectMembers && fallback.size > 0) return await loaded();
            pinLoadedMembers();
            const assembled = await withChatsLoaded(
                [...fallback],
                () => {
                    checkOwners();
                    const detached = new Map<string, Map<string, Chat>>();
                    let retry = discardInvalidHits();
                    const changedAlgorithms: ChatRef[] = [];
                    const loadRefs: ChatRef[] = [];
                    for (const chaId of ids) {
                        const selected = members(chaId);
                        const before = prepared?.get(chaId);
                        if (before && !sameChatMembers(before, selected)) {
                            retry = true;
                            continue;
                        }
                        if (fallback.has(chaId)) continue;
                        // This check is after every read, fallback load, and projection refresh await.
                        if (needsLoaded(chaId)) {
                            fallback.add(chaId);
                            retry = true;
                            continue;
                        }
                        const copies = new Map<string, Chat>();
                        detached.set(chaId, copies);
                        for (const { id } of selected) {
                            const ref = { chaId, chatId: id };
                            if (findChat(ref)) {
                                // Opening a chat during a detached read can install only its tail.
                                if (chatWindow(ref)) loadRefs.push(ref);
                                continue;
                            }
                            const read = reads.get(chaId)?.get(id);
                            const entry = chatEntry(ref);
                            const structured = chatMemoryAlgorithm(entry) === STRUCTURED_MEMORY_ALGORITHM;
                            if (read && read.capturedStructured !== structured) {
                                changedAlgorithms.push(ref);
                            } else if (read === undefined || typeof read.read === "string") {
                                retry = true;
                            } else if (chatMemoryMode(read.read.data) !== chatMemoryMode(entry)) {
                                // A newer body can disagree with a stale summary. Load only this ref so
                                // its own mode and projection are read together through the held path.
                                loadRefs.push(ref);
                            } else if (
                                read.structured !== structured ||
                                read.structured !==
                                    (chatMemoryAlgorithm(read.read.data) === STRUCTURED_MEMORY_ALGORITHM)
                            ) {
                                changedAlgorithms.push(ref);
                            } else {
                                copies.set(id, read.read.data);
                            }
                        }
                    }
                    if (changedAlgorithms.length > 0 || loadRefs.length > 0)
                        return { changedAlgorithms, loadRefs } as const;
                    if (retry) return undefined;
                    for (const copies of detached.values()) {
                        for (const [id, chat] of copies) {
                            // Getter tokens belong to the RPC result alone. postMessage copies the
                            // history for the guest. Output listeners get their own deep copy.
                            const projected = detachedPluginChat(chat);
                            copies.set(id, purpose === "chatOutput" || projected !== chat ? projected : { ...chat });
                        }
                    }
                    const revisionOf: DetachedRevisionOf = ({ chaId, chatId }) => {
                        const read = reads.get(chaId)?.get(chatId)?.read;
                        return typeof read === "object" ? read.revision : undefined;
                    };
                    return { value: run(detached, revisionOf) };
                },
                prepared ? () => chatsOfRead(ids, about, (chaId) => prepared.get(chaId) ?? []) : refreshed,
            );
            checkOwners();
            if (assembled && "changedAlgorithms" in assembled) {
                const changed = [...assembled.changedAlgorithms, ...assembled.loadRefs];
                for (const ref of changed) {
                    const key = `${ref.chaId}\u0000${ref.chatId}`;
                    forgetDetachedChat(ref, cacheHits.get(key)?.hit.entry);
                    reads.get(ref.chaId)?.delete(ref.chatId);
                    cacheHits.delete(key);
                }
                for (const ref of assembled.loadRefs) {
                    if (!visible.has(ref.chaId)) continue;
                    const key = `${ref.chaId}\u0000${ref.chatId}`;
                    if (!pinned.has(key)) {
                        releases.push(pinChat(ref));
                        pinned.add(key);
                    }
                    await ensureChatLoaded(ref);
                    checkOwners();
                }
                if (assembled.changedAlgorithms.length > 0) {
                    if (refreshedAlgorithm) return await loaded();
                    refreshedAlgorithm = true;
                    if (!(await flush())) return await loaded();
                    // The refreshed algorithm gets the same membership/assembly retry budget.
                    round = -1;
                }
            } else if (assembled) {
                return assembled.value;
            }
        }
        return await loaded();
    } finally {
        for (const release of releases) release();
    }
}

/**
 * A speaker snapshot follows the same revision and membership checks as a full character read.
 * Keep held projections as the tab sees them. Listeners may mutate their arguments directly, so
 * detach even the cached bodies before handing them to the listener.
 */
export async function withChatOutputChats(
    chaId: string,
    run: (copies?: ReadonlyMap<string, Chat>) => Promise<void>,
): Promise<void> {
    touchDetachedChatCache();
    try {
        return await withDetachedDatabaseChats(
            [chaId],
            (detached) => {
                const copies = detached?.get(chaId);
                return run(copies?.size ? structuredClone(copies) : undefined);
            },
            { purpose: "chatOutput" },
        );
    } finally {
        touchDetachedChatCache();
    }
}

/** Notices are shared by a plugin's main and chat instances for this session. */
const unsafeWriteNotices = new Set<string>();

/**
 * Retains `copy` as the chat's read baseline and puts its token on `copy`. The baseline aliases
 * `copy` until `rememberPluginRead` serializes it, so nothing may change `copy` before that.
 */
function rememberChatRead(owner: object, ref: ChatRef, copy: Chat, detachedRevision?: string): string {
    // Detached server bodies have no installed version provenance. In particular, loading them
    // later must never make a stale order look current.
    const held = findChat(ref);
    const chat =
        held && !chatWindow(ref)
            ? aliasedChatBaseline(ref, copy)
            : {
                  ref,
                  chat: copy,
                  version: -1,
                  owner: chatOwnerToken(ref.chaId),
              };
    const token = rememberPluginRead({
        instance: owner,
        kind: "chat",
        resourceId: ref.chatId,
        chaId: ref.chaId,
        epoch: getResourceEpoch(),
        owner: chatOwnerToken(ref.chaId),
        snapshot: {},
        summaries: false,
        membershipVersion: chatMembershipVersion(ref.chaId),
        order: [],
        chat,
        revision: held ? heldChatRevision(ref) : detachedRevision,
    });
    Object.assign(copy, { [PLUGIN_READ_TOKEN]: token });
    return token;
}

/**
 * Held bodies from withChatsCopy and the top level of each detached body are private to this
 * response. Retain each baseline before putting a read token on the corresponding copy.
 */
function rememberCharacterReads<T extends { chaId: string; chats?: Chat[] }>(
    owner: object,
    copy: T,
    summaries = false,
    revisionOf?: DetachedRevisionOf,
): T {
    const chatTokens: Record<string, string> = Object.create(null);
    if (!summaries) {
        for (const chat of copy.chats ?? []) {
            const ref = { chaId: copy.chaId, chatId: chat.id! };
            chatTokens[ref.chatId] = rememberChatRead(owner, ref, chat, revisionOf?.(ref));
        }
    }
    const snapshot = Object.fromEntries(
        Object.entries(copy).filter(
            ([key]) => !["chats", "chatPage", "chatSummaries", "reloadKeys", PLUGIN_READ_TOKEN].includes(key),
        ),
    );
    const token = rememberPluginRead({
        instance: owner,
        kind: "character",
        resourceId: copy.chaId,
        chaId: copy.chaId,
        epoch: getResourceEpoch(),
        owner: chatOwnerToken(copy.chaId),
        snapshot,
        summaries,
        membershipVersion: chatMembershipVersion(copy.chaId),
        order: activeChatList(copy.chaId).map((chat) => chat.id),
        chatTokens,
    });
    Object.assign(copy, { [PLUGIN_READ_TOKEN]: token });
    return copy;
}

type CharacterWriteRead = {
    read?: CapturedPluginRead;
    tokenSupplied: boolean;
    chats: Map<string, CapturedPluginRead>;
    knownChatIds: Set<string>;
    invalidChatIdentity: boolean;
};
type PluginWriteSafety = {
    plugin: string;
    instance: object;
    legacy: () => boolean;
    blocked: (what: string) => void;
    /** Undoes the guarded changes without a Yes and answers whether there were any. */
    leaveOut: (changes: readonly GuardedChange[]) => boolean;
    characters: Map<string, CharacterWriteRead>;
    epoch: string | undefined;
    active: () => boolean;
    result: PluginWriteResult;
    entryOwners?: ReadonlyMap<string, string>;
    storageRevision?: number;
    /** Every database read this instance still knows, and the one the handed-in object came from. */
    databaseReads: ReadonlyMap<string, PluginDatabaseRead>;
    databaseRead?: PluginDatabaseRead;
    /** What the app held at the call, for the keys that did not come from a read. */
    entryValues: Map<string, unknown>;
};

function currentPluginRead(
    safety: PluginWriteSafety,
    read: CapturedPluginRead | undefined,
    kind: "character" | "chat",
    chaId: string,
    resourceId: string,
) {
    const baseline = read?.baseline;
    return read &&
        baseline &&
        pluginReadAvailable(safety.instance, read) &&
        baseline.kind === kind &&
        baseline.chaId === chaId &&
        baseline.resourceId === resourceId &&
        baseline.epoch === getResourceEpoch() &&
        baseline.owner === chatOwnerToken(chaId)
        ? read
        : undefined;
}

/** The guarded changes of a save, without those of characters that it cannot change or bring back. */
function guardedCharacterChanges(characters: unknown, safety: PluginWriteSafety): GuardedChange[] {
    if (!Array.isArray(characters)) return [];
    const held = new Map(characterList().map((character) => [character.chaId, character]));
    return characters.flatMap((char) => {
        const stored = held.get(char?.chaId);
        if (guardedChanges("character", char, stored).length === 0) return [];
        const captured = safety.characters.get(char.chaId);
        const read = currentPluginRead(safety, captured?.read, "character", char.chaId, char.chaId);
        if (stored ? !read && !safety.legacy() : captured?.tokenSupplied) return [];
        return guardedChanges("character", char, stored, read?.baseline.snapshot);
    });
}

/** The same for a list of modules or personas. An entry handed back as `read` had it changes nothing. */
function guardedEntryChanges(key: "modules" | "personas", list: unknown, read?: PluginDatabaseRead): GuardedChange[] {
    if (!Array.isArray(list)) return [];
    const held = new Map(((settings[key] ?? []) as { id: string }[]).map((entry) => [entry.id, entry]));
    return list.flatMap((entry) => {
        const changes = guardedChanges(key === "modules" ? "module" : "persona", entry, held.get(entry?.id));
        const asRead = changes.length > 0 && read?.copy[key]?.includes(databaseValuePrint(key, [entry]).slice(1, -1));
        return asRead ? [] : changes;
    });
}

/** `db` without the guarded changes in its modules and personas that have no Yes. */
function withoutGuardedEntries(db: Record<string, unknown>, safety: PluginWriteSafety, read?: PluginDatabaseRead) {
    const kept = { ...db };
    for (const key of ["modules", "personas"] as const) {
        if (!Array.isArray(db[key])) continue;
        const list = db[key].map((entry) => (isPlainObject(entry) ? { ...entry } : entry));
        if (safety.leaveOut(guardedEntryChanges(key, list, read))) kept[key] = list;
    }
    return kept;
}

/**
 * A detached single-character read can authorize message reordering only after the loaded
 * body and its revision match the read exactly. Database and page reads supply no detached
 * revision and cannot authorize a reorder of a chat the tab held only as a summary.
 */
function chatWriteBaseline(read: CapturedPluginRead | undefined) {
    const baseline = read?.baseline.chat;
    const revision = read?.baseline.revision;
    if (!baseline || baseline.version !== -1 || !revision) return baseline;
    const { ref, chat } = baseline;
    if (heldChatRevision(ref) !== revision || isChatBehind(ref) || chatHasUnackedWork(ref)) return baseline;
    // A window can hydrate memos and oocLog after the messages, changing only the order of the keys.
    return isEqual(findChat(ref), chat) ? aliasedChatBaseline(ref, chat) : baseline;
}

/** Capture all submitted tokens before consent; subsequent reads cannot change this call's baselines. */
function captureCharacterWrite(safety: PluginWriteSafety, char: any, options?: PluginWriteOptions) {
    if (!char || typeof char !== "object") return;
    const token = options?.readToken ?? char[PLUGIN_READ_TOKEN];
    const read = capturePluginRead(safety.instance, token);
    const captured: CharacterWriteRead = {
        read,
        tokenSupplied: token !== undefined,
        chats: new Map(),
        knownChatIds: new Set(read?.baseline.order ?? []),
        invalidChatIdentity: false,
    };
    const seen = new Set<string>();
    for (const chat of Array.isArray(char.chats) ? char.chats : []) {
        if (!chat || typeof chat !== "object") continue;
        const token = chat[PLUGIN_READ_TOKEN] ?? read?.baseline.chatTokens?.[chat.id];
        const chatRead = capturePluginRead(safety.instance, token);
        if (token !== undefined && typeof chat.id === "string") captured.knownChatIds.add(chat.id);
        if (chatRead) {
            if (chatRead.kind !== "chat" || chatRead.resourceId !== chat.id || chatRead.chaId !== char.chaId)
                captured.invalidChatIdentity = true;
            else captured.chats.set(chat.id, chatRead);
        }
        if (typeof chat.id === "string" && chat.id !== "") {
            if (seen.has(chat.id)) captured.invalidChatIdentity = true;
            seen.add(chat.id);
        } else if (token !== undefined) captured.invalidChatIdentity = true;
    }
    safety.characters.set(char.chaId, captured);
}

/**
 * Compare the handed-back list with the reads the setter would merge against. Those reads
 * survive chat eviction. A missing token, changed membership or edit needs ordinary reconciliation.
 */
function unchangedCharacterChats(safety: PluginWriteSafety, chaId: string, chats: unknown): boolean {
    if (!Array.isArray(chats)) return false;
    const captured = safety.characters.get(chaId);
    const read = currentPluginRead(safety, captured?.read, "character", chaId, chaId)?.baseline;
    if (!read) return !captured?.chats.size && safety.legacy() && pluginChatsMatch(chaId, chats, new Map());
    if (read.summaries || read.membershipVersion !== chatMembershipVersion(chaId) || read.order.length !== chats.length)
        return false;
    try {
        for (const [i, id] of read.order.entries()) {
            if (chats[i]?.id !== id) return false;
            const chat = currentPluginRead(safety, captured?.chats.get(id), "chat", chaId, id)?.baseline.chat;
            if (!chat || JSON.stringify(chats[i]) !== JSON.stringify(chat.chat)) return false;
        }
        return true;
    } catch {
        // Validation still handles non-JSON values through the ordinary path.
        return false;
    }
}

/**
 * After dbWrite consent, applies to the character and owner captured at API entry. Only chat
 * reconciliation needs full bodies. The caller captures whether `chatPage` reported the hook's
 * chat and omits that value even if chats reorder during consent. Gone hook targets still throw.
 */
const setChar = async (
    context: PluginCallContext | undefined,
    char: any,
    safety: PluginWriteSafety,
    chaId: string,
    owners: ReadonlyMap<string, string>,
    reportedHookChatPage: boolean,
    archivedAtEntry: "target" | "payload" | undefined,
) => {
    const checkTarget = () => {
        const archived = archivedCharacterWrite(char, chaId);
        if (archivedAtEntry || archived) {
            throw new ArchivedPluginCharacterError("character", archivedAtEntry === "target" || archived === "target");
        }
        if (context) contextMember(context);
    };
    if (reportedHookChatPage) {
        const { chatPage: _reported, ...rest } = char;
        char = rest;
    }
    try {
        const skip = char.chats === undefined || unchangedCharacterChats(safety, chaId, char.chats);
        await withChatsLoaded(
            skip ? [] : [chaId],
            () => {
                const at = characterList().findIndex((entry) => entry?.chaId === chaId);
                if (at !== -1) applyPluginCharacter(at, char, skip ? new Set([chaId]) : undefined, safety);
            },
            undefined,
            owners,
            checkTarget,
        );
    } catch (error) {
        if (!(error instanceof ArchivedPluginCharacterError)) throw error;
        warnMutationRefused("a character", error);
        if (context && error.hiddenTarget) throw new PluginTargetGoneError("character");
        if (context) contextMember(context);
    }
};

/**
 * A `MutationValidationError` becomes a `[Plugin] Refused ...` warning and keeps the old value, so
 * later database keys can still apply. Gone-target errors and unexpected errors propagate.
 */
function warnRefused(what: string, write: () => void) {
    try {
        write();
    } catch (error) {
        warnMutationRefused(what, error);
    }
}

function warnMutationRefused(what: string, error: unknown) {
    if (!(error instanceof MutationValidationError)) throw error;
    console.warn(`[Plugin] Refused ${what}; the previous value was kept: ${error.message}`);
}

function archivedPluginEntry(char: any, groups: ReadonlySet<string>) {
    return isArchivedGroup(char) || groups.has(char?.chaId);
}

/** Capture the offending position without validating or matching any of the supplied chats. */
function archivedEntryIndex(incoming: unknown, groups?: ReadonlySet<string>): number {
    if (!Array.isArray(incoming)) return -1;
    const hidden = groups ?? archivedGroupIds();
    return incoming.findIndex((char) => archivedPluginEntry(char, hidden));
}

class ArchivedPluginCharacterError extends MutationValidationError {
    readonly hiddenTarget: boolean;

    constructor(key: string, hiddenTarget = false) {
        super(key, "group chats are archived");
        this.hiddenTarget = hiddenTarget;
    }
}

function archivedCharacterWrite(char: unknown, chaId: string | undefined): "target" | "payload" | undefined {
    const groups = archivedGroupIds();
    if (chaId !== undefined && groups.has(chaId)) return "target";
    if (archivedPluginEntry(char, groups)) return "payload";
}

/** Plugin writes keep these fields on existing chats and omit them from new chats. */
const pluginPreservedChatKeys = [
    "promptPresetId",
    "modelPresetId",
    "bindedPersona",
    "bindingReview",
    "memos",
    "characterVersionId",
] as const;

function withoutPluginPreservedChatKeys(fields: Record<string, unknown>) {
    if (!Array.isArray(fields.chats)) return fields;
    const chats = fields.chats.map((chat) => {
        const copy: Chat = { ...chat };
        for (const key of pluginPreservedChatKeys) delete copy[key];
        return copy;
    });
    return { ...fields, chats };
}

/** Applies character fields and chat diffs only to the captured identity; no structural replacements. */
function applyPluginCharacter(
    index: number,
    char: any,
    unchangedChats: ReadonlySet<string> = new Set(),
    safety: PluginWriteSafety,
    input: "single" | "checked-list" = "single",
) {
    warnRefused("a character", () => {
        if (!safety.active() || safety.epoch !== getResourceEpoch()) return;
        const current = characterList()[index];
        if (!current || !char || typeof char !== "object" || char.chaId !== current.chaId) {
            throw new MutationValidationError("character", "the supplied chaId does not match the captured target");
        }
        const captured = safety.characters.get(current.chaId);
        if (captured?.invalidChatIdentity) {
            throw new MutationValidationError("chats", "a supplied chat identity does not match its read");
        }
        const read = currentPluginRead(safety, captured?.read, "character", current.chaId, current.chaId);
        const legacy = safety.legacy();
        if (input === "single") checkCharacterInput(char);
        if (!read && !legacy) {
            safety.blocked(`character ${current.chaId}: a valid, unused read token is required`);
            if (!Array.isArray(char.chats)) return;
        }
        // Turning the character's memory on counts (`supaMemoryOnCount`): it voids every chat's
        // "don't ask again" answer to the no-memory trim question (the sidebar's per-chat toggle,
        // `setChatMemoryEnabled`, clears only its own chat's answer). The stored count is kept
        // otherwise: the plugin's copy (stale, missing, or changed) never replaces it.
        // Chats have passed input validation and belong to the separate reconciliation below.
        const {
            chats,
            chatPage,
            supaMemoryOnCount: _theirs,
            remoteMedia: _answers,
            lastInteraction: _derived,
            chatSummaries: _summaries,
            ...fields
        } = char;
        // Snapshots expose derived chat activity. A same-character round trip keeps the frozen
        // legacy value exactly as stored, including its absence.
        if (Object.hasOwn(current, "lastInteraction")) {
            fields.lastInteraction = current.lastInteraction;
        }
        // Only the person says which servers a card may load files from.
        if (current.remoteMedia !== undefined) fields.remoteMedia = current.remoteMedia;
        if (fields.supaMemory && !current.supaMemory) {
            fields.supaMemoryOnCount = supaMemoryOnCount(current) + 1;
        } else if (current.supaMemoryOnCount !== undefined) {
            fields.supaMemoryOnCount = current.supaMemoryOnCount;
        }
        const leftOut =
            (read || legacy) && safety.leaveOut(guardedChanges("character", fields, current, read?.baseline.snapshot));
        const fieldResult = read
            ? reconcileCharacterFields(read.baseline.snapshot, fields, index)
            : { applied: legacy && replaceCharacterFields(fields, index), conflicts: [] as string[] };
        safety.result.applied ||= fieldResult.applied;
        for (const field of fieldResult.conflicts)
            safety.blocked(`character ${current.chaId}.${field}: concurrent edit`);
        let chatConflict = false;
        if (read?.baseline.summaries && Array.isArray(chats) && !legacy) {
            chatConflict = true;
            safety.blocked(`character ${current.chaId}: summary reads do not authorize chat writes`);
        } else if (Array.isArray(chats) && !unchangedChats.has(current.chaId)) {
            reconcileCharacterChats(
                current.chaId,
                chats,
                typeof chatPage === "number" ? chatPage : undefined,
                (ref) =>
                    chatWriteBaseline(
                        currentPluginRead(safety, captured?.chats.get(ref.chatId), "chat", ref.chaId, ref.chatId),
                    ),
                pluginPreservedChatKeys,
                {
                    strict: !legacy,
                    membershipVersion: read?.baseline.summaries ? undefined : read?.baseline.membershipVersion,
                    knownChatIds: captured?.knownChatIds,
                    onConflict: (field) => {
                        chatConflict = true;
                        safety.blocked(`chat ${current.chaId}.${field}`);
                    },
                    onSettled: (ref) => {
                        safety.result.applied = true;
                        const settled = captured?.chats.get(ref.chatId);
                        if (settled) consumePluginRead(settled);
                    },
                },
            );
        } else if (typeof chatPage === "number" && Number.isInteger(chatPage) && chatPage >= 0) {
            // An unchanged list names the chat by its own entry: a chat trashed in another tab while the
            // write waited (a consent prompt) shifts the active positions, not the list the plugin read.
            // `selectChat` refuses an id that is no longer active. A page with no list is an active position.
            const named = Array.isArray(chats) ? chats[chatPage] : undefined;
            const id = Array.isArray(chats)
                ? named && typeof named === "object" && typeof named.id === "string"
                    ? named.id
                    : undefined
                : chatMemberPage(current.chaId, chatPage, chatPage + 1)[0]?.id;
            if (id !== undefined) selectChat(current.chaId, id, index);
        }
        if (read && fieldResult.applied && fieldResult.conflicts.length === 0 && !chatConflict && !leftOut) {
            consumePluginRead(read);
            if (unchangedChats.has(current.chaId))
                for (const chatRead of captured?.chats.values() ?? []) consumePluginRead(chatRead);
        }
    });
}

/**
 * Applies a whole character list a plugin hands back. The list is checked first and refused as a
 * whole (nothing changes) when an entry is malformed, or when two entries share a `chaId` or are one
 * object (they would become two characters sharing one set of chats). Then characters matched by
 * `chaId` go through `applyPluginCharacter`, new ones are appended (prepared by `prepareNewCharacter`
 * before the list changes, their chats saved with them). Omitted characters stay unless the plugin
 * has `allowLegacyUnsafeWrites`. Even then, `removeCharacters` only receives non-generating characters
 * whose owner token still matches the one captured at entry. Archived groups always stay.
 * Membership and existing positions are indexed once. New characters append in one batch
 * after existing updates, repairing the order once when any were added. The mirror keeps its order.
 * Entries marked as having unchanged chats still pass all validation and apply their character
 * fields and numeric `chatPage`, without reconciling chats.
 */
function applyPluginCharacters(
    incoming: unknown,
    vanished: ReadonlySet<string> = new Set(),
    unchangedChats: ReadonlySet<string> = new Set(),
    safety: PluginWriteSafety,
) {
    requireArray("characters", incoming);
    const groups = archivedGroupIds();
    const archived = archivedEntryIndex(incoming, groups);
    if (archived !== -1) throw new ArchivedPluginCharacterError(`characters[${archived}]`);
    const checked = Array.from(incoming, (char, i) => {
        checkCharacterInput(char, `characters[${i}]`);
        return char;
    });
    const checkedIds = checked
        .map((char) => char.chaId)
        .filter((id): id is string => typeof id === "string" && id !== "");
    const checkedIdSet = new Set(checkedIds);
    if (checkedIdSet.size !== checkedIds.length || new Set(checked).size !== checked.length) {
        throw new MutationValidationError("characters", "duplicate chaId values (or one object listed twice)");
    }
    // The whole list is checked first; then an entry whose existing character was deleted while its
    // chats loaded (`vanished`, captured before the load) is skipped, never turned into a creation.
    if ([...vanished].some((chaId) => checkedIdSet.has(chaId))) {
        console.warn("[Plugin] Skipped characters that were deleted while their chats loaded");
    }
    const presentIds = new Set(characterList().map((char) => char.chaId));
    const entries = checked.filter((char) => {
        const id = char.chaId as string;
        if (vanished.has(id)) return false;
        if (presentIds.has(id) && safety.entryOwners && !safety.entryOwners.has(id)) {
            safety.blocked(`character ${id}: its identity appeared after the write started`);
            return false;
        }
        if (!presentIds.has(id) && safety.characters.get(id)?.tokenSupplied) {
            safety.blocked(`character ${id}: a deleted read target cannot be recreated`);
            return false;
        }
        return true;
    });
    const ids = checkedIds.filter((chaId) => !vanished.has(chaId));
    const kept = new Set(ids);
    const characters = characterList();
    const existing = characters.map((character) => character?.chaId);
    const existingIds = new Set(existing);
    const positions = new Map(existing.map((chaId, index) => [chaId, index]));
    // Every new character is prepared (checked, normalized, its creation steps done) before the list
    // changes, so an entry refused there leaves the whole list unapplied.
    const reservedIds = new Set(existingIds);
    const prepared = new Map(
        entries.flatMap((char, i) => {
            if (typeof char.chaId === "string" && existingIds.has(char.chaId)) return [];
            const { chatSummaries: _summaries, remoteMedia: _answers, ...fields } = char;
            safety.leaveOut(guardedChanges("character", fields));
            const ready = prepareNewCharacter(withoutPluginPreservedChatKeys(fields), `characters[${i}]`);
            if (reservedIds.has(ready.chaId)) {
                throw new MutationValidationError("characters", `a character with chaId ${ready.chaId} already exists`);
            }
            reservedIds.add(ready.chaId);
            return [[char, ready] as const];
        }),
    );
    for (const char of entries) {
        if (!prepared.has(char)) {
            applyPluginCharacter(
                positions.get(char.chaId as string) ?? -1,
                char,
                unchangedChats,
                safety,
                "checked-list",
            );
        }
    }
    addPreparedCharacters([...prepared.values()]);
    safety.result.applied ||= prepared.size > 0;
    const removals: string[] = [];
    for (const chaId of existing) {
        if (typeof chaId !== "string" || groups.has(chaId) || kept.has(chaId)) {
            continue;
        }
        if (isCharacterGenerating(chaId)) {
            console.warn("[Plugin] Kept a character that is generating a reply; its removal was skipped");
            continue;
        }
        if (!safety.legacy()) {
            safety.blocked(`omitted character ${chaId}: implicit deletion is disabled`);
            continue;
        }
        if (safety.entryOwners?.get(chaId) !== chatOwnerToken(chaId)) continue;
        removals.push(chaId);
    }
    if (removeCharacters(removals).length) safety.result.applied = true;
}

/**
 * Legacy `getArg`/`setArg` only address this plugin's own `<pluginName>::<key>` entries.
 * Cross-plugin or malformed keys log a warning and return without reading or mutating anything.
 */
const parseOwnLegacyArg = (ownerName: string, method: "getArg" | "setArg", arg: string): string | undefined => {
    if (typeof arg !== "string") {
        console.warn(`[Plugin] Refused ${method} for non-string key; plugins may only access their own arguments.`);
        return undefined;
    }
    const separator = arg.indexOf("::");
    if (separator === -1) {
        console.warn(`[Plugin] Refused ${method} for ${arg}; expected "${ownerName}::<key>".`);
        return undefined;
    }
    const targetPlugin = arg.slice(0, separator);
    const realArg = arg.slice(separator + 2);
    if (targetPlugin !== ownerName || !realArg) {
        console.warn(`[Plugin] Refused ${method} for ${arg}; plugins may only access their own arguments.`);
        return undefined;
    }
    return realArg;
};

const getOwnArg = (ownerName: string, arg: string) => {
    const realArg = parseOwnLegacyArg(ownerName, "getArg", arg);
    if (realArg === undefined) return undefined;
    return pluginArgumentValue(
        settings.plugins.find((plugin) => plugin.name === ownerName),
        realArg,
    );
};

const setOwnArg = (ownerName: string, arg: string, value: string | number) => {
    const realArg = parseOwnLegacyArg(ownerName, "setArg", arg);
    if (realArg === undefined) return;
    warnRefused(`the argument ${arg}`, () => setPluginArgument(ownerName, realArg, value));
};

// The six helpers below write to the registry of the calling instance (`PluginInstanceRecord.hooks`).
// A plugin names a script handler without the `edit` prefix (`"input"`, `"output"`, ...), whatever
// the `ScriptMode` type spells. Each reports its change (`chatInstancesChanged`): what a main
// instance and its chat instances have registered decides whether a chat instance is ready.
const addRisuScriptHandler = (hooks: PluginHookSets, name: ScriptMode, func: EditFunction) => {
    if (hooks["edit" + name]) {
        hooks["edit" + name].add(func);
        chatInstancesChanged();
    } else {
        throw `script handler named ${name} not found`;
    }
};

const removeRisuScriptHandler = (hooks: PluginHookSets, name: ScriptMode, func: EditFunction) => {
    if (hooks["edit" + name]) {
        hooks["edit" + name].delete(func);
        chatInstancesChanged();
    } else {
        throw `script handler named ${name} not found`;
    }
};

const addRisuReplacer = (hooks: PluginHookSets, name: string, func: ReplacerFunction) => {
    if (hooks["replacer" + name]) {
        hooks["replacer" + name].add(func);
        chatInstancesChanged();
    } else {
        throw `replacer handler named ${name} not found`;
    }
};

const removeRisuReplacer = (hooks: PluginHookSets, name: string, func: ReplacerFunction) => {
    if (hooks["replacer" + name]) {
        hooks["replacer" + name].delete(func);
        chatInstancesChanged();
    } else {
        throw `replacer handler named ${name} not found`;
    }
};

const addRisuChatListener = (hooks: PluginHookSets, mode: string, func: ChatOutputListener) => {
    if (mode === "output") {
        hooks.chatOutput.add(func);
        chatInstancesChanged();
    } else {
        throw `chat listener mode ${mode} not found`;
    }
};

const removeRisuChatListener = (hooks: PluginHookSets, mode: string, func: ChatOutputListener) => {
    if (mode === "output") {
        hooks.chatOutput.delete(func);
        chatInstancesChanged();
    } else {
        throw `chat listener mode ${mode} not found`;
    }
};

/** Keys applied after the others, in this order, because they refer to what the others set. */
const lateKeys = ["characterOrder", "selectedPersona"];

/**
 * The keys of a plugin's database object in the order they are applied, whatever the object's key
 * order: `pluginCustomStorage` before individual custom keys so those edits override the snapshot,
 * `characterOrder` after `characters` (each added or removed character repairs the order, which
 * would drop the ids of characters the same call adds later), and `selectedPersona` last, so its index
 * is resolved against the persona list the same call sets (it selects on this client only).
 */
function pluginKeyOrder(newDb: Record<string, unknown>): string[] {
    const keys = Object.keys(newDb).filter((key) => key !== "pluginCustomStorage" && !lateKeys.includes(key));
    if (Object.hasOwn(newDb, "pluginCustomStorage")) keys.unshift("pluginCustomStorage");
    return [...keys, ...lateKeys.filter((key) => Object.hasOwn(newDb, key))];
}

/** Selects the persona at an index of the persona list, on this client only. */
function selectPersonaAt(index: unknown) {
    const persona = typeof index === "number" ? settings.personas?.[index] : undefined;
    if (typeof persona?.id !== "string") {
        throw new MutationValidationError("selectedPersona", "no persona at this index");
    }
    selectPersona(persona.id);
}

/** Database keys whose writes have their own check: read tokens, the installed script and the storage revision. */
const selfCheckedDbKeys = ["characters", "plugins", "pluginCustomStorage"];
const settingsDbKeys = () => allowedDbKeys.filter((key) => !selfCheckedDbKeys.includes(key));

/**
 * Read the same owner a database key writes, keeping forwarded roots on the captured presets. The selected persona
 * is its id: its index moves with the list. It is the client's, also while the open chat has one of its own.
 */
function pluginDatabaseValue(key: string, scope: PresetScope): unknown {
    if (key === "selectedPersona") return tabPersonaRecord()?.id;
    if (allowedDbKeys.includes(key)) {
        return isForwardedPresetRoot(key) ? readPresetFieldOf(scope, key) : readSettingsRoot(key);
    }
    const storage = settings.pluginStorage;
    return storage && Object.hasOwn(storage, key) ? storage[key] : undefined;
}

/** What a later save of `result`, a read of `keys`, is compared with. */
function pluginDatabaseRead(
    result: Record<string, unknown>,
    keys: readonly string[],
    { presetId, modelPresetId }: PresetScope,
): PluginDatabaseRead {
    const scope = { presetId, modelPresetId };
    const copy = Object.fromEntries(keys.map((key) => [key, databaseValuePrint(key, result[key])]));
    // Some values reach the plugin in another form, such as the persona's index. The two lists, the largest, do not.
    const appPrint = (key: string) =>
        isMergedDatabaseList(key) ? copy[key] : databaseValuePrint(key, pluginDatabaseValue(key, scope));
    const app = Object.fromEntries(keys.map((key) => [key, appPrint(key)]));
    return { scope, copy, app, persona: tabPersonaRecord()?.id };
}

/**
 * Runs a write of this plugin. To its database reads that is no newer edit, so a plugin can change a setting for a
 * while and put back what it read. Lists merged by entry are left out: a read from before must not take away the
 * entry that another save of the plugin added.
 */
function ownDatabaseWrite(
    reads: ReadonlyMap<string, PluginDatabaseRead>,
    scopeOf: (key: string) => PresetScope,
    write: () => void,
) {
    const printOf = (key: string) => databaseValuePrint(key, pluginDatabaseValue(key, scopeOf(key)));
    // All of them: writing characters, modules or personas can change the order, the enabled modules or the selection.
    const keys = settingsDbKeys().filter((key) => !isMergedDatabaseList(key));
    const before = new Map(keys.map((key) => [key, printOf(key)]));
    write();
    for (const [key, held] of before) {
        const { presetId, modelPresetId } = scopeOf(key);
        const now = printOf(key);
        for (const { app, scope } of reads.values()) {
            const samePresets = scope.presetId === presetId && scope.modelPresetId === modelPresetId;
            if (app[key] === held && (samePresets || !isForwardedPresetRoot(key))) app[key] = now;
        }
    }
}

/**
 * The keys of `newDb` a plugin's save writes, with their values. Nothing waits after this, so one comparison covers
 * the time since the plugin's read and every wait of the save. Where the app holds something newer, a key handed
 * back as it was read is left out, a list merges by entry, and any other key is refused as a conflict. A key
 * without a read is compared with the value at the call and never merges: what the plugin changed is unknown.
 */
function settledDatabaseKeys(newDb: Record<string, unknown>, scope: PresetScope, safety: PluginWriteSafety) {
    const { databaseRead: read, entryValues } = safety;
    const settled = { ...newDb };
    const changedSinceCall = (key: string) =>
        !isEqual(plainClone(pluginDatabaseValue(key, scope)), entryValues.get(key));
    const personas = read && Object.hasOwn(read.copy, "personas") ? newDb.personas : undefined;
    const asRead = (key: string) => databaseValuePrint(key, newDb[key]) === read?.copy[key];
    // The plugin left the persona index and the list it counts in alone: it means the persona selected at the read.
    const samePersona = asRead("selectedPersona") && (!Object.hasOwn(newDb, "personas") || asRead("personas"));
    for (const key of Object.keys(newDb).filter((key) => !selfCheckedDbKeys.includes(key))) {
        const known = read && Object.hasOwn(read.copy, key) ? read : undefined;
        const current = pluginDatabaseValue(key, known?.scope ?? scope);
        // Without the plugin's own list a persona index counts in the list there was at the call.
        const otherList =
            key === "selectedPersona" && !samePersona && !Array.isArray(personas) && changedSinceCall("personas");
        const newer = known ? databaseValuePrint(key, current) !== known.app[key] : changedSinceCall(key);
        if (!newer && !otherList) continue;
        const incoming = databaseValuePrint(key, newDb[key]);
        const unchanged = known && [known.copy[key], databaseValuePrint(key, current)].includes(incoming);
        // A preset that is gone refuses the whole call instead.
        if (!unchanged && isForwardedPresetRoot(key) && missingPresetTarget(known?.scope ?? scope, [key])) continue;
        const merged =
            known && !unchanged ? mergeDatabaseList(key, known.copy[key], plainClone(current), newDb[key]) : null;
        if (merged) settled[key] = merged;
        else delete settled[key];
        // Nothing the plugin wanted was refused.
        if (unchanged) safety.result.applied = true;
        if (unchanged || merged) continue;
        warnMutationRefused(
            `the database key ${key}`,
            new MutationValidationError(key, `changed since the plugin ${known ? "read it" : "asked to write it"}`),
        );
        if (!safety.result.conflicts.includes(key)) safety.result.conflicts.push(key);
    }
    const ownList = Array.isArray(personas) && settled.personas !== personas ? personas : undefined;
    if ((samePersona || ownList) && Object.hasOwn(settled, "selectedPersona")) {
        // The index names a persona of the plugin's list or read, which is not the list that is left.
        const id = samePersona ? read?.persona : ownList?.[settled.selectedPersona as number]?.id;
        const list = (settled.personas ?? settings.personas) as { id?: string }[];
        settled.selectedPersona = list.findIndex((persona) => persona?.id === id);
    }
    return settled;
}

/** Takes the values typed into other plugins, and what those stored, out of a database read. */
function hideOtherPluginSettings(name: string, read: Record<string, unknown>) {
    for (const row of (read.plugins ?? []) as RisuPlugin[]) if (row.name !== name) row.realArg = {};
    const storage = read.pluginCustomStorage as Record<string, unknown> | undefined;
    if (storage && Object.hasOwn(storage, OWNED_PLUGIN_STORAGE_KEY))
        storage[OWNED_PLUGIN_STORAGE_KEY] = ownPluginStorageEntries(name, storage[OWNED_PLUGIN_STORAGE_KEY]);
}

/**
 * Applies one key of a plugin's database object through the mutation that owns it: the collections
 * (`characters`, `personas`, `modules`, `enabledModules`, `characterOrder`, `plugins`,
 * `pluginCustomStorage`), the persona selection, the settings keys of `allowedDbKeys` (a section
 * field, or a forwarded preset/profile root), and any other key into the top level of
 * `pluginCustomStorage`. Only the full setter passes `plugins`: the plugins the user confirmed,
 * added or updated by name.
 * Character reconciliation keeps the mirror's order and appends new entries (`applyPluginCharacters`).
 * `src/ts/storage/pluginStorageStore.svelte.ts` owns the storage writes. Model roots (`maxContext`,
 * `seperateModels`, `seperateModelsForAxModels`) reach `writeModelRoot` through `updateSettings` in
 * `src/ts/storage/collectionStore.svelte.ts`; a refused model-root value warns `[Settings] Refused ...`.
 */
function applyPluginKey(
    key: string,
    value: unknown,
    scope: PresetScope,
    vanished: ReadonlySet<string> = new Set(),
    unchangedChats: ReadonlySet<string> = new Set(),
    safety: PluginWriteSafety,
    expectedPluginScripts?: ReadonlyMap<string, string | null>,
) {
    switch (key) {
        case "characters":
            return applyPluginCharacters(value, vanished, unchangedChats, safety);
        case "personas":
            return setPersonas(value);
        case "modules":
            return setModules(value);
        case "enabledModules":
            return setEnabledModules(value);
        case "characterOrder":
            return setCharacterOrder(pluginCharacterOrder(value));
        case "plugins":
            for (const plugin of value as RisuPlugin[]) {
                const { allowLegacyUnsafeWrites: _untrusted, ...incoming } = plugin;
                const existing = settings.plugins?.find((entry) => entry.name === incoming.name);
                // The plugin read the row of another plugin without its values.
                if (existing && incoming.realArg && incoming.name !== safety.plugin)
                    incoming.realArg = { ...existing.realArg, ...incoming.realArg };
                if (
                    existing &&
                    existing.script !== incoming.script &&
                    (incoming.realArg !== undefined || incoming.arguments !== undefined)
                )
                    incoming.realArg = preservePluginArguments(incoming, existing);
                if (
                    expectedPluginScripts?.has(incoming.name) &&
                    (existing?.script ?? null) !== expectedPluginScripts.get(incoming.name)
                ) {
                    warnMutationRefused(
                        "the database key plugins",
                        new MutationValidationError(
                            "plugins",
                            `${incoming.name} changed during installation confirmation`,
                        ),
                    );
                    if (!safety.result.conflicts.includes("plugins")) safety.result.conflicts.push("plugins");
                    continue;
                }
                upsertPlugin(
                    existing?.allowLegacyUnsafeWrites === undefined
                        ? incoming
                        : {
                              ...incoming,
                              allowLegacyUnsafeWrites: existing.allowLegacyUnsafeWrites,
                          },
                );
            }
            return;
        case "selectedPersona":
            return selectPersonaAt(value);
    }
    if (key === "pluginCustomStorage" || !allowedDbKeys.includes(key)) {
        // The entries of other plugins stay as they are stored. A read leaves them out.
        const keepOthers = (entries: unknown) => {
            const { merged, refused } = mergeOwnPluginStorageEntries(safety.plugin, entries);
            if (refused) safety.result.conflicts.push(OWNED_PLUGIN_STORAGE_KEY);
            return merged;
        };
        const whole = key === "pluginCustomStorage" ? (value as Record<string, unknown> | undefined) : undefined;
        if (key === OWNED_PLUGIN_STORAGE_KEY) value = keepOthers(value);
        else if (whole && Object.hasOwn(whole, OWNED_PLUGIN_STORAGE_KEY))
            value = { ...whole, [OWNED_PLUGIN_STORAGE_KEY]: keepOthers(whole[OWNED_PLUGIN_STORAGE_KEY]) };
        try {
            if (key === "pluginCustomStorage") replacePluginCustomStorage(value, safety.storageRevision);
            else setPluginCustomValue(key, value, safety.storageRevision);
        } catch (error) {
            if (error instanceof MutationValidationError) safety.result.conflicts.push(key);
            throw error;
        }
        // Each storage write advances the revision immediately, even inside batchRecordWrites.
        // Carry only successful writes forward within this synchronous call. A blind write stays blind.
        if (safety.storageRevision !== undefined) safety.storageRevision = pluginStorageRevision();
        return;
    }
    // Validation stays in the mutation module; model roots then use `writeModelRoot` with this
    // captured scope, including its unchanged-value check before matching profiles.
    updateSettings({ [key]: value }, scope);
    if ((SECTION_FIELDS.ui as readonly string[]).includes(key)) applyDisplaySettings();
}

/**
 * Both database setters: the lite setter has already dropped `plugins`, and the full setter holds
 * only the plugins its install handler confirmed. Newer values stay (`settledDatabaseKeys`). Each key is
 * applied on its own, so a refused value (warned about) keeps that key's previous value and the other keys
 * still apply. Forwarded preset keys use the presets they were read from, else the captured scope. Before any
 * key applies, a missing preset needed by those keys refuses the entire call: `PluginTargetGoneError` inside a
 * hook (`context`), `MutationTargetGoneError` otherwise.
 * With no forwarded preset keys, missing presets do not refuse the call. Unexpected errors reach the plugin.
 */
function applyPluginDatabase(
    newDb: Record<string, unknown>,
    context: PluginCallContext | undefined,
    scope: PresetScope,
    vanished: ReadonlySet<string> = new Set(),
    unchangedChats: ReadonlySet<string> = new Set(),
    safety: PluginWriteSafety,
    expectedPluginScripts?: ReadonlyMap<string, string | null>,
) {
    if (!safety.active() || safety.epoch !== getResourceEpoch()) return;
    const { databaseRead: read } = safety;
    const scopeOf = (key: string) => (read && Object.hasOwn(read.copy, key) ? read.scope : scope);
    // The first pass lets the rest of such an entry merge. The second one decides: a print of the read proves nothing.
    newDb = withoutGuardedEntries(newDb, safety, read);
    const settled = withoutGuardedEntries(settledDatabaseKeys(newDb, scope, safety), safety);
    for (const key of Object.keys(settled).filter((key) => allowedDbKeys.includes(key) && isForwardedPresetRoot(key))) {
        const { presetId, modelPresetId } = scopeOf(key);
        const missing = missingPresetTarget(scopeOf(key), [key]);
        if (missing === undefined) continue;
        if (context) {
            throw new PluginTargetGoneError(missing);
        }
        throw new MutationTargetGoneError(`${missing} ${missing === "preset" ? presetId : modelPresetId}`);
    }
    // One queued write per settings record the call changed (`records.svelte.ts`).
    const apply = () => {
        for (const key of pluginKeyOrder(settled)) {
            warnRefused(`the database key ${key}`, () => {
                applyPluginKey(
                    key,
                    settled[key],
                    scopeOf(key),
                    vanished,
                    unchangedChats,
                    safety,
                    expectedPluginScripts,
                );
                if (key !== "characters") safety.result.applied = true;
                if (!read || !Object.hasOwn(read.copy, key)) return;
                read.copy[key] = databaseValuePrint(key, newDb[key]);
                // A merged list has entries the plugin does not know of, so its next save has to merge again.
                const merged = isMergedDatabaseList(key) && settled[key] !== newDb[key];
                read.app[key] = merged ? "" : databaseValuePrint(key, pluginDatabaseValue(key, scopeOf(key)));
                if (key === "selectedPersona") read.persona = tabPersonaRecord()?.id;
            });
        }
    };
    ownDatabaseWrite(safety.databaseReads, scopeOf, () => batchRecordWrites(apply));
}

/** The existing characters targeted by a plugin's `characters` list. */
function charactersReconciled(newDb: Record<string, unknown>): string[] {
    const incoming = newDb && typeof newDb === "object" ? newDb.characters : undefined;
    if (!Array.isArray(incoming)) {
        return [];
    }
    const existing = new Set(pluginCharacterList().map((character) => character?.chaId));
    return incoming
        .map((char) => (char && typeof char === "object" ? (char as { chaId?: unknown }).chaId : undefined))
        .filter((chaId): chaId is string => typeof chaId === "string" && existing.has(chaId));
}

/** Which existing targets left the list after capture, including during consent or chat loading. */
function vanishedOf(targets: readonly string[]): Set<string> {
    const present = new Set(pluginCharacterList().map((character) => character?.chaId));
    return new Set(targets.filter((chaId) => !present.has(chaId)));
}

/**
 * Exact ordered JSON equality with held chats or still-valid detached copies; failures require loading.
 * Rechecks reuse earlier equality for immutable cached copies, but always compare loaded chats again.
 */
function pluginChatsMatch(
    chaId: string,
    incoming: unknown,
    hits: Map<string, DetachedChatCacheHit>,
    recheck = false,
): boolean {
    try {
        const members = activeChatList(chaId);
        if (!Array.isArray(incoming) || incoming.length !== members.length) return false;
        for (let i = 0; i < members.length; i++) {
            const { id } = members[i];
            if (incoming[i]?.id !== id) return false;
            const ref = { chaId, chatId: id };
            let held = findChat(ref);
            if (held) {
                // Reconciliation snapshots drop own __proto__ keys, so raw equality is not enough.
                if (needsChatSnapshot(held)) return false;
            } else {
                if (chatHasUnackedWork(ref) || chatHydrationHold(ref) !== "none" || isChatBehind(ref)) return false;
                const remembered = hits.get(id);
                const hit = remembered ?? cachedDetachedChat(ref);
                if (!hit || !detachedChatCacheHitCurrent(ref, hit)) return false;
                // Neither this cached copy nor the host's incoming clone changed since their comparison.
                if (recheck && remembered) continue;
                hits.set(id, hit);
                held = detachedPluginChat(hit.entry.data);
            }
            if (JSON.stringify(incoming[i]) !== JSON.stringify(held)) return false;
        }
        return true;
    } catch {
        // Cycles, BigInts, and other values that cannot be compared still take the ordinary path.
        return false;
    }
}

/** Chats unchanged at entry must stay untouched even if a live edit arrives during consent. */
function captureUnchangedPluginChats(newDb: Record<string, unknown>, owners: ReadonlyMap<string, string>) {
    const unchanged = new Set<string>();
    for (const char of Array.isArray(newDb?.characters) ? newDb.characters : []) {
        if (!char || !owners.has(char.chaId)) continue;
        if (pluginChatsMatch(char.chaId, char.chats, new Map())) {
            unchanged.add(char.chaId);
        } else {
            unchanged.delete(char.chaId);
        }
    }
    return unchanged;
}

/**
 * Both database setters skip chats unchanged at entry, omitted chats and exact chat round trips. Loaded matches stay
 * pinned while other characters load; targets and owners captured before consent are required.
 * All matches and original owners are checked synchronously
 * before applying. A changed match falls back once to loading targets that supply chats before any key applies.
 */
async function applyPluginDatabaseWithChats(
    newDb: Record<string, unknown>,
    context: PluginCallContext | undefined,
    scope: PresetScope,
    targets: readonly string[],
    owners: ReadonlyMap<string, string>,
    unchangedChats: ReadonlySet<string>,
    safety: PluginWriteSafety,
    expectedPluginScripts?: ReadonlyMap<string, string | null>,
) {
    if (!Object.hasOwn(newDb, "characters")) {
        applyPluginDatabase(newDb, context, scope, undefined, undefined, safety, expectedPluginScripts);
        return;
    }
    const releases: (() => void)[] = [];
    const checkTargets = () => {
        const archived = archivedEntryIndex(newDb.characters);
        if (archived !== -1) throw new ArchivedPluginCharacterError(`characters[${archived}]`);
    };
    try {
        checkTargets();
        checkPluginOwners(owners);
        const matches = new Map<string, { chats: unknown; hits: Map<string, DetachedChatCacheHit> }>();
        const omitted = new Set(unchangedChats);
        for (const char of Array.isArray(newDb?.characters) ? newDb.characters : []) {
            if (!char || !owners.has(char.chaId)) continue;
            if (unchangedChats.has(char.chaId)) continue;
            if (char.chats === undefined) {
                omitted.add(char.chaId);
                matches.delete(char.chaId);
                continue;
            }
            omitted.delete(char.chaId);
            const hits = new Map<string, DetachedChatCacheHit>();
            if (pluginChatsMatch(char.chaId, char.chats, hits)) {
                matches.set(char.chaId, { chats: char.chats, hits });
            } else {
                matches.delete(char.chaId);
            }
        }
        const chatTargets = targets.filter((chaId) => !omitted.has(chaId));
        const loading = chatTargets.filter((chaId) => !matches.has(chaId));
        for (const chaId of matches.keys()) {
            for (const { id } of activeChatList(chaId)) {
                const ref = { chaId, chatId: id };
                if (findChat(ref)) releases.push(pinChat(ref));
            }
        }
        const applied = await withChatsLoaded(
            loading,
            () => {
                const vanished = vanishedOf(targets);
                for (const [chaId, { chats, hits }] of matches) {
                    if (!vanished.has(chaId) && !pluginChatsMatch(chaId, chats, hits, true)) return false;
                }
                applyPluginDatabase(
                    newDb,
                    context,
                    scope,
                    vanished,
                    new Set([...omitted, ...matches.keys()]),
                    safety,
                    expectedPluginScripts,
                );
                return true;
            },
            undefined,
            owners,
            checkTargets,
        );
        if (!applied) {
            await withChatsLoaded(
                chatTargets,
                () => {
                    applyPluginDatabase(
                        newDb,
                        context,
                        scope,
                        vanishedOf(targets),
                        omitted,
                        safety,
                        expectedPluginScripts,
                    );
                },
                undefined,
                owners,
                checkTargets,
            );
        }
    } catch (error) {
        if (!(error instanceof ArchivedPluginCharacterError)) throw error;
        warnMutationRefused("the database key characters", error);
        const { characters: _refused, ...otherKeys } = newDb;
        applyPluginDatabase(otherKeys, context, scope, undefined, undefined, safety, expectedPluginScripts);
    } finally {
        for (const release of releases) release();
    }
}

/**
 * Called after dbWrite consent with the context, scope, characters and owners captured at API entry.
 * Plugin installation needs the full setter's consent flow, so this setter drops `plugins`.
 * Omitted chats and exact chat round trips skip loading and reconciliation; other targets load before applying.
 * Character fields and a numeric `chatPage` still apply for unchanged chats. Preset fields use the hook's
 * captured ids, or the settings write scope captured at call start. A missing target needed by those
 * fields refuses the whole call before any key applies.
 */
const setPluginDatabaseLite = async (
    newDb: any,
    context: PluginCallContext | undefined,
    scope: PresetScope,
    targets: readonly string[],
    owners: ReadonlyMap<string, string>,
    unchangedChats: ReadonlySet<string>,
    safety: PluginWriteSafety,
) => {
    if (newDb && typeof newDb === "object" && Object.hasOwn(newDb, "plugins")) {
        newDb = { ...newDb };
        delete newDb.plugins;
    }
    await applyPluginDatabaseWithChats(newDb, context, scope, targets, owners, unchangedChats, safety);
};

/**
 * Called after dbWrite consent with the context, scope, characters and owners captured at API entry.
 * Preflights every supplied plugin and awaits all installation prompts before assigning any key,
 * then loads supplied chats except for exact round trips and applies keys synchronously. Unchanged chats
 * skip reconciliation while character fields and a numeric `chatPage` still apply. Preset fields target
 * the hook's captured ids; without context they use the settings write scope captured at call start
 * (`src/ts/storage/collectionStore.svelte.ts:settingsWriteScope`), before any waits. A missing target
 * needed by those fields refuses the whole call before any key applies. `confirmInstalls` answers
 * which of the supplied plugins to install: the user's confirmations, or none for a caller that
 * may open no dialog (`declinePluginInstalls`).
 */
const setPluginDatabase = async (
    newDb: any,
    context: PluginCallContext | undefined,
    scope: PresetScope,
    targets: readonly string[],
    owners: ReadonlyMap<string, string>,
    unchangedChats: ReadonlySet<string>,
    confirmInstalls: typeof handlePluginInstallViaPlugin,
    safety: PluginWriteSafety,
) => {
    const expectedPluginScripts = new Map<string, string | null>();
    if (Object.hasOwn(newDb, "plugins")) {
        console.warn(
            "[WARN] Plugin attempted to access plugin directly. this would be blocked in future versions. Instead, use the provided APIs to manage plugins. Attempting to handle plugin installation via plugin for new plugins in the provided database object.",
        );
        let plugins: RisuPlugin[] = [];
        warnRefused("the database key plugins", () => {
            requireArray("plugins", newDb.plugins);
            plugins = Array.from(newDb.plugins, (plugin, i) => {
                if (plugin && typeof plugin === "object")
                    delete (plugin as Partial<RisuPlugin>).allowLegacyUnsafeWrites;
                checkPluginInput(plugin, `plugins[${i}]`);
                return plugin as unknown as RisuPlugin;
            });
        });
        for (const plugin of plugins) {
            expectedPluginScripts.set(
                plugin.name,
                settings.plugins?.find((entry) => entry.name === plugin.name)?.script ?? null,
            );
        }
        // Only the confirmed plugins are installed; the installed ones stay.
        newDb = { ...newDb, plugins: await confirmInstalls(plugins) };
    }
    // After chats load, no await: preflight the captured scope and apply every key synchronously.
    await applyPluginDatabaseWithChats(
        newDb,
        context,
        scope,
        targets,
        owners,
        unchangedChats,
        safety,
        expectedPluginScripts,
    );
};

/** Colors go into the page's styles, some as a `background`. A file loaded there can carry what the plugin has read. */
const isPlainColor = (value: unknown) => typeof value === "string" && !/(url|src|image(-set)?)\(|\\/i.test(value);

/**
 * The install handler where no dialog may open or hold the call (a chat instance, a hook): every installation
 * is answered as the user's "no" would answer it, so nothing is installed and the installed plugins stay.
 */
const declinePluginInstalls: typeof handlePluginInstallViaPlugin = async () => [];

const readAssetImage = (path: string) => {
    if (path.startsWith("assets/")) {
        //trim assets/ prefix temporarily
        path = path.slice(7);
    }
    if (path.includes("/") || path.includes("\\")) {
        throw new Error("readImage path cannot contain '/' or '\\' for security reasons, except assets/ prefix.");
    }
    //re-add assets/ prefix
    return readImage("assets/" + path);
};

/**
 * What an API instance serves; it is never inferred from the record's hook sets.
 *
 * A main instance is a plugin's one loaded instance: outside hooks it follows the tab's selection,
 * it owns the plugin's UI and every registry entry, and its permission checks ask the user.
 *
 * A chat instance runs the same script beside it for one chat (`target`):
 * - With no hook in flight, its "current" character, chat and presets are that chat's, checked at
 *   every call (`targetContext` in `makeRisuaiAPIV3`). `targetGone` is called, inside the refused
 *   call, when the chat is no longer a member under the lifetime it was created with; it must leave
 *   the teardown for after that call returned.
 * - It shows nothing and asks nothing: no root document, container, alert, confirmation or
 *   installation prompt, and its permission checks are silent (`getPluginPermission`).
 * - Only its script handlers, replacers and chat listeners are registered, into its record's hook
 *   sets. Its other registrations, its removals by id and its `loadPlugins` do nothing and answer
 *   as a main instance's would, so the shared registries hold main entries only.
 */
export type PluginInstanceRole =
    | { readonly kind: "main" }
    | { readonly kind: "chat"; readonly target: FixedPluginTarget; readonly targetGone: () => void };

const mainRole: PluginInstanceRole = { kind: "main" };

/**
 * Creates one instance's API over its record: the record's context owner, the registry its script
 * handlers, replacers and chat listeners go to, and its unload callbacks. Wrapped hooks consume
 * `invokeHook`'s handoff before awaiting and keep it on this owner's stack until settlement, and
 * are recorded with the owner (`recordHookOwner`). Reloading creates a fresh record even when the
 * script fingerprint matches. Each script hook keeps its first ordinal in each mode for transform
 * fingerprints. `role` selects the main profile unless given (`PluginInstanceRole`).
 */
export const makeRisuaiAPIV3 = (
    iframe: HTMLIFrameElement,
    plugin: RisuPlugin,
    source: Pick<RisuPlugin, "name" | "script"> | PluginIdentity,
    instance: PluginInstanceRecord,
    role: PluginInstanceRole = mainRole,
) => {
    const chat = role.kind === "chat" ? role : undefined;
    const identity = "permissionHash" in source ? source : capturePluginIdentity(source, plugin.scriptLanguage);
    const hookOwnerMetadata = { pluginName: identity.name, scriptDigest: identity.scriptDigest };
    const safeLocalStorage = new SafeLocalStorage();
    // Read once: a change of the list changes the load signature, which reloads the plugin. Null
    // when nothing is listed, so every storage method keeps the shared path alone.
    const listedLocalKeys = pluginInstanceLocalKeys(plugin);
    const instanceLocalKeys = listedLocalKeys.length > 0 ? new Set(listedLocalKeys) : null;
    /** This instance's values of its listed keys, as JSON text, in insertion order. */
    const instanceLocalValues = new Map<string, string>();
    /** The shared visible keys without the listed ones, then this instance's local keys. */
    const instanceVisibleKeys = (listed: ReadonlySet<string>): string[] => [
        ...ownedPluginStorageKeys(identity.name).filter((key) => !listed.has(key)),
        ...instanceLocalValues.keys(),
    ];
    let unloading = false;
    const unloadController = new AbortController();
    // Installed first, so every user unload callback and later async registration sees the fence.
    addPluginUnloadCallback(instance, () => {
        unloading = true;
        unloadController.abort(new DOMException("The plugin is unloading", "AbortError"));
    });
    const refuseRegistration = (api: string): boolean => {
        if (!unloading) return false;
        console.warn(`[RisuAI Plugin: ${identity.name}] Refused ${api} after unload began`);
        return true;
    };
    /** Throws once a request must no longer be sent: its sandbox was terminated, or the instance began unloading. */
    const assertFetchMayStart = (callSignal: AbortSignal | undefined) => {
        callSignal?.throwIfAborted();
        if (unloading) throw new DOMException("The plugin is unloading", "AbortError");
    };
    /** The servers whose files load in what this instance shows in the app's own page. */
    const openServers = new Set<string>();
    /** For each server asked about: what to show again after a Yes, by panel id or menu entry. */
    const closedPlaces = new Map<string, Map<unknown, () => void>>();
    /** Closes the files of other servers in `root`: an address can carry what the plugin has read. Asks beside. */
    const closeFiles = (root: ParentNode, place: unknown, showAgain: () => void) =>
        closeRemoteMedia(root, ({ server, href }) => {
            // The font servers are open in messages, too.
            if (classifyCssImport(`"${href}"`, []).outcome === "allow") return true;
            const host = pluginFetchHost(new URL(`http://${server}`));
            if (!canAllowFileServer(host)) return false;
            if (openServers.has(host)) return true;
            // One wait for each server, however often the plugin shows something while the question is open.
            const waiting = closedPlaces.get(host);
            const places = waiting ?? new Map<unknown, () => void>();
            places.set(place, showAgain);
            if (waiting) return false;
            closedPlaces.set(host, places);
            void askForFileServer(identity, host)
                .catch(console.error)
                .then((allowed) => {
                    closedPlaces.delete(host);
                    if (!allowed || unloading) return;
                    openServers.add(host);
                    for (const show of places.values()) show();
                });
            return false;
        });
    /** Gives a menu entry its icon, which waits while a file in it is closed. */
    const showIcon = (entry: MenuDef, icon: string, iconType: MenuDef["iconType"]) => {
        const root = DOMPurify.sanitize(iconType === "html" ? icon : "", {
            RETURN_DOM: true,
            // `PluginDefinedIcon.svelte` leaves these out.
            FORBID_TAGS: ["style"],
            FORBID_ATTR: ["style"],
        }) as HTMLElement;
        if (iconType === "img") root.appendChild(root.ownerDocument.createElement("img")).setAttribute("src", icon);
        const before = root.innerHTML;
        closeFiles(root, entry, () => showIcon(entry, icon, iconType));
        Object.assign(entry, { icon, iconType: root.innerHTML === before ? iconType : "none" });
    };
    const cleanupRegistrations = new Map<string, Map<unknown, { forget: () => void; dispose: () => unknown }>>();
    const forgetCleanup = (kind: string, key: unknown) => {
        const group = cleanupRegistrations.get(kind);
        group?.get(key)?.forget();
        group?.delete(key);
        if (group?.size === 0) cleanupRegistrations.delete(kind);
    };
    const retainCleanup = (kind: string, key: unknown, callback: () => unknown) => {
        forgetCleanup(kind, key);
        let group = cleanupRegistrations.get(kind);
        if (!group) cleanupRegistrations.set(kind, (group = new Map()));
        group.set(key, {
            dispose: callback,
            forget: addPluginUnloadCallback(instance, () => {
                forgetCleanup(kind, key);
                return callback();
            }),
        });
    };
    // Keyed by the original callback so removal finds its registered wrapper.
    const hookWrappers = new WeakMap<Function, Function>();
    const { contextOwner } = instance;
    const readOwner = {};
    const databaseReads = new Map<string, PluginDatabaseRead>();
    openPluginReads(readOwner);
    addPluginUnloadCallback(instance, () => revokePluginReads(readOwner));
    const legacyUnsafeWrites = () =>
        pluginAllowsLegacyUnsafeWrites(settings.plugins?.find((entry) => entry.name === plugin.name) ?? plugin);
    const blockedUnsafeWrite = (what: string, notice = language.pluginUnsafeWriteBlocked) => {
        console.warn(`[RisuAI Plugin: ${identity.name}] Blocked ${what}`);
        if (unsafeWriteNotices.has(notice + identity.name)) return;
        unsafeWriteNotices.add(notice + identity.name);
        // Some embedded hosts mock the alert module without the optional toast helper.
        try {
            pluginAlerts.alertToast?.(notice.replace("{name}", () => installedInQuestion(identity)));
        } catch {
            /* A missing notification host must never turn a refusal into a write. */
        }
    };
    const writeSafety = (): PluginWriteSafety => {
        const result: PluginWriteResult = { applied: false, conflicts: [] };
        const agreed = new Set<string>();
        return {
            plugin: identity.name,
            instance: readOwner,
            legacy: legacyUnsafeWrites,
            characters: new Map(),
            epoch: getResourceEpoch(),
            active: () => !unloading,
            result,
            databaseReads,
            entryValues: new Map(),
            blocked: (what) => {
                result.conflicts.push(what);
                blockedUnsafeWrite(what);
            },
            leaveOut: (changes) => {
                const left = changes.filter((change) => {
                    const key = agreedChangeKey(identity, change);
                    // This save uses up a Yes for a value, and it can hold the same change twice.
                    if (change.value ? agreedChanges.delete(key) : agreedChanges.has(key)) agreed.add(key);
                    return !agreed.has(key);
                });
                for (const { what, undo } of left) {
                    undo();
                    result.conflicts.push(`${what}: needs the user's agreement`);
                    if (chat) blockedUnsafeWrite(what, language.pluginGuardedLeftOut);
                }
                return left.length > 0;
            },
        };
    };
    /** Read when a call arrives. Like the hook context, a click in the plugin's window while a hook runs counts as the hook. */
    const consentMode = (): ConsentMode => {
        if (chat) return "silent";
        return instance.runningHooks > 0 && instance.runningProviders === 0 ? "hook" : "wait";
    };
    /** Every permission check of this API. */
    const permission = (permissionDesc: PluginPermission, reconfirm: Reconfirm = false) =>
        getPluginPermission(identity, permissionDesc, reconfirm, consentMode());
    /** The installation prompt waits for the person: only where a question may. */
    const installHandler = () => (consentMode() === "wait" ? handlePluginInstallViaPlugin : declinePluginInstalls);
    /**
     * The target of a selection-dependent call, read on the method's first line: the innermost hook
     * in flight; else a chat instance's own chat with its binding as it is now, refused (as a hook's
     * missing target is) once the chat is gone or replaced; else none, and the caller uses the tab's
     * selection. Whether a hook is in flight stays a question for `currentContext` and
     * `hasReadOnlyContext`: the fixed target is no hook, so it neither selects a hook's chat loading
     * nor makes a call read-only.
     */
    const targetContext = (): PluginCallContext | undefined => {
        const hook = currentContext(contextOwner);
        if (hook || !chat) return hook;
        try {
            contextMember(chat.target);
        } catch (error) {
            // Only this check retires the instance: another target found gone says nothing about its chat.
            if (error instanceof PluginTargetGoneError) chat.targetGone();
            throw error;
        }
        return fixedTargetContext(chat.target);
    };
    /** The chat a read is about, which only orders its projection refresh: the hook's, else a chat instance's own. */
    const readAbout = () => currentContext(contextOwner) ?? chat?.target;
    /**
     * Capture the visible id before yielding. Only a context-targeted read reports its own chat
     * as chatPage. Index reads still use the context to prioritize projection refreshes.
     */
    const getChar = async (indexed?: { index: number }) => {
        const context = indexed ? undefined : targetContext();
        const hook = currentContext(contextOwner);
        const about = hook ?? chat?.target;
        const chaId = indexed
            ? pluginCharacterList()[indexed.index]?.chaId
            : context
              ? contextMember(context).character.chaId
              : pluginCharacter(selection.characterId)?.chaId;
        const missing = indexed ? null : undefined;
        if (chaId === undefined) return missing;
        if (!(await permission("db", "once"))) return null;
        const read = (detached?: ReadonlyMap<string, ReadonlyMap<string, Chat>>, revisionOf?: DetachedRevisionOf) => {
            const character = context ? contextMember(context).character : pluginCharacter(chaId);
            if (!character) return missing;
            const copies = detached?.get(chaId);
            const copy = withChatsCopy($state.snapshot(character), context?.chatRef.chatId, copies);
            return rememberCharacterReads(readOwner, copy, false, revisionOf);
        };
        if (hook || chatsLoaded(chaId)) {
            return withChatsLoaded([chaId], read, () => chatsOfRead([chaId], about));
        }
        touchDetachedChatCache();
        try {
            return await withDetachedDatabaseChats([chaId], read, { about });
        } finally {
            touchDetachedChatCache();
        }
    };
    let instanceStorageRevision = 0;
    const localStorageEntry = (key: string) => {
        const text = instanceLocalValues.get(key);
        return {
            value: text === undefined ? null : JSON.parse(text),
            version: textHash(text ?? "missing"),
            revision: instanceStorageRevision,
        };
    };
    const checkLocalStorageExpectation = (key: string, options?: PluginStorageExpectation) => {
        if (!options) return;
        const entry = localStorageEntry(key);
        if (
            (options.expectedVersion !== undefined && options.expectedVersion !== entry.version) ||
            (options.expectedRevision !== undefined && options.expectedRevision !== entry.revision) ||
            (Object.hasOwn(options, "expectedValue") &&
                JSON.stringify(options.expectedValue) !== JSON.stringify(entry.value))
        )
            throw new MutationValidationError(key, "Plugin storage changed since it was read");
    };
    let hintedFullDatabase = false;
    // Check synchronously at host entry, before validation, permission prompts or chat loading.
    // Refusal must not throw: a failed transform would show raw text and schedule recovery retries.
    const refuseTransformWrite = (api: string): boolean => {
        if (refuseRegistration(api)) return true;
        if (!hasReadOnlyContext(contextOwner)) return false;
        console.warn(`[RisuAI Plugin: ${identity.name}] Refused ${api} during a read-only transform continuation`);
        return true;
    };
    /** Checks dbWrite once per setter call, warning without throwing when consent is refused. */
    const refuseDbWrite = async (api: string): Promise<boolean> => {
        if (await permission("dbWrite", "periodically")) return false;
        console.warn(`[RisuAI Plugin: ${identity.name}] Refused ${api}: the dbWrite permission was not granted`);
        return true;
    };
    /** Capture the visible index or hook/selection target, and the hook chatPage match, before consent. */
    const setCharacterWithPermission = async (api: string, char: any, index?: number, options?: PluginWriteOptions) => {
        if (refuseTransformWrite(api)) return;
        const indexed = api === "setCharacterToIndex";
        const context = indexed ? undefined : targetContext();
        const chaId = indexed
            ? pluginCharacterList()[index!]?.chaId
            : (context?.chatRef.chaId ?? selectedCharacter()?.chaId);
        const archivedAtEntry = archivedCharacterWrite(char, chaId);
        const owners = new Map(chaId === undefined ? [] : [[chaId, chatOwnerToken(chaId)]]);
        const safety = writeSafety();
        const mode = consentMode();
        captureCharacterWrite(safety, char, options);
        const suppliedId = char?.chaId;
        let detachFailed = false;
        try {
            char = stripPluginReadTokens(structuredClone(char));
        } catch {
            detachFailed = true;
        }
        // Membership lookup cannot throw for a gone hook target; validation follows consent.
        const hookChatIndex =
            context && !archivedAtEntry
                ? activeChatList(context.chatRef.chaId).findIndex((entry) => entry.id === context.chatRef.chatId)
                : -1;
        const reportedHookChatPage =
            hookChatIndex >= 0 && char && typeof char === "object" && char.chatPage === hookChatIndex;
        if (await refuseDbWrite(api)) return;
        if (unloading) return;
        if (detachFailed) {
            warnMutationRefused("a character", new MutationValidationError("character", "expected cloneable data"));
            return;
        }
        if (chaId === undefined || !char || typeof char !== "object") return;
        if (typeof suppliedId !== "string" || suppliedId !== chaId) {
            console.warn(
                `[RisuAI Plugin: ${identity.name}] Refused ${api}: the supplied chaId does not match the captured target`,
            );
            return options ? { applied: false, conflicts: ["chaId"] } : undefined;
        }
        if (!archivedAtEntry) await askGuardedChanges(identity, mode, () => guardedCharacterChanges([char], safety));
        if (unloading) return;
        await setChar(context, char, safety, chaId, owners, !!reportedHookChatPage, archivedAtEntry);
        return options ? safety.result : undefined;
    };
    /**
     * Takes Custom CSS and Chat HTML out of a save that adds a server to them without a Yes. An address there can carry
     * what the plugin has read, and every device requests it. So it needs the permission that the plugin's own requests
     * to this server need. Asks for one server after the other, up to a No.
     */
    const leaveOutStyles = async (newDb: Record<string, unknown>, mode: ConsentMode, safety: PluginWriteSafety) => {
        for (const key of ["customCSS", "guiHTML"] as const) {
            if (!Object.hasOwn(newDb, key)) continue;
            // Handed back as it was read, the text only takes back the plugin's own change.
            if (databaseValuePrint(key, newDb[key]) === safety.databaseRead?.copy[key]) continue;
            const known = (server: string) =>
                permissionAnswerKey(identity.name, `${identity.scriptDigest}_${key}_${server}`);
            for (const server of styleServers(key, readSettingsRoot(key))) replacedStyleServers.add(known(server));
            const servers = [...styleServers(key, newDb[key])];
            const added = servers.filter((server) => !replacedStyleServers.has(known(server)));
            let refusal = "";
            if (added.some((server) => server.startsWith("?"))) {
                refusal = "holds an address that the app cannot read";
                warnMutationRefused(`the database key ${key}`, new MutationValidationError(key, refusal));
            }
            for (const server of refusal ? [] : added) {
                const host = pluginFetchHost(new URL(`http://${server}`));
                const label = styleSettings[key].label();
                if (await getPluginFetchPermission(identity, host, mode, label)) continue;
                refusal = "needs the user's agreement";
                if (chat) blockedUnsafeWrite(key, language.pluginGuardedLeftOut);
                break;
            }
            if (!refusal) continue;
            delete newDb[key];
            safety.result.conflicts.push(`${key}: ${refusal}`);
        }
    };
    const setDatabaseWithPermission = async (
        api: "setDatabase" | "setDatabaseLite",
        newDb: any,
        options?: PluginWriteOptions,
    ) => {
        if (refuseTransformWrite(api)) return;
        const context = targetContext();
        const scope = context ?? settingsWriteScope();
        const confirmInstalls = installHandler();
        const mode = consentMode();
        const safety = writeSafety();
        if (typeof newDb?.[PLUGIN_STORAGE_REVISION] === "number")
            safety.storageRevision = newDb[PLUGIN_STORAGE_REVISION];
        safety.databaseRead = databaseReadOf(databaseReads, newDb?.[PLUGIN_DATABASE_READ]);
        for (const char of Array.isArray(newDb?.characters) ? newDb.characters : [])
            captureCharacterWrite(safety, char, options);
        safety.entryOwners = new Map(pluginCharacterList().map((char) => [char.chaId, chatOwnerToken(char.chaId)]));
        const refusedKeys: string[] = [];
        const validDatabase = newDb && typeof newDb === "object" && !Array.isArray(newDb);
        if (validDatabase) {
            const rpcObjects = newDb[RPC_DATABASE_INPUT] ? new WeakSet<object>() : undefined;
            newDb = Object.fromEntries(
                Object.entries(newDb)
                    .filter(([key]) => key !== PLUGIN_STORAGE_REVISION && key !== PLUGIN_DATABASE_READ)
                    .flatMap(([key, value]) => {
                        try {
                            return [[key, takeDatabaseValue(value, rpcObjects)]];
                        } catch {
                            refusedKeys.push(key);
                            return [];
                        }
                    }),
            );
        }
        const archivedAtEntry = archivedEntryIndex(newDb?.characters);
        const targets = archivedAtEntry === -1 ? charactersReconciled(newDb) : [];
        const owners = new Map(targets.map((chaId) => [chaId, chatOwnerToken(chaId)]));
        const unchangedChats = archivedAtEntry === -1 ? captureUnchangedPluginChats(newDb, owners) : new Set<string>();
        if (validDatabase) {
            const keys = new Set(Object.keys(newDb).filter((key) => !selfCheckedDbKeys.includes(key)));
            if (keys.has("selectedPersona")) keys.add("personas");
            for (const key of keys) safety.entryValues.set(key, plainClone(pluginDatabaseValue(key, scope)));
        }
        if (await refuseDbWrite(api)) return;
        if (unloading) return;
        if (!validDatabase) {
            warnMutationRefused("the database", new MutationValidationError("database", "expected an object"));
            return;
        }
        for (const key of refusedKeys) {
            warnMutationRefused(`the database key ${key}`, new MutationValidationError(key, "expected cloneable data"));
            safety.result.conflicts.push(key);
        }
        const archived = archivedAtEntry === -1 ? archivedEntryIndex(newDb?.characters) : archivedAtEntry;
        if (archived !== -1) {
            warnMutationRefused(
                "the database key characters",
                new ArchivedPluginCharacterError(`characters[${archived}]`),
            );
            const { characters: _refused, ...otherKeys } = newDb;
            newDb = otherKeys;
        } else {
            checkPluginOwners(owners);
        }
        await askGuardedChanges(identity, mode, () => [
            ...guardedCharacterChanges(newDb.characters, safety),
            ...guardedEntryChanges("modules", newDb.modules, safety.databaseRead),
            ...guardedEntryChanges("personas", newDb.personas, safety.databaseRead),
        ]);
        await leaveOutStyles(newDb, mode, safety);
        if (unloading) return;
        if (api === "setDatabaseLite") {
            await setPluginDatabaseLite(newDb, context, scope, targets, owners, unchangedChats, safety);
        } else {
            await setPluginDatabase(newDb, context, scope, targets, owners, unchangedChats, confirmInstalls, safety);
        }
        return options ? safety.result : undefined;
    };
    const withContext = <F extends Function>(hook: F): F => {
        const cached = hookWrappers.get(hook);
        if (cached) {
            return cached as unknown as F;
        }
        const wrapped = (...args: unknown[]) =>
            trackHostHook(identity.name, instance, () => {
                const context = takeHandoff();
                if (!context) {
                    return hook(...args);
                }
                const exit = enterContext(contextOwner, context);
                try {
                    return Promise.resolve(hook(...args)).finally(exit);
                } catch (error) {
                    exit();
                    throw error;
                }
            });
        hookWrappers.set(hook, wrapped);
        recordHookOwner(wrapped, contextOwner, hookOwnerMetadata);
        return wrapped as unknown as F;
    };
    const registered = <F extends Function>(hook: F): F => (hookWrappers.get(hook) as unknown as F) ?? hook;
    /**
     * Asks for `replacer` and returns the hook to register, or nothing after a No, an unload, or a removal of the
     * same hook meanwhile: its unload cleanup is the claim which that removal drops.
     */
    const permittedHook = async <F extends Function>(api: string, kind: string, func: F, reconfirm: Reconfirm) => {
        if (refuseRegistration(api)) return;
        const claimed = () => cleanupRegistrations.get(kind)?.has(func) === true;
        if (!claimed()) retainCleanup(kind, func, () => {});
        const granted = await permission("replacer", reconfirm);
        return granted && !refuseRegistration(api) && claimed() ? withContext(func) : undefined;
    };
    return {
        //Older API names, kept for compatibility
        risuFetch: async (url, options) => {
            const callSignal = hostCallSignal();
            console.error(
                `[DEPRECATION WARNING] risuFetch is deprecated and will be removed in future versions. Please use nativeFetch instead.`,
            );
            assertFetchMayStart(callSignal);
            assertPluginUrlAllowed(url);
            await ensurePluginFetchAllowed(identity, url, consentMode());
            assertFetchMayStart(callSignal);

            //scan headers
            const headers = options?.headers || {};
            for (const headerName in headers) {
                if (authorizationHeaders.includes(headerName.toLowerCase())) {
                    console.warn(
                        `Request contains potentially sensitive header '${headerName}'. handling of such headers may be changed to only work with nativeFetch.`,
                    );
                }
            }
            // Termination aborts the call's signal and every signal the guest passed.
            return globalFetch(url, { ...options, pluginFetch: true, abortSignal: options?.abortSignal ?? callSignal });
        },
        nativeFetch: async (url: string, options: RequestInit = {}) => {
            const callSignal = hostCallSignal();
            assertFetchMayStart(callSignal);
            assertPluginUrlAllowed(url);
            await ensurePluginFetchAllowed(identity, url, consentMode());
            assertFetchMayStart(callSignal);

            // Normalize both sandbox-supported forms before scanning or logging their names.
            const normalizedHeaders = new Headers(options.headers ?? {});
            let method = options.method ?? "GET";
            const upperMethod = method.toUpperCase();
            if (["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"].includes(upperMethod)) {
                method = upperMethod;
            }
            if ((method === "GET" || method === "HEAD") && options.body != null) {
                throw new TypeError(`Request with ${method} method cannot have a body`);
            }
            let body: string | Uint8Array<ArrayBuffer> | ArrayBuffer | undefined;
            if (options.body == null) {
                body = undefined;
            } else if (typeof options.body === "string") {
                body = options.body;
                if (!normalizedHeaders.has("Content-Type")) {
                    normalizedHeaders.set("Content-Type", "text/plain;charset=UTF-8");
                }
            } else if (options.body instanceof ArrayBuffer) {
                body = options.body;
            } else if (ArrayBuffer.isView(options.body)) {
                body = new Uint8Array(options.body.buffer, options.body.byteOffset, options.body.byteLength);
            } else if (options.body instanceof Blob) {
                body = new Uint8Array(await options.body.arrayBuffer());
                assertFetchMayStart(callSignal);
                if (options.body.type && !normalizedHeaders.has("Content-Type")) {
                    normalizedHeaders.set("Content-Type", options.body.type);
                }
            } else {
                throw new TypeError(`Unsupported nativeFetch body: ${Object.prototype.toString.call(options.body)}`);
            }
            const headers = Object.fromEntries(normalizedHeaders.entries());
            for (const headerName in headers) {
                if (authorizationHeaders.includes(headerName.toLowerCase())) {
                    console.warn(
                        `Request contains potentially sensitive header '${headerName}'. handling of such headers may be changed to use server-side approch with write-only api access in the future for better security.`,
                    );
                }
            }
            // Only pass the supported RequestInit fields. The host owns request logging.
            return fetchNative(url, { method, headers, body, signal: options.signal ?? callSignal });
        },
        getChar: () => getChar(),
        /** Requires dbWrite and keeps the character captured at entry; see `setChar`. */
        setChar: (char: any, options?: PluginWriteOptions) =>
            setCharacterWithPermission("setChar", char, undefined, options),
        /**
         * Replaces registrations by name: the latest callback, options, and model metadata win,
         * with one entry in each provider list. Invalid model descriptors throw before any registry
         * changes, using the same validator as the server's hook list. Every invocation checks
         * `provider` permission with periodic reconfirmation (answers are cached for this page).
         * Denial or an abort while awaiting permission returns `{ success: false, content }` without calling the guest;
         * `src/ts/network/jobChannel.ts` and `src/ts/process/request/request.ts` expose that failure.
         */
        addProvider: (
            name: string,
            func: (arg: PluginProviderArgument, abortSignal?: AbortSignal) => Promise<PluginProviderResult>,
            options?: PluginV3ProviderOptions,
        ) => {
            if (refuseRegistration("addProvider")) return;
            console.warn(
                `[WARN] addProvider is a powerful API that can potentially be unsafe if used incorrectly. addProvider's functionality might be limited or changed in future updates to ensure security. please use other APIs if possible.`,
            );
            const modelData: LLMModel = {
                id: `pluginmodel:::${name}`,
                name: options?.model?.name ?? name,
                shortName: options?.model?.shortName ?? name,
                fullName: options?.model?.fullName ?? name,
                internalID: options?.model?.internalID ?? `pluginmodel:::${name}`,
                provider: LLMProvider.AsIs,
                format: LLMFormat.Plugin,
                flags: options?.model?.flags ?? [LLMFlags.hasFullSystemPrompt],
                parameters: options?.model?.parameters ?? [
                    "temperature",
                    "top_p",
                    "frequency_penalty",
                    "presence_penalty",
                    "repetition_penalty",
                    "min_p",
                    "top_a",
                    "top_k",
                    "thinking_tokens",
                ],
                tokenizer: options?.model?.tokenizer ?? LLMTokenizer.Unknown,
            };
            if (!isModelDescriptor(modelData)) {
                throw new TypeError("Invalid plugin provider model descriptor");
            }
            if (chat) return;
            const provs = get(customProviderStore);
            (pluginHooks.providers.set(name, async (arg, abortSignal) => {
                // The request's call context is taken before the first await (the permission prompt).
                const context = takeHandoff();
                const exit = context ? enterContext(contextOwner, context) : undefined;
                // Plugin work from here, the permission prompt included (no guest callback is pending yet).
                hostHookStarted(identity.name);
                instance.runningProviders++;
                try {
                    const conf = await permission("provider", "periodically");
                    if (!conf) {
                        return {
                            success: false,
                            content: language.pluginProviderPermissionDenied.replace("{}", identity.name),
                        };
                    }
                    if (abortSignal?.aborted) {
                        return { success: false, content: language.pluginProviderRequestAborted };
                    }
                    //mode is overridden to v3, due to vulnerabilities using mode.
                    //Alternative to mode will be added in future
                    arg.mode = "v3";
                    return await func(arg, abortSignal);
                } finally {
                    exit?.();
                    instance.runningProviders--;
                    hostHookSettled(identity.name);
                }
            }),
                pluginHooks.providerOptions.set(name, options ?? {}));
            if (!provs.includes(name)) {
                customProviderStore.set([...provs, name]);
            }

            const modelIndex = customV3ProviderMetaStore.findIndex((model) => model.id === modelData.id);
            if (modelIndex === -1) {
                customV3ProviderMetaStore.push(modelData);
            } else {
                customV3ProviderMetaStore[modelIndex] = modelData;
            }
        },
        addTTSPreprocessor: async (func: TTSHookFn<BeforeTTSContext, BeforeTTSResult>) => {
            const hook = chat ? undefined : await permittedHook("addTTSPreprocessor", "ttsPre", func, "once");
            if (!hook) return;
            registerTTSPreprocessor(hook);
            retainCleanup("ttsPre", func, () => unregisterTTSPreprocessor(hook));
        },
        addTTSPostprocessor: async (func: TTSHookFn<AfterTTSContext, AfterTTSResult>) => {
            const hook = chat ? undefined : await permittedHook("addTTSPostprocessor", "ttsPost", func, "once");
            if (!hook) return;
            registerTTSPostprocessor(hook);
            retainCleanup("ttsPost", func, () => unregisterTTSPostprocessor(hook));
        },
        addRisuScriptHandler: async (name: ScriptMode, func: EditFunction) => {
            if (!instance.hooks["edit" + name]) throw `script handler named ${name} not found`;
            const handler = await permittedHook("addRisuScriptHandler", "edit" + name, func, "once");
            if (!handler) return;
            addRisuScriptHandler(instance.hooks, name, handler);
            recordHookOwner(handler, contextOwner, hookOwnerMetadata, ("edit" + name) as PluginHookKind);
            retainCleanup("edit" + name, func, () => instance.hooks["edit" + name]?.delete(handler));
            // Messages drawn while the question was open lack it, and a registration alone draws nothing again.
            const answer = permissionAnswers.get(permissionAnswerKey(identity.name, "replacer"));
            if (!chat && answer?.late && instance.hooks.editdisplay.has(handler)) {
                ReloadGUIPointer.update((pointer) => pointer + 1);
            }
        },
        removeRisuScriptHandler: (name: ScriptMode, func: EditFunction) => {
            forgetCleanup("edit" + name, func);
            removeRisuScriptHandler(instance.hooks, name, registered(func));
        },
        addRisuReplacer: async (name: string, func: Function) => {
            const replacer = (await permittedHook("addRisuReplacer", "replacer" + name, func, "periodically")) as any;
            if (!replacer) return;
            // Removed when the plugin unloads: the registry is not reset on reload, and a replacer of an
            // unloaded plugin would call into its terminated sandbox.
            addRisuReplacer(instance.hooks, name, replacer);
            retainCleanup("replacer" + name, func, () => instance.hooks["replacer" + name]?.delete(replacer));
        },
        removeRisuReplacer: (name: string, func: ReplacerFunction) => {
            forgetCleanup("replacer" + name, func);
            removeRisuReplacer(instance.hooks, name, registered(func));
        },
        addRisuChatListener: async (mode: "output", func: Function) => {
            const listener = await permittedHook("addRisuChatListener", "listener" + mode, func as any, "periodically");
            if (!listener) return;
            addRisuChatListener(instance.hooks, mode, listener);
            retainCleanup("listener" + mode, func, () => removeRisuChatListener(instance.hooks, mode, listener));
        },
        removeRisuChatListener: (mode: string, func: ChatOutputListener) => {
            forgetCleanup("listener" + mode, func);
            removeRisuChatListener(instance.hooks, mode, registered(func));
        },
        setDatabaseLite: (newDb: any, options?: PluginWriteOptions) =>
            setDatabaseWithPermission("setDatabaseLite", newDb, options),
        setDatabase: (newDb: any, options?: PluginWriteOptions) =>
            setDatabaseWithPermission("setDatabase", newDb, options),
        // A reload restarts every plugin's main instance: not for a chat instance to ask.
        loadPlugins: chat ? async () => {} : loadPlugins,
        readImage: readAssetImage,
        readInlay: async (id: string) => {
            const conf = await permission("inlay", "periodically");
            if (!conf) {
                return null;
            }
            return await getInlayAsset(id);
        },
        createInlay: async (data: Uint8Array | string, options?: { name?: string }): Promise<string | null> => {
            const signal = hostCallSignal();
            if (refuseTransformWrite("createInlay") || signal?.aborted) return null;
            if (!(await permission("inlay", "periodically")) || unloading || signal?.aborted) return null;
            return createInlayFromData(data, options, {
                signal,
                check: () => {
                    signal?.throwIfAborted();
                    if (unloading) throw new DOMException("The plugin is unloading", "AbortError");
                },
            });
        },
        saveAsset: async (data: Uint8Array) => {
            if (refuseTransformWrite("saveAsset")) return "";
            return saveAsset(data);
        },
        /** Full chat snapshots by default; summaries read only this tab's held metadata, even inside hooks. */
        getDatabase: async (includeOnly: string[] | "all" = "all", options?: { chats?: "full" | "summaries" }) => {
            const context = targetContext();
            // A chat instance's read outside a hook has a target (its presets) and is still an outside-hook read.
            const inHook = currentContext(contextOwner) !== undefined;
            if (options !== undefined && (options === null || typeof options !== "object")) {
                throw new Error(`Invalid getDatabase options: ${String(options)}`);
            }
            if (options?.chats !== undefined && options.chats !== "full" && options.chats !== "summaries") {
                throw new Error(`Invalid getDatabase chats option: ${String(options.chats)}`);
            }
            const conf = await permission("db", "periodically");
            if (!conf) {
                return null;
            }
            const included = (key: string) => includeOnly === "all" || includeOnly.includes(key);
            // Outside a hook: the chats this tab has loaded as it holds them, and the others as the
            // server holds them after this tab's queued changes were saved. Keys are assembled synchronously.
            const characterIds = included("characters")
                ? pluginCharacterList().map((character) => character?.chaId)
                : [];
            const keys = allowedDbKeys.filter(included);
            const read = (detached?: ReadonlyMap<string, ReadonlyMap<string, Chat>>) => {
                // With a target, the forwarded preset keys come from its preset (refused when it
                // is gone), so a read-modify-write through setDatabase stays in one preset.
                const missing = context ? missingPresetTarget(context, keys) : undefined;
                if (missing !== undefined) {
                    throw new PluginTargetGoneError(missing);
                }
                const result = buildDatabaseSubset(
                    keys,
                    context ?? null,
                    detached,
                    options?.chats,
                    included("characters") && options?.chats !== "summaries" ? characterIds : undefined,
                );
                hideOtherPluginSettings(identity.name, result);
                if (
                    !hintedFullDatabase &&
                    settings.ui.enableDevTools &&
                    includeOnly === "all" &&
                    options?.chats !== "summaries"
                ) {
                    const characters = result.characters as { chats: Chat[] }[];
                    const count = characters.reduce((total, character) => total + character.chats.length, 0);
                    if (count > 200) {
                        hintedFullDatabase = true;
                        console.info(
                            `[RisuAI Plugin: ${identity.name}] getDatabase() returned ${count} chats. Prefer getDatabase(keys, { chats: "summaries" }), getChats(chaId, { offset, limit }), or getCharacter() to read only what you need.`,
                        );
                    }
                }
                if (included("pluginCustomStorage"))
                    Object.defineProperty(result, PLUGIN_STORAGE_REVISION, { value: pluginStorageRevision() });
                const settingsKeys = settingsDbKeys().filter(included);
                if (settingsKeys.length > 0) {
                    const read = pluginDatabaseRead(result, settingsKeys, context ?? settingsWriteScope());
                    Object.defineProperty(result, PLUGIN_DATABASE_READ, {
                        value: rememberDatabaseRead(databaseReads, read),
                    });
                }
                if (Array.isArray(result.characters))
                    for (const character of result.characters) {
                        rememberCharacterReads(readOwner, character, options?.chats === "summaries");
                    }
                return result;
            };
            if (options?.chats === "summaries") return read();
            if (included("characters")) {
                touchDetachedChatCache();
                try {
                    return await (inHook
                        ? withChatsLoaded(characterIds, read, () => chatsOfRead(characterIds, context))
                        : withDetachedDatabaseChats(characterIds, read, { about: context }));
                } finally {
                    touchDetachedChatCache();
                }
            }
            return withChatsLoaded(characterIds, read, () => chatsOfRead(characterIds, context));
        },

        /**
         * A page in current member order, with the same copies and cache as full database reads.
         * Selects only its ids and reuses them until membership changes, including across awaits.
         * Inside hooks, only the selected page's chats are loaded and pinned.
         */
        getChats: async (chaId: string, { offset = 0, limit }: { offset?: number; limit?: number } = {}) => {
            // The character is named by the caller: a hook in flight only selects the loading path.
            const inHook = currentContext(contextOwner) !== undefined;
            const about = readAbout();
            if (!Number.isSafeInteger(offset) || offset < 0) {
                throw new Error(`Invalid getChats offset: ${String(offset)}; expected a non-negative safe integer`);
            }
            if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
                throw new Error(`Invalid getChats limit: ${String(limit)}; expected a non-negative safe integer`);
            }
            const visibleAtEntry = !!pluginCharacter(chaId);
            const conf = await permission("db", "periodically");
            if (!conf || !visibleAtEntry || !pluginCharacter(chaId)) return null;
            const pages = new Map<string, { version: number; entries: readonly { id: string }[] }>();
            const members: ChatMemberSelector = (id) => {
                const version = chatMembershipVersion(id);
                let page = pages.get(id);
                if (!page || page.version !== version) {
                    page = {
                        version,
                        entries: chatMemberPage(id, offset, limit === undefined ? undefined : offset + limit),
                    };
                    pages.set(id, page);
                }
                return page.entries;
            };
            const read = (detached?: ReadonlyMap<string, ReadonlyMap<string, Chat>>) => {
                // Owner checks deliberately ignore deletions, so resolve the character again here.
                if (!pluginCharacter(chaId)) return null;
                const chats = members(chaId).map(({ id }) => {
                    const held = findChat({ chaId, chatId: id });
                    if (held) return plainClone($state.snapshot(held)) as Chat;
                    const copy = detached?.get(chaId)?.get(id);
                    if (!copy) throw new Error(`The chat ${id} of ${chaId} is not loaded`);
                    return copy;
                });
                for (const chat of chats) rememberChatRead(readOwner, { chaId, chatId: chat.id! }, chat);
                return { chats, total: activeChatCount(chaId) };
            };
            touchDetachedChatCache();
            try {
                if (members(chaId).length === 0) return read();
                const result = inHook
                    ? (await withHeldChatPage(chaId, read, members, true, about))!.value
                    : await withDetachedDatabaseChats([chaId], read, { selectMembers: members, about });
                return pluginCharacter(chaId) ? result : null;
            } catch (error) {
                if (!pluginCharacter(chaId)) return null;
                throw error;
            } finally {
                touchDetachedChatCache();
            }
        },

        installPlugin: (...args: Parameters<typeof handlePluginInstallViaPlugin>) => installHandler()(...args),

        // --- Color Scheme APIs ---
        changeColorScheme: (name: string) => {
            if (refuseTransformWrite("changeColorScheme")) return;
            changeColorScheme(name);
        },
        setColorScheme: (scheme: ColorScheme) => {
            if (refuseTransformWrite("setColorScheme")) return;
            const requiredKeys = [
                "bgcolor",
                "darkbg",
                "borderc",
                "selected",
                "draculared",
                "textcolor",
                "textcolor2",
                "darkBorderc",
                "darkbutton",
                "type",
            ] as const;
            for (const key of requiredKeys) {
                if (!isPlainColor((scheme as any)[key])) {
                    throw new Error(`Invalid color scheme: missing or invalid '${key}'`);
                }
            }
            if (scheme.type !== "light" && scheme.type !== "dark") {
                throw new Error('Invalid color scheme type: must be "light" or "dark"');
            }
            updateSettings({ colorSchemeName: "custom", customColorScheme: scheme, colorScheme: scheme });
            updateColorScheme();
            updateTextThemeAndCSS();
        },
        getColorScheme: () => {
            return {
                name: settings.ui.colorSchemeName,
                scheme: $state.snapshot(settings.ui.colorScheme),
            };
        },

        // --- Text Theme APIs ---
        changeTextTheme: (name: string) => {
            if (refuseTransformWrite("changeTextTheme")) return;
            if (!["standard", "highcontrast"].includes(name)) {
                throw new Error(`Invalid text theme: ${name}`);
            }
            updateSettings({ textTheme: name });
            updateTextThemeAndCSS();
        },
        setCustomTextTheme: (theme: {
            FontColorStandard: string;
            FontColorBold: string;
            FontColorItalic: string;
            FontColorItalicBold: string;
            FontColorQuote1: string;
            FontColorQuote2: string;
        }) => {
            if (refuseTransformWrite("setCustomTextTheme")) return;
            const requiredKeys = [
                "FontColorStandard",
                "FontColorBold",
                "FontColorItalic",
                "FontColorItalicBold",
                "FontColorQuote1",
                "FontColorQuote2",
            ] as const;
            for (const key of requiredKeys) {
                if (!isPlainColor((theme as any)[key])) {
                    throw new Error(`Invalid text theme: missing or invalid '${key}'`);
                }
            }
            updateSettings({ textTheme: "custom", customTextTheme: theme });
            updateTextThemeAndCSS();
        },
        getTextTheme: () => {
            return {
                name: settings.ui.textTheme,
                customTheme: $state.snapshot(settings.ui.customTextTheme),
            };
        },

        //Deprecated APIs
        //Use getArgument / setArgument instead if possible
        getArg: (arg: string) => getOwnArg(identity.name, arg),
        setArg: (arg: string, value: string | number) => {
            setOwnArg(identity.name, arg, value);
        },

        //New APIs for v3
        getArgument: async (key: string) =>
            pluginArgumentValue(
                settings.plugins.find((entry) => entry.name === plugin.name),
                key,
            ),
        setArgument: async (key: string, value: string) => {
            warnRefused(`the argument ${key}`, () => setPluginArgument(plugin.name, key, value));
        },
        // The plugin index APIs address the character list by position (creation order).
        getCharacterFromIndex: (index: number) => getChar({ index }),
        /** Captures the indexed character and owner before dbWrite consent. */
        setCharacterToIndex: (index: number, char: any, options?: PluginWriteOptions) =>
            setCharacterWithPermission("setCharacterToIndex", char, index, options),
        /** Captures one member's id before loading; a non-integer or negative chat index returns null. */
        getChatFromIndex: async (characterIndex: number, chatIndex: number) => {
            if (!Number.isInteger(chatIndex) || chatIndex < 0) return null;
            const chaId = pluginCharacterList()[characterIndex]?.chaId;
            const chatId = chaId === undefined ? undefined : chatMemberPage(chaId, chatIndex, chatIndex + 1)[0]?.id;
            if (chaId === undefined || chatId === undefined) {
                return null;
            }
            if (!(await permission("db", "once"))) return null;
            const ref = { chaId, chatId };
            const release = pinChat(ref);
            try {
                await ensureChatLoaded(ref);
                if (!pluginCharacter(chaId)) return null;
                await refreshChatProjections([ref]);
                // Found again after both: the chat as it is now (none when it was deleted meanwhile).
                const chat = findChat(ref);
                if (!pluginCharacter(chaId) || !chat || !isActiveChat(ref)) return null;
                const copy = $state.snapshot(chat) as Chat;
                rememberChatRead(readOwner, ref, copy);
                return copy;
            } finally {
                release();
            }
        },
        /**
         * Keeps the hook's chat, presets, and persona through chat loading and parsing via
         * `src/ts/parser/parser.svelte.ts:risuChatParserScoped`. A missing preset or persona also
         * throws `PluginTargetGoneError`. Without context, captures the selected chat before loading.
         * Without `db` the text comes back unchanged. `runVar` needs `dbWrite` too.
         */
        parseRisuChat: async (
            text: string,
            options?: {
                messageIndex?: number;
                role?: string;
                processRegex?: boolean;
                runVar?: boolean;
                rmVar?: boolean;
                tokenizeAccurate?: boolean;
                cbsConditions?: CbsConditions;
            },
        ) => {
            const readOnly = hasReadOnlyContext(contextOwner);
            const context = targetContext();
            // The target's chat (refused at once when it is gone), else the one selected when the call
            // came, loaded first; the target is found again after the load.
            if (context) {
                contextMember(context);
            }
            const ref = context ? context.chatRef : currentChatRef();
            const chaId = ref?.chaId ?? selection.characterId;
            const owner = ref ? chatOwnerToken(ref.chaId) : "";
            if (!(await permission("db", "once"))) return text;
            const runVar = !readOnly && options?.runVar && (await permission("dbWrite", "once"));
            // Held until the parse and its regex stage are done with the chat.
            const release = ref ? pinChat(ref) : undefined;
            try {
                if (ref) {
                    // The same chat after the load: deleted or replaced meanwhile (even under the same
                    // ids) refuses the call.
                    checkPluginChat(ref, owner);
                    const loaded = await ensureChatLoaded(ref);
                    checkPluginChat(ref, owner, !!loaded);
                }
                const target = context ? contextTarget(context) : undefined;
                const char = target?.character ?? pluginCharacter(chaId);
                if (!char) {
                    throw new Error("No character selected");
                }
                const chat = target ? target.chat : ref ? findChat(ref) : undefined;
                if (!chat) {
                    throw new Error("No active chat found");
                }
                const chatID = options?.messageIndex ?? -1;
                if (!Number.isInteger(chatID) || chatID < -1 || chatID >= chat.message.length) {
                    throw new Error(`Invalid messageIndex: ${chatID}`);
                }
                const role = options?.role;
                const cbsConditions: CbsConditions = {
                    ...(role ? { chatRole: role } : {}),
                    ...(options?.cbsConditions ?? {}),
                };
                // The captured chat throughout (the hook's, else the one selected when the call came), so a
                // selection change during the load does not redirect the parse.
                const chatRef = context ? context.chatRef : { chaId: char.chaId, chatId: chat.id };
                const parseArg = {
                    chara: char,
                    chatRef,
                    chatID,
                    role,
                    runVar,
                    rmVar: options?.rmVar,
                    tokenizeAccurate: options?.tokenizeAccurate,
                    cbsConditions,
                };
                // Inside a hook, the hook's preset and persona, not the tab's selection.
                const parsed = context
                    ? risuChatParserScoped(text ?? "", parseArg, {
                          presetId: context.presetId,
                          modelPresetId: context.modelPresetId,
                          personaId: context.personaId,
                      })
                    : risuChatParser(text ?? "", parseArg);

                if (!options?.processRegex) {
                    return parsed;
                }

                // The server transform, for the hook's chat, preset, and persona when inside one. Without a
                // context (no chat, a chat not saved on the server yet) the regex stage is skipped.
                const transform = captureTransform(chatID, {
                    chatRef,
                    pluginContext: context,
                });
                if (!transform) {
                    return parsed;
                }
                return (
                    await serverProcessScript(char, parsed, "editprocess", chatID, cbsConditions, transform, "message")
                ).data;
            } finally {
                release?.();
            }
        },
        /**
         * Captures the indexed chat and owner before dbWrite consent and loading. Invalid indexes and
         * deleted or replaced owners write nothing; even invalid indexes require consent first.
         */
        setChatToIndex: async (characterIndex: number, chatIndex: number, chat: any, options?: PluginWriteOptions) => {
            if (refuseTransformWrite("setChatToIndex")) return;
            const chaId = pluginCharacterList()[characterIndex]?.chaId;
            const chatId =
                chaId !== undefined && Number.isInteger(chatIndex) && chatIndex >= 0
                    ? chatMemberPage(chaId, chatIndex, chatIndex + 1)[0]?.id
                    : undefined;
            const owner = chaId === undefined ? undefined : chatOwnerToken(chaId);
            const baseline = capturePluginRead(readOwner, options?.readToken ?? chat?.[PLUGIN_READ_TOKEN]);
            const suppliedId = chat?.id;
            const safety = writeSafety();
            let detachFailed = false;
            try {
                chat = stripPluginReadTokens(structuredClone(chat));
            } catch {
                detachFailed = true;
            }
            if (await refuseDbWrite("setChatToIndex")) return;
            if (detachFailed) {
                warnMutationRefused("a chat", new MutationValidationError("chat", "expected cloneable data"));
                return;
            }
            if (chaId === undefined || chatId === undefined || !chat || typeof chat !== "object") {
                return;
            }
            if (typeof suppliedId !== "string" || suppliedId !== chatId) {
                console.warn(
                    `[RisuAI Plugin: ${identity.name}] Refused setChatToIndex: the supplied chat.id does not match the captured target`,
                );
                return options ? { applied: false, conflicts: ["id"] } : undefined;
            }
            if (unloading || !pluginCharacter(chaId) || chatOwnerToken(chaId) !== owner) return;
            const ref = { chaId, chatId };
            const release = pinChat(ref);
            try {
                if (
                    !isActiveChat(ref) ||
                    !(await ensureChatLoaded(ref)) ||
                    !pluginCharacter(chaId) ||
                    !isActiveChat(ref) ||
                    chatOwnerToken(chaId) !== owner
                )
                    return;
                if (unloading || safety.epoch !== getResourceEpoch()) return;
                const read = currentPluginRead(safety, baseline, "chat", chaId, chatId);
                if (!read && !legacyUnsafeWrites()) {
                    safety.blocked(`chat ${chatId}: a valid, unused read token is required`);
                    return options ? safety.result : undefined;
                }
                try {
                    const result = applyChatResult(
                        chatWriteBaseline(read) ?? captureChatBaseline(ref),
                        chat,
                        pluginPreservedChatKeys,
                        {
                            strict: !!read || !legacyUnsafeWrites(),
                            onConflict: (field) => blockedUnsafeWrite(`chat ${chatId}.${field}: concurrent edit`),
                        },
                    );
                    if (read && result.applied && result.conflicts.length === 0) consumePluginRead(read);
                    return options ? result : undefined;
                } catch (error) {
                    console.warn(
                        "[Plugin] Skipped a chat change (a message being generated, or a refused field)",
                        error,
                    );
                }
            } finally {
                release();
            }
        },
        getCurrentCharacterIndex: () => {
            const context = targetContext();
            if (context) return contextMember(context).characterIndex;
            return pluginCharacterList().findIndex((entry) => entry?.chaId === selection.characterId);
        },
        getCurrentChatIndex: () => {
            const context = targetContext();
            if (context) {
                return contextMember(context).chatIndex;
            }
            const char = pluginCharacter(selection.characterId);
            if (!char) throw new TypeError("No character selected");
            return selectedChatIndex(char.chaId);
        },
        getCurrentLorebookEntries: async () => {
            // The target's chat, else the one selected when the call came, loaded first (its local lore
            // and its chat modules' lore are part of the result).
            const context = targetContext();
            if (context) {
                contextMember(context);
            }
            const ref = context ? context.chatRef : currentChatRef();
            const chaId = ref?.chaId ?? selection.characterId;
            const owner = ref ? chatOwnerToken(ref.chaId) : "";
            if (!(await permission("db", "once"))) return [];
            if (!ref) {
                const char = pluginCharacter(chaId);
                return char ? $state.snapshot([...(char.globalLore ?? []), ...getModuleLorebooks()]) : [];
            }
            const release = pinChat(ref);
            try {
                checkPluginChat(ref, owner);
                const loaded = await ensureChatLoaded(ref);
                checkPluginChat(ref, owner, !!loaded);
                const { character, chat } = context
                    ? contextTarget(context)
                    : {
                          character: pluginCharacter(ref.chaId),
                          chat: findChat(ref),
                      };
                if (!character || !chat) {
                    throw new PluginTargetGoneError(character ? "chat" : "character");
                }
                return $state.snapshot([
                    ...mergeOwnerLore(character.globalLore ?? [], chat.loreOverrides ?? []).lore,
                    ...(chat.localLore ?? []),
                    ...getModuleLorebooks(ref),
                ]);
            } finally {
                release();
            }
        },
        //New names for character APIs, to match API naming conventions
        getCharacter: () => getChar(),
        /** Requires dbWrite and keeps the character captured at entry; see `setChar`. */
        setCharacter: (char: any, options?: PluginWriteOptions) =>
            setCharacterWithPermission("setCharacter", char, undefined, options),

        showContainer: (
            //more types may be added in future
            type: "fullscreen" = "fullscreen",
        ) => {
            if (chat) return;
            iframe.style.display = "block";

            switch (type) {
                case "fullscreen": {
                    //move iframe to body if not already there
                    if (iframe.parentElement !== document.body) {
                        document.body.appendChild(iframe);
                    }

                    //Make iframe cover whole screen
                    iframe.style.position = "fixed";
                    iframe.style.top = "0";
                    iframe.style.left = "0";
                    iframe.style.width = "100%";
                    iframe.style.height = "100%";
                    iframe.style.border = "none";
                    iframe.style.zIndex = "1000";
                    break;
                }
                default: {
                    return;
                }
            }
        },
        hideContainer: () => {
            if (chat) return;
            iframe.style.display = "none";
            makeNewFrames();
        },
        getRootDocument: async () => {
            // A chat instance has no root document, whatever `mainDom` answers.
            if (chat) return null;
            const conf = await permission("mainDom");
            if (!conf) {
                return null;
            }
            return new SafeDocument(document);
        },
        registerSetting: (
            name: string,
            callback: any,
            icon: string = "",
            iconType: "html" | "img" | "none" = "none",
            id?: string,
        ) => {
            if (refuseRegistration("registerSetting")) return;
            if (iconType !== "html" && iconType !== "img" && iconType !== "none") {
                throw new Error("iconType must be 'html', 'img' or 'none'");
            }
            if (typeof name !== "string" || name.trim() === "") {
                throw new Error("name must be a non-empty string");
            }
            const menuId = id || v4();
            if (chat) return { id: menuId };
            const menuDef: MenuDef = $state({ id: menuId, name, icon, iconType: "none", callback });
            showIcon(menuDef, icon, iconType);
            const existingIndex = additionalSettingsMenu.findIndex((item) => item.id === menuId);
            if (existingIndex !== -1) {
                additionalSettingsMenu[existingIndex] = menuDef;
                retainCleanup("menu", menuId, makeMenuUnloadCallback(existingIndex, additionalSettingsMenu));
                return { id: menuId };
            }
            const index = additionalSettingsMenu.push(menuDef) - 1;
            retainCleanup("menu", menuId, makeMenuUnloadCallback(index, additionalSettingsMenu));
            return { id: menuId };
        },
        registerBodyIntercepter: async (callback: (body: any, type: string) => any) => {
            if (refuseRegistration("registerBodyIntercepter")) return;
            if ((await permission("replacer")) === false) {
                return null;
            }
            if (refuseRegistration("registerBodyIntercepter")) return null;

            const id = v4();
            if (chat) return { id };
            bodyIntercepterStore.push({
                id,
                callback: withContext(callback),
            });
            retainCleanup("interceptor", id, () => {
                const index = bodyIntercepterStore.findIndex((item) => item.id === id);
                if (index !== -1) {
                    bodyIntercepterStore.splice(index, 1);
                }
            });
            return { id: id };
        },

        unregisterBodyIntercepter: (id: string) => {
            if (chat) return;
            forgetCleanup("interceptor", id);
            const index = bodyIntercepterStore.findIndex((item) => item.id === id);
            if (index !== -1) {
                bodyIntercepterStore.splice(index, 1);
            }
        },

        registerButton: (
            arg: {
                name: string;
                icon: string;
                iconType: "html" | "img" | "none";
                location?: "action" | "chat" | "hamburger";
                id?: string;
            },
            callback: () => void,
        ) => {
            if (refuseRegistration("registerButton")) return;
            let { name, icon, iconType, location, id: providedId } = arg;
            location = location || "action";
            if (iconType !== "html" && iconType !== "img" && iconType !== "none") {
                throw new Error("iconType must be 'html', 'img' or 'none'");
            }
            if (typeof name !== "string" || name.trim() === "") {
                throw new Error("name must be a non-empty string");
            }
            if (typeof icon !== "string") {
                throw new Error("icon must be a string");
            }
            const id = providedId || v4();
            if (chat) return { id };
            const menuDef: MenuDef = $state({ name, icon, iconType: "none", callback, id });
            showIcon(menuDef, icon, iconType);

            const buttonStores = [additionalFloatingActionButtons, additionalHamburgerMenu, additionalChatMenu];
            for (const store of buttonStores) {
                const existingIndex = store.findIndex((item) => item.id === id);
                if (existingIndex !== -1) {
                    store[existingIndex] = menuDef;
                    retainCleanup("menu", id, makeMenuUnloadCallback(existingIndex, store));
                    return { id };
                }
            }

            const add = (store: MenuDef[]) => {
                const index = store.push(menuDef) - 1;
                retainCleanup("menu", menuDef.id, makeMenuUnloadCallback(index, store));
            };
            switch (location) {
                case "action": {
                    add(additionalFloatingActionButtons);
                    break;
                }
                case "hamburger": {
                    add(additionalHamburgerMenu);
                    break;
                }
                case "chat": {
                    add(additionalChatMenu);
                    break;
                }
                default: {
                    throw new Error("Invalid location for button");
                }
            }
            return { id };
        },
        setChatPanel: (
            content: string | null,
            options: {
                id?: string;
                className?: string;
            } = {},
        ) => {
            if (refuseRegistration("setChatPanel")) return;
            const id = options.id || `${plugin.name}:default`;
            // Before the claim: a claim alone would void a main instance's call waiting for consent.
            if (chat) return { id };
            // A call that waits for consent applies only while it is still the latest for its panel.
            const call = claimChatPanel(id);

            if (content === null || content === "") {
                forgetCleanup("panel", id);
                removeChatPanel(id);
                return { id };
            }

            if (typeof content !== "string") {
                throw new Error("content must be a string or null");
            }

            const className =
                typeof options.className === "string"
                    ? DOMPurify.sanitize(options.className, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] })
                    : undefined;
            const show = (styles = true) => {
                const root = DOMPurify.sanitize(content, {
                    RETURN_DOM: true,
                    FORBID_TAGS: styles ? [] : ["style"],
                }) as HTMLElement;
                closeFiles(root, id, () => {
                    if (chatPanelCalls.get(id) === call) show(styles);
                });
                // Nothing if a style element survives that must not.
                const html = !styles && hasStyleElement(root.innerHTML) ? "" : root.innerHTML;
                const panel = { id, pluginName: plugin.name, html, className };
                const existingIndex = chatPanelStore.findIndex((item) => item.id === id);
                if (existingIndex !== -1) {
                    chatPanelStore[existingIndex] = panel;
                } else {
                    chatPanelStore.push(panel);
                }
                // Svelte wraps inserted entries. Capture the stored identity to preserve a later replacement.
                const registered = chatPanelStore[existingIndex === -1 ? chatPanelStore.length - 1 : existingIndex];
                retainCleanup("panel", id, () => {
                    if (chatPanelStore.find((entry) => entry.id === id) === registered) removeChatPanel(id);
                });
                return { id };
            };

            if (!hasStyleElement(DOMPurify.sanitize(content))) return show();
            // The panel is inserted into the main document, where a style element's rules reach the whole app.
            return permission("globalStyle").then((allowed) => {
                if (refuseRegistration("setChatPanel")) return;
                if (chatPanelCalls.get(id) !== call) return { id };
                return show(allowed);
            });
        },
        registerMCP: (...[arg, getToolList, callTool]: Parameters<typeof registerMCPModule>) => {
            if (refuseRegistration("registerMCP") || chat) return;
            const client = registerMCPModule(arg, withContext(getToolList), withContext(callTool));
            retainCleanup("mcp", arg.identifier, () => {
                if (registeredCustomPluginMCPs.get(arg.identifier) === client) {
                    return unregisterMCPModule(arg.identifier);
                }
            });
        },
        unregisterMCP: async (identifier: string) => {
            if (chat) return;
            forgetCleanup("mcp", identifier);
            return unregisterMCPModule(identifier);
        },
        unregisterUIPart: (id: string) => {
            if (chat) return;
            forgetCleanup("menu", id);
            forgetCleanup("panel", id);
            const removeFromMenuStore = (menuStore: MenuDef[]) => {
                const index = menuStore.findIndex((item) => item.id === id);
                if (index !== -1) {
                    menuStore.splice(index, 1);
                }
            };

            removeFromMenuStore(additionalSettingsMenu);
            removeFromMenuStore(additionalFloatingActionButtons);
            removeFromMenuStore(additionalHamburgerMenu);
            removeFromMenuStore(additionalChatMenu);
            removeChatPanel(id);
        },
        log: (message: string) => {
            console.log(`[RisuAI Plugin: ${plugin.name}] ${message}`);
        },
        createMutationObserver(callback: SafeMutationCallback): SafeMutationObserver {
            if (refuseRegistration("createMutationObserver")) return;
            return new SafeMutationObserver(callback, instance, () => !unloading);
        },
        onUnload: (callback: () => void) => {
            if (refuseRegistration("onUnload")) return;
            if (typeof callback !== "function") {
                console.warn(`[RisuAI Plugin: ${identity.name}] Refused onUnload without a function`);
                return;
            }
            addPluginUnloadCallback(instance, callback);
        },
        /**
         * Storage writes resolve when queued; later losses from `src/ts/storage/resourceSync.svelte.ts`
         * go to every listener. `customStorage` only flags custom keys or a reserved namespace's own
         * shape: revealing custom key names requires `db` permission. This listener needs no permission
         * and gets no hook context; an existing ambient context can still apply. It is not awaited;
         * rejections are logged and unload removes it.
         */
        onStorageDiscarded: (callback: (event: StorageDiscardedEvent) => unknown) => {
            if (refuseRegistration("onStorageDiscarded")) return;
            cleanupRegistrations.get("storageDiscarded")?.get(callback)?.dispose();
            const unsubscribe = onPluginStorageDiscarded((lost) => {
                const keys = new Set(lost.pluginStorage);
                if (!identity.name.includes("\u0000")) {
                    const prefix = `${identity.name}\u0000`;
                    for (const key of lost.ownedPluginStorage) {
                        if (key.startsWith(prefix)) keys.add(key.slice(prefix.length));
                    }
                    if (lost.ownedPluginStorage.includes(identity.name)) {
                        // A rolled-back clear can expose legacy keys again in the now-settled store.
                        for (const key of ownedPluginStorageKeys(identity.name)) {
                            if (!hasOwnedPluginStorageItem(identity.name, key)) keys.add(key);
                        }
                    }
                }
                const event: StorageDiscardedEvent = {
                    type: "storageDiscarded",
                    pluginStorage: [...keys],
                    localPluginStorage: lost.localPluginStorage,
                    customStorage: lost.customStorage,
                };
                // Not awaited: the save adapter goes on; a sandbox that is gone rejects the call.
                Promise.resolve()
                    .then(() => callback(event))
                    .catch((error) => {
                        console.error(`[RisuAI Plugin: ${plugin.name}] storageDiscarded listener failed`, error);
                    });
            });
            retainCleanup("storageDiscarded", callback, unsubscribe);
        },
        offStorageDiscarded: (callback: (event: StorageDiscardedEvent) => unknown) => {
            cleanupRegistrations.get("storageDiscarded")?.get(callback)?.dispose();
            forgetCleanup("storageDiscarded", callback);
        },
        getFetchLogs: async () => {
            const unsafeFetchLog = getFetchLogs();
            const conf = await permission("fetchLogs");
            if (!conf) {
                return null;
            }
            return unsafeFetchLog.map((log) => ({
                url: pluginFetchLogUrl(log.url),
                body: log.body,
                status: log.status,
                response: log.response,
            }));
        },

        // A chat instance opens no dialog: its messages go to the console, and a confirmation is declined.
        alert: (msg: string) => {
            if (chat) {
                console.log(`[RisuAI Plugin: ${plugin.name}] ${msg}`);
                return;
            }
            return alertNormal(msg);
        },
        alertConfirm: (msg: string) => {
            if (chat) return Promise.resolve(false);
            return alertConfirm(msg);
        },
        alertError: (msg: string) => {
            if (chat) {
                console.error(`[RisuAI Plugin: ${plugin.name}] ${msg}`);
                return;
            }
            return alertError(msg);
        },
        getRuntimeInfo: () => {
            return {
                apiVersion: "3.0",
                platform: "node",
                saveMethod: "local",
            };
        },
        getLocalPluginStorage: () => {
            return new SafeLocalPluginStorage();
        },
        checkCharOrder: () => {
            if (refuseTransformWrite("checkCharOrder")) return;
            return checkCharOrder();
        },
        requestPluginPermission: (permissionDesc: string) => {
            return permission(permissionDesc as any);
        },
        //Internal use APIs
        _getPropertiesForInitialization: () => {
            const v = {
                apiVersion: "3.0",
                apiVersionCompatibleWith: ["3.0"],
            } as any;

            v.list = Object.keys(v);

            return v;
        },
        // The mutation boundary scopes v3 storage to the loaded plugin's identity. A listed
        // instance-local key never reaches it: its value lives in this instance's memory.
        // Only explicit expectations guard writes; callers saving from memory keep per-key LWW.
        _getPluginStorage: async (key: string) => {
            const name = String(key);
            if (instanceLocalKeys?.has(name)) {
                const text = instanceLocalValues.get(name);
                return text === undefined ? null : JSON.parse(text);
            }
            return getOwnedPluginStorageValue(identity.name, name);
        },
        _getPluginStorageEntry: async (key: string) => {
            const name = String(key);
            return instanceLocalKeys?.has(name)
                ? localStorageEntry(name)
                : readOwnedPluginStorageItem(identity.name, name);
        },
        _setPluginStorage: async (key: string, value: any, options?: PluginStorageExpectation) => {
            //JSON round trip rejects values the save file cannot hold, e.g. BigInt; the store rejects a removed plugin
            const json = JSON.stringify(value);
            const name = String(key);
            if (instanceLocalKeys?.has(name)) {
                checkLocalStorageExpectation(name, options);
                const data = json === undefined ? null : JSON.parse(json);
                requireJsonData(name, data);
                // Kept as text, so neither the caller's object nor a value read later aliases it.
                instanceLocalValues.set(name, JSON.stringify(data));
                instanceStorageRevision++;
                return;
            }
            setOwnedPluginStorageItem(identity.name, name, json === undefined ? null : JSON.parse(json), options);
        },
        _removePluginStorage: async (key: string, options?: PluginStorageExpectation) => {
            const name = String(key);
            if (instanceLocalKeys?.has(name)) {
                checkLocalStorageExpectation(name, options);
                instanceLocalValues.delete(name);
                instanceStorageRevision++;
                return;
            }
            removeOwnedPluginStorageItem(identity.name, name, options);
        },
        _clearPluginStorage: async (expectedRevision?: number) => {
            clearOwnedPluginStorage(identity.name, expectedRevision);
            instanceLocalValues.clear();
            instanceStorageRevision++;
        },
        _keyPluginStorage: async (index: number) => {
            if (instanceLocalKeys) return instanceVisibleKeys(instanceLocalKeys)[index] ?? null;
            return ownedPluginStorageKeyAt(identity.name, index);
        },
        _keysPluginStorage: async () => {
            if (instanceLocalKeys) return instanceVisibleKeys(instanceLocalKeys);
            return ownedPluginStorageKeys(identity.name);
        },
        _lengthPluginStorage: async () => {
            if (instanceLocalKeys) return instanceVisibleKeys(instanceLocalKeys).length;
            return ownedPluginStorageKeyCount(identity.name);
        },
        _getSafeLocalStorage: (key: string) => safeLocalStorage.getItem(key),
        _setSafeLocalStorage: (key: string, value: string) => safeLocalStorage.setItem(key, value),
        _removeSafeLocalStorage: (key: string) => safeLocalStorage.removeItem(key),
        _clearSafeLocalStorage: () => safeLocalStorage.clear(),
        _keySafeLocalStorage: (index: number) => safeLocalStorage.key(index),
        _keysSafeLocalStorage: () => safeLocalStorage.keys(),
        searchTranslationCache: async (partialKey: string) => {
            return (await permission("db", "once")) ? searchLLMCache(partialKey) : [];
        },
        getTranslationCache: async (key: string) => {
            return (await permission("db", "once")) ? getLLMCache(key) : null;
        },
        _getAliases: () => {
            return {
                pluginStorage: {
                    getItem: "_getPluginStorage",
                    getItemWithVersion: "_getPluginStorageEntry",
                    setItem: "_setPluginStorage",
                    removeItem: "_removePluginStorage",
                    clear: "_clearPluginStorage",
                    key: "_keyPluginStorage",
                    keys: "_keysPluginStorage",
                    length: "_lengthPluginStorage",
                },
                safeLocalStorage: {
                    getItem: "_getSafeLocalStorage",
                    setItem: "_setSafeLocalStorage",
                    removeItem: "_removeSafeLocalStorage",
                    clear: "_clearSafeLocalStorage",
                    key: "_keySafeLocalStorage",
                    keys: "_keysSafeLocalStorage",
                },
            };
        },
        /**
         * Pins the hook's chat and passes its context to parsing and provider hooks through
         * `src/ts/process/request/request.ts`. Model selection uses the captured prompt/model preset
         * ids and their current values; a gone preset returns a failed request. Without context the
         * settings views supply the presets. Any model whose resolved format is Plugin needs
         * `allowPlugins: true`: `pluginmodel:::` models, the legacy `custom` model, and reverse-proxy
         * profiles using that format.
         */
        runLLMModel: async (options: {
            mode: ModelModeExtended;
            messages: OpenAIChat[];
            staticModel?: string;
            allowPlugins?: boolean;
            abortSignal?: AbortSignal;
        }) => {
            const callSignal = hostCallSignal();
            if (options.abortSignal != null && !(options.abortSignal instanceof AbortSignal)) {
                throw new TypeError("abortSignal must be an AbortSignal");
            }
            if (options.messages.some((message) => message.multimodals?.some(isFileAddress))) {
                throw new Error(
                    "runLLMModel takes the files of a message as data (a data: URL), not as a web address: the provider would load it from a server that the user did not allow. Fetch the file and pass its data.",
                );
            }
            // With a target, the request is for its chat (refused when it is gone), and its plugin
            // hooks get that context. Only a hook's context can name a job callback as the parent.
            const context = targetContext();
            if (context) {
                contextMember(context);
            }
            // The hook's chat stays loaded for the request (a plugin provider may read it), and the
            // request refuses it once it was replaced (its owner when the call came).
            const chatOwner = context ? chatOwnerToken(context.chatRef.chaId) : undefined;
            const signals = [unloadController.signal];
            if (callSignal) signals.push(callSignal);
            if (options.abortSignal != null) signals.push(options.abortSignal);
            const { signal: abortSignal, dispose } = combineAbortSignals(signals);
            try {
                const response = await withRequestChat(
                    context?.chatRef ?? null,
                    () => {
                        if (context) contextMember(context);
                        return requestChatDataMain(
                            {
                                formated: options.messages,
                                bias: {},
                                staticModel: options.staticModel,
                                ...(context ? { chatRef: context.chatRef, pluginContext: context, chatOwner } : {}),

                                // Calls into plugin-provided models are blocked by default to
                                // guard against accidental IPC loops between provider plugins.
                                // Plugin authors who need to reach the user's plugin-supplied
                                // main or auxiliary model (e.g. a TTS preprocessor that
                                // rewrites text with the configured otherAx model) can opt in
                                // explicitly with `allowPlugins: true`, accepting responsibility
                                // for avoiding provider-to-provider call loops.
                                blockPlugins: !options.allowPlugins,
                            },
                            options.mode,
                            abortSignal,
                        );
                    },
                    chatOwner,
                );
                if (response?.type !== "streaming") dispose();
                return response;
            } catch (error) {
                dispose();
                throw error;
            }
        },
        similaritySearchScored: async (query: string, documents: string[]): Promise<[string, number][]> => {
            const callSignal = hostCallSignal();
            if (unloading || callSignal?.aborted) return [];
            const conf = await permission("embedding", "periodically");
            if (!conf || unloading || callSignal?.aborted) {
                return [];
            }
            if (typeof query !== "string") {
                throw new Error("query must be a string");
            }
            if (!Array.isArray(documents) || !documents.every((text) => typeof text === "string")) {
                throw new Error("documents must be an array of strings");
            }
            const processer = new HypaProcesser();
            await processer.addText([...new Set(documents)]);
            if (unloading || callSignal?.aborted) {
                return [];
            }
            return await processer.similaritySearchScored(query);
        },
        createEmbeddingIndex: async (): Promise<EmbeddingIndex | null> => {
            const callSignal = hostCallSignal();
            if (unloading || callSignal?.aborted) return null;
            const conf = await permission("embedding", "periodically");
            if (!conf || unloading || callSignal?.aborted) {
                return null;
            }
            const processer = new HypaProcesser();
            return new EmbeddingIndex(
                processer,
                () => permission("embedding", "periodically"),
                () => unloading,
            );
        },
        sendChat: async (message: string) => {
            if (refuseTransformWrite("sendChat")) return false;
            const context = targetContext();
            // Consent must not move a context-free send to a chat opened while the dialog waits.
            const ref = context ? context.chatRef : currentChatRef();
            const owner = ref ? chatOwnerToken(ref.chaId) : undefined;
            const missingCharacter = ref && !pluginCharacter(ref.chaId);
            const conf = await permission("sendChat");
            if (!conf) {
                return false;
            }

            if (typeof message !== "string") {
                throw new Error("Message must be a string");
            }

            // A hook's chat that is gone refuses the call at once.
            if (missingCharacter || (ref && !pluginCharacter(ref.chaId))) throw new PluginTargetGoneError("character");
            if (context) {
                contextMember(context);
            }

            if (getModelInfoForMode("model", context ?? undefined).id.startsWith("pluginmodel:::")) {
                // Executing plugin provider is block because it can be used for loopholes for ipc right now.
                throw new Error("Sending chat with plugin-based model is currently blocked");
            }

            // Refused while the target chat has work of its own (a send of this tab, a followed job,
            // or a lock), as a generation hook's chat in a job channel callback always does.
            // Also refused while any job callback runs in this tab: a hook that waited for the new
            // job would hold the channel lane that job's callbacks need.
            const refuseBusy = () => {
                if ((ref && isChatBusy(ref)) || channelCallbacksRunning()) {
                    throw new Error("A chat is already in progress");
                }
            };
            refuseBusy();

            const release = ref ? pinChat(ref) : undefined;
            try {
                // Loaded first, the target found again after the load.
                if (ref) {
                    // The same chat after the load: deleted or replaced meanwhile (even under the same
                    // ids) refuses the call.
                    checkPluginChat(ref, owner!);
                    const loaded = await ensureChatLoaded(ref);
                    // A pinned chat's override check below reads its version snapshot from the cache:
                    // loaded here, before the step that must not await.
                    if (overrideOwnerUnloaded(ref)) await loadOverrideOwner(ref);
                    checkPluginChat(ref, owner!, !!loaded);
                }
                const target = context ? contextTarget(context) : undefined;
                const char = target?.character ?? pluginCharacter(ref?.chaId ?? selection.characterId);
                if (!char) {
                    throw new Error("No character selected");
                }

                const chat = target ? target.chat : ref ? findChat(ref) : undefined;
                if (!chat) {
                    throw new Error("No active chat found");
                }

                // Again after the load: from here to the send's registry entry nothing awaits.
                refuseBusy();

                // The hook's chat, else the selection captured before consent.
                const sendTarget = { chaId: char.chaId, chatId: chat.id };
                // Orphaned lore overrides refuse it before the message is appended, as the server would
                // after: the alert names them, and the answer is false like a refused send.
                if (refuseOrphanedOverrides(sendTarget)) {
                    return false;
                }

                checkPluginChat(sendTarget, owner!);
                if (!checkServerJobBinding(sendTarget)) return false;
                // While a plugin is withheld here the send would run without it: refused before the message.
                const pluginRefusal = localSendRefusal();
                if (pluginRefusal) {
                    alertError(pluginRefusal);
                    return false;
                }
                if (message && chat.id) {
                    appendMessage(sendTarget, { role: "user", data: message, time: Date.now() });
                    checkPluginChat(sendTarget, owner!);
                }

                return await processSendChat(
                    -1,
                    context ? { target: context.chatRef, pluginContext: context } : { target: sendTarget },
                );
            } finally {
                release?.();
            }
        },
        addPluginChannelListener: (channelName: string, callback: Function) => {
            if (refuseRegistration("addPluginChannelListener") || chat) return;
            const name = plugin.name;
            let channels = pluginChannels.get(name);
            if (!channels) pluginChannels.set(name, (channels = new Map()));
            channels.set(channelName, callback);
            retainCleanup("channel", channelName, () => {
                const current = pluginChannels.get(name);
                if (!current || current.get(channelName) !== callback) return;
                current.delete(channelName);
                if (current.size === 0) pluginChannels.delete(name);
            });
        },
        postPluginChannelMessage: (pluginName: string, channelName: string, message: any) => {
            const currentPluginName = plugin.name;
            const receiverPlugin = settings.plugins.find((p) => p.name === pluginName);

            if (!receiverPlugin) {
                console.warn(
                    `[RisuAI Plugin: ${currentPluginName}] Attempted to send message to non-existent plugin '${pluginName}' on channel '${channelName}'.`,
                );
                return;
            }

            if (!receiverPlugin.allowedIPC?.includes(currentPluginName)) {
                console.warn(
                    `[RisuAI Plugin: ${currentPluginName}] Attempted to send message to plugin '${pluginName}' but receiver plugin does not allow IPC communication from this plugin. declare //@allowed-ipc ${currentPluginName} in the reciver plugin script to allow IPC communication.`,
                );
                return;
            }

            if (!plugin.allowedIPC?.includes(receiverPlugin.name)) {
                console.warn(
                    `[RisuAI Plugin: ${currentPluginName}] Attempted to send message to plugin '${pluginName}' but the sender plugin does not allow IPC communication to this plugin. declare //@allowed-ipc ${receiverPlugin.name} in the sender plugin script to allow IPC communication.`,
                );
                return;
            }

            const callback = pluginChannels.get(pluginName)?.get(channelName);
            if (callback) {
                callGuestCallback(callback, message, {
                    sender: currentPluginName,
                    channel: channelName,
                });
            }
        },
        saveSecretHeader: async (key: string, value: string | string[]) => {
            //TODO: Implement server-side secret storage with write-only access for plugins, to enhance security when handling sensitive information like API keys.
            //This will have rate-limit, to prevent saving it publicly and writing as secret every time before using it.
            console.warn(
                `[RisuAI Plugin: ${plugin.name}] saveSecretHeader is not implemented yet. This API is intended for securely storing sensitive information like API keys with write-only access for plugins. Please avoid using this API until it is implemented.`,
            );
        },
    };
};

/** A plugin's loaded main instance: at most one per internal name, in `v3PluginInstances`. */
export type V3PluginInstance = PluginIdentity & {
    /** The entry the instance was loaded with: its API reads the name and `allowedIPC` there. */
    plugin: RisuPlugin;
    executableScript: string;
    host: SandboxHost;
    record: PluginInstanceRecord;
    iframe: HTMLIFrameElement;
    /** The servers its frame may load files from, and its chat instances' frames too. */
    fileServers: readonly string[];
};

const v3PluginInstances: V3PluginInstance[] = [];

/**
 * A chat instance: a second sandbox of a loaded plugin, serving one chat (`PluginInstanceRole`). It
 * runs what its main instance was loaded with (script, identity, `allowedIPC`), whatever the
 * plugin list says by now.
 */
export type ChatPluginInstance = {
    readonly chatRef: ChatRef;
    /** The chat's owner lifetime (`chatOwnerToken`) when the instance was created. */
    readonly owner: string;
    /** Its context owner, its private hook sets (no reader of `pluginHooks` walks them) and its unload callbacks. */
    readonly record: PluginInstanceRecord;
    readonly host: SandboxHost;
    readonly iframe: HTMLIFrameElement;
    /** The main instance that was loaded when this one started. */
    readonly main: V3PluginInstance;
    /**
     * How the guest's start ended, `failed` also when the sandbox could not be started at all.
     * Never rejects. A start that ended `failed` or `stopped` disposes the instance.
     */
    readonly start: Promise<GuestStartup>;
};

/** How long a chat instance may take to become ready (`chatInstanceReady`), and the longest one `ensureChatInstances` waits. */
export const CHAT_INSTANCE_READY_MS = 15_000;
/** A chat instance that no job's bindings name and whose sandbox stayed idle this long is disposed. */
export const CHAT_INSTANCE_IDLE_MS = 5 * 60_000;
/** How many chat instances of one plugin name `ensureChatInstances` keeps alive, starting ones included. */
export const CHAT_INSTANCES_PER_PLUGIN = 4;

/** Chat instances by plugin name and chat. `v3PluginInstances` holds main instances only. */
const chatPluginInstances = new Map<string, ChatPluginInstance>();
/** The disposal of each instance whose disposal began: such an instance is retiring or gone. */
const chatInstanceDisposals = new WeakMap<ChatPluginInstance, Promise<void>>();
/** Every chat instance whose sandbox is not terminated yet: the table's rows and the instances still retiring. */
const liveChatInstances = new Set<ChatPluginInstance>();
const chatInstanceKey = (name: string, ref: ChatRef) => JSON.stringify([name, ref.chaId, ref.chatId]);

/** What the host keeps about a chat instance between its start and its disposal. */
type ChatInstanceLife = {
    /** How its start ended, once it did. */
    startup?: GuestStartup;
    /** The recorded job bindings (`bindChatInstances`) that name it. */
    bindings: number;
    /** The `ensureChatInstances` waits still waiting for it. */
    waiters: number;
    /** Its place in the order of use: its start, an ensure that asked for it or got it ready, a binding. */
    usedAt: number;
    /** Disposes it, as a failure, when the time is up; cancelled as soon as it is ready (`chatInstancesDue`). */
    readyDeadline?: ReturnType<typeof setTimeout>;
    /** Disposes it once it stayed unbound and idle for `CHAT_INSTANCE_IDLE_MS`. */
    idleTimer?: ReturnType<typeof setTimeout>;
};
const chatInstanceLives = new WeakMap<ChatPluginInstance, ChatInstanceLife>();
let chatInstanceUses = 0;

/**
 * Main instances that get no chat instance again, for any chat: one of theirs failed to start or
 * was not ready in time. A reload loads a new main instance, which may try again.
 */
const chatInstancesRefused = new WeakSet<V3PluginInstance>();
/** The chat instances whose time to become ready is running (`startReadyDeadline`). */
const chatInstancesDue = new Set<ChatPluginInstance>();
/** The waits of `ensureChatInstances`, called whenever a chat instance's readiness or life may have changed. */
const chatInstanceWatchers = new Set<() => void>();
/** `loadV3Plugins` calls in flight: while main instances are being replaced, no chat instance is asked for. */
let pluginLoadsRunning = 0;

/**
 * Looks at the chat instances again: one that is ready now is in time, and the waits for chat
 * instances are woken. Called after a script handler, replacer or chat listener was registered or
 * removed by any instance, when a chat instance's start settled, when one's disposal began, and
 * when a main instance stopped getting chat instances. Readiness changes at no other moment, so
 * nothing polls.
 */
function chatInstancesChanged() {
    for (const instance of [...chatInstancesDue]) {
        if (chatInstanceReady(instance)) endReadyDeadline(instance);
    }
    for (const watcher of [...chatInstanceWatchers]) watcher();
}

function endReadyDeadline(instance: ChatPluginInstance) {
    chatInstancesDue.delete(instance);
    const life = chatInstanceLives.get(instance);
    if (!life) return;
    clearTimeout(life.readyDeadline);
    life.readyDeadline = undefined;
}

/** The plugin's chat instance for `chatRef`: none before a start, and none once its disposal began. */
export function getChatInstance(name: string, chatRef: ChatRef): ChatPluginInstance | undefined {
    const instance = chatPluginInstances.get(chatInstanceKey(name, chatRef));
    return instance && !chatInstanceDisposals.has(instance) ? instance : undefined;
}

/**
 * Whether a job may be bound to the instance: its disposal has not begun, it holds its table row,
 * and its main instance is still the loaded one and still gets chat instances.
 */
function chatInstanceAlive(instance: ChatPluginInstance): boolean {
    return (
        !chatInstanceDisposals.has(instance) &&
        chatPluginInstances.get(chatInstanceKey(instance.main.name, instance.chatRef)) === instance &&
        v3PluginInstances.includes(instance.main) &&
        !chatInstancesRefused.has(instance.main)
    );
}

/**
 * Whether the instance can stand in for its main instance now: its start ended `ready`, and for
 * every hook kind its main instance has entries of in `pluginHooks` at this moment, it has
 * registered the same number. A kind the main instance has no entry of is not compared, and neither
 * are providers or entries no instance is recorded for. The answer can change either way with every
 * registration and removal, so it is asked again wherever it matters.
 */
export function chatInstanceReady(instance: ChatPluginInstance): boolean {
    if (chatInstanceDisposals.has(instance) || chatInstanceLives.get(instance)?.startup !== "ready") return false;
    const owner = instance.main.record.contextOwner;
    const { hooks } = instance.record;
    return (Object.keys(hooks) as PluginHookKind[]).every((kind) => {
        const expected = ownedHookCount(kind, owner);
        return expected === 0 || hooks[kind].size === expected;
    });
}

/**
 * Starts the idle window of an instance that is unbound and idle now, and cancels a running one
 * otherwise. Called when the instance's own sandbox may have become idle, when its last binding
 * was dropped, and when an ensure used it; another instance's work does not reach it. When the
 * window ends both conditions are checked again: an instance busy at that moment starts a new
 * window when its work settles.
 */
function watchChatInstanceIdle(instance: ChatPluginInstance) {
    const life = chatInstanceLives.get(instance);
    if (!life) return;
    clearTimeout(life.idleTimer);
    life.idleTimer = undefined;
    if (chatInstanceDisposals.has(instance) || life.bindings > 0 || !sandboxIdle(instance)) return;
    life.idleTimer = setTimeout(() => {
        life.idleTimer = undefined;
        if (life.bindings === 0 && sandboxIdle(instance)) void disposeChatInstance(instance);
    }, CHAT_INSTANCE_IDLE_MS);
}

/**
 * Gives the instance `CHAT_INSTANCE_READY_MS` to be ready; the first moment it is ends the limit
 * (`chatInstancesChanged`). The limit belongs to the instance, not to a send waiting for it: an
 * instance whose only waiter stopped is still ended if it never becomes ready.
 */
function startReadyDeadline(instance: ChatPluginInstance, life: ChatInstanceLife) {
    clearTimeout(life.readyDeadline);
    chatInstancesDue.add(instance);
    life.readyDeadline = setTimeout(() => {
        endReadyDeadline(instance);
        if (!chatInstanceDisposals.has(instance) && !chatInstanceReady(instance)) failChatInstance(instance);
    }, CHAT_INSTANCE_READY_MS);
}

/**
 * Ends an instance that failed to start or was not ready in time, and stops its main instance from
 * getting chat instances (`chatInstancesRefused`). That main instance's other chat instances are
 * disposed too, except those a job's bindings name: they serve that job to its end
 * (`unbindChatInstances` disposes them then).
 */
function failChatInstance(instance: ChatPluginInstance) {
    const { main } = instance;
    void disposeChatInstance(instance);
    if (chatInstancesRefused.has(main)) return;
    chatInstancesRefused.add(main);
    console.warn(
        `[RisuAI Plugin: ${main.name}] A chat instance did not become ready. The plugin's main instance serves every chat until the plugin is reloaded.`,
    );
    for (const other of [...liveChatInstances]) {
        if (other.main === main && chatInstanceLives.get(other)?.bindings === 0) void disposeChatInstance(other);
    }
    chatInstancesChanged();
}

let chatRemovalsWatched = false;
/** One subscription for every chat instance, made with the first start: a removed chat or character takes its instances along. */
function watchChatRemovals() {
    if (chatRemovalsWatched) return;
    chatRemovalsWatched = true;
    onChatRemoved(({ chaId, chatId }) => {
        for (const instance of [...liveChatInstances]) {
            if (instance.chatRef.chaId === chaId && (chatId === null || instance.chatRef.chatId === chatId)) {
                void disposeChatInstance(instance);
            }
        }
    });
}

/**
 * Starts `main`'s chat instance for `chatRef`, or returns the one it has, whose start may still be
 * in flight (`start`). The instance is in the table before its guest runs and before anything
 * yields. Its sandbox stays hidden and allows no modals; the developer prelude is chosen as for a
 * main instance. Whether the chat exists is not checked here: the instance's first call that needs
 * its chat does that. Job creation asks through `ensureChatInstances`, which also decides whether
 * `main` gets a chat instance and keeps the count per plugin; this function checks neither.
 *
 * From its start the instance:
 * - reports its sandbox's activity under the plugin's name (`onPluginActivity`) and counts for
 *   `pluginWorkIdle` and `pluginBusy`; `pluginsStarted` and boot still wait for main instances only;
 * - has `CHAT_INSTANCE_READY_MS` to become ready (`chatInstanceReady`); one that does not, or whose
 *   start ended `failed`, is disposed and `main` gets no chat instance again (`failChatInstance`);
 * - is disposed after `CHAT_INSTANCE_IDLE_MS` without a binding and without sandbox work
 *   (`watchChatInstanceIdle`), with its chat or character, and with `main` (`unloadV3Plugin`).
 *
 * Throws when `main` is not the loaded instance of its name.
 */
export function startChatInstance(main: V3PluginInstance, chatRef: ChatRef): ChatPluginInstance {
    if (!v3PluginInstances.includes(main)) {
        throw new Error(`Plugin ${main.name} is not loaded`);
    }
    const key = chatInstanceKey(main.name, chatRef);
    const existing = chatPluginInstances.get(key);
    if (existing) {
        if (existing.main === main && !chatInstanceDisposals.has(existing)) return existing;
        // Retiring, or left by an earlier load of the plugin: replaced. Its disposal keeps the new row.
        void disposeChatInstance(existing);
    }

    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    document.body.appendChild(iframe);
    const identity = main;
    const record = createPluginInstanceRecord(createPluginHookSets());
    const target = captureFixedTarget(chatRef);
    const host = new SandboxHost(
        makeRisuaiAPIV3(iframe, main.plugin, identity, record, {
            kind: "chat",
            target,
            // After the refused call returned: tearing down inside it would run unload callbacks in its stack.
            targetGone: () => queueMicrotask(() => void disposeChatInstance(instance)),
        }),
        main.fileServers,
    );
    let settleStart!: (startup: GuestStartup | Promise<GuestStartup>) => void;
    const start = new Promise<GuestStartup>((resolve) => (settleStart = resolve));
    const instance: ChatPluginInstance = {
        chatRef: target.chatRef,
        owner: target.owner,
        record,
        host,
        iframe,
        main,
        start,
    };
    const life: ChatInstanceLife = { bindings: 0, waiters: 0, usedAt: ++chatInstanceUses };
    chatPluginInstances.set(key, instance);
    chatInstanceLives.set(instance, life);
    liveChatInstances.add(instance);
    watchChatRemovals();
    host.onActivityChanged?.(() => {
        notifyPluginWork();
        notifyPluginActivity(identity.name);
        watchChatInstanceIdle(instance);
    });
    host.onDocumentReplaced?.(() => {
        void disposeChatInstance(instance);
        endReplacedPlugin(identity.name, main.host);
    });
    startReadyDeadline(instance, life);
    try {
        host.run(iframe, main.executableScript, {
            ...(settings.ui.enableDevTools ? { guestPrelude: databaseAccessRecorderScript(identity.name) } : {}),
            modals: false,
        });
        settleStart(host.startup);
    } catch (error) {
        console.error(`[RisuAI Plugin: ${identity.name}] Could not start a chat instance:`, error);
        settleStart("failed");
        failChatInstance(instance);
    }
    void start.then((startup) => {
        life.startup = startup;
        if (startup === "failed") {
            failChatInstance(instance);
        } else if (startup === "stopped") {
            // Its sandbox was terminated before the guest reported: by its disposal, which is no failure.
            void disposeChatInstance(instance);
        } else {
            watchChatInstanceIdle(instance);
        }
        chatInstancesChanged();
    });
    return instance;
}

/**
 * Ends one chat instance, once: a later call returns the same disposal. Before returning it marks
 * the instance as retiring, cancels its timers, calls its unload callbacks, the first of which
 * fences its later registrations, and wakes the waits for it. After the callbacks' bounded wait
 * (`runInstanceUnloadCallbacks`) it empties the instance's hook sets, terminates its sandbox,
 * removes its iframe, and removes its table row unless another instance took the row meanwhile.
 * The plugin's permission answers, its pending consent and its main instance are left as they are;
 * a job bound to the instance is served by its main instance from the moment disposal begins. The
 * returned promise never rejects.
 */
export function disposeChatInstance(instance: ChatPluginInstance): Promise<void> {
    const begun = chatInstanceDisposals.get(instance);
    if (begun) return begun;
    let disposed!: () => void;
    const disposal = new Promise<void>((resolve) => (disposed = resolve));
    // Recorded first: an unload callback that comes back here joins this disposal.
    chatInstanceDisposals.set(instance, disposal);
    const { record, host, iframe, main } = instance;
    endReadyDeadline(instance);
    const life = chatInstanceLives.get(instance);
    if (life) {
        clearTimeout(life.idleTimer);
        life.idleTimer = undefined;
    }
    let cleanup: Promise<unknown> = Promise.resolve();
    try {
        cleanup = runInstanceUnloadCallbacks(record);
    } catch (error) {
        console.error(`[RisuAI Plugin: ${main.name}] Error unloading a chat instance:`, error);
    }
    chatInstancesChanged();
    void cleanup.then(() => {
        try {
            for (const hooks of Object.values(record.hooks)) hooks.clear();
            try {
                host.terminate();
            } catch (error) {
                console.error(`[RisuAI Plugin: ${main.name}] Error terminating a chat instance:`, error);
            }
            if (iframe.isConnected) iframe.remove();
            const key = chatInstanceKey(main.name, instance.chatRef);
            if (chatPluginInstances.get(key) === instance) chatPluginInstances.delete(key);
        } finally {
            liveChatInstances.delete(instance);
            disposed();
            notifyPluginWork();
            notifyPluginActivity(main.name);
        }
    });
    return disposal;
}

/** Whether `main` gets chat instances: its entry has the option on with at least one instance-local key, and none of its chat instances failed. */
function wantsChatInstances(main: V3PluginInstance): boolean {
    return (
        main.plugin.chatInstances === true &&
        !chatInstancesRefused.has(main) &&
        pluginInstanceLocalKeys(main.plugin).length > 0
    );
}

/** Whether `ensureChatInstances` would start or reuse an instance now. Reads only. */
export function chatInstancesWanted(): boolean {
    return pluginLoadsRunning === 0 && v3PluginInstances.some(wantsChatInstances);
}

/** Records a use of the instance: it is the one used last, and its idle window starts again. */
function useChatInstance(instance: ChatPluginInstance) {
    const life = chatInstanceLives.get(instance);
    if (!life) return;
    life.usedAt = ++chatInstanceUses;
    watchChatInstanceIdle(instance);
}

/**
 * Makes room for one more chat instance of the plugin. With `CHAT_INSTANCES_PER_PLUGIN` alive, the
 * one used longest ago among those no binding names, no ensure waits for and whose sandbox is idle
 * is disposed; false when there is none. A retiring instance does not count from the moment its
 * disposal begins, and the caller starts its instance before anything yields, so two callers cannot
 * take the same place.
 */
function takeChatInstancePlace(name: string): boolean {
    const alive = [...liveChatInstances].filter(
        (instance) => instance.main.name === name && !chatInstanceDisposals.has(instance),
    );
    if (alive.length < CHAT_INSTANCES_PER_PLUGIN) return true;
    let oldest: ChatPluginInstance | undefined;
    let oldestUse = Infinity;
    for (const instance of alive) {
        const life = chatInstanceLives.get(instance)!;
        if (life.bindings === 0 && life.waiters === 0 && sandboxIdle(instance) && life.usedAt < oldestUse) {
            oldest = instance;
            oldestUse = life.usedAt;
        }
    }
    if (!oldest) return false;
    void disposeChatInstance(oldest);
    return true;
}

/** The chat instances `ensureChatInstances` asked for, and what a job creation does with them. */
export type EnsuredChatInstances = JobChatInstances & {
    /** One per plugin that got an instance for the chat; ready or not, and possibly disposed since. */
    readonly instances: readonly ChatPluginInstance[];
};

/**
 * The chat instances a job this tab is about to create for `chatRef` runs its hooks in: for each
 * loaded main instance that gets chat instances (`wantsChatInstances`), the chat's instance,
 * started here when there is none. Everything is decided and started before this returns.
 *
 * - Nothing is asked for while plugins are being loaded or when `signal` is already aborted.
 * - A new instance needs a place among the plugin's `CHAT_INSTANCES_PER_PLUGIN`
 *   (`takeChatInstancePlace`); without one the plugin has no instance for this chat and its main
 *   instance serves the job.
 * - `wait` is present when an instance is not ready yet (`chatInstanceReady`, asked again for an
 *   instance that was ready before). It settles when each such instance is ready or can no longer
 *   be bound, after `CHAT_INSTANCE_READY_MS` at the latest, or when `signal` aborts. An abort ends
 *   only this wait: the instances and their own time limit go on for other callers.
 * - `bind(jobId)` is `bindChatInstances` with these instances.
 */
export function ensureChatInstances(chatRef: ChatRef, signal?: AbortSignal): EnsuredChatInstances {
    const instances: ChatPluginInstance[] = [];
    const ensured = (wait?: Promise<void>): EnsuredChatInstances => ({
        instances,
        ...(wait ? { wait } : {}),
        bind: (jobId) => bindChatInstances(jobId, instances),
    });
    if (pluginLoadsRunning > 0 || signal?.aborted) return ensured();
    for (const main of [...v3PluginInstances]) {
        if (!wantsChatInstances(main)) continue;
        const existing = getChatInstance(main.name, chatRef);
        if (existing?.main === main) {
            const life = chatInstanceLives.get(existing)!;
            // Ready once is not ready now: an instance that fell behind gets a new limit.
            if (life.readyDeadline === undefined && !chatInstanceReady(existing)) startReadyDeadline(existing, life);
            useChatInstance(existing);
            instances.push(existing);
        } else if (takeChatInstancePlace(main.name)) {
            instances.push(startChatInstance(main, chatRef));
        }
    }
    const pending = instances.filter((instance) => !chatInstanceReady(instance));
    if (pending.length === 0) return ensured();
    const wait = new Promise<void>((resolve) => {
        for (const instance of pending) chatInstanceLives.get(instance)!.waiters++;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            chatInstanceWatchers.delete(check);
            clearTimeout(limit);
            signal?.removeEventListener("abort", finish);
            for (const instance of pending) {
                chatInstanceLives.get(instance)!.waiters--;
                if (chatInstanceAlive(instance) && chatInstanceReady(instance)) useChatInstance(instance);
            }
            resolve();
        };
        const check = () => {
            if (pending.every((instance) => !chatInstanceAlive(instance) || chatInstanceReady(instance))) finish();
        };
        const limit = setTimeout(finish, CHAT_INSTANCE_READY_MS);
        chatInstanceWatchers.add(check);
        signal?.addEventListener("abort", finish, { once: true });
    });
    return ensured(wait);
}

/** Per bound job: the instances its bindings name, and the release of the plugin work held for them. */
const jobChatBindings = new Map<string, { instances: ChatPluginInstance[]; releaseWork: () => void }>();

/**
 * Makes the job's callbacks run in `instances` instead of their main instances
 * (`pluginHooks.ts:jobHooks`), for those that are alive and ready at this call. Returns whether it
 * recorded anything: not when none qualifies, and not for a job that already has bindings.
 *
 * Until `unbindChatInstances(jobId)` a bound instance is not disposed for idleness or to make room,
 * and plugin work is held (`holdGenerationPluginWork`), so a deferred reload waits for the job's
 * last callback even where the job itself no longer counts as generation work. The bindings do not
 * make `pluginBusy` true. A bound instance disposed for another reason hands the job back to its
 * main instance.
 */
export function bindChatInstances(jobId: string, instances: readonly ChatPluginInstance[]): boolean {
    if (jobChatBindings.has(jobId)) return false;
    const bound = instances.filter((instance) => chatInstanceAlive(instance) && chatInstanceReady(instance));
    if (bound.length === 0) return false;
    const bindings = new Map<object, JobHookBinding>();
    for (const instance of bound) {
        bindings.set(instance.main.record.contextOwner, {
            hooks: instance.record.hooks,
            alive: () => !chatInstanceDisposals.has(instance),
        });
        chatInstanceLives.get(instance)!.bindings++;
        // Also cancels its idle window.
        useChatInstance(instance);
    }
    setJobHookBindings(jobId, bindings);
    jobChatBindings.set(jobId, { instances: bound, releaseWork: holdGenerationPluginWork() });
    return true;
}

/**
 * Ends the job's bindings, once; nothing for a job that has none. Each instance the job was its
 * last binding of starts its idle window, or is disposed when its main instance gets no chat
 * instance any more. The held plugin work is released last.
 */
export function unbindChatInstances(jobId: string) {
    const entry = jobChatBindings.get(jobId);
    if (!entry) return;
    jobChatBindings.delete(jobId);
    dropJobHookBindings(jobId);
    for (const instance of entry.instances) {
        const life = chatInstanceLives.get(instance)!;
        life.bindings--;
        if (life.bindings > 0 || chatInstanceDisposals.has(instance)) continue;
        if (chatInstancesRefused.has(instance.main)) {
            void disposeChatInstance(instance);
        } else {
            watchChatInstanceIdle(instance);
        }
    }
    entry.releaseWork();
}

provideJobChatInstances({ wanted: chatInstancesWanted, ensure: ensureChatInstances, release: unbindChatInstances });

/**
 * Replaces a snapshot of the loaded instances, waiting for unload cleanup and termination first.
 * Resets providers and model metadata again in place as a backstop after fenced unload, then
 * removes tracked DOM listeners from their original targets before starting replacements.
 * `src/ts/plugins/plugins.svelte.ts` serializes callers and passes only enabled API `3.0` entries.
 * Chat instances end with the main instances unloaded here and are not started again: until this
 * returns `ensureChatInstances` asks for none, and afterwards the next job creation does.
 */
export async function loadV3Plugins(plugins: RisuPlugin[]) {
    pluginLoadsRunning++;
    try {
        const fingerprints = new Map<string, ScriptFingerprint>();
        // Every main instance unloads here, and only they have DOM listeners: the keys still waiting
        // are dropped, and none is scheduled until the listeners are removed.
        pluginUnloadsRunning++;
        cancelAllKeyDeliveries();
        try {
            await Promise.all(
                [...v3PluginInstances].map(async ({ name, script, scriptLanguage, scriptDigest }) => {
                    fingerprints.set(name, { script, scriptLanguage, scriptDigest });
                    await unloadV3Plugin(name);
                }),
            );

            // Keep the final reset as a backstop; unloading instances refuse all new registrations.
            clearPluginProviders();
            customV3ProviderMetaStore.length = 0;

            for (const registration of pluginEventListeners) {
                const entry = registration.deref();
                if (!entry) continue;
                entry.eventTarget.removeEventListener(entry.type, entry.listener, entry.options);
                pluginEventIds.get(entry.eventTarget)?.clear();
            }
            pluginEventListeners.length = 0;
        } finally {
            pluginUnloadsRunning--;
        }

        newFramesNeeded = false;
        // A frame needs its script's hash. With all of them known first the frames start in list order.
        const identities = plugins.map((plugin) =>
            capturePluginIdentity(plugin, plugin.scriptLanguage, fingerprints.get(plugin.name)),
        );
        await Promise.allSettled(identities.map((identity) => identity.permissionHash()));
        await Promise.all(plugins.map((plugin, index) => executePluginV3(plugin, identities[index])));
    } finally {
        pluginLoadsRunning--;
    }
}

/** The calls that register what runs while a send, request, message or speech waits, by their names in a script. */
const hookCalls =
    /\b(addRisuScriptHandler|addRisuReplacer|addRisuChatListener|addTTSPreprocessor|addTTSPostprocessor|registerBodyIntercepter|registerMCP)\b/;
/** The reads that need `db`, likewise. */
const databaseReads =
    /\b(getDatabase|getChats|getChar|getCharacter|getCharacterFromIndex|getChatFromIndex|getCurrentLorebookEntries|parseRisuChat|searchTranslationCache|getTranslationCache)\b/;

/**
 * Starts at most one sandbox per internal name. Resolution means the iframe was installed, not
 * that guest startup settled; boot observes `SandboxHost.startup` separately. A script that names a hook
 * and a database read asks for `db` now, so that the first send does not run without what the hook reads.
 */
export async function executePluginV3(
    plugin: RisuPlugin,
    // Both the API and instance retain the script actually loaded, even if settings change later.
    identity: PluginIdentity = capturePluginIdentity(plugin, plugin.scriptLanguage),
) {
    const executableScript =
        plugin.scriptLanguage === "typescript"
            ? await (await import("./transpiler")).pluginCodeTranspiler(plugin.script)
            : plugin.script;
    const fileServers = await allowedFileServers(identity).catch((error): string[] => {
        console.error(`[RisuAI Plugin: ${plugin.name}] Could not read its allowed servers:`, error);
        return [];
    });
    if (v3PluginInstances.some(({ name }) => name === plugin.name)) {
        debugLog(`[RisuAI Plugin: ${plugin.name}] Plugin is already running. Skipping load.`);
        return;
    }
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    document.body.appendChild(iframe);
    const record = createPluginInstanceRecord();
    const host = new SandboxHost(makeRisuaiAPIV3(iframe, plugin, identity, record), fileServers);
    host.onActivityChanged?.(() => {
        notifyPluginWork();
        notifyPluginActivity(identity.name);
    });
    host.onDocumentReplaced?.(() => endReplacedPlugin(identity.name, host));
    const knownServers = new Set(fileServers);
    host.onFileRefused?.((origin, code) => {
        // A plugin that fails without this code must not turn all plugins off after a few starts of the app.
        if (code) host.excuseFailedStart();
        const server = refusedFileServer(origin);
        if (server === null || knownServers.has(server)) return;
        knownServers.add(server);
        askForFrameServer(identity, server, iframe).catch(console.error);
    });
    try {
        // Developer diagnostics are selected at load time; changing the setting applies on the next load.
        host.run(
            iframe,
            executableScript,
            settings.ui.enableDevTools ? { guestPrelude: databaseAccessRecorderScript(plugin.name) } : undefined,
        );
    } catch (error) {
        // No instance was stored, so nothing else would run what this attempt registered before it
        // threw. Its callbacks are called now, the fence first, and not waited for.
        try {
            void Promise.allSettled(callInstanceUnloadCallbacks(record));
        } catch (cleanupError) {
            console.error(`[RisuAI Plugin: ${plugin.name}] Error cleaning up a failed start:`, cleanupError);
        }
        host.terminate();
        if (iframe.isConnected) iframe.remove();
        throw error;
    }
    v3PluginInstances.push({
        ...identity,
        plugin,
        executableScript,
        host,
        record,
        iframe,
        fileServers,
    });
    if (hookCalls.test(plugin.script) && databaseReads.test(plugin.script)) {
        getPluginPermission(identity, "db", "once", "start").catch(console.error);
    }
    debugLog(`[RisuAI Plugin: ${plugin.name}] Loaded API V3 plugin.`);
}

export function getV3PluginInstance(name: string) {
    return v3PluginInstances.find((p) => p.name === name);
}

registerV3Runtime(
    {
        getV3PluginInstance,
        withChatOutputChats,
        loadV3Plugins,
        onPluginWorkChange,
        pluginGuestsSettled,
        pluginWorkIdle,
        removeOrphanPluginPermissionGrants,
    },
    () => v3PluginInstances.length > 0,
);
