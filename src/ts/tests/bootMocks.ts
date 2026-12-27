import { Buffer } from "buffer";
import { writable } from "svelte/store";
import { vi } from "vitest";
import {
    LLMFlags,
    LLMProvider,
    LLMFormat,
    LLMTokenizer,
    ProviderNames,
    OpenAIParameters,
    ClaudeParameters,
} from "../model/types";
import { createAlertMock } from "./alertMock";
import type { ChatRef } from "../storage/chatStore.svelte";
import { createAssetClientMock } from "../storage/tests/assetClientMock";
import { createServerAuthMock } from "../storage/tests/serverAuthMock";
import { createServerCommandsMock } from "../process/tests/serverCommandsMock";

type BootModules = {
    serverAuth: typeof import("../storage/serverAuth");
    alert: typeof import("../alert");
    serverCommands: typeof import("../process/serverCommands");
    assetClient: typeof import("../storage/assetClient");
    resourceSync: typeof import("../storage/resourceSync.svelte");
    characterCards: typeof import("../characterCards");
    plugins: typeof import("../plugins/plugins.svelte");
    permissionStore: typeof import("../plugins/apiV3/permissionStore");
    router: typeof import("../router/router.svelte");
    browserLocalImport: typeof import("../storage/browserLocalImport");
    modules: typeof import("../process/modules");
    parser: typeof import("../parser/parser.svelte");
    transformClient: typeof import("../parser/transformClient");
    inlays: typeof import("../process/files/inlays");
    animation: typeof import("../gui/animation");
    guisize: typeof import("../gui/guisize");
    observer: typeof import("../observer.svelte");
    modellist: typeof import("../model/modellist");
    eventFeed: typeof import("../network/eventFeed");
    pushNotifications: typeof import("../network/pushNotifications");
};

type BootFactories = { [K in keyof BootModules]: () => BootModules[K] };

