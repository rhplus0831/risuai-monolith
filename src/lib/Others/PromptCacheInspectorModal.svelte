<script lang="ts">
    import {
        AlertTriangleIcon,
        ArrowRightIcon,
        BarChart3Icon,
        CheckCircle2Icon,
        ClockIcon,
        GitCompareIcon,
        LayersIcon,
        RefreshCwIcon,
        SparklesIcon,
        Trash2Icon,
        XIcon,
    } from "@lucide/svelte";
    import { onDestroy, tick, untrack } from "svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import {
        clearChatPromptSnapshots,
        listChatPromptSnapshots,
        readPromptSnapshot,
    } from "src/ts/network/promptSnapshots";
    import {
        closePromptInspector,
        type PromptInspectorRequest,
        type PromptInspectorTab,
    } from "src/ts/promptInspector.svelte";
    import { countTokensBatchInScope, jobTokenScope } from "src/ts/tokenizer";
    import { formatUsd } from "../../../shared/llm/pricing.ts";
    import { cacheHitRate, reportsCacheRead } from "../../../shared/llm/usage.ts";
    import {
        analyzePromptCacheDiff,
        chunkTokenTexts,
        computeCacheTokenBreakdown,
        extractBaselinePrefixSplit,
        type AlignedSegmentRow,
        type CacheBreakDiagnosis,
        type CacheTokenBreakdown,
        type PromptCacheDiffResult,
        type SegmentCacheStatus,
        type TokenizedPrefixSplit,
    } from "../../../shared/promptCacheDiff.ts";
    import type {
        ChatPromptSnapshotsResponse,
        PromptSnapshotCachePlacement,
        PromptSnapshotRecord,
        PromptSnapshotSummary,
    } from "../../../shared/promptSnapshots.ts";
    import { selectTokenizer, type TabTokenScope } from "../../../shared/tokenizerChoice.ts";
    import DynamicSectionDetails from "./DynamicSectionDetails.svelte";
    import { dynamicSectionRows } from "./dynamicSectionRows";

    /**
     * Unified Prompt & Cache Inspector modal:
     * - Tab 1 (`overview`): per-chat cumulative cost, cache savings, average cache hit rate,
     *   interactive turn-by-turn cache timeline chart, and reply breakdown table.
     * - Tab 2 (`diff`): prefix-first prompt diff comparing any two replies' redacted wire payloads,
     *   root-cause diagnosis banner, segment minimap, and unified/split intraline diff viewer.
     */

    interface Props {
        request: PromptInspectorRequest;
        onClose?: () => void;
    }

    let { request, onClose = closePromptInspector }: Props = $props();

    let diffModulePromise: Promise<typeof import("diff")> | null = null;
    function loadDiffModule() {
        return (diffModulePromise ??= import("diff"));
    }

    let tab = $state<PromptInspectorTab>(untrack(() => request.tab));
    let loadingList = $state(true);
    let listError = $state<string | null>(null);
    let chatData = $state<ChatPromptSnapshotsResponse | null>(null);

    let targetId = $state<string | null>(null);
    let baselineId = $state<string | null>(null);
    let targetUnmatched = $state(false);
    const isTargetedRequest = $derived(Boolean(request.targetRequestId || request.targetMessageId));

    let loadingRecords = $state(false);
    let recordError = $state<string | null>(null);
    let targetRecord = $state<PromptSnapshotRecord | null>(null);
    let baselineRecord = $state<PromptSnapshotRecord | null>(null);

    const recordCache = new Map<string, PromptSnapshotRecord | null>();

    let filterMode = $state<"first_break" | "changed" | "all">("changed");
    let viewStyle = $state<"unified" | "split">("unified");
    let contentMode = $state<"blocks" | "raw">("blocks");
    let selectedRowIndex = $state<number | null>(null);

    type LineDiffChunk = { value: string; added?: boolean; removed?: boolean };
    let diffApi = $state<typeof import("diff") | null>(null);
    let tokenizedSplit = $state<(TokenizedPrefixSplit & { key: string }) | null>(null);
    let countingTokens = $state(false);

    const items = $derived(chatData?.items ?? []);
    const maxTurnTokens = $derived(Math.max(1, ...items.map((it) => it.usage?.totalTokens ?? 0)));
    const totals = $derived(chatData?.totals ?? null);

    const targetSummary = $derived(items.find((item) => item.id === targetId) ?? null);
    const baselineSummary = $derived(items.find((item) => item.id === baselineId) ?? null);

    const diffResult = $derived<PromptCacheDiffResult | null>(
        targetSummary
            ? analyzePromptCacheDiff(
                  baselineSummary
                      ? {
                            wireBody: baselineRecord?.wireBody ?? null,
                            provider: baselineRecord?.provider ?? baselineSummary.provider,
                            modelId: baselineRecord?.modelId ?? baselineSummary.modelId,
                            endpoint: baselineRecord?.endpoint ?? baselineSummary.endpoint,
                            createdAt: baselineRecord?.createdAt ?? baselineSummary.createdAt,
                            usage: baselineSummary.usage,
                            cost: baselineSummary.cost,
                        }
                      : null,
                  {
                      wireBody: targetRecord?.wireBody ?? null,
                      provider: targetRecord?.provider ?? targetSummary.provider,
                      modelId: targetRecord?.modelId ?? targetSummary.modelId,
                      endpoint: targetRecord?.endpoint ?? targetSummary.endpoint,
                      createdAt: targetRecord?.createdAt ?? targetSummary.createdAt,
                      usage: targetSummary.usage,
                      cost: targetSummary.cost,
                  },
              )
            : null,
    );

    const baselinePrefixSplit = $derived(diffResult ? extractBaselinePrefixSplit(diffResult) : null);
    const diffSplitKey = $derived(
        diffResult
            ? `${baselineRecord?.id ?? ""}:${targetRecord?.id ?? ""}:${diffResult.diagnosis.firstBreakRowIndex ?? "none"}:${diffResult.diagnosis.matchedPrefixChars}:${diffResult.diagnosis.baselineTotalChars}`
            : "",
    );
    const activeTokenizedSplit = $derived(
        tokenizedSplit && tokenizedSplit.key === diffSplitKey ? tokenizedSplit : null,
    );
    const tokenBreakdown = $derived<CacheTokenBreakdown | null>(
        diffResult
            ? computeCacheTokenBreakdown({
                  diagnosis: diffResult.diagnosis,
                  hasBaseline: baselinePrefixSplit?.hasBaseline ?? false,
                  baselineUsage: baselineSummary?.usage ?? null,
                  targetUsage: targetSummary?.usage ?? null,
                  baselineTruncated: baselineRecord?.truncated ?? false,
                  tokenizedSplit: activeTokenizedSplit,
              })
            : null,
    );

    const visibleRows = $derived.by(() => {
        if (!diffResult) return [] as { row: AlignedSegmentRow; index: number }[];
        const indexed = diffResult.rows.map((row, index) => ({ row, index }));
        if (filterMode === "all") return indexed;
        if (filterMode === "first_break") {
            const idx = diffResult.diagnosis.firstBreakRowIndex;
            if (idx !== null) return indexed.filter((entry) => entry.index === idx);
            return indexed.filter((entry) => entry.row.status !== "matched");
        }
        return indexed.filter((entry) => entry.row.status !== "matched");
    });

    function fmtNum(n: number | undefined | null): string {
        if (n === undefined || n === null || !Number.isFinite(n)) return "—";
        return Math.round(n).toLocaleString();
    }

    function fmtPct(rate: number | null | undefined): string {
        if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
        return `${Math.round(rate * 100)}%`;
    }

    function fmtDuration(ms: number | null): string {
        if (ms === null || !Number.isFinite(ms)) return "—";
        const secs = Math.round(ms / 1000);
        if (secs < 60) return `${secs}s`;
        const mins = Math.floor(secs / 60);
        const remSecs = secs % 60;
        if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
        const hrs = Math.floor(mins / 60);
        return `${hrs}h ${mins % 60}m`;
    }

    function itemLabel(item: PromptSnapshotSummary, index: number): string {
        const turnNum = item.messageIndex !== null ? `#${item.messageIndex + 1}` : `R${index + 1}`;
        const rate = cacheHitRate(item.usage);
        const ratePart = rate !== null ? ` · ${Math.round(rate * 100)}%` : "";
        const costPart = item.cost ? ` · ${formatUsd(item.cost.totalUsd)}` : "";
        const preview = item.replyPreview ? ` — ${item.replyPreview.slice(0, 36)}` : "";
        return `${turnNum}${ratePart}${costPart}${preview}`;
    }

    function pickPreviousSnapshotId(list: readonly PromptSnapshotSummary[], forId: string | null): string | null {
        if (!forId) return null;
        const idx = list.findIndex((item) => item.id === forId);
        if (idx <= 0) return null;
        // Prefer the nearest earlier item that actually has a wire body for comparison.
        for (let i = idx - 1; i >= 0; i--) {
            if (list[i].hasWireBody) return list[i].id;
        }
        return list[idx - 1]?.id ?? null;
    }

    function pickLastCacheHitId(list: readonly PromptSnapshotSummary[], forId: string | null): string | null {
        if (!forId) return null;
        const idx = list.findIndex((item) => item.id === forId);
        if (idx <= 0) return null;
        for (let i = idx - 1; i >= 0; i--) {
            if (list[i].hasWireBody && (list[i].usage?.cacheReadTokens ?? 0) > 0) {
                return list[i].id;
            }
        }
        return pickPreviousSnapshotId(list, forId);
    }

    function applyInitialSelection(list: readonly PromptSnapshotSummary[]) {
        if (list.length === 0) {
            targetId = null;
            baselineId = null;
            targetUnmatched = Boolean(request.targetRequestId || request.targetMessageId);
            return;
        }
        if (request.targetRequestId) {
            const exact = list.find(
                (item) => item.requestId === request.targetRequestId || item.id === request.targetRequestId,
            );
            targetId = exact?.id ?? null;
            baselineId = pickPreviousSnapshotId(list, targetId);
            targetUnmatched = !exact;
            return;
        }
        if (request.targetMessageId) {
            const byMessage = list.filter((item) => item.messageId === request.targetMessageId);
            const unique = byMessage.length === 1 ? byMessage[0] : undefined;
            targetId = unique?.id ?? null;
            baselineId = pickPreviousSnapshotId(list, targetId);
            targetUnmatched = !unique;
            return;
        }
        const picked = list.findLast((item) => item.hasWireBody) ?? list.at(-1);
        targetId = picked?.id ?? null;
        baselineId = pickPreviousSnapshotId(list, targetId);
        targetUnmatched = false;
    }

    // The current list request. A later load aborts it, so an aborted request is a stale one.
    let listRequest: AbortController | undefined;

    async function loadList() {
        listRequest?.abort();
        const { signal } = (listRequest = new AbortController());
        loadingList = true;
        listError = null;
        try {
            const res = await listChatPromptSnapshots(request.chatRef.chaId, request.chatRef.chatId, { signal });
            if (signal.aborted) return;
            chatData = res;
            applyInitialSelection(res.items);
        } catch (error) {
            if (signal.aborted) return;
            listError = error instanceof Error ? error.message : language.promptInspector.loadFailed;
        } finally {
            if (!signal.aborted) loadingList = false;
        }
    }

    async function fetchRecord(
        id: string | null,
        summary: PromptSnapshotSummary | null,
        signal: AbortSignal,
    ): Promise<PromptSnapshotRecord | null> {
        if (!id || !summary?.hasWireBody) return null;
        if (recordCache.has(id)) return recordCache.get(id) ?? null;
        const rec = await readPromptSnapshot(id, { signal });
        if (!signal.aborted) recordCache.set(id, rec);
        return rec;
    }

    // Load chat snapshot list whenever the active request changes.
    $effect(() => {
        tab = request.tab;
        recordCache.clear();
        void loadList();
        return () => listRequest?.abort();
    });

    // Load wire records whenever diff tab is active and baseline/target ids change.
    $effect(() => {
        if (tab !== "diff") return;
        const tId = targetId;
        const bId = baselineId;
        const tSum = targetSummary;
        const bSum = baselineSummary;
        const controller = new AbortController();
        loadingRecords = true;
        recordError = null;

        Promise.all([
            fetchRecord(tId, tSum, controller.signal),
            fetchRecord(bId, bSum, controller.signal),
            diffApi ? Promise.resolve(diffApi) : loadDiffModule(),
        ])
            .then(([tRec, bRec, mod]) => {
                if (controller.signal.aborted) return;
                targetRecord = tRec;
                baselineRecord = bRec;
                diffApi = mod;
                selectedRowIndex = null;
            })
            .catch((error) => {
                if (controller.signal.aborted) return;
                recordError = error instanceof Error ? error.message : language.promptInspector.loadFailed;
            })
            .finally(() => {
                if (!controller.signal.aborted) loadingRecords = false;
            });

        return () => controller.abort();
    });

    // Tokenize the baseline's matched prefix vs invalidated tail so mixed-script prompts
    // (e.g. English system instructions + Korean chat turns) report accurate token shares.
    $effect(() => {
        if (tab !== "diff" || loadingRecords || !diffResult || !baselinePrefixSplit?.hasBaseline) {
            countingTokens = false;
            return;
        }
        const key = diffSplitKey;
        const { matchedTexts, invalidatedTexts } = baselinePrefixSplit;
        const hasMatched = matchedTexts.length > 0;
        const hasInvalidated = invalidatedTexts.length > 0;
        if (!hasMatched && !hasInvalidated) {
            tokenizedSplit = { key, matchedTokens: 0, invalidatedTokens: 0 };
            countingTokens = false;
            return;
        }

        // Skip RPC when 100% of the baseline lies on one side and single-call provider usage is already exact.
        const baseUsage = baselineSummary?.usage;
        const hasExactSingleCallBaseline = Boolean(
            baseUsage && !baselineRecord?.truncated && (baseUsage.calls ?? 1) === 1 && baseUsage.inputTokens > 0,
        );
        if (hasExactSingleCallBaseline && (!hasMatched || !hasInvalidated)) {
            countingTokens = false;
            return;
        }
        if (untrack(() => tokenizedSplit?.key) === key) {
            countingTokens = false;
            return;
        }

        let scope: TabTokenScope;
        try {
            scope = jobTokenScope();
        } catch {
            countingTokens = false;
            return;
        }

        // For remote Google Cloud counting, join each side to minimize sequential outbound HTTP calls;
        // for local tokenizers, count per segment to maximize LRU cache hits across adjacent turns.
        const choice = selectTokenizer({
            aiModel: scope.aiModel,
            customTokenizer: scope.customTokenizer,
            pluginTokenizer: scope.pluginTokenizer,
            modelTokenizer: scope.modelTokenizer,
            googleClaudeTokenizing: scope.googleClaudeTokenizing,
        });
        const matchedPieces =
            choice.kind === "googleCloud"
                ? chunkTokenTexts(hasMatched ? [matchedTexts.join("\n")] : [])
                : chunkTokenTexts(matchedTexts);
        const invalidatedPieces =
            choice.kind === "googleCloud"
                ? chunkTokenTexts(hasInvalidated ? [invalidatedTexts.join("\n")] : [])
                : chunkTokenTexts(invalidatedTexts);

        const allPieces = [...matchedPieces, ...invalidatedPieces];
        if (allPieces.length === 0) {
            tokenizedSplit = { key, matchedTokens: 0, invalidatedTokens: 0 };
            countingTokens = false;
            return;
        }

        const controller = new AbortController();
        countingTokens = true;
        countTokensBatchInScope(allPieces, scope, controller.signal)
            .then((counts) => {
                if (controller.signal.aborted) return;
                let matchedTokens = 0;
                for (let i = 0; i < matchedPieces.length; i++) matchedTokens += counts[i] ?? 0;
                let invalidatedTokens = 0;
                for (let i = matchedPieces.length; i < counts.length; i++) invalidatedTokens += counts[i] ?? 0;
                tokenizedSplit = { key, matchedTokens, invalidatedTokens };
            })
            .catch(() => {
                // Keep synchronous fallback quietly if the tokenizer refuses or is unavailable.
                if (!controller.signal.aborted && untrack(() => tokenizedSplit?.key) === key) {
                    tokenizedSplit = null;
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) countingTokens = false;
            });

        return () => controller.abort();
    });

    function openTurnDiff(item: PromptSnapshotSummary) {
        targetId = item.id;
        baselineId = pickPreviousSnapshotId(items, item.id);
        targetUnmatched = false;
        tab = "diff";
    }

    // A view or filter change in the same handler mounts the card, so look it up after the update.
    async function scrollToRow(index: number) {
        await tick();
        const el = document.querySelector(`[data-diff-row-index="${index}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function jumpToFirstBreak() {
        if (!diffResult || diffResult.diagnosis.firstBreakRowIndex === null) return;
        const idx = diffResult.diagnosis.firstBreakRowIndex;
        selectedRowIndex = idx;
        contentMode = "blocks";
        void scrollToRow(idx);
    }

    function focusRow(index: number) {
        selectedRowIndex = index;
        if (filterMode === "first_break" && diffResult?.diagnosis.firstBreakRowIndex !== index) {
            filterMode = "all";
        } else if (filterMode === "changed" && diffResult?.rows[index]?.status === "matched") {
            filterMode = "all";
        }
        void scrollToRow(index);
    }

    let destroyed = false;
    onDestroy(() => {
        destroyed = true;
    });

    async function handleClearSnapshots() {
        // The chat shown when the question is asked. By ids: reopening the inspector replaces the request.
        const { chaId, chatId } = request.chatRef;
        const shown = () => !destroyed && request.chatRef.chaId === chaId && request.chatRef.chatId === chatId;
        const ok = await alertConfirm(language.promptInspector.clearConfirm);
        if (!ok || !shown()) return;
        try {
            await clearChatPromptSnapshots(chaId, chatId);
            if (!shown()) return;
            recordCache.clear();
            targetRecord = null;
            baselineRecord = null;
            await loadList();
        } catch (error) {
            alertError(error instanceof Error ? error.message : language.promptInspector.loadFailed);
        }
    }

    function formatCacheablePct(breakdown: CacheTokenBreakdown | null): number | null {
        if (!breakdown || breakdown.cacheablePrefixShare === null) return null;
        const pct = Math.round(breakdown.cacheablePrefixShare * 100);
        if (pct >= 100 && breakdown.invalidatedTokens !== null && breakdown.invalidatedTokens > 0) {
            return 99;
        }
        return pct;
    }

    function breakOutcomeText(breakdown: CacheTokenBreakdown | null): string {
        const pi = language.promptInspector;
        if (!breakdown) return pi.cacheOutcomeNoneCacheable;
        if (
            breakdown.actualCachedTokens !== null &&
            breakdown.actualCachedTokens > 0 &&
            breakdown.actualHitRate !== null
        ) {
            return pi.cacheOutcomeCached.replace("{rate}", String(Math.round(breakdown.actualHitRate * 100)));
        }
        const cacheablePct = formatCacheablePct(breakdown);
        if (cacheablePct !== null && cacheablePct > 0) {
            if (breakdown.actualCachedTokens === 0) {
                return pi.cacheOutcomeCouldCacheMissed.replace("{rate}", String(cacheablePct));
            }
            return pi.cacheOutcomeCouldCache.replace("{rate}", String(cacheablePct));
        }
        return pi.cacheOutcomeNoneCacheable;
    }

    function diagnosisMessage(d: CacheBreakDiagnosis, breakdown: CacheTokenBreakdown | null): string {
        const pi = language.promptInspector;
        const seg = d.firstBreakLabel ?? "prompt";
        switch (d.cause) {
            case "cache_hit":
                // Only a cache read the provider reported is shown as a hit.
                return pi.causeCacheHit.replace(
                    "{rate}",
                    String(Math.round((breakdown?.actualHitRate ?? d.hitRate ?? 0) * 100)),
                );
            case "prefix_matched":
                return pi.causePrefixMatched;
            case "no_baseline":
                return pi.causeNoBaseline;
            case "missing_wire_body":
                return pi.causeMissingWireBody;
            case "model_changed":
                return `${pi.causeModelChanged} ${breakOutcomeText(breakdown)}`;
            case "tools_changed":
                return `${pi.causeToolsChanged} ${breakOutcomeText(breakdown)}`;
            case "system_changed":
                return `${pi.causeSystemChanged.replace("{segment}", seg)} ${breakOutcomeText(breakdown)}`;
            case "context_trimmed":
                return `${pi.causeContextTrimmed.replace("{count}", String(d.trimmedTurns))} ${breakOutcomeText(breakdown)}`;
            case "thought_signature_changed":
                return `${pi.causeThoughtSignatureChanged.replace("{segment}", seg)} ${breakOutcomeText(breakdown)}`;
            case "dynamic_injection":
                return `${pi.causeDynamicInjection.replace("{segment}", seg)} ${breakOutcomeText(breakdown)}`;
            case "history_modified":
                return `${pi.causeHistoryModified.replace("{segment}", seg)} ${breakOutcomeText(breakdown)}`;
            case "cache_breakpoint_changed":
                return `${pi.causeCacheBreakpointChanged.replace("{segment}", seg)} ${breakOutcomeText(breakdown)}`;
            case "below_min_tokens":
                return pi.causeBelowMinTokens
                    .replace("{tokens}", fmtNum(targetSummary?.usage?.inputTokens ?? 0))
                    .replace("{min}", fmtNum(d.minCacheTokens));
            case "ttl_or_provider_miss":
                return pi.causeTtlOrProviderMiss.replace("{elapsed}", fmtDuration(d.elapsedMs));
        }
    }

    type TokenSummaryPart = {
        kind: "cached" | "cacheable" | "invalidated" | "counting";
        text: string;
    };

    function buildTokenSummaryParts(
        d: CacheBreakDiagnosis,
        breakdown: CacheTokenBreakdown | null,
        isCounting: boolean,
    ): TokenSummaryPart[] {
        if (!breakdown || d.cause === "no_baseline" || d.cause === "missing_wire_body") return [];
        if (d.cause === "below_min_tokens" && breakdown.invalidatedTokens === null) return [];
        const pi = language.promptInspector;
        const parts: TokenSummaryPart[] = [];

        if (breakdown.actualCachedTokens !== null) {
            parts.push({
                kind: "cached",
                text: pi.tokenSummaryCached.replace("{tokens}", fmtNum(breakdown.actualCachedTokens)),
            });
            if (
                breakdown.actualCachedTokens === 0 &&
                breakdown.cacheablePrefixTokens !== null &&
                breakdown.cacheablePrefixTokens > 0
            ) {
                parts.push({
                    kind: "cacheable",
                    text: pi.tokenSummaryMatchedPrefix.replace("{tokens}", fmtNum(breakdown.cacheablePrefixTokens)),
                });
            }
        } else if (breakdown.cacheablePrefixTokens !== null) {
            parts.push({
                kind: "cacheable",
                text:
                    breakdown.cacheablePrefixTokens === 0
                        ? pi.tokenSummaryCacheableZero
                        : pi.tokenSummaryCacheable.replace("{tokens}", fmtNum(breakdown.cacheablePrefixTokens)),
            });
        }

        if (breakdown.invalidatedTokens !== null) {
            parts.push({
                kind: "invalidated",
                text:
                    breakdown.invalidatedTokens === 0
                        ? pi.tokenSummaryInvalidatedZero
                        : pi.tokenSummaryInvalidated.replace("{tokens}", fmtNum(breakdown.invalidatedTokens)),
            });
        } else if (isCounting) {
            parts.push({
                kind: "counting",
                text: pi.tokenSummaryCounting,
            });
        }

        return parts;
    }

    function statusMeta(status: SegmentCacheStatus): { label: string; dot: string; badge: string } {
        const pi = language.promptInspector;
        switch (status) {
            case "matched":
                return {
                    label: pi.statusMatched,
                    dot: "bg-emerald-500",
                    badge: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
                };
            case "first_break":
                return {
                    label: pi.statusFirstBreak,
                    dot: "bg-rose-500",
                    badge: "bg-rose-500/15 text-rose-400 border-rose-500/40",
                };
            case "invalidated":
                return {
                    label: pi.statusInvalidated,
                    dot: "bg-amber-500",
                    badge: "bg-amber-500/15 text-amber-400 border-amber-500/30",
                };
            case "appended":
                return {
                    label: pi.statusAppended,
                    dot: "bg-sky-500",
                    badge: "bg-sky-500/15 text-sky-400 border-sky-500/30",
                };
            case "trimmed":
                return {
                    label: pi.statusTrimmed,
                    dot: "bg-zinc-400",
                    badge: "bg-zinc-500/15 text-zinc-400 border-zinc-500/30",
                };
        }
    }

    function computeLineDiff(left: string, right: string): LineDiffChunk[] {
        if (!diffApi) return [{ value: right }];
        // Cap very large single blocks so the browser stays snappy.
        const MAX_DIFF_CHARS = 120_000;
        const a = left.length > MAX_DIFF_CHARS ? `${left.slice(0, MAX_DIFF_CHARS)}\n…[truncated for diff]` : left;
        const b = right.length > MAX_DIFF_CHARS ? `${right.slice(0, MAX_DIFF_CHARS)}\n…[truncated for diff]` : right;
        return diffApi.diffLines(a, b) as LineDiffChunk[];
    }

    function formatRawJson(raw: string | null | undefined): string {
        if (!raw) return "";
        try {
            return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
            return raw;
        }
    }

    /**
     * The input of a usage without a cache read count that is not drawn as written to cache: only the writes
     * are known apart, so the rest is input of unknown cache state.
     */
    function unknownInputOf(usage: NonNullable<PromptSnapshotSummary["usage"]>): number {
        return Math.max(0, usage.inputTokens - (usage.cacheWriteTokens ?? 0));
    }

    function cacheToneClass(rate: number | null): string {
        if (rate === null) return "text-textcolor2";
        if (rate >= 0.7) return "text-emerald-400";
        if (rate > 0) return "text-amber-400";
        return "text-rose-400";
    }

    function preservationBadgeMeta(cp: PromptSnapshotCachePlacement | null | undefined): {
        state: "dynamic" | "none" | "unavailable";
        label: string;
        shortLabel: string;
        badge: string;
    } {
        const pi = language.promptInspector;
        if (!cp) {
            return {
                state: "unavailable",
                label: pi.diagUnavailable,
                shortLabel: pi.diagUnavailable,
                badge: "bg-zinc-500/15 text-zinc-400 border-zinc-500/30",
            };
        }
        if (cp.preservation === "dynamic") {
            return {
                state: "dynamic",
                label: pi.preservationDynamic,
                shortLabel: pi.preservationShortDynamic,
                badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",
            };
        }
        return {
            state: "none",
            label: pi.preservationNone,
            shortLabel: pi.preservationShortNone,
            badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
        };
    }

    /** One fact of a request's placement, with what it means: memory, lorebook and provider cache are different things. */
    type PlacementPart = { text: string; help?: string };

    function formatCachePlacementDetails(cp: PromptSnapshotCachePlacement | null | undefined): PlacementPart[] {
        if (!cp) return [];
        const pi = language.promptInspector;
        const parts: PlacementPart[] = [];

        if (cp.memory) {
            const placement = cp.memory.placement;
            if (placement) {
                let longTermText: string;
                switch (placement.action) {
                    case "initial":
                        longTermText = pi.longTermInitial;
                        break;
                    case "reused":
                        longTermText = placement.staged ? pi.longTermReusedStaged : pi.longTermReused;
                        break;
                    case "rebuilt":
                        longTermText = placement.reason
                            ? pi.longTermRebuiltReasons[placement.reason]
                            : pi.diagUnavailable;
                        break;
                    case "none":
                        longTermText = pi.longTermNone;
                        break;
                    case "unsplit":
                        longTermText = pi.longTermUnsplit;
                        break;
                    case "unknown":
                        longTermText = pi.diagUnavailable;
                        break;
                }
                parts.push({
                    text: longTermText.startsWith(pi.diagLongTerm)
                        ? longTermText
                        : `${pi.diagLongTerm}: ${longTermText}`,
                    help: pi.diagLongTermHelp,
                });
            }
            if (placement?.action !== "unsplit") {
                if (cp.memory.dynamicTokens !== undefined && cp.memory.dynamicTokens > 0) {
                    parts.push({ text: pi.dynamicMemoryTokens(fmtNum(cp.memory.dynamicTokens)) });
                } else if (cp.memory.dynamicTokens === undefined && placement?.midTermIncluded !== undefined) {
                    parts.push({ text: pi.dynamicMemoryUnknown });
                }
            }
        }

        if (cp.lore) {
            const loreText =
                cp.lore.mode === "split"
                    ? pi.loreCacheSplit
                    : !cp.lore.reason
                      ? pi.loreSnapshotReused
                      : pi.loreSnapshotReasons[cp.lore.reason];
            parts.push({ text: `${pi.diagLorebook}: ${loreText}`, help: pi.diagLorebookHelp });
            if (cp.lore.tail > 0) {
                parts.push({ text: pi.dynamicLoreTokens(fmtNum(cp.lore.tail)) });
            }
        } else if (cp.memory) {
            parts.push({ text: `${pi.diagLorebook}: ${pi.loreCacheOff}`, help: pi.diagLorebookHelp });
        }

        if (parts.length === 0 && cp.preservation === "none") {
            parts.push({ text: pi.preservationNoDynamicDetail });
        }

        return parts;
    }

    /** What the request did with its dynamic section, and the compaction's effect, for a one-line summary. */
    function dynamicSectionSummary(cp: PromptSnapshotCachePlacement | null | undefined): string[] {
        if (!cp?.dynamic?.section) return [];
        const title = language.dynamicSectionReport.title;
        return dynamicSectionRows(cp.dynamic)
            .filter((row) => row.key === "action" || row.key === "compaction")
            .map((row) => `${title}: ${row.value}`);
    }

    function preservationTooltip(cp: PromptSnapshotCachePlacement | null | undefined): string {
        const meta = preservationBadgeMeta(cp);
        const details = [...formatCachePlacementDetails(cp).map(({ text }) => text), ...dynamicSectionSummary(cp)];
        return details.length > 0 ? `${meta.label} · ${details.join(" · ")}` : meta.label;
    }

    function onKeyDown(e: KeyboardEvent) {
        if (e.key === "Escape") {
            e.preventDefault();
            onClose();
        }
    }
</script>

<svelte:window onkeydown={onKeyDown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4"
    data-prompt-inspector-modal
    onclick={(e) => {
        if (e.target === e.currentTarget) onClose();
    }}
>
    <div
        class="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-darkborderc bg-darkbg text-textcolor shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label={language.promptInspector.title}
    >
        <!-- Header -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-darkborderc bg-bgcolor px-4 py-3">
            <div class="flex items-center gap-2">
                <LayersIcon size={18} class="text-primary-400" />
                <h2 class="text-base font-semibold sm:text-lg">{language.promptInspector.title}</h2>
            </div>
            <div class="flex items-center gap-2">
                <button
                    type="button"
                    class="flex items-center gap-1 rounded-md border border-darkborderc px-2.5 py-1 text-xs text-textcolor2 hover:bg-darkbutton hover:text-textcolor"
                    onclick={() => {
                        recordCache.clear();
                        void loadList();
                    }}
                >
                    <RefreshCwIcon size={13} />
                    <span>{language.promptInspector.refresh}</span>
                </button>
                {#if totals && totals.turnsWithSnapshot > 0}
                    <button
                        type="button"
                        class="flex items-center gap-1 rounded-md border border-darkborderc px-2.5 py-1 text-xs text-textcolor2 hover:border-rose-500/50 hover:text-rose-400"
                        onclick={handleClearSnapshots}
                    >
                        <Trash2Icon size={13} />
                        <span>{language.promptInspector.clearSnapshots}</span>
                    </button>
                {/if}
                <button
                    type="button"
                    class="rounded-md p-1 text-textcolor2 hover:bg-darkbutton hover:text-textcolor"
                    aria-label="Close"
                    onclick={onClose}
                >
                    <XIcon size={18} />
                </button>
            </div>
        </div>

        <!-- Tabs -->
        <div class="flex gap-1 border-b border-darkborderc bg-bgcolor/60 px-4 pt-2">
            <button
                type="button"
                data-inspector-tab="overview"
                class="flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors {tab ===
                'overview'
                    ? 'border-selected text-textcolor'
                    : 'border-transparent text-textcolor2 hover:text-textcolor'}"
                onclick={() => (tab = "overview")}
            >
                <BarChart3Icon size={15} />
                <span>{language.promptInspector.tabOverview}</span>
            </button>
            <button
                type="button"
                data-inspector-tab="diff"
                class="flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors {tab ===
                'diff'
                    ? 'border-selected text-textcolor'
                    : 'border-transparent text-textcolor2 hover:text-textcolor'}"
                onclick={() => (tab = "diff")}
            >
                <GitCompareIcon size={15} />
                <span>{language.promptInspector.tabDiff}</span>
            </button>
        </div>

        <!-- Body: a flex column so the diff tab can grow into the free height. A flex child that sets
             `overflow` loses its content-based minimum height, hence `*:shrink-0`. -->
        <div class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 *:shrink-0" data-inspector-body>
            {#if loadingList}
                <div class="flex h-48 items-center justify-center text-sm text-textcolor2">
                    {language.promptInspector.loading}
                </div>
            {:else if listError}
                <div class="rounded-md border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
                    {listError}
                </div>
            {:else if items.length === 0}
                <div class="flex h-48 items-center justify-center text-sm text-textcolor2" data-inspector-empty>
                    {isTargetedRequest
                        ? language.promptInspector.targetSnapshotMissing
                        : language.promptInspector.emptyChat}
                </div>
            {:else if tab === "overview" && totals}
                <!-- TAB 1: SESSION OVERVIEW -->
                <div class="flex flex-col gap-4" data-inspector-overview>
                    <!-- KPI Cards -->
                    <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <div class="rounded-lg border border-darkborderc bg-bgcolor p-3">
                            <div class="text-xs text-textcolor2">{language.promptInspector.totalCost}</div>
                            <div class="mt-1 text-xl font-bold tabular-nums">{formatUsd(totals.totalUsd)}</div>
                            <div class="mt-1 text-xs text-textcolor2">
                                {language.promptInspector.turnsRecorded.replace("{count}", String(totals.turns))}
                            </div>
                        </div>
                        <div class="rounded-lg border border-darkborderc bg-bgcolor p-3">
                            <div class="text-xs text-textcolor2">{language.promptInspector.cacheSaved}</div>
                            <div class="mt-1 text-xl font-bold tabular-nums text-emerald-400">
                                {totals.savedUsd > 0
                                    ? `-${formatUsd(totals.savedUsd)}`
                                    : totals.turnsWithCacheReport > 0
                                      ? "$0.00"
                                      : "—"}
                            </div>
                            <div class="mt-1 text-xs text-textcolor2" data-overview-cache-read>
                                {language.promptInspector.cacheRead}: {totals.turnsWithCacheReport > 0
                                    ? fmtNum(totals.cacheReadTokens)
                                    : language.promptInspector.unknownFigure}
                                {#if totals.turnsWithCacheReport > 0 && totals.turnsWithCacheReport < totals.turns}
                                    · {language.promptInspector.usageCoverage(
                                        totals.turnsWithCacheReport,
                                        totals.turns,
                                    )}
                                {/if}
                            </div>
                        </div>
                        <div class="rounded-lg border border-darkborderc bg-bgcolor p-3">
                            <div class="text-xs text-textcolor2">{language.promptInspector.avgCacheHit}</div>
                            <div class="mt-1 text-xl font-bold tabular-nums {cacheToneClass(totals.avgCacheHitRate)}">
                                {fmtPct(totals.avgCacheHitRate)}
                            </div>
                            <div class="mt-1 text-xs text-textcolor2">
                                {language.promptInspector.snapshotsSaved.replace(
                                    "{count}",
                                    String(totals.turnsWithSnapshot),
                                )}
                            </div>
                        </div>
                        <div class="rounded-lg border border-darkborderc bg-bgcolor p-3">
                            <div class="text-xs text-textcolor2">{language.promptInspector.totalTokens}</div>
                            <div class="mt-1 text-xl font-bold tabular-nums" data-overview-total-tokens>
                                {totals.turnsWithUsage > 0
                                    ? fmtNum(totals.totalTokens)
                                    : language.promptInspector.unknownFigure}
                            </div>
                            {#if totals.turnsWithUsage > 0}
                                <div class="mt-1 flex flex-wrap gap-x-2 text-xs text-textcolor2 tabular-nums">
                                    <span>In {fmtNum(totals.inputTokens)}</span>
                                    {#if totals.reasoningTokens > 0}
                                        <span class="text-violet-400">Think {fmtNum(totals.reasoningTokens)}</span>
                                    {/if}
                                    <span>Out {fmtNum(totals.outputTokens)}</span>
                                </div>
                                {#if totals.turnsWithUsage < totals.turns}
                                    <div class="mt-0.5 text-xs text-textcolor2" data-overview-usage-coverage>
                                        {language.promptInspector.usageCoverage(totals.turnsWithUsage, totals.turns)}
                                    </div>
                                {/if}
                            {/if}
                        </div>
                    </div>

                    <!-- Interactive Turn-by-Turn Cache Bar Timeline -->
                    <div class="rounded-lg border border-darkborderc bg-bgcolor p-3">
                        <div class="mb-2 flex items-center justify-between text-xs font-medium text-textcolor2">
                            <span>{language.promptInspector.turnTimeline}</span>
                            <div class="flex items-center gap-3">
                                <span class="flex items-center gap-1"
                                    ><span class="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>{language
                                        .promptInspector.cacheRead}</span
                                >
                                <span class="flex items-center gap-1"
                                    ><span class="inline-block h-2 w-2 rounded-full bg-amber-500"></span>{language
                                        .promptInspector.uncachedInput}</span
                                >
                                <span class="flex items-center gap-1"
                                    ><span class="inline-block h-2 w-2 rounded-full bg-violet-500"></span>{language
                                        .promptInspector.thinkingTokens}</span
                                >
                            </div>
                        </div>
                        <div class="flex h-28 items-end gap-1 overflow-x-auto pb-1 pt-2">
                            {#each items as item, idx (item.id)}
                                {@const u = item.usage}
                                {@const totalT = u?.totalTokens ?? 0}
                                {@const heightPct =
                                    totalT > 0 ? Math.max(8, Math.round((totalT / maxTurnTokens) * 100)) : 8}
                                {@const cacheKnown = reportsCacheRead(u)}
                                {@const cachedPct =
                                    totalT > 0 && u && cacheKnown ? Math.round((u.cacheReadTokens / totalT) * 100) : 0}
                                {@const uncachedPct =
                                    totalT > 0 && u && cacheKnown
                                        ? Math.round((u.uncachedInputTokens / totalT) * 100)
                                        : 0}
                                {@const inputUnknownPct =
                                    totalT > 0 && u && !cacheKnown ? Math.round((unknownInputOf(u) / totalT) * 100) : 0}
                                {@const thinkPct =
                                    totalT > 0 && u ? Math.round(((u.reasoningTokens ?? 0) / totalT) * 100) : 0}
                                <button
                                    type="button"
                                    class="group flex h-full min-w-[18px] max-w-[36px] flex-1 flex-col items-center justify-end gap-1 rounded-sm px-0.5 hover:bg-darkbutton/60"
                                    title={itemLabel(item, idx)}
                                    onclick={() => openTurnDiff(item)}
                                >
                                    <div
                                        class="flex w-full flex-col-reverse overflow-hidden rounded-t-sm border border-darkborderc/60 bg-darkbutton/40"
                                        style:height="{heightPct}%"
                                    >
                                        {#if cachedPct > 0}
                                            <div class="w-full bg-emerald-500/85" style:height="{cachedPct}%"></div>
                                        {/if}
                                        {#if uncachedPct > 0}
                                            <div class="w-full bg-amber-500/80" style:height="{uncachedPct}%"></div>
                                        {/if}
                                        {#if inputUnknownPct > 0}
                                            <!-- Input whose cache reads the provider did not report. -->
                                            <div
                                                class="w-full bg-neutral-400/70"
                                                style:height="{inputUnknownPct}%"
                                                data-timeline-cache-unknown
                                            ></div>
                                        {/if}
                                        {#if thinkPct > 0}
                                            <div class="w-full bg-violet-500/80" style:height="{thinkPct}%"></div>
                                        {/if}
                                    </div>
                                    <span class="text-[10px] tabular-nums text-textcolor2 group-hover:text-textcolor">
                                        {item.messageIndex !== null ? item.messageIndex + 1 : idx + 1}
                                    </span>
                                </button>
                            {/each}
                        </div>
                    </div>

                    <!-- Turn Breakdown Table -->
                    <div class="overflow-x-auto rounded-lg border border-darkborderc bg-bgcolor">
                        <table class="w-full text-left text-xs">
                            <thead class="border-b border-darkborderc bg-darkbg/60 text-textcolor2">
                                <tr>
                                    <th class="px-3 py-2">{language.promptInspector.turnTableTurn}</th>
                                    <th class="px-3 py-2">{language.promptInspector.turnTableModel}</th>
                                    <th class="px-3 py-2 text-right">{language.promptInspector.turnTableCache}</th>
                                    <th class="px-3 py-2 text-right">{language.promptInspector.turnTableTokens}</th>
                                    <th class="px-3 py-2 text-right">{language.promptInspector.turnTableCost}</th>
                                    <th class="px-3 py-2 text-right">{language.promptInspector.turnTableAction}</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-darkborderc/60">
                                {#each [...items].reverse() as item, revIdx (item.id)}
                                    {@const rate = cacheHitRate(item.usage)}
                                    <tr class="hover:bg-darkbutton/40">
                                        <td class="px-3 py-2">
                                            <div class="flex flex-wrap items-center gap-1.5 font-medium tabular-nums">
                                                <span>
                                                    #{item.messageIndex !== null
                                                        ? item.messageIndex + 1
                                                        : items.length - revIdx}
                                                </span>
                                                {#if item.cachePlacement}
                                                    {@const badge = preservationBadgeMeta(item.cachePlacement)}
                                                    <span
                                                        class="rounded-sm border px-1.5 py-px text-[10px] font-medium leading-tight {badge.badge}"
                                                        title={preservationTooltip(item.cachePlacement)}
                                                        data-overview-preservation={badge.state}
                                                    >
                                                        {badge.shortLabel}
                                                    </span>
                                                {/if}
                                                {#if item.cachePlacement?.dynamic?.section?.action === "rebuild"}
                                                    <span
                                                        class="rounded-sm border border-darkborderc px-1.5 py-px text-[10px] font-medium leading-tight text-textcolor"
                                                        title={dynamicSectionSummary(item.cachePlacement).join(" · ")}
                                                        data-overview-compacted={item.cachePlacement.dynamic.section
                                                            .reason === "compact"
                                                            ? "manual"
                                                            : "automatic"}
                                                    >
                                                        {language.dynamicSectionReport.compactedShort}
                                                    </span>
                                                {/if}
                                            </div>
                                            {#if item.replyPreview}
                                                <div class="max-w-[240px] truncate text-[11px] text-textcolor2">
                                                    {item.replyPreview}
                                                </div>
                                            {/if}
                                        </td>
                                        <td class="px-3 py-2 text-textcolor2">{item.modelId ?? "—"}</td>
                                        <td class="px-3 py-2 text-right tabular-nums">
                                            <span class="font-semibold {cacheToneClass(rate)}">{fmtPct(rate)}</span>
                                            {#if item.usage && item.usage.cacheReadTokens > 0}
                                                <div class="text-[10px] text-textcolor2">
                                                    {fmtNum(item.usage.cacheReadTokens)}
                                                </div>
                                            {/if}
                                        </td>
                                        <td class="px-3 py-2 text-right tabular-nums text-textcolor2">
                                            {#if item.usage}
                                                <div>
                                                    In {fmtNum(item.usage.inputTokens)} · Out {fmtNum(
                                                        item.usage.outputTokens,
                                                    )}
                                                </div>
                                                {#if item.usage.reasoningTokens}
                                                    <div class="text-[10px] text-violet-400">
                                                        Think {fmtNum(item.usage.reasoningTokens)}
                                                    </div>
                                                {/if}
                                            {:else}
                                                —
                                            {/if}
                                        </td>
                                        <td class="px-3 py-2 text-right tabular-nums">
                                            <div class="font-medium">{formatUsd(item.cost?.totalUsd)}</div>
                                            {#if item.cost?.savedUsd}
                                                <div class="text-[10px] text-emerald-400">
                                                    -{formatUsd(item.cost.savedUsd)}
                                                </div>
                                            {/if}
                                        </td>
                                        <td class="px-3 py-2 text-right">
                                            <button
                                                type="button"
                                                class="rounded-md border border-darkborderc px-2 py-1 text-xs hover:bg-darkbutton {item.hasWireBody
                                                    ? 'text-textcolor'
                                                    : 'text-textcolor2 opacity-60'}"
                                                onclick={() => openTurnDiff(item)}
                                            >
                                                {item.hasWireBody
                                                    ? language.promptInspector.compare
                                                    : language.promptInspector.noSnapshot}
                                            </button>
                                        </td>
                                    </tr>
                                {/each}
                            </tbody>
                        </table>
                    </div>
                </div>
            {:else}
                <!-- TAB 2: PROMPT & CACHE DIFF INSPECTOR -->
                <div class="flex flex-col gap-3 lg:grow" data-inspector-diff>
                    <!-- Comparison Selectors -->
                    <div
                        class="grid grid-cols-1 gap-2 rounded-lg border border-darkborderc bg-bgcolor p-3 md:grid-cols-[1fr_auto_1fr]"
                    >
                        <div class="flex min-w-0 flex-col gap-1">
                            <div class="flex items-center justify-between text-xs text-textcolor2">
                                <span>{language.promptInspector.baselineLabel}</span>
                                <div class="flex gap-1.5">
                                    <button
                                        type="button"
                                        class="underline hover:text-textcolor"
                                        onclick={() => (baselineId = pickPreviousSnapshotId(items, targetId))}
                                    >
                                        {language.promptInspector.presetPrevious}
                                    </button>
                                    <button
                                        type="button"
                                        class="underline hover:text-textcolor"
                                        onclick={() => (baselineId = pickLastCacheHitId(items, targetId))}
                                    >
                                        {language.promptInspector.presetLastHit}
                                    </button>
                                </div>
                            </div>
                            <select
                                class="w-full rounded-md border border-darkborderc bg-darkbg px-2 py-1.5 text-xs text-textcolor"
                                bind:value={baselineId}
                                data-inspector-baseline-select
                            >
                                <option value={null}>{language.promptInspector.noBaselineOption}</option>
                                {#each items as item, idx (item.id)}
                                    <option value={item.id} disabled={item.id === targetId}>
                                        {itemLabel(item, idx)}{item.hasWireBody
                                            ? ""
                                            : ` (${language.promptInspector.noSnapshot})`}
                                    </option>
                                {/each}
                            </select>
                            {#if baselineSummary}
                                {@const baseMeta = preservationBadgeMeta(baselineSummary.cachePlacement)}
                                {@const baseDetails = formatCachePlacementDetails(baselineSummary.cachePlacement)}
                                <div
                                    class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-textcolor2"
                                    data-inspector-preservation="baseline"
                                    data-preservation-state={baseMeta.state}
                                >
                                    <span
                                        class="shrink-0 rounded-sm border px-1.5 py-px text-[10px] font-medium leading-tight {baseMeta.badge}"
                                    >
                                        {baseMeta.label}
                                    </span>
                                    {#each baseDetails as part, partIdx (partIdx)}
                                        <span class="min-w-0 leading-snug" title={part.help}
                                            >{partIdx > 0 ? "· " : ""}{part.text}</span
                                        >
                                    {/each}
                                </div>
                                {#if baselineSummary.cachePlacement?.dynamic}
                                    <div
                                        class="mt-1 rounded-md border border-darkborderc/60 bg-darkbutton/40 p-2"
                                        data-inspector-dynamic="baseline"
                                    >
                                        <div class="mb-1 text-[11px] font-semibold text-textcolor">
                                            {language.dynamicSectionReport.title}
                                        </div>
                                        <DynamicSectionDetails
                                            figures={baselineSummary.cachePlacement.dynamic}
                                            totals
                                        />
                                    </div>
                                {/if}
                            {/if}
                        </div>

                        <div class="hidden items-start justify-center pt-[26px] text-textcolor2 md:flex">
                            <ArrowRightIcon size={16} />
                        </div>

                        <div class="flex min-w-0 flex-col gap-1">
                            <span class="text-xs text-textcolor2">{language.promptInspector.targetLabel}</span>
                            <select
                                class="w-full rounded-md border border-darkborderc bg-darkbg px-2 py-1.5 text-xs text-textcolor"
                                bind:value={targetId}
                                onchange={() => {
                                    targetUnmatched = false;
                                    baselineId = pickPreviousSnapshotId(items, targetId);
                                }}
                                data-inspector-target-select
                            >
                                {#if targetId === null}
                                    <option value={null}>{language.promptInspector.noTargetOption}</option>
                                {/if}
                                {#each items as item, idx (item.id)}
                                    <option value={item.id}>
                                        {itemLabel(item, idx)}{item.hasWireBody
                                            ? ""
                                            : ` (${language.promptInspector.noSnapshot})`}
                                    </option>
                                {/each}
                            </select>
                            {#if targetSummary}
                                {@const targetMeta = preservationBadgeMeta(targetSummary.cachePlacement)}
                                {@const targetDetails = formatCachePlacementDetails(targetSummary.cachePlacement)}
                                <div
                                    class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-textcolor2"
                                    data-inspector-preservation="target"
                                    data-preservation-state={targetMeta.state}
                                >
                                    <span
                                        class="shrink-0 rounded-sm border px-1.5 py-px text-[10px] font-medium leading-tight {targetMeta.badge}"
                                    >
                                        {targetMeta.label}
                                    </span>
                                    {#each targetDetails as part, partIdx (partIdx)}
                                        <span class="min-w-0 leading-snug" title={part.help}
                                            >{partIdx > 0 ? "· " : ""}{part.text}</span
                                        >
                                    {/each}
                                </div>
                                {#if targetSummary.cachePlacement?.dynamic}
                                    <div
                                        class="mt-1 rounded-md border border-darkborderc/60 bg-darkbutton/40 p-2"
                                        data-inspector-dynamic="target"
                                    >
                                        <div class="mb-1 text-[11px] font-semibold text-textcolor">
                                            {language.dynamicSectionReport.title}
                                        </div>
                                        <DynamicSectionDetails figures={targetSummary.cachePlacement.dynamic} totals />
                                    </div>
                                {/if}
                            {/if}
                        </div>
                    </div>

                    <!-- Target Usage & Cost Bar -->
                    {#if targetSummary && !targetSummary.usage}
                        <div
                            class="rounded-lg border border-darkborderc bg-bgcolor p-3 text-xs text-textcolor2"
                            data-inspector-usage-missing
                        >
                            {language.promptInspector.usageMissing}
                        </div>
                    {:else if targetSummary?.usage}
                        {@const u = targetSummary.usage}
                        {@const total = Math.max(1, u.totalTokens)}
                        {@const hit = cacheHitRate(u)}
                        <div class="rounded-lg border border-darkborderc bg-bgcolor p-3">
                            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                                    {#if reportsCacheRead(u)}
                                        <span
                                            class="font-semibold {cacheToneClass(hit)}"
                                            title={language.promptInspector.providerCacheHelp}
                                        >
                                            {language.promptInspector.cacheRead}: {fmtNum(u.cacheReadTokens)} ({fmtPct(
                                                hit,
                                            )})
                                        </span>
                                        <span class="text-amber-400">
                                            {language.promptInspector.uncachedInput}: {fmtNum(u.uncachedInputTokens)}
                                        </span>
                                    {:else}
                                        <span
                                            class="font-semibold text-textcolor2"
                                            title={language.promptInspector.cacheReadNotReported}
                                            data-inspector-cache-unknown
                                        >
                                            {language.promptInspector.cacheRead}: {language.promptInspector
                                                .unknownFigure}
                                        </span>
                                        <span class="text-textcolor2">
                                            {language.promptInspector.inputTokens}: {fmtNum(u.inputTokens)}
                                        </span>
                                    {/if}
                                    {#if u.cacheWriteTokens}
                                        <span class="text-sky-400" title={language.promptInspector.providerCacheHelp}>
                                            {language.promptInspector.cacheWrite}: {fmtNum(u.cacheWriteTokens)}
                                        </span>
                                    {/if}
                                    {#if u.reasoningTokens}
                                        <span class="text-violet-400">
                                            {language.promptInspector.thinkingTokens}: {fmtNum(u.reasoningTokens)}
                                        </span>
                                    {/if}
                                    <span class="text-textcolor2">
                                        {language.promptInspector.outputTokens}: {fmtNum(u.outputTokens)}
                                    </span>
                                </div>
                                <div class="flex items-center gap-2 tabular-nums">
                                    <span class="font-semibold">{formatUsd(targetSummary.cost?.totalUsd)}</span>
                                    {#if targetSummary.cost?.savedUsd}
                                        <span
                                            class="rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-400"
                                        >
                                            -{formatUsd(targetSummary.cost.savedUsd)}
                                        </span>
                                    {/if}
                                </div>
                            </div>
                            <div class="mt-2 flex h-2.5 w-full overflow-hidden rounded-full bg-darkbg">
                                {#if !reportsCacheRead(u)}
                                    <div
                                        class="h-full bg-neutral-400"
                                        style:width="{(unknownInputOf(u) / total) * 100}%"
                                        data-inspector-input-unknown
                                    ></div>
                                {:else}
                                    {#if u.cacheReadTokens > 0}
                                        <div
                                            class="h-full bg-emerald-500"
                                            style:width="{(u.cacheReadTokens / total) * 100}%"
                                        ></div>
                                    {/if}
                                    {#if u.uncachedInputTokens > 0}
                                        <div
                                            class="h-full bg-amber-500"
                                            style:width="{(u.uncachedInputTokens / total) * 100}%"
                                        ></div>
                                    {/if}
                                {/if}
                                {#if u.cacheWriteTokens}
                                    <div
                                        class="h-full bg-sky-500"
                                        style:width="{(u.cacheWriteTokens / total) * 100}%"
                                    ></div>
                                {/if}
                                {#if u.reasoningTokens}
                                    <div
                                        class="h-full bg-violet-500"
                                        style:width="{(u.reasoningTokens / total) * 100}%"
                                    ></div>
                                {/if}
                                {#if u.outputTokens > 0}
                                    <div
                                        class="h-full bg-indigo-400"
                                        style:width="{(u.outputTokens / total) * 100}%"
                                    ></div>
                                {/if}
                            </div>
                        </div>
                    {/if}

                    {#if loadingRecords}
                        <div class="flex h-36 items-center justify-center text-sm text-textcolor2">
                            {language.promptInspector.loadingDiff}
                        </div>
                    {:else if recordError}
                        <div class="rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300">
                            {recordError}
                        </div>
                    {:else if targetUnmatched && !targetSummary}
                        <div
                            class="rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200"
                            data-inspector-target-missing
                        >
                            {language.promptInspector.targetSnapshotMissing}
                        </div>
                    {:else if diffResult}
                        <!-- Cache-Break Diagnosis Banner -->
                        {@const diag = diffResult.diagnosis}
                        {@const isOk = diag.cause === "cache_hit"}
                        {@const isPartialHit = diag.firstBreakRowIndex !== null && diag.cacheHit}
                        {@const isWarn =
                            isPartialHit ||
                            diag.cause === "prefix_matched" ||
                            diag.cause === "ttl_or_provider_miss" ||
                            diag.cause === "below_min_tokens" ||
                            diag.cause === "no_baseline" ||
                            diag.cause === "missing_wire_body"}
                        {@const summaryParts = buildTokenSummaryParts(diag, tokenBreakdown, countingTokens)}
                        <div
                            class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs sm:text-sm {isOk
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                                : isWarn
                                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                                  : 'border-rose-500/45 bg-rose-500/10 text-rose-200'}"
                            data-cache-diagnosis={diag.cause}
                            data-cache-partial-hit={isPartialHit ? "true" : undefined}
                        >
                            <div class="flex min-w-0 items-start gap-2">
                                {#if isOk}
                                    <CheckCircle2Icon size={16} class="mt-0.5 shrink-0 text-emerald-400" />
                                {:else if diag.cause === "ttl_or_provider_miss"}
                                    <ClockIcon size={16} class="mt-0.5 shrink-0 text-amber-400" />
                                {:else}
                                    <AlertTriangleIcon
                                        size={16}
                                        class="mt-0.5 shrink-0 {isWarn ? 'text-amber-400' : 'text-rose-400'}"
                                    />
                                {/if}
                                <div class="flex min-w-0 flex-col gap-0.5">
                                    <span>{diagnosisMessage(diag, tokenBreakdown)}</span>
                                    {#if summaryParts.length > 0}
                                        <div
                                            class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums opacity-90"
                                            data-cache-token-summary
                                        >
                                            {#each summaryParts as part, pIdx (part.kind)}
                                                {#if pIdx > 0}
                                                    <span aria-hidden="true" class="opacity-50">·</span>
                                                {/if}
                                                <span data-token-summary-kind={part.kind}>{part.text}</span>
                                            {/each}
                                        </div>
                                    {/if}
                                </div>
                            </div>
                            {#if diag.firstBreakRowIndex !== null}
                                <button
                                    type="button"
                                    class="shrink-0 rounded-md border border-current/30 px-2.5 py-1 text-xs font-medium hover:bg-white/10"
                                    onclick={jumpToFirstBreak}
                                    title={language.promptInspector.firstBreakHelp}
                                >
                                    {language.promptInspector.jumpToBreak}
                                </button>
                            {/if}
                        </div>

                        {#if targetRecord?.truncated || baselineRecord?.truncated}
                            <div
                                class="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300"
                            >
                                {language.promptInspector.truncatedWarning}
                            </div>
                        {/if}

                        {#if !targetRecord?.wireBody}
                            <div
                                class="rounded-md border border-darkborderc bg-bgcolor p-6 text-center text-sm text-textcolor2"
                            >
                                {language.promptInspector.missingWireBody}
                            </div>
                        {:else}
                            <!-- Toolbar -->
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex flex-wrap gap-1">
                                    {#each [["first_break", language.promptInspector.filterFirstBreak], ["changed", language.promptInspector.filterChanged], ["all", language.promptInspector.filterAll]] as const as [id, label]}
                                        <button
                                            type="button"
                                            class="rounded-md border px-2.5 py-1 text-xs {filterMode === id
                                                ? 'border-selected bg-selected/20 text-textcolor'
                                                : 'border-darkborderc text-textcolor2 hover:text-textcolor'}"
                                            data-inspector-filter={id}
                                            onclick={() => (filterMode = id)}
                                        >
                                            {label}
                                        </button>
                                    {/each}
                                </div>
                                <div class="flex flex-wrap gap-1">
                                    {#each [["blocks", language.promptInspector.modeBlocks], ["raw", language.promptInspector.modeRawJson]] as const as [id, label]}
                                        <button
                                            type="button"
                                            class="rounded-md border px-2.5 py-1 text-xs {contentMode === id
                                                ? 'border-selected bg-selected/20 text-textcolor'
                                                : 'border-darkborderc text-textcolor2 hover:text-textcolor'}"
                                            data-inspector-mode={id}
                                            onclick={() => (contentMode = id)}
                                        >
                                            {label}
                                        </button>
                                    {/each}
                                    {#if contentMode === "blocks"}
                                        {#each [["unified", language.promptInspector.viewUnified], ["split", language.promptInspector.viewSplit]] as const as [id, label]}
                                            <button
                                                type="button"
                                                class="rounded-md border px-2.5 py-1 text-xs {viewStyle === id
                                                    ? 'border-selected bg-selected/20 text-textcolor'
                                                    : 'border-darkborderc text-textcolor2 hover:text-textcolor'}"
                                                onclick={() => (viewStyle = id)}
                                            >
                                                {label}
                                            </button>
                                        {/each}
                                    {/if}
                                </div>
                            </div>

                            {#if contentMode === "raw"}
                                <!-- Raw Wire JSON View -->
                                <div
                                    class="grid grid-cols-1 gap-3 lg:min-h-96 lg:grow lg:basis-0 lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)]"
                                >
                                    <div class="flex flex-col rounded-lg border border-darkborderc bg-bgcolor">
                                        <div
                                            class="border-b border-darkborderc px-3 py-1.5 text-xs font-medium text-textcolor2"
                                        >
                                            {language.promptInspector.baselineLabel}
                                        </div>
                                        <pre
                                            data-inspector-raw
                                            class="max-h-[55vh] overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap lg:max-h-none lg:min-h-0 lg:flex-1">{formatRawJson(
                                                baselineRecord?.wireBody,
                                            ) || "—"}</pre>
                                    </div>
                                    <div class="flex flex-col rounded-lg border border-darkborderc bg-bgcolor">
                                        <div
                                            class="border-b border-darkborderc px-3 py-1.5 text-xs font-medium text-textcolor2"
                                        >
                                            {language.promptInspector.targetLabel}
                                        </div>
                                        <pre
                                            data-inspector-raw
                                            class="max-h-[55vh] overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap lg:max-h-none lg:min-h-0 lg:flex-1">{formatRawJson(
                                                targetRecord?.wireBody,
                                            )}</pre>
                                    </div>
                                </div>
                            {:else}
                                <!-- 2-Column Segment Minimap + Diff Cards. From `lg` up the columns take the
                                     height the body has left and scroll on their own. `min-h-96` keeps room
                                     for one whole card, and a shorter body scrolls. Below `lg` the cards flow
                                     in the body under a short segment list. -->
                                <div
                                    class="grid grid-cols-1 gap-3 lg:min-h-96 lg:grow lg:basis-0 lg:grid-cols-[240px_1fr] lg:grid-rows-[minmax(0,1fr)]"
                                >
                                    <!-- Segment Minimap -->
                                    <div
                                        class="flex max-h-48 flex-col overflow-y-auto rounded-lg border border-darkborderc bg-bgcolor p-2 lg:max-h-none"
                                        data-inspector-segments
                                    >
                                        <div
                                            class="mb-1.5 px-1.5 text-[11px] font-semibold uppercase tracking-wide text-textcolor2"
                                        >
                                            {language.promptInspector.segmentsHeading} ({diffResult.rows.length})
                                        </div>
                                        <div class="flex flex-col gap-0.5">
                                            {#each diffResult.rows as row, idx (idx)}
                                                {@const meta = statusMeta(row.status)}
                                                {@const seg = row.target ?? row.baseline}
                                                <button
                                                    type="button"
                                                    class="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors {selectedRowIndex ===
                                                    idx
                                                        ? 'bg-selected/25 text-textcolor'
                                                        : 'hover:bg-darkbutton/60 text-textcolor2 hover:text-textcolor'}"
                                                    data-inspector-segment={idx}
                                                    onclick={() => focusRow(idx)}
                                                >
                                                    <span class="flex min-w-0 items-center gap-1.5">
                                                        <span class="h-2 w-2 shrink-0 rounded-full {meta.dot}"></span>
                                                        <span class="truncate">{seg?.label ?? `#${idx + 1}`}</span>
                                                    </span>
                                                    <span class="shrink-0 text-[10px] tabular-nums opacity-75">
                                                        {seg ? `${fmtNum(seg.chars)}c` : ""}
                                                    </span>
                                                </button>
                                            {/each}
                                        </div>
                                    </div>

                                    <!-- Segment Diff Cards -->
                                    <div class="flex flex-col gap-3 lg:overflow-y-auto lg:pr-1" data-inspector-cards>
                                        {#if visibleRows.length === 0}
                                            <div
                                                class="rounded-lg border border-darkborderc bg-bgcolor p-6 text-center text-xs text-textcolor2"
                                            >
                                                {diagnosisMessage(diag, tokenBreakdown)}
                                            </div>
                                        {:else}
                                            {#each visibleRows as { row, index } (index)}
                                                {@const meta = statusMeta(row.status)}
                                                {@const title =
                                                    row.target?.label ?? row.baseline?.label ?? `#${index + 1}`}
                                                <div
                                                    data-diff-row-index={index}
                                                    data-diff-status={row.status}
                                                    class="shrink-0 overflow-hidden rounded-lg border bg-bgcolor {row.status ===
                                                    'first_break'
                                                        ? 'border-rose-500/60'
                                                        : selectedRowIndex === index
                                                          ? 'border-selected'
                                                          : 'border-darkborderc'}"
                                                >
                                                    <div
                                                        class="flex flex-wrap items-center justify-between gap-2 border-b border-darkborderc bg-darkbg/50 px-3 py-1.5 text-xs"
                                                    >
                                                        <div class="flex items-center gap-2 font-medium">
                                                            <span class="h-2 w-2 rounded-full {meta.dot}"></span>
                                                            <span>{title}</span>
                                                            {#if row.firstDiffLine}
                                                                <span class="text-[11px] text-rose-400">
                                                                    L{row.firstDiffLine}
                                                                </span>
                                                            {/if}
                                                            {#if row.target?.cacheBreakpoint || row.baseline?.cacheBreakpoint}
                                                                <span
                                                                    class="rounded-sm bg-sky-500/15 px-1 text-[10px] text-sky-300"
                                                                >
                                                                    cache_control
                                                                </span>
                                                            {/if}
                                                            {#if row.target?.hasThoughtSignature || row.baseline?.hasThoughtSignature}
                                                                <span
                                                                    class="flex items-center gap-0.5 rounded-sm bg-violet-500/15 px-1 text-[10px] text-violet-300"
                                                                >
                                                                    <SparklesIcon size={10} />
                                                                    signature
                                                                </span>
                                                            {/if}
                                                        </div>
                                                        <span
                                                            class="rounded-sm border px-1.5 py-0.5 text-[10px] font-medium {meta.badge}"
                                                        >
                                                            {meta.label}
                                                        </span>
                                                    </div>

                                                    {#if row.baseline && row.target && row.baseline.text !== row.target.text}
                                                        {#if viewStyle === "split"}
                                                            <div
                                                                class="grid grid-cols-1 divide-y divide-darkborderc md:grid-cols-2 md:divide-x md:divide-y-0"
                                                            >
                                                                <pre
                                                                    class="max-h-72 overflow-auto bg-rose-950/15 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">{row
                                                                        .baseline.text}</pre>
                                                                <pre
                                                                    class="max-h-72 overflow-auto bg-emerald-950/15 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">{row
                                                                        .target.text}</pre>
                                                            </div>
                                                        {:else}
                                                            {@const chunks = computeLineDiff(
                                                                row.baseline.text,
                                                                row.target.text,
                                                            )}
                                                            <div
                                                                class="max-h-80 overflow-auto font-mono text-[11px] leading-relaxed"
                                                            >
                                                                {#each chunks as chunk, cIdx (cIdx)}
                                                                    <pre
                                                                        class="px-3 py-0.5 whitespace-pre-wrap {chunk.added
                                                                            ? 'bg-emerald-500/15 text-emerald-200'
                                                                            : chunk.removed
                                                                              ? 'bg-rose-500/15 text-rose-200 line-through decoration-rose-400/50'
                                                                              : 'text-textcolor2'}">{chunk.added
                                                                            ? "+ "
                                                                            : chunk.removed
                                                                              ? "- "
                                                                              : "  "}{chunk.value}</pre>
                                                                {/each}
                                                            </div>
                                                        {/if}
                                                    {:else}
                                                        <pre
                                                            class="max-h-60 overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap {row.status ===
                                                            'trimmed'
                                                                ? 'bg-rose-500/10 text-rose-200/90'
                                                                : row.status === 'appended'
                                                                  ? 'bg-sky-500/10 text-textcolor'
                                                                  : 'text-textcolor2'}">{(row.target ?? row.baseline)
                                                                ?.text ?? ""}</pre>
                                                    {/if}
                                                </div>
                                            {/each}
                                        {/if}
                                    </div>
                                </div>
                            {/if}
                        {/if}
                    {/if}
                </div>
            {/if}
        </div>
    </div>
</div>
