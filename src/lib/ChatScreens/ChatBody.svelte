<script module lang="ts">
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { getModuleAssets } from "src/ts/process/modules";
    import { assetLookupName, findAssetPrefix } from "src/ts/parser/assetSearch";
    import { Sha256 } from "@aws-crypto/sha256-js";
    import type { MarkdownRenderMetadata } from "src/ts/parser/parser.svelte";
    import type { ChatStyle as FinishedStyle } from "src/ts/parser/chatStyles";

    type FinishedBody = { html: string; styles: readonly FinishedStyle[] };
    type FinishedEntry = FinishedBody & {
        hasStyles: boolean;
        blockedImports: { host: string; url: string }[];
        bytes: number;
    };
    /**
     * Tab-lifetime finished-render LRU, separate from the transform-text cache: at most 256 entries / 8 MiB
     * of UTF-8 key + serialized value. Kinds: inline, unpruned pretranslation output and finished bodies.
     * Entries hold sanitized HTML, ChatStyle descriptors (never registry handles), hasStyles and blocked imports.
     * Keys include format version, stage/parse mode, display mode, SHA-256 of prepared post-asset text and
     * exact translated text when present, hideAllImages, customQuotes/customQuotesData, unformatQuotes,
     * blockquoteStyling, returnCSSError, language.error/cot/toolCalled, inline/shared style mode and
     * cssImportPolicyVersion (a policy-independent sentinel only for certified style-free output).
     * Inputs are snapshotted before awaits. Admission requires a current run with unchanged options/policy,
     * displayCbsReady (both display/bilingual pre-passes on complete history or proven history-free, committed
     * only with their matching text), no streaming/hold and no noCache capture.
     * No blob: at any stage: prepared/translated text, decoded styles, final HTML or descriptor CSS/attributes.
     * Well-formed styles are required; actual sanitized style nodes, including template contents, must pass
     * isCbsPlainText before CBS restoration, with risu-style bodies hex-decoded. KaTeX/highlight failures
     * are not admitted. A provisional candidate displays immediately and is admitted only after confirmation
     * without replacement or mixing and another eligibility/currentness check; replaced/mixed results never enter.
     * Hits skip Markdown, postTranslationParse, DOMPurify, style restoration and style-history admission:
     * certified entries contain no style CBS requiring that admission. Blocked imports are replayed, and
     * ChatRowStyles reacquires descriptors by value in the current screen's registry.
     * Transform, asset and inlay passes still run before lookup; translation still runs, as do checkImg
     * and media recovery on fresh DOM. Policy changes restart only rows whose render saw styles or @import
     * at any stage, including styles/imports a translation later left out.
     */
    const finishedRows = new Map<string, FinishedEntry>();
    let finishedRowBytes = 0;
    const finishedEncoder = new TextEncoder();
    const styleContent = /<\/?(?:risu-)?style|@import\b/i;
    function digestText(text: string) {
        const hash = new Sha256();
        hash.update(text);
        return Array.from(hash.digestSync(), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    function rememberFinished(key: string, body: FinishedBody, metadata: MarkdownRenderMetadata) {
        const value = {
            ...body,
            hasStyles: metadata.hasStyles,
            blockedImports: metadata.blockedImports.map((item) => ({ ...item })),
        };
        const bytes = finishedEncoder.encode(key + JSON.stringify(value)).byteLength;
        if (bytes > 8 * 1024 * 1024) return;
        const previous = finishedRows.get(key);
        if (previous) {
            finishedRowBytes -= previous.bytes;
            finishedRows.delete(key);
        }
        while (finishedRows.size >= 256 || finishedRowBytes + bytes > 8 * 1024 * 1024) {
            const oldest = finishedRows.keys().next().value!;
            finishedRowBytes -= finishedRows.get(oldest)!.bytes;
            finishedRows.delete(oldest);
        }
        finishedRows.set(key, { ...value, bytes });
        finishedRowBytes += bytes;
    }

    // This boundary preserves the value on disabled-module edits; every row shares the copies.
    const moduleAssets = $derived(getModuleAssets());
    /** checkImg's normalized assets and per-name results, replaced only when its inputs change. */
    const imageAssets = $derived.by(() => {
        // The open chat's card: a chat pinned to a character version looks images up in its snapshot's assets.
        const assets = moduleAssets.concat(effectiveCharacter()?.additionalAssets ?? []);
        const list: { name: string; path: string }[] = [];
        for (const asset of assets) {
            const name = assetLookupName(asset);
            if (name !== null) list.push({ name, path: asset[1] });
        }
        return {
            list,
            exact: new Map(list.map((asset) => [asset.name, asset.path])),
            results: new Map<string, string>(),
        };
    });
</script>

<script lang="ts">
    import { language } from "src/lang";
    import { StreamingRenderCache } from "src/ts/parser/streamingRender";
    import { cssImportTrust, currentCssImportHosts, recordBlockedCssImport } from "src/ts/parser/cssImportTrust.svelte";
    import { onDestroy, tick, untrack } from "svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import escapeHtml from "lodash/escape";
    import isEqual from "lodash/isEqual";
    import { sleepAbortable } from "src/ts/util";
    import { isTransient } from "src/ts/parser/renderErrors";
    import { alertError } from "../../ts/alert";
    import {
        ParseMarkdown,
        postTranslationParse,
        trimMarkdown,
        trimMarkdownSharingStyles,
        type CbsConditions,
        type simpleCharacterArgument,
    } from "../../ts/parser/parser.svelte";
    import {
        applyEdittransToStoredTranslation,
        getLLMCache,
        type LLMCacheEntry,
        llmTranslationCacheKey,
        translateHTML,
    } from "../../ts/translator/translator";
    import {
        bilingualInterleave,
        type BilingualInterleaveOptions,
        pruneEmptyBilingualPairs,
        pruneEmptyBilingualPairsIn,
    } from "../../ts/translator/bilingualInterleave";
    import { type ChatStyle, getChatStyleRegistry } from "../../ts/parser/chatStyles";
    import ChatRowStyles from "./ChatRowStyles.svelte";
    import { type CapturedTransform, captureTransform } from "../../ts/parser/transformClient";
    import { currentChatRef, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import { getFileSrc, recoverDirectAssetElement } from "src/ts/globalApi.svelte";
    import { holdsClosedMedia } from "src/ts/parser/remoteMedia";
    import { mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";

    /**
     * A message row's body (`Chat.svelte`): `markParsing` translates and parses the display text, and the result
     * goes in through `{@html}`. While a render is pending the body shows `lastParsed`: the last finished render,
     * the `previousBody` of a row mounted anew, or the loading markup a translation sets with
     * `showTranslationLoading`. An auto-translate decision leaves it as it is for its 10 ms flip.
     * `prepareShownBody` reuses the last prepared body while pending only for the same source and
     * `hideAllImages` and the CSS import policy version. Finished static bodies also reuse sanitized HTML
     * and style descriptors across remounts; live style CBS still prepares in the template on every run.
     *
     * Each render run owns an `AbortController` (`parseController`), aborted when the next run starts in
     * `markParsingResult`, when raw streaming starts, or on destroy. Its signal goes to `ParseMarkdown` and
     * `translateHTML`; `run === parseRun` and `destroyed` remain the correctness guards. Only the run that set
     * `translating` clears it (`translatingRun`). The cached-only auto-translate probe follows the effective
     * translation key and rechecks changes; explicit choices stay separate, and an automatic decision never
     * permits a cache miss. Probe state commits on completion or in its 10 ms `translated` flip; an aborted flip
     * writes nothing and settles `pendingAutoTranslate`, so the next run probes again.
     *
     * ParseMarkdown opts into rejecting failed asset reads. Abort resolves quietly: no alert, retry or
     * `lastParsed` write. Permanent HTTP asset refusals alert immediately without retrying. Errors marked transient in
     * `src/ts/parser/renderErrors.ts` retry after 250 ms, then 1,000 ms, while the run is live. Other errors, or a
     * third failure, alert once with the original stack and show the input text.
     * Raw streaming (`renderRawStreaming`, untranslated) shows the text as it is and needs no parse.
     * A held row (`held`) starts no render and aborts the current one: the body stays at `lastParsed`, or at the loading
     * markup when the row has no finished render, which is also what the render after the hold shows while pending. A
     * held body is settled for `whenRendered`.
     */

    interface Props {
        character?: simpleCharacterArgument | string | null;
        firstMessage?: boolean;
        idx?: number;
        messageId?: string;
        absoluteChatIndex?: number;
        chatRef?: ChatRef | null;
        msgDisplay?: string;
        role: string | null;
        /** Whether the row already owns a rendered translation choice when its body mounts. */
        explicitTranslation?: boolean;
        translated: boolean;
        /**
         * A press turned the translation on and it has not arrived yet. Without one, a text that a token limit cut
         * off is not requested again (`translateHTML`'s `automatic`).
         */
        translationPressed?: boolean;
        translating: boolean;
        retranslate: boolean;
        /** The row's record of the cached translation shown here. A retranslation replaces no other text. */
        shownTranslation?: { entry?: LLMCacheEntry };
        /** What the row showed before it was mounted anew (`currentBody`): it stays until the first render is done. */
        previousBody?: string;
        renderRevision?: number;
        /** Both displayed CBS sources are proven or evaluated against complete history. */
        displayCbsReady?: boolean;
        /** Reports a completed render whose server display transform may have mixed chat states. */
        onMixedRender?: (capture: CapturedTransform) => void;
        bodyRoot?: HTMLElement | null;
        /** The element whose closed media open here, for a caller without `bodyRoot`. */
        mediaRoot?: HTMLElement | null;
        /** The row's message is streaming: the rendered path shows the original and translates once it ends. */
        streaming?: boolean;
        /**
         * The row's text arrived whole while its generation still holds it (`Chat.svelte`): it has not been through
         * the display transform yet, so the body keeps what it showed and renders once the hold ends.
         */
        held?: boolean;
        renderRawStreaming?: boolean;
        rawStreamingText?: string;
        /**
         * The row is on the stored-translation path: `msgDisplay` is rendered as it is (the
         * original, or the stored translation `Chat` chose), never through the rendered translation,
         * and `translated`/`retranslate` are not read.
         */
        storedPath?: boolean;
        /** On the stored path: `msgDisplay` is the stored translation (the `edittrans` scripts apply). */
        storedTranslationShown?: boolean;
        /** On the stored path: a translation the row shows is being requested (the loading state). */
        storedPending?: boolean;
        /**
         * On the stored path, with the stored translation shown: the chat's bilingual display. The
         * translation (after its `edittrans` scripts) is interleaved with `source` before the display
         * transform. Null: the translation alone.
         */
        bilingual?: { source: string; options: BilingualInterleaveOptions } | null;
        /**
         * The row's chat's `autoTranslate`: on the rendered path, the row starts translated (or with
         * the cached translation only, `autoTranslateCachedOnly`).
         */
        autoTranslate?: boolean;
    }

    let {
        character = null,
        idx = 0,
        messageId,
        absoluteChatIndex,
        chatRef,
        firstMessage = false,
        msgDisplay,
        role,
        explicitTranslation = false,
        translated = $bindable(false),
        translationPressed = $bindable(false),
        translating = $bindable(false),
        retranslate = $bindable(false),
        shownTranslation = {},
        previousBody = "",
        renderRevision = 0,
        displayCbsReady = false,
        onMixedRender,
        bodyRoot,
        mediaRoot,
        streaming = false,
        held = false,
        renderRawStreaming = false,
        rawStreamingText = "",
        storedPath = false,
        storedTranslationShown = false,
        storedPending = false,
        bilingual = null,
        autoTranslate = false,
    }: Props = $props();

    const LOADING_HTML = `<div style="display:flex;justify-content:center;align-items:center;height:48px;"><div style="animation: spin 1s linear infinite; border-radius: 50%; height: 32px; width: 32px; border: 2px solid #3b82f6; border-top: 2px solid transparent;"></div></div><style>@keyframes spin { to { transform: rotate(360deg); } }</style>`;

    // svelte-ignore non_reactive_update
    let lastParsed = untrack(() => previousBody);
    let lastCharArg: string | simpleCharacterArgument = null;
    let lastMessageKey: string | number | undefined;
    /** The chat's `autoTranslate` the row last started from: a change starts it again. */
    let lastAutoTranslate: boolean | null = null;
    let lastAutoDecision: boolean | undefined;
    /** A row with a message id keeps its choice when paging changes its local index. */
    let userOwnsTranslation = false;
    let lastCacheProbe:
        { key?: string; hit?: string; data: string; prefix: string; mode: string; policyVersion: number } | undefined;
    let lastProbeRevision: number | null = null;
    let lastRenderedRevision: number | null = null;
    /**
     * The newest render's run. Only that render writes `lastParsed` and `lastRenderedRevision`: an
     * older one that settles later would otherwise put its text back as the body shown while the
     * next render is pending.
     */
    let parseRun = 0;
    let settledRun = $state(0);
    let parseController: AbortController | undefined;
    let translatingRun: number | undefined;
    let confirmedRevision = $state(0);
    let pendingTransformOutcome: { run: number; outcome: CapturedTransform["provisionalOutcome"] } | undefined;
    let destroyed = false;
    onDestroy(() => {
        destroyed = true;
        parseController?.abort();
    });
    let pendingAutoTranslate: Promise<void> | undefined;

    function getCbsCondition() {
        try {
            const cbsConditions: CbsConditions = {
                firstmsg: firstMessage ?? false,
                chatRole: role,
            };
            return cbsConditions;
        } catch (e) {
            return {
                firstmsg: firstMessage ?? false,
                chatRole: null,
            };
        }
    }

    let shouldRenderRawStreaming = $derived(
        !held && renderRawStreaming && (storedPath ? !storedTranslationShown : !translated && !retranslate),
    );
    let rawStreamingRevision = $state(0);
    let wasRawStreaming = false;
    $effect.pre(() => {
        const rawStreaming = shouldRenderRawStreaming;
        if (rawStreaming && !wasRawStreaming) {
            parseController?.abort();
            ++parseRun;
            // The next rendered body needs a fresh promise even when its text is unchanged.
            rawStreamingRevision += 1;
        }
        wasRawStreaming = rawStreaming;
    });

    let renderHasStyles = $state(false);
    const policyRelevant = $derived(
        renderHasStyles || styleContent.test(msgDisplay ?? "") || styleContent.test(bilingual?.source ?? ""),
    );
    function renderOptions() {
        return JSON.stringify([
            settings.ui.hideAllImages,
            settings.ui.customQuotes,
            settings.ui.customQuotesData,
            settings.ui.unformatQuotes,
            settings.ui.blockquoteStyling,
            settings.ui.returnCSSError,
            language.error,
            language.cot,
            language.toolCalled,
            !!chatStyles,
        ]);
    }
    let finishedShown:
        | { run: number; source: string; body: FinishedBody; options: string; policy: number; hasStyles: boolean }
        | undefined;
    let finishedCandidate:
        | { run: number; source: string; metadata: MarkdownRenderMetadata; publish: (body: FinishedBody) => void }
        | undefined;
    const streamCache = new StreamingRenderCache();
    const streamContext = $derived({
        character,
        moduleAssets,
        imageAssets,
        renderRevision,
        policy: policyRelevant ? cssImportTrust.cssImportPolicyVersion : -1,
        hideImages: settings.ui.hideAllImages,
        quotes: settings.ui.customQuotes,
        quoteData: JSON.stringify(settings.ui.customQuotesData),
        unformatQuotes: settings.ui.unformatQuotes,
        blockquoteStyling: settings.ui.blockquoteStyling,
    });
    let streamBody:
        | { source: string; context: typeof streamContext; body: { html: string; styles: readonly ChatStyle[] } }
        | undefined;

    // Prepending a page moves the held offset without moving the message. Keep the render and
    // read that offset afresh for stages after an await, including translation scripts and retries.
    function localIndex() {
        return messageId && absoluteChatIndex !== undefined ? untrack(() => idx) : idx;
    }

    const markParsing = async (
        data: string,
        charArg: string | simpleCharacterArgument,
        requestedRevision: number,
        /** The render's run (`parseRun` when it began); its retries keep it. */
        run: number,
        policyVersion: number,
        tries?: number,
        /** A retry's: the operation's own capture (a retry keeps the chat, preset, and persona it began with). */
        retryTransform?: CapturedTransform | null,
        /** A retry's: the stored-path state its operation began with. */
        retryStored?: {
            stored: boolean;
            shownStored: boolean;
            pairing: { source: string; options: BilingualInterleaveOptions } | null;
            metadata: MarkdownRenderMetadata;
        },
        display = { finished: false, mixed: false, reported: false, replaced: false },
        signal?: AbortSignal,
    ): Promise<string> => {
        // track 'translated' and 'retranslate' state
        translated;
        retranslate;
        const chatID = localIndex();
        // The stored path, read once for this render (a switch renders again).
        const stored = retryStored ? retryStored.stored : storedPath;
        const shownStored = retryStored ? retryStored.shownStored : storedTranslationShown;
        const pairing = retryStored ? retryStored.pairing : bilingual;
        // Snapshot reactive inputs before translation or preparation can await.
        const optionsKey = renderOptions();
        const ready = displayCbsReady;
        const canReuse = ready && !streaming && !held;
        const displayMode = stored
            ? shownStored
                ? pairing
                    ? "bilingual"
                    : "stored"
                : "original"
            : retranslate || translated
              ? settings.memoryTranslateMedia.translatorType === "llm" &&
                settings.memoryTranslateMedia.translateBeforeHTMLFormatting
                  ? "translated-raw"
                  : settings.memoryTranslateMedia.legacyTranslation
                    ? "legacy"
                    : "translated-html"
              : "original";
        const capturedPolicy = untrack(() => cssImportTrust.cssImportPolicyVersion);
        const metadata: MarkdownRenderMetadata = retryStored?.metadata ?? {
            reusable: true,
            hasStyles: false,
            blockedImports: [],
        };
        let reportedStyles = false;
        const observe = (text: string) => {
            metadata.hasStyles ||= styleContent.test(text ?? "");
            if (/blob:/i.test(text ?? "")) metadata.reusable = false;
            if (metadata.hasStyles && !reportedStyles) {
                reportedStyles = true;
                queueMicrotask(() => {
                    if (!destroyed && run === parseRun) renderHasStyles = true;
                });
            }
        };
        observe(data);
        let preparedText: string | undefined;
        let preparedDigest = "";
        // The server transform's context, captured once for every stage and retry of this render (null
        // when the server path does not apply).
        const transform =
            retryTransform !== undefined
                ? retryTransform
                : captureTransform(chatID, {
                      chatRef,
                      message:
                          messageId && absoluteChatIndex !== undefined
                              ? { messageId, chatIndex: absoluteChatIndex }
                              : undefined,
                  });
        if (tries === undefined && pendingTransformOutcome) {
            if (transform && pendingTransformOutcome.run === run - 1) {
                transform.provisionalOutcome = pendingTransformOutcome.outcome;
            }
            pendingTransformOutcome = undefined;
        }
        // A retry starts before any translation probes again; only its final display may opt in.
        if (transform) transform.onProvisional = undefined;
        const reportMixed = () => {
            if (
                destroyed ||
                run !== parseRun ||
                !display.finished ||
                display.replaced ||
                display.reported ||
                transform?.pendingProvisional
            )
                return;
            if (transform && (display.mixed || transform.mixedDisplay)) {
                display.reported = true;
                onMixedRender?.(transform);
            }
        };
        let provisionalCandidate: { key: string; body: FinishedBody; metadata: MarkdownRenderMetadata } | undefined;
        const enableProvisional = () => {
            if (!transform) return;
            transform.onProvisional = ({ replaced, mixed, outcome }) => {
                if (destroyed || run !== parseRun || display.replaced) {
                    provisionalCandidate = undefined;
                    return;
                }
                display.mixed ||= mixed;
                if (provisionalCandidate) {
                    if (
                        replaced ||
                        display.mixed ||
                        transform.mixedDisplay ||
                        !canReuse ||
                        !metadata.reusable ||
                        transform.noCache ||
                        !current()
                    ) {
                        provisionalCandidate = undefined;
                    } else if (!transform.pendingProvisional) {
                        const candidate = provisionalCandidate;
                        provisionalCandidate = undefined;
                        rememberFinished(candidate.key, candidate.body, candidate.metadata);
                    }
                }
                if (replaced) {
                    display.replaced = true;
                    pendingTransformOutcome = outcome ? { run, outcome } : undefined;
                    confirmedRevision += 1;
                } else {
                    reportMixed();
                }
            };
        };
        const current = () =>
            untrack(() => {
                if (metadata.hasStyles) currentCssImportHosts();
                return (
                    !destroyed &&
                    run === parseRun &&
                    !signal?.aborted &&
                    ready === displayCbsReady &&
                    (!canReuse || (!streaming && !held)) &&
                    optionsKey === renderOptions() &&
                    (!metadata.hasStyles || capturedPolicy === cssImportTrust.cssImportPolicyVersion)
                );
            });
        const reuse = async (
            stage: string,
            translation: string | undefined,
            work: () => Promise<{ source: string; body?: FinishedBody }>,
        ): Promise<string> => {
            if (translation !== undefined) observe(translation);
            // The legacy translation path first needs this digest at the final body lookup.
            if (preparedText !== undefined) {
                preparedDigest = digestText(preparedText);
                preparedText = undefined;
            }
            const base = JSON.stringify([
                1,
                stage,
                displayMode,
                preparedDigest,
                translation === undefined ? null : digestText(translation),
                optionsKey,
            ]);
            const key = (policy: number | string) => `${base}:${policy}`;
            if (canReuse && metadata.reusable && !transform?.noCache && current()) {
                // A style-free certificate is independent of policy. Styled hits synchronize settings first.
                for (const policy of ["plain", capturedPolicy]) {
                    const cached = finishedRows.get(key(policy));
                    if (!cached || (policy === "plain" && metadata.hasStyles)) continue;
                    if (cached.hasStyles) {
                        metadata.hasStyles = true;
                        if (!current()) break;
                    }
                    finishedRows.delete(key(policy));
                    finishedRows.set(key(policy), cached);
                    metadata.blockedImports.push(...cached.blockedImports);
                    for (const { host, url } of cached.blockedImports) recordBlockedCssImport(host, url);
                    if (stage !== "pretranslate")
                        finishedShown = {
                            run,
                            source: cached.html,
                            body: cached,
                            options: optionsKey,
                            policy: capturedPolicy,
                            hasStyles: metadata.hasStyles,
                        };
                    return cached.html;
                }
            }
            const result = await work();
            const publish = (body: FinishedBody) => {
                observe(body.html);
                if (/blob:/i.test(JSON.stringify(body.styles))) metadata.reusable = false;
                if (current() && canReuse && metadata.reusable && !transform?.noCache) {
                    if (stage !== "pretranslate")
                        finishedShown = {
                            run,
                            source: result.source,
                            body,
                            options: optionsKey,
                            policy: capturedPolicy,
                            hasStyles: metadata.hasStyles,
                        };
                    if (!transform?.mixedDisplay && !display.mixed && !display.replaced) {
                        const entryKey = key(metadata.hasStyles ? capturedPolicy : "plain");
                        if (transform?.pendingProvisional) {
                            // Display immediately; only cache admission waits for a clean confirmation.
                            provisionalCandidate = {
                                key: entryKey,
                                body,
                                metadata: {
                                    ...metadata,
                                    blockedImports: metadata.blockedImports.map((item) => ({ ...item })),
                                },
                            };
                        } else rememberFinished(entryKey, body, metadata);
                    }
                }
            };
            if (result.body) publish(result.body);
            else if (canReuse && metadata.reusable && !transform?.noCache && current())
                // Sanitize once in the template, preserving live style CBS's synchronous dependencies.
                finishedCandidate = { run, source: result.source, metadata, publish };
            return result.source;
        };
        const preservePendingContent = lastRenderedRevision !== null && requestedRevision !== lastRenderedRevision;
        let lastParsedQueue = "";
        let mode = "notrim" as const;
        const parse = async (
            text: string,
            parseMode: "notrim" | "pretranslate" = mode,
            purpose: "body" | "translation" = "body",
            translation?: string,
        ) => {
            observe(text);
            signal?.throwIfAborted();
            // Locked streaming bypasses display scripts canonically. Unlocked scripted renders
            // cannot be split, since their rules may rewrite earlier blocks.
            if (streaming && parseMode === "notrim" && !shownStored && !pairing && (!transform || transform.locked)) {
                const context = streamContext;
                const html = await streamCache.render(
                    text,
                    context,
                    async (part) => {
                        const marked = await ParseMarkdown(
                            part,
                            charArg,
                            "notrim",
                            localIndex(),
                            getCbsCondition(),
                            transform,
                            signal,
                            { rejectFailedAssetReads: true, metadata },
                        );
                        signal?.throwIfAborted();
                        const body = shownBody(marked, metadata);
                        observe(body.html);
                        return body.html;
                    },
                    signal,
                );
                if (html !== null) {
                    observe(html);
                    if (!destroyed && run === parseRun)
                        streamBody = { source: html, context, body: { html, styles: NO_STYLES } };
                    return html;
                }
            } else streamCache.reset();
            streamBody = undefined;
            const index = localIndex();
            const result = await ParseMarkdown(text, charArg, parseMode, index, getCbsCondition(), transform, signal, {
                rejectFailedAssetReads: true,
                metadata,
                prepared: async (prepared, format) => {
                    observe(prepared.text);
                    if (!canReuse) return format();
                    preparedText = prepared.text;
                    // Legacy translators consume the untrimmed Markdown output.
                    if (purpose === "translation" && parseMode === "notrim") return format();
                    const stage = parseMode === "pretranslate" ? "pretranslate" : "body:notrim";
                    return reuse(stage, translation, async () => {
                        const source = await format();
                        return {
                            source,
                            body: parseMode === "pretranslate" ? { html: source, styles: NO_STYLES } : undefined,
                        };
                    });
                },
            });
            signal?.throwIfAborted();
            return result;
        };
        const translate = async (text: string, cacheOnly: boolean) => {
            signal?.throwIfAborted();
            let prefetched: { key: string; value: string } | undefined;
            if (cacheOnly && !retranslate && lastCacheProbe?.hit !== undefined && lastCacheProbe.key !== undefined) {
                prefetched = { key: lastCacheProbe.key, value: lastCacheProbe.hit };
                lastCacheProbe.hit = undefined;
            }
            translatingRun = run;
            translating = true;
            try {
                const result = await translateHTML(
                    text,
                    false,
                    charArg,
                    localIndex,
                    retranslate && (shownTranslation.entry ?? true),
                    transform,
                    signal,
                    cacheOnly,
                    prefetched,
                    !translationPressed,
                    (entry) => (shownTranslation.entry = entry),
                );
                signal?.throwIfAborted();
                translationPressed = false;
                observe(result);
                return result;
            } finally {
                if (translatingRun === run) {
                    translatingRun = undefined;
                    translating = false;
                }
            }
        };
        try {
            signal?.throwIfAborted();
            if (stored) {
                // The normal display path; a stored translation takes the `edittrans` scripts first.
                let text = shownStored ? applyEdittransToStoredTranslation(data, charArg, chatID, transform) : data;
                if (shownStored && pairing) {
                    // The display scripts see the pairs' wrappers between the lines.
                    text = bilingualInterleave(pairing.source, text, pairing.options);
                }
                enableProvisional();
                const marked = await parse(text);
                lastParsedQueue = marked;
                return marked;
            }
            if (streaming) {
                lastAutoTranslate = null;
                enableProvisional();
                const marked = await parse(data);
                lastParsedQueue = marked;
                return marked;
            }
            // Read before any await, so a change of the chat's flag renders again (and restarts the row).
            const auto = autoTranslate;
            const messageKey = messageId ?? chatID;
            const restartAuto =
                !isEqual(lastCharArg, charArg) || messageKey !== lastMessageKey || auto !== lastAutoTranslate;
            if (restartAuto) userOwnsTranslation = explicitTranslation;
            else if (lastAutoDecision !== undefined && translated !== lastAutoDecision) userOwnsTranslation = true;
            if (retranslate) userOwnsTranslation = true;

            const cachedOnly =
                auto &&
                settings.memoryTranslateMedia.autoTranslateCachedOnly &&
                settings.memoryTranslateMedia.translatorType === "llm";
            const cacheOnly = cachedOnly && !userOwnsTranslation;
            if (retranslate || (lastProbeRevision !== null && requestedRevision !== lastProbeRevision)) {
                if (lastCacheProbe) lastCacheProbe.hit = undefined;
            }
            // Read synchronously so configuration changes invalidate this render, including after a miss.
            const cachePrefix = cacheOnly ? llmTranslationCacheKey("") : undefined;
            const policyChanged = lastCacheProbe !== undefined && policyVersion !== lastCacheProbe.policyVersion;
            const translateBeforeFormatting =
                settings.memoryTranslateMedia.translatorType === "llm" &&
                settings.memoryTranslateMedia.translateBeforeHTMLFormatting;
            const legacyTranslation = settings.memoryTranslateMedia.legacyTranslation;
            const translationMode = translateBeforeFormatting ? "raw" : legacyTranslation ? mode : "pretranslate";
            let translationSource: string | undefined;
            if (
                restartAuto ||
                (cacheOnly &&
                    // A miss uses cheap triggers; a translated row already needs the effective source.
                    (translated ||
                        !lastCacheProbe ||
                        data !== lastCacheProbe.data ||
                        cachePrefix !== lastCacheProbe.prefix ||
                        translationMode !== lastCacheProbe.mode ||
                        policyChanged))
            ) {
                lastParsedQueue = "";
                let translateText = translated;
                let probeKey: string | undefined;
                let probeHit: string | undefined;
                const rememberProbe = () => {
                    if (signal?.aborted || destroyed || run !== parseRun) return;
                    lastCharArg = charArg;
                    lastMessageKey = messageKey;
                    lastAutoTranslate = auto;
                    lastAutoDecision = userOwnsTranslation ? undefined : translateText;
                    lastProbeRevision = requestedRevision;
                    lastCacheProbe = cacheOnly
                        ? {
                              key: probeKey,
                              hit: probeHit,
                              data,
                              prefix: cachePrefix,
                              mode: translationMode,
                              policyVersion,
                          }
                        : undefined;
                };
                try {
                    signal?.throwIfAborted();
                    if (!userOwnsTranslation) {
                        translateText = false;
                        if (auto) {
                            if (cachedOnly) {
                                translationSource = translateBeforeFormatting
                                    ? data
                                    : await parse(data, legacyTranslation ? mode : "pretranslate", "translation");
                                probeKey = llmTranslationCacheKey(translationSource);
                                if (restartAuto || policyChanged || probeKey !== lastCacheProbe?.key) {
                                    const cache = await getLLMCache(translationSource);
                                    signal?.throwIfAborted();
                                    translateText = cache !== null;
                                    probeHit = cache ?? undefined;
                                } else {
                                    translateText = lastAutoDecision ?? false;
                                    probeHit = lastCacheProbe?.hit;
                                }
                            } else {
                                translateText = true;
                            }
                        }
                    }
                } catch (error) {
                    if (signal?.aborted) throw error;
                    console.error(error);
                    // An unsuccessful check cannot carry an earlier hit's permission forward.
                    translateText = false;
                    probeKey = undefined;
                    probeHit = undefined;
                }

                // State change of `translated` triggers markParsing again,
                // causing redundant translation attempts. The body stays as it is until then.
                if (translated !== translateText) {
                    let resolveUpdate: () => void;
                    const translationUpdate = new Promise<void>((resolve) => {
                        resolveUpdate = resolve;
                    });
                    const finishUpdate = () => {
                        clearTimeout(timer);
                        signal?.removeEventListener("abort", finishUpdate);
                        if (pendingAutoTranslate === translationUpdate) pendingAutoTranslate = undefined;
                        resolveUpdate();
                    };
                    const timer = setTimeout(() => {
                        if (!signal?.aborted && !destroyed && run === parseRun) {
                            rememberProbe();
                            translated = translateText;
                        }
                        finishUpdate();
                    }, 10);
                    signal?.addEventListener("abort", finishUpdate, { once: true });
                    pendingAutoTranslate = translationUpdate;
                    return (lastParsedQueue = lastParsed);
                }
                rememberProbe();
            }
            if (retranslate || translated) {
                if (settings.ui.showTranslationLoading && !preservePendingContent && run === parseRun) {
                    lastParsed = LOADING_HTML;
                }

                let transResult;

                if (translateBeforeFormatting) {
                    await sleepAbortable(100, signal);
                    const translatedText = await translate(data, cacheOnly);
                    const marked = await parse(translatedText, mode, "body", translatedText);
                    lastParsedQueue = marked;
                    lastCharArg = charArg;
                    transResult = marked;
                } else if (!legacyTranslation) {
                    const marked = translationSource ?? (await parse(data, "pretranslate", "translation"));
                    const translatedText = await translate(marked, cacheOnly);
                    signal?.throwIfAborted();
                    observe(translatedText);
                    const translated = canReuse
                        ? await reuse("body:posttranslation", translatedText, async () => {
                              const source = await postTranslationParse(translatedText, signal, metadata);
                              return { source };
                          })
                        : await postTranslationParse(translatedText, signal, metadata);
                    signal?.throwIfAborted();
                    lastParsedQueue = translated;
                    lastCharArg = charArg;
                    transResult = translated;
                } else {
                    const marked = translationSource ?? (await parse(data, mode, "translation"));
                    const translatedText = await translate(marked, cacheOnly);
                    observe(translatedText);
                    const translated = canReuse
                        ? await reuse("body:legacy", translatedText, async () => ({
                              source: translatedText,
                          }))
                        : translatedText;
                    lastParsedQueue = translated;
                    lastCharArg = charArg;
                    transResult = translated;
                }

                setTimeout(() => {
                    if (!signal?.aborted) retranslate = false;
                }, 10);

                return transResult;
            } else {
                enableProvisional();
                const marked = await parse(data);
                lastParsedQueue = marked;
                lastCharArg = charArg;
                return marked;
            }
        } catch (error) {
            if (signal?.aborted) return lastParsedQueue;
            if (isTransient(error) && (tries ?? 0) < 2) {
                try {
                    await sleepAbortable(tries ? 1000 : 250, signal);
                    signal?.throwIfAborted();
                    const retried = await markParsing(
                        data,
                        charArg,
                        requestedRevision,
                        run,
                        policyVersion,
                        (tries ?? 0) + 1,
                        transform,
                        { stored, shownStored, pairing, metadata },
                        display,
                        signal,
                    );
                    lastParsedQueue = retried;
                    return retried;
                } catch (retryError) {
                    if (signal?.aborted) return lastParsedQueue;
                    error = retryError;
                }
            }
            const wrapped = new Error(`Error while parsing chat message: ${error?.message ?? error}`);
            if (error instanceof Error) {
                wrapped.stack = error.stack;
            }
            lastParsedQueue = data;
            alertError(wrapped);
            return data;
        } finally {
            // Keep the final source for the next pending render's prepared body.
            if (!destroyed && run === parseRun) {
                // Union includes sheets a translation left out, so grants restart from the original source.
                queueMicrotask(() => {
                    if (destroyed || run !== parseRun) return;
                    renderHasStyles = metadata.hasStyles;
                    if (tries === undefined) settledRun = run;
                });
                lastParsed = lastParsedQueue;
                lastRenderedRevision = requestedRevision;
                // Retries share the capture; only their outer call reports the completed render.
                if (tries === undefined) {
                    display.finished = true;
                    reportMixed();
                }
            }
        }
    };

    // Media errors do not bubble; one capture listener covers all sanitized parser HTML in this row.
    $effect(() => {
        const root = bodyRoot;
        if (!root) return;
        const recover = (event: Event) => {
            void recoverDirectAssetElement(event.target);
        };
        root.addEventListener("error", recover, true);
        return () => root.removeEventListener("error", recover, true);
    });

    const checkImg = () => {
        if (!settings.memoryTranslateMedia.newImageHandlingBeta || !bodyRoot) {
            return;
        }
        const imgs = bodyRoot.querySelectorAll(
            'img:not([src^="data:"]):not([src^="http:"]):not([src^="https:"]):not([src^="blob:"]):not([src^="file:"]):not([src^="/api/asset/"]):not([src^="/sw/img/"]):not([noimage])',
        ) as NodeListOf<HTMLImageElement>;

        if (imgs.length > 0) {
            const styl = effectiveCharacter(chatRef ?? undefined)?.prebuiltAssetStyle ?? "";
            const { list: normalizedAssets, exact: exactAssets, results } = imageAssets;

            imgs.forEach(async (img) => {
                const name = img.getAttribute("src")?.toLocaleLowerCase() || "";

                if (name.length > 200 || name.includes(":")) {
                    img.setAttribute("noimage", "true");
                    return;
                }

                const foundAsset = exactAssets.get(name);
                if (foundAsset) {
                    const got = await getFileSrc(foundAsset);
                    if (destroyed) return;
                    const name2 = img.getAttribute("src")?.toLocaleLowerCase() || "";
                    if (name === name2) {
                        img.classList.add("root-loaded-image");
                        img.classList.add("root-loaded-image-" + styl);
                        img.src = got;
                    }
                    return;
                }

                if (name.length < 3) {
                    img.setAttribute("noimage", "true");
                    return;
                }
                let currentFound = results.get(name);
                if (currentFound === undefined) {
                    currentFound = findAssetPrefix(name, normalizedAssets);
                    if (results.size >= 10000) results.clear();
                    results.set(name, currentFound);
                }
                if (currentFound) {
                    const got = await getFileSrc(currentFound);
                    if (destroyed) return;
                    const name2 = img.getAttribute("src")?.toLocaleLowerCase() || "";
                    if (name === name2) {
                        img.setAttribute("src", got);
                        if (img.classList.length === 0) {
                            img.classList.add("root-loaded-image");
                            img.classList.add("root-loaded-image-" + styl);
                        }
                        img.removeAttribute("noimage");
                    }
                } else {
                    img.setAttribute("noimage", "true");
                }
            });
        }
    };

    // Under a chat screen, shareable `<style>`s use its registry: the body keeps inert
    // comment placeholders, and `ChatRowStyles` holds their CSS and attributes. Elsewhere they stay inline.
    const chatStyles = getChatStyleRegistry();
    const NO_STYLES: readonly ChatStyle[] = [];
    const styleTag = /<(?:risu-)?style/i;

    function shownBody(
        source: string,
        metadata?: MarkdownRenderMetadata,
    ): { html: string; styles: readonly ChatStyle[] } {
        if (!chatStyles || !source || !styleTag.test(source)) {
            return {
                html: pruneEmptyBilingualPairs(metadata ? trimMarkdown(source, metadata) : trimMarkdown(source)),
                styles: NO_STYLES,
            };
        }
        // Pruned before the styles are taken out: a pair side holding only a style is kept, as before.
        return metadata
            ? trimMarkdownSharingStyles(source, pruneEmptyBilingualPairsIn, metadata)
            : trimMarkdownSharingStyles(source, pruneEmptyBilingualPairsIn);
    }

    let shownMemo:
        | {
              source: string;
              hideImages: boolean;
              policyVersion: number;
              body: ReturnType<typeof shownBody>;
          }
        | undefined;

    function prepareShownBody(source: string, pending = false) {
        if (streaming && streamBody?.source === source && streamBody.context === streamContext) return streamBody.body;
        const hideImages = settings.ui.hideAllImages;
        const policyVersion = policyRelevant || styleContent.test(source) ? cssImportTrust.cssImportPolicyVersion : -1;
        if (finishedShown?.source === source) {
            const saved = finishedShown;
            if (
                (pending || saved.run === parseRun) &&
                saved.options === renderOptions() &&
                (!saved.hasStyles || saved.policy === policyVersion)
            )
                return saved.body;
            // Rehydrate only to re-sanitize a pending shared body when policy or image settings change.
            if (source === saved.body.html && saved.body.styles.length) {
                const template = document.createElement("template");
                template.innerHTML = source;
                let slot = 0;
                for (const style of template.content.querySelectorAll("style")) {
                    if (style.textContent === "/**/" && slot < saved.body.styles.length)
                        style.textContent = saved.body.styles[slot++].css;
                }
                source = template.innerHTML;
            }
        }
        if (
            pending &&
            shownMemo?.source === source &&
            shownMemo.hideImages === hideImages &&
            shownMemo.policyVersion === policyVersion
        ) {
            return shownMemo.body;
        }
        const candidate =
            !pending && finishedCandidate?.run === parseRun && finishedCandidate.source === source
                ? finishedCandidate
                : undefined;
        const body = shownBody(source, candidate?.metadata);
        if (candidate) {
            candidate.publish(body);
            finishedCandidate = undefined;
        }
        shownMemo = { source, hideImages, policyVersion, body };
        return body;
    }

    /** The current render promise, or the held body itself. */
    let markParsingResult = $derived.by((): Promise<string> | string => {
        // Translation can await before ParseMarkdown reads the parser's asset inputs.
        moduleAssets;
        confirmedRevision;
        rawStreamingRevision;
        // A cached translation can hold a sheet without its imports: a policy change restarts parsing from msgDisplay.
        const policyVersion = policyRelevant ? cssImportTrust.cssImportPolicyVersion : -1;
        displayCbsReady;
        parseController?.abort();
        if (held) {
            parseController = undefined;
            // The aborted run must not write its partial result as the held body.
            ++parseRun;
            if (!lastParsed) lastParsed = LOADING_HTML;
            return lastParsed;
        }
        parseController = new AbortController();
        return markParsing(
            msgDisplay,
            character,
            renderRevision,
            ++parseRun,
            policyVersion,
            undefined,
            undefined,
            undefined,
            undefined,
            parseController.signal,
        );
    });

    // Keep the existing DOM while awaiting new text. Refresh it once per settled run, even when
    // the markup is identical, so checkImg sees the original image names after an asset edit.
    const shown = $derived.by(() => {
        const pending = typeof markParsingResult !== "string" && settledRun !== parseRun;
        return prepareShownBody(lastParsed, pending);
    });

    /**
     * Wait for a settled DOM render, including auto-translation and replacement parses (the ordered reveal and
     * screenshot capture rely on it). The auto-translate path's first result, the body as it was, is not settled:
     * the wait covers its delayed `translated` update and the real parse after it. Raw streaming settles at once.
     */
    export async function whenRendered() {
        while (!shouldRenderRawStreaming) {
            const pending = markParsingResult;
            await pending;
            await pendingAutoTranslate;
            await tick();
            if (shouldRenderRawStreaming) return;
            if (pending === markParsingResult && !pendingAutoTranslate) return;
        }
    }

    /** What the body shows now, for the instance that replaces it (`previousBody`): raw text as it looks. */
    export function currentBody() {
        return wasRawStreaming
            ? `<span style="white-space: pre-wrap">${escapeHtml(rawStreamingText)}</span>`
            : lastParsed;
    }

    /** The answers that the shown body follows. A row without closed media reads none. */
    const gate = () => (holdsClosedMedia(shown.html) ? mediaGate((chatRef ?? currentChatRef())?.chaId) : undefined);
    /**
     * What the body goes in anew for. Closed media go in closed with every answer, and with every other text too: an
     * opened frame is not the node Svelte put in, so an update in place would leave it behind.
     */
    function insertion() {
        const answers = gate();
        return answers ? `${settledRun} ${answers.key} ${shown.html}` : settledRun;
    }

    $effect(() => {
        if (shouldRenderRawStreaming) {
            return;
        }
        markParsingResult;
        settledRun;
        checkImg();
        const answers = gate();
        if (!answers) return;
        const root = mediaRoot ?? bodyRoot;
        if (root) return openMedia(root, answers);
    });
</script>

{#if shouldRenderRawStreaming}
    <span class="whitespace-pre-wrap">{rawStreamingText}</span>
{:else if storedPath && storedPending && settings.ui.showTranslationLoading}
    {@html LOADING_HTML}
{:else}
    {#if chatStyles}<ChatRowStyles
            styles={shown.styles}
            messageIndex={idx}
            {chatRef}
        />{/if}{#key insertion()}{@html shown.html}{/key}
{/if}
