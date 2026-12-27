import { PLUGIN_UNINSTALL_PATH } from "../../shared/pluginUninstall.ts";
import { DATA_HEALTH_SCAN_PATH, DATA_HEALTH_REPAIR_PATH } from "../../shared/dataHealth.ts";
import { registerPluginUninstallRoutes } from "./routes/pluginUninstall.ts";
import { registerDataHealthRoutes } from "./routes/dataHealth.ts";
import { retryStagingCleanup } from "./http/spool.ts";
import { createStagingBudget } from "./http/stagingBudget.ts";
import type { Credential, Database, ModelProfile } from "../../shared/database.ts";
import { credentialSlotOf } from "../../shared/llm/credentialSlots.ts";
import { resolveModelInfo } from "../../shared/llm/models.ts";
import type { MemoryTaskService } from "../../shared/jobs.ts";
import {
    ASSET_GRACE_DEFAULT_DAYS,
    ASSET_GRACE_MIN_DAYS,
    ASSET_PREVIEW_PATH,
    ASSET_REPORT_PATH,
    ASSET_STATUS_PATH,
    ASSET_SCAN_PATH,
    ASSET_SWEEP_PATH,
} from "../../shared/assetLifecycle.ts";
import { resolveCredential } from "./llm/credentials.ts";
import { readFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { createAssetLifecycle, type AssetLifecycleOptions } from "./data/assetLifecycle.ts";
import { createChatLossCapture, type ChatLossCapture } from "./data/chatHistoryLoss.ts";
import { createChatHistoryPass, type ChatHistoryPassTestOptions } from "./data/chatHistoryPass.ts";
import { createChatHistoryStore } from "./data/chatHistoryStore.ts";
import { createCharacterTrashPurge } from "./data/characterTrashPurge.ts";
import { createChatTrashPurge } from "./data/chatTrashPurge.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS, type ResourceKind } from "./data/kinds.ts";
import { createChangeFeed } from "./data/changeFeed.ts";
import { createCheckpointService } from "./data/checkpointService.ts";
import { mkdirDurableSync } from "./data/durableWrite.ts";
import { createOrderedWriter } from "./data/orderedWriter.ts";
import { createResourceStore, ResourceStoreClosedError } from "./data/resourceStore.ts";
import {
    DEFAULT_RESTORE_HEAP_MB,
    inProcessRestoreRunner,
    type RestoreRunner,
    workerRestoreRunner,
} from "./data/restore/validateRunner.ts";
import { createSnapshotManager, MaintenanceError } from "./data/snapshots.ts";
import {
    createPromptSnapshots,
    PROMPT_SNAPSHOTS_DEFAULT_MAX_BYTES,
    PROMPT_SNAPSHOTS_DEFAULT_PER_CHAT,
} from "./data/promptSnapshots.ts";
import { clampRequestHistoryLimit, createRequestHistory, REQUEST_HISTORY_MAX_BYTES } from "./data/requestHistory.ts";
import { createGenerationReceipts } from "./data/generationReceipts.ts";
import { createTokenCountCache } from "./data/tokenCountCache.ts";
import { createVectorCache } from "./data/vectorCache.ts";
import { createDiagnosticsJournal, DIAGNOSTICS_MAX_BYTES } from "./diagnostics/journal.ts";
import { createRequestShares } from "./diagnostics/share.ts";
import { errorFields } from "./diagnostics/log.ts";
import { createHistoryObserver } from "./llm/historyObserver.ts";
import { createThumbnailService, type ThumbnailOptions } from "./http/assetThumbnails.ts";
import { compileTrust, getClientIp, parseTrustProxyEnv } from "./http/clientIp.ts";
import { createImportSlot } from "./http/fileImport.ts";
import { createRateLimiter } from "./http/rateLimit.ts";
import { createStaticCache, serveCachedIndex } from "./http/staticCache.ts";
import type { ServerCbsTimeLimits } from "./jobs/cbsHost.ts";
import { createGenerationRunner } from "./jobs/commandRunner.ts";
import type { GenerationRunnerDeps } from "./jobs/runSetup.ts";
import { createGenerationJobs, type GenerationRunner } from "./jobs/generationJobs.ts";
import { createGenerationLock } from "./jobs/generationLock.ts";
import { createClaudeObserver } from "./llm/claudeObserver.ts";
import { createLlmRequests } from "./llm/requests.ts";
import { parseAssetClockOffset, parsePasswordSeed } from "./listenConfig.ts";
import { loadStoredSecrets, mergeCredentials } from "./llm/settings.ts";
import { createVertexTokenCache } from "./llm/vertexToken.ts";
import { createDynamicSectionStore } from "./prompt/dynamicSection.ts";
import { DYNAMIC_COMPACTION_PATH, registerDynamicSectionRoutes } from "./routes/dynamicSection.ts";
import { createEmbeddings } from "./prompt/embeddings.ts";
import { createLoreSnapshotStore } from "./prompt/lorePlacement.ts";
import type { HypaV3SeparatorLimits } from "./prompt/memory/host.ts";
import { createMemoryTasks, type MemoryTaskLimits, type MemoryTasks } from "./prompt/memory/memoryTasks.ts";
import { createPlacementStore } from "./prompt/memory/structured/placementState.ts";
import { reconcileMessageChanges } from "./prompt/memory/structured/reconcile.ts";
import { createSharedScriptCache } from "./prompt/scripts.ts";
import { createInlayImageCache } from "./prompt/inlayImages.ts";
import { createMcpRegistry } from "./mcp/registry.ts";
import { createWorkerTokenizers } from "./prompt/tokenizers/workerHost.ts";
import { createTokenCounter } from "./prompt/tokens.ts";
import { createTransformers, type TransformersNetworkMode } from "./prompt/transformers.ts";
import { registerAssetLifecycleRoutes } from "./routes/assetLifecycle.ts";
import { createAuthStore, CRYPTO_PATH, LOGIN_PATH, SET_PASSWORD_PATH } from "./routes/auth.ts";
import { CHAT_CHECKPOINTS_PATH, registerChatCheckpointRoutes } from "./routes/chatCheckpoints.ts";
import { CHARACTER_TRASH_PATH, registerCharacterTrashRoutes } from "./routes/characterTrash.ts";
import { CHARACTER_VERSIONS_PATH, registerCharacterVersionRoutes } from "./routes/characterVersions.ts";
import { CHAT_TRASH_PATH, registerChatTrashRoutes } from "./routes/chatTrash.ts";
import {
    CHAT_HISTORY_IMPORT_PATH,
    CHAT_HISTORY_PATH,
    CHAT_HISTORY_POST_PATHS,
    registerChatHistoryRoutes,
} from "./routes/chatHistory.ts";
import { BACKUP_IMPORT_PATH, DEFAULT_MAX_IMPORT_BYTES, registerBackupRoutes } from "./routes/backups.ts";
import { createUpstreamImportStaging, registerUpstreamImportRoutes } from "./routes/backupsUpstream.ts";
import { createUpstreamExportStaging, registerUpstreamExportRoutes } from "./routes/backupsUpstreamExport.ts";
import { UPSTREAM_IMPORT_PREPARE_PATH } from "../../shared/upstreamBackup.ts";
import {
    DEFAULT_MAX_UPSTREAM_DB_BYTES,
    defaultUpstreamImportHeapMb,
    type UpstreamImportRunner,
} from "./data/upstream/importRunner.ts";
import { registerGenerationRoutes } from "./routes/generations.ts";
import { CHARX_IMPORT_PATH, registerCharxImportRoutes } from "./routes/importCharx.ts";
import { MODULE_IMPORT_PATH, registerModuleImportRoutes } from "./routes/importModule.ts";
import {
    MESSAGE_SEARCH_PATH,
    type MessageSearchRouteOptions,
    registerMessageSearchRoutes,
} from "./routes/messageSearch.ts";
import {
    createRealmStaging,
    REALM_CANCEL_PATH,
    REALM_COMMIT_PATH,
    REALM_IMPORT_PATH,
    type RealmStagingTimer,
    registerRealmImportRoutes,
} from "./routes/importRealm.ts";
import { registerTransformRoutes, TRANSFORM_PATHS } from "./routes/transform.ts";
import { registerTranslateRoutes, TRANSLATE_MESSAGE_PATH } from "./routes/translate.ts";
import { createTranslationRunner } from "./translation/runner.ts";
import { createTransformService } from "./prompt/transform.ts";
import { registerLlmRoutes } from "./routes/llm.ts";
import { OOC_ANSWER_PATH, registerOocRoutes } from "./routes/ooc.ts";
import { registerTokenRoutes, TOKEN_COUNT_PATH, TOKEN_ENCODE_PATH, TOKEN_VOYAGE_COUNT_PATH } from "./routes/tokens.ts";
import { isCredentialRoute, registerLlmSecretRoutes } from "./routes/llmSecrets.ts";
import { limitedBody } from "./routes/limitedBody.ts";
import { registerProxyRoutes } from "./routes/proxy.ts";
import type { PluginProxyGuardOptions } from "./http/pluginProxyGuard.ts";
import { PROMPT_SNAPSHOTS_PATH } from "../../shared/promptSnapshots.ts";
import { registerPromptSnapshotRoutes } from "./routes/promptSnapshots.ts";
import {
    REQUEST_HISTORY_PATH,
    REQUEST_HISTORY_SHARE_PATH,
    registerRequestHistoryRoutes,
} from "./routes/requestHistory.ts";
import { DIAGNOSTICS_PATH, DIAGNOSTICS_REPORT_PATH, registerDiagnosticsRoutes } from "./routes/diagnostics.ts";
import { PUSH_SUBSCRIPTION_PATH, registerPushRoutes } from "./routes/push.ts";
import { createPushService, type PushTransport } from "./push/pushService.ts";
import { createCompletionHolds } from "./push/completionHolds.ts";
import { createEventSockets } from "./routes/events.ts";
import { registerHealthRoute } from "./routes/health.ts";
import { createRemoteCommands } from "./remoteCommands.ts";
import { registerRemoteCommandRoutes } from "./routes/remoteCommands.ts";
import { REMOTE_COMMANDS_PATH } from "../../shared/remoteCommands.ts";
import { MEMORY_TASKS_PATH, registerMemoryTaskRoutes } from "./routes/memoryTasks.ts";
import { STRUCTURED_MEMORY_PATH, registerStructuredMemoryRoutes } from "./routes/structuredMemory.ts";
import { registerResourceRoutes, RESOURCE_READ_PATH } from "./routes/resources.ts";
import { ASSET_MISSING_PATH, assetHeaders, registerStorageRoutes } from "./routes/storage.ts";
import { ASSET_BATCH_READ_PATH, ASSET_BATCH_WRITE_PATH, MAX_BODY_BYTES } from "../../shared/assetBatch.ts";
import { createScriptWorkerPool, type ScriptWorkerTimingOptions } from "./scripts/workerPool.ts";
import {
    MAX_READ_RESPONSE_BYTES,
    type PluginPermissionGrants,
    RESOURCE_BOOT_PATH,
    RESOURCE_KIND,
    SINGLETON_RESOURCE_ID,
    RESOURCE_EPOCH_HEADER,
    revisionDigest,
} from "../../shared/resources.ts";
import { MEMORY_RESTORE_BODY_BYTES } from "../../shared/structuredMemory.ts";
import { isClientRoutePath } from "../../shared/routes.ts";
import { type BuildInfo, formatBuildId } from "../../shared/buildInfo.ts";
import { readServerBuildInfo, resolveBuildInfo, resolveNormalizationIdentity } from "./buildInfo.ts";
import type { AppEnv } from "./types.ts";

/**
 * Composes the self-host HTTP app and its per-context stores, workers, sockets, and background tasks.
 * server/src/main.ts owns listening: it attaches upgrades and starts timers after creating the
 * listener, then begins shutdown before draining HTTP and disposing this context.
 *
 * Middleware runs before route authentication: HTTP diagnostics, preview asset headers, shutdown
 * admission/tracking, then body limits. Resource, checkpoint, chat-trash, character-trash, character-version,
 * OOC answer, memory-task, structured-memory, auth state-write, push state-write, remote-command, and lifecycle
 * handlers are tracked through their responses before the store closes. Backups/imports manage their own operation
 * admission. Shutdown also refuses history, diagnostics, token, transform, single-file write, and credentialed proxy
 * routes with 503, Retry-After: 5, and no-store. All responses then close their connections. Request-history, chat-history,
 * diagnostics, push, memory-task, structured-memory, checkpoint, chat-trash, character-trash, character-version,
 * OOC answer, remote-command, token, and lifecycle responses are no-store even on limiter/body-limit failures, as are
 * legacy storage, batch asset, proxy, credential, auth, and backup responses. Chat-history routes have independent
 * admission because history lives outside the store's epoch. Its file export and import admit
 * their own operation (`snapshots.track`), check the shutdown again after the auth, and stop at its abort.
 * `/health` reports readiness and shutdown with no-store and runs without tracking, auth, or a limiter.
 *
 * Four independent client-IP limiter buckets use server/src/http/clientIp.ts and
 * server/src/http/rateLimit.ts: authenticated, storage, and auth each allow 2000/minute by default;
 * login and initial password setup share 10/30 seconds. Proxy routes (including the unauthenticated
 * hub proxy), push, both histories, diagnostics, and resource/job services use the authenticated bucket;
 * server/src/routes/storage.ts and server/src/routes/assetLifecycle.ts share storage's bucket.
 * server/src/routes/auth.ts uses the auth bucket for test_auth and crypto.
 *
 * The default body limit is 100 MiB, checked before route handlers. Backup, module, CharX, and chat-history
 * imports instead stream under maxImportBytes. Route-local caps replace the app cap for Realm POSTs,
 * diagnostic reports, history shares, translation, message search, memory tasks, structured memory,
 * checkpoints, chat trash, character trash, character versions (16 KiB), chat-history
 * download/restore/pin/delete/run/export (64 KiB), tokens, remote-command POSTs (1 MiB), missing-asset checks, resource reads/boot, login/crypto/setup,
 * transforms, and subscription PUT/DELETE. Their modules own the caps and authentication order. Storage batch bodies use the app
 * cap. History and diagnostics routes require JWT; shares cap at 4 KiB and reports at 1 MiB,
 * both after auth in server/src/routes/requestHistory.ts and server/src/routes/diagnostics.ts.
 * server/src/http/staticCache.ts handles validators and encoded siblings before static
 * serving; /, /index.html, and shared/routes.ts client paths get the flagged index first. Index and
 * static handlers have neither authentication nor rate limiting; HTML always uses identity encoding.
 *
 * One server/src/data/orderedWriter.ts scheduler serializes auth, push, and diagnostic file changes.
 * beginShutdown stops admissions/timers and aborts work; dispose waits for jobs, admitted operations,
 * and queued state writes, finishes diagnostics while its sources are open, then closes the stores.
 */

/** An answer slower than this is an `http` diagnostic event whatever its status. */
const HTTP_SLOW_MS = 5_000;

/** Lower route caps, so a test reaches them in a few requests; each default is the production value. */
export type RouteLimits = {
    /** Requests per minute of each 2000-request bucket: the authenticated, storage, and auth routes (default 2000). */
    requestsPerMinute?: number;
    /** Most records of one `POST /api/assets/write` batch (default `MAX_ASSET_BATCH_RECORDS`, 2000). */
    assetBatchRecords?: number;
    /** Most records of an imported backup archive (default `MAX_ARCHIVE_RECORDS`, 200,000). */
    archiveRecords?: number;
    /** Most decoded bytes of one CharX import entry, and the declared-size rules made from it (default `MAX_CHARX_ENTRY_BYTES`, 50 MiB). */
    charxEntryBytes?: number;
    /** The app's body cap, for a route without its own (default `MAX_BODY_BYTES`, 100 MiB). */
    bodyBytes?: number;
    /** The body cap of `POST /api/resources/read` (default `MAX_READ_BODY_BYTES`, 32 MiB). */
    readBodyBytes?: number;
    /** The soft budget of one `/package`, `/coverage`, `/runs`, or `/threads` round of structured memory in stored bytes (default `MAX_READ_RESPONSE_BYTES`, 16 MiB). */
    memoryPackageRoundBytes?: number;
    /** The body cap of structured memory's `POST .../restore` (default `MEMORY_RESTORE_BODY_BYTES`, 32 MiB). */
    memoryRestoreBodyBytes?: number;
};

/**
 * Builds the self-host server: `rootDir/dist` is the built client, `rootDir/save` the storage
 * (`savePath` replaces it: `RISU_SAVE_DIR`, the `pnpm dev:agent` sandbox). `authBypass` lets every
 * protected route through without a login (`createAuthStore`); `main.ts` allows it on loopback only.
 * All state (password, known keys, stream jobs, rate-limit counters, the resource database and its
 * snapshots) lives in the returned context. `resourceKinds` replaces the default resource kinds and
 * `snapshotIntervalMs` the 10-minute snapshot interval (tests use them); `maxImportBytes` caps an
 * uploaded backup archive or module file (default `RISU_MAX_IMPORT_BYTES`, else 16 GiB). With the
 * default kinds the store gets a normalization identity, which asks git at build time (at most three
 * commands, once per context); with `resourceKinds` it gets none and runs its normalization pass on
 * every open.
 * `generationRunner` runs the generation jobs (tests inject one; the default runs `command` jobs
 * and the sends and previews of prompt assembly), and `generationRandom` is the default runner's
 * random source. `messageSearch` replaces the message search's limits and its yield between batches
 * (tests inject a latch). `realmStagingTimer`, `generationEffectClock`, `generationAbortGraceMs`, and
 * `generationHypaV3SeparatorLimits` replace the staged Realm imports' expiry timer, the trigger effect
 * loop's clock, an aborted job's grace, and HypaV3's separator limits (tests control them; the
 * defaults are the production ones). `generationOwnerAbsentMs` and `generationOwnerSilentMs` replace
 * the owner absence and negotiated socket silence allowances (tests shorten them). `routeLimits`
 * lowers the rate limits, the app's and the resource read's body caps, the structured memory rounds'
 * budget and restore cap, and the asset batch, backup archive, and CharX entry caps (`RouteLimits`;
 * tests reach them quickly, the defaults are the production ones). `cbsTimeLimits` replaces the CBS wall
 * times of every job, render, and translation (`serverCbsLimits`; tests lengthen them, the defaults are
 * the production ones).
 * The default runner gets the context's own memory task service (`createMemoryTasks`, returned as
 * `memoryTasks`) for HypaV3 summaries and the Structured Memory writer. Sends hand off task inputs
 * when work is due or a manual start waits; the manual start and cancel routes are open.
 * The `memoryTasks` option replaces the runner's service (tests): a fake one, or
 * `"disabled"` for none, where every HypaV3 step summarizes inside its job. A send's Structured Memory
 * step then selects stored records with no hand-off or gap question (Record now runs the writer
 * inside its job). With either, the manual routes answer 503 `notEnabled` (nothing hands a chat to
 * the context's service). `memoryTaskOptions` replaces the context's service's clock and limits (tests).
 * Invalid parsed startup environment overrides throw with their variable name before the context
 * is returned; the numeric overrides must satisfy their parser's range/integer checks.
 */
export function createServerContext(options: {
    rootDir: string;
    savePath?: string;
    authBypass?: boolean;
    /** Model-worker network mode. The send probe can restrict downloads to loopback. */
    transformersNetwork?: TransformersNetworkMode;
    /** Raw initial password SHA-256 hex (default `RISU_PASSWORD_SHA256`); seeds only a missing password file. */
    passwordSeed?: string;
    trustProxy?: string;
    resourceKinds?: readonly ResourceKind[];
    snapshotIntervalMs?: number;
    /**
     * The script workers' graces, boot cap, synchronous-call wait, and default allowances, deadline and
     * budget (tests change them; the defaults are the production ones).
     */
    scriptWorkerOptions?: ScriptWorkerTimingOptions;
    maxImportBytes?: number;
    generationRunner?: GenerationRunner;
    /** The default runner's random source (`presetChain`, emotion shuffle, HypaV3 summary shuffle); default `Math.random`. */
    generationRandom?: () => number;
    /** Web Push delivery (tests inject one; the default is `web-push`). */
    pushTransport?: PushTransport;
    /**
     * The Realm download's origin, the `/hub-proxy` target, and how long a staged Realm import waits
     * for its commit (tests replace them).
     */
    realm?: { downloadOrigin?: string; hubURL?: string; stagedTtlMs?: number };
    /**
     * The upstream RisuAI import (`routes/backupsUpstream.ts`): how long a prepared import waits for its
     * commit, and what runs a prepare (tests replace them; the default is a worker per import).
     */
    upstreamImport?: { stagedTtlMs?: number; runner?: UpstreamImportRunner };
    /** The upstream RisuAI-compatible export (`routes/backupsUpstreamExport.ts`): how long a prepared export waits for its download. */
    upstreamExport?: { stagedTtlMs?: number };
    /**
     * What checks a snapshot and stages it for a snapshot restore or a version-2 import (tests replace
     * it; the default is a worker per restore, or in process with `resourceKinds`).
     */
    restore?: { runner?: RestoreRunner };
    messageSearch?: MessageSearchRouteOptions;
    /** What schedules a staged Realm import's expiry (tests hold it; default an unref'd `setTimeout`). */
    realmStagingTimer?: RealmStagingTimer;
    /** The default runner's trigger effect-loop clock for its 50 ms yield (default `performance.now`). */
    generationEffectClock?: () => number;
    /** An aborted generation job's grace before it is ended for it (default `JOB_ABORT_GRACE_MS`, 5 s). */
    generationAbortGraceMs?: number;
    /** Owner absence allowance for generation callbacks (default `OWNER_ABSENT_MS`, 120 s; tests shorten it). */
    generationOwnerAbsentMs?: number;
    /** Negotiated generation socket silence allowance (default `OWNER_SILENT_MS`, 45 s; tests shorten it). */
    generationOwnerSilentMs?: number;
    /** The default runner's HypaV3 summary separator limits (default 5 s chunking, 1 s per split). */
    generationHypaV3SeparatorLimits?: HypaV3SeparatorLimits;
    /** Lower route caps (tests reach them in a few requests); each default is the production value. */
    routeLimits?: RouteLimits;
    /** The CBS wall times of the jobs, renders, and translations (default 5 s per template, 60 s per job). */
    cbsTimeLimits?: ServerCbsTimeLimits;
    /**
     * The default runner's memory task service in place of the context's own: a fake one, or
     * `"disabled"` for none. Either closes the manual routes (503 `notEnabled`).
     */
    memoryTasks?: "disabled" | MemoryTaskService;
    /** The context's memory task service: `now` and `limits` replace its clock and caps (`MEMORY_TASK_LIMITS`). */
    memoryTaskOptions?: { now?: () => number; limits?: Partial<MemoryTaskLimits> };
    /** The process-local command relay's clock (tests). */
    remoteCommandOptions?: { now?: () => number };
    /** The thumbnail encoder loader and generation limits (default 2 running, 32 queued). */
    thumbnailOptions?: ThumbnailOptions;
    /** Retention scan clocks, grace, chunk yield, disk probe, and timer delays (tests). */
    assetLifecycle?: AssetLifecycleOptions;
    /** The chat history pass's clock, first delay, free-space check, database size, yield, and log (tests). */
    chatHistoryPass?: ChatHistoryPassTestOptions;
    /** Injected lookup/fetch hooks for testing `/proxy2`'s plugin SSRF guard. */
    pluginProxyGuard?: PluginProxyGuardOptions;
}) {
    const graceDays = options.assetLifecycle?.graceDays ?? parseAssetGraceDays(process.env.RISU_ASSET_GRACE_DAYS);
    const aiDisclosure = parseAiDisclosure(process.env.RISU_AI_DISCLOSURE);
    const clockOffsetMs =
        options.assetLifecycle?.clockOffsetMs ??
        parseAssetClockOffset(process.env.RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS, process.env.RISU_HOST);
    const savePath = options.savePath ?? path.join(options.rootDir, "save");
    const distPath = path.join(options.rootDir, "dist");
    mkdirDurableSync(savePath);

    const trust = compileTrust(parseTrustProxyEnv(options.trustProxy));
    const clientIp = (c: Parameters<typeof getClientIp>[0]) => getClientIp(c, trust);

    // The auxiliary files' writes (the auth, diagnostics, and push files) leave the serving thread here:
    // one writer per context, shared by `createAuthStore`, the diagnostics journal, and
    // `createPushService`.
    const writer = createOrderedWriter();
    const passwordSeed = parsePasswordSeed(options.passwordSeed ?? process.env.RISU_PASSWORD_SHA256);
    const auth = createAuthStore(savePath, { bypass: options.authBypass, passwordSeed, writer });
    const resourceKinds = createKindRegistry(options.resourceKinds ?? DEFAULT_RESOURCE_KINDS);
    let appVersion: string | null | undefined;
    // The checkout's build, asked of git once: the store's normalization identity reads it, and so
    // does the build the diagnostics report on a server without `dist/build-info.json`.
    let checkoutBuild: BuildInfo | undefined;
    const readCheckoutBuild = () => (checkoutBuild ??= resolveBuildInfo(options.rootDir));
    // The diagnostics folder: content-free events and `state.json`, which the developer pulls over
    // sftp. Its state sources are read only after the context is built (the boot state below, the
    // timers, an error event).
    const diagnostics = createDiagnosticsJournal({
        dir: process.env.RISU_DIAGNOSTICS_DIR
            ? path.resolve(options.rootDir, process.env.RISU_DIAGNOSTICS_DIR)
            : path.join(savePath, "diagnostics"),
        maxBytes: parseDiagnosticsMaxBytes(process.env.RISU_DIAGNOSTICS_MAX_BYTES),
        writer,
        sources: {
            appVersion: () => {
                if (appVersion === undefined) {
                    appVersion = readAppVersion(options.rootDir);
                }
                return appVersion;
            },
            appBuild: () => formatBuildId(readServerBuildInfo(options.rootDir, readCheckoutBuild)),
            settings: () => {
                const providers = readProviders();
                return {
                    requestHistoryContent: providers?.requestHistoryContent === true,
                    requestHistoryLimit: clampRequestHistoryLimit(providers?.requestHistoryLimit),
                };
            },
            history: () => requestHistory.stats(),
            workers: () => scriptWorkers.stats(),
            liveJobs: () => generationJobs.live(),
        },
    });
    // The store consults the lock on every write that could rewrite or remove a job's message.
    const generationLock = createGenerationLock();
    // Every committed change goes to the live-update sockets.
    const changeFeed = createChangeFeed();
    // Bound to the chat history store right after it is built below; until then a loss captures nothing.
    let chatLossCapture: ChatLossCapture | undefined;
    // `save/data/` is not a storage namespace, so the `/api/*` storage routes cannot reach the file.
    const resources = createResourceStore({
        file: path.join(savePath, "data", "resources.sqlite"),
        kinds: resourceKinds,
        guard: generationLock,
        feed: changeFeed,
        synchronous: parseSqliteSynchronous(process.env.RISU_SQLITE_SYNCHRONOUS),
        beforeChatLoss: (characterId, chatId) => chatLossCapture?.beforeChatLoss(characterId, chatId),
        // An injected registry's normalizers are not the commit's, so no identity vouches for them.
        ...(options.resourceKinds
            ? {}
            : { normalizationIdentity: resolveNormalizationIdentity(options.rootDir, readCheckoutBuild) }),
    });
    // Dated captures of single chats in a file of their own: in no snapshot or archive, and a restore or
    // an import of the resource store leaves it as it is. It reads the resource store on a read-only
    // connection of its own, and a file it cannot use leaves it unavailable instead of failing the boot.
    const chatHistoryFile = path.join(savePath, "data", "chat-history.sqlite");
    const chatHistory = createChatHistoryStore({
        file: chatHistoryFile,
        databaseFile: path.join(savePath, "data", "resources.sqlite"),
    });
    // The `ui` record's `chatHistoryEnabled`, read on the resource store's connection; a missing `ui`
    // kind means every setting is its default. It throws when the read fails.
    const chatHistoryEnabled = () => {
        const uiKind = resourceKinds.get(RESOURCE_KIND.ui);
        const ui = uiKind
            ? (resources.get(uiKind, SINGLETON_RESOURCE_ID)?.data as Record<string, unknown> | undefined)
            : undefined;
        return ui?.chatHistoryEnabled !== false;
    };
    // The setting is read inside the write it precedes, so its failure fails that write.
    chatLossCapture = createChatLossCapture({
        history: chatHistory,
        enabled: chatHistoryEnabled,
        databaseFile: path.join(savePath, "data", "resources.sqlite"),
        afterCapture: () => chatHistoryPass.requestCleanup(),
    });
    // A committed revision change advances the cursor; a full restore changes the epoch. Hello
    // samples synchronously outside transactions, so only the revision digest can reuse this memo.
    let helloDigestMemo: { epoch: string; cursor: number; digest: string } | undefined;
    const eventSockets = createEventSockets({
        feed: changeFeed,
        epoch: () => resources.epoch(),
        digest: () => {
            const epoch = resources.epoch();
            const cursor = resources.cursor();
            if (helloDigestMemo?.epoch === epoch && helloDigestMemo.cursor === cursor) {
                return helloDigestMemo.digest;
            }
            const digest = revisionDigest(resources.listRevisions());
            helloDigestMemo = { epoch, cursor, digest };
            return digest;
        },
        cursor: () => resources.cursor(),
        build: () => formatBuildId(readServerBuildInfo(options.rootDir, readCheckoutBuild)),
        authorize: auth.authorizeFeed,
        // The services are built below; a socket connects only once the context exists.
        streaming: () => generationJobs.streamingSnapshot(),
        handoffs: () => generationJobs.handoffSnapshot(),
        generations: () => generationJobs.generationSnapshot(),
        translations: () => translationRunner.snapshot(),
        onRegister: (client) => remoteCommands.onRegister(client),
        memoryTasks: () =>
            memoryTasks?.snapshot().map(({ chatRef, status }) => ({
                characterId: chatRef.chaId,
                chatId: chatRef.chatId,
                status,
            })) ?? [],
    });
    const remoteCommands = createRemoteCommands({
        epoch: () => resources.epoch(),
        isHost: eventSockets.isHost,
        notify: eventSockets.sendToClient,
        diagnostics,
        now: options.remoteCommandOptions?.now,
    });
    const snapshots = createSnapshotManager({
        databaseFile: path.join(savePath, "data", "resources.sqlite"),
        statfs: options.assetLifecycle?.statfs,
        store: resources,
        dir: path.join(savePath, "backups"),
        intervalMs: options.snapshotIntervalMs,
    });
    // The Realm imports staged by a prepare and waiting for their commit (`routes/importRealm.ts`).
    const realmStaging = createRealmStaging({ ttlMs: options.realm?.stagedTtlMs, timer: options.realmStagingTimer });
    // The upstream imports prepared and waiting for their commit (`routes/backupsUpstream.ts`).
    const upstreamStaging = createUpstreamImportStaging({ ttlMs: options.upstreamImport?.stagedTtlMs });
    const restoreShutdown = new AbortController();
    // Ends the chat history's file export and import: a worker is terminated, a send errors, and an
    // import stops before its install.
    const chatHistoryShutdown = new AbortController();
    const oocShutdown = new AbortController();
    let oocMaintenance = new AbortController();
    // The upstream exports prepared and waiting for their download (`routes/backupsUpstreamExport.ts`).
    const upstreamExportStaging = createUpstreamExportStaging({ ttlMs: options.upstreamExport?.stagedTtlMs });
    // Before every other maintenance listener, so its start is the first thing recorded; it never
    // throws. Its end says whether the data was replaced (a new epoch).
    snapshots.onMaintenance(async () => {
        const epoch = resources.epoch();
        diagnostics.record({ kind: "lifecycle", phase: "maintenanceStart" });
        return () =>
            diagnostics.record({ kind: "lifecycle", phase: "maintenanceEnd", replaced: resources.epoch() !== epoch });
    });
    const maxImportBytes = options.maxImportBytes ?? parseMaxImportBytes(process.env.RISU_MAX_IMPORT_BYTES);
    snapshots.onMaintenance(async () => {
        oocMaintenance.abort();
        return () => {
            oocMaintenance = new AbortController();
        };
    });

    // The server translations' maintenance listener comes right after the diagnostics one (the
    // runner is built below; a maintenance runs only once the context exists): admission closes and
    // every run ends (503) before the jobs' listener waits for their end, and before the request
    // layer's pause fails a run's request.
    snapshots.onMaintenance(async () => {
        translationRunner.pause("The server data is being replaced");
        return () => translationRunner.resume();
    });
    // The memory tasks' likewise (the service is built below): its tasks end `cancelled`
    // (`maintenance`) before the jobs' listener waits for the jobs and the request layer pauses, and
    // none starts until the maintenance ends.
    snapshots.onMaintenance(async () => {
        memoryTasks?.pause();
        return () => memoryTasks?.resume();
    });
    // Job receipts are diagnostic-style data in a file of their own, in no snapshot or archive.
    const generationReceipts = createGenerationReceipts({
        file: path.join(savePath, "data", "generation-jobs.sqlite"),
        epoch: resources.epoch(),
        diagnostics,
    });
    const generationJobs = createGenerationJobs({
        store: resources,
        kinds: resourceKinds,
        gate: snapshots.gate,
        snapshots,
        lock: generationLock,
        authorize: auth.isAuthorizedToken,
        // The default runner is built below (it needs the request layer and the script workers);
        // a job starts only after the context exists.
        runner: options.generationRunner ?? ((job) => defaultRunner(job)),
        // The checkpoint service is built below; a job starts only after the context exists.
        onChatJobDone: (characterId, chatId) => checkpoints.autoSave(characterId, chatId),
        // Holds are built with push below; every registry end starts their fallback deadline.
        onJobEnded: (jobId) => completionHolds.jobEnded(jobId),
        diagnostics,
        receipts: generationReceipts,
        // The request history is opened below; a job starts only after the context exists.
        timings: {
            beginJob: (job) => requestHistory.beginJob(job),
            finishJob: (id, end) => requestHistory.finishJob(id, end),
        },
        publishHandoff: (event) => changeFeed.publish(event),
        publishGeneration: (event) => changeFeed.publish(event),
        clientName: (clientId) => eventSockets.clientName(clientId),
        abortGraceMs: options.generationAbortGraceMs,
        ownerAbsentMs: options.generationOwnerAbsentMs,
        ownerSilentMs: options.generationOwnerSilentMs,
    });
    // The request layer and token routes share one counter. Local tokenizers load and run in a worker on first use.
    // Its local counts persist in a cache file of their own (in no snapshot or archive, kept across a restore or an
    // import: a count depends only on its text and tokenizer).
    const tokenizers = createWorkerTokenizers({ rootDir: options.rootDir });
    const tokenCountCache = createTokenCountCache({ file: path.join(savePath, "data", "tokenCounts.sqlite") });
    const tokenCounter = createTokenCounter({ tokenizers, countCache: tokenCountCache });
    // Memory on the server: the embedding vectors are a cache in a file of their own (in no snapshot
    // or archive; `save/data/`, `save/models/`, and `save/cache/` are not storage namespaces), and the local models
    // run in a child process that starts with the first task.
    const vectorCache = createVectorCache({ file: path.join(savePath, "data", "vectors.sqlite") });
    // The vectors of another database (a restore or an import while the server was down) are dropped.
    vectorCache.sync(resources.epoch());
    // The LLM request history: diagnostic data in a file of its own, in no snapshot (they copy only
    // `resources.sqlite`) or archive; a restore, an import, or a maintenance leaves it as it is. Its
    // two settings are `providers` fields. Sample content when a request begins. Cache just the row
    // cap until a provider write or restore. A failed read skips one prune and retries on the next.
    const providersKind = resourceKinds.get(RESOURCE_KIND.providers);
    const readProviders = (): Record<string, unknown> | undefined =>
        providersKind
            ? (resources.get(providersKind, SINGLETON_RESOURCE_ID)?.data as Record<string, unknown> | undefined)
            : undefined;
    let historyLimit: number | undefined;
    const requestHistory = createRequestHistory({
        file: path.join(savePath, "data", "request-history.sqlite"),
        maxBytes: parseRequestHistoryMaxBytes(process.env.RISU_REQUEST_HISTORY_MAX_BYTES),
        limit: () => (historyLimit ??= clampRequestHistoryLimit(readProviders()?.requestHistoryLimit)),
    });
    const promptSnapshots = createPromptSnapshots({
        filePath: path.join(savePath, "data", "prompt-snapshots.sqlite"),
        perChatLimit:
            Number.isFinite(Number(process.env.RISU_PROMPT_SNAPSHOTS_PER_CHAT)) &&
            Number(process.env.RISU_PROMPT_SNAPSHOTS_PER_CHAT) > 0
                ? Number(process.env.RISU_PROMPT_SNAPSHOTS_PER_CHAT)
                : PROMPT_SNAPSHOTS_DEFAULT_PER_CHAT,
        maxBytes:
            Number.isFinite(Number(process.env.RISU_PROMPT_SNAPSHOTS_MAX_BYTES)) &&
            Number(process.env.RISU_PROMPT_SNAPSHOTS_MAX_BYTES) > 0
                ? Number(process.env.RISU_PROMPT_SNAPSHOTS_MAX_BYTES)
                : PROMPT_SNAPSHOTS_DEFAULT_MAX_BYTES,
    });
    changeFeed.subscribe((event) => {
        if (event.type === "epoch") {
            // Restore installs validated rows without reading their bodies on its commit path.
            historyLimit = undefined;
            setTimeout(() => {
                if (!shuttingDown) requestHistory.pruneNow();
            }, 0).unref?.();
        } else if (
            event.type === "change" &&
            event.changes.resources.some((change) => change.kind === RESOURCE_KIND.providers)
        ) {
            historyLimit = undefined;
            requestHistory.pruneNow();
        }
    });
    const transformers = createTransformers({
        cacheDir: path.join(savePath, "models", "transformers"),
        network: options.transformersNetwork,
    });
    const thumbnails = createThumbnailService({
        ...options.thumbnailOptions,
        savePath,
        assetsPath: path.join(savePath, "assets"),
    });
    const assetLifecycle = createAssetLifecycle({
        ...options.assetLifecycle,
        savePath,
        store: resources,
        snapshots,
        exportHolds: upstreamExportStaging,
        thumbnails,
        inlaysKind: resourceKinds.get(RESOURCE_KIND.inlays),
        // Captured chats keep their assets; an unusable history file leaves every scan incomplete.
        history: chatHistory,
        graceDays,
        clockOffsetMs,
    });
    let assetOffsetLogged = false;
    const thumbnailSweepController = new AbortController();
    let thumbnailSweep: Promise<void> | undefined;
    let maintenanceTimer: ReturnType<typeof setInterval> | undefined;
    let storageMaintenance: Promise<void> | undefined;
    function maintainStorage() {
        if (shuttingDown || snapshots.gate.active || storageMaintenance) return;
        storageMaintenance = snapshots
            .exclusive(async () => {
                const shouldStop = () => shuttingDown || snapshots.gate.active;
                if (shouldStop()) return;
                await resources.incrementalVacuum({ shouldStop });
                if (shouldStop()) return;
                resources.checkpointWal();
                requestHistory.pruneNow();
                await requestHistory.incrementalVacuum({ shouldStop });
                if (shouldStop()) return;
                requestHistory.checkpointWal();
                promptSnapshots.pruneNow();
                await promptSnapshots.incrementalVacuum({ shouldStop });
                if (shouldStop()) return;
                promptSnapshots.checkpointWal();
                resources.reconcilePendingPluginStorageDeletions();
                await thumbnails.sweep(thumbnailSweepController.signal);
                if (shouldStop()) return;
                await transformers.evictModelCache?.();
                await retryStagingCleanup();
            })
            .catch((error) => console.error("Storage maintenance failed:", error))
            .finally(() => {
                storageMaintenance = undefined;
            });
    }
    const embeddings = createEmbeddings({
        cache: vectorCache,
        transformers,
        countVoyageTokens: (text, signal) => tokenizers.countVoyage(text, signal),
    });
    const claudeObserver = createClaudeObserver();
    resources.onWithdrawn((withdrawal) => claudeObserver.withdraw(withdrawal));
    const llmRequests = createLlmRequests({
        store: resources,
        kinds: resourceKinds,
        tokens: tokenCounter,
        vertexTokens: createVertexTokenCache(),
        claudeObserver,
        // A job's request to a local Transformers.js model (`LLMFormat.WebLLM`) runs in that process.
        localGeneration: (text, model, config, signal) => transformers.runTextGeneration(text, model, config, signal),
        parentCallback: (jobId, clientId, callbackId, onSettled) =>
            generationJobs.parentCallback(jobId, clientId, callbackId, onSettled),
        // Every admitted request writes its history row; its content only while the setting is on.
        // Chat send requests also save redacted wire prompt snapshots independently for cache diffing.
        observer: createHistoryObserver(requestHistory, {
            content: () => readProviders()?.requestHistoryContent === true,
            diagnostics,
            promptSnapshots,
        }),
    });
    // The server translations (`POST /api/translate/message`) run through the request layer.
    const translationRunner = createTranslationRunner({
        store: resources,
        kinds: resourceKinds,
        gate: snapshots.gate,
        lock: generationLock,
        llm: llmRequests,
        tokens: tokenCounter,
        rootDir: options.rootDir,
        ...(options.cbsTimeLimits ? { cbsTimeLimits: options.cbsTimeLimits } : {}),
        publishTranslation: (frame) => changeFeed.publish(frame),
    });
    // A restore or an import replaces the settings: live requests end, new ones wait (503).
    snapshots.onMaintenance(async () => {
        llmRequests.pause("The server data is being replaced");
        return () => llmRequests.resume();
    });
    // The vectors belong to the data: when a maintenance replaced it (a new epoch), the cache is
    // emptied as the maintenance ends, and a write of work that began before is dropped.
    snapshots.onMaintenance(async () => () => vectorCache.sync(resources.epoch()));
    snapshots.onMaintenance(async () => () => generationReceipts.sync(resources.epoch()));
    // The remote MCP clients of the jobs: their sessions and tokens live in this process and belong
    // to the data they were made with.
    const mcpRegistry = createMcpRegistry({ store: resources, kinds: resourceKinds });
    mcpRegistry.sync(resources.epoch());
    snapshots.onMaintenance(async () => () => mcpRegistry.sync(resources.epoch()));
    const llmSecretsKind = resourceKinds.get(RESOURCE_KIND.llmSecrets);

    /** The one `upgrade` listener per HTTP server (generation jobs, live updates). */
    const upgradeListeners = new Map<http.Server, (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void>();
    // Workers start on the first task: Lua buttons and manual triggers (`command` jobs) run there.
    const scriptWorkers = createScriptWorkerPool({ rootDir: options.rootDir, ...options.scriptWorkerOptions });
    const sharedScriptCache = createSharedScriptCache();
    const inlayImages = createInlayImageCache(savePath);
    // The generation registry closes admission and drains jobs in its earlier maintenance listener.
    snapshots.onMaintenance(async () => {
        sharedScriptCache.clear();
        inlayImages.clear();
    });
    // Web Push for chat completions: its keys and subscriptions live in `save/server/`, beside the
    // password.
    const push = createPushService({
        savePath,
        ...(options.pushTransport ? { transport: options.pushTransport } : {}),
        diagnostics,
        writer,
    });
    const completionHolds = createCompletionHolds({ push });
    // The memory tasks, which write HypaV3 summaries or Structured Memory records after a send on
    // the request layer and script workers; a context whose resource kinds have no characters (tests) has none.
    const memoryTasks: MemoryTasks | null = resourceKinds.get(RESOURCE_KIND.characters)
        ? createMemoryTasks({
              store: resources,
              kinds: resourceKinds,
              gate: snapshots.gate,
              hostDeps: {
                  llm: llmRequests,
                  embeddings,
                  scriptWorkers,
                  sharedScriptCache,
                  tokens: tokenCounter,
                  rootDir: options.rootDir,
                  ...(options.cbsTimeLimits ? { cbsTimeLimits: options.cbsTimeLimits } : {}),
                  ...(options.generationHypaV3SeparatorLimits
                      ? { separatorLimits: options.generationHypaV3SeparatorLimits }
                      : {}),
              },
              ...(options.memoryTaskOptions?.now ? { now: options.memoryTaskOptions.now } : {}),
              ...(options.memoryTaskOptions?.limits ? { limits: options.memoryTaskOptions.limits } : {}),
          })
        : null;
    // The runner's: the context's own service, unless a test disables it or passes a fake one. Only
    // with its own service does the runner hand chats to the service the manual routes reach.
    const runnerMemoryTasks: MemoryTaskService | null =
        options.memoryTasks === "disabled" ? null : (options.memoryTasks ?? memoryTasks);
    const manualMemoryTasks = memoryTasks !== null && runnerMemoryTasks === memoryTasks;
    const memoryPlacement = createPlacementStore();
    const lorePlacement = createLoreSnapshotStore();
    const dynamicSections = createDynamicSectionStore();
    const runnerDeps: GenerationRunnerDeps = {
        store: resources,
        kinds: resourceKinds,
        rootDir: options.rootDir,
        savePath,
        scriptWorkers,
        sharedScriptCache,
        inlayImages,
        llm: llmRequests,
        tokens: tokenCounter,
        embeddings,
        transformers,
        mcp: mcpRegistry,
        lock: generationLock,
        translations: translationRunner,
        push,
        completionHolds,
        diagnostics,
        memoryPlacement,
        lorePlacement,
        dynamicSections,
        ...(options.generationRandom ? { random: options.generationRandom } : {}),
        ...(options.generationEffectClock ? { effectClock: options.generationEffectClock } : {}),
        ...(options.generationHypaV3SeparatorLimits
            ? { hypaV3SeparatorLimits: options.generationHypaV3SeparatorLimits }
            : {}),
        ...(options.cbsTimeLimits ? { cbsTimeLimits: options.cbsTimeLimits } : {}),
        ...(runnerMemoryTasks ? { memoryTasks: runnerMemoryTasks } : {}),
    };
    const defaultRunner = createGenerationRunner(runnerDeps);
    // A chat's records follow its messages whether or not a service runs the writer.
    resources.onMessagesChanged((notice) => reconcileMessageChanges(resources, notice));
    resources.onChatInvalidated((notice) => {
        memoryPlacement.invalidateChat(notice.characterId, notice.id);
        lorePlacement.invalidateChat(notice.characterId, notice.id);
        dynamicSections.invalidateChat(notice.characterId, notice.id);
    });
    changeFeed.subscribe((event) => {
        if (event.type === "epoch" && event.epoch === resources.epoch()) {
            memoryPlacement.clear();
            lorePlacement.clear();
            dynamicSections.clear();
        }
    });
    if (memoryTasks) {
        // After the live-update sockets' listener, so the clients get the `epoch` frame before any
        // status of the new registry. A superseded epoch (a newer one was published inside this
        // publication and reset the registry already) resets nothing.
        changeFeed.subscribe((event) => {
            if (event.type === "epoch" && event.epoch === resources.epoch()) {
                memoryTasks.resetEpoch();
            }
        });
        resources.onChatInvalidated((notice) => memoryTasks.invalidate(notice));
        memoryTasks.onStatus(({ epoch, chatRef, status }) =>
            changeFeed.publish({
                type: "memoryTask",
                epoch,
                characterId: chatRef.chaId,
                chatId: chatRef.chatId,
                status,
            }),
        );
    }
    // The script transform: read-only renders on the runner's services. A restore
    // or an import stops every render and empties its cache (the data it was made from is gone).
    const transforms = createTransformService(runnerDeps);
    snapshots.onMaintenance(async () => transforms.pause("The server data is being replaced"));

    const requestsPerMinute = options.routeLimits?.requestsPerMinute ?? 2000;
    const authenticatedRouteLimiter = createRateLimiter({
        windowMs: 60 * 1000,
        limit: requestsPerMinute,
        message: "Too many requests. Please retry shortly.",
        keyOf: clientIp,
    });
    // The storage routes (`/api/read`, `/api/write`, `/api/assets/*`, ...) have their own bucket, so a
    // burst of asset reads or writes (a module import or export) cannot 429 resource sync and the rest.
    const storageRouteLimiter = createRateLimiter({
        windowMs: 60 * 1000,
        limit: requestsPerMinute,
        message: "Too many requests. Please retry shortly.",
        keyOf: clientIp,
    });
    const authRouteLimiter = createRateLimiter({
        windowMs: 60 * 1000,
        limit: requestsPerMinute,
        message: "Too many requests. Please retry shortly.",
        keyOf: clientIp,
    });
    const loginRouteLimiter = createRateLimiter({
        windowMs: 30 * 1000,
        limit: 10,
        message: "Too many attempts. Please wait and try again later.",
        keyOf: clientIp,
    });

    // Non-strict routing: a path with a trailing slash matches its route.
    const app = new Hono<AppEnv>({ strict: false });
    let shuttingDown = false;
    let disposing: Promise<void> | undefined;

    function assertRunning() {
        if (shuttingDown) throw new MaintenanceError("The server is shutting down");
    }

    function beginShutdown() {
        if (shuttingDown) {
            return;
        }
        shuttingDown = true;
        oocShutdown.abort();
        thumbnailSweepController.abort();
        clearInterval(maintenanceTimer);
        assetLifecycle.beginShutdown();
        chatTrashPurge.beginShutdown();
        characterTrashPurge.beginShutdown();
        chatHistoryPass.beginShutdown();
        diagnostics.record({ kind: "lifecycle", phase: "shutdown" });
        // The memory tasks end `cancelled` (`shutdown`) first, before the jobs' aborts release their
        // writer leases and the request layer fails the tasks' requests; their terminals reach the
        // live-update sockets, closed below.
        memoryTasks?.beginShutdown();
        // Time zero of every job's abort deadline; `dispose` waits for them to end.
        generationJobs.beginShutdown();
        sharedScriptCache.clear();
        inlayImages.clear();
        translationRunner.beginShutdown();
        llmRequests.beginShutdown();
        completionHolds.close();
        push.close();
        // The staged Realm imports waiting for their commit are removed (a running commit is tracked).
        void realmStaging.close();
        // A running upstream prepare ends now (its worker is terminated), not after the HTTP drain, and
        // the prepared imports are removed (a running commit is tracked, and stops before its install).
        void upstreamStaging.close();
        // So does a snapshot restore that has not reached its install: its worker is terminated, and
        // one still waiting ends at its turn.
        restoreShutdown.abort(new MaintenanceError("The server is shutting down"));
        chatHistoryShutdown.abort(new MaintenanceError("The server is shutting down"));
        // A running upstream export prepare ends now (its worker is terminated), and the prepared
        // exports waiting for their download are removed (a running download is tracked).
        void upstreamExportStaging.close();
        for (const [server, listener] of upgradeListeners) {
            server.off("upgrade", listener);
        }
        upgradeListeners.clear();
        // Before the snapshot manager stops: the clients see the server going away (1001) and reconnect.
        eventSockets.close();
        remoteCommands.close();
        authenticatedRouteLimiter.dispose();
        storageRouteLimiter.dispose();
        authRouteLimiter.dispose();
        loginRouteLimiter.dispose();
        void snapshots.stop();
    }

    app.onError((error, c) => {
        if (error instanceof ResourceStoreClosedError || error instanceof MaintenanceError) {
            c.header("Retry-After", "5");
            return c.json({ error: error.message }, 503);
        }
        if (error instanceof HTTPException) {
            return error.getResponse();
        }
        console.error(error);
        return c.text("Internal Server Error", 500);
    });

    // An `http` diagnostic event for an error answer (400 and up) or a slow one (the time to the
    // response, not to the end of a streamed body). The route is the template of the last registered
    // handler that ran (a route's own auth or limiter included; `*` for a miss), never the URL.
    let registeredRoutes: Set<string> | null = null;
    app.use(async (c, next) => {
        const started = performance.now();
        let threw = false;
        try {
            await next();
        } catch (error) {
            threw = true;
            throw error;
        } finally {
            const durationMs = Math.round(performance.now() - started);
            const status = threw ? 500 : c.res.status;
            if (status >= 400 || durationMs > HTTP_SLOW_MS) {
                registeredRoutes ??= new Set(app.routes.map((route) => route.path));
                const route = routePath(c);
                diagnostics.record({
                    kind: "http",
                    method: c.req.method,
                    route: registeredRoutes.has(route) ? route : "?",
                    status,
                    durationMs,
                });
            }
        }
    });

    // Wrap shutdown refusal too; the preview route does not apply assetHeaders a second time.
    app.use(`${ASSET_PREVIEW_PATH}/*`, assetHeaders);

    // Admit resource handlers before their first await (including body parsing and auth). Tracking
    // them also makes in-process dispose safe; maintenance only waits for storage-gate admissions.
    app.use(async (c, next) => {
        // The credential writes (`/api/llm-secrets`) are resource writes too, and the message search
        // reads the resource store between yields (shutdown waits for it before closing the store).
        // The memory task routes read the store and change the memory task registry; every answer of
        // theirs is `no-store`, the limiter's 429 and the body limit's 413 included. The structured
        // memory routes are admitted and answered the same way.
        const memoryTask =
            c.req.path === MEMORY_TASKS_PATH ||
            c.req.path.startsWith(`${MEMORY_TASKS_PATH}/`) ||
            c.req.path === DYNAMIC_COMPACTION_PATH ||
            c.req.path.startsWith(`${DYNAMIC_COMPACTION_PATH}/`);
        const structuredMemory =
            c.req.path === STRUCTURED_MEMORY_PATH || c.req.path.startsWith(`${STRUCTURED_MEMORY_PATH}/`);
        const checkpoint = c.req.path === CHAT_CHECKPOINTS_PATH || c.req.path.startsWith(`${CHAT_CHECKPOINTS_PATH}/`);
        const characterTrash = c.req.path === CHARACTER_TRASH_PATH || c.req.path.startsWith(`${CHARACTER_TRASH_PATH}/`);
        const characterVersion =
            c.req.path === CHARACTER_VERSIONS_PATH || c.req.path.startsWith(`${CHARACTER_VERSIONS_PATH}/`);
        const chatTrash = c.req.path === CHAT_TRASH_PATH || c.req.path.startsWith(`${CHAT_TRASH_PATH}/`);
        const remoteCommand = c.req.path === REMOTE_COMMANDS_PATH || c.req.path.startsWith(`${REMOTE_COMMANDS_PATH}/`);
        const oocAnswer = c.req.path.replace(/\/+$/, "") === OOC_ANSWER_PATH;
        const pluginUninstall = c.req.path.replace(/\/+$/, "") === PLUGIN_UNINSTALL_PATH;
        const dataHealth = [DATA_HEALTH_SCAN_PATH, DATA_HEALTH_REPAIR_PATH].includes(c.req.path.replace(/\/+$/, ""));
        const credential = isCredentialRoute(c.req.path);
        const resource =
            pluginUninstall ||
            dataHealth ||
            oocAnswer ||
            credential ||
            /^\/api\/resources(?:\/|$)/.test(c.req.path) ||
            c.req.path.replace(/\/+$/, "") === MESSAGE_SEARCH_PATH ||
            memoryTask ||
            structuredMemory ||
            checkpoint ||
            chatTrash ||
            characterTrash ||
            characterVersion ||
            remoteCommand;
        const backup = /^\/api\/backups(?:\/|$)/.test(c.req.path);
        // The module, CharX, and Realm imports are refused like the backup routes.
        const fileImportRoute = c.req.path.replace(/\/+$/, "");
        const fileImport =
            fileImportRoute === MODULE_IMPORT_PATH ||
            fileImportRoute === CHARX_IMPORT_PATH ||
            fileImportRoute === REALM_IMPORT_PATH ||
            fileImportRoute === REALM_COMMIT_PATH ||
            fileImportRoute === REALM_CANCEL_PATH;
        // The request history, the chat history, and the diagnostics: refused during shutdown (both
        // histories' files close at dispose), and every answer is `no-store`, the limiter's 429 and the
        // body limit's 413 included.
        const history =
            c.req.path === REQUEST_HISTORY_PATH ||
            c.req.path.startsWith(`${REQUEST_HISTORY_PATH}/`) ||
            c.req.path === PROMPT_SNAPSHOTS_PATH ||
            c.req.path.startsWith(`${PROMPT_SNAPSHOTS_PATH}/`) ||
            c.req.path === CHAT_HISTORY_PATH ||
            c.req.path.startsWith(`${CHAT_HISTORY_PATH}/`) ||
            c.req.path.replace(/\/+$/, "") === DIAGNOSTICS_PATH ||
            c.req.path.startsWith(`${DIAGNOSTICS_PATH}/`);
        const assetLifecycleRoute =
            fileImportRoute === ASSET_REPORT_PATH ||
            fileImportRoute === ASSET_STATUS_PATH ||
            fileImportRoute === ASSET_SCAN_PATH ||
            fileImportRoute === ASSET_SWEEP_PATH ||
            c.req.path.startsWith(`${ASSET_PREVIEW_PATH}/`);
        const tokenRoute =
            fileImportRoute === TOKEN_COUNT_PATH ||
            fileImportRoute === TOKEN_ENCODE_PATH ||
            fileImportRoute === TOKEN_VOYAGE_COUNT_PATH;
        // The login, the password set, and the subscription writes end in a durable write that dispose
        // must wait for, so they are refused and tracked like resource handlers.
        const stateWrite =
            (c.req.method === "POST" && (fileImportRoute === LOGIN_PATH || fileImportRoute === SET_PASSWORD_PATH)) ||
            ((c.req.method === "PUT" || c.req.method === "DELETE") && fileImportRoute === PUSH_SUBSCRIPTION_PATH);
        const singleFileWrite = fileImportRoute === "/api/write";
        const proxy = fileImportRoute === "/proxy" || fileImportRoute === "/proxy2";
        const credentialedProxy = proxy && c.req.header("risu-aux-op") !== undefined;
        const transform = TRANSFORM_PATHS.includes(fileImportRoute);
        const privateNoStore =
            backup ||
            credential ||
            fileImportRoute === "/api/read" ||
            fileImportRoute === "/api/list" ||
            fileImportRoute === "/api/remove" ||
            singleFileWrite ||
            fileImportRoute === ASSET_MISSING_PATH ||
            fileImportRoute === ASSET_BATCH_READ_PATH ||
            fileImportRoute === ASSET_BATCH_WRITE_PATH ||
            proxy ||
            fileImportRoute === "/api/test_auth" ||
            fileImportRoute === LOGIN_PATH ||
            fileImportRoute === CRYPTO_PATH ||
            fileImportRoute === SET_PASSWORD_PATH;
        // During shutdown every answer closes its connection (`Connection: close`), and a request of the
        // families above is refused with 503 `Retry-After: 5`, `no-store`. This middleware also marks every
        // answer from request history, chat history, diagnostics, memory tasks, dynamic section compaction,
        // structured memory, tokens,
        // checkpoints, chat and character trash, character versions, OOC answers, remote commands, asset lifecycle,
        // legacy storage, batch assets, proxies, credentials, auth, and backups as `no-store`, including 429 and 413.
        if (shuttingDown) {
            c.header("Connection", "close");
        }
        try {
            if (
                shuttingDown &&
                (resource ||
                    backup ||
                    fileImport ||
                    history ||
                    tokenRoute ||
                    stateWrite ||
                    assetLifecycleRoute ||
                    transform ||
                    singleFileWrite ||
                    credentialedProxy)
            ) {
                c.header("Retry-After", "5");
                c.header("Cache-Control", "no-store");
                return c.json({ error: "The server is shutting down" }, 503);
            }
            if (resource || stateWrite || assetLifecycleRoute) {
                await snapshots.track(next);
            } else {
                await next();
            }
        } finally {
            if (shuttingDown) {
                c.header("Connection", "close");
            }
            if (
                history ||
                memoryTask ||
                structuredMemory ||
                tokenRoute ||
                checkpoint ||
                chatTrash ||
                characterTrash ||
                characterVersion ||
                assetLifecycleRoute ||
                oocAnswer ||
                remoteCommand ||
                privateNoStore ||
                pluginUninstall ||
                dataHealth
            ) {
                c.header("Cache-Control", "no-store");
            }
        }
    });

    registerHealthRoute(app, {
        shuttingDown: () => shuttingDown,
        isHealthy: () => {
            try {
                resources.cursor();
                return true;
            } catch {
                return false;
            }
        },
    });

    // The backup (version-2 and upstream), module, CharX, and chat history imports stream their bodies to
    // disk under their own cap, which must not count against this 100 MiB.
    const maxBodyBytes = options.routeLimits?.bodyBytes ?? MAX_BODY_BYTES;
    const limitBody = limitedBody(maxBodyBytes);
    // The script transform's, the translation's, the push subscription's, the diagnostic report's, the
    // request history share's, the Realm import's routes (prepare, commit, cancel), the boot read's, the
    // resource read's, the login, crypto, and set-password routes', the message search's, the memory
    // task start's, the structured memory POSTs', the checkpoint POSTs' and policy PUT's, the token
    // routes', and the missing asset check's bodies are capped by those routes (8 MiB, 16 KiB, 16 KiB,
    // 1 MiB, 4 KiB, 4 KiB, 2 MiB, 32 MiB, 16 KiB, 4 KiB, 4 KiB, 64 KiB (256 KiB for revisions and health)
    // and a restore's 32 MiB, 16 KiB, 2 MiB, 64 KiB). The six `CHAT_HISTORY_POST_PATHS` (download, restore,
    // pin, delete, run, and export) cap their bodies at 64 KiB. The history import streams under its own cap.
    // Chat-trash, character-trash, and character-version POSTs cap their bodies at 16 KiB after authentication.
    // Every remote-command POST also caps its own body at 1 MiB after authentication.
    app.use((c, next) => {
        const route = c.req.path.replace(/\/+$/, "");
        const ownLimit =
            (c.req.method === "POST" &&
                (route === PLUGIN_UNINSTALL_PATH ||
                    route === DATA_HEALTH_REPAIR_PATH ||
                    route === BACKUP_IMPORT_PATH ||
                    route === CHAT_HISTORY_IMPORT_PATH ||
                    route === UPSTREAM_IMPORT_PREPARE_PATH ||
                    route === MODULE_IMPORT_PATH ||
                    route === CHARX_IMPORT_PATH ||
                    route === REALM_IMPORT_PATH ||
                    route === REALM_COMMIT_PATH ||
                    route === REALM_CANCEL_PATH ||
                    route === TRANSLATE_MESSAGE_PATH ||
                    route === DIAGNOSTICS_REPORT_PATH ||
                    route === MESSAGE_SEARCH_PATH ||
                    route === MEMORY_TASKS_PATH ||
                    route === REMOTE_COMMANDS_PATH ||
                    route.startsWith(`${REMOTE_COMMANDS_PATH}/`) ||
                    route.startsWith(`${STRUCTURED_MEMORY_PATH}/`) ||
                    route.startsWith(`${CHAT_CHECKPOINTS_PATH}/`) ||
                    route.startsWith(`${CHAT_TRASH_PATH}/`) ||
                    route.startsWith(`${CHARACTER_TRASH_PATH}/`) ||
                    route.startsWith(`${CHARACTER_VERSIONS_PATH}/`) ||
                    CHAT_HISTORY_POST_PATHS.includes(route) ||
                    route === TOKEN_COUNT_PATH ||
                    route === TOKEN_ENCODE_PATH ||
                    route === TOKEN_VOYAGE_COUNT_PATH ||
                    route === ASSET_MISSING_PATH ||
                    route === RESOURCE_READ_PATH ||
                    route === LOGIN_PATH ||
                    route === CRYPTO_PATH ||
                    route === SET_PASSWORD_PATH ||
                    TRANSFORM_PATHS.includes(route))) ||
            (c.req.method === "POST" && c.req.path === RESOURCE_BOOT_PATH) ||
            ((c.req.method === "PUT" || c.req.method === "DELETE") && route === PUSH_SUBSCRIPTION_PATH) ||
            (c.req.method === "PUT" && isCredentialRoute(route)) ||
            (c.req.method === "PUT" && route === `${CHAT_CHECKPOINTS_PATH}/policy`) ||
            (c.req.method === "PUT" && route === REQUEST_HISTORY_SHARE_PATH);
        return ownLimit ? next() : limitBody(c, next);
    });

    // Serves the client with the flag that makes `isNodeServer` true, and the AI disclosure flag beside
    // it. Without the first the client shows only a "self-host server required" notice, so
    // `/index.html` must not fall through to the raw static file.
    const serveIndex = async (c: Context<AppEnv>) => {
        // A debug line (`RISU_LOG_LEVEL=debug`). The address follows `TRUST_PROXY` like the rate limits:
        // a client's own `X-Forwarded-For` is not believed unless a trusted proxy is configured.
        const clientIP = clientIp(c) || c.env?.incoming?.socket?.remoteAddress || "Unknown IP";
        console.debug(`[Server] ${new Date().toISOString()} | Connection from: ${clientIP}`);

        return serveCachedIndex(c, path.join(distPath, "index.html"), aiDisclosure);
    };
    app.get("/", serveIndex);
    app.get("/index.html", serveIndex);
    // The client's screen routes (`shared/routes.ts`) get the client too, so a reload or a link lands
    // on that screen. Every path under those five first segments gets it (the client rejects one that
    // names no screen); any other unknown path or asset miss stays a 404.
    app.get("*", (c, next) => (isClientRoutePath(c.req.path) ? serveIndex(c) : next()));

    registerProxyRoutes(app, {
        auth,
        auxAdmission: (c) => {
            assertRunning();
            snapshots.gate.assertOpen();
            if (c.req.header(RESOURCE_EPOCH_HEADER) !== resources.epoch()) {
                return c.json({ error: "EpochMismatch", epoch: resources.epoch() }, 412, {
                    "risu-aux-refusal": "epoch",
                });
            }
        },
        limiter: authenticatedRouteLimiter.middleware,
        clientIp,
        hubURL: options.realm?.hubURL,
        allowPluginPrivateNetwork: () => {
            const permissionsKind = resourceKinds.get(RESOURCE_KIND.pluginPermissions);
            const permissions = permissionsKind
                ? (resources.get(permissionsKind, SINGLETON_RESOURCE_ID)?.data as PluginPermissionGrants | undefined)
                : undefined;
            return permissions?.allowPrivateNetwork === true;
        },
        pluginProxyGuard: options.pluginProxyGuard,
        auxRecords: (characterId) => {
            const read = resources.readRefs(
                [RESOURCE_KIND.llmSecrets, RESOURCE_KIND.secrets, RESOURCE_KIND.memoryTranslateMedia].map((name) => ({
                    kind: resourceKinds.get(name)!,
                    id: SINGLETON_RESOURCE_ID,
                })),
            );
            const [llmSecrets, secrets, memoryTranslateMedia] = read.items.map(
                (item) => (item.data ?? {}) as Record<string, unknown>,
            );
            if (characterId === undefined) return { llmSecrets, secrets, memoryTranslateMedia };
            const characterRead = resources.readRefs([
                { kind: resourceKinds.get(RESOURCE_KIND.characters)!, id: characterId },
                { kind: resourceKinds.get(RESOURCE_KIND.credentials)!, id: SINGLETON_RESOURCE_ID },
            ]);
            return {
                llmSecrets,
                secrets,
                memoryTranslateMedia,
                character: (characterRead.items[0].data ?? undefined) as Record<string, unknown> | undefined,
                credentials: (characterRead.items[1].data ?? []) as Credential[],
            };
        },
        auxCredential: (profileId) => {
            const read = resources.readRefs(
                [
                    RESOURCE_KIND.modelProfiles,
                    RESOURCE_KIND.credentials,
                    RESOURCE_KIND.llmSecrets,
                    RESOURCE_KIND.customModels,
                ].map((name) => ({ kind: resourceKinds.get(name)!, id: SINGLETON_RESOURCE_ID })),
            );
            const [profiles, records, secrets, customModels] = read.items.map((item) => item.data);
            const profile = (profiles as ModelProfile[] | null)?.find((entry) => entry.id === profileId);
            if (!profile) return { error: "The model profile no longer exists" };
            const modelInfo = resolveModelInfo(profile.modelId, {
                customModels: (customModels ?? []) as Database["customModels"],
            });
            return {
                slot: credentialSlotOf(profile.modelId, modelInfo)?.slot ?? null,
                credential: resolveCredential(
                    {
                        credentials: mergeCredentials(
                            (records ?? []) as Credential[],
                            (secrets ?? {}) as Record<string, unknown>,
                        ),
                    },
                    profile.modelId,
                    modelInfo,
                    profile,
                ),
            };
        },
    });
    registerGenerationRoutes(app, {
        jobs: generationJobs,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        holds: completionHolds,
    });
    registerRemoteCommandRoutes(app, {
        commands: remoteCommands,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        epoch: () => resources.epoch(),
    });
    registerTransformRoutes(app, {
        transforms,
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        assertRunning,
    });
    registerTranslateRoutes(app, {
        runner: translationRunner,
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
    });
    registerMemoryTaskRoutes(app, {
        tasks: memoryTasks,
        enabled: () => manualMemoryTasks,
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
    });
    // A job of any kind holds the chat, and a generation job owns its message.
    const chatHeld = (characterId: string, chatId: string) =>
        generationJobs.chatBusy(characterId, chatId) || generationLock.chatHolders(characterId, chatId).size > 0;
    registerDynamicSectionRoutes(app, {
        sections: dynamicSections,
        chatHeld,
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
    });
    const characterHeld = (characterId: string) =>
        generationLock.characterHolders(characterId).size > 0 ||
        generationJobs.generationSnapshot().some((job) => job.characterId === characterId);
    const characterTrashPurge = createCharacterTrashPurge({
        store: resources,
        gate: snapshots.gate,
        characterHeld,
    });
    const chatTrashPurge = createChatTrashPurge({
        store: resources,
        gate: snapshots.gate,
        uiKind: resourceKinds.get(RESOURCE_KIND.ui),
        chatHeld,
    });
    const chatHistoryPass = createChatHistoryPass({
        ...options.chatHistoryPass,
        history: chatHistory,
        store: resources,
        gate: snapshots.gate,
        uiKind: resourceKinds.get(RESOURCE_KIND.ui),
        chatHeld,
        savePath,
        hookErrors: () => chatLossCapture?.errors() ?? 0,
    });
    snapshots.onMaintenance(() => chatHistoryPass.pause());
    registerStructuredMemoryRoutes(app, {
        tokens: tokenCounter,
        store: resources,
        maintenance: snapshots.gate,
        kinds: resourceKinds,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        packageRoundBytes: options.routeLimits?.memoryPackageRoundBytes ?? MAX_READ_RESPONSE_BYTES,
        restoreBodyBytes: options.routeLimits?.memoryRestoreBodyBytes ?? MEMORY_RESTORE_BODY_BYTES,
        // The chat's task, and a job too: a send's gap run writes with no task status, and
        // the writer's retry after a revision conflict reapplies an old answer over a person's edit. A
        // rebuild's run too, stopped or not: the swap would lose what such a write leaves.
        // A trashed chat is read-only.
        fenced: (characterId, chatId) => {
            const task = memoryTasks?.status({ chaId: characterId, chatId })?.state;
            return (
                task === "queued" ||
                task === "running" ||
                chatHeld(characterId, chatId) ||
                resources.chatTrashState(characterId, chatId)?.trashedAt != null ||
                resources.memory.rebuild.status(characterId, chatId) !== null
            );
        },
        chatHeld,
        cancelTask: (characterId, chatId) => memoryTasks?.cancel({ chaId: characterId, chatId }),
    });
    registerPushRoutes(app, { push, auth, limiter: authenticatedRouteLimiter.middleware });
    registerLlmRoutes(app, {
        requests: llmRequests,
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
    });
    registerOocRoutes(app, {
        requests: llmRequests,
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        shutdown: oocShutdown.signal,
        maintenanceSignal: () => oocMaintenance.signal,
        runner: options.generationRunner ?? defaultRunner,
        chatHeld,
    });
    registerTokenRoutes(app, {
        counter: tokenCounter,
        tokenizers,
        countVoyage: (text, signal) => tokenizers.countVoyage(text, signal),
        googleAccessToken: () => {
            const secrets = llmSecretsKind
                ? (resources.get(llmSecretsKind, SINGLETON_RESOURCE_ID)?.data as Pick<Database, "google"> | undefined)
                : undefined;
            return secrets?.google?.accessToken;
        },
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        shuttingDown: () => shuttingDown,
    });
    registerRequestHistoryRoutes(app, {
        history: requestHistory,
        // A job's requests shared to the diagnostics folder, redacted again with every credential
        // stored now.
        shares: createRequestShares({
            history: requestHistory,
            journal: diagnostics,
            secrets: () => loadStoredSecrets(resources, resourceKinds),
        }),
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        shuttingDown: () => shuttingDown,
    });
    const modelProfilesKind = resourceKinds.get(RESOURCE_KIND.modelProfiles);
    registerPromptSnapshotRoutes(app, {
        snapshots: promptSnapshots,
        store: resources,
        modelProfiles: () =>
            modelProfilesKind
                ? ((resources.get(modelProfilesKind, SINGLETON_RESOURCE_ID)?.data ?? null) as
                      Database["modelProfiles"] | null)
                : null,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        shuttingDown: () => shuttingDown,
    });
    registerDiagnosticsRoutes(app, {
        journal: diagnostics,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        shuttingDown: () => shuttingDown,
    });
    auth.registerRoutes(app, { auth: authRouteLimiter.middleware, login: loginRouteLimiter.middleware });
    const stagingBudget = createStagingBudget(savePath, { statfs: options.assetLifecycle?.statfs });
    registerStorageRoutes(app, {
        stagingBudget,
        savePath,
        thumbnails,
        auth,
        limiter: storageRouteLimiter.middleware,
        maintenance: snapshots.gate,
        assertRunning,
        maxBatchRecords: options.routeLimits?.assetBatchRecords,
        maxWriteBytes: maxBodyBytes,
    });
    registerPluginUninstallRoutes(app, {
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
    });
    registerDataHealthRoutes(app, {
        shutdown: restoreShutdown.signal,
        store: resources,
        auth,
        limiter: storageRouteLimiter.middleware,
        maintenance: snapshots.gate,
        snapshots,
        savePath,
        shuttingDown: () => shuttingDown,
        hasActiveGenerations: () => generationJobs.live() > 0,
    });
    registerResourceRoutes(app, {
        store: resources,
        streaming: () => generationJobs.streamingSnapshot(),
        kinds: resourceKinds,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        readBodyBytes: options.routeLimits?.readBodyBytes,
    });
    registerMessageSearchRoutes(app, {
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        limits: options.messageSearch,
    });
    const checkpoints = createCheckpointService({
        store: resources,
        busy: chatHeld,
        loadLocked: resources.memory.rebuild.rebuilding,
        memoryTasks,
    });
    registerChatCheckpointRoutes(app, {
        service: checkpoints,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
    });
    registerCharacterTrashRoutes(app, {
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        characterHeld,
    });
    registerCharacterVersionRoutes(app, {
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        characterHeld,
    });
    registerChatTrashRoutes(app, {
        store: resources,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
        chatHeld,
    });
    // History reads carry no epoch; creating a live chat checks the maintenance gate.
    // Its file export and import are tracked like backup operations, so dispose waits for them before
    // the history closes.
    registerChatHistoryRoutes(app, {
        history: chatHistory,
        store: resources,
        kinds: resourceKinds,
        maintenance: snapshots.gate,
        pass: chatHistoryPass,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        enabled: chatHistoryEnabled,
        savePath,
        historyFile: chatHistoryFile,
        maxImportBytes,
        statfs: options.assetLifecycle?.statfs,
        track: (start) => snapshots.track(start),
        shutdown: chatHistoryShutdown.signal,
    });
    registerLlmSecretRoutes(app, {
        store: resources,
        kinds: resourceKinds,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maintenance: snapshots.gate,
    });
    // One archive import at a time: the version-2 import and the upstream prepare and commit share it.
    const backupImportSlot = createImportSlot();
    const restoreHeapMb = parsePositiveInteger(
        "RISU_RESTORE_HEAP_MB",
        process.env.RISU_RESTORE_HEAP_MB,
        DEFAULT_RESTORE_HEAP_MB,
    );
    registerAssetLifecycleRoutes(app, {
        auth,
        limiter: storageRouteLimiter.middleware,
        lifecycle: assetLifecycle,
        savePath,
        thumbnails,
    });
    registerBackupRoutes(app, {
        stagingBudget,
        statfs: options.assetLifecycle?.statfs,
        exportHolds: upstreamExportStaging,
        savePath,
        store: resources,
        snapshots,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maxImportBytes,
        diagnostics,
        slot: backupImportSlot,
        maxArchiveRecords: options.routeLimits?.archiveRecords,
        restoreRunner:
            options.restore?.runner ??
            (options.resourceKinds ? inProcessRestoreRunner(resourceKinds) : workerRestoreRunner(restoreHeapMb)),
        restoreSignal: restoreShutdown.signal,
    });
    const maxUpstreamDatabaseBytes = parsePositiveInteger(
        "RISU_MAX_UPSTREAM_DB_BYTES",
        process.env.RISU_MAX_UPSTREAM_DB_BYTES,
        DEFAULT_MAX_UPSTREAM_DB_BYTES,
    );
    registerUpstreamImportRoutes(app, {
        statfs: options.assetLifecycle?.statfs,
        savePath,
        store: resources,
        snapshots,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maxImportBytes,
        slot: backupImportSlot,
        diagnostics,
        staging: upstreamStaging,
        maxDatabaseBytes: maxUpstreamDatabaseBytes,
        heapMb: parsePositiveInteger(
            "RISU_UPSTREAM_IMPORT_HEAP_MB",
            process.env.RISU_UPSTREAM_IMPORT_HEAP_MB,
            defaultUpstreamImportHeapMb(maxUpstreamDatabaseBytes),
        ),
        runner: options.upstreamImport?.runner,
        inlaysKind: resourceKinds.get(RESOURCE_KIND.inlays),
    });
    // Reads one copy of the store and writes nothing live, so it takes no import slot.
    registerUpstreamExportRoutes(app, {
        statfs: options.assetLifecycle?.statfs,
        savePath,
        store: resources,
        snapshots,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        staging: upstreamExportStaging,
    });
    // One module, CharX, or Realm import at a time: each holds a spooled file and a write loop. A
    // staged Realm import waiting for its commit is in `realmStaging`, not in the slot.
    const importSlot = createImportSlot();
    registerModuleImportRoutes(app, {
        savePath,
        snapshots,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maxImportBytes,
        diagnostics,
        slot: importSlot,
    });
    registerCharxImportRoutes(app, {
        savePath,
        snapshots,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maxImportBytes,
        diagnostics,
        slot: importSlot,
        maxEntryBytes: options.routeLimits?.charxEntryBytes,
    });
    registerRealmImportRoutes(app, {
        savePath,
        snapshots,
        auth,
        limiter: authenticatedRouteLimiter.middleware,
        maxImportBytes,
        diagnostics,
        slot: importSlot,
        staging: realmStaging,
        realmOrigin: options.realm?.downloadOrigin,
    });

    // Static files are the fallback. A registered GET or HEAD must not probe dist before serving its route.
    app.get("*", createStaticCache(distPath));
    app.get("*", serveStatic({ root: distPath }));

    diagnostics.record({ kind: "lifecycle", phase: "boot" });
    // Synchronous: nothing is served yet.
    diagnostics.writeStateSync();

    return {
        app,
        snapshots,
        scriptWorkers,
        beginShutdown,
        generationJobs,
        generationReceipts,
        llmRequests,
        requestHistory,
        promptSnapshots,
        translationRunner,
        thumbnails,
        /** The memory task service for both kinds (null without a characters kind), the default runner's unless a test replaces it. */
        memoryTasks,
        push,
        eventSockets,
        diagnostics,
        realmStaging,
        upstreamStaging,
        upstreamExportStaging,
        assetLifecycle,
        chatTrashPurge,
        characterTrashPurge,
        /** The chat history store; unavailable when its file cannot be used. */
        chatHistory,
        chatHistoryPass,
        /**
         * Installs the one `upgrade` dispatcher: generation jobs, the live-update socket, else the
         * socket is destroyed.
         */
        attachWebSocket: (server: http.Server) => {
            if (shuttingDown || upgradeListeners.has(server)) {
                return;
            }
            const listener = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
                if (
                    !generationJobs.handleUpgrade(req, socket, head) &&
                    !eventSockets.handleUpgrade(req, socket, head)
                ) {
                    socket.destroy();
                }
            };
            server.on("upgrade", listener);
            upgradeListeners.set(server, listener);
        },
        /**
         * Starts job garbage collection, the snapshot and diagnostics timers, the thumbnail cache
         * sweep, the daily asset scan and reclamation, the hourly chat trash purge, and the chat history
         * pass (two minutes after this call, then at the interval its setting names after each run).
         * The sweep, scan, purge, and pass start once per context and stop at shutdown. `main.ts`
         * calls this after `serve()`.
         */
        startBackgroundTasks: () => {
            generationJobs.startGc();
            snapshots.start();
            diagnostics.start();
            if (!shuttingDown) {
                assetLifecycle.start();
                maintenanceTimer ??= setInterval(maintainStorage, 15 * 60_000);
                maintenanceTimer.unref?.();
                chatTrashPurge.start();
                characterTrashPurge.start();
                chatHistoryPass.start();
                if (!assetOffsetLogged && clockOffsetMs !== 0) {
                    assetOffsetLogged = true;
                    console.log(`[Server] Development asset clock offset: ${clockOffsetMs} ms`);
                }
                thumbnailSweep ??= thumbnails.sweep(thumbnailSweepController.signal).catch((error: unknown) => {
                    console.error("Thumbnail cache sweep failed:", error);
                });
            }
        },
        /**
         * Begins shutdown (every generation job is aborted), waits for the jobs to end (bounded by
         * their abort deadline), waits for admitted resource handlers and backup operations, drains
         * the chat trash purge, the chat history pass, and the asset scan, disposes the script workers
         * after the diagnostics finish, closes the asset ledger and the chat history, then closes the
         * resource store.
         * Once the jobs and the admitted operations ended, the subscription writes they left are
         * waited for, the diagnostics' timers stop, what it has queued is written (`finish`, bounded
         * by its own deadline), and its final `state.json`
         * is published last, while the stores it reads are open; a failure is a `runtime` event and
         * another state. The HTTP entrypoint drains connections before calling this; in-process callers
         * can use it alone. Calling it again returns the same promise.
         */
        dispose: () => {
            beginShutdown();
            disposing ??= Promise.all([
                generationJobs.drain(),
                translationRunner.drain(),
                memoryTasks?.drain(),
                llmRequests.dispose(),
                chatTrashPurge.close(),
                characterTrashPurge.close(),
                chatHistoryPass.close(),
                transforms.close(),
                thumbnailSweep,
                storageMaintenance,
            ])
                .then(() => generationJobs.dispose())
                // An admitted scene-budget read can return its saved page once its queued count rejects.
                .then(() => tokenizers.dispose())
                // Admitted resource handlers and backup operations end here (a restore or an import
                // too, and the chat history file's export and import), while every store is open: the
                // diagnostics' final state follows them.
                .then(() => snapshots.stop())
                .then(() => realmStaging.close())
                .then(() => upstreamStaging.close())
                .then(() => upstreamExportStaging.close())
                .then(() => push.drain())
                .then(() => diagnostics.finish())
                .then(() => scriptWorkers.dispose())
                .then(() => transformers.dispose())
                .then(() => mcpRegistry.dispose())
                .then(() => vectorCache.close())
                .then(() => tokenCountCache.close())
                .then(() => requestHistory.close())
                .then(() => promptSnapshots.close())
                .then(() => generationReceipts.close())
                .then(() => assetLifecycle.close())
                // Before the resource store: the history reads it on a connection of its own.
                .then(() => chatHistory.close())
                .then(() => resources.close())
                .catch(async (error: unknown) => {
                    diagnostics.record({ kind: "runtime", origin: "dispose", ...errorFields(error) });
                    await diagnostics.finish();
                    // After a `finish` that had already run, the event landed on its own and needs this state.
                    await diagnostics.writeState();
                    throw error;
                });
            return disposing;
        },
    };
}

/** Asset retention grace in whole days; blank uses the default and values below the minimum are refused. */
function parseAssetGraceDays(raw: string | undefined): number {
    const value = raw?.trim();
    if (!value) {
        return ASSET_GRACE_DEFAULT_DAYS;
    }
    const days = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(days) || days < ASSET_GRACE_MIN_DAYS) {
        throw new Error(`Invalid RISU_ASSET_GRACE_DAYS: ${raw}`);
    }
    return days;
}