const factories: BootFactories = {
    serverAuth: createServerAuthMock,
    alert: createAlertMock,
    serverCommands: createServerCommandsMock,
    assetClient: () =>
        createAssetClientMock({
            readAsset: vi.fn<BootModules["assetClient"]["readAsset"]>(async () => Buffer.from([137, 80, 78, 71])),
        }),
    resourceSync() {
        return {
            unloadWarning: { active: false },
            reloadUnattended: vi.fn<BootModules["resourceSync"]["reloadUnattended"]>(() => true),
            uninstallPluginWithStorage: vi.fn<BootModules["resourceSync"]["uninstallPluginWithStorage"]>(),
            captureCharacterTrash: vi.fn<BootModules["resourceSync"]["captureCharacterTrash"]>(),
            deleteCharacterForever: vi.fn<BootModules["resourceSync"]["deleteCharacterForever"]>(),
            trashCharacter: vi.fn<BootModules["resourceSync"]["trashCharacter"]>(),
            restoreCharacter: vi.fn<BootModules["resourceSync"]["restoreCharacter"]>(),
            // Generic: a typed `vi.fn` cannot stand for every `T` it answers.
            submitCharacterVersionChange:
                vi.fn() as unknown as BootModules["resourceSync"]["submitCharacterVersionChange"],

            seedResources: vi.fn<BootModules["resourceSync"]["seedResources"]>(),
            currentRecordText: vi.fn<BootModules["resourceSync"]["currentRecordText"]>(),
            heldRecordSnapshot: vi.fn<BootModules["resourceSync"]["heldRecordSnapshot"]>(),
            watchRecoverySave: vi.fn<BootModules["resourceSync"]["watchRecoverySave"]>(),
            adoptRecoveredRecord: vi.fn<BootModules["resourceSync"]["adoptRecoveredRecord"]>(),
            adoptRecoveredChat: vi.fn<BootModules["resourceSync"]["adoptRecoveredChat"]>(),
            hasChatJournal: vi.fn<BootModules["resourceSync"]["hasChatJournal"]>(() => false),
            MAX_BATCH_OPERATIONS: 5000,
            STATIC_COUNTS: new Set(),
            sameJson: vi.fn<BootModules["resourceSync"]["sameJson"]>(),
            stopResourceSync: vi.fn<BootModules["resourceSync"]["stopResourceSync"]>(),
            onRemoteRecordApplied: vi.fn<BootModules["resourceSync"]["onRemoteRecordApplied"]>(),
            onPluginStorageDiscarded: vi.fn<BootModules["resourceSync"]["onPluginStorageDiscarded"]>(),
            refusedItems: vi.fn<BootModules["resourceSync"]["refusedItems"]>(),
            retryRefused: vi.fn<BootModules["resourceSync"]["retryRefused"]>(),
            discardRefused: vi.fn<BootModules["resourceSync"]["discardRefused"]>(),
            utf8ByteLength: vi.fn<BootModules["resourceSync"]["utf8ByteLength"]>(),
            splitBatches: vi.fn<
                BootModules["resourceSync"]["splitBatches"]
            >() as BootModules["resourceSync"]["splitBatches"],
            awaitSecretWrites: vi.fn<BootModules["resourceSync"]["awaitSecretWrites"]>(),
            assertSaveAdmission: vi.fn<BootModules["resourceSync"]["assertSaveAdmission"]>(),
            beforeRestoreReload: vi.fn<BootModules["resourceSync"]["beforeRestoreReload"]>(),
            watchForRestore: vi.fn<BootModules["resourceSync"]["watchForRestore"]>(),
            refreshStaleChat: vi.fn<BootModules["resourceSync"]["refreshStaleChat"]>(),
            setRemoteResourceOwner: vi.fn<BootModules["resourceSync"]["setRemoteResourceOwner"]>(),
            noteRemoteChanges: vi.fn<BootModules["resourceSync"]["noteRemoteChanges"]>(),
            reconcileRemote: vi.fn<BootModules["resourceSync"]["reconcileRemote"]>(),
            takeBootEventFeedSeed: vi.fn<BootModules["resourceSync"]["takeBootEventFeedSeed"]>(() => null),
            heldRecordRevision: vi.fn<BootModules["resourceSync"]["heldRecordRevision"]>(),
            sectionHasPendingChanges: vi.fn<BootModules["resourceSync"]["sectionHasPendingChanges"]>(() => false),
            applyHydration: vi.fn<BootModules["resourceSync"]["applyHydration"]>(),
            applyPatchHydration: vi.fn<BootModules["resourceSync"]["applyPatchHydration"]>(),
            applyWindowHydration: vi.fn<BootModules["resourceSync"]["applyWindowHydration"]>(),
            beginMutationScope: vi.fn<BootModules["resourceSync"]["beginMutationScope"]>(),
            generatingNoticeCount: vi.fn<BootModules["resourceSync"]["generatingNoticeCount"]>(),
            flushResources: vi.fn<BootModules["resourceSync"]["flushResources"]>(),
            holdUnloadWarning: vi.fn<BootModules["resourceSync"]["holdUnloadWarning"]>(() => () => {}),
            resourceSyncIdle: vi.fn<BootModules["resourceSync"]["resourceSyncIdle"]>(() => true),
            startResourceSync: vi.fn<BootModules["resourceSync"]["startResourceSync"]>(),
            saving: { state: false },
            unconfirmedSave: { state: false },
            GenerationBlockedError: class extends Error {
                constructor(readonly chats: readonly ChatRef[] = []) {
                    super();
                }
            },
        } satisfies BootModules["resourceSync"];
    },
    characterCards() {
        return {
            importCharacter: vi.fn<BootModules["characterCards"]["importCharacter"]>(),
            importCharacterProcess: vi.fn<
                BootModules["characterCards"]["importCharacterProcess"]
            >() as BootModules["characterCards"]["importCharacterProcess"],
            characterURLImport: vi.fn<BootModules["characterCards"]["characterURLImport"]>(),
            importDroppedFile: vi.fn<BootModules["characterCards"]["importDroppedFile"]>(),
            exportChar: vi.fn<BootModules["characterCards"]["exportChar"]>(),
            exportCharacterCard: vi.fn<BootModules["characterCards"]["exportCharacterCard"]>(),
            createBaseV3: vi.fn<BootModules["characterCards"]["createBaseV3"]>(),
            getRisuHub: vi.fn<BootModules["characterCards"]["getRisuHub"]>(),
            downloadRisuHub: vi.fn<BootModules["characterCards"]["downloadRisuHub"]>(),
            getHubResources: vi.fn<BootModules["characterCards"]["getHubResources"]>(),
            isCharacterHasAssets: vi.fn<BootModules["characterCards"]["isCharacterHasAssets"]>(),
            hubURL: "/hub-proxy",
            getRealmInfo: vi.fn<BootModules["characterCards"]["getRealmInfo"]>(),
            showRealmInfoStore: writable(null),
            JSON_EXPORT_ASSET_LIMIT: 64 * 1024 * 1024,
            hubAdditionalHTML: writable(""),
        } satisfies BootModules["characterCards"];
    },
    plugins() {
        return {
            updatePlugin: vi.fn<BootModules["plugins"]["updatePlugin"]>(),
            importPlugin: vi.fn<BootModules["plugins"]["importPlugin"]>(),
            loadPlugins: vi.fn<BootModules["plugins"]["loadPlugins"]>(),
            pluginsStarted: vi.fn<BootModules["plugins"]["pluginsStarted"]>(async () => {}),
            loadPluginsForBoot: vi.fn<BootModules["plugins"]["loadPluginsForBoot"]>(async () => ({
                guestsStarted: Promise.resolve(true),
                stopFollowingGuests: vi.fn(),
            })),
            handlePluginInstallViaPlugin: vi.fn<BootModules["plugins"]["handlePluginInstallViaPlugin"]>(),
            checkPluginUpdate: vi.fn<BootModules["plugins"]["checkPluginUpdate"]>(),
            reloadPluginsWhenIdle: vi.fn<BootModules["plugins"]["reloadPluginsWhenIdle"]>(async () => "applied"),
            bootPluginLoadOutcome: Promise.resolve("applied"),
            allowedDbKeys: [],
        } satisfies BootModules["plugins"];
    },
    permissionStore() {
        return {
            seedPluginPermissions: vi.fn<BootModules["permissionStore"]["seedPluginPermissions"]>(),
            loadPluginPermissions: vi.fn<BootModules["permissionStore"]["loadPluginPermissions"]>(),
            hasPermissionGrant: vi.fn<BootModules["permissionStore"]["hasPermissionGrant"]>(),
            hasStandingGrant: vi.fn<BootModules["permissionStore"]["hasStandingGrant"]>(),
            hasPermissionRefusal: vi.fn<BootModules["permissionStore"]["hasPermissionRefusal"]>(),
            listPermissionKeys: vi.fn<BootModules["permissionStore"]["listPermissionKeys"]>(() => []),
            getLastGrantTime: vi.fn<BootModules["permissionStore"]["getLastGrantTime"]>(),
            getPermissionResetCount: vi.fn<BootModules["permissionStore"]["getPermissionResetCount"]>(),
            StalePermissionListError: class StalePermissionListError extends Error {},
            recordPermissionGrants: vi.fn<BootModules["permissionStore"]["recordPermissionGrants"]>(),
            recordPermissionRefusal: vi.fn<BootModules["permissionStore"]["recordPermissionRefusal"]>(),
            refreshPluginPermissions: vi.fn<BootModules["permissionStore"]["refreshPluginPermissions"]>(),
            revokePermissionGrants: vi.fn<BootModules["permissionStore"]["revokePermissionGrants"]>(),
            setStandingPermissionGrants: vi.fn<BootModules["permissionStore"]["setStandingPermissionGrants"]>(),
            onPermissionAnswersAdded: vi.fn<BootModules["permissionStore"]["onPermissionAnswersAdded"]>(),
            onPermissionGrantsRemoved: vi.fn<BootModules["permissionStore"]["onPermissionGrantsRemoved"]>(),
            allowPluginPrivateNetwork: vi.fn<BootModules["permissionStore"]["allowPluginPrivateNetwork"]>(() => false),
            setAllowPluginPrivateNetwork: vi.fn<BootModules["permissionStore"]["setAllowPluginPrivateNetwork"]>(),
            onPluginPrivateNetworkChange: vi.fn<BootModules["permissionStore"]["onPluginPrivateNetworkChange"]>(
                () => () => {},
            ),
        } satisfies BootModules["permissionStore"];
    },
    router() {
        return {
            browserHistory: vi.fn<BootModules["router"]["browserHistory"]>(),
            baseRouteOfState: vi.fn<BootModules["router"]["baseRouteOfState"]>(),
            layerRouteOfState: vi.fn<BootModules["router"]["layerRouteOfState"]>(),
            openRoute: vi.fn<BootModules["router"]["openRoute"]>(),
            startRouter: vi.fn<BootModules["router"]["startRouter"]>(() => () => {}),
        } satisfies BootModules["router"];
    },
    browserLocalImport() {
        return {
            sameLocalValue: vi.fn<BootModules["browserLocalImport"]["sameLocalValue"]>(),
            importBrowserLocalData: vi.fn<BootModules["browserLocalImport"]["importBrowserLocalData"]>(),
        } satisfies BootModules["browserLocalImport"];
    },
    modules() {
        return {
            exportModule: vi.fn<BootModules["modules"]["exportModule"]>(),
            exportModuleLegacy: vi.fn<BootModules["modules"]["exportModuleLegacy"]>(),
            readModule: vi.fn<BootModules["modules"]["readModule"]>(),
            prepareModuleImport: vi.fn<BootModules["modules"]["prepareModuleImport"]>(),
            stripImportedModuleMcp: vi.fn<BootModules["modules"]["stripImportedModuleMcp"]>(),
            importModuleFile: vi.fn<BootModules["modules"]["importModuleFile"]>(),
            serverImportErrorMessage: vi.fn<BootModules["modules"]["serverImportErrorMessage"]>(),
            addImportedModule: vi.fn<BootModules["modules"]["addImportedModule"]>(),
            importModule: vi.fn<BootModules["modules"]["importModule"]>(),
            getModules: vi.fn<BootModules["modules"]["getModules"]>(() => []),
            getModuleLorebooks: vi.fn<BootModules["modules"]["getModuleLorebooks"]>(),
            getModuleAssets: vi.fn<BootModules["modules"]["getModuleAssets"]>(),
            getModuleRegexScripts: vi.fn<BootModules["modules"]["getModuleRegexScripts"]>(),
            getModuleToggles: vi.fn<BootModules["modules"]["getModuleToggles"]>(),
            getModuleMcps: vi.fn<BootModules["modules"]["getModuleMcps"]>(),
            applyModule: vi.fn<BootModules["modules"]["applyModule"]>(),
            moduleUpdate: vi.fn<BootModules["modules"]["moduleUpdate"]>(),
        } satisfies BootModules["modules"];
    },
    parser() {
        return {
            resetAssetsCache: vi.fn<BootModules["parser"]["resetAssetsCache"]>(),
            invalidateFileSrcCache: vi.fn<BootModules["parser"]["invalidateFileSrcCache"]>(),
            ParseMarkdown: vi.fn<BootModules["parser"]["ParseMarkdown"]>(),
            trimMarkdown: vi.fn<BootModules["parser"]["trimMarkdown"]>(),
            trimMarkdownSharingStyles: vi.fn<BootModules["parser"]["trimMarkdownSharingStyles"]>(),
            parseOnboardingHTML: vi.fn<BootModules["parser"]["parseOnboardingHTML"]>(),
            postTranslationParse: vi.fn<BootModules["parser"]["postTranslationParse"]>(),
            parseMarkdownSafe: vi.fn<BootModules["parser"]["parseMarkdownSafe"]>(),
            hasher: vi.fn<BootModules["parser"]["hasher"]>(),
            risuChatParser: vi.fn<BootModules["parser"]["risuChatParser"]>((text) => text),
            isDisplayCbsHistoryFree: vi.fn<BootModules["parser"]["isDisplayCbsHistoryFree"]>(() => true),
            onStyleHistoryLoaded: vi.fn<BootModules["parser"]["onStyleHistoryLoaded"]>(() => () => {}),
            risuChatParserForDisplay: vi.fn<BootModules["parser"]["risuChatParserForDisplay"]>(),
            risuChatParserScoped: vi.fn<BootModules["parser"]["risuChatParserScoped"]>(),
            applyMarkdownToNode: vi.fn<BootModules["parser"]["applyMarkdownToNode"]>(),
            risuUnescape: vi.fn<BootModules["parser"]["risuUnescape"]>(),
            assetRegex: /assets\/[^\s]+/g,
        } satisfies BootModules["parser"];
    },
    transformClient() {
        return {
            captureTransform: vi.fn<BootModules["transformClient"]["captureTransform"]>(),
            rerenderMessage: vi.fn<BootModules["transformClient"]["rerenderMessage"]>(),
            resetTransformEffects: vi.fn<BootModules["transformClient"]["resetTransformEffects"]>(),
            serverProcessScript: vi.fn<BootModules["transformClient"]["serverProcessScript"]>(),
        } satisfies BootModules["transformClient"];
    },
    inlays() {
        return {
            seedInlays: vi.fn<BootModules["inlays"]["seedInlays"]>(),
            noteRemoteInlay: vi.fn<BootModules["inlays"]["noteRemoteInlay"]>(),
            reconcileInlays: vi.fn<BootModules["inlays"]["reconcileInlays"]>(),
            clearMissingInlayCache: vi.fn<BootModules["inlays"]["clearMissingInlayCache"]>(),
            postInlayAsset: vi.fn<BootModules["inlays"]["postInlayAsset"]>(),
            writeInlayImage: vi.fn<BootModules["inlays"]["writeInlayImage"]>(),
            createInlayFromData: vi.fn<BootModules["inlays"]["createInlayFromData"]>(),
            saveInlayedSignature: vi.fn<BootModules["inlays"]["saveInlayedSignature"]>(),
            getInlayAsset: vi.fn<BootModules["inlays"]["getInlayAsset"]>(),
            getInlayMedia: vi.fn<BootModules["inlays"]["getInlayMedia"]>(),
            getInlayObjectUrl: vi.fn<BootModules["inlays"]["getInlayObjectUrl"]>(),
            getInlayAssetBlob: vi.fn<BootModules["inlays"]["getInlayAssetBlob"]>(),
            listInlayAssets: vi.fn<BootModules["inlays"]["listInlayAssets"]>(),
            setInlayAsset: vi.fn<BootModules["inlays"]["setInlayAsset"]>(),
            removeInlayAsset: vi.fn<BootModules["inlays"]["removeInlayAsset"]>(),
            verifyInlay: vi.fn<BootModules["inlays"]["verifyInlay"]>(),
            repairInlayMedia: vi.fn<BootModules["inlays"]["repairInlayMedia"]>(),
            getInlayMetadata: vi.fn<BootModules["inlays"]["getInlayMetadata"]>(),
            supportsInlayImage: vi.fn<BootModules["inlays"]["supportsInlayImage"]>(),
            reencodeImage: vi.fn<BootModules["inlays"]["reencodeImage"]>(),
            inlayClaimIds: vi.fn<BootModules["inlays"]["inlayClaimIds"]>(() => new Set()),
            holdInlayClaims: vi.fn<BootModules["inlays"]["holdInlayClaims"]>(),
            releaseInlayClaims: vi.fn<BootModules["inlays"]["releaseInlayClaims"]>(),
            setInlayClaimSource: vi.fn<BootModules["inlays"]["setInlayClaimSource"]>(() => async () => true),
        } satisfies BootModules["inlays"];
    },
    animation() {
        return {
            updateAnimationSpeed: vi.fn<BootModules["animation"]["updateAnimationSpeed"]>(),
        } satisfies BootModules["animation"];
    },
    guisize() {
        return {
            updateGuisize: vi.fn<BootModules["guisize"]["updateGuisize"]>(),
            guiSizeText: vi.fn<BootModules["guisize"]["guiSizeText"]>(),
            textAreaSize: writable(0),
            sideBarSize: writable(0),
            textAreaTextSize: writable(0),
        } satisfies BootModules["guisize"];
    },
    observer() {
        return {
            startObserveDom: vi.fn<BootModules["observer"]["startObserveDom"]>(),
        } satisfies BootModules["observer"];
    },
    modellist() {
        return {
            registerModelDynamic: vi.fn<BootModules["modellist"]["registerModelDynamic"]>(),
            getModelInfo: vi.fn<BootModules["modellist"]["getModelInfo"]>(),
            getModelInfoForMode: vi.fn<BootModules["modellist"]["getModelInfoForMode"]>(),
            isFallbackEligibleProfile: vi.fn<BootModules["modellist"]["isFallbackEligibleProfile"]>(() => true),
            resolveTabFallbackProfile: vi.fn<BootModules["modellist"]["resolveTabFallbackProfile"]>(() => ({
                kind: "none",
            })),
            getModelList: vi.fn<BootModules["modellist"]["getModelList"]>() as BootModules["modellist"]["getModelList"],
            LLMFlags: LLMFlags,
            LLMProvider: LLMProvider,
            LLMFormat: LLMFormat,
            LLMTokenizer: LLMTokenizer,
            ProviderNames: ProviderNames,
            OpenAIParameters: OpenAIParameters,
            ClaudeParameters: ClaudeParameters,
            LLMModels: [],
        } satisfies BootModules["modellist"];
    },
    eventFeed() {
        return {
            serverRerollsInPlace: vi.fn(() => false),
            awaitServerRerollsInPlace: vi.fn(async () => false),
            REROLL_HELLO_WAIT_MS: 5_000,
            startEventFeed: vi.fn<BootModules["eventFeed"]["startEventFeed"]>(),
            stopEventFeed: vi.fn<BootModules["eventFeed"]["stopEventFeed"]>(),
            liveFeedCurrent: vi.fn<BootModules["eventFeed"]["liveFeedCurrent"]>(() => false),
            AUTH_REFRESH_MS: 3 * 60_000,
            RECONCILE_DEADLINE_MS: 30_000,
            feedConnected: writable(false),
            feedConnecting: writable(false),
        } satisfies BootModules["eventFeed"];
    },
    pushNotifications() {
        return {
            reconcilePush: vi.fn<BootModules["pushNotifications"]["reconcilePush"]>(),
            enablePushOnThisBrowser: vi.fn<BootModules["pushNotifications"]["enablePushOnThisBrowser"]>(),
            disablePushOnThisBrowser: vi.fn<BootModules["pushNotifications"]["disablePushOnThisBrowser"]>(),
            declinePushPrompt: vi.fn<BootModules["pushNotifications"]["declinePushPrompt"]>(),
            showCompletionNotification: vi.fn<BootModules["pushNotifications"]["showCompletionNotification"]>(),
            startPushNotifications: vi.fn<BootModules["pushNotifications"]["startPushNotifications"]>(),
            pushBrowserState: writable({
                availability: "checking",
                permission: "default",
                subscribed: false,
                optedOut: false,
                promptDismissed: false,
                busy: false,
                error: null,
            }),
        } satisfies BootModules["pushNotifications"];
    },
};

/** Build fresh defaults for the requested service inside each file's hoisted vi.mock factory.
 * Overrides keep each suite's own handles and plugin startup controls.
 */
export function createBootMock<K extends keyof BootModules>(
    module: K,
    overrides: Partial<BootModules[K]> = {},
): BootModules[K] {
    return { ...factories[module](), ...overrides };
}

type ColorSchemeModule = typeof import("../gui/colorscheme");

/** Keep the theme catalogue real; replace only boot's DOM-writing entry points. */
export function createBootColorSchemeMock(
    original: ColorSchemeModule,
    overrides: Partial<ColorSchemeModule> = {},
): ColorSchemeModule {
    const defaults = {
        ...original,
        updateColorScheme: vi.fn<ColorSchemeModule["updateColorScheme"]>(),
        updateTextThemeAndCSS: vi.fn<ColorSchemeModule["updateTextThemeAndCSS"]>(),
    } satisfies ColorSchemeModule;
    return { ...defaults, ...overrides };
}