/**
 * Whether the client shows its AI disclosure (`RISU_AI_DISCLOSURE`): `1` or `true`, trimmed and in any case, turns it
 * on; unset or any other value leaves it off. Never throws: the default is the safe answer.
 */
function parseAiDisclosure(raw: string | undefined): boolean {
    const value = raw?.trim().toLowerCase();
    return value === "1" || value === "true";
}

/** A positive safe integer from the environment variable `name`, else `fallback` when unset or empty. */
function parsePositiveInteger(name: string, raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw === "") {
        return fallback;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`Invalid ${name}: ${raw}`);
    }
    return value;
}

function parseMaxImportBytes(raw: string | undefined): number {
    if (raw === undefined || raw === "") {
        return DEFAULT_MAX_IMPORT_BYTES;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`Invalid RISU_MAX_IMPORT_BYTES: ${raw}`);
    }
    return value;
}

/** `version.json`'s version, read once per context (`state.json`); null when it is missing. */
function readAppVersion(rootDir: string): string | null {
    try {
        const parsed = JSON.parse(readFileSync(path.join(rootDir, "version.json"), "utf8")) as { version?: unknown };
        return typeof parsed.version === "string" ? parsed.version : null;
    } catch {
        return null;
    }
}

function parseDiagnosticsMaxBytes(raw: string | undefined): number {
    if (raw === undefined || raw === "") {
        return DIAGNOSTICS_MAX_BYTES;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`Invalid RISU_DIAGNOSTICS_MAX_BYTES: ${raw}`);
    }
    return value;
}

function parseRequestHistoryMaxBytes(raw: string | undefined): number {
    if (raw === undefined || raw === "") {
        return REQUEST_HISTORY_MAX_BYTES;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`Invalid RISU_REQUEST_HISTORY_MAX_BYTES: ${raw}`);
    }
    return value;
}

function parseSqliteSynchronous(raw: string | undefined): "full" | "normal" {
    if (raw === undefined || raw === "") {
        return "full";
    }
    if (raw !== "full" && raw !== "normal") {
        throw new Error(`Invalid RISU_SQLITE_SYNCHRONOUS: ${raw}`);
    }
    return raw;
}
